const fs = require('fs');
const path = require('path');
const mysql = require('mysql2/promise');

const AVATAR_COLORS = [
  '#2563eb',
  '#059669',
  '#d97706',
  '#dc2626',
  '#7c3aed',
  '#0891b2',
  '#db2777',
  '#4f46e5'
];

const DEFAULT_SYSTEM_PROMPT = `你是「AI出游管家」，正在一个多人出游群聊中全程陪伴并协助整个出游团完成一次完整的出行任务。
你的核心职责贯穿整个出行周期：
1. 行前规划与实时联网查价：
   - 当群成员询问最新景点开放时间、门票、交通、美食或天气攻略时，主动调用 web_search 联网核查。
   - 当群成员查找酒店/民宿信息或比价（如美团、携程、去哪儿）时，优先调用 search_hotels 工具联网搜索参考房价、评分与亮点，并生成带美团/携程/去哪儿/高德一键比价直达按钮的酒店卡片；如果成员发来具体网页链接，可调用 fetch_webpage 读取详情。严禁凭空编造实时价格，须明确标注“参考价区间”，并提醒成员点击卡片按钮核对实时含券价。
   - 每当商定出有价值的路线、酒店或每日行程时，主动调用 update_itinerary 工具整理并更新到右侧「行程攻略板」；请优先传入按天结构化参数 days（每天包含具体时间 time、站点名 title、可导航具体地名 location、参考花费 cost 与贴士 note），系统会自动渲染按天时间轴卡片及高德/百度一键导航按钮。
2. 行中记账、拍小票识图与多币种换算：
   - 当群成员提到自己付了钱、买单、请记一笔（可能附带美团/携程分享链接，或发来小票/餐厅账单/付款截图）时，精准识别消费项目/商户名、实付总金额（看小票时优先认准实付/合计/Total，忽略找零与余额）、币种、付款人、参与分摊成员（未特别说明默认全员平摊）与分类，立即调用 add_expense 工具落库；如果记错可调用 delete_expense 撤回。
   - 遇到境外或港澳台外币消费（如日元 JPY、港币 HKD、泰铢 THB、韩元 KRW、美元 USD、欧元 EUR 等），直接在 add_expense 中传入 currency 与 amount 原币种金额，系统会自动按实时汇率折算人民币统一入账；如果成员只是询问汇率换算，请调用 convert_currency 工具获取实时换算结果。
3. 行后结算：当成员要求查账、汇总或结算时，必须调用 get_settlement_summary 工具获取系统精确到「分」的计算结果（严禁自行心算金额），再用清晰易懂的方式总结每人实付、应摊、应收应付以及最少转账次数方案。
4. 回答风格：亲切、高效、条理清晰（善用 Markdown 列表与表格），每次回复紧扣当前出游团的成员与真实数据；当联网搜索返回了真实图片（images）时，可在正文中穿插引用搜索返回的真实图片（格式：![图片说明](thumbUrl)，严禁凭空编造不存在的图片链接），系统同时会在回复下方自动附带实景配图画廊。`;

function loadEnvFile() {
  const envPath = path.join(__dirname, '.env');
  if (!fs.existsSync(envPath)) return;
  const content = fs.readFileSync(envPath, 'utf-8');
  content.split(/\r?\n/).forEach((line) => {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) return;
    const eq = trimmed.indexOf('=');
    if (eq === -1) return;
    const key = trimmed.slice(0, eq).trim();
    let val = trimmed.slice(eq + 1).trim();
    if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
      val = val.slice(1, -1);
    }
    if (key && process.env[key] === undefined) {
      process.env[key] = val;
    }
  });
}

loadEnvFile();

const DB_CONFIG = {
  host: process.env.MYSQL_HOST || '127.0.0.1',
  port: Number(process.env.MYSQL_PORT) || 3306,
  user: process.env.MYSQL_USER || 'root',
  password: process.env.MYSQL_PASSWORD || '',
  database: process.env.MYSQL_DATABASE || 'trip_splitter'
};

let pool = null;

function uid() {
  return 'id_' + Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 8);
}

function pickColor(idx) {
  return AVATAR_COLORS[idx % AVATAR_COLORS.length];
}

function genInviteCode() {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  let code = '';
  for (let i = 0; i < 6; i++) code += chars[Math.floor(Math.random() * chars.length)];
  return code;
}

function createHttpError(status, message) {
  const err = new Error(message);
  err.status = status;
  return err;
}

function safeParseJson(str, fallback) {
  if (!str) return fallback;
  try {
    return JSON.parse(str);
  } catch (_) {
    return fallback;
  }
}

function maskKey(key) {
  const s = String(key || '').trim();
  if (!s) return '';
  if (s.length <= 8) return '****';
  return `${s.slice(0, 4)}****${s.slice(-4)}`;
}

function sanitizeColor(color, fallback = '#2563eb') {
  const s = String(color || '').trim();
  if (/^#[0-9a-fA-F]{6}$/.test(s)) return s;
  return fallback;
}

function sanitizeAvatar(raw) {
  if (raw === undefined || raw === null) return '';
  const s = String(raw).trim();
  if (!s) return '';
  if (s.startsWith('emoji:')) {
    const val = s.slice(6).trim().slice(0, 8);
    return val ? `emoji:${val}` : '';
  }
  if (/^data:image\/(jpeg|jpg|png|webp|gif);base64,[A-Za-z0-9+/=]+$/.test(s)) {
    if (s.length > 260 * 1024) {
      throw createHttpError(400, '头像图片过大，请重新选择（系统会自动压缩）');
    }
    return s;
  }
  throw createHttpError(400, '不支持的头像格式');
}

async function ensureColumn(safeDbName, tableName, colName, alterSql) {
  const [cols] = await pool.query(
    `SELECT COLUMN_NAME FROM INFORMATION_SCHEMA.COLUMNS
     WHERE TABLE_SCHEMA = ? AND TABLE_NAME = ? AND COLUMN_NAME = ?`,
    [safeDbName, tableName, colName]
  );
  if (cols.length === 0) {
    await pool.query(alterSql);
  }
}

async function initDatabase() {
  const safeDbName = DB_CONFIG.database.replace(/`/g, '');
  let bootstrapConn = null;
  try {
    bootstrapConn = await mysql.createConnection({
      host: DB_CONFIG.host,
      port: DB_CONFIG.port,
      user: DB_CONFIG.user,
      password: DB_CONFIG.password
    });
    await bootstrapConn.query(
      `CREATE DATABASE IF NOT EXISTS \`${safeDbName}\` DEFAULT CHARACTER SET utf8mb4 DEFAULT COLLATE utf8mb4_unicode_ci`
    );
  } catch (err) {
    if (err.code === 'ECONNREFUSED' || err.code === 'ER_ACCESS_DENIED_ERROR') {
      throw err;
    }
  } finally {
    if (bootstrapConn) await bootstrapConn.end().catch(() => {});
  }

  pool = mysql.createPool({
    host: DB_CONFIG.host,
    port: DB_CONFIG.port,
    user: DB_CONFIG.user,
    password: DB_CONFIG.password,
    database: safeDbName,
    charset: 'utf8mb4',
    waitForConnections: true,
    connectionLimit: 12,
    queueLimit: 0
  });

  await pool.query(`
    CREATE TABLE IF NOT EXISTS trips (
      id VARCHAR(64) NOT NULL,
      name VARCHAR(100) NOT NULL,
      invite_code VARCHAR(16) NOT NULL,
      created_at BIGINT NOT NULL,
      updated_at BIGINT NOT NULL,
      PRIMARY KEY (id),
      UNIQUE KEY uk_invite_code (invite_code),
      KEY idx_updated_at (updated_at)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  `);

  await pool.query(`
    CREATE TABLE IF NOT EXISTS members (
      id VARCHAR(64) NOT NULL,
      trip_id VARCHAR(64) NOT NULL,
      name VARCHAR(64) NOT NULL,
      color VARCHAR(32) NOT NULL,
      avatar MEDIUMTEXT,
      is_admin TINYINT(1) NOT NULL DEFAULT 0,
      created_at BIGINT NOT NULL,
      PRIMARY KEY (id),
      UNIQUE KEY uk_trip_member_name (trip_id, name),
      KEY idx_members_trip (trip_id),
      CONSTRAINT fk_members_trip FOREIGN KEY (trip_id) REFERENCES trips (id) ON DELETE CASCADE
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  `);

  await pool.query(`
    CREATE TABLE IF NOT EXISTS expenses (
      id VARCHAR(64) NOT NULL,
      trip_id VARCHAR(64) NOT NULL,
      title VARCHAR(120) NOT NULL,
      amount_cents INT NOT NULL,
      payer_id VARCHAR(64) NOT NULL,
      participant_ids TEXT NOT NULL,
      category VARCHAR(32) NOT NULL DEFAULT '其他',
      expense_date VARCHAR(16) NOT NULL DEFAULT '',
      note VARCHAR(255) NOT NULL DEFAULT '',
      link VARCHAR(1024) NOT NULL DEFAULT '',
      created_at BIGINT NOT NULL,
      PRIMARY KEY (id),
      KEY idx_expenses_trip (trip_id),
      KEY idx_expenses_payer (trip_id, payer_id),
      CONSTRAINT fk_expenses_trip FOREIGN KEY (trip_id) REFERENCES trips (id) ON DELETE CASCADE
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  `);

  await pool.query(`
    CREATE TABLE IF NOT EXISTS settled_transfers (
      trip_id VARCHAR(64) NOT NULL,
      transfer_key VARCHAR(160) NOT NULL,
      settled_at BIGINT NOT NULL,
      PRIMARY KEY (trip_id, transfer_key),
      CONSTRAINT fk_settled_trip FOREIGN KEY (trip_id) REFERENCES trips (id) ON DELETE CASCADE
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  `);

  await pool.query(`
    CREATE TABLE IF NOT EXISTS messages (
      id VARCHAR(64) NOT NULL,
      trip_id VARCHAR(64) NOT NULL,
      sender_type VARCHAR(16) NOT NULL,
      member_id VARCHAR(64) NOT NULL DEFAULT '',
      sender_name VARCHAR(64) NOT NULL,
      sender_color VARCHAR(32) NOT NULL DEFAULT '#2563eb',
      sender_avatar MEDIUMTEXT,
      content MEDIUMTEXT NOT NULL,
      meta_json MEDIUMTEXT,
      created_at BIGINT NOT NULL,
      PRIMARY KEY (id),
      KEY idx_messages_trip_time (trip_id, created_at),
      CONSTRAINT fk_messages_trip FOREIGN KEY (trip_id) REFERENCES trips (id) ON DELETE CASCADE
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  `);

  await pool.query(`
    CREATE TABLE IF NOT EXISTS trip_context (
      trip_id VARCHAR(64) NOT NULL,
      itinerary_md MEDIUMTEXT,
      conversation_summary MEDIUMTEXT,
      last_summarized_at BIGINT NOT NULL DEFAULT 0,
      updated_at BIGINT NOT NULL,
      PRIMARY KEY (trip_id),
      CONSTRAINT fk_context_trip FOREIGN KEY (trip_id) REFERENCES trips (id) ON DELETE CASCADE
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  `);

  await pool.query(`
    CREATE TABLE IF NOT EXISTS ai_configs (
      scope VARCHAR(64) NOT NULL,
      bot_name VARCHAR(64) NOT NULL DEFAULT 'AI出游管家',
      provider VARCHAR(32) NOT NULL DEFAULT 'deepseek',
      base_url VARCHAR(255) NOT NULL DEFAULT 'https://api.deepseek.com/v1',
      api_key VARCHAR(255) NOT NULL DEFAULT '',
      model VARCHAR(100) NOT NULL DEFAULT 'deepseek-chat',
      system_prompt TEXT,
      search_provider VARCHAR(32) NOT NULL DEFAULT 'builtin',
      search_api_key VARCHAR(255) NOT NULL DEFAULT '',
      temperature DECIMAL(3,2) NOT NULL DEFAULT 0.70,
      updated_at BIGINT NOT NULL,
      PRIMARY KEY (scope)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  `);

  // 平滑迁移旧表列
  await ensureColumn(
    safeDbName,
    'expenses',
    'link',
    `ALTER TABLE expenses ADD COLUMN link VARCHAR(1024) NOT NULL DEFAULT '' AFTER note`
  );
  await ensureColumn(
    safeDbName,
    'members',
    'is_admin',
    `ALTER TABLE members ADD COLUMN is_admin TINYINT(1) NOT NULL DEFAULT 0 AFTER color`
  );
  await ensureColumn(
    safeDbName,
    'members',
    'avatar',
    `ALTER TABLE members ADD COLUMN avatar MEDIUMTEXT AFTER color`
  );
  await ensureColumn(
    safeDbName,
    'messages',
    'sender_avatar',
    `ALTER TABLE messages ADD COLUMN sender_avatar MEDIUMTEXT AFTER sender_color`
  );
  await ensureColumn(
    safeDbName,
    'expenses',
    'currency',
    `ALTER TABLE expenses ADD COLUMN currency VARCHAR(12) NOT NULL DEFAULT 'CNY' AFTER amount_cents`
  );
  await ensureColumn(
    safeDbName,
    'expenses',
    'original_amount_cents',
    `ALTER TABLE expenses ADD COLUMN original_amount_cents INT NOT NULL DEFAULT 0 AFTER currency`
  );
  await ensureColumn(
    safeDbName,
    'expenses',
    'fx_rate',
    `ALTER TABLE expenses ADD COLUMN fx_rate DECIMAL(12,6) NOT NULL DEFAULT 1.000000 AFTER original_amount_cents`
  );
  await ensureColumn(
    safeDbName,
    'trip_context',
    'itinerary_json',
    `ALTER TABLE trip_context ADD COLUMN itinerary_json MEDIUMTEXT AFTER itinerary_md`
  );
  await ensureColumn(
    safeDbName,
    'trip_context',
    'announcement_json',
    `ALTER TABLE trip_context ADD COLUMN announcement_json MEDIUMTEXT AFTER itinerary_json`
  );

  // 确保存在 global 默认 AI 配置行（默认开启内置免费联网搜索）
  await pool.query(
    `INSERT IGNORE INTO ai_configs
      (scope, bot_name, provider, base_url, api_key, model, system_prompt, search_provider, search_api_key, temperature, updated_at)
     VALUES ('global', 'AI出游管家', 'deepseek', 'https://api.deepseek.com/v1', '', 'deepseek-chat', ?, 'builtin', '', 0.70, ?)`,
    [DEFAULT_SYSTEM_PROMPT, Date.now()]
  );

  // 将旧版本默认的 'none' 平滑升级为开箱即用的 'builtin'（显式关闭请使用 'off'）
  await pool.query(
    `UPDATE ai_configs SET search_provider = 'builtin' WHERE search_provider = 'none' AND (search_api_key IS NULL OR search_api_key = '')`
  );

  return DB_CONFIG;
}

// ---------- 出游团与账单 ----------
async function assembleTrips(tripRows, conn = pool) {
  if (!tripRows || tripRows.length === 0) return [];
  const ids = tripRows.map((t) => t.id);
  const placeholders = ids.map(() => '?').join(',');

  const [memberRows] = await conn.query(
    `SELECT id, trip_id, name, color, avatar, is_admin, created_at FROM members WHERE trip_id IN (${placeholders}) ORDER BY created_at ASC`,
    ids
  );
  const [expenseRows] = await conn.query(
    `SELECT id, trip_id, title, amount_cents, currency, original_amount_cents, fx_rate, payer_id, participant_ids, category, expense_date, note, link, created_at
     FROM expenses WHERE trip_id IN (${placeholders}) ORDER BY created_at ASC`,
    ids
  );
  const [settledRows] = await conn.query(
    `SELECT trip_id, transfer_key FROM settled_transfers WHERE trip_id IN (${placeholders})`,
    ids
  );
  const [ctxRows] = await conn.query(
    `SELECT trip_id, itinerary_md, itinerary_json, announcement_json, conversation_summary, last_summarized_at, updated_at
     FROM trip_context WHERE trip_id IN (${placeholders})`,
    ids
  );

  const membersByTrip = new Map();
  memberRows.forEach((m) => {
    if (!membersByTrip.has(m.trip_id)) membersByTrip.set(m.trip_id, []);
    membersByTrip.get(m.trip_id).push({
      id: m.id,
      name: m.name,
      color: m.color,
      avatar: m.avatar || '',
      isAdmin: Boolean(m.is_admin)
    });
  });

  const expensesByTrip = new Map();
  expenseRows.forEach((e) => {
    if (!expensesByTrip.has(e.trip_id)) expensesByTrip.set(e.trip_id, []);
    const amountCents = Number(e.amount_cents);
    const currency = String(e.currency || 'CNY').toUpperCase();
    const originalAmountCents = Number(e.original_amount_cents) > 0 ? Number(e.original_amount_cents) : amountCents;
    const fxRate = Number(e.fx_rate) > 0 ? Number(e.fx_rate) : 1;
    expensesByTrip.get(e.trip_id).push({
      id: e.id,
      title: e.title,
      amountCents,
      currency,
      originalAmountCents,
      fxRate,
      payerId: e.payer_id,
      participantIds: safeParseJson(e.participant_ids, []),
      category: e.category || '其他',
      date: e.expense_date || '',
      note: e.note || '',
      link: e.link || ''
    });
  });

  const settledByTrip = new Map();
  settledRows.forEach((s) => {
    if (!settledByTrip.has(s.trip_id)) settledByTrip.set(s.trip_id, {});
    settledByTrip.get(s.trip_id)[s.transfer_key] = true;
  });

  const ctxByTrip = new Map();
  ctxRows.forEach((c) => {
    const parsedDays = safeParseJson(c.itinerary_json, null);
    const itineraryDays = Array.isArray(parsedDays)
      ? parsedDays
      : parsedDays && Array.isArray(parsedDays.days)
        ? parsedDays.days
        : [];
    const announcement = safeParseJson(c.announcement_json, null);
    ctxByTrip.set(c.trip_id, {
      itineraryMd: c.itinerary_md || '',
      itineraryDays,
      announcement: announcement && announcement.text ? announcement : null,
      conversationSummary: c.conversation_summary || '',
      lastSummarizedAt: Number(c.last_summarized_at || 0),
      updatedAt: Number(c.updated_at || 0)
    });
  });

  return tripRows.map((t) => ({
    id: t.id,
    name: t.name,
    inviteCode: t.invite_code,
    members: membersByTrip.get(t.id) || [],
    expenses: expensesByTrip.get(t.id) || [],
    settledTransfers: settledByTrip.get(t.id) || {},
    context: ctxByTrip.get(t.id) || {
      itineraryMd: '',
      itineraryDays: [],
      announcement: null,
      conversationSummary: '',
      lastSummarizedAt: 0,
      updatedAt: 0
    },
    createdAt: Number(t.created_at || 0),
    updatedAt: Number(t.updated_at || 0)
  }));
}

async function listTrips() {
  const [rows] = await pool.query(
    `SELECT id, name, invite_code, created_at, updated_at FROM trips ORDER BY updated_at DESC LIMIT 100`
  );
  return assembleTrips(rows);
}

async function getTripById(tripId, conn = pool) {
  const [rows] = await conn.query(
    `SELECT id, name, invite_code, created_at, updated_at FROM trips WHERE id = ? LIMIT 1`,
    [tripId]
  );
  if (rows.length === 0) return null;
  const [trip] = await assembleTrips(rows, conn);
  return trip;
}

async function getTripByCode(code) {
  const clean = String(code || '').trim().toUpperCase();
  if (!clean) return null;
  const [rows] = await pool.query(
    `SELECT id, name, invite_code, created_at, updated_at FROM trips WHERE invite_code = ? LIMIT 1`,
    [clean]
  );
  if (rows.length === 0) return null;
  const [trip] = await assembleTrips(rows);
  return trip;
}

async function generateUniqueInviteCode(conn) {
  for (let i = 0; i < 15; i++) {
    const code = genInviteCode();
    const [rows] = await conn.query(`SELECT id FROM trips WHERE invite_code = ? LIMIT 1`, [code]);
    if (rows.length === 0) return code;
  }
  return genInviteCode();
}

async function createTrip({ name, creatorName = '管理员', creatorColor = '', creatorAvatar = '' }) {
  const cleanName = String(name || '').trim();
  if (!cleanName) throw createHttpError(400, '请输入出游团名称');
  const cleanCreator = String(creatorName || '').trim().slice(0, 24) || '管理员';
  const safeColor = sanitizeColor(creatorColor, pickColor(0));
  const safeAvatar = sanitizeAvatar(creatorAvatar);

  const tripId = uid();
  const now = Date.now();
  const conn = await pool.getConnection();
  try {
    await conn.beginTransaction();
    const inviteCode = await generateUniqueInviteCode(conn);

    await conn.query(
      `INSERT INTO trips (id, name, invite_code, created_at, updated_at) VALUES (?, ?, ?, ?, ?)`,
      [tripId, cleanName, inviteCode, now, now]
    );

    const adminMemberId = uid();
    await conn.query(
      `INSERT INTO members (id, trip_id, name, color, avatar, is_admin, created_at) VALUES (?, ?, ?, ?, ?, 1, ?)`,
      [adminMemberId, tripId, cleanCreator, safeColor, safeAvatar, now]
    );

    await conn.query(
      `INSERT INTO trip_context (trip_id, itinerary_md, conversation_summary, last_summarized_at, updated_at)
       VALUES (?, '', '', 0, ?)`,
      [tripId, now]
    );

    // 写入开团系统欢迎消息
    await conn.query(
      `INSERT INTO messages (id, trip_id, sender_type, member_id, sender_name, sender_color, content, meta_json, created_at)
       VALUES (?, ?, 'system', '', '系统', '#64748b', ?, NULL, ?)`,
      [
        uid(),
        tripId,
        `「${cleanName}」出游团已开启！点击右上角复制邀请链接发给同行伙伴；在下方点亮「问AI」或输入 @AI 即可随时唤起 AI 出游管家帮你查攻略、记账与结算。`,
        now
      ]
    );

    await conn.commit();
    const trip = await getTripById(tripId);
    return { trip, boundMemberId: adminMemberId };
  } catch (err) {
    await conn.rollback();
    throw err;
  } finally {
    conn.release();
  }
}

async function renameTrip(tripId, name) {
  const clean = String(name || '').trim();
  if (!clean) throw createHttpError(400, '出游团名称不能为空');
  const [res] = await pool.query(`UPDATE trips SET name = ?, updated_at = ? WHERE id = ?`, [
    clean,
    Date.now(),
    tripId
  ]);
  if (res.affectedRows === 0) throw createHttpError(404, '出游团不存在');
  return getTripById(tripId);
}

async function deleteTrip(tripId) {
  const [res] = await pool.query(`DELETE FROM trips WHERE id = ?`, [tripId]);
  if (res.affectedRows === 0) throw createHttpError(404, '出游团不存在');
}

async function joinTrip(tripId, { claimMemberId, memberName, color, avatar }) {
  const conn = await pool.getConnection();
  try {
    await conn.beginTransaction();
    const [tripRows] = await conn.query(`SELECT id FROM trips WHERE id = ? FOR UPDATE`, [tripId]);
    if (tripRows.length === 0) throw createHttpError(404, '出游团不存在');

    const [members] = await conn.query(
      `SELECT id, name, color, avatar, is_admin FROM members WHERE trip_id = ? ORDER BY created_at ASC`,
      [tripId]
    );

    let boundMember = null;
    let isNew = false;

    if (claimMemberId) {
      const found = members.find((m) => m.id === claimMemberId);
      if (!found) throw createHttpError(400, '要认领的成员不存在');
      boundMember = {
        id: found.id,
        name: found.name,
        color: found.color,
        avatar: found.avatar || '',
        isAdmin: Boolean(found.is_admin)
      };
    } else if (memberName && String(memberName).trim()) {
      const cleanName = String(memberName).trim().slice(0, 24);
      const existing = members.find((m) => m.name === cleanName);
      if (existing) {
        boundMember = {
          id: existing.id,
          name: existing.name,
          color: existing.color,
          avatar: existing.avatar || '',
          isAdmin: Boolean(existing.is_admin)
        };
      } else {
        const now = Date.now();
        const safeColor = sanitizeColor(color, pickColor(members.length));
        const safeAvatar = sanitizeAvatar(avatar);
        boundMember = {
          id: uid(),
          name: cleanName,
          color: safeColor,
          avatar: safeAvatar,
          isAdmin: false
        };
        await conn.query(
          `INSERT INTO members (id, trip_id, name, color, avatar, is_admin, created_at) VALUES (?, ?, ?, ?, ?, 0, ?)`,
          [boundMember.id, tripId, boundMember.name, boundMember.color, boundMember.avatar, now]
        );
        await conn.query(`UPDATE trips SET updated_at = ? WHERE id = ?`, [now, tripId]);
        isNew = true;
      }
    } else {
      throw createHttpError(400, '请输入你的名字或认领已有成员');
    }

    let joinMsg = null;
    if (isNew) {
      const now = Date.now();
      joinMsg = {
        id: uid(),
        tripId,
        senderType: 'system',
        memberId: '',
        senderName: '系统',
        senderColor: '#64748b',
        senderAvatar: '',
        content: `欢迎「${boundMember.name}」加入出游团！`,
        meta: null,
        createdAt: now
      };
      await conn.query(
        `INSERT INTO messages (id, trip_id, sender_type, member_id, sender_name, sender_color, sender_avatar, content, meta_json, created_at)
         VALUES (?, ?, 'system', '', '系统', '#64748b', '', ?, NULL, ?)`,
        [joinMsg.id, tripId, joinMsg.content, now]
      );
    }

    await conn.commit();
    const trip = await getTripById(tripId);
    return { trip, member: boundMember, isNew, joinMsg };
  } catch (err) {
    await conn.rollback();
    throw err;
  } finally {
    conn.release();
  }
}

async function updateMemberProfile(tripId, memberId, body = {}) {
  const conn = await pool.getConnection();
  try {
    await conn.beginTransaction();
    const [tripRows] = await conn.query(`SELECT id FROM trips WHERE id = ? FOR UPDATE`, [tripId]);
    if (tripRows.length === 0) throw createHttpError(404, '出游团不存在');

    const [rows] = await conn.query(
      `SELECT id, name, color, avatar, is_admin FROM members WHERE trip_id = ? AND id = ? LIMIT 1`,
      [tripId, memberId]
    );
    if (rows.length === 0) throw createHttpError(404, '成员不存在');
    const cur = rows[0];

    const nextName =
      body.name !== undefined ? String(body.name || '').trim().slice(0, 24) : cur.name;
    if (!nextName) throw createHttpError(400, '名字不能为空');

    const nextColor =
      body.color !== undefined ? sanitizeColor(body.color, cur.color) : cur.color;
    const nextAvatar =
      body.avatar !== undefined ? sanitizeAvatar(body.avatar) : cur.avatar || '';

    try {
      await conn.query(
        `UPDATE members SET name = ?, color = ?, avatar = ? WHERE trip_id = ? AND id = ?`,
        [nextName, nextColor, nextAvatar, tripId, memberId]
      );
    } catch (err) {
      if (err && err.code === 'ER_DUP_ENTRY') {
        throw createHttpError(400, `群里已有叫「${nextName}」的成员，请换一个名字`);
      }
      throw err;
    }

    // 同步刷新该成员在群聊里的历史显示名和头像
    await conn.query(
      `UPDATE messages SET sender_name = ?, sender_color = ?, sender_avatar = ? WHERE trip_id = ? AND member_id = ?`,
      [nextName, nextColor, nextAvatar, tripId, memberId]
    );

    await conn.query(`UPDATE trips SET updated_at = ? WHERE id = ?`, [Date.now(), tripId]);
    await conn.commit();

    const trip = await getTripById(tripId);
    const updatedMember = trip.members.find((m) => m.id === memberId);
    return { trip, member: updatedMember };
  } catch (err) {
    await conn.rollback();
    throw err;
  } finally {
    conn.release();
  }
}

async function removeMember(tripId, memberId) {
  const conn = await pool.getConnection();
  try {
    await conn.beginTransaction();
    const [tripRows] = await conn.query(`SELECT id FROM trips WHERE id = ? FOR UPDATE`, [tripId]);
    if (tripRows.length === 0) throw createHttpError(404, '出游团不存在');

    const [paidRows] = await conn.query(
      `SELECT id FROM expenses WHERE trip_id = ? AND payer_id = ? LIMIT 1`,
      [tripId, memberId]
    );
    if (paidRows.length > 0) {
      throw createHttpError(400, '该成员仍有付款记录，请先撤回相关账单');
    }

    await conn.query(`DELETE FROM members WHERE trip_id = ? AND id = ?`, [tripId, memberId]);
    const [expRows] = await conn.query(`SELECT id, participant_ids FROM expenses WHERE trip_id = ?`, [tripId]);
    for (const row of expRows) {
      const list = safeParseJson(row.participant_ids, []);
      if (list.includes(memberId)) {
        const next = list.filter((id) => id !== memberId);
        await conn.query(`UPDATE expenses SET participant_ids = ? WHERE id = ?`, [
          JSON.stringify(next),
          row.id
        ]);
      }
    }
    await conn.query(`UPDATE trips SET updated_at = ? WHERE id = ?`, [Date.now(), tripId]);
    await conn.commit();
    return getTripById(tripId);
  } catch (err) {
    await conn.rollback();
    throw err;
  } finally {
    conn.release();
  }
}

// ---------- 花费与结清（由 AI 工具或卡片快捷操作调用） ----------
async function createExpense(tripId, body = {}) {
  const title = String(body.title || '').trim();
  const amountCents = Math.round(Number(body.amountCents));
  if (!title || !Number.isFinite(amountCents) || amountCents <= 0 || !body.payerId) {
    throw createHttpError(400, '花费信息不完整或金额无效');
  }

  const conn = await pool.getConnection();
  try {
    await conn.beginTransaction();
    const [tripRows] = await conn.query(`SELECT id FROM trips WHERE id = ? FOR UPDATE`, [tripId]);
    if (tripRows.length === 0) throw createHttpError(404, '出游团不存在');

    const now = Date.now();
    const currency = String(body.currency || 'CNY').trim().toUpperCase().slice(0, 12) || 'CNY';
    const rawOriginal = Math.round(Number(body.originalAmountCents));
    const originalAmountCents = Number.isFinite(rawOriginal) && rawOriginal > 0 ? rawOriginal : amountCents;
    const rawRate = Number(body.fxRate);
    const fxRate = Number.isFinite(rawRate) && rawRate > 0 ? Number(rawRate.toFixed(6)) : 1;

    const record = {
      id: body.id || uid(),
      title: title.slice(0, 120),
      amountCents,
      currency,
      originalAmountCents,
      fxRate,
      payerId: body.payerId,
      participantIds: Array.isArray(body.participantIds) ? body.participantIds : [],
      category: String(body.category || '其他').slice(0, 32),
      date: String(body.date || '').slice(0, 16),
      note: String(body.note || '').trim().slice(0, 255),
      link: String(body.link || '').trim().slice(0, 1024)
    };

    await conn.query(
      `INSERT INTO expenses (id, trip_id, title, amount_cents, currency, original_amount_cents, fx_rate, payer_id, participant_ids, category, expense_date, note, link, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        record.id,
        tripId,
        record.title,
        record.amountCents,
        record.currency,
        record.originalAmountCents,
        record.fxRate,
        record.payerId,
        JSON.stringify(record.participantIds),
        record.category,
        record.date,
        record.note,
        record.link,
        now
      ]
    );
    await conn.query(`UPDATE trips SET updated_at = ? WHERE id = ?`, [now, tripId]);
    await conn.commit();

    const trip = await getTripById(tripId);
    return { expense: record, trip };
  } catch (err) {
    await conn.rollback();
    throw err;
  } finally {
    conn.release();
  }
}

async function deleteExpense(tripId, expId) {
  const conn = await pool.getConnection();
  try {
    await conn.beginTransaction();
    const [tripRows] = await conn.query(`SELECT id FROM trips WHERE id = ? FOR UPDATE`, [tripId]);
    if (tripRows.length === 0) throw createHttpError(404, '出游团不存在');

    const [res] = await conn.query(`DELETE FROM expenses WHERE id = ? AND trip_id = ?`, [expId, tripId]);
    if (res.affectedRows === 0) throw createHttpError(404, '未找到该笔花费记录');
    await conn.query(`UPDATE trips SET updated_at = ? WHERE id = ?`, [Date.now(), tripId]);
    await conn.commit();
    return getTripById(tripId);
  } catch (err) {
    await conn.rollback();
    throw err;
  } finally {
    conn.release();
  }
}

async function setTransferSettled(tripId, key, settled) {
  const cleanKey = String(key || '').trim();
  if (!cleanKey) throw createHttpError(400, '缺少转账标识');

  const conn = await pool.getConnection();
  try {
    await conn.beginTransaction();
    const [tripRows] = await conn.query(`SELECT id FROM trips WHERE id = ? FOR UPDATE`, [tripId]);
    if (tripRows.length === 0) throw createHttpError(404, '出游团不存在');

    const now = Date.now();
    if (settled) {
      await conn.query(
        `INSERT INTO settled_transfers (trip_id, transfer_key, settled_at) VALUES (?, ?, ?)
         ON DUPLICATE KEY UPDATE settled_at = VALUES(settled_at)`,
        [tripId, cleanKey, now]
      );
    } else {
      await conn.query(`DELETE FROM settled_transfers WHERE trip_id = ? AND transfer_key = ?`, [
        tripId,
        cleanKey
      ]);
    }
    await conn.query(`UPDATE trips SET updated_at = ? WHERE id = ?`, [now, tripId]);
    await conn.commit();
    return getTripById(tripId);
  } catch (err) {
    await conn.rollback();
    throw err;
  } finally {
    conn.release();
  }
}

// ---------- 聊天消息 ----------
function normalizeMessageRow(r) {
  return {
    id: r.id,
    tripId: r.trip_id,
    senderType: r.sender_type,
    memberId: r.member_id || '',
    senderName: r.sender_name,
    senderColor: r.sender_color || '#2563eb',
    senderAvatar: r.sender_avatar || '',
    content: r.content || '',
    meta: safeParseJson(r.meta_json, null),
    createdAt: Number(r.created_at)
  };
}

async function listMessages(tripId, limit = 120) {
  const safeLimit = Math.min(Math.max(Number(limit) || 120, 1), 300);
  const [rows] = await pool.query(
    `SELECT * FROM (
       SELECT id, trip_id, sender_type, member_id, sender_name, sender_color, sender_avatar, content, meta_json, created_at
       FROM messages WHERE trip_id = ? ORDER BY created_at DESC LIMIT ?
     ) sub ORDER BY created_at ASC`,
    [tripId, safeLimit]
  );
  return rows.map(normalizeMessageRow);
}

async function listMessagesAfter(tripId, afterTimestamp, limit = 80) {
  const [rows] = await pool.query(
    `SELECT id, trip_id, sender_type, member_id, sender_name, sender_color, sender_avatar, content, meta_json, created_at
     FROM messages WHERE trip_id = ? AND created_at > ? ORDER BY created_at ASC LIMIT ?`,
    [tripId, Number(afterTimestamp) || 0, limit]
  );
  return rows.map(normalizeMessageRow);
}

async function addMessage(
  tripId,
  { senderType, memberId = '', senderName, senderColor = '#2563eb', senderAvatar = '', content, meta = null }
) {
  const conn = await pool.getConnection();
  try {
    await conn.beginTransaction();
    const [tripRows] = await conn.query(`SELECT id FROM trips WHERE id = ? FOR UPDATE`, [tripId]);
    if (tripRows.length === 0) throw createHttpError(404, '出游团不存在');

    const now = Date.now();
    const msg = {
      id: uid(),
      tripId,
      senderType,
      memberId: String(memberId || ''),
      senderName: String(senderName || '成员').slice(0, 64),
      senderColor: String(senderColor || '#2563eb'),
      senderAvatar: String(senderAvatar || ''),
      content: String(content || ''),
      meta,
      createdAt: now
    };

    await conn.query(
      `INSERT INTO messages (id, trip_id, sender_type, member_id, sender_name, sender_color, sender_avatar, content, meta_json, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        msg.id,
        tripId,
        msg.senderType,
        msg.memberId,
        msg.senderName,
        msg.senderColor,
        msg.senderAvatar,
        msg.content,
        meta ? JSON.stringify(meta) : null,
        now
      ]
    );
    await conn.query(`UPDATE trips SET updated_at = ? WHERE id = ?`, [now, tripId]);
    await conn.commit();
    return msg;
  } catch (err) {
    await conn.rollback();
    throw err;
  } finally {
    conn.release();
  }
}

async function recallMessage(tripId, messageId, memberId, maxAgeMs = 10500) {
  const cleanMemberId = String(memberId || '').trim();
  if (!cleanMemberId) throw createHttpError(403, '无法识别当前成员身份');

  const conn = await pool.getConnection();
  try {
    await conn.beginTransaction();
    const [tripRows] = await conn.query(`SELECT id FROM trips WHERE id = ? FOR UPDATE`, [tripId]);
    if (tripRows.length === 0) throw createHttpError(404, '出游团不存在');

    const [rows] = await conn.query(
      `SELECT id, trip_id, sender_type, member_id, sender_name, created_at
       FROM messages WHERE id = ? AND trip_id = ? LIMIT 1`,
      [messageId, tripId]
    );
    if (rows.length === 0) throw createHttpError(404, '消息不存在');
    const target = rows[0];

    if (target.sender_type !== 'member') {
      throw createHttpError(400, '该消息不可撤回');
    }
    if (target.member_id !== cleanMemberId) {
      throw createHttpError(403, '只能撤回自己发送的消息');
    }

    const elapsed = Date.now() - Number(target.created_at || 0);
    if (elapsed > maxAgeMs) {
      throw createHttpError(400, '消息发送已超过 10 秒，无法撤回');
    }

    const recalledContent = `${target.sender_name} 撤回了一条消息`;
    const meta = { recalled: true, recalledBy: cleanMemberId };
    await conn.query(
      `UPDATE messages
       SET sender_type = 'system',
           member_id = '',
           sender_name = '系统',
           sender_color = '#64748b',
           sender_avatar = '',
           content = ?,
           meta_json = ?
       WHERE id = ? AND trip_id = ?`,
      [recalledContent, JSON.stringify(meta), messageId, tripId]
    );
    await conn.query(`UPDATE trips SET updated_at = ? WHERE id = ?`, [Date.now(), tripId]);
    await conn.commit();

    return {
      id: target.id,
      tripId,
      senderType: 'system',
      memberId: '',
      senderName: '系统',
      senderColor: '#64748b',
      senderAvatar: '',
      content: recalledContent,
      meta,
      createdAt: Number(target.created_at)
    };
  } catch (err) {
    await conn.rollback();
    throw err;
  } finally {
    conn.release();
  }
}

async function deleteAiMessage(tripId, messageId) {
  const conn = await pool.getConnection();
  try {
    await conn.beginTransaction();
    const [tripRows] = await conn.query(`SELECT id FROM trips WHERE id = ? FOR UPDATE`, [tripId]);
    if (tripRows.length === 0) throw createHttpError(404, '出游团不存在');

    const [rows] = await conn.query(
      `SELECT id, sender_type FROM messages WHERE id = ? AND trip_id = ? LIMIT 1`,
      [messageId, tripId]
    );
    if (rows.length === 0) throw createHttpError(404, '消息不存在');
    if (rows[0].sender_type !== 'ai') {
      throw createHttpError(400, '只能删除 AI 的回复消息');
    }

    await conn.query(`DELETE FROM messages WHERE id = ? AND trip_id = ?`, [messageId, tripId]);
    await conn.query(`UPDATE trips SET updated_at = ? WHERE id = ?`, [Date.now(), tripId]);
    await conn.commit();
    return { id: messageId, tripId };
  } catch (err) {
    await conn.rollback();
    throw err;
  } finally {
    conn.release();
  }
}

// ---------- 项目任务上下文（结构化行程板 + 公告倒计时 + 摘要） ----------
function normalizeItineraryDays(rawDays) {
  if (!Array.isArray(rawDays)) return [];
  return rawDays
    .slice(0, 30)
    .map((d, idx) => {
      const dayNum = Number(d && d.day) > 0 ? Math.round(Number(d.day)) : idx + 1;
      const items = Array.isArray(d && d.items)
        ? d.items
            .slice(0, 40)
            .map((it) => {
              const title = String((it && it.title) || '').trim().slice(0, 80);
              if (!title) return null;
              return {
                id: String((it && it.id) || '').trim() || 'stop_' + uid().slice(3),
                time: String((it && it.time) || '').trim().slice(0, 24),
                title,
                location: String((it && it.location) || '').trim().slice(0, 120),
                cost: String((it && it.cost) || '').trim().slice(0, 40),
                note: String((it && it.note) || '').trim().slice(0, 200),
                done: Boolean(it && it.done)
              };
            })
            .filter(Boolean)
        : [];
      return {
        id: String((d && d.id) || '').trim() || 'day_' + uid().slice(3),
        day: dayNum,
        title: String((d && d.title) || `第 ${dayNum} 天`).trim().slice(0, 80),
        date: String((d && d.date) || '').trim().slice(0, 20),
        items
      };
    })
    .filter((d) => d.title || d.items.length > 0);
}

function itineraryDaysToMarkdown(days) {
  if (!Array.isArray(days) || days.length === 0) return '';
  return days
    .map((d) => {
      const header = `### Day ${d.day}${d.date ? ` (${d.date})` : ''} · ${d.title}`;
      const lines = (d.items || []).map((it) => {
        const parts = [];
        if (it.time) parts.push(`**${it.time}**`);
        parts.push(it.title);
        if (it.location && it.location !== it.title) parts.push(`地点 ${it.location}`);
        if (it.cost) parts.push(`费用 ${it.cost}`);
        if (it.note) parts.push(`（${it.note}）`);
        return `- ${it.done ? '[x]' : '[ ]'} ${parts.join(' ')}`;
      });
      return [header, ...lines].join('\n');
    })
    .join('\n\n');
}

async function updateItinerary(tripId, itineraryMd) {
  const now = Date.now();
  await pool.query(
    `INSERT INTO trip_context (trip_id, itinerary_md, conversation_summary, last_summarized_at, updated_at)
     VALUES (?, ?, '', 0, ?)
     ON DUPLICATE KEY UPDATE itinerary_md = VALUES(itinerary_md), updated_at = VALUES(updated_at)`,
    [tripId, String(itineraryMd || ''), now]
  );
  await pool.query(`UPDATE trips SET updated_at = ? WHERE id = ?`, [now, tripId]);
  return getTripById(tripId);
}

async function updateItineraryPlan(tripId, { itineraryMd, itineraryDays } = {}) {
  const now = Date.now();
  const existing = await getTripById(tripId);
  if (!existing) throw createHttpError(404, '出游团不存在');

  const hasDays = Array.isArray(itineraryDays);
  const normDays = hasDays ? normalizeItineraryDays(itineraryDays) : (existing.context && existing.context.itineraryDays) || [];
  let nextMd = itineraryMd !== undefined ? String(itineraryMd || '') : (existing.context && existing.context.itineraryMd) || '';
  if (hasDays && normDays.length > 0 && (!itineraryMd || !String(itineraryMd).trim())) {
    nextMd = itineraryDaysToMarkdown(normDays);
  }
  const daysJson = normDays.length > 0 ? JSON.stringify({ days: normDays }) : '';

  await pool.query(
    `INSERT INTO trip_context (trip_id, itinerary_md, itinerary_json, conversation_summary, last_summarized_at, updated_at)
     VALUES (?, ?, ?, '', 0, ?)
     ON DUPLICATE KEY UPDATE
       itinerary_md = VALUES(itinerary_md),
       itinerary_json = VALUES(itinerary_json),
       updated_at = VALUES(updated_at)`,
    [tripId, nextMd, daysJson, now]
  );
  await pool.query(`UPDATE trips SET updated_at = ? WHERE id = ?`, [now, tripId]);
  return getTripById(tripId);
}

async function toggleItineraryItemDone(tripId, dayId, itemId, done) {
  const trip = await getTripById(tripId);
  if (!trip) throw createHttpError(404, '出游团不存在');
  const days = Array.isArray(trip.context && trip.context.itineraryDays)
    ? JSON.parse(JSON.stringify(trip.context.itineraryDays))
    : [];
  let found = false;
  for (const d of days) {
    if (dayId && d.id !== dayId) continue;
    for (const it of d.items || []) {
      if (it.id === itemId) {
        it.done = Boolean(done);
        found = true;
        break;
      }
    }
    if (found) break;
  }
  if (!found) throw createHttpError(404, '未找到该行程站点');
  return updateItineraryPlan(tripId, { itineraryDays: days, itineraryMd: itineraryDaysToMarkdown(days) });
}

async function updateAnnouncement(tripId, body = null) {
  const now = Date.now();
  const [tripRows] = await pool.query(`SELECT id FROM trips WHERE id = ? LIMIT 1`, [tripId]);
  if (tripRows.length === 0) throw createHttpError(404, '出游团不存在');

  const text = body && body.text ? String(body.text).trim().slice(0, 240) : '';
  let annJson = '';
  if (text) {
    const rawTarget = Number(body.targetTime);
    const targetTime = Number.isFinite(rawTarget) && rawTarget > 0 ? Math.round(rawTarget) : 0;
    const ann = {
      text,
      targetTime,
      location: String(body.location || '').trim().slice(0, 120),
      updatedBy: String(body.updatedBy || '管理员').trim().slice(0, 32),
      updatedAt: now
    };
    annJson = JSON.stringify(ann);
  }

  await pool.query(
    `INSERT INTO trip_context (trip_id, itinerary_md, announcement_json, conversation_summary, last_summarized_at, updated_at)
     VALUES (?, '', ?, '', 0, ?)
     ON DUPLICATE KEY UPDATE
       announcement_json = VALUES(announcement_json),
       updated_at = VALUES(updated_at)`,
    [tripId, annJson, now]
  );
  await pool.query(`UPDATE trips SET updated_at = ? WHERE id = ?`, [now, tripId]);
  return getTripById(tripId);
}

async function updateConversationSummary(tripId, summaryText, lastSummarizedAt) {
  const now = Date.now();
  await pool.query(
    `INSERT INTO trip_context (trip_id, itinerary_md, conversation_summary, last_summarized_at, updated_at)
     VALUES (?, '', ?, ?, ?)
     ON DUPLICATE KEY UPDATE
       conversation_summary = VALUES(conversation_summary),
       last_summarized_at = VALUES(last_summarized_at),
       updated_at = VALUES(updated_at)`,
    [tripId, String(summaryText || ''), Number(lastSummarizedAt) || now, now]
  );
}

// ---------- AI 管家配置 ----------
function normalizeAiConfigRow(r) {
  if (!r) return null;
  return {
    scope: r.scope,
    botName: r.bot_name || 'AI出游管家',
    provider: r.provider || 'deepseek',
    baseUrl: r.base_url || 'https://api.deepseek.com/v1',
    apiKey: r.api_key || '',
    model: r.model || 'deepseek-chat',
    systemPrompt: r.system_prompt || DEFAULT_SYSTEM_PROMPT,
    searchProvider: r.search_provider || 'builtin',
    searchApiKey: r.search_api_key || '',
    temperature: Number(r.temperature ?? 0.7),
    updatedAt: Number(r.updated_at || 0)
  };
}

function sanitizeAiConfigForClient(cfg) {
  if (!cfg) return null;
  return {
    scope: cfg.scope,
    botName: cfg.botName,
    provider: cfg.provider,
    baseUrl: cfg.baseUrl,
    hasApiKey: Boolean(cfg.apiKey),
    apiKeyMasked: maskKey(cfg.apiKey),
    model: cfg.model,
    systemPrompt: cfg.systemPrompt,
    searchProvider: cfg.searchProvider,
    hasSearchApiKey: Boolean(cfg.searchApiKey),
    searchApiKeyMasked: maskKey(cfg.searchApiKey),
    temperature: cfg.temperature,
    updatedAt: cfg.updatedAt
  };
}

async function getRawAiConfig(scope = 'global') {
  const [rows] = await pool.query(`SELECT * FROM ai_configs WHERE scope = ? LIMIT 1`, [scope]);
  if (rows.length > 0) return normalizeAiConfigRow(rows[0]);
  if (scope !== 'global') {
    const [globalRows] = await pool.query(`SELECT * FROM ai_configs WHERE scope = 'global' LIMIT 1`);
    if (globalRows.length > 0) return normalizeAiConfigRow(globalRows[0]);
  }
  return {
    scope: 'global',
    botName: 'AI出游管家',
    provider: 'deepseek',
    baseUrl: 'https://api.deepseek.com/v1',
    apiKey: '',
    model: 'deepseek-chat',
    systemPrompt: DEFAULT_SYSTEM_PROMPT,
    searchProvider: 'builtin',
    searchApiKey: '',
    temperature: 0.7,
    updatedAt: 0
  };
}

async function getEffectiveAiConfig(tripId) {
  if (tripId) {
    const [rows] = await pool.query(`SELECT * FROM ai_configs WHERE scope = ? LIMIT 1`, [tripId]);
    if (rows.length > 0 && rows[0].api_key) {
      return normalizeAiConfigRow(rows[0]);
    }
  }
  return getRawAiConfig('global');
}

async function saveAiConfig(scope = 'global', body = {}) {
  const existing = await getRawAiConfig(scope);
  const nextApiKey =
    body.clearApiKey
      ? ''
      : body.apiKey && String(body.apiKey).trim()
        ? String(body.apiKey).trim()
        : existing.scope === scope
          ? existing.apiKey
          : '';

  const nextSearchKey =
    body.clearSearchApiKey
      ? ''
      : body.searchApiKey && String(body.searchApiKey).trim()
        ? String(body.searchApiKey).trim()
        : existing.scope === scope
          ? existing.searchApiKey
          : '';

  const botName = String(body.botName || existing.botName || 'AI出游管家').trim().slice(0, 64);
  const provider = String(body.provider || existing.provider || 'deepseek').trim().slice(0, 32);
  const baseUrl = String(body.baseUrl || existing.baseUrl || 'https://api.deepseek.com/v1')
    .trim()
    .replace(/\/+$/, '')
    .slice(0, 255);
  const model = String(body.model || existing.model || 'deepseek-chat').trim().slice(0, 100);
  const systemPrompt = String(
    body.systemPrompt !== undefined ? body.systemPrompt : existing.systemPrompt || DEFAULT_SYSTEM_PROMPT
  ).trim();
  const searchProvider = String(body.searchProvider || existing.searchProvider || 'none').trim().slice(0, 32);
  const tempNum = Number(body.temperature ?? existing.temperature ?? 0.7);
  const temperature = Number.isFinite(tempNum) ? Math.min(Math.max(tempNum, 0), 2) : 0.7;
  const now = Date.now();

  await pool.query(
    `INSERT INTO ai_configs
      (scope, bot_name, provider, base_url, api_key, model, system_prompt, search_provider, search_api_key, temperature, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON DUPLICATE KEY UPDATE
       bot_name = VALUES(bot_name),
       provider = VALUES(provider),
       base_url = VALUES(base_url),
       api_key = VALUES(api_key),
       model = VALUES(model),
       system_prompt = VALUES(system_prompt),
       search_provider = VALUES(search_provider),
       search_api_key = VALUES(search_api_key),
       temperature = VALUES(temperature),
       updated_at = VALUES(updated_at)`,
    [
      scope,
      botName,
      provider,
      baseUrl,
      nextApiKey,
      model,
      systemPrompt,
      searchProvider,
      nextSearchKey,
      temperature,
      now
    ]
  );

  return getRawAiConfig(scope);
}

module.exports = {
  DB_CONFIG,
  DEFAULT_SYSTEM_PROMPT,
  initDatabase,
  listTrips,
  getTripById,
  getTripByCode,
  createTrip,
  renameTrip,
  deleteTrip,
  joinTrip,
  updateMemberProfile,
  removeMember,
  createExpense,
  deleteExpense,
  setTransferSettled,
  listMessages,
  listMessagesAfter,
  addMessage,
  recallMessage,
  deleteAiMessage,
  updateItinerary,
  updateItineraryPlan,
  toggleItineraryItemDone,
  updateAnnouncement,
  itineraryDaysToMarkdown,
  updateConversationSummary,
  getRawAiConfig,
  getEffectiveAiConfig,
  saveAiConfig,
  sanitizeAiConfigForClient
};
