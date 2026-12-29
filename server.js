const http = require('http');
const fs = require('fs');
const path = require('path');
const os = require('os');
const db = require('./db');
const auth = require('./auth');
const sse = require('./sse');
const ai = require('./ai');
const fx = require('./fx');
const { computeSettlement } = require('./settlement');

const PORT = Number(process.env.PORT) || 3000;
const ROOT = __dirname;
const UPLOADS_DIR = path.join(ROOT, 'uploads');

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.ico': 'image/x-icon'
};

const UPLOAD_URL_REGEX = /^\/uploads\/([a-zA-Z0-9_-]+)\/([a-zA-Z0-9_-]+\.(?:jpg|jpeg|png|webp|gif))$/i;

function safeDirSegment(str) {
  return String(str || '').replace(/[^a-zA-Z0-9_-]/g, '');
}

function saveUploadedImage(folderName, dataUrl, prefix = 'img') {
  const m = String(dataUrl || '').trim().match(/^data:image\/(jpeg|jpg|png|webp|gif);base64,([A-Za-z0-9+/=]+)$/i);
  if (!m) {
    const err = new Error('仅支持 JPG / PNG / WebP / GIF 格式图片');
    err.status = 400;
    throw err;
  }
  const rawExt = m[1].toLowerCase();
  const ext = rawExt === 'jpeg' ? 'jpg' : rawExt;
  const buf = Buffer.from(m[2], 'base64');
  if (buf.length === 0 || buf.length > 4 * 1024 * 1024) {
    const err = new Error('单张图片不能超过 4MB');
    err.status = 400;
    throw err;
  }

  const folderSeg = safeDirSegment(folderName);
  if (!folderSeg) {
    const err = new Error('目录标识无效');
    err.status = 400;
    throw err;
  }
  const dir = path.join(UPLOADS_DIR, folderSeg);
  fs.mkdirSync(dir, { recursive: true });
  const filename = `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}.${ext}`;
  fs.writeFileSync(path.join(dir, filename), buf);
  return `/uploads/${folderSeg}/${filename}`;
}

function sanitizeStickerPayload(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const emoji = String(raw.emoji || '').trim().slice(0, 12);
  const label = String(raw.label || '').trim().slice(0, 20);
  if (!emoji && !label) return null;
  const sub = String(raw.sub || '').trim().slice(0, 24);
  const bg = /^#[0-9a-fA-F]{6}$/.test(String(raw.bg || '')) ? raw.bg : '#eff6ff';
  const color = /^#[0-9a-fA-F]{6}$/.test(String(raw.color || '')) ? raw.color : '#1d4ed8';
  return {
    id: String(raw.id || '').slice(0, 32),
    emoji,
    label,
    sub,
    bg,
    color
  };
}

const FORBIDDEN_STATIC = new Set([
  '.env',
  '.env.example',
  '.gitignore',
  'db.js',
  'ai.js',
  'auth.js',
  'sse.js',
  'settlement.js',
  'server.js',
  'package.json',
  'package-lock.json',
  'schema.sql',
  'README.md'
]);

function sendJson(res, status, payload) {
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store'
  });
  res.end(JSON.stringify(payload));
}

function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;
    req.on('data', (chunk) => {
      total += chunk.length;
      if (total > 10 * 1024 * 1024) {
        const err = new Error('请求体过大');
        err.status = 413;
        reject(err);
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      const raw = Buffer.concat(chunks).toString('utf-8').trim();
      if (!raw) return resolve({});
      try {
        resolve(JSON.parse(raw));
      } catch (_) {
        const err = new Error('JSON 格式不正确');
        err.status = 400;
        reject(err);
      }
    });
    req.on('error', reject);
  });
}

async function handleApi(req, res, urlObj) {
  const pathname = urlObj.pathname;
  const method = req.method;

  // 健康检查
  if (pathname === '/api/ping' && method === 'GET') {
    return sendJson(res, 200, {
      ok: true,
      mode: 'mysql',
      app: 'ai-trip-concierge',
      database: db.DB_CONFIG.database
    });
  }

  // ---------- 管理员认证 ----------
  if (pathname === '/api/admin/status' && method === 'GET') {
    const isAdmin = auth.isAdminRequest(req);
    const aiCfg = await db.getRawAiConfig('global');
    return sendJson(res, 200, {
      ok: true,
      isAdmin,
      aiReady: Boolean(aiCfg && aiCfg.apiKey),
      botName: (aiCfg && aiCfg.botName) || 'AI出游管家'
    });
  }

  if (pathname === '/api/admin/login' && method === 'POST') {
    const body = await readJsonBody(req);
    if (!auth.verifyPassword(body.password)) {
      return sendJson(res, 401, { ok: false, error: '管理员口令错误' });
    }
    return sendJson(res, 200, {
      ok: true,
      token: auth.signToken()
    });
  }

  // ---------- AI 管家配置（仅管理员） ----------
  if (pathname === '/api/ai-config' && method === 'GET') {
    auth.requireAdmin(req);
    const scope = urlObj.searchParams.get('scope') || 'global';
    const raw = await db.getRawAiConfig(scope);
    return sendJson(res, 200, {
      ok: true,
      config: db.sanitizeAiConfigForClient(raw),
      presets: ai.AI_PRESETS,
      defaultSystemPrompt: db.DEFAULT_SYSTEM_PROMPT
    });
  }

  if (pathname === '/api/ai-config' && method === 'PUT') {
    auth.requireAdmin(req);
    const body = await readJsonBody(req);
    const scope = String(body.scope || 'global').trim() || 'global';
    const saved = await db.saveAiConfig(scope, body);
    return sendJson(res, 200, {
      ok: true,
      config: db.sanitizeAiConfigForClient(saved)
    });
  }

  if (pathname === '/api/ai-config/test' && method === 'POST') {
    auth.requireAdmin(req);
    const body = await readJsonBody(req);
    const result = await ai.testAiConnection(body);
    return sendJson(res, 200, result);
  }

  if (pathname === '/api/ai-config/test-search' && method === 'POST') {
    auth.requireAdmin(req);
    const body = await readJsonBody(req);
    const saved = await db.getRawAiConfig(body.scope || 'global');
    const provider = String(body.searchProvider || saved.searchProvider || 'builtin').trim();
    const apiKey = String(body.searchApiKey || '').trim() || saved.searchApiKey;
    if (!['builtin', 'off', 'none'].includes(provider) && !apiKey) {
      return sendJson(res, 400, { ok: false, error: '请先输入对应的搜索 API Key' });
    }
    const start = Date.now();
    const result = await ai.runWebSearch('杭州西湖 酒店 价格', provider, apiKey, 5);
    return sendJson(res, 200, {
      ok: Boolean(result.ok),
      provider: result.provider || provider,
      count: Array.isArray(result.results) ? result.results.length : 0,
      modalCardCount: Array.isArray(result.modalCards) ? result.modalCards.length : 0,
      sampleTitle: result.results && result.results[0] ? result.results[0].title : '',
      latencyMs: Date.now() - start,
      message: result.message || result.note || ''
    });
  }

  // ---------- 出游团列表与创建（仅管理员） ----------
  if (pathname === '/api/trips' && method === 'GET') {
    auth.requireAdmin(req);
    const trips = await db.listTrips();
    return sendJson(res, 200, { ok: true, trips });
  }

  if (pathname === '/api/trips' && method === 'POST') {
    auth.requireAdmin(req);
    const body = await readJsonBody(req);
    const { trip, boundMemberId } = await db.createTrip({
      name: body.name,
      creatorName: body.creatorName,
      creatorColor: body.creatorColor,
      creatorAvatar: body.creatorAvatar
    });
    return sendJson(res, 201, {
      ok: true,
      trip,
      boundMemberId,
      settlement: computeSettlement(trip)
    });
  }

  // ---------- 通过 6 位邀请码预览出游团（公开，供受邀人打开链接） ----------
  const inviteMatch = pathname.match(/^\/api\/invite\/([^/]+)$/);
  if (inviteMatch && method === 'GET') {
    const code = decodeURIComponent(inviteMatch[1]);
    const trip = await db.getTripByCode(code);
    if (!trip) {
      return sendJson(res, 404, { ok: false, error: '未找到该出游团，请确认邀请链接或邀请码是否正确' });
    }
    return sendJson(res, 200, {
      ok: true,
      trip: {
        id: trip.id,
        name: trip.name,
        inviteCode: trip.inviteCode,
        members: trip.members,
        expenseCount: trip.expenses.length
      }
    });
  }

  // ---------- 受邀人填写名字加入出游团 ----------
  const joinMatch = pathname.match(/^\/api\/trips\/([^/]+)\/join$/);
  if (joinMatch && method === 'POST') {
    const tripId = decodeURIComponent(joinMatch[1]);
    const body = await readJsonBody(req);
    const { trip, member, isNew, joinMsg } = await db.joinTrip(tripId, body);
    if (isNew) {
      if (joinMsg) sse.broadcast(tripId, 'message', joinMsg);
      sse.broadcast(tripId, 'context_update', {
        trip,
        settlement: computeSettlement(trip)
      });
    }
    return sendJson(res, 200, {
      ok: true,
      trip,
      member,
      settlement: computeSettlement(trip)
    });
  }

  // ---------- 单个出游团信息（聊天室加载）/ 重命名 / 删除 ----------
  const tripMatch = pathname.match(/^\/api\/trips\/([^/]+)$/);
  if (tripMatch) {
    const tripId = decodeURIComponent(tripMatch[1]);
    if (method === 'GET') {
      const trip = await db.getTripById(tripId);
      if (!trip) return sendJson(res, 404, { ok: false, error: '出游团不存在或已被管理员删除' });
      const messages = await db.listMessages(tripId, 120);
      const aiCfg = await db.getEffectiveAiConfig(tripId);
      return sendJson(res, 200, {
        ok: true,
        trip,
        settlement: computeSettlement(trip),
        messages,
        botName: aiCfg.botName || 'AI出游管家',
        aiReady: Boolean(aiCfg.apiKey)
      });
    }
    if (method === 'PATCH') {
      auth.requireAdmin(req);
      const body = await readJsonBody(req);
      const trip = await db.renameTrip(tripId, body.name);
      sse.broadcast(tripId, 'context_update', { trip, settlement: computeSettlement(trip) });
      return sendJson(res, 200, { ok: true, trip });
    }
    if (method === 'DELETE') {
      auth.requireAdmin(req);
      await db.deleteTrip(tripId);
      const tripSeg = safeDirSegment(tripId);
      if (tripSeg) {
        fs.promises.rm(path.join(UPLOADS_DIR, tripSeg), { recursive: true, force: true }).catch(() => {});
      }
      return sendJson(res, 200, { ok: true });
    }
  }

  // ---------- 修改成员资料（名字 / 头像 / 配色）与管理员移除成员 ----------
  const memberItemMatch = pathname.match(/^\/api\/trips\/([^/]+)\/members\/([^/]+)$/);
  if (memberItemMatch) {
    const tripId = decodeURIComponent(memberItemMatch[1]);
    const memberId = decodeURIComponent(memberItemMatch[2]);
    if (method === 'PATCH') {
      const body = await readJsonBody(req);
      const { trip, member } = await db.updateMemberProfile(tripId, memberId, body);
      const settlement = computeSettlement(trip);
      sse.broadcast(tripId, 'member_updated', { member });
      sse.broadcast(tripId, 'context_update', { trip, settlement });
      return sendJson(res, 200, { ok: true, trip, member, settlement });
    }
    if (method === 'DELETE') {
      auth.requireAdmin(req);
      const trip = await db.removeMember(tripId, memberId);
      sse.broadcast(tripId, 'context_update', { trip, settlement: computeSettlement(trip) });
      return sendJson(res, 200, { ok: true, trip, settlement: computeSettlement(trip) });
    }
  }

  // ---------- SSE 群聊实时事件流 ----------
  const streamMatch = pathname.match(/^\/api\/trips\/([^/]+)\/stream$/);
  if (streamMatch && method === 'GET') {
    const tripId = decodeURIComponent(streamMatch[1]);
    const trip = await db.getTripById(tripId);
    if (!trip) return sendJson(res, 404, { ok: false, error: '出游团不存在' });

    res.writeHead(200, {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no'
    });
    res.write(`event: connected\ndata: ${JSON.stringify({ tripId })}\n\n`);

    const detach = sse.addClient(tripId, res);
    req.on('close', detach);
    return;
  }

  // ---------- 上传自定义表情包（跨团复用，落盘 uploads/stickers/） ----------
  if (pathname === '/api/stickers' && method === 'POST') {
    const body = await readJsonBody(req);
    const url = saveUploadedImage('stickers', body.dataUrl, 'stk');
    return sendJson(res, 201, { ok: true, url });
  }

  // ---------- 上传群聊图片（落盘 uploads/<tripId>/，轻量 URL 存消息 meta） ----------
  const uploadImgMatch = pathname.match(/^\/api\/trips\/([^/]+)\/images$/);
  if (uploadImgMatch && method === 'POST') {
    const tripId = decodeURIComponent(uploadImgMatch[1]);
    const trip = await db.getTripById(tripId);
    if (!trip) return sendJson(res, 404, { ok: false, error: '出游团不存在' });
    const body = await readJsonBody(req);
    const url = saveUploadedImage(tripId, body.dataUrl, 'img');
    return sendJson(res, 201, { ok: true, url });
  }

  // ---------- 发送群聊消息（支持图文/纯图/表情包，按需自动唤起 AI 管家） ----------
  const msgMatch = pathname.match(/^\/api\/trips\/([^/]+)\/messages$/);
  if (msgMatch && method === 'POST') {
    const tripId = decodeURIComponent(msgMatch[1]);
    const trip = await db.getTripById(tripId);
    if (!trip) return sendJson(res, 404, { ok: false, error: '出游团不存在' });

    const body = await readJsonBody(req);
    const content = String(body.content || '').trim();
    const tripSeg = safeDirSegment(tripId);
    const rawImages = Array.isArray(body.images) ? body.images.slice(0, 4) : [];
    const images = rawImages
      .map((u) => String(u || '').trim())
      .filter((u) => {
        const m = u.match(UPLOAD_URL_REGEX);
        return Boolean(m && (m[1] === tripSeg || m[1] === 'stickers'));
      });
    const sticker = sanitizeStickerPayload(body.sticker);

    if (!content && images.length === 0 && !sticker) {
      return sendJson(res, 400, { ok: false, error: '请输入消息内容或选择图片/表情' });
    }

    let member = trip.members.find((m) => m.id === body.memberId);
    if (!member && auth.isAdminRequest(req)) {
      member = trip.members.find((m) => m.isAdmin) || trip.members[0];
    }
    if (!member) {
      return sendJson(res, 403, { ok: false, error: '请先填写你的名字加入该出游团' });
    }

    const metaObj = {};
    if (body.askAi) metaObj.askAi = true;
    if (images.length > 0) metaObj.images = images;
    if (body.isSticker && images.length === 1) metaObj.isSticker = true;
    if (sticker) metaObj.sticker = sticker;

    const saved = await db.addMessage(tripId, {
      senderType: 'member',
      memberId: member.id,
      senderName: member.name,
      senderColor: member.color,
      senderAvatar: member.avatar || '',
      content,
      meta: Object.keys(metaObj).length > 0 ? metaObj : null
    });

    sse.broadcast(tripId, 'message', saved);

    const aiCfg = await db.getEffectiveAiConfig(tripId);
    const willInvokeAi = ai.shouldInvokeAi(content, Boolean(body.askAi), aiCfg.botName);
    if (willInvokeAi) {
      // 异步流式触发 AI 回复，不阻塞用户消息发送响应
      setImmediate(() => {
        ai.handleAiReply(tripId, saved);
      });
    }

    return sendJson(res, 201, {
      ok: true,
      message: saved,
      invokedAi: willInvokeAi
    });
  }

  // ---------- 10 秒内撤回自己的群聊消息 ----------
  const recallMatch = pathname.match(/^\/api\/trips\/([^/]+)\/messages\/([^/]+)\/recall$/);
  if (recallMatch && method === 'POST') {
    const tripId = decodeURIComponent(recallMatch[1]);
    const messageId = decodeURIComponent(recallMatch[2]);
    const body = await readJsonBody(req);
    let memberId = String(body.memberId || '').trim();
    if (!memberId && auth.isAdminRequest(req)) {
      const trip = await db.getTripById(tripId);
      const adminM = trip && (trip.members.find((m) => m.isAdmin) || trip.members[0]);
      if (adminM) memberId = adminM.id;
    }
    const recalledMsg = await db.recallMessage(tripId, messageId, memberId);
    sse.broadcast(tripId, 'message_recalled', { messageId, message: recalledMsg });
    return sendJson(res, 200, { ok: true, message: recalledMsg });
  }

  // ---------- 管理员删除单条 AI 回复消息（保持窗口整洁） ----------
  const msgDelMatch = pathname.match(/^\/api\/trips\/([^/]+)\/messages\/([^/]+)$/);
  if (msgDelMatch && method === 'DELETE') {
    auth.requireAdmin(req);
    const tripId = decodeURIComponent(msgDelMatch[1]);
    const messageId = decodeURIComponent(msgDelMatch[2]);
    await db.deleteAiMessage(tripId, messageId);
    sse.broadcast(tripId, 'message_deleted', { messageId });
    return sendJson(res, 200, { ok: true, messageId });
  }

  // ---------- 撤回单笔花费（卡片快捷撤回） ----------
  const expDelMatch = pathname.match(/^\/api\/trips\/([^/]+)\/expenses\/([^/]+)$/);
  if (expDelMatch && method === 'DELETE') {
    const tripId = decodeURIComponent(expDelMatch[1]);
    const expId = decodeURIComponent(expDelMatch[2]);
    const trip = await db.deleteExpense(tripId, expId);
    const settlement = computeSettlement(trip);
    sse.broadcast(tripId, 'context_update', { trip, settlement });
    return sendJson(res, 200, { ok: true, trip, settlement });
  }

  // ---------- 查询实时汇率（境外游/港澳台游换算） ----------
  if (pathname === '/api/fx/rates' && method === 'GET') {
    const rates = await fx.getSupportedRates();
    return sendJson(res, 200, { ok: true, ...rates });
  }

  // ---------- 多币种记账直通接口 ----------
  const expAddMatch = pathname.match(/^\/api\/trips\/([^/]+)\/expenses$/);
  if (expAddMatch && method === 'POST') {
    const tripId = decodeURIComponent(expAddMatch[1]);
    const body = await readJsonBody(req);
    const rawAmount = Number(body.amount !== undefined ? body.amount : body.amountYuan);
    const fxInfo = await fx.convertToCny(rawAmount, body.currency || 'CNY');
    const tripBefore = await db.getTripById(tripId);
    if (!tripBefore) return sendJson(res, 404, { ok: false, error: '出游团不存在' });
    const participantIds =
      Array.isArray(body.participantIds) && body.participantIds.length > 0
        ? body.participantIds
        : tripBefore.members.map((m) => m.id);
    const { expense, trip } = await db.createExpense(tripId, {
      title: body.title,
      amountCents: fxInfo.amountCents,
      currency: fxInfo.currency,
      originalAmountCents: fxInfo.originalAmountCents,
      fxRate: fxInfo.fxRate,
      payerId: body.payerId,
      participantIds,
      category: body.category || '其他',
      date: body.date || '',
      note: body.note || '',
      link: body.link || ''
    });
    const settlement = computeSettlement(trip);
    sse.broadcast(tripId, 'context_update', { trip, settlement });
    return sendJson(res, 201, { ok: true, expense, fx: fxInfo, trip, settlement });
  }

  // ---------- 管理员设置 / 清除置顶公告与集合倒计时 ----------
  const annMatch = pathname.match(/^\/api\/trips\/([^/]+)\/announcement$/);
  if (annMatch && method === 'PUT') {
    auth.requireAdmin(req);
    const tripId = decodeURIComponent(annMatch[1]);
    const body = await readJsonBody(req);
    const trip = await db.updateAnnouncement(tripId, body);
    const settlement = computeSettlement(trip);
    sse.broadcast(tripId, 'context_update', { trip, settlement });
    return sendJson(res, 200, { ok: true, announcement: trip.context.announcement, trip, settlement });
  }

  // ---------- 保存结构化按天行程卡片 ----------
  const itMatch = pathname.match(/^\/api\/trips\/([^/]+)\/itinerary$/);
  if (itMatch && method === 'PUT') {
    const tripId = decodeURIComponent(itMatch[1]);
    const body = await readJsonBody(req);
    const trip = await db.updateItineraryPlan(tripId, {
      itineraryDays: Array.isArray(body.days) ? body.days : undefined,
      itineraryMd: body.itineraryMd !== undefined ? body.itineraryMd : undefined
    });
    const settlement = computeSettlement(trip);
    sse.broadcast(tripId, 'context_update', { trip, settlement });
    return sendJson(res, 200, { ok: true, trip, settlement });
  }

  // ---------- 行程站点完成打卡勾选 ----------
  const itDoneMatch = pathname.match(/^\/api\/trips\/([^/]+)\/itinerary\/toggle-done$/);
  if (itDoneMatch && method === 'POST') {
    const tripId = decodeURIComponent(itDoneMatch[1]);
    const body = await readJsonBody(req);
    const trip = await db.toggleItineraryItemDone(tripId, body.dayId, body.itemId, Boolean(body.done));
    const settlement = computeSettlement(trip);
    sse.broadcast(tripId, 'context_update', { trip, settlement });
    return sendJson(res, 200, { ok: true, trip, settlement });
  }

  // ---------- 切换转账已结清状态 ----------
  const settledMatch = pathname.match(/^\/api\/trips\/([^/]+)\/settled$/);
  if (settledMatch && method === 'POST') {
    const tripId = decodeURIComponent(settledMatch[1]);
    const body = await readJsonBody(req);
    const trip = await db.setTransferSettled(tripId, body.key, Boolean(body.settled));
    const settlement = computeSettlement(trip);
    sse.broadcast(tripId, 'context_update', { trip, settlement });
    return sendJson(res, 200, { ok: true, trip, settlement });
  }

  return sendJson(res, 404, { ok: false, error: '接口不存在' });
}

const server = http.createServer(async (req, res) => {
  try {
    const urlObj = new URL(req.url || '/', `http://${req.headers.host || 'localhost'}`);

    if (urlObj.pathname.startsWith('/api/')) {
      return await handleApi(req, res, urlObj);
    }

    // 安全提供已上传的群聊图片
    const upMatch = urlObj.pathname.match(UPLOAD_URL_REGEX);
    if (upMatch && req.method === 'GET') {
      const imgPath = path.resolve(UPLOADS_DIR, upMatch[1], upMatch[2]);
      if (!imgPath.startsWith(UPLOADS_DIR)) {
        res.writeHead(403);
        res.end('Forbidden');
        return;
      }
      fs.readFile(imgPath, (err, content) => {
        if (err) {
          res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
          res.end('Not Found');
          return;
        }
        const ext = path.extname(imgPath).toLowerCase();
        res.writeHead(200, {
          'Content-Type': MIME_TYPES[ext] || 'application/octet-stream',
          'Cache-Control': 'public, max-age=31536000, immutable'
        });
        res.end(content);
      });
      return;
    }

    const relPath = urlObj.pathname === '/' ? 'index.html' : urlObj.pathname.replace(/^\/+/, '');
    if (FORBIDDEN_STATIC.has(relPath) || relPath.startsWith('node_modules') || relPath.startsWith('.git')) {
      res.writeHead(403);
      res.end('Forbidden');
      return;
    }

    const fullPath = path.resolve(ROOT, relPath);
    if (!fullPath.startsWith(ROOT)) {
      res.writeHead(403);
      res.end('Forbidden');
      return;
    }

    fs.readFile(fullPath, (err, content) => {
      if (err) {
        res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
        res.end('Not Found');
        return;
      }
      const ext = path.extname(fullPath).toLowerCase();
      res.writeHead(200, {
        'Content-Type': MIME_TYPES[ext] || 'application/octet-stream',
        'Cache-Control': 'no-cache'
      });
      res.end(content);
    });
  } catch (err) {
    const status = err.status || 500;
    sendJson(res, status, { ok: false, error: err.message || '服务器内部错误' });
  }
});

function getLanAddresses() {
  const nets = os.networkInterfaces();
  const ips = [];
  for (const name of Object.keys(nets)) {
    for (const net of nets[name] || []) {
      if (net.family === 'IPv4' && !net.internal) ips.push(net.address);
    }
  }
  return ips;
}

async function start() {
  fs.mkdirSync(UPLOADS_DIR, { recursive: true });
  try {
    const cfg = await db.initDatabase();
    console.log(`MySQL 已连接并完成表结构初始化：${cfg.host}:${cfg.port}/${cfg.database}`);
  } catch (err) {
    console.error('\n[MySQL 连接失败]', err.message);
    process.exit(1);
  }

  if (auth.isUsingDefaultPassword()) {
    console.warn('\n[安全提醒] .env 未设置 ADMIN_PASSWORD，当前临时默认管理员口令为：admin123，请尽快修改！');
  }

  server.listen(PORT, '0.0.0.0', () => {
    console.log('\nAI 出游管家服务已启动！');
    console.log(`- 本机访问：http://localhost:${PORT}`);
    getLanAddresses().forEach((ip) => {
      console.log(`- 局域网访问：http://${ip}:${PORT}`);
    });
    console.log('\n按 Ctrl+C 停止服务。\n');
  });
}

start();
