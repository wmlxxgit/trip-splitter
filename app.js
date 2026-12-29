(() => {
  const STORAGE_PROFILE = 'ai_trip_profile_v1';
  const STORAGE_ADMIN_TOKEN = 'ai_trip_admin_token_v1';
  const STORAGE_CUSTOM_STICKERS = 'ai_trip_custom_stickers_v1';
  const RECALL_WINDOW_MS = 10000;
  const AI_AUTO_COLLAPSE_MS = 10000;
  const AVATAR_EMOJIS = ['🧭', '🏔️', '🏖️', '🚗', '🏕️', '🍜', '📸', '🎒', '🐼', '🦊', '🐱', '🐶', '🌸', '⚡'];
  const AVATAR_COLORS = ['#2563eb', '#059669', '#d97706', '#dc2626', '#7c3aed', '#0891b2', '#db2777', '#4f46e5'];

  const CHAT_EMOJIS = [
    '😀', '😄', '😂', '🤣', '🥹', '😍', '🥰', '😎',
    '🤩', '🤔', '😅', '😭', '😤', '🤯', '🥳', '😴',
    '👍', '👏', '🙌', '🤝', '🙏', '👌', '✌️', '❤️',
    '🔥', '✨', '🎉', '💯', '💸', '💰', '🧾', '📍',
    '🚗', '✈️', '🚄', '🏨', '⛺', '🏖️', '🏔️', '🗺️',
    '🍜', '🍲', '🍢', '🍻', '🧋', '📸', '🎒', '☀️'
  ];

  const BUILTIN_STICKERS = [
    { id: 'go', emoji: '🚗', label: '出发啦！', sub: '全员冲冲冲', bg: '#eff6ff', color: '#1d4ed8' },
    { id: 'paid', emoji: '🤑', label: '我先垫付', sub: '回头再AA~', bg: '#ecfdf5', color: '#047857' },
    { id: 'settle', emoji: '💸', label: '求AA结算', sub: '钱包已空空', bg: '#fef2f2', color: '#b91c1c' },
    { id: 'hotel', emoji: '🏨', label: '就订这家', sub: '酒店敲定啦', bg: '#fef3c7', color: '#b45309' },
    { id: 'eat', emoji: '🍜', label: '干饭第一', sub: '先去吃顿好的', bg: '#fff7ed', color: '#c2410c' },
    { id: 'photo', emoji: '📸', label: '拍拍拍！', sub: '出片预警', bg: '#f5f3ff', color: '#6d28d9' },
    { id: 'tired', emoji: '🛌', label: '躺平摆烂', sub: '暴走太累了', bg: '#f1f5f9', color: '#334155' },
    { id: 'wakeup', emoji: '⏰', label: '快起床！', sub: '别睡懒觉啦', bg: '#fef9c3', color: '#854d0e' },
    { id: 'ok', emoji: '👍', label: '安排明白', sub: '完全没问题', bg: '#ecfeff', color: '#0e7490' },
    { id: 'laugh', emoji: '😂', label: '笑死我了', sub: '哈哈哈哈哈', bg: '#fdf2f8', color: '#be185d' },
    { id: 'thanks', emoji: '🙏', label: '感谢团长', sub: '辛苦安排！', bg: '#eef2ff', color: '#4338ca' },
    { id: 'cheers', emoji: '🎉', label: '旅途愉快', sub: '开心每一天', bg: '#f0fdf4', color: '#15803d' }
  ];

  // ---------- 基础工具 ----------
  const icon = (name, extraClass = '') =>
    `<svg class="ico${extraClass ? ` ${extraClass}` : ''}" aria-hidden="true"><use href="#ico-${name}"></use></svg>`;
  const foldLabel = (collapsed) =>
    collapsed ? `展开${icon('chevron')}` : `收起${icon('chevron', 'ico-up')}`;

  const escapeHtml = (str) =>
    String(str ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');

  function renderAvatarHtml(name, color = '#2563eb', avatar = '', extraClass = '') {
    const safeColor = /^#[0-9a-fA-F]{6}$/.test(String(color || '')) ? color : '#2563eb';
    const cls = extraClass ? ` ${extraClass}` : '';
    const av = String(avatar || '').trim();
    if (av.startsWith('data:image/')) {
      return `<span class="avatar${cls}" style="background:${escapeHtml(safeColor)}"><img src="${escapeHtml(av)}" alt="${escapeHtml(name || '')}" /></span>`;
    }
    if (av.startsWith('emoji:')) {
      const em = av.slice(6).trim();
      return `<span class="avatar avatar-emoji${cls}" style="background:${escapeHtml(safeColor)}">${escapeHtml(em)}</span>`;
    }
    const ch = String(name || '?').trim().slice(0, 1) || '?';
    return `<span class="avatar${cls}" style="background:${escapeHtml(safeColor)}">${escapeHtml(ch)}</span>`;
  }

  function compressAvatarFile(file) {
    return new Promise((resolve, reject) => {
      if (!file || !file.type.startsWith('image/')) {
        return reject(new Error('请选择图片文件'));
      }
      const reader = new FileReader();
      reader.onerror = () => reject(new Error('读取图片失败'));
      reader.onload = () => {
        const img = new Image();
        img.onerror = () => reject(new Error('图片格式无法解析'));
        img.onload = () => {
          const size = 160;
          const canvas = document.createElement('canvas');
          canvas.width = size;
          canvas.height = size;
          const ctx = canvas.getContext('2d');
          const minSide = Math.min(img.width, img.height);
          const sx = Math.floor((img.width - minSide) / 2);
          const sy = Math.floor((img.height - minSide) / 2);
          ctx.drawImage(img, sx, sy, minSide, minSide, 0, 0, size, size);
          resolve(canvas.toDataURL('image/jpeg', 0.82));
        };
        img.src = reader.result;
      };
      reader.readAsDataURL(file);
    });
  }

  function compressChatImageFile(file) {
    return new Promise((resolve, reject) => {
      if (!file || !file.type.startsWith('image/')) {
        return reject(new Error('仅支持图片文件'));
      }
      const reader = new FileReader();
      reader.onerror = () => reject(new Error('读取图片失败'));
      reader.onload = () => {
        // GIF 动图小于 3.5MB 时保留原样不压缩
        if (file.type === 'image/gif' && file.size <= 3.5 * 1024 * 1024) {
          return resolve(reader.result);
        }
        const img = new Image();
        img.onerror = () => reject(new Error('图片格式无法解析'));
        img.onload = () => {
          const maxSide = 1280;
          let w = img.width;
          let h = img.height;
          if (w > maxSide || h > maxSide) {
            const ratio = Math.min(maxSide / w, maxSide / h);
            w = Math.max(1, Math.round(w * ratio));
            h = Math.max(1, Math.round(h * ratio));
          }
          const canvas = document.createElement('canvas');
          canvas.width = w;
          canvas.height = h;
          const ctx = canvas.getContext('2d');
          ctx.drawImage(img, 0, 0, w, h);
          resolve(canvas.toDataURL('image/jpeg', 0.82));
        };
        img.src = reader.result;
      };
      reader.readAsDataURL(file);
    });
  }

  const formatYuan = (cents) => {
    const sign = cents < 0 ? '-' : '';
    return `${sign}¥${(Math.abs(cents || 0) / 100).toFixed(2)}`;
  };

  const formatTime = (ts) => {
    if (!ts) return '';
    const d = new Date(Number(ts));
    const hh = String(d.getHours()).padStart(2, '0');
    const mm = String(d.getMinutes()).padStart(2, '0');
    return `${hh}:${mm}`;
  };

  async function copyText(text) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch (_) {
      const ta = document.createElement('textarea');
      ta.value = text;
      ta.style.position = 'fixed';
      ta.style.opacity = '0';
      document.body.appendChild(ta);
      ta.select();
      const ok = document.execCommand('copy');
      document.body.removeChild(ta);
      return ok;
    }
  }

  // ---------- 安全链接提取与平台识别（美团/携程/小红书等） ----------
  const URL_GLOBAL_REGEX = /https?:\/\/[^\s"'<>，。！？、；：（）【】《》\u4e00-\u9fa5]+/gi;

  function sanitizeHttpUrl(rawUrl) {
    if (!rawUrl) return '';
    const cleaned = String(rawUrl).replace(/[.,;:!?)\]}]+$/, '');
    try {
      const u = new URL(cleaned);
      if (u.protocol === 'http:' || u.protocol === 'https:') return u.href;
    } catch (_) {}
    return '';
  }

  function extractAllUrls(text) {
    const urls = [];
    const seen = new Set();
    const matches = String(text || '').match(URL_GLOBAL_REGEX) || [];
    for (const raw of matches) {
      const safe = sanitizeHttpUrl(raw);
      if (safe && !seen.has(safe)) {
        seen.add(safe);
        urls.push(safe);
      }
    }
    return urls;
  }

  function detectPlatformLabel(url) {
    try {
      const host = new URL(url).hostname.toLowerCase();
      if (host.includes('meituan.com') || host.includes('dpurl.cn')) return '美团';
      if (host.includes('dianping.com')) return '大众点评';
      if (host.includes('ctrip.com') || host.includes('ctrip.cn')) return '携程';
      if (host.includes('xhslink.com') || host.includes('xiaohongshu.com')) return '小红书';
      if (host.includes('amap.com') || host.includes('gaode.com')) return '高德地图';
      if (host.includes('map.baidu.com')) return '百度地图';
      if (host.includes('fliggy.com')) return '飞猪';
      if (host.includes('qunar.com')) return '去哪儿';
      if (host.includes('airbnb')) return 'Airbnb';
      if (host.includes('booking.com')) return 'Booking';
      if (host.includes('taobao.com') || host.includes('tb.cn') || host.includes('tmall.com')) return '淘宝/飞猪';
      if (host.includes('douyin.com')) return '抖音';
      return host.replace(/^www\./, '');
    } catch (_) {
      return '相关';
    }
  }

  // ---------- 轻量安全 Markdown 渲染（支持标题/粗体/列表/表格/图片/链接） ----------
  function renderInlineMd(rawText) {
    let text = escapeHtml(rawText);
    // ![alt](https://...) 图片（须在普通链接前匹配）
    text = text.replace(/!\[([^\]]*)\]\((https?:\/\/[^)\s]+)\)/g, (_, alt, url) => {
      const safe = sanitizeHttpUrl(url.replace(/&amp;/g, '&'));
      if (!safe) return '';
      return `<img class="md-img" src="${escapeHtml(safe)}" data-lightbox-src="${escapeHtml(safe)}" alt="${alt || '配图'}" loading="lazy" referrerpolicy="no-referrer" onerror="this.style.display='none'" />`;
    });
    // [title](https://...)
    text = text.replace(/\[([^\]]+)\]\((https?:\/\/[^)\s]+)\)/g, (_, label, url) => {
      const safe = sanitizeHttpUrl(url.replace(/&amp;/g, '&'));
      if (!safe) return label;
      return `<a class="inline-link" href="${escapeHtml(safe)}" target="_blank" rel="noopener noreferrer">${label}${icon('external')}</a>`;
    });
    // 裸链接自动可点击（跳过已在 href="" 里的）
    text = text.replace(/(^|[^"'>])(https?:\/\/[^\s"'<>，。！？、；：（）【】《》\u4e00-\u9fa5]+)/gi, (m, prefix, url) => {
      const safe = sanitizeHttpUrl(url.replace(/&amp;/g, '&'));
      if (!safe) return m;
      const plat = detectPlatformLabel(safe);
      return `${prefix}<a class="inline-link" href="${escapeHtml(safe)}" target="_blank" rel="noopener noreferrer">${escapeHtml(plat)}链接${icon('external')}</a>`;
    });
    text = text.replace(/`([^`]+)`/g, '<code>$1</code>');
    text = text.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');
    return text;
  }

  function renderMarkdown(md) {
    const lines = String(md || '').split(/\r?\n/);
    const html = [];
    let inUl = false;
    let inOl = false;
    let tableRows = [];

    const flushList = () => {
      if (inUl) { html.push('</ul>'); inUl = false; }
      if (inOl) { html.push('</ol>'); inOl = false; }
    };

    const flushTable = () => {
      if (tableRows.length === 0) return;
      const header = tableRows[0];
      const body = tableRows.slice(1).filter((row) => !row.every((c) => /^[-:\s]+$/.test(c)));
      html.push('<div style="overflow-x:auto"><table><thead><tr>');
      header.forEach((c) => html.push(`<th>${renderInlineMd(c)}</th>`));
      html.push('</tr></thead><tbody>');
      body.forEach((row) => {
        html.push('<tr>');
        row.forEach((c) => html.push(`<td>${renderInlineMd(c)}</td>`));
        html.push('</tr>');
      });
      html.push('</tbody></table></div>');
      tableRows = [];
    };

    for (const rawLine of lines) {
      const line = rawLine.trim();

      if (line.startsWith('|') && line.endsWith('|')) {
        flushList();
        const cells = line.slice(1, -1).split('|').map((c) => c.trim());
        tableRows.push(cells);
        continue;
      } else {
        flushTable();
      }

      if (!line) {
        flushList();
        continue;
      }

      const hMatch = line.match(/^(#{1,4})\s+(.+)$/);
      if (hMatch) {
        flushList();
        const lvl = hMatch[1].length;
        html.push(`<h${lvl}>${renderInlineMd(hMatch[2])}</h${lvl}>`);
        continue;
      }

      const ulMatch = line.match(/^[-*•]\s+(.+)$/);
      if (ulMatch) {
        if (inOl) { html.push('</ol>'); inOl = false; }
        if (!inUl) { html.push('<ul>'); inUl = true; }
        html.push(`<li>${renderInlineMd(ulMatch[1])}</li>`);
        continue;
      }

      const olMatch = line.match(/^\d+[.、]\s+(.+)$/);
      if (olMatch) {
        if (inUl) { html.push('</ul>'); inUl = false; }
        if (!inOl) { html.push('<ol>'); inOl = true; }
        html.push(`<li>${renderInlineMd(olMatch[1])}</li>`);
        continue;
      }

      flushList();
      html.push(`<p>${renderInlineMd(line)}</p>`);
    }

    flushList();
    flushTable();
    return html.join('');
  }

  const CURRENCY_SYMBOLS = {
    CNY: '¥', HKD: 'HK$', MOP: 'MOP$', TWD: 'NT$', JPY: 'JP¥',
    KRW: '₩', THB: '฿', SGD: 'S$', MYR: 'RM', USD: '$',
    EUR: '€', GBP: '£', AUD: 'A$', CAD: 'C$'
  };

  function formatForeignBadge(exp) {
    if (!exp || !exp.currency || exp.currency === 'CNY') return '';
    const sym = CURRENCY_SYMBOLS[exp.currency] || `${exp.currency} `;
    const val = Number(exp.originalAmountCents || 0) / 100;
    const isZeroDec = exp.currency === 'JPY' || exp.currency === 'KRW';
    const numStr = isZeroDec && Math.abs(val - Math.round(val)) < 0.005
      ? Math.round(val).toLocaleString('en-US')
      : val.toFixed(2);
    const rateNum = Number(exp.fxRate || 0);
    const rateStr = rateNum > 0 ? ` · 汇率 ${Number(rateNum.toFixed(4))}` : '';
    return `原价 ${sym}${numStr}${rateStr}`;
  }

  function buildAmapUrl(place) {
    return `https://uri.amap.com/search?keyword=${encodeURIComponent(String(place || '').trim())}&src=trip_splitter`;
  }

  function buildBaiduMapUrl(place) {
    return `https://api.map.baidu.com/geocoder?address=${encodeURIComponent(String(place || '').trim())}&output=html&src=trip_splitter`;
  }

  function formatCountdownText(targetMs) {
    const t = Number(targetMs || 0);
    if (!t) return '';
    const diff = t - Date.now();
    if (diff <= 0) return '已到集合时间';
    const totalSec = Math.floor(diff / 1000);
    const days = Math.floor(totalSec / 86400);
    const hours = Math.floor((totalSec % 86400) / 3600);
    const mins = Math.floor((totalSec % 3600) / 60);
    const secs = totalSec % 60;
    const pad = (n) => String(n).padStart(2, '0');
    if (days > 0) return `距集合 ${days}天 ${pad(hours)}:${pad(mins)}:${pad(secs)}`;
    return `距集合 ${pad(hours)}:${pad(mins)}:${pad(secs)}`;
  }

  function toDatetimeLocalValue(ms) {
    if (!ms) return '';
    const d = new Date(Number(ms));
    if (Number.isNaN(d.getTime())) return '';
    const pad = (n) => String(n).padStart(2, '0');
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
  }

  const RECEIPT_OCR_PROMPT =
    '请帮我识别这张小票/付款截图里的商户名称、消费明细、币种和实付总金额（若为外币请自动按实时汇率折算人民币），并调用 add_expense 帮我入账（默认全员均摊，付款人是我）。';

  let activeItineraryDayFilter = 'all';
  let announcementCollapsed = false;
  let fxRatesData = null;
  let editingStopCtx = null; // { dayId, itemId } or null

  // ---------- 客户端状态 ----------
  function loadProfile() {
    try {
      const p = JSON.parse(localStorage.getItem(STORAGE_PROFILE) || '{}');
      return {
        nickname: p.nickname || '',
        avatar: p.avatar || '',
        color: p.color || '',
        lastTripId: p.lastTripId || '',
        memberByTrip: p.memberByTrip || {}
      };
    } catch (_) {
      return { nickname: '', avatar: '', color: '', lastTripId: '', memberByTrip: {} };
    }
  }

  let profile = loadProfile();
  let adminToken = localStorage.getItem(STORAGE_ADMIN_TOKEN) || '';
  let isAdmin = false;
  let adminTrips = [];
  let currentTrip = null;
  let currentSettlement = null;
  let currentMessages = [];
  let botName = 'AI出游管家';
  let aiReady = false;
  let askAiMode = false;
  let eventSource = null;
  let streamingMap = new Map(); // tempId -> { el, contentEl, statusEl, text }
  let manuallyExpandedAiIds = new Set(); // 用户手动点开过的 AI 对话，不再自动折叠
  let manuallyCollapsedAiIds = new Set(); // 用户手动收起过的 AI 对话
  let pendingImages = []; // [{ id, previewUrl, serverUrl, uploading }]
  let customStickers = loadCustomStickers();

  function loadCustomStickers() {
    try {
      const list = JSON.parse(localStorage.getItem(STORAGE_CUSTOM_STICKERS) || '[]');
      return Array.isArray(list) ? list.filter((u) => typeof u === 'string' && u.startsWith('/uploads/')) : [];
    } catch (_) {
      return [];
    }
  }

  function saveCustomStickers() {
    try {
      localStorage.setItem(STORAGE_CUSTOM_STICKERS, JSON.stringify(customStickers.slice(0, 36)));
    } catch (_) {}
  }

  // 受邀加入临时状态
  let gateTargetTrip = null;
  let gateClaimId = '';
  let aiPresets = [];
  let defaultSystemPrompt = '';

  function saveProfile() {
    try {
      localStorage.setItem(STORAGE_PROFILE, JSON.stringify(profile));
    } catch (_) {}
  }

  async function api(url, options = {}) {
    const headers = { 'Content-Type': 'application/json', ...(options.headers || {}) };
    if (adminToken) {
      headers.Authorization = `Bearer ${adminToken}`;
    }
    const res = await fetch(url, { cache: 'no-store', ...options, headers });
    const data = await res.json().catch(() => ({}));
    if (!res.ok || data.ok === false) {
      throw new Error(data.error || `请求失败 (${res.status})`);
    }
    return data;
  }

  // ---------- DOM 引用 ----------
  const el = {
    gateView: document.getElementById('gateView'),
    gateInviteBox: document.getElementById('gateInviteBox'),
    gateTripName: document.getElementById('gateTripName'),
    gateTripMeta: document.getElementById('gateTripMeta'),
    gateClaimWrap: document.getElementById('gateClaimWrap'),
    gateClaimList: document.getElementById('gateClaimList'),
    gateNickInput: document.getElementById('gateNickInput'),
    gateJoinConfirmBtn: document.getElementById('gateJoinConfirmBtn'),
    gateBackCodeBtn: document.getElementById('gateBackCodeBtn'),
    gateCodeForm: document.getElementById('gateCodeForm'),
    gateCodeInput: document.getElementById('gateCodeInput'),
    gateAdminLoginBtn: document.getElementById('gateAdminLoginBtn'),

    workspaceView: document.getElementById('workspaceView'),
    mobileOverlay: document.getElementById('mobileOverlay'),
    leftSidebar: document.getElementById('leftSidebar'),
    openLeftBtn: document.getElementById('openLeftBtn'),
    closeLeftBtn: document.getElementById('closeLeftBtn'),
    newTripBtn: document.getElementById('newTripBtn'),
    tripList: document.getElementById('tripList'),
    openAiConfigBtn: document.getElementById('openAiConfigBtn'),
    adminLogoutBtn: document.getElementById('adminLogoutBtn'),

    currentTripTitle: document.getElementById('currentTripTitle'),
    currentTripSub: document.getElementById('currentTripSub'),
    aiStatusDot: document.getElementById('aiStatusDot'),
    myProfileBtn: document.getElementById('myProfileBtn'),
    openAnnModalBtn: document.getElementById('openAnnModalBtn'),
    copyInviteBtn: document.getElementById('copyInviteBtn'),
    toggleBoardBtn: document.getElementById('toggleBoardBtn'),
    headerAdminBtn: document.getElementById('headerAdminBtn'),

    announcementBar: document.getElementById('announcementBar'),
    messageFeed: document.getElementById('messageFeed'),
    receiptImageInput: document.getElementById('receiptImageInput'),
    emojiPickerPanel: document.getElementById('emojiPickerPanel'),
    emojiPickerToggle: document.getElementById('emojiPickerToggle'),
    closeEmojiPickerBtn: document.getElementById('closeEmojiPickerBtn'),
    epStickersPane: document.getElementById('epStickersPane'),
    epEmojiPane: document.getElementById('epEmojiPane'),
    epCustomPane: document.getElementById('epCustomPane'),
    customStickerInput: document.getElementById('customStickerInput'),
    epCustomGrid: document.getElementById('epCustomGrid'),
    pendingImagesBar: document.getElementById('pendingImagesBar'),
    chatForm: document.getElementById('chatForm'),
    askAiToggle: document.getElementById('askAiToggle'),
    chatImageInput: document.getElementById('chatImageInput'),
    chatInput: document.getElementById('chatInput'),
    sendBtn: document.getElementById('sendBtn'),

    rightBoard: document.getElementById('rightBoard'),
    closeBoardBtn: document.getElementById('closeBoardBtn'),
    billBadge: document.getElementById('billBadge'),
    memberBadge: document.getElementById('memberBadge'),
    tabItinerary: document.getElementById('tabItinerary'),
    tabBill: document.getElementById('tabBill'),
    tabMembers: document.getElementById('tabMembers'),
    addItineraryStopBtn: document.getElementById('addItineraryStopBtn'),
    copyItineraryBtn: document.getElementById('copyItineraryBtn'),
    itineraryContent: document.getElementById('itineraryContent'),
    boardTotal: document.getElementById('boardTotal'),
    askAiSettleBtn: document.getElementById('askAiSettleBtn'),
    fxToggleBtn: document.getElementById('fxToggleBtn'),
    fxToggleArrow: document.getElementById('fxToggleArrow'),
    fxCalcBody: document.getElementById('fxCalcBody'),
    fxAmountInput: document.getElementById('fxAmountInput'),
    fxCurrencySelect: document.getElementById('fxCurrencySelect'),
    fxResultText: document.getElementById('fxResultText'),
    fxRateMeta: document.getElementById('fxRateMeta'),
    copyBillTextBtn: document.getElementById('copyBillTextBtn'),
    boardTransfers: document.getElementById('boardTransfers'),
    boardExpCount: document.getElementById('boardExpCount'),
    boardExpenses: document.getElementById('boardExpenses'),
    boardInviteCode: document.getElementById('boardInviteCode'),
    boardCopyLinkBtn: document.getElementById('boardCopyLinkBtn'),
    boardCopyMsgBtn: document.getElementById('boardCopyMsgBtn'),
    boardMembers: document.getElementById('boardMembers'),

    adminLoginModal: document.getElementById('adminLoginModal'),
    adminLoginForm: document.getElementById('adminLoginForm'),
    adminLoginClose: document.getElementById('adminLoginClose'),
    adminLoginCancel: document.getElementById('adminLoginCancel'),
    adminPasswordInput: document.getElementById('adminPasswordInput'),

    newTripModal: document.getElementById('newTripModal'),
    newTripForm: document.getElementById('newTripForm'),
    newTripClose: document.getElementById('newTripClose'),
    newTripCancel: document.getElementById('newTripCancel'),
    newTripNameInput: document.getElementById('newTripNameInput'),
    newTripCreatorInput: document.getElementById('newTripCreatorInput'),

    aiConfigModal: document.getElementById('aiConfigModal'),
    aiConfigForm: document.getElementById('aiConfigForm'),
    aiConfigClose: document.getElementById('aiConfigClose'),
    aiConfigCancel: document.getElementById('aiConfigCancel'),
    aiPresetBar: document.getElementById('aiPresetBar'),
    aiBotName: document.getElementById('aiBotName'),
    aiModel: document.getElementById('aiModel'),
    aiBaseUrl: document.getElementById('aiBaseUrl'),
    aiApiKey: document.getElementById('aiApiKey'),
    aiKeyStatus: document.getElementById('aiKeyStatus'),
    aiSearchProvider: document.getElementById('aiSearchProvider'),
    aiSearchKeyField: document.getElementById('aiSearchKeyField'),
    aiSearchApiKey: document.getElementById('aiSearchApiKey'),
    aiSearchKeyStatus: document.getElementById('aiSearchKeyStatus'),
    aiSystemPrompt: document.getElementById('aiSystemPrompt'),
    resetPromptBtn: document.getElementById('resetPromptBtn'),
    aiTestResult: document.getElementById('aiTestResult'),
    testAiBtn: document.getElementById('testAiBtn'),
    testSearchBtn: document.getElementById('testSearchBtn'),

    profileModal: document.getElementById('profileModal'),
    profileForm: document.getElementById('profileForm'),
    profileClose: document.getElementById('profileClose'),
    profileCancel: document.getElementById('profileCancel'),
    profileAvatarPreview: document.getElementById('profileAvatarPreview'),
    profileNamePreview: document.getElementById('profileNamePreview'),
    profileAvatarFile: document.getElementById('profileAvatarFile'),
    profileResetAvatarBtn: document.getElementById('profileResetAvatarBtn'),
    profileNameInput: document.getElementById('profileNameInput'),
    profileEmojiBar: document.getElementById('profileEmojiBar'),
    profileColorBar: document.getElementById('profileColorBar'),

    imageLightbox: document.getElementById('imageLightbox'),
    lightboxImg: document.getElementById('lightboxImg'),
    lightboxOriginLink: document.getElementById('lightboxOriginLink'),
    lightboxCloseBtn: document.getElementById('lightboxCloseBtn'),

    announcementModal: document.getElementById('announcementModal'),
    announcementForm: document.getElementById('announcementForm'),
    annModalClose: document.getElementById('annModalClose'),
    annModalCancel: document.getElementById('annModalCancel'),
    annClearBtn: document.getElementById('annClearBtn'),
    annTextInput: document.getElementById('annTextInput'),
    annTimeInput: document.getElementById('annTimeInput'),
    annLocationInput: document.getElementById('annLocationInput'),

    itineraryStopModal: document.getElementById('itineraryStopModal'),
    itineraryStopForm: document.getElementById('itineraryStopForm'),
    itStopModalTitle: document.getElementById('itStopModalTitle'),
    itStopClose: document.getElementById('itStopClose'),
    itStopCancel: document.getElementById('itStopCancel'),
    itStopDeleteBtn: document.getElementById('itStopDeleteBtn'),
    itStopDayNum: document.getElementById('itStopDayNum'),
    itStopTime: document.getElementById('itStopTime'),
    itStopDayTitle: document.getElementById('itStopDayTitle'),
    itStopTitle: document.getElementById('itStopTitle'),
    itStopLocation: document.getElementById('itStopLocation'),
    itStopCost: document.getElementById('itStopCost'),
    itStopNote: document.getElementById('itStopNote'),

    toast: document.getElementById('toast')
  };

  let toastTimer = null;
  function showToast(msg) {
    el.toast.textContent = msg;
    el.toast.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => el.toast.classList.remove('show'), 2600);
  }

  function getMyMemberId() {
    if (!currentTrip) return '';
    const saved = profile.memberByTrip[currentTrip.id];
    if (saved && currentTrip.members.some((m) => m.id === saved)) return saved;
    if (isAdmin) {
      const adminM = currentTrip.members.find((m) => m.isAdmin) || currentTrip.members[0];
      return adminM ? adminM.id : '';
    }
    return '';
  }

  function buildInviteUrl(trip) {
    const base = `${location.origin}${location.pathname}`;
    return `${base}?join=${encodeURIComponent(trip.inviteCode)}`;
  }

  function buildBillReportText() {
    if (!currentTrip || !currentSettlement) return '';
    const s = currentSettlement;
    const lines = [
      `【${currentTrip.name}】出行费用结算单`,
      `总花费：${formatYuan(s.totalCents)}（共 ${currentTrip.expenses.length} 笔，${currentTrip.members.length} 人）`,
      '',
      '一、每人均摊明细：'
    ];
    s.summaries.forEach((m) => {
      const label = m.netCents > 0 ? '应收' : m.netCents < 0 ? '应付' : '持平';
      lines.push(`- ${m.name}：实付 ${formatYuan(m.paidCents)} ｜ 应摊 ${formatYuan(m.owedCents)} ｜ ${label} ${formatYuan(Math.abs(m.netCents))}`);
    });
    lines.push('', '二、最优转账方案：');
    if (s.transfers.length === 0) {
      lines.push('- 费用已持平，无需互相转账');
    } else {
      s.transfers.forEach((t, idx) => {
        lines.push(`${idx + 1}. ${t.fromName} → ${t.toName}：${formatYuan(t.amountCents)}${t.settled ? ' [已结清]' : ''}`);
      });
    }
    return lines.join('\n');
  }

  // ---------- 视图切换 ----------
  function showGate() {
    closeStream();
    el.workspaceView.classList.add('hidden');
    el.gateView.classList.remove('hidden');
  }

  function showWorkspace() {
    el.gateView.classList.add('hidden');
    el.workspaceView.classList.remove('hidden');
    updateAdminChrome();
  }

  function isMobileViewport() {
    return window.innerWidth <= 768;
  }

  function isTouchDevice() {
    return window.matchMedia && window.matchMedia('(pointer: coarse)').matches;
  }

  // 同步手机端真实可视高度（兼容 iOS Safari / 微信浏览器软键盘弹起）
  let pinningViewport = false;
  function syncViewportHeight() {
    const vv = window.visualViewport;
    const height = Math.round(vv ? vv.height : window.innerHeight);
    const offsetTop = Math.round(vv ? vv.offsetTop : 0);
    if (height > 0) {
      document.documentElement.style.setProperty('--app-height', `${height}px`);
      document.documentElement.style.setProperty('--app-offset-top', `${offsetTop}px`);
    }
    const layoutHeight = window.innerHeight || height;
    const keyboardInset = Math.max(0, layoutHeight - height - offsetTop);
    document.body.classList.toggle('keyboard-open', keyboardInset > 80);
    if (!pinningViewport && (window.scrollX || window.scrollY || window.pageYOffset)) {
      pinningViewport = true;
      window.scrollTo(0, 0);
      pinningViewport = false;
    }
    if (document.activeElement === el.chatInput) {
      scrollFeedToBottom(false);
    }
  }

  function pinVisualViewport() {
    syncViewportHeight();
    requestAnimationFrame(syncViewportHeight);
    setTimeout(syncViewportHeight, 80);
    setTimeout(syncViewportHeight, 260);
  }

  function updateAdminChrome() {
    const mobile = isMobileViewport();
    if (isAdmin) {
      el.leftSidebar.classList.remove('hidden');
      el.openLeftBtn.classList.remove('hidden');
      el.openAnnModalBtn.classList.remove('hidden');
      el.headerAdminBtn.innerHTML = mobile ? icon('settings') : `${icon('settings')}<span>AI配置</span>`;
      el.headerAdminBtn.title = '配置 AI 管家';
    } else {
      el.leftSidebar.classList.add('hidden');
      el.openLeftBtn.classList.add('hidden');
      el.openAnnModalBtn.classList.add('hidden');
      el.headerAdminBtn.textContent = mobile ? '管理' : '管理员';
      el.headerAdminBtn.title = '管理员登录';
    }
    renderAnnouncementBar();
  }

  // ---------- 受邀加入逻辑 ----------
  async function lookupGateInvite(code) {
    const clean = String(code || '').trim().toUpperCase();
    if (!clean) return;
    try {
      const { trip } = await api(`/api/invite/${encodeURIComponent(clean)}`);
      gateTargetTrip = trip;
      gateClaimId = '';

      // 如果本机已经以该团成员身份加入过，直接进群聊
      if (profile.memberByTrip[trip.id] && trip.members.some((m) => m.id === profile.memberByTrip[trip.id])) {
        if (location.search.includes('join=')) {
          history.replaceState(null, '', location.pathname);
        }
        await enterTrip(trip.id);
        return;
      }

      el.gateTripName.textContent = trip.name;
      el.gateTripMeta.textContent = `邀请码：${trip.inviteCode} ｜ 当前 ${trip.members.length} 位成员 ｜ ${trip.expenseCount} 笔账单`;

      if (trip.members.length > 0) {
        el.gateClaimWrap.classList.remove('hidden');
        el.gateClaimList.innerHTML = trip.members
          .map(
            (m) => `
            <button type="button" class="claim-chip" data-claim-id="${escapeHtml(m.id)}">
              ${renderAvatarHtml(m.name, m.color, m.avatar, 'avatar-sm')}
              <span>${escapeHtml(m.name)}</span>
            </button>`
          )
          .join('');
      } else {
        el.gateClaimWrap.classList.add('hidden');
      }

      el.gateNickInput.value = profile.nickname || '';
      el.gateCodeForm.classList.add('hidden');
      el.gateInviteBox.classList.remove('hidden');
      el.gateNickInput.focus();
    } catch (err) {
      showToast(err.message || '未找到该出游团');
    }
  }

  // ---------- 加载并进入指定出游团 ----------
  async function loadAdminTrips() {
    if (!isAdmin) return;
    const { trips } = await api('/api/trips');
    adminTrips = trips || [];
    renderAdminTripList();
  }

  function renderAdminTripList() {
    if (!isAdmin) return;
    if (adminTrips.length === 0) {
      el.tripList.innerHTML = '<div style="padding:16px;font-size:12px;color:#94a3b8;text-align:center;">还没有出游团，点上方开启第一个吧</div>';
      return;
    }
    el.tripList.innerHTML = adminTrips
      .map((t) => {
        const active = currentTrip && currentTrip.id === t.id;
        return `
          <div class="trip-nav-item ${active ? 'active' : ''}" data-select-trip="${escapeHtml(t.id)}">
            <div class="trip-nav-info">
              <div class="trip-nav-name">${escapeHtml(t.name)}</div>
              <div class="trip-nav-meta">码 ${escapeHtml(t.inviteCode)} · ${t.members.length}人 · ${t.expenses.length}笔</div>
            </div>
            <button class="trip-nav-del" type="button" data-del-trip="${escapeHtml(t.id)}" title="删除出游团">${icon('close')}</button>
          </div>`;
      })
      .join('');
  }

  async function enterTrip(tripId) {
    try {
      const data = await api(`/api/trips/${encodeURIComponent(tripId)}`);
      currentTrip = data.trip;
      currentSettlement = data.settlement;
      currentMessages = data.messages || [];
      manuallyExpandedAiIds.clear();
      manuallyCollapsedAiIds.clear();
      pendingImages = [];
      renderPendingImages();
      botName = data.botName || 'AI出游管家';
      aiReady = Boolean(data.aiReady);

      profile.lastTripId = currentTrip.id;
      saveProfile();

      showWorkspace();
      renderHeader();
      renderMessages();
      renderRightBoard();
      renderAdminTripList();
      connectStream(currentTrip.id);
    } catch (err) {
      showToast(err.message || '加载出游团失败');
      if (!isAdmin) showGate();
    }
  }

  function renderHeader() {
    if (!currentTrip) {
      el.currentTripTitle.textContent = '请先开启或选择一个出游团';
      el.currentTripSub.textContent = '';
      el.copyInviteBtn.classList.add('hidden');
      el.myProfileBtn.classList.add('hidden');
      return;
    }
    el.copyInviteBtn.classList.remove('hidden');
    el.currentTripTitle.textContent = currentTrip.name;
    const names = currentTrip.members.map((m) => m.name).join('、');
    el.currentTripSub.textContent = `${currentTrip.members.length} 位成员：${names} ｜ 邀请码 ${currentTrip.inviteCode}`;

    const myId = getMyMemberId();
    const me = currentTrip.members.find((m) => m.id === myId);
    if (me) {
      el.myProfileBtn.classList.remove('hidden');
      el.myProfileBtn.innerHTML = renderAvatarHtml(me.name, me.color, me.avatar);
      el.myProfileBtn.title = `${me.name}（点击修改名字与头像）`;
    } else {
      el.myProfileBtn.classList.add('hidden');
    }

    const mobile = isMobileViewport();
    if (aiReady) {
      el.aiStatusDot.innerHTML = `${icon('spark')}<span>${mobile ? 'AI' : `${escapeHtml(botName)} 在线`}</span>`;
      el.aiStatusDot.classList.remove('unconfigured');
    } else {
      el.aiStatusDot.innerHTML = `${icon('alert')}<span>${mobile ? '未配' : 'AI 未配置'}</span>`;
      el.aiStatusDot.classList.add('unconfigured');
    }
  }

  // ---------- 渲染消息与内嵌动作卡片 ----------
  function renderActionCardsHtml(meta) {
    const cards = meta && Array.isArray(meta.cards) ? meta.cards : [];
    if (cards.length === 0) return '';

    const parts = cards.map((card) => {
      if (card.type === 'expense' && card.expense) {
        const exp = card.expense;
        const urls = extractAllUrls(exp.link);
        const linkBtn = urls[0]
          ? `<a class="link-pill-btn" href="${escapeHtml(urls[0])}" target="_blank" rel="noopener noreferrer">打开${escapeHtml(detectPlatformLabel(urls[0]))}链接${icon('external')}</a>`
          : '';
        const fxBadge = formatForeignBadge(exp);
        return `
          <div class="action-card action-card-exp">
            <div class="action-card-head">
              <span class="action-card-tag">${icon('check')}已自动记账 · ${escapeHtml(exp.category || '其他')}</span>
              <span class="action-card-amount">${formatYuan(exp.amountCents)}</span>
            </div>
            <div class="action-card-title">${escapeHtml(exp.title)}</div>
            ${fxBadge ? `<div style="margin-bottom:6px;"><span class="fx-orig-tag">${icon('currency')}${escapeHtml(fxBadge)}</span></div>` : ''}
            <div class="action-card-meta">
              <span>付款人：<strong>${escapeHtml(card.payerName || '')}</strong></span>
              <span>分摊：${escapeHtml((card.participantNames || []).join('、'))}</span>
              <span>人均 ${formatYuan(card.perPersonCents)}</span>
            </div>
            <div class="action-card-foot">
              <div>${linkBtn}</div>
              <button class="link-btn danger-text" type="button" data-undo-expense="${escapeHtml(exp.id)}">撤回这笔账</button>
            </div>
          </div>`;
      }

      if (card.type === 'settlement' && card.settlement) {
        const s = card.settlement;
        const transferHtml =
          s.transfers.length === 0
            ? '<div style="font-size:12px;color:#059669;">大家实付与应摊已持平，无需互相转账！</div>'
            : s.transfers
                .map(
                  (t) => `
                  <div style="display:flex;justify-content:space-between;align-items:center;padding:5px 0;border-bottom:1px dashed #e2e8f0;font-size:13px;">
                    <span><strong>${escapeHtml(t.fromName)}</strong> → <strong>${escapeHtml(t.toName)}</strong></span>
                    <strong style="color:#2563eb;">${formatYuan(t.amountCents)}</strong>
                  </div>`
                )
                .join('');

        return `
          <div class="action-card action-card-settle">
            <div class="action-card-head">
              <span class="action-card-tag" style="background:#eff6ff;color:#2563eb;">${icon('clipboard')}实时精确结算单</span>
              <span class="action-card-amount">${formatYuan(s.totalCents)}</span>
            </div>
            <div class="action-card-meta" style="margin-bottom:8px;">
              <span>共 ${card.expenseCount || 0} 笔花费</span>
              <span>${card.memberCount || 0} 人同行</span>
              <span>总人均 ${formatYuan(s.avgCents)}</span>
            </div>
            ${transferHtml}
            <div class="action-card-foot">
              <button class="link-btn" type="button" data-open-bill-tab="1">去右侧标记结清 →</button>
              <button class="btn btn-primary btn-xs" type="button" data-copy-bill="1">复制微信群账单</button>
            </div>
          </div>`;
      }

      if (card.type === 'itinerary') {
        const summaryText =
          card.dayCount > 0
            ? `已更新行程板（${card.dayCount} 天 · ${card.stopCount || 0} 站含导航）`
            : '已同步更新「行程攻略板」';
        return `
          <div class="action-card" style="border-left:4px solid #7c3aed;">
            <div class="action-card-head" style="margin-bottom:0;">
              <span style="font-size:13px;font-weight:700;color:#6d28d9;display:inline-flex;align-items:center;gap:6px;">${icon('map')}${escapeHtml(summaryText)}</span>
              <button class="btn btn-ghost btn-xs" type="button" data-open-itinerary-tab="1">立即查看</button>
            </div>
          </div>`;
      }

      if (card.type === 'hotels' && Array.isArray(card.hotels) && card.hotels.length > 0) {
        const dateNote =
          card.checkIn && card.checkOut ? ` · ${card.checkIn} ~ ${card.checkOut}` : '';
        const platClass = (p) => {
          if (p === '美团') return 'plat-meituan';
          if (p === '携程') return 'plat-ctrip';
          if (p === '去哪儿') return 'plat-qunar';
          if (p === '高德地图') return 'plat-amap';
          return 'plat-source';
        };
        const itemsHtml = card.hotels
          .map((h) => {
            const links = Array.isArray(h.links) ? h.links : [];
            const compareBtns = links
              .map((lk) => {
                const safe = sanitizeHttpUrl(lk.url);
                if (!safe) return '';
                return `<a class="compare-btn ${platClass(lk.platform)}" href="${escapeHtml(safe)}" target="_blank" rel="noopener noreferrer">${escapeHtml(lk.platform)}比价${icon('external')}</a>`;
              })
              .join('');
            const srcSafe = sanitizeHttpUrl(h.sourceUrl);
            const srcBtn = srcSafe
              ? `<a class="compare-btn plat-source" href="${escapeHtml(srcSafe)}" target="_blank" rel="noopener noreferrer">参考来源${icon('external')}</a>`
              : '';
            const metaLine = [h.rating, h.highlights].filter(Boolean).join(' ｜ ');
            return `
              <div class="hotel-item">
                <div class="hotel-item-head">
                  <span class="hotel-item-name">${escapeHtml(h.name)}</span>
                  ${h.priceRange ? `<span class="hotel-item-price">${escapeHtml(h.priceRange)}</span>` : ''}
                </div>
                ${metaLine ? `<div class="hotel-item-meta">${escapeHtml(metaLine)}</div>` : ''}
                <div class="hotel-compare-bar">${compareBtns}${srcBtn}</div>
              </div>`;
          })
          .join('');

        return `
          <div class="action-card action-card-hotel">
            <div class="action-card-head" style="margin-bottom:2px;">
              <span class="action-card-tag" style="background:#fef3c7;color:#b45309;">${icon('hotel')}联网酒店比价 · ${escapeHtml(card.destination || '')}${escapeHtml(dateNote)}</span>
            </div>
            <div class="hotel-list">${itemsHtml}</div>
            <div class="hotel-disclaimer">提示：各平台实时房态与会员券价动态波动，点击上方按钮可一键直达美团/携程/去哪儿核对当下实价。</div>
          </div>`;
      }

      if (card.type === 'gallery' && Array.isArray(card.images) && card.images.length > 0) {
        const itemsHtml = card.images
          .map((img) => {
            const thumb = sanitizeHttpUrl(img.thumbUrl || img.url);
            const full = sanitizeHttpUrl(img.url || img.thumbUrl);
            if (!thumb && !full) return '';
            const primary = thumb || full;
            const fallback = full && full !== primary ? full : '';
            const onErr = fallback
              ? `if(!this.dataset.tried){this.dataset.tried='1';this.src='${escapeHtml(fallback)}';}else{this.closest('.gallery-item').style.display='none';}`
              : `this.closest('.gallery-item').style.display='none';`;
            return `
              <div class="gallery-item" data-lightbox-src="${escapeHtml(full || primary)}" title="${escapeHtml(img.title || '点击查看大图')}">
                <img src="${escapeHtml(primary)}" alt="${escapeHtml(img.title || '实景配图')}" loading="lazy" referrerpolicy="no-referrer" onerror="${onErr}" />
                ${img.title ? `<div class="gallery-caption">${escapeHtml(img.title)}</div>` : ''}
              </div>`;
          })
          .filter(Boolean)
          .join('');

        if (!itemsHtml) return '';
        return `
          <div class="action-card action-card-gallery">
            <div class="action-card-head" style="margin-bottom:2px;">
              <span class="action-card-tag" style="background:#f5f3ff;color:#6d28d9;">${icon('image')}实景参考配图${card.topic ? ' · ' + escapeHtml(card.topic) : ''}</span>
              <span class="pane-hint">点击放大</span>
            </div>
            <div class="gallery-grid">${itemsHtml}</div>
          </div>`;
      }
      return '';
    });

    return `<div class="action-cards">${parts.join('')}</div>`;
  }

  function buildAiPreviewText(content) {
    const plain = String(content || '')
      .replace(/```[\s\S]*?```/g, ' [代码] ')
      .replace(/!\[([^\]]*)\]\((https?:\/\/[^)]+)\)/g, ' [图片] ')
      .replace(/\[([^\]]+)\]\((https?:\/\/[^)]+)\)/g, '$1')
      .replace(/[#>*_`~|]+/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();
    if (!plain) return 'AI 管家回复（点击展开详情）';
    return plain.length > 52 ? `${plain.slice(0, 52)}...` : plain;
  }

  function buildAiCardTagsHtml(meta) {
    const cards = meta && Array.isArray(meta.cards) ? meta.cards : [];
    if (cards.length === 0) return '';
    const labels = [];
    cards.forEach((c) => {
      if (c.type === 'expense') labels.push('自动记账');
      else if (c.type === 'settlement') labels.push('结算单');
      else if (c.type === 'itinerary') labels.push('行程攻略');
      else if (c.type === 'hotels') labels.push('酒店比价');
      else if (c.type === 'gallery') labels.push('实景配图');
    });
    const unique = [...new Set(labels)];
    if (unique.length === 0) return '';
    return `<div class="ai-collapsed-tags">${unique
      .map((t) => `<span class="ai-collapsed-tag">${escapeHtml(t)}</span>`)
      .join('')}</div>`;
  }

  function getLatestAiMessageId() {
    for (let i = currentMessages.length - 1; i >= 0; i--) {
      if (currentMessages[i] && currentMessages[i].senderType === 'ai') {
        return currentMessages[i].id;
      }
    }
    return '';
  }

  function shouldAiStartCollapsed(msg) {
    if (!msg || msg.senderType !== 'ai') return false;
    if (manuallyExpandedAiIds.has(msg.id)) return false;
    if (manuallyCollapsedAiIds.has(msg.id)) return true;
    if (msg.id === getLatestAiMessageId()) return false;
    const elapsed = Date.now() - Number(msg.createdAt || 0);
    return elapsed >= AI_AUTO_COLLAPSE_MS;
  }

  function buildMessageNode(msg) {
    if (msg.senderType === 'system') {
      const div = document.createElement('div');
      div.className = 'msg-system';
      div.dataset.msgId = msg.id;
      div.textContent = msg.content;
      return div;
    }

    const myId = getMyMemberId();
    const isAi = msg.senderType === 'ai';
    const isMine = !isAi && msg.memberId && msg.memberId === myId;
    const now = Date.now();
    const elapsed = now - Number(msg.createdAt || 0);
    const aiCollapsed = isAi ? shouldAiStartCollapsed(msg) : false;

    const row = document.createElement('div');
    row.className = `msg-row ${isMine ? 'mine' : ''} ${isAi ? 'ai-msg' : ''} ${aiCollapsed ? 'ai-collapsed' : ''}`;
    row.dataset.msgId = msg.id;
    row.dataset.createdAt = String(Number(msg.createdAt || 0));
    if (msg.memberId) row.dataset.memberId = msg.memberId;

    const liveMember =
      !isAi && msg.memberId && currentTrip
        ? currentTrip.members.find((m) => m.id === msg.memberId)
        : null;
    const displayName = liveMember ? liveMember.name : msg.senderName;
    const displayColor = liveMember ? liveMember.color : msg.senderColor || '#2563eb';
    const displayAvatar = liveMember ? liveMember.avatar : msg.senderAvatar || '';

    const avatarHtml = isAi
      ? `<div class="avatar avatar-ai">${icon('compass')}</div>`
      : renderAvatarHtml(displayName, displayColor, displayAvatar);

    const urls = !isAi ? extractAllUrls(msg.content) : [];
    const linkPillsHtml =
      urls.length > 0
        ? `<div class="link-pills">
            ${urls
              .map(
                (u) =>
                  `<a class="link-pill-btn" href="${escapeHtml(u)}" target="_blank" rel="noopener noreferrer">打开${escapeHtml(detectPlatformLabel(u))}链接${icon('external')}</a>`
              )
              .join('')}
            <button class="link-pill-copy" type="button" data-copy-raw="${escapeHtml(msg.content)}">复制文案</button>
          </div>`
        : '';

    const msgImages =
      !isAi && msg.meta && Array.isArray(msg.meta.images) ? msg.meta.images.filter(Boolean) : [];
    const msgSticker = !isAi && msg.meta && msg.meta.sticker ? msg.meta.sticker : null;
    const isCustomStickerImg =
      !isAi && Boolean(msg.meta && msg.meta.isSticker) && msgImages.length === 1 && !String(msg.content || '').trim();
    const imagesHtml =
      msgImages.length > 0 && !isCustomStickerImg
        ? `<div class="msg-images ${msgImages.length === 1 ? 'count-1' : 'count-multi'}">
            ${msgImages
              .map(
                (src) =>
                  `<img class="msg-img-thumb" src="${escapeHtml(src)}" data-lightbox-src="${escapeHtml(src)}" alt="聊天图片" loading="lazy" />`
              )
              .join('')}
          </div>
          <div class="msg-receipt-bar">
            <button class="receipt-ocr-btn" type="button" data-ocr-receipt-imgs="${escapeHtml(JSON.stringify(msgImages))}">${icon('receipt')}AI识票记账</button>
          </div>`
        : '';

    const hasText = Boolean(String(msg.content || '').trim());
    const mediaOnlyClass = !isAi && !hasText && msgImages.length > 0 ? ' media-only' : '';
    const bubbleContentHtml = isAi
      ? `<div class="md-content">${renderMarkdown(msg.content)}</div>`
      : `${hasText ? `<div class="md-content">${renderMarkdown(msg.content)}</div>` : ''}${imagesHtml}${linkPillsHtml}`;

    // 自己 10 秒内发出的消息显示撤回倒计时按钮
    let recallBtnHtml = '';
    if (isMine && elapsed < RECALL_WINDOW_MS) {
      const remainSec = Math.max(1, Math.ceil((RECALL_WINDOW_MS - elapsed) / 1000));
      recallBtnHtml = `<button class="recall-btn" type="button" data-recall-msg="${escapeHtml(msg.id)}" data-created-at="${Number(msg.createdAt || 0)}">撤回 (${remainSec}s)</button>`;
    }

    // AI 消息折叠控制区 / 大表情包无外框展示
    let aiMetaCtrlHtml = '';
    let contentWrapHtml = `<div class="msg-bubble${mediaOnlyClass}">${bubbleContentHtml}</div>${renderActionCardsHtml(msg.meta)}`;

    if (msgSticker && !hasText) {
      const sBg = /^#[0-9a-fA-F]{6}$/.test(String(msgSticker.bg || '')) ? msgSticker.bg : '#eff6ff';
      const sColor = /^#[0-9a-fA-F]{6}$/.test(String(msgSticker.color || '')) ? msgSticker.color : '#1d4ed8';
      contentWrapHtml = `
        <div class="msg-sticker-card" style="background:${escapeHtml(sBg)};color:${escapeHtml(sColor)};">
          <div class="msg-sticker-emoji">${escapeHtml(msgSticker.emoji || '✨')}</div>
          <div class="msg-sticker-label">${escapeHtml(msgSticker.label || '')}</div>
          ${msgSticker.sub ? `<div class="msg-sticker-sub">${escapeHtml(msgSticker.sub)}</div>` : ''}
        </div>`;
    } else if (isCustomStickerImg) {
      contentWrapHtml = `<img class="msg-sticker-img" src="${escapeHtml(msgImages[0])}" data-lightbox-src="${escapeHtml(msgImages[0])}" alt="表情包" loading="lazy" />`;
    }

    if (isAi) {
      const isLatestAi = msg.id === getLatestAiMessageId();
      const showAutoHint =
        !aiCollapsed && !isLatestAi && !manuallyExpandedAiIds.has(msg.id) && elapsed < AI_AUTO_COLLAPSE_MS;
      const aiRemainSec = Math.max(1, Math.ceil((AI_AUTO_COLLAPSE_MS - elapsed) / 1000));
      aiMetaCtrlHtml = `
        ${showAutoHint ? `<span class="ai-fold-hint">${aiRemainSec}s后折叠</span>` : ''}
        <button class="ai-toggle-fold-btn" type="button" data-toggle-ai-fold="${escapeHtml(msg.id)}">${foldLabel(aiCollapsed)}</button>
        ${isAdmin ? `<button class="ai-delete-btn" type="button" data-delete-ai-msg="${escapeHtml(msg.id)}" title="管理员删除此条 AI 回复">删除</button>` : ''}
      `;

      contentWrapHtml = `
        <div class="ai-collapsed-bar" data-expand-ai="${escapeHtml(msg.id)}" title="点击展开 AI 完整回复">
          <div class="ai-collapsed-main">
            <div class="ai-collapsed-preview">${escapeHtml(buildAiPreviewText(msg.content))}</div>
            ${buildAiCardTagsHtml(msg.meta)}
          </div>
          <span class="ai-collapsed-cta">${foldLabel(true)}</span>
        </div>
        <div class="ai-full-wrap">
          <div class="msg-bubble">${bubbleContentHtml}</div>
          ${renderActionCardsHtml(msg.meta)}
        </div>
      `;
    }

    row.innerHTML = `
      ${avatarHtml}
      <div class="msg-body">
        <div class="msg-meta">
          <span class="msg-sender">${escapeHtml(displayName)}</span>
          ${isAi ? '<span class="ai-badge">AI 管家</span>' : ''}
          <span>${formatTime(msg.createdAt)}</span>
          ${recallBtnHtml}
          ${aiMetaCtrlHtml}
        </div>
        ${contentWrapHtml}
      </div>`;

    return row;
  }

  function setAiRowCollapsed(row, msgId, collapsed, isManual = false) {
    if (!row) return;
    if (isManual) {
      if (!collapsed) {
        // 用户自己点开后，永久保持展开不再自动折叠
        manuallyExpandedAiIds.add(msgId);
        manuallyCollapsedAiIds.delete(msgId);
      } else {
        manuallyExpandedAiIds.delete(msgId);
        manuallyCollapsedAiIds.add(msgId);
      }
    }
    row.classList.toggle('ai-collapsed', collapsed);
    const btn = row.querySelector('[data-toggle-ai-fold]');
    if (btn) btn.innerHTML = foldLabel(collapsed);
    const hint = row.querySelector('.ai-fold-hint');
    if (hint && (collapsed || isManual)) hint.remove();
  }

  function applyRecalledMessage(recalledMsg) {
    if (!recalledMsg || !recalledMsg.id) return;
    const idx = currentMessages.findIndex((m) => m.id === recalledMsg.id);
    if (idx !== -1) {
      currentMessages[idx] = recalledMsg;
    }
    const oldNode = el.messageFeed.querySelector(`[data-msg-id="${CSS.escape(recalledMsg.id)}"]`);
    if (oldNode) {
      oldNode.replaceWith(buildMessageNode(recalledMsg));
    }
  }

  function applyDeletedMessage(messageId) {
    if (!messageId) return;
    currentMessages = currentMessages.filter((m) => m.id !== messageId);
    manuallyExpandedAiIds.delete(messageId);
    manuallyCollapsedAiIds.delete(messageId);
    const node = el.messageFeed.querySelector(`[data-msg-id="${CSS.escape(messageId)}"]`);
    if (node) node.remove();
    if (currentMessages.length === 0 && streamingMap.size === 0) {
      renderMessages();
    }
  }

  // 统一轻量定时器：驱动 10s 撤回按钮倒计时与 AI 对话 10s 自动折叠
  function tickMessageTimers() {
    const now = Date.now();

    // 1. 自己消息 10s 撤回倒计时
    el.messageFeed.querySelectorAll('.recall-btn').forEach((btn) => {
      const createdAt = Number(btn.dataset.createdAt || 0);
      const remain = RECALL_WINDOW_MS - (now - createdAt);
      if (remain <= 0) {
        btn.remove();
      } else {
        btn.textContent = `撤回 (${Math.ceil(remain / 1000)}s)`;
      }
    });

    // 2. AI 对话超过 10s 自动折叠（最后 1 条 AI 消息 & 用户手动点开的永不自动折叠）
    const latestAiId = getLatestAiMessageId();
    el.messageFeed.querySelectorAll('.msg-row.ai-msg[data-msg-id]').forEach((row) => {
      const msgId = row.dataset.msgId;
      if (!msgId || row.classList.contains('ai-collapsed')) return;
      if (msgId === latestAiId || manuallyExpandedAiIds.has(msgId)) {
        const hint = row.querySelector('.ai-fold-hint');
        if (hint) hint.remove();
        return;
      }
      const createdAt = Number(row.dataset.createdAt || 0);
      if (!createdAt) return;
      const remain = AI_AUTO_COLLAPSE_MS - (now - createdAt);
      if (remain <= 0) {
        setAiRowCollapsed(row, msgId, true, false);
      } else {
        const hint = row.querySelector('.ai-fold-hint');
        if (hint) hint.textContent = `${Math.ceil(remain / 1000)}s后折叠`;
      }
    });

    // 3. 顶部集合公告倒计时刷新
    const cdEl = el.announcementBar && el.announcementBar.querySelector('[data-ann-target]');
    if (cdEl) {
      const targetMs = Number(cdEl.dataset.annTarget || 0);
      if (targetMs > 0) {
        cdEl.innerHTML = `${icon('clock')}<span>${escapeHtml(formatCountdownText(targetMs))}</span>`;
        cdEl.classList.toggle('arrived', targetMs <= now);
      }
    }
  }

  setInterval(tickMessageTimers, 500);

  function scrollFeedToBottom(smooth = false) {
    el.messageFeed.scrollTo({
      top: el.messageFeed.scrollHeight,
      behavior: smooth ? 'smooth' : 'auto'
    });
  }

  function renderMessages() {
    el.messageFeed.innerHTML = '';
    streamingMap.clear();
    if (currentMessages.length === 0) {
      el.messageFeed.innerHTML =
        '<div class="msg-system">开始在群里讨论目的地、粘贴美团/携程链接，或点下方「问AI」唤起出游管家吧！</div>';
      return;
    }
    const frag = document.createDocumentFragment();
    currentMessages.forEach((m) => frag.appendChild(buildMessageNode(m)));
    el.messageFeed.appendChild(frag);
    scrollFeedToBottom(false);
  }

  function appendMessageIfNew(msg) {
    if (!msg || !msg.id) return;
    if (currentMessages.some((m) => m.id === msg.id)) return;
    currentMessages.push(msg);
    el.messageFeed.appendChild(buildMessageNode(msg));
    scrollFeedToBottom(true);
  }

  // ---------- SSE 实时流 ----------
  function closeStream() {
    if (eventSource) {
      eventSource.close();
      eventSource = null;
    }
  }

  function connectStream(tripId) {
    closeStream();
    const es = new EventSource(`/api/trips/${encodeURIComponent(tripId)}/stream`);
    eventSource = es;

    es.addEventListener('message', (ev) => {
      try {
        const msg = JSON.parse(ev.data);
        appendMessageIfNew(msg);
      } catch (_) {}
    });

    es.addEventListener('message_recalled', (ev) => {
      try {
        const { message } = JSON.parse(ev.data);
        if (message) applyRecalledMessage(message);
      } catch (_) {}
    });

    es.addEventListener('message_deleted', (ev) => {
      try {
        const { messageId } = JSON.parse(ev.data);
        if (messageId) applyDeletedMessage(messageId);
      } catch (_) {}
    });

    es.addEventListener('ai_start', (ev) => {
      try {
        const { tempId, botName: bn } = JSON.parse(ev.data);
        const row = document.createElement('div');
        row.className = 'msg-row ai-msg';
        row.dataset.tempId = tempId;
        row.innerHTML = `
          <div class="avatar avatar-ai">${icon('compass')}</div>
          <div class="msg-body">
            <div class="msg-meta">
              <span class="msg-sender">${escapeHtml(bn || botName)}</span>
              <span class="ai-badge">AI 管家</span>
            </div>
            <div class="msg-bubble">
              <div class="ai-status-line"><span class="pulse-dot"></span><span class="status-text">正在思考并结合项目上下文处理...</span></div>
              <div class="md-content stream-content"></div>
            </div>
          </div>`;
        el.messageFeed.appendChild(row);
        streamingMap.set(tempId, {
          el: row,
          statusEl: row.querySelector('.status-text'),
          statusWrap: row.querySelector('.ai-status-line'),
          contentEl: row.querySelector('.stream-content'),
          text: ''
        });
        scrollFeedToBottom(true);
      } catch (_) {}
    });

    es.addEventListener('ai_status', (ev) => {
      try {
        const { tempId, status } = JSON.parse(ev.data);
        const st = streamingMap.get(tempId);
        if (st && st.statusEl) {
          st.statusWrap.classList.remove('hidden');
          st.statusEl.textContent = status;
          scrollFeedToBottom(false);
        }
      } catch (_) {}
    });

    es.addEventListener('ai_delta', (ev) => {
      try {
        const { tempId, delta } = JSON.parse(ev.data);
        const st = streamingMap.get(tempId);
        if (st) {
          st.text += delta;
          st.contentEl.innerHTML = renderMarkdown(st.text);
          scrollFeedToBottom(false);
        }
      } catch (_) {}
    });

    es.addEventListener('ai_done', (ev) => {
      try {
        const { tempId, message } = JSON.parse(ev.data);
        const st = streamingMap.get(tempId);
        if (st && st.el) {
          st.el.remove();
          streamingMap.delete(tempId);
        }
        appendMessageIfNew(message);
      } catch (_) {}
    });

    es.addEventListener('ai_error', (ev) => {
      try {
        const { tempId, error } = JSON.parse(ev.data);
        if (tempId && streamingMap.has(tempId)) {
          streamingMap.get(tempId).el.remove();
          streamingMap.delete(tempId);
        }
        showToast(error || 'AI 回复失败');
      } catch (_) {}
    });

    es.addEventListener('member_updated', (ev) => {
      try {
        const { member } = JSON.parse(ev.data);
        if (member && member.id) {
          applyMemberUpdateToFeed(member);
        }
      } catch (_) {}
    });

    es.addEventListener('context_update', (ev) => {
      try {
        const { trip, settlement } = JSON.parse(ev.data);
        if (trip && currentTrip && trip.id === currentTrip.id) {
          currentTrip = trip;
          currentSettlement = settlement;
          renderHeader();
          renderRightBoard();
          if (isAdmin) {
            const idx = adminTrips.findIndex((t) => t.id === trip.id);
            if (idx !== -1) {
              adminTrips[idx] = trip;
              renderAdminTripList();
            }
          }
        }
      } catch (_) {}
    });
  }

  function applyMemberUpdateToFeed(member) {
    if (!member || !member.id) return;
    currentMessages.forEach((m) => {
      if (m.memberId === member.id) {
        m.senderName = member.name;
        m.senderColor = member.color;
        m.senderAvatar = member.avatar || '';
      }
    });
    const rows = el.messageFeed.querySelectorAll(`.msg-row[data-member-id="${CSS.escape(member.id)}"]`);
    rows.forEach((row) => {
      const avEl = row.querySelector(':scope > .avatar');
      if (avEl) {
        avEl.outerHTML = renderAvatarHtml(member.name, member.color, member.avatar);
      }
      const nameEl = row.querySelector('.msg-sender');
      if (nameEl) nameEl.textContent = member.name;
    });
  }

  // ---------- 顶部置顶公告 & 集合倒计时渲染 ----------
  function renderAnnouncementBar() {
    if (!el.announcementBar) return;
    const ann = currentTrip && currentTrip.context && currentTrip.context.announcement;
    if (!ann || !ann.text) {
      el.announcementBar.classList.add('hidden');
      el.announcementBar.innerHTML = '';
      return;
    }
    el.announcementBar.classList.remove('hidden');
    el.announcementBar.classList.toggle('collapsed', announcementCollapsed);
    const hasTarget = Number(ann.targetTime) > 0;
    const isArrived = hasTarget && Number(ann.targetTime) <= Date.now();
    const targetStr = hasTarget
      ? new Date(Number(ann.targetTime)).toLocaleString('zh-CN', {
          month: '2-digit',
          day: '2-digit',
          hour: '2-digit',
          minute: '2-digit',
          hour12: false
        })
      : '';
    const locHtml = ann.location
      ? `<a class="ann-nav-link" href="${escapeHtml(buildAmapUrl(ann.location))}" target="_blank" rel="noopener noreferrer">${icon('pin')}${escapeHtml(ann.location)}（导航）</a>`
      : '';
    const cdHtml = hasTarget
      ? `<span class="ann-countdown ${isArrived ? 'arrived' : ''}" data-ann-target="${Number(ann.targetTime)}">${icon('clock')}<span>${escapeHtml(formatCountdownText(ann.targetTime))}</span></span><span>集合时间：${escapeHtml(targetStr)}</span>`
      : '';

    el.announcementBar.innerHTML = `
      <div class="ann-left">
        <span class="ann-icon">${icon('megaphone')}</span>
        <div class="ann-content">
          <div class="ann-text">${escapeHtml(ann.text)}</div>
          ${cdHtml || locHtml ? `<div class="ann-meta">${cdHtml}${locHtml}</div>` : ''}
        </div>
      </div>
      <div class="ann-actions">
        ${isAdmin ? '<button class="ann-btn" type="button" data-ann-edit="1">编辑</button>' : ''}
        <button class="ann-btn" type="button" data-ann-collapse="1">${announcementCollapsed ? '展开' : '收起'}</button>
      </div>
    `;
  }

  // ---------- 行程按天时间轴卡片 + 高德/百度一键导航 ----------
  function renderItineraryPane() {
    if (!currentTrip) return;
    const days = (currentTrip.context && Array.isArray(currentTrip.context.itineraryDays)
      ? currentTrip.context.itineraryDays
      : []);
    const md = (currentTrip.context && currentTrip.context.itineraryMd) || '';

    if (days.length > 0) {
      if (activeItineraryDayFilter !== 'all' && !days.some((d) => String(d.day) === String(activeItineraryDayFilter))) {
        activeItineraryDayFilter = 'all';
      }
      const tabsHtml = `
        <div class="it-day-tabs">
          <button class="it-day-pill ${activeItineraryDayFilter === 'all' ? 'active' : ''}" type="button" data-it-day-filter="all">全部 (${days.length}天)</button>
          ${days
            .map(
              (d) =>
                `<button class="it-day-pill ${String(activeItineraryDayFilter) === String(d.day) ? 'active' : ''}" type="button" data-it-day-filter="${d.day}">Day ${d.day}</button>`
            )
            .join('')}
        </div>`;

      const visibleDays =
        activeItineraryDayFilter === 'all'
          ? days
          : days.filter((d) => String(d.day) === String(activeItineraryDayFilter));

      const cardsHtml = visibleDays
        .map((d) => {
          const items = Array.isArray(d.items) ? d.items : [];
          const doneCount = items.filter((it) => it.done).length;
          const itemsHtml =
            items.length === 0
              ? '<div class="pane-hint" style="padding:6px 2px;">当天暂无站点，点击右上角「+ 加一站」补充</div>'
              : items
                  .map((it) => {
                    const navPlace = it.location || it.title;
                    return `
                      <div class="it-stop-item ${it.done ? 'done' : ''}">
                        <input
                          class="it-stop-check"
                          type="checkbox"
                          data-toggle-stop-done="1"
                          data-day-id="${escapeHtml(d.id)}"
                          data-stop-id="${escapeHtml(it.id)}"
                          ${it.done ? 'checked' : ''}
                          title="打卡标记已完成"
                        />
                        <div class="it-stop-body">
                          <div class="it-stop-top">
                            ${it.time ? `<span class="it-stop-time">${escapeHtml(it.time)}</span>` : ''}
                            <span class="it-stop-name">${escapeHtml(it.title)}</span>
                            ${it.cost ? `<span class="it-stop-cost">${escapeHtml(it.cost)}</span>` : ''}
                          </div>
                          ${it.note ? `<div class="it-stop-note">${escapeHtml(it.note)}</div>` : ''}
                          <div class="it-stop-foot">
                            <div class="it-nav-group">
                              <a class="it-nav-btn it-nav-amap" href="${escapeHtml(buildAmapUrl(navPlace))}" target="_blank" rel="noopener noreferrer">${icon('compass')}高德导航</a>
                              <a class="it-nav-btn it-nav-baidu" href="${escapeHtml(buildBaiduMapUrl(navPlace))}" target="_blank" rel="noopener noreferrer">${icon('map')}百度地图</a>
                            </div>
                            <button class="it-edit-btn" type="button" data-edit-stop="1" data-day-id="${escapeHtml(d.id)}" data-stop-id="${escapeHtml(it.id)}">编辑</button>
                          </div>
                        </div>
                      </div>`;
                  })
                  .join('');

          return `
            <div class="it-day-card">
              <div class="it-day-head">
                <div style="min-width:0;">
                  <span class="it-day-badge">Day ${d.day}</span>
                  <span class="it-day-title">${escapeHtml(d.title || '')}</span>
                  ${d.date ? `<span class="pane-hint" style="margin-left:5px;">${escapeHtml(d.date)}</span>` : ''}
                </div>
                <span class="it-day-progress">${doneCount}/${items.length} 已打卡</span>
              </div>
              <div class="it-stop-list">${itemsHtml}</div>
            </div>`;
        })
        .join('');

      el.itineraryContent.innerHTML = tabsHtml + cardsHtml;
      return;
    }

    if (md && md.trim()) {
      el.itineraryContent.innerHTML = `
        <div class="md-content">${renderMarkdown(md)}</div>
        <div class="it-legacy-tip">
          <span>可升级为按天打卡 + 一键导航卡片</span>
          <button class="btn btn-primary btn-xs" type="button" data-upgrade-itinerary="1">AI 一键转换</button>
        </div>`;
    } else {
      el.itineraryContent.innerHTML =
        '<div class="empty-pane">还没有沉淀行程攻略。<br/>点右上角「加一站」手动添加，或在群里点「查路线攻略」「整理行程板」，AI 会自动生成按天时间轴与高德/百度一键导航卡片。</div>';
    }
  }

  // ---------- 实时汇率速算 ----------
  async function loadFxRates() {
    if (fxRatesData) {
      updateFxCalc();
      return;
    }
    try {
      fxRatesData = await api('/api/fx/rates');
      updateFxCalc();
    } catch (_) {
      el.fxRateMeta.textContent = '汇率加载失败';
    }
  }

  function updateFxCalc() {
    if (!fxRatesData || !Array.isArray(fxRatesData.currencies)) return;
    const code = el.fxCurrencySelect.value || 'JPY';
    const amt = Number(el.fxAmountInput.value);
    const meta = fxRatesData.currencies.find((c) => c.code === code);
    if (!meta) return;
    const rmb = Number.isFinite(amt) && amt > 0 ? amt * meta.cnyPerUnit : 0;
    el.fxResultText.textContent = `≈ ¥${rmb.toFixed(2)}`;
    const srcText = fxRatesData.source === 'live' ? '实时汇率' : '参考汇率';
    el.fxRateMeta.textContent = `1 ${code} ≈ ¥${Number(meta.cnyPerUnit.toFixed(4))}（${srcText}）`;
  }

  // ---------- 右侧任务看板渲染 ----------
  function renderRightBoard() {
    if (!currentTrip || !currentSettlement) return;
    const s = currentSettlement;

    renderAnnouncementBar();
    el.billBadge.textContent = formatYuan(s.totalCents);
    el.memberBadge.textContent = String(currentTrip.members.length);
    el.boardTotal.textContent = formatYuan(s.totalCents);
    el.boardExpCount.textContent = `${currentTrip.expenses.length} 笔`;
    el.boardInviteCode.textContent = currentTrip.inviteCode || '------';

    // Tab 1: 行程攻略（按天时间轴 + 一键导航）
    renderItineraryPane();

    // Tab 2: 转账方案
    if (s.transfers.length === 0) {
      el.boardTransfers.innerHTML =
        currentTrip.expenses.length === 0
          ? '<div class="empty-pane" style="padding:16px;">暂无账单，可在群聊中直接说“@AI 我付了午饭 240 元”自动记账</div>'
          : '<div class="empty-pane" style="padding:16px;">大家费用已持平，无需转账！</div>';
    } else {
      el.boardTransfers.innerHTML = s.transfers
        .map(
          (t) => `
          <div class="mini-card ${t.settled ? 'settled' : ''}">
            <div class="mini-card-row">
              <span><strong>${escapeHtml(t.fromName)}</strong> → <strong>${escapeHtml(t.toName)}</strong></span>
              <strong class="transfer-val">${formatYuan(t.amountCents)}</strong>
            </div>
            <div class="mini-card-row" style="margin-top:6px;">
              <span class="pane-hint">${t.settled ? '已结清' : '待转账'}</span>
              <label style="display:inline-flex;align-items:center;gap:5px;font-size:12px;cursor:pointer;">
                <input type="checkbox" data-settle-key="${escapeHtml(t.key)}" ${t.settled ? 'checked' : ''} />
                <span>${t.settled ? '已结清' : '标记结清'}</span>
              </label>
            </div>
          </div>`
        )
        .join('');
    }

    // Tab 2: 花费流水
    const memberById = new Map(currentTrip.members.map((m) => [m.id, m]));
    if (currentTrip.expenses.length === 0) {
      el.boardExpenses.innerHTML = '';
    } else {
      el.boardExpenses.innerHTML = [...currentTrip.expenses]
        .reverse()
        .map((e) => {
          const payer = memberById.get(e.payerId);
          const urls = extractAllUrls(e.link);
          const linkHtml = urls[0]
            ? `<a class="inline-link" style="font-size:12px;" href="${escapeHtml(urls[0])}" target="_blank" rel="noopener noreferrer">打开${escapeHtml(detectPlatformLabel(urls[0]))}链接${icon('external')}</a>`
            : '';
          const fxBadge = formatForeignBadge(e);
          return `
            <div class="mini-card">
              <div class="mini-card-row">
                <strong>${escapeHtml(e.title)}</strong>
                <strong>${formatYuan(e.amountCents)}</strong>
              </div>
              ${fxBadge ? `<div><span class="fx-orig-tag">${icon('currency')}${escapeHtml(fxBadge)}</span></div>` : ''}
              <div class="mini-card-row" style="margin-top:4px;">
                <span class="pane-hint">${escapeHtml(payer ? payer.name : '未知')} 付款 · ${escapeHtml(e.category)} · ${escapeHtml(e.date || '')}</span>
                <button class="link-btn danger-text" type="button" data-undo-expense="${escapeHtml(e.id)}">撤回</button>
              </div>
              ${linkHtml ? `<div style="margin-top:4px;">${linkHtml}</div>` : ''}
            </div>`;
        })
        .join('');
    }

    // Tab 3: 成员列表
    const myId = getMyMemberId();
    el.boardMembers.innerHTML = currentTrip.members
      .map((m) => {
        const isMe = m.id === myId;
        const actions = [];
        if (isMe || isAdmin) {
          actions.push(
            `<button class="link-btn" type="button" data-edit-member="${escapeHtml(m.id)}">${isMe ? '改名字/头像' : '编辑'}</button>`
          );
        }
        if (isAdmin && !m.isAdmin) {
          actions.push(
            `<button class="link-btn danger-text" type="button" data-remove-member="${escapeHtml(m.id)}">移除</button>`
          );
        }
        return `
        <div class="mini-card">
          <div class="mini-card-row">
            <div style="display:flex;align-items:center;gap:8px;min-width:0;">
              ${renderAvatarHtml(m.name, m.color, m.avatar, 'avatar-sm')}
              <strong style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${escapeHtml(m.name)}</strong>
              ${m.isAdmin ? '<span class="mini-badge">团长</span>' : ''}
              ${isMe ? '<span class="mini-badge" style="background:#dcfce7;color:#15803d;">我</span>' : ''}
            </div>
            <div style="display:flex;align-items:center;gap:4px;flex-shrink:0;">${actions.join('')}</div>
          </div>
        </div>`;
      })
      .join('');
  }

  function switchBoardTab(tabName) {
    document.querySelectorAll('.board-tab').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.tab === tabName);
    });
    el.tabItinerary.classList.toggle('hidden', tabName !== 'itinerary');
    el.tabBill.classList.toggle('hidden', tabName !== 'bill');
    el.tabMembers.classList.toggle('hidden', tabName !== 'members');
  }

  function openBoard(tabName) {
    if (window.innerWidth <= 768) {
      el.leftSidebar.classList.add('mobile-closed');
    }
    el.rightBoard.classList.remove('collapsed');
    if (tabName) switchBoardTab(tabName);
    if (window.innerWidth <= 1024) {
      el.mobileOverlay.classList.remove('hidden');
    }
  }

  function closeDrawers() {
    if (window.innerWidth <= 1024) {
      el.rightBoard.classList.add('collapsed');
    }
    if (window.innerWidth <= 768) {
      el.leftSidebar.classList.add('mobile-closed');
    }
    el.mobileOverlay.classList.add('hidden');
  }

  // ---------- 管理员 AI 配置弹窗 ----------
  async function openAiConfigModal() {
    if (!isAdmin) {
      el.adminLoginModal.showModal();
      el.adminPasswordInput.focus();
      return;
    }
    try {
      const data = await api('/api/ai-config?scope=global');
      const cfg = data.config;
      aiPresets = data.presets || [];
      defaultSystemPrompt = data.defaultSystemPrompt || '';

      el.aiPresetBar.innerHTML = aiPresets
        .map(
          (p) =>
            `<button type="button" class="preset-btn ${p.id === cfg.provider ? 'active' : ''}" data-preset="${escapeHtml(p.id)}">${escapeHtml(p.label)}</button>`
        )
        .join('');

      el.aiBotName.value = cfg.botName || 'AI出游管家';
      el.aiBaseUrl.value = cfg.baseUrl || '';
      el.aiModel.value = cfg.model || '';
      el.aiApiKey.value = '';
      el.aiKeyStatus.textContent = cfg.hasApiKey ? `已保存 (${cfg.apiKeyMasked})` : '尚未配置';
      el.aiSearchProvider.value =
        cfg.searchProvider === 'none' ? 'builtin' : cfg.searchProvider || 'builtin';
      el.aiSearchApiKey.value = '';
      el.aiSearchKeyStatus.textContent = cfg.hasSearchApiKey ? `已保存 (${cfg.searchApiKeyMasked})` : '';
      const needSearchKey = !['builtin', 'off', 'none'].includes(el.aiSearchProvider.value);
      el.aiSearchKeyField.classList.toggle('hidden', !needSearchKey);
      el.aiSystemPrompt.value = cfg.systemPrompt || defaultSystemPrompt;
      el.aiTestResult.classList.add('hidden');

      el.aiConfigModal.showModal();
    } catch (err) {
      showToast(err.message || '加载 AI 配置失败');
    }
  }

  // ---------- 修改成员名字与头像弹窗 ----------
  let editingMemberId = '';
  let draftAvatar = '';
  let draftColor = '#2563eb';

  function renderProfilePreview() {
    const name = el.profileNameInput.value.trim() || '我的名字';
    el.profileNamePreview.textContent = name;
    el.profileAvatarPreview.innerHTML = renderAvatarHtml(name, draftColor, draftAvatar, 'avatar-lg');
    el.profileEmojiBar.querySelectorAll('.emoji-opt').forEach((btn) => {
      btn.classList.toggle('active', draftAvatar === `emoji:${btn.dataset.emoji}`);
    });
    el.profileColorBar.querySelectorAll('.color-dot').forEach((btn) => {
      btn.classList.toggle('active', draftColor.toLowerCase() === btn.dataset.color.toLowerCase());
    });
  }

  function openProfileModal(targetMemberId) {
    if (!currentTrip) return;
    const mid = targetMemberId || getMyMemberId();
    const member = currentTrip.members.find((m) => m.id === mid);
    if (!member) {
      showToast('未找到成员信息');
      return;
    }
    closeDrawers();
    editingMemberId = member.id;
    draftAvatar = member.avatar || '';
    draftColor = member.color || AVATAR_COLORS[0];

    el.profileNameInput.value = member.name || '';
    el.profileAvatarFile.value = '';
    el.profileEmojiBar.innerHTML = AVATAR_EMOJIS.map(
      (em) => `<button type="button" class="emoji-opt" data-emoji="${escapeHtml(em)}">${escapeHtml(em)}</button>`
    ).join('');
    el.profileColorBar.innerHTML = AVATAR_COLORS.map(
      (c) => `<button type="button" class="color-dot" data-color="${escapeHtml(c)}" style="background:${escapeHtml(c)}" aria-label="颜色 ${escapeHtml(c)}"></button>`
    ).join('');

    renderProfilePreview();
    el.profileModal.showModal();
  }

  // ---------- 问AI 模式切换 ----------
  function setAskAiMode(on) {
    askAiMode = Boolean(on);
    el.askAiToggle.classList.toggle('active', askAiMode);
    el.chatForm.classList.toggle('ai-mode', askAiMode);
    const mobile = isMobileViewport();
    if (askAiMode) {
      el.chatInput.placeholder = mobile
        ? `向 ${botName} 提问：查攻略 / 记账 / 结算...`
        : `正在向 ${botName} 提问：查攻略、报销记账、总结账单...`;
    } else {
      el.chatInput.placeholder = mobile
        ? '发消息、贴美团链接，或点左侧问AI...'
        : '发消息给群友，直接粘贴美团/携程链接，或点左侧「问AI」/ 输入 @AI 唤起管家...';
    }
  }

  // ---------- 待发送图片预览与上传 ----------
  function renderPendingImages() {
    if (pendingImages.length === 0) {
      el.pendingImagesBar.classList.add('hidden');
      el.pendingImagesBar.innerHTML = '';
      return;
    }
    el.pendingImagesBar.classList.remove('hidden');
    const anyUploading = pendingImages.some((p) => p.uploading);
    el.pendingImagesBar.innerHTML =
      pendingImages
        .map(
          (item) => `
          <div class="pending-img-item ${item.uploading ? 'uploading' : ''}">
            <img src="${escapeHtml(item.previewUrl)}" alt="待发送图片" />
            <button class="pending-img-rm" type="button" data-rm-pending-img="${escapeHtml(item.id)}" aria-label="移除">${icon('close')}</button>
          </div>`
        )
        .join('') +
      `<button class="pending-receipt-btn" type="button" data-send-pending-receipt="1" ${anyUploading ? 'disabled' : ''}>${icon('receipt')}识票记账发送</button>`;
  }

  async function handleSelectedImages(fileList) {
    if (!currentTrip) return;
    const files = Array.from(fileList || []).filter((f) => f && f.type.startsWith('image/'));
    if (files.length === 0) return;

    const remainSlots = 4 - pendingImages.length;
    if (remainSlots <= 0) {
      showToast('单条消息最多发送 4 张图片');
      return;
    }
    const toProcess = files.slice(0, remainSlots);
    if (files.length > remainSlots) {
      showToast(`最多保留 4 张图片，已选择前 ${remainSlots} 张`);
    }

    for (const file of toProcess) {
      const localId = 'pimg_' + Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 6);
      try {
        const dataUrl = await compressChatImageFile(file);
        const item = { id: localId, previewUrl: dataUrl, serverUrl: '', uploading: true };
        pendingImages.push(item);
        renderPendingImages();

        const res = await api(`/api/trips/${encodeURIComponent(currentTrip.id)}/images`, {
          method: 'POST',
          body: JSON.stringify({ dataUrl })
        });
        item.serverUrl = res.url;
        item.uploading = false;
        renderPendingImages();
      } catch (err) {
        pendingImages = pendingImages.filter((p) => p.id !== localId);
        renderPendingImages();
        showToast(err.message || '图片上传失败');
      }
    }
  }

  function openLightbox(src) {
    if (!src) return;
    el.lightboxImg.src = src;
    el.lightboxOriginLink.href = src;
    el.imageLightbox.classList.remove('hidden');
  }

  function closeLightbox() {
    el.imageLightbox.classList.add('hidden');
    el.lightboxImg.src = '';
  }

  // ---------- 表情包与 Emoji 面板 ----------
  function renderEmojiPickerContent() {
    el.epStickersPane.innerHTML = `<div class="ep-sticker-grid">${BUILTIN_STICKERS.map(
      (s) => `
      <button type="button" class="ep-sticker-btn" data-send-sticker="${escapeHtml(s.id)}" style="background:${escapeHtml(s.bg)};color:${escapeHtml(s.color)};">
        <span class="ep-sticker-emoji">${escapeHtml(s.emoji)}</span>
        <span class="ep-sticker-label">${escapeHtml(s.label)}</span>
      </button>`
    ).join('')}</div>`;

    el.epEmojiPane.innerHTML = `<div class="ep-emoji-grid">${CHAT_EMOJIS.map(
      (em) => `<button type="button" class="ep-emoji-btn" data-insert-emoji="${escapeHtml(em)}">${escapeHtml(em)}</button>`
    ).join('')}</div>`;

    renderCustomStickersGrid();
  }

  function renderCustomStickersGrid() {
    if (customStickers.length === 0) {
      el.epCustomGrid.innerHTML =
        '<div class="empty-pane" style="grid-column:1/-1;padding:22px 12px;">还没有收藏自定义表情包，点上方「添加我的表情包」上传手机里的 GIF 或表情图吧！</div>';
      return;
    }
    el.epCustomGrid.innerHTML = customStickers
      .map(
        (url, idx) => `
        <div class="ep-custom-item" data-send-custom-sticker="${escapeHtml(url)}">
          <img src="${escapeHtml(url)}" alt="自定义表情" loading="lazy" />
          <button type="button" class="ep-custom-del" data-del-custom-sticker="${idx}" aria-label="删除收藏">${icon('close')}</button>
        </div>`
      )
      .join('');
  }

  function switchEmojiTab(tab) {
    el.emojiPickerPanel.querySelectorAll('.ep-tab').forEach((b) => {
      b.classList.toggle('active', b.dataset.epTab === tab);
    });
    el.epStickersPane.classList.toggle('hidden', tab !== 'stickers');
    el.epEmojiPane.classList.toggle('hidden', tab !== 'emoji');
    el.epCustomPane.classList.toggle('hidden', tab !== 'custom');
  }

  function toggleEmojiPicker(forceOpen = null) {
    const willOpen = forceOpen !== null ? forceOpen : el.emojiPickerPanel.classList.contains('hidden');
    el.emojiPickerPanel.classList.toggle('hidden', !willOpen);
    el.emojiPickerToggle.classList.toggle('active', willOpen);
  }

  function insertEmojiAtCursor(emoji) {
    const ta = el.chatInput;
    const start = ta.selectionStart ?? ta.value.length;
    const end = ta.selectionEnd ?? ta.value.length;
    ta.value = ta.value.slice(0, start) + emoji + ta.value.slice(end);
    const pos = start + emoji.length;
    ta.focus();
    ta.setSelectionRange(pos, pos);
    ta.style.height = 'auto';
    ta.style.height = Math.min(ta.scrollHeight, 120) + 'px';
  }

  async function sendStickerMessage({ sticker = null, imageUrl = '' }) {
    if (!currentTrip) return;
    const myMemberId = getMyMemberId();
    if (!myMemberId) {
      showToast('请先填写你的名字加入该出游团');
      return;
    }
    toggleEmojiPicker(false);
    try {
      const payload = {
        memberId: myMemberId,
        content: '',
        askAi: false
      };
      if (sticker) payload.sticker = sticker;
      if (imageUrl) {
        payload.images = [imageUrl];
        payload.isSticker = true;
      }
      const res = await api(`/api/trips/${encodeURIComponent(currentTrip.id)}/messages`, {
        method: 'POST',
        body: JSON.stringify(payload)
      });
      appendMessageIfNew(res.message);
    } catch (err) {
      showToast(err.message || '发送表情包失败');
    }
  }

  // ---------- 发送群聊消息 ----------
  async function sendChatMessage(overrideText = null, forceAi = null, overrideImages = null) {
    if (!currentTrip) return;
    const text = (overrideText !== null ? overrideText : el.chatInput.value).trim();
    const usePendingImgs = overrideImages === null && overrideText === null;
    if (usePendingImgs && pendingImages.some((p) => p.uploading)) {
      showToast('图片正在上传，请稍候一秒再发送');
      return;
    }
    const images = Array.isArray(overrideImages)
      ? overrideImages.filter(Boolean)
      : usePendingImgs
        ? pendingImages.map((p) => p.serverUrl).filter(Boolean)
        : [];
    if (!text && images.length === 0) return;

    const myMemberId = getMyMemberId();
    if (!myMemberId) {
      showToast('请先填写你的名字加入该出游团');
      return;
    }

    const askAi = forceAi !== null ? forceAi : askAiMode;
    if (overrideText === null) {
      el.chatInput.value = '';
      el.chatInput.style.height = 'auto';
      pendingImages = [];
      renderPendingImages();
    }

    try {
      const res = await api(`/api/trips/${encodeURIComponent(currentTrip.id)}/messages`, {
        method: 'POST',
        body: JSON.stringify({
          memberId: myMemberId,
          content: text,
          images,
          askAi
        })
      });
      appendMessageIfNew(res.message);
    } catch (err) {
      showToast(err.message || '发送失败');
    }
  }

  // ---------- 事件绑定 ----------
  // 着陆页事件
  el.gateCodeForm.addEventListener('submit', (e) => {
    e.preventDefault();
    lookupGateInvite(el.gateCodeInput.value);
  });

  el.gateBackCodeBtn.addEventListener('click', () => {
    gateTargetTrip = null;
    gateClaimId = '';
    el.gateInviteBox.classList.add('hidden');
    el.gateCodeForm.classList.remove('hidden');
    el.gateCodeInput.focus();
  });

  el.gateClaimList.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-claim-id]');
    if (!btn) return;
    const id = btn.dataset.claimId;
    gateClaimId = gateClaimId === id ? '' : id;
    el.gateClaimList.querySelectorAll('.claim-chip').forEach((b) => {
      b.classList.toggle('selected', b.dataset.claimId === gateClaimId);
    });
    if (gateClaimId) el.gateNickInput.value = '';
  });

  el.gateNickInput.addEventListener('input', () => {
    if (el.gateNickInput.value.trim()) {
      gateClaimId = '';
      el.gateClaimList.querySelectorAll('.claim-chip').forEach((b) => b.classList.remove('selected'));
    }
  });

  el.gateJoinConfirmBtn.addEventListener('click', async () => {
    if (!gateTargetTrip) return;
    const nick = el.gateNickInput.value.trim();
    if (!gateClaimId && !nick) {
      showToast('请输入你的名字，或点选认领已有成员');
      return;
    }
    try {
      const res = await api(`/api/trips/${encodeURIComponent(gateTargetTrip.id)}/join`, {
        method: 'POST',
        body: JSON.stringify({
          claimMemberId: gateClaimId || undefined,
          memberName: nick || undefined,
          avatar: !gateClaimId && profile.avatar ? profile.avatar : undefined,
          color: !gateClaimId && profile.color ? profile.color : undefined
        })
      });
      if (res.member) {
        profile.nickname = res.member.name;
        if (res.member.avatar) profile.avatar = res.member.avatar;
        if (res.member.color) profile.color = res.member.color;
      }
      profile.memberByTrip[res.trip.id] = res.member.id;
      saveProfile();
      if (location.search.includes('join=')) {
        history.replaceState(null, '', location.pathname);
      }
      await enterTrip(res.trip.id);
      showToast(`欢迎 ${res.member.name} 加入「${res.trip.name}」`);
    } catch (err) {
      showToast(err.message || '加入失败');
    }
  });

  el.gateAdminLoginBtn.addEventListener('click', () => {
    el.adminPasswordInput.value = '';
    el.adminLoginModal.showModal();
    el.adminPasswordInput.focus();
  });

  // 管理员登录/退出
  el.headerAdminBtn.addEventListener('click', () => {
    if (isAdmin) {
      openAiConfigModal();
    } else {
      el.adminPasswordInput.value = '';
      el.adminLoginModal.showModal();
      el.adminPasswordInput.focus();
    }
  });

  el.adminLoginClose.addEventListener('click', () => el.adminLoginModal.close());
  el.adminLoginCancel.addEventListener('click', () => el.adminLoginModal.close());

  el.adminLoginForm.addEventListener('submit', async (e) => {
    e.preventDefault();
    try {
      const res = await api('/api/admin/login', {
        method: 'POST',
        body: JSON.stringify({ password: el.adminPasswordInput.value })
      });
      adminToken = res.token;
      localStorage.setItem(STORAGE_ADMIN_TOKEN, adminToken);
      isAdmin = true;
      el.adminLoginModal.close();
      showToast('管理员登录成功');
      await loadAdminTrips();
      if (adminTrips.length > 0) {
        const targetId = currentTrip ? currentTrip.id : adminTrips[0].id;
        await enterTrip(targetId);
      } else {
        showWorkspace();
        renderHeader();
        el.newTripModal.showModal();
      }
    } catch (err) {
      showToast(err.message || '口令错误');
    }
  });

  el.adminLogoutBtn.addEventListener('click', () => {
    adminToken = '';
    isAdmin = false;
    localStorage.removeItem(STORAGE_ADMIN_TOKEN);
    updateAdminChrome();
    el.messageFeed.querySelectorAll('.ai-delete-btn').forEach((btn) => btn.remove());
    showToast('已退出管理员模式');
  });

  // 左侧管理员栏操作
  el.openLeftBtn.addEventListener('click', () => {
    if (window.innerWidth <= 1024) {
      el.rightBoard.classList.add('collapsed');
    }
    el.leftSidebar.classList.remove('mobile-closed');
    el.mobileOverlay.classList.remove('hidden');
  });
  el.closeLeftBtn.addEventListener('click', closeDrawers);
  el.mobileOverlay.addEventListener('click', closeDrawers);

  el.newTripBtn.addEventListener('click', () => {
    closeDrawers();
    el.newTripNameInput.value = '';
    el.newTripCreatorInput.value = profile.nickname || '团长';
    el.newTripModal.showModal();
    el.newTripNameInput.focus();
  });
  el.newTripClose.addEventListener('click', () => el.newTripModal.close());
  el.newTripCancel.addEventListener('click', () => el.newTripModal.close());

  el.newTripForm.addEventListener('submit', async (e) => {
    e.preventDefault();
    const name = el.newTripNameInput.value.trim();
    const creatorName = el.newTripCreatorInput.value.trim() || '团长';
    if (!name) return;
    try {
      const res = await api('/api/trips', {
        method: 'POST',
        body: JSON.stringify({
          name,
          creatorName,
          creatorAvatar: profile.avatar || '',
          creatorColor: profile.color || ''
        })
      });
      profile.nickname = creatorName;
      profile.memberByTrip[res.trip.id] = res.boundMemberId;
      saveProfile();
      el.newTripModal.close();
      await loadAdminTrips();
      await enterTrip(res.trip.id);
      closeDrawers();
      showToast(`已开启出游团「${name}」`);
    } catch (err) {
      showToast(err.message || '创建失败');
    }
  });

  el.tripList.addEventListener('click', async (e) => {
    const delBtn = e.target.closest('[data-del-trip]');
    if (delBtn) {
      e.stopPropagation();
      const id = delBtn.dataset.delTrip;
      const target = adminTrips.find((t) => t.id === id);
      if (!confirm(`确定删除出游团「${target ? target.name : ''}」及其所有聊天与账单记录吗？`)) return;
      try {
        await api(`/api/trips/${encodeURIComponent(id)}`, { method: 'DELETE' });
        await loadAdminTrips();
        if (currentTrip && currentTrip.id === id) {
          currentTrip = null;
          if (adminTrips.length > 0) await enterTrip(adminTrips[0].id);
          else {
            closeStream();
            renderHeader();
            el.messageFeed.innerHTML = '<div class="msg-system">点击左上角「开启新出游团」创建一个新项目</div>';
          }
        }
        showToast('已删除出游团');
      } catch (err) {
        showToast(err.message || '删除失败');
      }
      return;
    }

    const item = e.target.closest('[data-select-trip]');
    if (item) {
      await enterTrip(item.dataset.selectTrip);
      closeDrawers();
    }
  });

  // AI 配置弹窗
  el.openAiConfigBtn.addEventListener('click', () => {
    closeDrawers();
    openAiConfigModal();
  });
  el.aiConfigClose.addEventListener('click', () => el.aiConfigModal.close());
  el.aiConfigCancel.addEventListener('click', () => el.aiConfigModal.close());

  // 点击弹窗遮罩空白处关闭（移动端单手操作更友好）
  [el.adminLoginModal, el.newTripModal, el.aiConfigModal, el.profileModal].forEach((dlg) => {
    dlg.addEventListener('click', (e) => {
      if (e.target === dlg) dlg.close();
    });
  });

  // 修改名字与头像弹窗事件
  el.myProfileBtn.addEventListener('click', () => openProfileModal());
  el.profileClose.addEventListener('click', () => el.profileModal.close());
  el.profileCancel.addEventListener('click', () => el.profileModal.close());

  el.profileNameInput.addEventListener('input', renderProfilePreview);

  el.profileEmojiBar.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-emoji]');
    if (!btn) return;
    const val = `emoji:${btn.dataset.emoji}`;
    draftAvatar = draftAvatar === val ? '' : val;
    renderProfilePreview();
  });

  el.profileColorBar.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-color]');
    if (!btn) return;
    draftColor = btn.dataset.color;
    renderProfilePreview();
  });

  el.profileResetAvatarBtn.addEventListener('click', () => {
    draftAvatar = '';
    el.profileAvatarFile.value = '';
    renderProfilePreview();
  });

  el.profileAvatarFile.addEventListener('change', async (e) => {
    const file = e.target.files && e.target.files[0];
    if (!file) return;
    try {
      draftAvatar = await compressAvatarFile(file);
      renderProfilePreview();
      showToast('照片已裁剪压缩，点「保存修改」生效');
    } catch (err) {
      showToast(err.message || '图片处理失败');
    }
  });

  el.profileForm.addEventListener('submit', async (e) => {
    e.preventDefault();
    if (!currentTrip || !editingMemberId) return;
    const nextName = el.profileNameInput.value.trim();
    if (!nextName) {
      showToast('请输入群聊昵称');
      return;
    }
    try {
      const res = await api(
        `/api/trips/${encodeURIComponent(currentTrip.id)}/members/${encodeURIComponent(editingMemberId)}`,
        {
          method: 'PATCH',
          body: JSON.stringify({
            name: nextName,
            color: draftColor,
            avatar: draftAvatar
          })
        }
      );
      currentTrip = res.trip;
      currentSettlement = res.settlement;
      if (editingMemberId === getMyMemberId()) {
        profile.nickname = res.member.name;
        profile.color = res.member.color;
        profile.avatar = res.member.avatar || '';
        saveProfile();
      }
      applyMemberUpdateToFeed(res.member);
      renderHeader();
      renderRightBoard();
      el.profileModal.close();
      showToast('名字与头像已更新');
    } catch (err) {
      showToast(err.message || '更新失败');
    }
  });

  el.aiPresetBar.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-preset]');
    if (!btn) return;
    const preset = aiPresets.find((p) => p.id === btn.dataset.preset);
    if (!preset) return;
    el.aiPresetBar.querySelectorAll('.preset-btn').forEach((b) => {
      b.classList.toggle('active', b === btn);
    });
    if (preset.baseUrl) el.aiBaseUrl.value = preset.baseUrl;
    if (preset.defaultModel) el.aiModel.value = preset.defaultModel;
  });

  el.aiSearchProvider.addEventListener('change', () => {
    const needKey = !['builtin', 'off', 'none'].includes(el.aiSearchProvider.value);
    el.aiSearchKeyField.classList.toggle('hidden', !needKey);
  });

  el.resetPromptBtn.addEventListener('click', () => {
    el.aiSystemPrompt.value = defaultSystemPrompt;
    showToast('已恢复默认管家指令');
  });

  el.testSearchBtn.addEventListener('click', async () => {
    el.testSearchBtn.disabled = true;
    el.aiTestResult.classList.remove('hidden', 'ok', 'err');
    el.aiTestResult.textContent = '正在测试联网搜索酒店信息...';
    try {
      const res = await api('/api/ai-config/test-search', {
        method: 'POST',
        body: JSON.stringify({
          scope: 'global',
          searchProvider: el.aiSearchProvider.value,
          searchApiKey: el.aiSearchApiKey.value.trim()
        })
      });
      if (res.count > 0) {
        el.aiTestResult.classList.add('ok');
        el.aiTestResult.innerHTML = `${icon('check')}<span>联网搜索正常（${escapeHtml(res.provider)}，${res.latencyMs}ms，抓取到 ${res.count} 条结果）｜示例：${escapeHtml(res.sampleTitle)}</span>`;
      } else {
        el.aiTestResult.classList.add('err');
        el.aiTestResult.innerHTML = `${icon('alert')}<span>联网返回 0 条结果：${escapeHtml(res.message || '请检查搜索源配置或服务器外网连通性')}</span>`;
      }
    } catch (err) {
      el.aiTestResult.classList.add('err');
      el.aiTestResult.innerHTML = `${icon('close')}<span>${escapeHtml(err.message || '联网测试失败')}</span>`;
    } finally {
      el.testSearchBtn.disabled = false;
    }
  });

  el.testAiBtn.addEventListener('click', async () => {
    const activePreset = el.aiPresetBar.querySelector('.preset-btn.active');
    el.testAiBtn.disabled = true;
    el.aiTestResult.classList.remove('hidden', 'ok', 'err');
    el.aiTestResult.textContent = '正在向模型发送测试请求...';
    try {
      const res = await api('/api/ai-config/test', {
        method: 'POST',
        body: JSON.stringify({
          scope: 'global',
          provider: activePreset ? activePreset.dataset.preset : 'custom',
          baseUrl: el.aiBaseUrl.value.trim(),
          apiKey: el.aiApiKey.value.trim(),
          model: el.aiModel.value.trim()
        })
      });
      el.aiTestResult.classList.add('ok');
      el.aiTestResult.innerHTML = `${icon('check')}<span>连接成功！耗时 ${res.latencyMs}ms｜模型：${escapeHtml(res.model)}｜回复：${escapeHtml(res.reply)}</span>`;
    } catch (err) {
      el.aiTestResult.classList.add('err');
      el.aiTestResult.innerHTML = `${icon('close')}<span>${escapeHtml(err.message || '连接失败')}</span>`;
    } finally {
      el.testAiBtn.disabled = false;
    }
  });

  el.aiConfigForm.addEventListener('submit', async (e) => {
    e.preventDefault();
    const activePreset = el.aiPresetBar.querySelector('.preset-btn.active');
    try {
      const res = await api('/api/ai-config', {
        method: 'PUT',
        body: JSON.stringify({
          scope: 'global',
          botName: el.aiBotName.value.trim(),
          provider: activePreset ? activePreset.dataset.preset : 'custom',
          baseUrl: el.aiBaseUrl.value.trim(),
          apiKey: el.aiApiKey.value.trim(),
          model: el.aiModel.value.trim(),
          systemPrompt: el.aiSystemPrompt.value.trim(),
          searchProvider: el.aiSearchProvider.value,
          searchApiKey: el.aiSearchApiKey.value.trim()
        })
      });
      botName = res.config.botName;
      aiReady = Boolean(res.config.hasApiKey);
      renderHeader();
      el.aiConfigModal.close();
      showToast('AI 管家配置已保存');
    } catch (err) {
      showToast(err.message || '保存失败');
    }
  });

  // 邀请链接复制
  async function copyInviteLink() {
    if (!currentTrip) return;
    await copyText(buildInviteUrl(currentTrip));
    showToast(`邀请链接已复制（邀请码：${currentTrip.inviteCode}），发给伙伴填名即入群`);
  }

  async function copyInviteMsg() {
    if (!currentTrip) return;
    const msg = `邀请你加入【${currentTrip.name}】AI 出游管家群聊！\n点开链接填上名字即可加入一起查攻略、AA 记账：\n${buildInviteUrl(currentTrip)}\n（邀请码：${currentTrip.inviteCode}）`;
    await copyText(msg);
    showToast('微信群邀请文案已复制');
  }

  el.copyInviteBtn.addEventListener('click', copyInviteLink);
  el.boardCopyLinkBtn.addEventListener('click', copyInviteLink);
  el.boardCopyMsgBtn.addEventListener('click', copyInviteMsg);

  // 右侧看板切换
  el.toggleBoardBtn.addEventListener('click', () => {
    if (el.rightBoard.classList.contains('collapsed')) {
      openBoard();
    } else {
      el.rightBoard.classList.add('collapsed');
      el.mobileOverlay.classList.add('hidden');
    }
  });
  el.closeBoardBtn.addEventListener('click', () => {
    el.rightBoard.classList.add('collapsed');
    el.mobileOverlay.classList.add('hidden');
  });

  document.querySelectorAll('.board-tab').forEach((btn) => {
    btn.addEventListener('click', () => switchBoardTab(btn.dataset.tab));
  });

  function openAnnouncementModal() {
    if (!currentTrip || !isAdmin) return;
    const ann = (currentTrip.context && currentTrip.context.announcement) || null;
    el.annTextInput.value = ann ? ann.text || '' : '';
    el.annTimeInput.value = ann && ann.targetTime ? toDatetimeLocalValue(ann.targetTime) : '';
    el.annLocationInput.value = ann ? ann.location || '' : '';
    el.annClearBtn.classList.toggle('hidden', !ann || !ann.text);
    el.announcementModal.showModal();
  }

  function openItineraryStopModal(dayId = '', itemId = '') {
    if (!currentTrip) return;
    const days = (currentTrip.context && Array.isArray(currentTrip.context.itineraryDays)
      ? currentTrip.context.itineraryDays
      : []);
    editingStopCtx = null;
    if (dayId && itemId) {
      const d = days.find((x) => x.id === dayId);
      const it = d && Array.isArray(d.items) ? d.items.find((x) => x.id === itemId) : null;
      if (d && it) {
        editingStopCtx = { dayId: d.id, itemId: it.id };
        el.itStopModalTitle.innerHTML = `${icon('pin')}编辑行程站点`;
        el.itStopDayNum.value = String(d.day || 1);
        el.itStopDayTitle.value = d.title || '';
        el.itStopTime.value = it.time || '';
        el.itStopTitle.value = it.title || '';
        el.itStopLocation.value = it.location || '';
        el.itStopCost.value = it.cost || '';
        el.itStopNote.value = it.note || '';
        el.itStopDeleteBtn.classList.remove('hidden');
        el.itineraryStopModal.showModal();
        return;
      }
    }
    el.itStopModalTitle.innerHTML = `${icon('pin')}添加行程站点`;
    const defaultDay =
      activeItineraryDayFilter !== 'all'
        ? Number(activeItineraryDayFilter) || 1
        : days.length > 0
          ? days[days.length - 1].day
          : 1;
    const matchedDay = days.find((x) => x.day === defaultDay);
    el.itStopDayNum.value = String(defaultDay);
    el.itStopDayTitle.value = matchedDay ? matchedDay.title || '' : '';
    el.itStopTime.value = '';
    el.itStopTitle.value = '';
    el.itStopLocation.value = '';
    el.itStopCost.value = '';
    el.itStopNote.value = '';
    el.itStopDeleteBtn.classList.add('hidden');
    el.itineraryStopModal.showModal();
  }

  async function saveStructuredDays(nextDays) {
    if (!currentTrip) return;
    const res = await api(`/api/trips/${encodeURIComponent(currentTrip.id)}/itinerary`, {
      method: 'PUT',
      body: JSON.stringify({ days: nextDays })
    });
    currentTrip = res.trip;
    currentSettlement = res.settlement;
    renderRightBoard();
  }

  el.openAnnModalBtn.addEventListener('click', openAnnouncementModal);
  el.annModalClose.addEventListener('click', () => el.announcementModal.close());
  el.annModalCancel.addEventListener('click', () => el.announcementModal.close());

  el.announcementForm.addEventListener('submit', async (e) => {
    e.preventDefault();
    if (!currentTrip || !isAdmin) return;
    const text = el.annTextInput.value.trim();
    if (!text) return showToast('请填写公告内容');
    const timeVal = el.annTimeInput.value;
    const targetTime = timeVal ? new Date(timeVal).getTime() : 0;
    const location = el.annLocationInput.value.trim();
    try {
      const res = await api(`/api/trips/${encodeURIComponent(currentTrip.id)}/announcement`, {
        method: 'PUT',
        body: JSON.stringify({
          text,
          targetTime: Number.isFinite(targetTime) && targetTime > 0 ? targetTime : 0,
          location,
          updatedBy: profile.nickname || '管理员'
        })
      });
      currentTrip = res.trip;
      currentSettlement = res.settlement;
      announcementCollapsed = false;
      renderAnnouncementBar();
      el.announcementModal.close();
      showToast('已发布置顶公告');
    } catch (err) {
      showToast(err.message || '发布公告失败');
    }
  });

  el.annClearBtn.addEventListener('click', async () => {
    if (!currentTrip || !isAdmin) return;
    if (!confirm('确定清除当前置顶公告吗？')) return;
    try {
      const res = await api(`/api/trips/${encodeURIComponent(currentTrip.id)}/announcement`, {
        method: 'PUT',
        body: JSON.stringify({ text: '' })
      });
      currentTrip = res.trip;
      currentSettlement = res.settlement;
      renderAnnouncementBar();
      el.announcementModal.close();
      showToast('已清除置顶公告');
    } catch (err) {
      showToast(err.message || '清除失败');
    }
  });

  el.announcementBar.addEventListener('click', (e) => {
    if (e.target.closest('[data-ann-edit]')) {
      openAnnouncementModal();
      return;
    }
    if (e.target.closest('[data-ann-collapse]')) {
      announcementCollapsed = !announcementCollapsed;
      renderAnnouncementBar();
    }
  });

  el.addItineraryStopBtn.addEventListener('click', () => openItineraryStopModal());
  el.itStopClose.addEventListener('click', () => el.itineraryStopModal.close());
  el.itStopCancel.addEventListener('click', () => el.itineraryStopModal.close());

  el.itineraryStopForm.addEventListener('submit', async (e) => {
    e.preventDefault();
    if (!currentTrip) return;
    const dayNum = Math.max(1, Math.min(30, Number(el.itStopDayNum.value) || 1));
    const dayTitle = el.itStopDayTitle.value.trim() || `第 ${dayNum} 天行程`;
    const stopData = {
      time: el.itStopTime.value.trim(),
      title: el.itStopTitle.value.trim(),
      location: el.itStopLocation.value.trim(),
      cost: el.itStopCost.value.trim(),
      note: el.itStopNote.value.trim()
    };
    if (!stopData.title) return showToast('请填写站点名称');

    const days = JSON.parse(
      JSON.stringify((currentTrip.context && currentTrip.context.itineraryDays) || [])
    );

    if (editingStopCtx) {
      let existingDone = false;
      for (const d of days) {
        if (d.id === editingStopCtx.dayId) {
          const idx = (d.items || []).findIndex((x) => x.id === editingStopCtx.itemId);
          if (idx !== -1) {
            existingDone = Boolean(d.items[idx].done);
            if (d.day === dayNum) {
              d.title = dayTitle || d.title;
              d.items[idx] = { ...d.items[idx], ...stopData };
              editingStopCtx = null;
            } else {
              d.items.splice(idx, 1);
            }
          }
        }
      }
      if (editingStopCtx) {
        let targetDay = days.find((d) => d.day === dayNum);
        if (!targetDay) {
          targetDay = { day: dayNum, title: dayTitle, date: '', items: [] };
          days.push(targetDay);
        }
        targetDay.items.push({ ...stopData, done: existingDone });
      }
    } else {
      let targetDay = days.find((d) => d.day === dayNum);
      if (!targetDay) {
        targetDay = { day: dayNum, title: dayTitle, date: '', items: [] };
        days.push(targetDay);
      } else if (dayTitle && (!targetDay.title || targetDay.title === `第 ${dayNum} 天`)) {
        targetDay.title = dayTitle;
      }
      targetDay.items.push({ ...stopData, done: false });
    }

    const cleaned = days
      .filter((d) => d.items && d.items.length > 0)
      .sort((a, b) => a.day - b.day);

    try {
      await saveStructuredDays(cleaned);
      el.itineraryStopModal.close();
      showToast('行程站点已保存');
    } catch (err) {
      showToast(err.message || '保存行程失败');
    }
  });

  el.itStopDeleteBtn.addEventListener('click', async () => {
    if (!currentTrip || !editingStopCtx) return;
    if (!confirm('确定删除这一站行程吗？')) return;
    const days = JSON.parse(
      JSON.stringify((currentTrip.context && currentTrip.context.itineraryDays) || [])
    );
    days.forEach((d) => {
      if (d.id === editingStopCtx.dayId && Array.isArray(d.items)) {
        d.items = d.items.filter((x) => x.id !== editingStopCtx.itemId);
      }
    });
    const cleaned = days.filter((d) => d.items && d.items.length > 0);
    try {
      await saveStructuredDays(cleaned);
      el.itineraryStopModal.close();
      showToast('已删除该行程站点');
    } catch (err) {
      showToast(err.message || '删除失败');
    }
  });

  // 汇率速算小工具事件
  el.fxToggleBtn.addEventListener('click', () => {
    const isHidden = el.fxCalcBody.classList.toggle('hidden');
    el.fxToggleArrow.innerHTML = foldLabel(isHidden);
    if (!isHidden) loadFxRates();
  });
  el.fxAmountInput.addEventListener('input', updateFxCalc);
  el.fxCurrencySelect.addEventListener('change', updateFxCalc);

  // 行程看板卡片交互（按天切换 / 编辑 / 升级旧攻略 / 打卡勾选）
  el.itineraryContent.addEventListener('click', (e) => {
    const pill = e.target.closest('[data-it-day-filter]');
    if (pill) {
      activeItineraryDayFilter = pill.dataset.itDayFilter || 'all';
      renderItineraryPane();
      return;
    }
    const editBtn = e.target.closest('[data-edit-stop]');
    if (editBtn) {
      openItineraryStopModal(editBtn.dataset.dayId, editBtn.dataset.stopId);
      return;
    }
    const upgradeBtn = e.target.closest('[data-upgrade-itinerary]');
    if (upgradeBtn) {
      sendChatMessage('请把我们右侧当前的文字版行程攻略，转换为按天结构化卡片（调用 update_itinerary 并传入 days 参数，给每站补全可导航地名 location）。', true);
      if (window.innerWidth <= 1024) closeDrawers();
    }
  });

  el.itineraryContent.addEventListener('change', async (e) => {
    const chk = e.target.closest('[data-toggle-stop-done]');
    if (!chk || !currentTrip) return;
    try {
      const res = await api(`/api/trips/${encodeURIComponent(currentTrip.id)}/itinerary/toggle-done`, {
        method: 'POST',
        body: JSON.stringify({
          dayId: chk.dataset.dayId,
          itemId: chk.dataset.stopId,
          done: chk.checked
        })
      });
      currentTrip = res.trip;
      currentSettlement = res.settlement;
      renderItineraryPane();
    } catch (err) {
      chk.checked = !chk.checked;
      showToast(err.message || '打卡状态更新失败');
    }
  });

  el.copyItineraryBtn.addEventListener('click', async () => {
    const days = currentTrip && currentTrip.context && currentTrip.context.itineraryDays;
    let text = currentTrip && currentTrip.context && currentTrip.context.itineraryMd;
    if ((!text || !text.trim()) && Array.isArray(days) && days.length > 0) {
      text = days
        .map((d) => {
          const head = `【Day ${d.day}】${d.title || ''}${d.date ? ` (${d.date})` : ''}`;
          const lines = (d.items || []).map(
            (it) => `- ${it.done ? '✅' : '⬜'} ${it.time ? it.time + ' ' : ''}${it.title}${it.cost ? ` (${it.cost})` : ''}${it.note ? ` · ${it.note}` : ''}`
          );
          return [head, ...lines].join('\n');
        })
        .join('\n\n');
    }
    if (!text || !text.trim()) return showToast('行程攻略板还是空的');
    await copyText(text);
    showToast('行程攻略已复制');
  });

  el.copyBillTextBtn.addEventListener('click', async () => {
    await copyText(buildBillReportText());
    showToast('结算账单已复制，可直接粘贴到微信群');
  });

  el.askAiSettleBtn.addEventListener('click', () => {
    sendChatMessage('请帮我们汇总目前的所有花费，列出每人实付、应摊差额和最少转账结算方案。', true);
    if (window.innerWidth <= 1024) closeDrawers();
  });

  // 聊天流 & 右侧看板的卡片交互委托（撤回消息 / 展开收起 AI / 撤回账单 / 复制 / 跳转 Tab）
  async function handleCardClick(e) {
    const lightboxTrigger = e.target.closest('[data-lightbox-src]');
    if (lightboxTrigger) {
      openLightbox(lightboxTrigger.dataset.lightboxSrc);
      return;
    }

    const ocrBtn = e.target.closest('[data-ocr-receipt-imgs]');
    if (ocrBtn && currentTrip) {
      let imgs = [];
      try {
        imgs = JSON.parse(ocrBtn.dataset.ocrReceiptImgs || '[]');
      } catch (_) {}
      if (Array.isArray(imgs) && imgs.length > 0) {
        ocrBtn.disabled = true;
        showToast('正在将账单图片发给 AI 管家识图记账...');
        try {
          await sendChatMessage(RECEIPT_OCR_PROMPT, true, imgs.slice(0, 4));
        } finally {
          ocrBtn.disabled = false;
        }
      }
      return;
    }

    const recallBtn = e.target.closest('[data-recall-msg]');
    if (recallBtn && currentTrip) {
      const msgId = recallBtn.dataset.recallMsg;
      const myMemberId = getMyMemberId();
      recallBtn.disabled = true;
      try {
        const res = await api(
          `/api/trips/${encodeURIComponent(currentTrip.id)}/messages/${encodeURIComponent(msgId)}/recall`,
          {
            method: 'POST',
            body: JSON.stringify({ memberId: myMemberId })
          }
        );
        applyRecalledMessage(res.message);
        showToast('已撤回消息');
      } catch (err) {
        recallBtn.disabled = false;
        showToast(err.message || '撤回失败');
      }
      return;
    }

    const expandAi = e.target.closest('[data-expand-ai]');
    if (expandAi) {
      const msgId = expandAi.dataset.expandAi;
      const row = expandAi.closest('.msg-row');
      setAiRowCollapsed(row, msgId, false, true);
      return;
    }

    const toggleAi = e.target.closest('[data-toggle-ai-fold]');
    if (toggleAi) {
      const msgId = toggleAi.dataset.toggleAiFold;
      const row = toggleAi.closest('.msg-row');
      const willCollapse = !row.classList.contains('ai-collapsed');
      setAiRowCollapsed(row, msgId, willCollapse, true);
      return;
    }

    const delAiBtn = e.target.closest('[data-delete-ai-msg]');
    if (delAiBtn && currentTrip && isAdmin) {
      const msgId = delAiBtn.dataset.deleteAiMsg;
      if (!confirm('确定删除这条 AI 回复吗？所有成员的窗口都会同步移除（已保存的行程和账单不受影响）。')) return;
      delAiBtn.disabled = true;
      try {
        await api(
          `/api/trips/${encodeURIComponent(currentTrip.id)}/messages/${encodeURIComponent(msgId)}`,
          { method: 'DELETE' }
        );
        applyDeletedMessage(msgId);
        showToast('已删除 AI 回复');
      } catch (err) {
        delAiBtn.disabled = false;
        showToast(err.message || '删除失败');
      }
      return;
    }

    const copyRaw = e.target.closest('[data-copy-raw]');
    if (copyRaw) {
      await copyText(copyRaw.dataset.copyRaw || '');
      showToast('已复制分享文案');
      return;
    }

    const copyBill = e.target.closest('[data-copy-bill]');
    if (copyBill) {
      await copyText(buildBillReportText());
      showToast('结算账单已复制');
      return;
    }

    const openBill = e.target.closest('[data-open-bill-tab]');
    if (openBill) {
      openBoard('bill');
      return;
    }

    const openIt = e.target.closest('[data-open-itinerary-tab]');
    if (openIt) {
      openBoard('itinerary');
      return;
    }

    const undoBtn = e.target.closest('[data-undo-expense]');
    if (undoBtn && currentTrip) {
      if (!confirm('确定撤回这笔花费记录吗？')) return;
      try {
        await api(`/api/trips/${encodeURIComponent(currentTrip.id)}/expenses/${encodeURIComponent(undoBtn.dataset.undoExpense)}`, {
          method: 'DELETE'
        });
        showToast('已撤回该笔花费');
      } catch (err) {
        showToast(err.message || '撤回失败');
      }
      return;
    }

    const editMember = e.target.closest('[data-edit-member]');
    if (editMember && currentTrip) {
      openProfileModal(editMember.dataset.editMember);
      return;
    }

    const rmMember = e.target.closest('[data-remove-member]');
    if (rmMember && currentTrip) {
      if (!confirm('确定移除该成员吗？')) return;
      try {
        await api(`/api/trips/${encodeURIComponent(currentTrip.id)}/members/${encodeURIComponent(rmMember.dataset.removeMember)}`, {
          method: 'DELETE'
        });
        showToast('已移除成员');
      } catch (err) {
        showToast(err.message || '移除失败');
      }
    }
  }

  el.messageFeed.addEventListener('click', handleCardClick);
  el.rightBoard.addEventListener('click', handleCardClick);

  el.rightBoard.addEventListener('change', async (e) => {
    const key = e.target.dataset.settleKey;
    if (!key || !currentTrip) return;
    try {
      await api(`/api/trips/${encodeURIComponent(currentTrip.id)}/settled`, {
        method: 'POST',
        body: JSON.stringify({ key, settled: e.target.checked })
      });
    } catch (err) {
      showToast(err.message || '更新失败');
    }
  });

  // 底部输入、表情包、选图/贴图与唤起 AI
  el.askAiToggle.addEventListener('click', () => {
    setAskAiMode(!askAiMode);
    el.chatInput.focus();
  });

  el.emojiPickerToggle.addEventListener('click', () => toggleEmojiPicker());
  el.closeEmojiPickerBtn.addEventListener('click', () => toggleEmojiPicker(false));

  el.emojiPickerPanel.addEventListener('click', (e) => {
    const tabBtn = e.target.closest('[data-ep-tab]');
    if (tabBtn) {
      switchEmojiTab(tabBtn.dataset.epTab);
      return;
    }

    const emBtn = e.target.closest('[data-insert-emoji]');
    if (emBtn) {
      insertEmojiAtCursor(emBtn.dataset.insertEmoji);
      return;
    }

    const stkBtn = e.target.closest('[data-send-sticker]');
    if (stkBtn) {
      const stk = BUILTIN_STICKERS.find((s) => s.id === stkBtn.dataset.sendSticker);
      if (stk) sendStickerMessage({ sticker: stk });
      return;
    }

    const delCustom = e.target.closest('[data-del-custom-sticker]');
    if (delCustom) {
      e.stopPropagation();
      const idx = Number(delCustom.dataset.delCustomSticker);
      if (Number.isInteger(idx) && idx >= 0 && idx < customStickers.length) {
        customStickers.splice(idx, 1);
        saveCustomStickers();
        renderCustomStickersGrid();
      }
      return;
    }

    const sendCustom = e.target.closest('[data-send-custom-sticker]');
    if (sendCustom) {
      sendStickerMessage({ imageUrl: sendCustom.dataset.sendCustomSticker });
    }
  });

  el.customStickerInput.addEventListener('change', async (e) => {
    const files = Array.from(e.target.files || []).filter((f) => f && f.type.startsWith('image/'));
    el.customStickerInput.value = '';
    if (files.length === 0) return;

    for (const file of files.slice(0, 6)) {
      try {
        const dataUrl = await compressChatImageFile(file);
        const res = await api('/api/stickers', {
          method: 'POST',
          body: JSON.stringify({ dataUrl })
        });
        if (res.url && !customStickers.includes(res.url)) {
          customStickers.unshift(res.url);
          saveCustomStickers();
          renderCustomStickersGrid();
        }
      } catch (err) {
        showToast(err.message || '上传表情包失败');
      }
    }
    showToast('已添加到我的表情包收藏，点击即可发送');
  });

  // 点击消息区时自动收起表情面板
  el.messageFeed.addEventListener('click', () => {
    if (!el.emojiPickerPanel.classList.contains('hidden')) {
      toggleEmojiPicker(false);
    }
  });

  el.chatImageInput.addEventListener('change', (e) => {
    if (e.target.files && e.target.files.length > 0) {
      handleSelectedImages(e.target.files);
      el.chatImageInput.value = '';
    }
  });

  el.pendingImagesBar.addEventListener('click', async (e) => {
    const rm = e.target.closest('[data-rm-pending-img]');
    if (rm) {
      pendingImages = pendingImages.filter((p) => p.id !== rm.dataset.rmPendingImg);
      renderPendingImages();
      return;
    }
    const ocrSend = e.target.closest('[data-send-pending-receipt]');
    if (ocrSend && currentTrip) {
      if (pendingImages.some((p) => p.uploading)) {
        return showToast('图片正在上传，请稍候一秒');
      }
      const urls = pendingImages.map((p) => p.serverUrl).filter(Boolean);
      if (urls.length === 0) return;
      const customNote = el.chatInput.value.trim();
      const prompt = customNote ? `${RECEIPT_OCR_PROMPT}\n补充说明：${customNote}` : RECEIPT_OCR_PROMPT;
      el.chatInput.value = '';
      el.chatInput.style.height = 'auto';
      pendingImages = [];
      renderPendingImages();
      await sendChatMessage(prompt, true, urls);
    }
  });

  // 专用「拍小票记账」选图后自动上传并一键唤起 AI 识图入账
  el.receiptImageInput.addEventListener('change', async (e) => {
    const file = e.target.files && e.target.files[0];
    el.receiptImageInput.value = '';
    if (!file || !currentTrip) return;
    if (!file.type || !file.type.startsWith('image/')) {
      return showToast('请选择小票或付款截图图片');
    }
    showToast('正在上传小票并召唤 AI 识图记账...');
    try {
      const dataUrl = await compressChatImageFile(file);
      const res = await api(`/api/trips/${encodeURIComponent(currentTrip.id)}/images`, {
        method: 'POST',
        body: JSON.stringify({ dataUrl })
      });
      await sendChatMessage(RECEIPT_OCR_PROMPT, true, [res.url]);
    } catch (err) {
      showToast(err.message || '小票上传失败');
    }
  });

  // 支持电脑端直接 Ctrl+V 粘贴截图到群聊输入框
  el.chatInput.addEventListener('paste', (e) => {
    const items = e.clipboardData && e.clipboardData.items;
    if (!items) return;
    const imgFiles = [];
    for (const item of items) {
      if (item.type && item.type.startsWith('image/')) {
        const f = item.getAsFile();
        if (f) imgFiles.push(f);
      }
    }
    if (imgFiles.length > 0) {
      handleSelectedImages(imgFiles);
    }
  });

  // 全屏灯箱关闭事件
  el.lightboxCloseBtn.addEventListener('click', closeLightbox);
  el.imageLightbox.addEventListener('click', (e) => {
    if (e.target === el.imageLightbox) closeLightbox();
  });
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && !el.imageLightbox.classList.contains('hidden')) {
      closeLightbox();
    }
  });

  document.querySelectorAll('.quick-chip').forEach((btn) => {
    btn.addEventListener('click', () => {
      const kind = btn.dataset.quick;
      if (kind === 'receipt') {
        el.receiptImageInput.click();
        return;
      }
      setAskAiMode(true);
      if (kind === 'settle') {
        sendChatMessage('请帮我们汇总目前的所有花费，给出每人均摊明细和最优转账方案。', true);
      } else if (kind === 'itinerary') {
        sendChatMessage('请根据我们目前的聊天讨论，把路线、酒店和注意事项按天整理成带导航的行程卡片更新到右侧「行程攻略板」。', true);
      } else if (kind === 'hotel') {
        el.chatInput.value = '帮我们联网查一下酒店推荐和参考价（地点 / 入住日期 / 预算）：';
        el.chatInput.focus();
      } else if (kind === 'plan') {
        el.chatInput.value = '帮我们规划一下这次出游的路线和美食住宿攻略：';
        el.chatInput.focus();
      } else if (kind === 'expense') {
        el.chatInput.value = '帮我记一笔（支持外币自动算汇率，如 12000 日元）：我付了 ';
        el.chatInput.focus();
      }
    });
  });

  el.chatInput.addEventListener('input', () => {
    el.chatInput.style.height = 'auto';
    el.chatInput.style.height = Math.min(el.chatInput.scrollHeight, 120) + 'px';
  });

  el.chatInput.addEventListener('keydown', (e) => {
    // 手机触控键盘按 Enter 换行不误发，桌面端按 Enter 直接发送
    if (e.key === 'Enter' && !e.shiftKey && !e.isComposing && !isTouchDevice()) {
      e.preventDefault();
      sendChatMessage();
    }
  });

  el.chatInput.addEventListener('focus', () => {
    pinVisualViewport();
  });

  document.addEventListener('focusin', (e) => {
    const target = e.target;
    if (!(target instanceof HTMLElement)) return;
    if (target.matches('input, textarea, select')) pinVisualViewport();
  });

  document.addEventListener('focusout', () => {
    setTimeout(syncViewportHeight, 80);
  });

  el.chatForm.addEventListener('submit', (e) => {
    e.preventDefault();
    sendChatMessage();
  });

  // 视口与软键盘尺寸变化监听
  if (window.visualViewport) {
    window.visualViewport.addEventListener('resize', syncViewportHeight);
    window.visualViewport.addEventListener('scroll', syncViewportHeight);
  }
  window.addEventListener('scroll', syncViewportHeight, { passive: true });
  window.addEventListener('resize', () => {
    syncViewportHeight();
    updateAdminChrome();
    if (currentTrip) renderHeader();
    setAskAiMode(askAiMode);
    if (window.innerWidth > 1024) {
      el.mobileOverlay.classList.add('hidden');
    } else if (el.rightBoard.classList.contains('collapsed') && el.leftSidebar.classList.contains('mobile-closed')) {
      el.mobileOverlay.classList.add('hidden');
    }
  });

  // ---------- 启动初始化 ----------
  async function bootstrap() {
    syncViewportHeight();
    renderEmojiPickerContent();
    setAskAiMode(false);
    if (window.innerWidth <= 1024) {
      el.rightBoard.classList.add('collapsed');
    }
    if (window.innerWidth <= 768) {
      el.leftSidebar.classList.add('mobile-closed');
    }

    // 1. 检查管理员状态
    try {
      const st = await api('/api/admin/status');
      isAdmin = Boolean(st.isAdmin);
      aiReady = Boolean(st.aiReady);
      botName = st.botName || 'AI出游管家';
      if (!isAdmin && adminToken) {
        adminToken = '';
        localStorage.removeItem(STORAGE_ADMIN_TOKEN);
      }
    } catch (_) {}

    // 2. 优先处理 URL 邀请链接 ?join=XXXXXX
    const joinCode = new URLSearchParams(location.search).get('join');
    if (joinCode) {
      showGate();
      await lookupGateInvite(joinCode);
      return;
    }

    // 3. 若是管理员，直接进工作空间并加载所有出游团
    if (isAdmin) {
      await loadAdminTrips();
      if (adminTrips.length > 0) {
        const target = adminTrips.some((t) => t.id === profile.lastTripId)
          ? profile.lastTripId
          : adminTrips[0].id;
        await enterTrip(target);
      } else {
        showWorkspace();
        renderHeader();
        el.messageFeed.innerHTML =
          '<div class="msg-system">欢迎管理员！点击左侧「开启新出游团」创建你的第一个项目，并在左下角「配置 AI 管家」填入 DeepSeek 等 API Key。</div>';
      }
      return;
    }

    // 4. 普通成员若之前加入过出游团，自动回到上次的群聊
    if (profile.lastTripId && profile.memberByTrip[profile.lastTripId]) {
      await enterTrip(profile.lastTripId);
      return;
    }

    showGate();
  }

  bootstrap();
})();
