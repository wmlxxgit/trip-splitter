const fs = require('fs');
const path = require('path');
const db = require('./db');
const sse = require('./sse');
const fx = require('./fx');
const { computeSettlement, formatYuan } = require('./settlement');

const UPLOADS_DIR = path.join(__dirname, 'uploads');
const UPLOAD_URL_REGEX = /^\/uploads\/([a-zA-Z0-9_-]+)\/([a-zA-Z0-9_-]+\.(jpg|jpeg|png|webp|gif))$/i;

function loadUploadAsDataUrl(urlPath) {
  const m = String(urlPath || '').trim().match(UPLOAD_URL_REGEX);
  if (!m) return '';
  const full = path.resolve(UPLOADS_DIR, m[1], m[2]);
  if (!full.startsWith(UPLOADS_DIR) || !fs.existsSync(full)) return '';
  try {
    const buf = fs.readFileSync(full);
    const ext = m[3].toLowerCase();
    const mime = ext === 'jpg' || ext === 'jpeg' ? 'image/jpeg' : `image/${ext}`;
    return `data:${mime};base64,${buf.toString('base64')}`;
  } catch (_) {
    return '';
  }
}

function isKnownTextOnlyModel(model) {
  const m = String(model || '').toLowerCase();
  return /^deepseek-(chat|reasoner|coder|v4-pro)/.test(m);
}

function flattenMultimodalMessages(messages, modelName) {
  return messages.map((msg) => {
    if (!Array.isArray(msg.content)) return msg;
    const textParts = [];
    let imgCount = 0;
    for (const part of msg.content) {
      if (part.type === 'text' && part.text) textParts.push(part.text);
      else if (part.type === 'image_url') imgCount++;
    }
    const baseText = textParts.join('\n').trim();
    const note =
      imgCount > 0
        ? `\n[附带了 ${imgCount} 张图片；系统提示：当前模型 ${modelName} 不支持直接看图，请友好告知成员补充关键文字信息，或由管理员切换支持视觉的模型如 qwen-vl-plus / gpt-4o / glm-4v-flash]`
        : '';
    return { ...msg, content: (baseText + note).trim() };
  });
}

const AI_PRESETS = [
  {
    id: 'deepseek',
    label: 'DeepSeek',
    baseUrl: 'https://api.deepseek.com/v1',
    defaultModel: 'deepseek-flash',
    models: ['deepseek-flash', 'deepseek-v4-pro']
  },
  {
    id: 'qwen',
    label: '通义千问（阿里云百炼）',
    baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1',
    defaultModel: 'qwen3-vl-plus',
    models: ['qwen3-vl-plus', 'qwen-vl-plus', 'qwen-vl-max', 'qwen-plus']
  },
  {
    id: 'kimi',
    label: 'Kimi（月之暗面）',
    baseUrl: 'https://api.moonshot.cn/v1',
    defaultModel: 'moonshot-v1-8k-vision-preview',
    models: ['moonshot-v1-8k-vision-preview', 'moonshot-v1-32k']
  },
  {
    id: 'zhipu',
    label: '智谱 GLM',
    baseUrl: 'https://open.bigmodel.cn/api/paas/v4',
    defaultModel: 'glm-4v-plus',
    models: ['glm-4v-plus', 'glm-4v-flash', 'glm-4-flash']
  },
  {
    id: 'doubao',
    label: '火山豆包（方舟）',
    baseUrl: 'https://ark.cn-beijing.volces.com/api/v3',
    defaultModel: 'doubao-seed-1-6',
    models: ['doubao-seed-1-6', 'doubao-seed-1-6-flash']
  },
  {
    id: 'openai',
    label: 'OpenAI',
    baseUrl: 'https://api.openai.com/v1',
    defaultModel: 'gpt-4o-mini',
    models: ['gpt-4o-mini', 'gpt-4o']
  },
  {
    id: 'custom',
    label: '自定义 OpenAI 兼容接口',
    baseUrl: '',
    defaultModel: '',
    models: []
  }
];

const activeTrips = new Set();

function todayStr() {
  const d = new Date();
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

function shouldInvokeAi(content, forceAi, botName = 'AI出游管家') {
  if (forceAi) return true;
  const text = String(content || '').trim();
  if (!text) return false;
  const escapedBot = String(botName || 'AI出游管家').replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const pattern = new RegExp(`(^|\\s)@(ai|管家|出游管家|${escapedBot})(\\s|$|[:：,，!！?？])`, 'i');
  return pattern.test(text);
}

// ---------- 联网搜索与网页抓取工具 ----------
const SEARCH_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36';

function decodeHtmlEntities(str) {
  return String(str || '')
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&nbsp;/g, ' ')
    .replace(/&#(\d+);/g, (_, n) => String.fromCharCode(Number(n)))
    .replace(/&#x([0-9a-fA-F]+);/g, (_, h) => String.fromCharCode(parseInt(h, 16)));
}

function stripHtmlTags(str) {
  return decodeHtmlEntities(
    String(str || '')
      .replace(/<script[\s\S]*?<\/script>/gi, ' ')
      .replace(/<style[\s\S]*?<\/style>/gi, ' ')
      .replace(/<[^>]+>/g, ' ')
  )
    .replace(/\s+/g, ' ')
    .trim();
}

async function fetchWithTimeout(url, options = {}, timeoutMs = 9000) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    return await fetch(url, { ...options, signal: ctrl.signal });
  } finally {
    clearTimeout(timer);
  }
}

async function searchSo360(query, limit = 6) {
  const url = `https://www.so.com/s?q=${encodeURIComponent(query)}`;
  const res = await fetchWithTimeout(url, {
    headers: {
      'User-Agent': SEARCH_UA,
      'Accept-Language': 'zh-CN,zh;q=0.9'
    }
  });
  if (!res.ok) return [];
  const html = await res.text();
  const items = [];
  const regex =
    /<h3[^>]*class="[^"]*res-title[^"]*"[^>]*>[\s\S]*?<a[^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a>[\s\S]*?<\/h3>([\s\S]{0,1200})/gi;
  let match;
  while ((match = regex.exec(html)) !== null && items.length < limit) {
    const mdUrl = match[0].match(/data-mdurl="([^"]+)"/i);
    const link = decodeHtmlEntities(mdUrl ? mdUrl[1] : match[1]);
    const title = stripHtmlTags(match[2]);
    const snippetBlock = match[3].split(/<li\s/i)[0];
    const snippet = stripHtmlTags(snippetBlock).slice(0, 280);
    if (title && /^https?:\/\//i.test(link)) {
      items.push({ title, url: link, snippet, source: '360搜索' });
    }
  }
  return items;
}

async function searchBingRss(query, limit = 6) {
  const url = `https://cn.bing.com/search?q=${encodeURIComponent(query)}&format=rss`;
  const res = await fetchWithTimeout(url, {
    headers: {
      'User-Agent': SEARCH_UA,
      'Accept-Language': 'zh-CN,zh;q=0.9'
    }
  });
  if (!res.ok) return [];
  const xml = await res.text();
  const items = [];
  const blocks = xml.match(/<item>[\s\S]*?<\/item>/gi) || [];
  for (const b of blocks) {
    if (items.length >= limit) break;
    const t = b.match(/<title>([\s\S]*?)<\/title>/i);
    const l = b.match(/<link>([\s\S]*?)<\/link>/i);
    const d = b.match(/<description>([\s\S]*?)<\/description>/i);
    const title = stripHtmlTags(t ? t[1] : '');
    const link = decodeHtmlEntities(l ? l[1].trim() : '');
    const snippet = stripHtmlTags(d ? d[1] : '').slice(0, 280);
    if (title && /^https?:\/\//i.test(link)) {
      items.push({ title, url: link, snippet, source: '必应' });
    }
  }
  return items;
}

async function runBuiltinSearch(query, limit = 6) {
  const settled = await Promise.allSettled([searchSo360(query, limit), searchBingRss(query, limit)]);
  const merged = [];
  const seen = new Set();
  for (const s of settled) {
    if (s.status !== 'fulfilled') continue;
    for (const item of s.value) {
      const key = item.url.replace(/\/+$/, '').toLowerCase();
      if (!seen.has(key)) {
        seen.add(key);
        merged.push(item);
      }
      if (merged.length >= limit) break;
    }
    if (merged.length >= limit) break;
  }
  return merged;
}

function isPrivateOrBlockedHost(hostname) {
  const h = String(hostname || '').toLowerCase();
  if (!h || h === 'localhost' || h.endsWith('.local') || h.endsWith('.internal')) return true;
  if (h === '::1' || h.startsWith('[::1]') || h.startsWith('fc') || h.startsWith('fd') || h.startsWith('fe80')) {
    return true;
  }
  const ipv4 = h.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (ipv4) {
    const [a, b] = [Number(ipv4[1]), Number(ipv4[2])];
    if (a === 10 || a === 127 || a === 0) return true;
    if (a === 169 && b === 254) return true;
    if (a === 192 && b === 168) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
  }
  return false;
}

async function fetchWebpageText(rawUrl) {
  let u;
  try {
    u = new URL(String(rawUrl || '').trim());
  } catch (_) {
    return { ok: false, message: '网页链接格式无效' };
  }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') {
    return { ok: false, message: '仅支持 http/https 链接' };
  }
  if (isPrivateOrBlockedHost(u.hostname)) {
    return { ok: false, message: '出于安全限制，禁止抓取内网或本机地址' };
  }

  try {
    const res = await fetchWithTimeout(
      u.href,
      {
        headers: {
          'User-Agent': SEARCH_UA,
          'Accept-Language': 'zh-CN,zh;q=0.9',
          Accept: 'text/html,application/xhtml+xml,text/plain;q=0.9,*/*;q=0.8'
        },
        redirect: 'follow'
      },
      9000
    );
    if (!res.ok) {
      return {
        ok: false,
        url: u.href,
        message: `该网站返回 HTTP ${res.status}（可能开启了登录校验或反爬保护，建议成员直接点开原链接查看）`
      };
    }
    const html = await res.text();
    const titleMatch = html.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
    const descMatch = html.match(/<meta[^>]+name=["']description["'][^>]+content=["']([^"']+)["']/i);
    const title = stripHtmlTags(titleMatch ? titleMatch[1] : '');
    const description = stripHtmlTags(descMatch ? descMatch[1] : '');
    const bodyText = stripHtmlTags(html).slice(0, 3200);
    return {
      ok: true,
      url: res.url || u.href,
      title,
      description,
      excerpt: bodyText
    };
  } catch (err) {
    return {
      ok: false,
      url: u.href,
      message: `抓取失败：${err.message || '请求超时或目标站点拒绝访问'}`
    };
  }
}

function buildHotelCompareLinks(hotelName, city = '', checkIn = '', checkOut = '') {
  const kw = [city, hotelName].filter(Boolean).join(' ').trim() || hotelName || city;
  const encKw = encodeURIComponent(kw);
  const encCity = encodeURIComponent(city || hotelName || '');
  const ctripDates =
    checkIn && checkOut
      ? `&checkIn=${encodeURIComponent(checkIn)}&checkOut=${encodeURIComponent(checkOut)}`
      : '';
  const qunarDates =
    checkIn && checkOut
      ? `&checkInDate=${encodeURIComponent(checkIn)}&checkOutDate=${encodeURIComponent(checkOut)}`
      : '';

  return [
    {
      platform: '美团',
      url: `https://i.meituan.com/s/${encKw}`
    },
    {
      platform: '携程',
      url: `https://m.ctrip.com/webapp/hotel/?keyword=${encKw}${ctripDates}`
    },
    {
      platform: '去哪儿',
      url: `https://touch.qunar.com/hotel/hotellist?city=${encCity}&keywords=${encKw}${qunarDates}`
    },
    {
      platform: '高德地图',
      url: `https://ditu.amap.com/search?query=${encKw}`
    }
  ];
}

function isSearchEnabled(cfg) {
  const p = String((cfg && cfg.searchProvider) || 'builtin').toLowerCase();
  if (p === 'off') return false;
  if (p === 'builtin' || p === 'none') return true;
  return Boolean(cfg && cfg.searchApiKey);
}

function normalizeSearchImage(item) {
  if (!item || typeof item !== 'object') return null;
  const contentUrl = String(item.contentUrl || item.url || '').trim();
  const thumbUrl = String(item.thumbnailUrl || item.thumbUrl || '').trim();
  const primary = /^https?:\/\//i.test(contentUrl) ? contentUrl : /^https?:\/\//i.test(thumbUrl) ? thumbUrl : '';
  if (!primary) return null;
  // 跳过过小的图标/表情/追踪像素
  const w = Number(item.width || 0);
  const h = Number(item.height || 0);
  if ((w > 0 && w < 120) || (h > 0 && h < 90)) return null;
  return {
    title: stripHtmlTags(item.name || item.title || '').slice(0, 48),
    url: primary,
    thumbUrl: /^https?:\/\//i.test(thumbUrl) ? thumbUrl : primary,
    hostPageUrl: /^https?:\/\//i.test(String(item.hostPageUrl || '')) ? item.hostPageUrl : ''
  };
}

function appendGalleryImages(cards, newImages, topic = '') {
  if (!Array.isArray(newImages) || newImages.length === 0) return;
  let galleryCard = cards.find((c) => c.type === 'gallery');
  if (!galleryCard) {
    galleryCard = { type: 'gallery', topic: String(topic || '').slice(0, 40), images: [] };
    cards.push(galleryCard);
  }
  const seen = new Set(galleryCard.images.map((i) => i.url.toLowerCase()));
  for (const img of newImages) {
    if (galleryCard.images.length >= 6) break;
    if (!img || !img.url) continue;
    const key = img.url.toLowerCase();
    if (!seen.has(key)) {
      seen.add(key);
      galleryCard.images.push(img);
    }
  }
}

async function runBochaAiSearch(query, apiKey, limit = 8, include = '') {
  const payload = {
    query,
    freshness: 'noLimit',
    count: Math.min(Math.max(Number(limit) || 8, 1), 50),
    answer: false,
    stream: false
  };
  if (include) payload.include = include;

  const res = await fetchWithTimeout(
    'https://api.bocha.cn/v1/ai-search',
    {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${apiKey}`,
        Accept: '*/*'
      },
      body: JSON.stringify(payload)
    },
    14000
  );

  const data = await res.json().catch(() => ({}));
  if (!res.ok || (data.code && Number(data.code) !== 200)) {
    const errText = data.message || data.msg || `HTTP ${res.status}`;
    throw new Error(`博查 AI Search 失败 (${data.code || res.status}): ${errText}`);
  }

  const messages = Array.isArray(data.messages) ? data.messages : [];
  const results = [];
  const images = [];
  const modalCards = [];

  for (const m of messages) {
    if (!m || m.type !== 'source' || !m.content) continue;
    let parsed = null;
    try {
      parsed = typeof m.content === 'string' ? JSON.parse(m.content) : m.content;
    } catch (_) {
      continue;
    }
    if (!parsed) continue;

    if (m.content_type === 'webpage') {
      const list = Array.isArray(parsed.value)
        ? parsed.value
        : parsed.url
          ? [parsed]
          : [];
      for (const r of list) {
        if (!r || !r.url) continue;
        const summaryText = stripHtmlTags(r.summary || r.snippet || '').slice(0, 480);
        results.push({
          title: stripHtmlTags(r.name || ''),
          url: r.url,
          snippet: summaryText,
          siteName: r.siteName || '',
          datePublished: r.datePublished || '',
          source: '博查 AI Search'
        });
      }
      continue;
    }

    if (m.content_type === 'image') {
      const list = Array.isArray(parsed.value)
        ? parsed.value
        : Array.isArray(parsed)
          ? parsed
          : [parsed];
      for (const item of list) {
        if (images.length >= 8) break;
        const norm = normalizeSearchImage(item);
        if (norm) images.push(norm);
      }
      continue;
    }

    // 提取垂域结构化模态卡（天气、火车、汇率、百科等，非常适合出行问答）
    if (!['video', 'text', 'douyin'].includes(m.content_type)) {
      const cardList = Array.isArray(parsed) ? parsed : Array.isArray(parsed.value) ? parsed.value : [parsed];
      for (const c of cardList.slice(0, 2)) {
        if (!c || typeof c !== 'object') continue;
        const text = stripHtmlTags(c.summary || c.snippet || '').slice(0, 600);
        if (text) {
          modalCards.push({
            cardType: m.content_type,
            title: stripHtmlTags(c.name || m.content_type),
            url: c.url || '',
            content: text
          });
        }
      }
    }
  }

  return {
    ok: true,
    provider: 'bocha_ai',
    results: results.slice(0, limit),
    images: images.length > 0 ? images : undefined,
    modalCards: modalCards.length > 0 ? modalCards : undefined
  };
}

async function runWebSearch(query, provider, apiKey, limit = 6, options = {}) {
  const cleanQuery = String(query || '').trim();
  if (!cleanQuery) return { ok: false, message: '搜索词为空' };

  const effectiveProvider =
    !provider || provider === 'none' || (provider !== 'builtin' && provider !== 'off' && !apiKey)
      ? 'builtin'
      : provider;

  if (effectiveProvider === 'off') {
    return { ok: false, message: '管理员已关闭联网搜索功能' };
  }

  if (effectiveProvider === 'bocha_ai') {
    return runBochaAiSearch(cleanQuery, apiKey, limit, options.include || '');
  }

  if (effectiveProvider === 'tavily') {
    const res = await fetchWithTimeout('https://api.tavily.com/search', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        api_key: apiKey,
        query: cleanQuery,
        max_results: limit,
        search_depth: 'basic'
      })
    });
    if (!res.ok) throw new Error(`Tavily 搜索失败 (${res.status})`);
    const data = await res.json();
    const items = (data.results || []).map((r) => ({
      title: r.title,
      url: r.url,
      snippet: String(r.content || '').slice(0, 340),
      source: 'Tavily'
    }));
    return { ok: true, provider: 'tavily', results: items };
  }

  if (effectiveProvider === 'bocha') {
    const payload = {
      query: cleanQuery,
      freshness: 'noLimit',
      summary: true,
      count: limit
    };
    if (options.include) payload.include = options.include;

    const res = await fetchWithTimeout('https://api.bocha.cn/v1/web-search', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${apiKey}`
      },
      body: JSON.stringify(payload)
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok || (data.code && Number(data.code) !== 200)) {
      const errText = data.message || data.msg || `HTTP ${res.status}`;
      throw new Error(`博查 Web Search 失败 (${data.code || res.status}): ${errText}`);
    }
    const pages = (data.data && data.data.webPages && data.data.webPages.value) || [];
    const imgPages = (data.data && data.data.images && data.data.images.value) || [];
    const items = pages.map((r) => ({
      title: stripHtmlTags(r.name || ''),
      url: r.url,
      snippet: stripHtmlTags(r.summary || r.snippet || '').slice(0, 420),
      siteName: r.siteName || '',
      datePublished: r.datePublished || '',
      source: '博查 Web Search'
    }));
    const images = imgPages.slice(0, 8).map(normalizeSearchImage).filter(Boolean);
    return {
      ok: true,
      provider: 'bocha',
      results: items,
      images: images.length > 0 ? images : undefined
    };
  }

  if (effectiveProvider === 'serpapi') {
    const u = `https://serpapi.com/search.json?engine=google&hl=zh-cn&gl=cn&num=${limit}&q=${encodeURIComponent(cleanQuery)}&api_key=${encodeURIComponent(apiKey)}`;
    const res = await fetchWithTimeout(u);
    if (!res.ok) throw new Error(`SerpAPI 搜索失败 (${res.status})`);
    const data = await res.json();
    const items = (data.organic_results || []).slice(0, limit).map((r) => ({
      title: r.title,
      url: r.link,
      snippet: String(r.snippet || '').slice(0, 340),
      source: 'Google'
    }));
    return { ok: true, provider: 'serpapi', results: items };
  }

  // 默认 builtin：360搜索 + 必应 RSS 免费双引擎并发
  const items = await runBuiltinSearch(cleanQuery, limit);
  return {
    ok: true,
    provider: 'builtin',
    results: items,
    note:
      items.length === 0
        ? '当前免费搜索源未返回结果，可在管理员「AI配置」中切换博查搜索/Tavily/SerpAPI 获得更稳定结果。'
        : undefined
  };
}

async function runSerpApiHotels({ destination, keyword, checkIn, checkOut, adults = 2 }, apiKey) {
  const q = [destination, keyword, '酒店'].filter(Boolean).join(' ');
  const params = new URLSearchParams({
    engine: 'google_hotels',
    q,
    hl: 'zh-cn',
    gl: 'cn',
    currency: 'CNY',
    adults: String(adults || 2),
    api_key: apiKey
  });
  if (checkIn) params.set('check_in_date', checkIn);
  if (checkOut) params.set('check_out_date', checkOut);

  const res = await fetchWithTimeout(`https://serpapi.com/search.json?${params.toString()}`, {}, 12000);
  if (!res.ok) throw new Error(`SerpAPI Hotels 查询失败 (${res.status})`);
  const data = await res.json();
  const props = (data.properties || []).slice(0, 6);
  return props.map((p) => ({
    name: p.name || '未命名酒店',
    priceRange:
      (p.rate_per_night && p.rate_per_night.lowest) ||
      (p.total_rate && p.total_rate.lowest) ||
      '请点击比价查看实时价',
    rating: p.overall_rating ? `${p.overall_rating}分（${p.reviews || 0}条评价）` : '',
    highlights: [p.hotel_class, p.description, ...(p.amenities || []).slice(0, 3)].filter(Boolean).join(' · '),
    sourceUrl: p.link || '',
    links: buildHotelCompareLinks(p.name, destination, checkIn, checkOut)
  }));
}

// ---------- 定义 AI 工具（OpenAI Function Calling） ----------
function buildTools(cfg) {
  const tools = [
    {
      type: 'function',
      function: {
        name: 'add_expense',
        description:
          '当群成员提到自己付了钱、买单、发小票/付款截图要求记账时调用。支持人民币及外币（日元/港币/泰铢/美元/欧元/韩元等），系统会自动按实时汇率折算人民币写入数据库并展示记账卡片。',
        parameters: {
          type: 'object',
          properties: {
            title: { type: 'string', description: '消费项目或商户名称，如：西湖民宿、一兰拉面、打车' },
            amount_yuan: {
              type: 'number',
              description: '消费金额数字（当 currency 为外币时可填外币原价，或直接填在 amount 字段；人民币时为人民币元，如 128.5）'
            },
            amount: {
              type: 'number',
              description: '原币种消费金额数字（如 12800 日元就填 12800；未填则取 amount_yuan）'
            },
            currency: {
              type: 'string',
              description: '消费币种代码，默认 CNY；境外/港澳台消费请填对应币种如 JPY、HKD、MOP、TWD、KRW、THB、SGD、MYR、USD、EUR、GBP、AUD、CAD'
            },
            payer_name: {
              type: 'string',
              description: '付款人姓名（须匹配群成员名；若成员说“我付了”或发小票让记账，请填当前发言人姓名）'
            },
            participant_names: {
              type: 'array',
              items: { type: 'string' },
              description: '参与均摊的成员姓名列表；如果全员平摊可留空数组或填所有成员名'
            },
            category: {
              type: 'string',
              enum: ['餐饮', '交通', '住宿', '门票', '购物', '其他'],
              description: '消费分类'
            },
            date: { type: 'string', description: '消费日期 YYYY-MM-DD，未说明则留空使用今天' },
            link: { type: 'string', description: '相关的美团/携程/小红书等分享链接或整段分享文案（如有）' },
            note: { type: 'string', description: '备注说明（可选，如小票明细摘要）' }
          },
          required: ['title', 'payer_name']
        }
      }
    },
    {
      type: 'function',
      function: {
        name: 'convert_currency',
        description: '查询最新实时汇率，将指定外币金额（如日元 JPY、港币 HKD、泰铢 THB、韩元 KRW、美元 USD、欧元 EUR 等）换算为人民币 CNY。',
        parameters: {
          type: 'object',
          properties: {
            amount: { type: 'number', description: '要换算的外币金额数字，如 15000' },
            currency: { type: 'string', description: '外币代码或中文名，如 JPY、日元、HKD、港币、THB、泰铢、USD、EUR' }
          },
          required: ['amount', 'currency']
        }
      }
    },
    {
      type: 'function',
      function: {
        name: 'delete_expense',
        description: '撤回或删除一笔已记录的错误花费。',
        parameters: {
          type: 'object',
          properties: {
            expense_id: { type: 'string', description: '要删除的花费 ID（可从上下文账单明细获取）' },
            title_keyword: { type: 'string', description: '如果不确定 ID，可提供消费项目名称关键词匹配最近一笔' }
          }
        }
      }
    },
    {
      type: 'function',
      function: {
        name: 'get_settlement_summary',
        description:
          '获取当前出游团精确到分的账单总览、每人实付/应摊/差额以及最少转账次数结算方案。凡是查账、均摊、结算必须调用本工具，禁止自行心算。',
        parameters: {
          type: 'object',
          properties: {}
        }
      }
    },
    {
      type: 'function',
      function: {
        name: 'update_itinerary',
        description:
          '将当前出游团商定好的每日路线安排、景点/餐厅/酒店保存到右侧「行程攻略板」。强烈建议传入按天结构化参数 days（系统会自动生成按天时间轴卡片、打卡进度和高德/百度一键导航按钮）。覆盖更新时请保留之前确认的有效日程并合并新内容。',
        parameters: {
          type: 'object',
          properties: {
            days: {
              type: 'array',
              description: '按天结构化行程列表（优先使用此参数）',
              items: {
                type: 'object',
                properties: {
                  day: { type: 'number', description: '第几天（从 1 开始）' },
                  title: { type: 'string', description: '当天主题，如：抵达杭州 · 西湖漫步' },
                  date: { type: 'string', description: '日期 YYYY-MM-DD（可选）' },
                  items: {
                    type: 'array',
                    description: '当天按时间顺序的站点列表',
                    items: {
                      type: 'object',
                      properties: {
                        time: { type: 'string', description: '时间段或时间点，如 09:30 或 下午' },
                        title: { type: 'string', description: '站点或活动名称，如：西湖断桥残雪' },
                        location: { type: 'string', description: '用于地图一键导航的具体地名/地址，如：杭州西湖断桥残雪' },
                        cost: { type: 'string', description: '预计费用（可选），如：免费、约¥80/人' },
                        note: { type: 'string', description: '实用贴士或预约提醒（可选）' }
                      },
                      required: ['title']
                    }
                  }
                },
                required: ['day', 'title', 'items']
              }
            },
            itinerary_markdown: {
              type: 'string',
              description: '补充的 Markdown 格式总览或注意事项（可选；若未传 days 则必填）'
            }
          }
        }
      }
    }
  ];

  if (isSearchEnabled(cfg)) {
    tools.push(
      {
        type: 'function',
        function: {
          name: 'web_search',
          description:
            '实时联网搜索旅游攻略、景点开放时间、门票价格、交通路线、天气或美食推荐。遇到实时信息务必优先调用本工具。',
          parameters: {
            type: 'object',
            properties: {
              query: { type: 'string', description: '简洁具体的中文搜索关键词' }
            },
            required: ['query']
          }
        }
      },
      {
        type: 'function',
        function: {
          name: 'search_hotels',
          description:
            '联网搜索指定城市/地标周边的酒店或民宿推荐、参考价格区间与点评（覆盖携程/美团/去哪儿/Booking公开信息）。查到具体酒店后，请继续调用 show_hotel_cards 展示多平台一键比价卡片。',
          parameters: {
            type: 'object',
            properties: {
              destination: { type: 'string', description: '城市或景区地标，如：杭州西湖、三亚海棠湾、成都春熙路' },
              keyword: { type: 'string', description: '酒店名称、品牌或偏好（可选），如：亚朵、亲子、江景、民宿' },
              check_in: { type: 'string', description: '入住日期 YYYY-MM-DD（可选）' },
              check_out: { type: 'string', description: '离店日期 YYYY-MM-DD（可选）' },
              budget: { type: 'string', description: '预算范围（可选），如：300-500元/晚' }
            },
            required: ['destination']
          }
        }
      },
      {
        type: 'function',
        function: {
          name: 'show_hotel_cards',
          description:
            '在群聊消息下方渲染「酒店比价卡片」，系统会自动为每家酒店生成美团、携程、去哪儿、高德地图的一键查实时价直达按钮。',
          parameters: {
            type: 'object',
            properties: {
              destination: { type: 'string', description: '城市或地标名' },
              check_in: { type: 'string', description: '入住日期 YYYY-MM-DD（可选）' },
              check_out: { type: 'string', description: '离店日期 YYYY-MM-DD（可选）' },
              hotels: {
                type: 'array',
                description: '推荐的 1~5 家酒店列表',
                items: {
                  type: 'object',
                  properties: {
                    name: { type: 'string', description: '酒店完整名称' },
                    price_range: { type: 'string', description: '联网查到的参考价区间，如：约 ¥380~520/晚（实时含券价以平台为准）' },
                    rating: { type: 'string', description: '评分或口碑亮点，如：4.8分' },
                    highlights: { type: 'string', description: '位置、交通、房型或避坑亮点（简洁 1 句话）' },
                    source_url: { type: 'string', description: '搜索结果里的参考来源 URL（可选）' }
                  },
                  required: ['name']
                }
              }
            },
            required: ['destination', 'hotels']
          }
        }
      },
      {
        type: 'function',
        function: {
          name: 'fetch_webpage',
          description:
            '读取指定公开网页链接（如攻略文章、携程/Booking酒店页面或群友粘贴的分享链接）的标题与正文摘要。',
          parameters: {
            type: 'object',
            properties: {
              url: { type: 'string', description: '完整 http/https 网址' }
            },
            required: ['url']
          }
        }
      }
    );
  }

  return tools;
}

// ---------- 组装项目级完整任务上下文 ----------
function buildSystemContext(trip, cfg, triggerSenderName) {
  const settlement = computeSettlement(trip);
  const memberById = new Map((trip.members || []).map((m) => [m.id, m]));
  const memberNames = (trip.members || []).map((m) => m.name).join('、') || '暂无';

  const expenseLines =
    (trip.expenses || []).length === 0
      ? '（尚未记录任何花费）'
      : trip.expenses
          .map((e, i) => {
            const payer = memberById.get(e.payerId);
            const parts = (e.participantIds || [])
              .map((id) => memberById.get(id)?.name)
              .filter(Boolean);
            const fxTag =
              e.currency && e.currency !== 'CNY'
                ? `（原价 ${fx.formatForeignAmount(e.originalAmountCents, e.currency)}，汇率 ${e.fxRate}）`
                : '';
            return `${i + 1}. [id:${e.id}] ${e.title}｜${formatYuan(e.amountCents)}${fxTag}｜付款:${payer ? payer.name : '未知'}｜分摊:${parts.join('、') || '全员'}｜分类:${e.category}｜日期:${e.date || '-'}${e.link ? '｜含分享链接' : ''}`;
          })
          .join('\n');

  const itinerarySection = trip.context && trip.context.itineraryMd
    ? trip.context.itineraryMd
    : '（尚未整理行程攻略，讨论确定后请调用 update_itinerary 保存）';

  const ann = trip.context && trip.context.announcement;
  const annLine = ann && ann.text
    ? `\n- 当前置顶公告：${ann.text}${ann.location ? `（集合地：${ann.location}）` : ''}${ann.targetTime ? `（集合时间：${new Date(ann.targetTime).toLocaleString('zh-CN', { hour12: false })}）` : ''}`
    : '';

  const summarySection = trip.context && trip.context.conversationSummary
    ? `\n\n【早期群聊记忆摘要】\n${trip.context.conversationSummary}`
    : '';

  return `${cfg.systemPrompt || db.DEFAULT_SYSTEM_PROMPT}

====================
【当前出游团实时任务状态】
- 出游团名称：${trip.name}
- 当前日期：${todayStr()}
- 当前发言人：${triggerSenderName || '未知成员'}
- 全部成员（${trip.members.length}人）：${memberNames}
- 当前总花费：${formatYuan(settlement.totalCents)}（共 ${trip.expenses.length} 笔）${annLine}

【当前行程攻略板】
${itinerarySection}

【当前已记录账单明细】
${expenseLines}${summarySection}
====================`;
}

// ---------- 执行单个 AI 工具 ----------
async function executeToolCall(tripId, toolName, rawArgs, triggerSenderName, cfg, cards) {
  let args = {};
  try {
    args = rawArgs ? JSON.parse(rawArgs) : {};
  } catch (_) {
    return { ok: false, error: '工具参数 JSON 解析失败' };
  }

  let trip = await db.getTripById(tripId);
  if (!trip) return { ok: false, error: '出游团不存在' };

  if (toolName === 'add_expense') {
    const title = String(args.title || '').trim();
    const rawAmount = args.amount !== undefined && args.amount !== null ? Number(args.amount) : Number(args.amount_yuan);
    if (!title || !Number.isFinite(rawAmount) || rawAmount <= 0) {
      return { ok: false, error: '消费项目或金额无效' };
    }

    const fxInfo = await fx.convertToCny(rawAmount, args.currency || 'CNY');
    const amountCents = fxInfo.amountCents;

    const wantedPayer = String(args.payer_name || triggerSenderName || '').trim();
    let payer = trip.members.find((m) => m.name === wantedPayer);
    if (!payer) {
      payer = trip.members.find((m) => m.name.includes(wantedPayer) || wantedPayer.includes(m.name));
    }
    if (!payer && triggerSenderName) {
      payer = trip.members.find((m) => m.name === triggerSenderName);
    }
    if (!payer) {
      return {
        ok: false,
        error: `未在成员列表中找到付款人「${wantedPayer}」。当前成员：${trip.members.map((m) => m.name).join('、')}`
      };
    }

    let participantIds = [];
    if (Array.isArray(args.participant_names) && args.participant_names.length > 0) {
      for (const pn of args.participant_names) {
        const found = trip.members.find((m) => m.name === pn || m.name.includes(pn));
        if (found && !participantIds.includes(found.id)) {
          participantIds.push(found.id);
        }
      }
    }
    if (participantIds.length === 0) {
      participantIds = trip.members.map((m) => m.id);
    }

    const { expense, trip: updatedTrip } = await db.createExpense(tripId, {
      title,
      amountCents,
      currency: fxInfo.currency,
      originalAmountCents: fxInfo.originalAmountCents,
      fxRate: fxInfo.fxRate,
      payerId: payer.id,
      participantIds,
      category: args.category || '其他',
      date: args.date || todayStr(),
      link: args.link || '',
      note: args.note || ''
    });

    const memberById = new Map(updatedTrip.members.map((m) => [m.id, m]));
    const participantNames = participantIds.map((id) => memberById.get(id)?.name).filter(Boolean);
    cards.push({
      type: 'expense',
      expense,
      payerName: payer.name,
      participantNames,
      perPersonCents: Math.round(expense.amountCents / Math.max(participantIds.length, 1)),
      fxSource: fxInfo.source
    });

    sse.broadcast(tripId, 'context_update', {
      trip: updatedTrip,
      settlement: computeSettlement(updatedTrip)
    });

    return {
      ok: true,
      expenseId: expense.id,
      title: expense.title,
      currency: fxInfo.currency,
      originalFormatted: fxInfo.currency !== 'CNY' ? fx.formatForeignAmount(fxInfo.originalAmountCents, fxInfo.currency) : undefined,
      fxRate: fxInfo.currency !== 'CNY' ? fxInfo.fxRate : undefined,
      fxSource: fxInfo.currency !== 'CNY' ? fxInfo.source : undefined,
      amountYuan: (expense.amountCents / 100).toFixed(2),
      payer: payer.name,
      participants: participantNames,
      perPersonYuan: (Math.round(expense.amountCents / Math.max(participantIds.length, 1)) / 100).toFixed(2)
    };
  }

  if (toolName === 'convert_currency') {
    const rawAmount = Number(args.amount);
    if (!Number.isFinite(rawAmount) || rawAmount <= 0) {
      return { ok: false, error: '请提供大于 0 的换算金额' };
    }
    const res = await fx.convertToCny(rawAmount, args.currency || 'USD');
    return {
      ok: true,
      currency: res.currency,
      currencyName: res.name,
      originalFormatted: fx.formatForeignAmount(res.originalAmountCents, res.currency),
      fxRate: res.fxRate,
      amountYuan: res.amountYuan.toFixed(2),
      source: res.source === 'live' ? '实时汇率' : '参考兜底汇率'
    };
  }

  if (toolName === 'delete_expense') {
    let target = null;
    if (args.expense_id) {
      target = trip.expenses.find((e) => e.id === args.expense_id);
    }
    if (!target && args.title_keyword) {
      const kw = String(args.title_keyword).trim();
      const rev = [...trip.expenses].reverse();
      target = rev.find((e) => e.title.includes(kw));
    }
    if (!target) {
      return { ok: false, error: '未找到要撤回的花费记录，请确认项目名称或 ID' };
    }
    const updatedTrip = await db.deleteExpense(tripId, target.id);
    sse.broadcast(tripId, 'context_update', {
      trip: updatedTrip,
      settlement: computeSettlement(updatedTrip)
    });
    return {
      ok: true,
      deletedTitle: target.title,
      deletedAmountYuan: (target.amountCents / 100).toFixed(2)
    };
  }

  if (toolName === 'get_settlement_summary') {
    const settlement = computeSettlement(trip);
    cards.push({
      type: 'settlement',
      tripName: trip.name,
      expenseCount: trip.expenses.length,
      memberCount: trip.members.length,
      settlement
    });
    return {
      ok: true,
      totalYuan: settlement.totalYuan,
      expenseCount: trip.expenses.length,
      memberCount: trip.members.length,
      summaries: settlement.summaries.map((s) => ({
        name: s.name,
        paidYuan: s.paidYuan,
        owedYuan: s.owedYuan,
        netYuan: s.netYuan,
        status: s.netCents > 0 ? '应收' : s.netCents < 0 ? '应付' : '已平'
      })),
      transfers: settlement.transfers.map((t) => ({
        from: t.fromName,
        to: t.toName,
        amountYuan: t.amountYuan,
        settled: t.settled
      })),
      categories: settlement.categories.map((c) => ({
        category: c.name,
        amountYuan: c.amountYuan,
        percent: c.percent
      }))
    };
  }

  if (toolName === 'update_itinerary') {
    const days = Array.isArray(args.days) && args.days.length > 0 ? args.days : undefined;
    const md = String(args.itinerary_markdown || '').trim();
    if (!days && !md) return { ok: false, error: '请提供按天行程 days 或攻略内容' };
    const updatedTrip = await db.updateItineraryPlan(tripId, {
      itineraryDays: days,
      itineraryMd: md || undefined
    });
    const savedDays = (updatedTrip.context && updatedTrip.context.itineraryDays) || [];
    const stopCount = savedDays.reduce((acc, d) => acc + (d.items ? d.items.length : 0), 0);
    cards.push({
      type: 'itinerary',
      dayCount: savedDays.length,
      stopCount,
      updatedAt: Date.now()
    });
    sse.broadcast(tripId, 'context_update', {
      trip: updatedTrip,
      settlement: computeSettlement(updatedTrip)
    });
    return {
      ok: true,
      dayCount: savedDays.length,
      stopCount,
      message:
        savedDays.length > 0
          ? `已生成 ${savedDays.length} 天共 ${stopCount} 站的结构化行程卡片（含一键导航）`
          : '已同步更新右侧「行程攻略板」'
    };
  }

  if (toolName === 'web_search') {
    const res = await runWebSearch(args.query, cfg.searchProvider, cfg.searchApiKey, 6);
    if (res && Array.isArray(res.images) && res.images.length > 0) {
      appendGalleryImages(cards, res.images, args.query);
    }
    return res;
  }

  if (toolName === 'fetch_webpage') {
    return fetchWebpageText(args.url);
  }

  if (toolName === 'search_hotels') {
    const destination = String(args.destination || '').trim();
    const keyword = String(args.keyword || '').trim();
    const checkIn = String(args.check_in || '').trim();
    const checkOut = String(args.check_out || '').trim();
    const budget = String(args.budget || '').trim();
    if (!destination) return { ok: false, error: '请提供目的地城市或地标' };

    // 如果配置了 SerpAPI，优先调用 Google Hotels 结构化实时酒店价格接口
    if (cfg.searchProvider === 'serpapi' && cfg.searchApiKey) {
      try {
        const structured = await runSerpApiHotels(
          { destination, keyword, checkIn, checkOut },
          cfg.searchApiKey
        );
        if (structured.length > 0) {
          cards.push({
            type: 'hotels',
            destination,
            checkIn,
            checkOut,
            isFallback: false,
            hotels: structured
          });
          return {
            ok: true,
            provider: 'serpapi_google_hotels',
            destination,
            checkIn,
            checkOut,
            hotels: structured.map((h) => ({
              name: h.name,
              priceRange: h.priceRange,
              rating: h.rating,
              highlights: h.highlights
            })),
            note: '已直接生成带实时参考价与多平台比价按钮的酒店卡片，请用简洁清晰的话给群友做对比推荐。'
          };
        }
      } catch (_) {
        // 回退通用联网搜索
      }
    }

    const q1 = [destination, keyword, budget, '酒店 价格 预订 携程 美团'].filter(Boolean).join(' ');
    const q2 = [destination, keyword, '酒店推荐 多少钱一晚 位置 评价'].filter(Boolean).join(' ');
    const isBocha = cfg.searchProvider === 'bocha_ai' || cfg.searchProvider === 'bocha';
    const hotelDomains = isBocha
      ? 'ctrip.com|meituan.com|qunar.com|dianping.com|booking.com|fliggy.com'
      : '';
    const [r1, r2] = await Promise.allSettled([
      runWebSearch(q1, cfg.searchProvider, cfg.searchApiKey, 6, hotelDomains ? { include: hotelDomains } : {}),
      runWebSearch(q2, cfg.searchProvider, cfg.searchApiKey, 6)
    ]);

    const merged = [];
    const mergedImgs = [];
    const seen = new Set();
    for (const r of [r1, r2]) {
      if (r.status === 'fulfilled' && r.value) {
        if (Array.isArray(r.value.results)) {
          for (const item of r.value.results) {
            const key = String(item.url || '').toLowerCase();
            if (key && !seen.has(key)) {
              seen.add(key);
              merged.push(item);
            }
          }
        }
        if (Array.isArray(r.value.images)) {
          mergedImgs.push(...r.value.images);
        }
      }
    }
    if (mergedImgs.length > 0) {
      appendGalleryImages(cards, mergedImgs, `${destination}${keyword ? ' ' + keyword : ''} 酒店实景`);
    }

    // 先挂一个目的地多平台比价保底卡片（若 AI 随后调用 show_hotel_cards 会自动替换为具体酒店卡片）
    cards.push({
      type: 'hotels',
      destination,
      checkIn,
      checkOut,
      isFallback: true,
      hotels: [
        {
          name: `${destination}${keyword ? ' · ' + keyword : ''} 周边酒店实时比价`,
          priceRange: budget ? `目标预算 ${budget}` : '点击下方平台查看当下含券实时价',
          rating: '',
          highlights: '美团 / 携程 / 去哪儿实时房态与会员券价动态波动，一键直达核价最准确',
          sourceUrl: '',
          links: buildHotelCompareLinks(keyword || '酒店', destination, checkIn, checkOut)
        }
      ]
    });

    return {
      ok: true,
      destination,
      keyword,
      checkIn,
      checkOut,
      searchResults: merged.slice(0, 8),
      compareTip:
        '请结合以上搜索结果提炼 2~4 家合适酒店的名称、参考价区间与位置亮点，并调用 show_hotel_cards 为每家酒店生成美团/携程/去哪儿/高德一键核价卡片。务必注明参考价仅供参考，实际含券价以跳转平台为准。'
    };
  }

  if (toolName === 'show_hotel_cards') {
    const destination = String(args.destination || '').trim();
    const checkIn = String(args.check_in || '').trim();
    const checkOut = String(args.check_out || '').trim();
    const list = Array.isArray(args.hotels) ? args.hotels.slice(0, 5) : [];
    if (list.length === 0) return { ok: false, error: '至少需要提供 1 家酒店' };

    const normalized = list
      .filter((h) => h && String(h.name || '').trim())
      .map((h) => {
        const name = String(h.name).trim();
        return {
          name,
          priceRange: String(h.price_range || '点击平台查看实时价').trim(),
          rating: String(h.rating || '').trim(),
          highlights: String(h.highlights || '').trim(),
          sourceUrl: String(h.source_url || '').trim(),
          links: buildHotelCompareLinks(name, destination, checkIn, checkOut)
        };
      });

    // 移除之前的保底酒店卡，替换为具体的推荐酒店比价卡
    for (let i = cards.length - 1; i >= 0; i--) {
      if (cards[i].type === 'hotels' && cards[i].isFallback) {
        cards.splice(i, 1);
      }
    }

    cards.push({
      type: 'hotels',
      destination,
      checkIn,
      checkOut,
      isFallback: false,
      hotels: normalized
    });

    return {
      ok: true,
      renderedCount: normalized.length,
      message: '已生成带美团/携程/去哪儿/高德一键比价按钮的酒店卡片'
    };
  }

  return { ok: false, error: '未知工具: ' + toolName };
}

// ---------- OpenAI 兼容流式请求解析 ----------
async function streamChatCompletion(cfg, messages, tools, onDelta) {
  const endpoint = `${cfg.baseUrl.replace(/\/+$/, '')}/chat/completions`;
  const body = {
    model: cfg.model,
    messages,
    temperature: Number(cfg.temperature ?? 0.7),
    stream: true
  };
  if (tools && tools.length > 0) {
    body.tools = tools;
    body.tool_choice = 'auto';
  }

  const res = await fetch(endpoint, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${cfg.apiKey}`
    },
    body: JSON.stringify(body)
  });

  if (!res.ok) {
    const errText = await res.text().catch(() => '');
    throw new Error(`AI 接口返回 ${res.status}: ${errText.slice(0, 260)}`);
  }

  // 兼容部分未返回 SSE 而是直接返回 JSON 的代理服务
  const ct = (res.headers.get('content-type') || '').toLowerCase();
  if (ct.includes('application/json')) {
    const data = await res.json();
    const msg = data.choices && data.choices[0] && data.choices[0].message;
    const content = (msg && msg.content) || '';
    if (content && onDelta) onDelta(content);
    return {
      content,
      toolCalls: (msg && msg.tool_calls) || []
    };
  }

  const reader = res.body.getReader();
  const decoder = new TextDecoder('utf-8');
  let buffer = '';
  let content = '';
  const toolMap = new Map();

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });

    const lines = buffer.split(/\r?\n/);
    buffer = lines.pop() || '';

    for (const rawLine of lines) {
      const line = rawLine.trim();
      if (!line || !line.startsWith('data:')) continue;
      const payload = line.slice(5).trim();
      if (payload === '[DONE]') continue;

      let parsed;
      try {
        parsed = JSON.parse(payload);
      } catch (_) {
        continue;
      }

      const choice = parsed.choices && parsed.choices[0];
      const delta = choice && choice.delta;
      if (!delta) continue;

      if (typeof delta.content === 'string' && delta.content.length > 0) {
        content += delta.content;
        if (onDelta) onDelta(delta.content);
      }

      if (Array.isArray(delta.tool_calls)) {
        for (const tc of delta.tool_calls) {
          const idx = tc.index ?? 0;
          if (!toolMap.has(idx)) {
            toolMap.set(idx, {
              id: tc.id || `call_${idx}_${Date.now()}`,
              type: 'function',
              function: { name: '', arguments: '' }
            });
          }
          const acc = toolMap.get(idx);
          if (tc.id) acc.id = tc.id;
          if (tc.function) {
            if (tc.function.name) acc.function.name += tc.function.name;
            if (tc.function.arguments) acc.function.arguments += tc.function.arguments;
          }
        }
      }
    }
  }

  const toolCalls = Array.from(toolMap.entries())
    .sort((a, b) => a[0] - b[0])
    .map(([, v]) => v);

  return { content, toolCalls };
}

// ---------- 长对话自动摘要压缩（异步静默执行） ----------
async function maybeSummarizeHistory(tripId, cfg) {
  try {
    const trip = await db.getTripById(tripId);
    if (!trip) return;
    const lastAt = (trip.context && trip.context.lastSummarizedAt) || 0;
    const unsummarized = await db.listMessagesAfter(tripId, lastAt, 60);
    const chatMsgs = unsummarized.filter((m) => m.senderType !== 'system');
    if (chatMsgs.length < 32) return;

    // 保留最近 16 条原样对话，将其余更早的对话压缩进长期记忆摘要
    const toCompress = chatMsgs.slice(0, chatMsgs.length - 16);
    if (toCompress.length === 0) return;

    const transcript = toCompress
      .map((m) => `${m.senderType === 'ai' ? cfg.botName : m.senderName}: ${m.content.slice(0, 300)}`)
      .join('\n');

    const prevSummary = (trip.context && trip.context.conversationSummary) || '（无）';
    const promptMsgs = [
      {
        role: 'system',
        content:
          '你是项目记忆压缩助手。请把出游群聊的旧摘要与新增聊天记录合并压缩为 300 字以内的简明要点，保留目的地偏好、已定方案、重要提醒和人员分工，不要编造信息。'
      },
      {
        role: 'user',
        content: `【旧摘要】\n${prevSummary}\n\n【新增对话】\n${transcript}`
      }
    ];

    const { content } = await streamChatCompletion(
      { ...cfg, temperature: 0.3 },
      promptMsgs,
      [],
      null
    );
    if (content && content.trim()) {
      const cutTs = toCompress[toCompress.length - 1].createdAt;
      await db.updateConversationSummary(tripId, content.trim(), cutTs);
    }
  } catch (_) {
    // 摘要失败不影响主聊天流程
  }
}

// ---------- 主入口：在群聊中运行 AI 管家回复 ----------
async function handleAiReply(tripId, triggerMessage) {
  if (activeTrips.has(tripId)) {
    sse.broadcast(tripId, 'ai_error', {
      error: 'AI 管家正在处理上一条问题，请稍候几秒再试'
    });
    return;
  }

  activeTrips.add(tripId);
  const tempId = 'ai_' + Date.now().toString(36);

  try {
    const cfg = await db.getEffectiveAiConfig(tripId);
    const botName = cfg.botName || 'AI出游管家';

    if (!cfg.apiKey || !cfg.baseUrl || !cfg.model) {
      const notice = await db.addMessage(tripId, {
        senderType: 'ai',
        senderName: botName,
        senderColor: '#7c3aed',
        content:
          'AI 管家尚未配置 API Key。请管理员点击右上角「**⚙ 配置 AI 管家**」，选择 DeepSeek 或其他模型并填入 API Key 后即可启用！'
      });
      sse.broadcast(tripId, 'message', notice);
      return;
    }

    sse.broadcast(tripId, 'ai_start', { tempId, botName });

    const trip = await db.getTripById(tripId);
    const recentMsgs = await db.listMessages(tripId, 26);

    const llmMessages = [
      {
        role: 'system',
        content: buildSystemContext(trip, cfg, triggerMessage.senderName)
      }
    ];

    const canTryVision = !isKnownTextOnlyModel(cfg.model);
    for (const m of recentMsgs) {
      if (m.senderType === 'system') continue;
      if (m.senderType === 'ai') {
        llmMessages.push({ role: 'assistant', content: m.content });
      } else {
        const imgs = m.meta && Array.isArray(m.meta.images) ? m.meta.images : [];
        const stk = m.meta && m.meta.sticker ? m.meta.sticker : null;
        const baseText = m.content
          ? `[${m.senderName}]: ${m.content}`
          : stk
            ? `[${m.senderName}] 发了一个表情包：${stk.emoji || ''} ${stk.label || ''}`.trim()
            : `[${m.senderName}] 发送了 ${imgs.length} 张图片`;
        if (imgs.length > 0 && m.id === triggerMessage.id) {
          if (canTryVision) {
            const parts = [{ type: 'text', text: baseText }];
            let loaded = 0;
            for (const imgUrl of imgs.slice(0, 4)) {
              const dataUrl = loadUploadAsDataUrl(imgUrl);
              if (dataUrl) {
                parts.push({ type: 'image_url', image_url: { url: dataUrl } });
                loaded++;
              }
            }
            if (loaded > 0) {
              llmMessages.push({ role: 'user', content: parts });
              continue;
            }
          }
          llmMessages.push({
            role: 'user',
            content: `${baseText}\n[附带了 ${imgs.length} 张图片；系统提示：当前模型 ${cfg.model} 不支持直接识图，请友好告知成员可以补充文字说明（如金额/酒店名），或由管理员在「AI配置」中更换支持视觉的模型如 qwen-vl-plus / gpt-4o / glm-4v-flash]`
          });
        } else {
          const suffix = imgs.length > 0 ? ` [附带${imgs.length}张图片]` : '';
          llmMessages.push({
            role: 'user',
            content: `${baseText}${suffix}`
          });
        }
      }
    }

    const tools = buildTools(cfg);
    const cards = [];
    let finalText = '';

    const TOOL_STATUS_LABELS = {
      add_expense: '正在帮你记账并写入数据库...',
      convert_currency: '正在查询实时汇率换算...',
      delete_expense: '正在撤回指定账单...',
      get_settlement_summary: '正在精确核算每人均摊与转账方案...',
      update_itinerary: '正在更新右侧行程攻略板...',
      web_search: '正在实时联网搜索最新攻略与信息...',
      search_hotels: '正在联网搜索酒店信息与参考房价...',
      show_hotel_cards: '正在生成美团/携程/去哪儿比价直达卡片...',
      fetch_webpage: '正在读取网页链接详情...'
    };

    for (let round = 0; round < 5; round++) {
      let streamedAny = false;
      let result;
      try {
        result = await streamChatCompletion(cfg, llmMessages, tools, (delta) => {
          streamedAny = true;
          sse.broadcast(tripId, 'ai_delta', { tempId, delta });
        });
      } catch (err) {
        // 如果未知自定义模型拒绝 image_url 多模态请求，自动降级为纯文本重发一次
        const hasMultimodal = llmMessages.some((m) => Array.isArray(m.content));
        if (hasMultimodal && !streamedAny && /400|422|image|vision|multimodal|content/i.test(String(err.message || ''))) {
          const downgraded = flattenMultimodalMessages(llmMessages, cfg.model);
          llmMessages.splice(0, llmMessages.length, ...downgraded);
          result = await streamChatCompletion(cfg, llmMessages, tools, (delta) => {
            streamedAny = true;
            sse.broadcast(tripId, 'ai_delta', { tempId, delta });
          });
        } else {
          throw err;
        }
      }

      if (result.toolCalls && result.toolCalls.length > 0) {
        llmMessages.push({
          role: 'assistant',
          content: result.content || null,
          tool_calls: result.toolCalls
        });

        for (const tc of result.toolCalls) {
          const fnName = tc.function && tc.function.name;
          sse.broadcast(tripId, 'ai_status', {
            tempId,
            status: TOOL_STATUS_LABELS[fnName] || `正在执行 ${fnName}...`
          });
          const toolOutput = await executeToolCall(
            tripId,
            fnName,
            tc.function && tc.function.arguments,
            triggerMessage.senderName,
            cfg,
            cards
          );
          llmMessages.push({
            role: 'tool',
            tool_call_id: tc.id,
            content: JSON.stringify(toolOutput)
          });
        }
        // 工具执行完毕，若前面有前缀文本则加个换行分隔
        if (streamedAny) {
          finalText += result.content + '\n\n';
          sse.broadcast(tripId, 'ai_delta', { tempId, delta: '\n\n' });
        }
        continue;
      }

      finalText += result.content || '';
      break;
    }

    if (!finalText.trim() && cards.length > 0) {
      finalText = '已为你处理完成，详情请查看下方卡片。';
    }

    const savedAiMsg = await db.addMessage(tripId, {
      senderType: 'ai',
      senderName: botName,
      senderColor: '#7c3aed',
      content: finalText.trim() || '（AI 返回了空内容，请重试）',
      meta: cards.length > 0 ? { cards } : null
    });

    sse.broadcast(tripId, 'ai_done', { tempId, message: savedAiMsg });

    // 异步静默检查是否需要压缩早期聊天记忆
    maybeSummarizeHistory(tripId, cfg);
  } catch (err) {
    const errMsg = (err && err.message) || 'AI 调用失败，请检查模型配置或网络';
    sse.broadcast(tripId, 'ai_error', { tempId, error: errMsg });
  } finally {
    activeTrips.delete(tripId);
  }
}

// ---------- 测试 AI 配置连通性 ----------
async function testAiConnection(inputCfg) {
  const saved = await db.getRawAiConfig(inputCfg.scope || 'global');
  const baseUrl = String(inputCfg.baseUrl || saved.baseUrl || '').trim().replace(/\/+$/, '');
  const apiKey = String(inputCfg.apiKey || '').trim() || saved.apiKey;
  const model = String(inputCfg.model || saved.model || '').trim();

  if (!baseUrl || !apiKey || !model) {
    const err = new Error('请填写完整的 Base URL、API Key 与模型名称');
    err.status = 400;
    throw err;
  }

  const start = Date.now();
  const res = await fetch(`${baseUrl}/chat/completions`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${apiKey}`
    },
    body: JSON.stringify({
      model,
      messages: [{ role: 'user', content: '请简短回复“连接正常”四个字。' }],
      max_tokens: 24,
      temperature: 0
    })
  });

  if (!res.ok) {
    const text = await res.text().catch(() => '');
    const err = new Error(`模型返回错误 (${res.status}): ${text.slice(0, 200)}`);
    err.status = 400;
    throw err;
  }

  const data = await res.json();
  const reply =
    (data.choices && data.choices[0] && data.choices[0].message && data.choices[0].message.content) ||
    'OK';

  return {
    ok: true,
    latencyMs: Date.now() - start,
    model: data.model || model,
    reply: String(reply).trim()
  };
}

module.exports = {
  AI_PRESETS,
  shouldInvokeAi,
  handleAiReply,
  testAiConnection,
  runWebSearch,
  fetchWebpageText,
  buildHotelCompareLinks
};
