const http = require('http');
const fs = require('fs');
const path = require('path');
const os = require('os');
const db = require('./db');

const PORT = Number(process.env.PORT) || 3000;
const ROOT = __dirname;

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon'
};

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
      if (total > 5 * 1024 * 1024) {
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

  if (pathname === '/api/ping' && method === 'GET') {
    return sendJson(res, 200, {
      ok: true,
      mode: 'mysql',
      database: db.DB_CONFIG.database
    });
  }

  // 查询行程列表
  if (pathname === '/api/trips' && method === 'GET') {
    const idsParam = urlObj.searchParams.get('ids');
    const filterIds =
      idsParam !== null
        ? idsParam
            .split(',')
            .map((s) => s.trim())
            .filter(Boolean)
        : null;
    const trips = await db.listTrips(filterIds);
    return sendJson(res, 200, { ok: true, trips });
  }

  // 创建新行程
  if (pathname === '/api/trips' && method === 'POST') {
    const body = await readJsonBody(req);
    const { trip, boundMemberId } = await db.createTrip(body);
    return sendJson(res, 201, { ok: true, trip, boundMemberId });
  }

  // 通过 6 位邀请码查找行程
  const inviteMatch = pathname.match(/^\/api\/invite\/([^/]+)$/);
  if (inviteMatch && method === 'GET') {
    const code = decodeURIComponent(inviteMatch[1]);
    const trip = await db.getTripByCode(code);
    if (!trip) {
      return sendJson(res, 404, { ok: false, error: '未找到对应行程，请核对 6 位邀请码' });
    }
    return sendJson(res, 200, { ok: true, trip });
  }

  // 单个行程：获取 / 重命名 / 删除
  const tripMatch = pathname.match(/^\/api\/trips\/([^/]+)$/);
  if (tripMatch) {
    const tripId = decodeURIComponent(tripMatch[1]);
    if (method === 'GET') {
      const trip = await db.getTripById(tripId);
      if (!trip) return sendJson(res, 404, { ok: false, error: '行程不存在或已被删除' });
      return sendJson(res, 200, { ok: true, trip });
    }
    if (method === 'PATCH') {
      const body = await readJsonBody(req);
      const trip = await db.renameTrip(tripId, body.name);
      return sendJson(res, 200, { ok: true, trip });
    }
    if (method === 'DELETE') {
      await db.deleteTrip(tripId);
      return sendJson(res, 200, { ok: true });
    }
  }

  // 好友加入行程
  const joinMatch = pathname.match(/^\/api\/trips\/([^/]+)\/join$/);
  if (joinMatch && method === 'POST') {
    const tripId = decodeURIComponent(joinMatch[1]);
    const body = await readJsonBody(req);
    const { trip, boundMemberId } = await db.joinTrip(tripId, body);
    return sendJson(res, 200, { ok: true, trip, boundMemberId });
  }

  // 添加成员
  const membersMatch = pathname.match(/^\/api\/trips\/([^/]+)\/members$/);
  if (membersMatch && method === 'POST') {
    const tripId = decodeURIComponent(membersMatch[1]);
    const body = await readJsonBody(req);
    const { member, trip } = await db.addMember(tripId, body.name);
    return sendJson(res, 201, { ok: true, member, trip });
  }

  // 移除成员
  const memberDelMatch = pathname.match(/^\/api\/trips\/([^/]+)\/members\/([^/]+)$/);
  if (memberDelMatch && method === 'DELETE') {
    const tripId = decodeURIComponent(memberDelMatch[1]);
    const memberId = decodeURIComponent(memberDelMatch[2]);
    const trip = await db.removeMember(tripId, memberId);
    return sendJson(res, 200, { ok: true, trip });
  }

  // 新增花费
  const expCreateMatch = pathname.match(/^\/api\/trips\/([^/]+)\/expenses$/);
  if (expCreateMatch && method === 'POST') {
    const tripId = decodeURIComponent(expCreateMatch[1]);
    const body = await readJsonBody(req);
    const { expense, trip } = await db.createExpense(tripId, body);
    return sendJson(res, 201, { ok: true, expense, trip });
  }

  // 编辑或删除花费
  const expItemMatch = pathname.match(/^\/api\/trips\/([^/]+)\/expenses\/([^/]+)$/);
  if (expItemMatch) {
    const tripId = decodeURIComponent(expItemMatch[1]);
    const expId = decodeURIComponent(expItemMatch[2]);
    if (method === 'PUT') {
      const body = await readJsonBody(req);
      const trip = await db.updateExpense(tripId, expId, body);
      return sendJson(res, 200, { ok: true, trip });
    }
    if (method === 'DELETE') {
      const trip = await db.deleteExpense(tripId, expId);
      return sendJson(res, 200, { ok: true, trip });
    }
  }

  // 切换转账已结清
  const settledMatch = pathname.match(/^\/api\/trips\/([^/]+)\/settled$/);
  if (settledMatch && method === 'POST') {
    const tripId = decodeURIComponent(settledMatch[1]);
    const body = await readJsonBody(req);
    const trip = await db.setTransferSettled(tripId, body.key, Boolean(body.settled));
    return sendJson(res, 200, { ok: true, trip });
  }

  return sendJson(res, 404, { ok: false, error: '接口不存在' });
}

const server = http.createServer(async (req, res) => {
  try {
    const urlObj = new URL(req.url || '/', `http://${req.headers.host || 'localhost'}`);

    if (urlObj.pathname.startsWith('/api/')) {
      return await handleApi(req, res, urlObj);
    }

    // 禁止通过静态路由读取服务端敏感文件
    const relPath = urlObj.pathname === '/' ? 'index.html' : urlObj.pathname.replace(/^\/+/, '');
    const forbidden = ['.env', 'db.js', 'server.js', 'package.json', 'package-lock.json', 'schema.sql'];
    if (forbidden.includes(relPath) || relPath.startsWith('node_modules')) {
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
  try {
    const cfg = await db.initDatabase();
    console.log(`MySQL 已连接并完成表结构初始化：${cfg.host}:${cfg.port}/${cfg.database}`);
  } catch (err) {
    console.error('\n[MySQL 连接失败]', err.message);
    console.error('请检查 trip-splitter/.env（可从 .env.example 复制）中的数据库配置：');
    console.error('  MYSQL_HOST / MYSQL_PORT / MYSQL_USER / MYSQL_PASSWORD / MYSQL_DATABASE\n');
    process.exit(1);
  }

  server.listen(PORT, '0.0.0.0', () => {
    console.log('\nAA出游记（MySQL 网页版）服务已启动！');
    console.log(`- 本机访问：http://localhost:${PORT}`);
    getLanAddresses().forEach((ip) => {
      console.log(`- 局域网 / 手机访问：http://${ip}:${PORT}`);
    });
    console.log('\n按 Ctrl+C 停止服务。\n');
  });
}

start();
