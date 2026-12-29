const crypto = require('crypto');

const DEFAULT_FALLBACK_PASSWORD = 'admin123';
const TOKEN_TTL_MS = 14 * 24 * 60 * 60 * 1000; // 14 天有效

function getAdminPassword() {
  return String(process.env.ADMIN_PASSWORD || '').trim() || DEFAULT_FALLBACK_PASSWORD;
}

function isUsingDefaultPassword() {
  return !String(process.env.ADMIN_PASSWORD || '').trim();
}

function getSigningSecret() {
  return crypto
    .createHash('sha256')
    .update('ai-trip-concierge::' + getAdminPassword())
    .digest('hex');
}

function signToken() {
  const payload = Buffer.from(
    JSON.stringify({
      role: 'admin',
      exp: Date.now() + TOKEN_TTL_MS
    })
  ).toString('base64url');

  const sig = crypto
    .createHmac('sha256', getSigningSecret())
    .update(payload)
    .digest('base64url');

  return `${payload}.${sig}`;
}

function verifyToken(token) {
  if (!token || typeof token !== 'string') return false;
  const parts = token.split('.');
  if (parts.length !== 2) return false;
  const [payload, sig] = parts;

  const expected = crypto
    .createHmac('sha256', getSigningSecret())
    .update(payload)
    .digest('base64url');

  const sigBuf = Buffer.from(sig);
  const expBuf = Buffer.from(expected);
  if (sigBuf.length !== expBuf.length || !crypto.timingSafeEqual(sigBuf, expBuf)) {
    return false;
  }

  try {
    const parsed = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'));
    return parsed && parsed.role === 'admin' && Number(parsed.exp) > Date.now();
  } catch (_) {
    return false;
  }
}

function verifyPassword(inputPassword) {
  const a = Buffer.from(String(inputPassword || ''));
  const b = Buffer.from(getAdminPassword());
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

function extractBearerToken(req) {
  const auth = req.headers.authorization || '';
  if (auth.startsWith('Bearer ')) {
    return auth.slice(7).trim();
  }
  return '';
}

function isAdminRequest(req) {
  return verifyToken(extractBearerToken(req));
}

function requireAdmin(req) {
  if (!isAdminRequest(req)) {
    const err = new Error('需要管理员权限，请先登录管理员账号');
    err.status = 401;
    throw err;
  }
}

module.exports = {
  isUsingDefaultPassword,
  verifyPassword,
  signToken,
  verifyToken,
  isAdminRequest,
  requireAdmin
};
