// 多币种实时汇率换算服务（面向境外/港澳台出游记账，零外部依赖）
// 主源：open.er-api.com（免费免 Key）；备源：api.frankfurter.app；离线兜底：内置参考汇率

const CURRENCIES = {
  CNY: { code: 'CNY', name: '人民币', symbol: '¥', decimals: 2, fallbackCnyPerUnit: 1 },
  HKD: { code: 'HKD', name: '港币', symbol: 'HK$', decimals: 2, fallbackCnyPerUnit: 0.92 },
  MOP: { code: 'MOP', name: '澳门元', symbol: 'MOP$', decimals: 2, fallbackCnyPerUnit: 0.89 },
  TWD: { code: 'TWD', name: '新台币', symbol: 'NT$', decimals: 2, fallbackCnyPerUnit: 0.225 },
  JPY: { code: 'JPY', name: '日元', symbol: 'JP¥', decimals: 0, fallbackCnyPerUnit: 0.048 },
  KRW: { code: 'KRW', name: '韩元', symbol: '₩', decimals: 0, fallbackCnyPerUnit: 0.0052 },
  THB: { code: 'THB', name: '泰铢', symbol: '฿', decimals: 2, fallbackCnyPerUnit: 0.21 },
  SGD: { code: 'SGD', name: '新加坡元', symbol: 'S$', decimals: 2, fallbackCnyPerUnit: 5.42 },
  MYR: { code: 'MYR', name: '马来西亚林吉特', symbol: 'RM', decimals: 2, fallbackCnyPerUnit: 1.63 },
  USD: { code: 'USD', name: '美元', symbol: '$', decimals: 2, fallbackCnyPerUnit: 7.22 },
  EUR: { code: 'EUR', name: '欧元', symbol: '€', decimals: 2, fallbackCnyPerUnit: 7.82 },
  GBP: { code: 'GBP', name: '英镑', symbol: '£', decimals: 2, fallbackCnyPerUnit: 9.18 },
  AUD: { code: 'AUD', name: '澳元', symbol: 'A$', decimals: 2, fallbackCnyPerUnit: 4.72 },
  CAD: { code: 'CAD', name: '加元', symbol: 'C$', decimals: 2, fallbackCnyPerUnit: 5.18 }
};

const ALIAS_MAP = {
  CNY: 'CNY', RMB: 'CNY', '人民币': 'CNY', '元': 'CNY', '块': 'CNY',
  HKD: 'HKD', '港币': 'HKD', '港元': 'HKD', '港纸': 'HKD', 'HK$': 'HKD',
  MOP: 'MOP', '澳门元': 'MOP', '澳门币': 'MOP', '葡币': 'MOP', 'MOP$': 'MOP',
  TWD: 'TWD', '台币': 'TWD', '新台币': 'TWD', 'NT$': 'TWD',
  JPY: 'JPY', '日元': 'JPY', '日币': 'JPY', '日圆': 'JPY', '円': 'JPY', 'JP¥': 'JPY',
  KRW: 'KRW', '韩元': 'KRW', '韩币': 'KRW', '₩': 'KRW',
  THB: 'THB', '泰铢': 'THB', '泰币': 'THB', '铢': 'THB', '฿': 'THB',
  SGD: { code: 'SGD' }.code, '新币': 'SGD', '坡币': 'SGD', '新加坡元': 'SGD', 'S$': 'SGD',
  MYR: 'MYR', '马币': 'MYR', '林吉特': 'MYR', '令吉': 'MYR', 'RM': 'MYR',
  USD: 'USD', '美元': 'USD', '美金': 'USD', '美刀': 'USD', '$': 'USD',
  EUR: 'EUR', '欧元': 'EUR', '欧': 'EUR', '€': 'EUR',
  GBP: 'GBP', '英镑': 'GBP', '镑': 'GBP', '£': 'GBP',
  AUD: 'AUD', '澳元': 'AUD', '澳币': 'AUD', 'A$': 'AUD',
  CAD: 'CAD', '加元': 'CAD', '加币': 'CAD', 'C$': 'CAD'
};

const CACHE_TTL_MS = 6 * 60 * 60 * 1000;
let rateCache = {
  cnyPerUnit: null, // { USD: 7.21, JPY: 0.0475, ... }
  fetchedAt: 0,
  source: 'fallback'
};

function normalizeCurrencyCode(raw) {
  if (!raw) return 'CNY';
  const trimmed = String(raw).trim();
  if (!trimmed) return 'CNY';
  const upper = trimmed.toUpperCase();
  if (CURRENCIES[upper]) return upper;
  if (ALIAS_MAP[upper]) return ALIAS_MAP[upper];
  if (ALIAS_MAP[trimmed]) return ALIAS_MAP[trimmed];
  for (const [k, v] of Object.entries(ALIAS_MAP)) {
    if (k.length >= 2 && trimmed.includes(k)) return v;
  }
  return 'CNY';
}

function getCurrencyMeta(code) {
  const norm = normalizeCurrencyCode(code);
  return CURRENCIES[norm] || CURRENCIES.CNY;
}

function buildFallbackMap() {
  const map = {};
  for (const [code, meta] of Object.entries(CURRENCIES)) {
    map[code] = meta.fallbackCnyPerUnit;
  }
  return map;
}

async function fetchJsonWithTimeout(url, timeoutMs = 5000) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(url, {
      signal: controller.signal,
      headers: { Accept: 'application/json' }
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return await res.json();
  } finally {
    clearTimeout(timer);
  }
}

async function refreshLiveRates() {
  // 主源：open.er-api.com (1 CNY = X 外币 => 1 外币 = 1/X CNY)
  try {
    const data = await fetchJsonWithTimeout('https://open.er-api.com/v6/latest/CNY', 5000);
    if (data && data.result === 'success' && data.rates) {
      const map = buildFallbackMap();
      for (const code of Object.keys(CURRENCIES)) {
        if (code === 'CNY') {
          map.CNY = 1;
        } else {
          const perCny = Number(data.rates[code]);
          if (Number.isFinite(perCny) && perCny > 0) {
            map[code] = Number((1 / perCny).toFixed(6));
          }
        }
      }
      rateCache = { cnyPerUnit: map, fetchedAt: Date.now(), source: 'live' };
      return rateCache;
    }
  } catch (_) {}

  // 备源：api.frankfurter.app
  try {
    const data = await fetchJsonWithTimeout('https://api.frankfurter.app/latest?from=CNY', 5000);
    if (data && data.rates) {
      const map = buildFallbackMap();
      for (const code of Object.keys(CURRENCIES)) {
        if (code === 'CNY') {
          map.CNY = 1;
        } else {
          const perCny = Number(data.rates[code]);
          if (Number.isFinite(perCny) && perCny > 0) {
            map[code] = Number((1 / perCny).toFixed(6));
          }
        }
      }
      rateCache = { cnyPerUnit: map, fetchedAt: Date.now(), source: 'live' };
      return rateCache;
    }
  } catch (_) {}

  if (!rateCache.cnyPerUnit) {
    rateCache = { cnyPerUnit: buildFallbackMap(), fetchedAt: Date.now(), source: 'fallback' };
  }
  return rateCache;
}

async function getRatesSnapshot(forceRefresh = false) {
  const now = Date.now();
  if (!forceRefresh && rateCache.cnyPerUnit && now - rateCache.fetchedAt < CACHE_TTL_MS) {
    return rateCache;
  }
  return refreshLiveRates();
}

async function convertToCny(amount, currencyRaw) {
  const code = normalizeCurrencyCode(currencyRaw);
  const meta = getCurrencyMeta(code);
  const num = Number(amount);
  if (!Number.isFinite(num) || num <= 0) {
    throw new Error('金额必须是大于 0 的数字');
  }
  const originalAmountCents = Math.round(num * 100);
  if (code === 'CNY') {
    return {
      currency: 'CNY',
      name: meta.name,
      symbol: meta.symbol,
      originalAmount: num,
      originalAmountCents,
      fxRate: 1,
      amountCents: originalAmountCents,
      amountYuan: Number((originalAmountCents / 100).toFixed(2)),
      source: 'exact'
    };
  }

  const snap = await getRatesSnapshot(false);
  const rate = Number(snap.cnyPerUnit[code]) || meta.fallbackCnyPerUnit;
  const amountCents = Math.max(1, Math.round(num * rate * 100));
  return {
    currency: code,
    name: meta.name,
    symbol: meta.symbol,
    originalAmount: num,
    originalAmountCents,
    fxRate: Number(rate.toFixed(6)),
    amountCents,
    amountYuan: Number((amountCents / 100).toFixed(2)),
    source: snap.source
  };
}

async function getSupportedRates() {
  const snap = await getRatesSnapshot(false);
  const items = Object.values(CURRENCIES).map((meta) => ({
    code: meta.code,
    name: meta.name,
    symbol: meta.symbol,
    decimals: meta.decimals,
    cnyPerUnit: Number(snap.cnyPerUnit[meta.code]) || meta.fallbackCnyPerUnit
  }));
  return {
    source: snap.source,
    fetchedAt: snap.fetchedAt,
    currencies: items
  };
}

function formatForeignAmount(originalAmountCents, currencyCode) {
  const meta = getCurrencyMeta(currencyCode);
  const val = Number(originalAmountCents || 0) / 100;
  if (meta.decimals === 0 && Math.abs(val - Math.round(val)) < 0.005) {
    return `${meta.symbol}${Math.round(val).toLocaleString('en-US')}`;
  }
  return `${meta.symbol}${val.toFixed(2)}`;
}

module.exports = {
  CURRENCIES,
  normalizeCurrencyCode,
  getCurrencyMeta,
  convertToCny,
  getSupportedRates,
  formatForeignAmount
};
