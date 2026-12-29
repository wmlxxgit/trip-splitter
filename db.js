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

// 轻量读取同目录下的 .env 文件（已有系统环境变量时优先使用系统环境变量）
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
  for (let i = 0; i < 6; i++) {
    code += chars[Math.floor(Math.random() * chars.length)];
  }
  return code;
}

function createHttpError(status, message) {
  const err = new Error(message);
  err.status = status;
  return err;
}

function safeParseArray(str) {
  try {
    const parsed = JSON.parse(str);
    return Array.isArray(parsed) ? parsed : [];
  } catch (_) {
    return [];
  }
}

async function initDatabase() {
  // 1. 先连接服务器并尝试自动建库（若账号无 CREATE DATABASE 权限则忽略，直接连指定库）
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
    // 某些云数据库子账号没有建库权限，忽略后直接连目标库
    if (err.code === 'ECONNREFUSED' || err.code === 'ER_ACCESS_DENIED_ERROR') {
      throw err;
    }
  } finally {
    if (bootstrapConn) await bootstrapConn.end().catch(() => {});
  }

  // 2. 创建连接池
  pool = mysql.createPool({
    host: DB_CONFIG.host,
    port: DB_CONFIG.port,
    user: DB_CONFIG.user,
    password: DB_CONFIG.password,
    database: safeDbName,
    charset: 'utf8mb4',
    waitForConnections: true,
    connectionLimit: 10,
    queueLimit: 0
  });

  // 3. 自动建表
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

  // 平滑迁移：若旧表尚未包含 link 字段则自动补充
  const [linkCols] = await pool.query(
    `SELECT COLUMN_NAME FROM INFORMATION_SCHEMA.COLUMNS
     WHERE TABLE_SCHEMA = ? AND TABLE_NAME = 'expenses' AND COLUMN_NAME = 'link'`,
    [safeDbName]
  );
  if (linkCols.length === 0) {
    await pool.query(
      `ALTER TABLE expenses ADD COLUMN link VARCHAR(1024) NOT NULL DEFAULT '' AFTER note`
    );
  }

  await pool.query(`
    CREATE TABLE IF NOT EXISTS settled_transfers (
      trip_id VARCHAR(64) NOT NULL,
      transfer_key VARCHAR(160) NOT NULL,
      settled_at BIGINT NOT NULL,
      PRIMARY KEY (trip_id, transfer_key),
      CONSTRAINT fk_settled_trip FOREIGN KEY (trip_id) REFERENCES trips (id) ON DELETE CASCADE
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  `);

  return DB_CONFIG;
}

async function assembleTrips(tripRows, conn = pool) {
  if (!tripRows || tripRows.length === 0) return [];
  const ids = tripRows.map((t) => t.id);
  const placeholders = ids.map(() => '?').join(',');

  const [memberRows] = await conn.query(
    `SELECT id, trip_id, name, color, created_at FROM members WHERE trip_id IN (${placeholders}) ORDER BY created_at ASC`,
    ids
  );
  const [expenseRows] = await conn.query(
    `SELECT id, trip_id, title, amount_cents, payer_id, participant_ids, category, expense_date, note, link, created_at
     FROM expenses WHERE trip_id IN (${placeholders}) ORDER BY created_at ASC`,
    ids
  );
  const [settledRows] = await conn.query(
    `SELECT trip_id, transfer_key FROM settled_transfers WHERE trip_id IN (${placeholders})`,
    ids
  );

  const membersByTrip = new Map();
  memberRows.forEach((m) => {
    if (!membersByTrip.has(m.trip_id)) membersByTrip.set(m.trip_id, []);
    membersByTrip.get(m.trip_id).push({
      id: m.id,
      name: m.name,
      color: m.color
    });
  });

  const expensesByTrip = new Map();
  expenseRows.forEach((e) => {
    if (!expensesByTrip.has(e.trip_id)) expensesByTrip.set(e.trip_id, []);
    expensesByTrip.get(e.trip_id).push({
      id: e.id,
      title: e.title,
      amountCents: Number(e.amount_cents),
      payerId: e.payer_id,
      participantIds: safeParseArray(e.participant_ids),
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

  return tripRows.map((t) => ({
    id: t.id,
    name: t.name,
    inviteCode: t.invite_code,
    members: membersByTrip.get(t.id) || [],
    expenses: expensesByTrip.get(t.id) || [],
    settledTransfers: settledByTrip.get(t.id) || {},
    updatedAt: Number(t.updated_at)
  }));
}

async function listTrips(filterIds = null) {
  let rows;
  if (Array.isArray(filterIds)) {
    if (filterIds.length === 0) return [];
    const placeholders = filterIds.map(() => '?').join(',');
    [rows] = await pool.query(
      `SELECT id, name, invite_code, updated_at FROM trips WHERE id IN (${placeholders}) ORDER BY updated_at DESC`,
      filterIds
    );
  } else {
    [rows] = await pool.query(
      `SELECT id, name, invite_code, updated_at FROM trips ORDER BY updated_at DESC LIMIT 100`
    );
  }
  return assembleTrips(rows);
}

async function getTripById(tripId, conn = pool) {
  const [rows] = await conn.query(
    `SELECT id, name, invite_code, updated_at FROM trips WHERE id = ? LIMIT 1`,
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
    `SELECT id, name, invite_code, updated_at FROM trips WHERE invite_code = ? LIMIT 1`,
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

async function createTrip(body = {}) {
  const name = String(body.name || '').trim() || '我的出行';
  const creatorName = String(body.creatorName || '').trim();
  const tripId = body.id || uid();
  const now = Date.now();

  const conn = await pool.getConnection();
  try {
    await conn.beginTransaction();
    const inviteCode = await generateUniqueInviteCode(conn);

    await conn.query(
      `INSERT INTO trips (id, name, invite_code, created_at, updated_at) VALUES (?, ?, ?, ?, ?)`,
      [tripId, name, inviteCode, now, now]
    );

    const membersToInsert = [];
    if (Array.isArray(body.members) && body.members.length > 0) {
      body.members.forEach((m, idx) => {
        membersToInsert.push({
          id: m.id || uid(),
          name: String(m.name || '').trim() || `成员${idx + 1}`,
          color: m.color || pickColor(idx),
          createdAt: now + idx
        });
      });
    } else if (creatorName) {
      membersToInsert.push({
        id: uid(),
        name: creatorName,
        color: pickColor(0),
        createdAt: now
      });
    }

    for (const m of membersToInsert) {
      await conn.query(
        `INSERT INTO members (id, trip_id, name, color, created_at) VALUES (?, ?, ?, ?, ?)`,
        [m.id, tripId, m.name, m.color, m.createdAt]
      );
    }

    if (Array.isArray(body.expenses) && body.expenses.length > 0) {
      for (let i = 0; i < body.expenses.length; i++) {
        const e = body.expenses[i];
        const amountCents = Math.round(Number(e.amountCents));
        if (!e.title || !Number.isFinite(amountCents) || amountCents <= 0 || !e.payerId) continue;
        await conn.query(
          `INSERT INTO expenses (id, trip_id, title, amount_cents, payer_id, participant_ids, category, expense_date, note, link, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          [
            e.id || uid(),
            tripId,
            String(e.title).trim(),
            amountCents,
            e.payerId,
            JSON.stringify(Array.isArray(e.participantIds) ? e.participantIds : []),
            e.category || '其他',
            e.date || '',
            String(e.note || '').trim(),
            String(e.link || '').trim().slice(0, 1024),
            now + i
          ]
        );
      }
    }

    if (body.settledTransfers && typeof body.settledTransfers === 'object') {
      for (const [k, v] of Object.entries(body.settledTransfers)) {
        if (!v) continue;
        await conn.query(
          `INSERT IGNORE INTO settled_transfers (trip_id, transfer_key, settled_at) VALUES (?, ?, ?)`,
          [tripId, k, now]
        );
      }
    }

    await conn.commit();
    const trip = await getTripById(tripId);
    const boundMemberId = creatorName && membersToInsert[0] ? membersToInsert[0].id : '';
    return { trip, boundMemberId };
  } catch (err) {
    await conn.rollback();
    throw err;
  } finally {
    conn.release();
  }
}

async function renameTrip(tripId, name) {
  const clean = String(name || '').trim();
  if (!clean) throw createHttpError(400, '行程名称不能为空');
  const [res] = await pool.query(`UPDATE trips SET name = ?, updated_at = ? WHERE id = ?`, [
    clean,
    Date.now(),
    tripId
  ]);
  if (res.affectedRows === 0) throw createHttpError(404, '行程不存在或已被删除');
  return getTripById(tripId);
}

async function deleteTrip(tripId) {
  const [res] = await pool.query(`DELETE FROM trips WHERE id = ?`, [tripId]);
  if (res.affectedRows === 0) throw createHttpError(404, '行程不存在或已被删除');
}

async function joinTrip(tripId, { claimMemberId, memberName }) {
  const conn = await pool.getConnection();
  try {
    await conn.beginTransaction();
    const [tripRows] = await conn.query(`SELECT id FROM trips WHERE id = ? FOR UPDATE`, [tripId]);
    if (tripRows.length === 0) throw createHttpError(404, '行程不存在');

    const [members] = await conn.query(
      `SELECT id, name FROM members WHERE trip_id = ? ORDER BY created_at ASC`,
      [tripId]
    );

    let boundMemberId = '';
    if (claimMemberId) {
      const target = members.find((m) => m.id === claimMemberId);
      if (!target) throw createHttpError(400, '要认领的成员不存在');
      boundMemberId = target.id;
    } else if (memberName && String(memberName).trim()) {
      const cleanName = String(memberName).trim();
      const existing = members.find((m) => m.name === cleanName);
      if (existing) {
        boundMemberId = existing.id;
      } else {
        const now = Date.now();
        boundMemberId = uid();
        await conn.query(
          `INSERT INTO members (id, trip_id, name, color, created_at) VALUES (?, ?, ?, ?, ?)`,
          [boundMemberId, tripId, cleanName, pickColor(members.length), now]
        );
        await conn.query(`UPDATE trips SET updated_at = ? WHERE id = ?`, [now, tripId]);
      }
    }

    await conn.commit();
    const trip = await getTripById(tripId);
    return { trip, boundMemberId };
  } catch (err) {
    await conn.rollback();
    throw err;
  } finally {
    conn.release();
  }
}

async function addMember(tripId, name) {
  const cleanName = String(name || '').trim();
  if (!cleanName) throw createHttpError(400, '请输入成员昵称');

  const conn = await pool.getConnection();
  try {
    await conn.beginTransaction();
    const [tripRows] = await conn.query(`SELECT id FROM trips WHERE id = ? FOR UPDATE`, [tripId]);
    if (tripRows.length === 0) throw createHttpError(404, '行程不存在');

    const [existing] = await conn.query(`SELECT id FROM members WHERE trip_id = ? AND name = ? LIMIT 1`, [
      tripId,
      cleanName
    ]);
    if (existing.length > 0) throw createHttpError(400, `成员「${cleanName}」已存在`);

    const [[countRow]] = await conn.query(`SELECT COUNT(*) AS cnt FROM members WHERE trip_id = ?`, [tripId]);
    const now = Date.now();
    const member = {
      id: uid(),
      name: cleanName,
      color: pickColor(Number(countRow.cnt || 0))
    };

    await conn.query(
      `INSERT INTO members (id, trip_id, name, color, created_at) VALUES (?, ?, ?, ?, ?)`,
      [member.id, tripId, member.name, member.color, now]
    );
    await conn.query(`UPDATE trips SET updated_at = ? WHERE id = ?`, [now, tripId]);

    await conn.commit();
    const trip = await getTripById(tripId);
    return { member, trip };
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
    if (tripRows.length === 0) throw createHttpError(404, '行程不存在');

    const [paidRows] = await conn.query(
      `SELECT id FROM expenses WHERE trip_id = ? AND payer_id = ? LIMIT 1`,
      [tripId, memberId]
    );
    if (paidRows.length > 0) {
      throw createHttpError(400, '该成员仍有付款记录，请先修改或删除相关花费');
    }

    await conn.query(`DELETE FROM members WHERE trip_id = ? AND id = ?`, [tripId, memberId]);

    // 从各笔消费的参与分摊列表中移除该成员
    const [expRows] = await conn.query(`SELECT id, participant_ids FROM expenses WHERE trip_id = ?`, [tripId]);
    for (const row of expRows) {
      const list = safeParseArray(row.participant_ids);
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
    if (tripRows.length === 0) throw createHttpError(404, '行程不存在');

    const now = Date.now();
    const record = {
      id: body.id || uid(),
      title,
      amountCents,
      payerId: body.payerId,
      participantIds: Array.isArray(body.participantIds) ? body.participantIds : [],
      category: body.category || '其他',
      date: body.date || '',
      note: String(body.note || '').trim(),
      link: String(body.link || '').trim().slice(0, 1024)
    };

    await conn.query(
      `INSERT INTO expenses (id, trip_id, title, amount_cents, payer_id, participant_ids, category, expense_date, note, link, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        record.id,
        tripId,
        record.title,
        record.amountCents,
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

async function updateExpense(tripId, expId, body = {}) {
  const title = String(body.title || '').trim();
  const amountCents = Math.round(Number(body.amountCents));
  if (!title || !Number.isFinite(amountCents) || amountCents <= 0 || !body.payerId) {
    throw createHttpError(400, '花费信息不完整或金额无效');
  }

  const conn = await pool.getConnection();
  try {
    await conn.beginTransaction();
    const [tripRows] = await conn.query(`SELECT id FROM trips WHERE id = ? FOR UPDATE`, [tripId]);
    if (tripRows.length === 0) throw createHttpError(404, '行程不存在');

    const [res] = await conn.query(
      `UPDATE expenses
       SET title = ?, amount_cents = ?, payer_id = ?, participant_ids = ?, category = ?, expense_date = ?, note = ?, link = ?
       WHERE id = ? AND trip_id = ?`,
      [
        title,
        amountCents,
        body.payerId,
        JSON.stringify(Array.isArray(body.participantIds) ? body.participantIds : []),
        body.category || '其他',
        body.date || '',
        String(body.note || '').trim(),
        String(body.link || '').trim().slice(0, 1024),
        expId,
        tripId
      ]
    );
    if (res.affectedRows === 0) throw createHttpError(404, '该花费记录不存在');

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

async function deleteExpense(tripId, expId) {
  const conn = await pool.getConnection();
  try {
    await conn.beginTransaction();
    const [tripRows] = await conn.query(`SELECT id FROM trips WHERE id = ? FOR UPDATE`, [tripId]);
    if (tripRows.length === 0) throw createHttpError(404, '行程不存在');

    await conn.query(`DELETE FROM expenses WHERE id = ? AND trip_id = ?`, [expId, tripId]);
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
  if (!cleanKey) throw createHttpError(400, '缺少转账 key');

  const conn = await pool.getConnection();
  try {
    await conn.beginTransaction();
    const [tripRows] = await conn.query(`SELECT id FROM trips WHERE id = ? FOR UPDATE`, [tripId]);
    if (tripRows.length === 0) throw createHttpError(404, '行程不存在');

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

module.exports = {
  DB_CONFIG,
  initDatabase,
  listTrips,
  getTripById,
  getTripByCode,
  createTrip,
  renameTrip,
  deleteTrip,
  joinTrip,
  addMember,
  removeMember,
  createExpense,
  updateExpense,
  deleteExpense,
  setTransferSettled
};
