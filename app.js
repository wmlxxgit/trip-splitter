(() => {
  const STORAGE_KEY = 'trip_expense_splitter_v2';
  const PROFILE_KEY = 'trip_expense_profile_v2';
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

  // ---------- 工具函数 ----------
  const uid = () =>
    typeof crypto !== 'undefined' && crypto.randomUUID
      ? crypto.randomUUID()
      : 'id_' + Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 8);

  const todayStr = () => {
    const d = new Date();
    const y = d.getFullYear();
    const m = String(d.getMonth() + 1).padStart(2, '0');
    const day = String(d.getDate()).padStart(2, '0');
    return `${y}-${m}-${day}`;
  };

  const genInviteCode = () => {
    const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
    let code = '';
    for (let i = 0; i < 6; i++) code += chars[Math.floor(Math.random() * chars.length)];
    return code;
  };

  const toCents = (yuan) => Math.round(Number(yuan) * 100);

  const formatYuan = (cents) => {
    const sign = cents < 0 ? '-' : '';
    const abs = Math.abs(cents || 0);
    return `${sign}¥${(abs / 100).toFixed(2)}`;
  };

  const formatSignedYuan = (cents) => {
    if (cents > 0) return `+¥${(cents / 100).toFixed(2)}`;
    if (cents < 0) return `-¥${(Math.abs(cents) / 100).toFixed(2)}`;
    return '¥0.00';
  };

  const escapeHtml = (str) =>
    String(str)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');

  const pickColor = (index) => AVATAR_COLORS[index % AVATAR_COLORS.length];

  // 从纯链接或美团/携程/小红书等整段分享文案中安全提取 http(s) URL
  const URL_REGEX = /https?:\/\/[^\s"'<>，。！？、；：（）【】《》\u4e00-\u9fa5]+/i;
  const URL_GLOBAL_REGEX = /https?:\/\/[^\s"'<>，。！？、；：（）【】《》\u4e00-\u9fa5]+/gi;

  function sanitizeHttpUrl(rawUrl) {
    if (!rawUrl) return '';
    // 去掉 URL 末尾可能误带入的英文标点
    const cleaned = String(rawUrl).replace(/[.,;:!?)\]}]+$/, '');
    try {
      const parsed = new URL(cleaned);
      if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
        return parsed.href;
      }
    } catch (_) {}
    return '';
  }

  function extractFirstUrl(text) {
    if (!text) return '';
    const m = String(text).match(URL_REGEX);
    return m ? sanitizeHttpUrl(m[0]) : '';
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
      if (host.includes('jd.com')) return '京东';
      if (host.includes('douyin.com')) return '抖音';
      return host.replace(/^www\./, '');
    } catch (_) {
      return '相关';
    }
  }

  function renderNoteWithLinks(note) {
    const str = String(note || '');
    let out = '';
    let lastIndex = 0;
    URL_GLOBAL_REGEX.lastIndex = 0;
    let m;
    while ((m = URL_GLOBAL_REGEX.exec(str)) !== null) {
      out += escapeHtml(str.slice(lastIndex, m.index));
      const safe = sanitizeHttpUrl(m[0]);
      if (safe) {
        const label = detectPlatformLabel(safe);
        out += `<a class="inline-link" href="${escapeHtml(safe)}" target="_blank" rel="noopener noreferrer">${escapeHtml(label)}链接 ↗</a>`;
      } else {
        out += escapeHtml(m[0]);
      }
      lastIndex = m.index + m[0].length;
    }
    out += escapeHtml(str.slice(lastIndex));
    return out;
  }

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

  // ---------- 核心均摊与结算算法（整数“分”计算，严格守恒） ----------
  function computeSettlement(trip) {
    const memberMap = new Map();
    (trip.members || []).forEach((m) => {
      memberMap.set(m.id, {
        id: m.id,
        name: m.name,
        color: m.color,
        paidCents: 0,
        owedCents: 0,
        netCents: 0
      });
    });

    let totalCents = 0;
    const categoryTotals = new Map();

    (trip.expenses || []).forEach((exp) => {
      const amount = Number(exp.amountCents) || 0;
      if (amount <= 0) return;
      totalCents += amount;

      const cat = exp.category || '其他';
      categoryTotals.set(cat, (categoryTotals.get(cat) || 0) + amount);

      const payer = memberMap.get(exp.payerId);
      if (payer) payer.paidCents += amount;

      let participants = (exp.participantIds || []).filter((id) => memberMap.has(id));
      if (participants.length === 0) {
        participants = (trip.members || []).map((m) => m.id);
      }
      if (participants.length === 0) return;

      const n = participants.length;
      const baseShare = Math.floor(amount / n);
      const remainder = amount - baseShare * n;

      participants.forEach((pid, idx) => {
        const share = baseShare + (idx < remainder ? 1 : 0);
        const rec = memberMap.get(pid);
        if (rec) rec.owedCents += share;
      });
    });

    const summaries = Array.from(memberMap.values()).map((rec) => {
      rec.netCents = rec.paidCents - rec.owedCents;
      return rec;
    });

    const creditors = summaries
      .filter((s) => s.netCents > 0)
      .map((s) => ({ id: s.id, name: s.name, color: s.color, amount: s.netCents }))
      .sort((a, b) => b.amount - a.amount);

    const debtors = summaries
      .filter((s) => s.netCents < 0)
      .map((s) => ({ id: s.id, name: s.name, color: s.color, amount: -s.netCents }))
      .sort((a, b) => b.amount - a.amount);

    const transfers = [];
    let ci = 0;
    let di = 0;

    while (ci < creditors.length && di < debtors.length) {
      const c = creditors[ci];
      const d = debtors[di];
      const pay = Math.min(c.amount, d.amount);
      if (pay > 0) {
        transfers.push({
          key: `${d.id}->${c.id}:${pay}`,
          fromId: d.id,
          fromName: d.name,
          fromColor: d.color,
          toId: c.id,
          toName: c.name,
          toColor: c.color,
          amountCents: pay
        });
      }
      c.amount -= pay;
      d.amount -= pay;
      if (c.amount === 0) ci++;
      if (d.amount === 0) di++;
    }

    const categories = Array.from(categoryTotals.entries())
      .map(([name, amountCents]) => ({
        name,
        amountCents,
        percent: totalCents > 0 ? (amountCents / totalCents) * 100 : 0
      }))
      .sort((a, b) => b.amountCents - a.amountCents);

    return { totalCents, summaries, transfers, categories };
  }

  // ---------- 本地/身份状态 ----------
  function createEmptyTrip(name) {
    return {
      id: uid(),
      name,
      inviteCode: genInviteCode(),
      members: [],
      expenses: [],
      settledTransfers: {},
      updatedAt: Date.now()
    };
  }

  function createDemoTripData() {
    const m1 = { id: uid(), name: '小明', color: pickColor(0) };
    const m2 = { id: uid(), name: '小红', color: pickColor(1) };
    const m3 = { id: uid(), name: '阿杰', color: pickColor(2) };
    const m4 = { id: uid(), name: '琳琳', color: pickColor(3) };
    const allIds = [m1.id, m2.id, m3.id, m4.id];
    const d = todayStr();

    return {
      id: uid(),
      name: '示例：杭州周末游',
      inviteCode: genInviteCode(),
      members: [m1, m2, m3, m4],
      expenses: [
        {
          id: uid(),
          title: '西湖边江景民宿（2晚）',
          amountCents: 128000,
          payerId: m1.id,
          participantIds: allIds,
          category: '住宿',
          date: d,
          note: '含两间大床房'
        },
        {
          id: uid(),
          title: '杭州菜晚餐',
          amountCents: 46800,
          payerId: m2.id,
          participantIds: allIds,
          category: '餐饮',
          date: d,
          note: '东坡肉、西湖醋鱼等'
        },
        {
          id: uid(),
          title: '灵隐寺门票 + 景交车',
          amountCents: 22500,
          payerId: m3.id,
          participantIds: [m1.id, m2.id, m3.id],
          category: '门票',
          date: d,
          note: '琳琳当天在咖啡馆办公未去'
        },
        {
          id: uid(),
          title: '市内打车汇总',
          amountCents: 13650,
          payerId: m4.id,
          participantIds: allIds,
          category: '交通',
          date: d,
          note: ''
        }
      ],
      settledTransfers: {},
      updatedAt: Date.now()
    };
  }

  function loadProfile() {
    try {
      const raw = localStorage.getItem(PROFILE_KEY);
      if (raw) {
        const p = JSON.parse(raw);
        return {
          nickname: p.nickname || '',
          myTripIds: Array.isArray(p.myTripIds) ? p.myTripIds : [],
          myMemberByTrip: p.myMemberByTrip || {}
        };
      }
    } catch (_) {}
    return { nickname: '', myTripIds: [], myMemberByTrip: {} };
  }

  function saveProfile() {
    try {
      localStorage.setItem(PROFILE_KEY, JSON.stringify(profile));
    } catch (_) {}
  }

  function loadLocalState() {
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (raw) {
        const parsed = JSON.parse(raw);
        if (parsed && Array.isArray(parsed.trips) && parsed.trips.length > 0) {
          return parsed;
        }
      }
    } catch (_) {}
    const initial = createEmptyTrip('我的第一次出行');
    return { currentTripId: initial.id, trips: [initial] };
  }

  function saveLocalState() {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
    } catch (_) {}
  }

  let profile = loadProfile();
  let state = loadLocalState();
  let serverEnabled = false;
  let isSettlementOpen = false;
  let tripModalMode = 'new';
  let joinTargetTrip = null;
  let joinClaimMemberId = '';

  function getCurrentTrip() {
    let trip = state.trips.find((t) => t.id === state.currentTripId);
    if (!trip) {
      trip = state.trips[0];
      if (trip) state.currentTripId = trip.id;
    }
    if (trip && !trip.settledTransfers) trip.settledTransfers = {};
    return trip;
  }

  function getMyMemberId(trip) {
    if (!trip) return '';
    const bound = profile.myMemberByTrip[trip.id];
    if (bound && (trip.members || []).some((m) => m.id === bound)) return bound;
    if (profile.nickname) {
      const byName = (trip.members || []).find((m) => m.name === profile.nickname);
      if (byName) return byName.id;
    }
    return '';
  }

  function rememberTrip(trip, boundMemberId = '') {
    if (!trip) return;
    if (!profile.myTripIds.includes(trip.id)) {
      profile.myTripIds.push(trip.id);
    }
    if (boundMemberId) {
      profile.myMemberByTrip[trip.id] = boundMemberId;
    }
    saveProfile();
  }

  function upsertTrip(trip, select = true) {
    const idx = state.trips.findIndex((t) => t.id === trip.id);
    if (idx !== -1) state.trips[idx] = trip;
    else state.trips.unshift(trip);
    if (select) state.currentTripId = trip.id;
    saveLocalState();
  }

  // ---------- HTTP API 封装 ----------
  async function api(url, options = {}) {
    const res = await fetch(url, {
      cache: 'no-store',
      headers: { 'Content-Type': 'application/json', ...(options.headers || {}) },
      ...options
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok || data.ok === false) {
      throw new Error(data.error || `请求失败 (${res.status})`);
    }
    return data;
  }

  // ---------- DOM 引用 ----------
  const el = {
    tripSelect: document.getElementById('tripSelect'),
    newTripBtn: document.getElementById('newTripBtn'),
    openJoinBtn: document.getElementById('openJoinBtn'),
    renameTripBtn: document.getElementById('renameTripBtn'),
    deleteTripBtn: document.getElementById('deleteTripBtn'),

    syncDot: document.getElementById('syncDot'),
    syncBadgeText: document.getElementById('syncBadgeText'),
    inviteCodeWrap: document.getElementById('inviteCodeWrap'),
    inviteCodeDisplay: document.getElementById('inviteCodeDisplay'),
    copyInviteLinkBtn: document.getElementById('copyInviteLinkBtn'),
    copyInviteMsgBtn: document.getElementById('copyInviteMsgBtn'),

    statTotal: document.getElementById('statTotal'),
    statCount: document.getElementById('statCount'),
    statMembers: document.getElementById('statMembers'),
    statAvg: document.getElementById('statAvg'),
    statStatus: document.getElementById('statStatus'),
    statStatusMeta: document.getElementById('statStatusMeta'),
    openSettleBtn: document.getElementById('openSettleBtn'),

    memberCountBadge: document.getElementById('memberCountBadge'),
    memberForm: document.getElementById('memberForm'),
    memberNameInput: document.getElementById('memberNameInput'),
    memberList: document.getElementById('memberList'),

    expenseFormTitle: document.getElementById('expenseFormTitle'),
    cancelEditBtn: document.getElementById('cancelEditBtn'),
    expenseForm: document.getElementById('expenseForm'),
    editingExpenseId: document.getElementById('editingExpenseId'),
    expenseTitle: document.getElementById('expenseTitle'),
    expenseAmount: document.getElementById('expenseAmount'),
    expensePayer: document.getElementById('expensePayer'),
    expenseCategory: document.getElementById('expenseCategory'),
    expenseDate: document.getElementById('expenseDate'),
    participantsBox: document.getElementById('participantsBox'),
    selectAllParticipants: document.getElementById('selectAllParticipants'),
    clearParticipants: document.getElementById('clearParticipants'),
    perPersonPreview: document.getElementById('perPersonPreview'),
    expenseLink: document.getElementById('expenseLink'),
    linkPreviewHint: document.getElementById('linkPreviewHint'),
    expenseNote: document.getElementById('expenseNote'),
    expenseSubmitBtn: document.getElementById('expenseSubmitBtn'),

    filterPayer: document.getElementById('filterPayer'),
    filterCategory: document.getElementById('filterCategory'),
    expenseList: document.getElementById('expenseList'),

    settlementSection: document.getElementById('settlementSection'),
    copyReportBtn: document.getElementById('copyReportBtn'),
    closeSettleBtn: document.getElementById('closeSettleBtn'),
    memberSummaryBody: document.getElementById('memberSummaryBody'),
    transferProgress: document.getElementById('transferProgress'),
    transferList: document.getElementById('transferList'),
    categoryBars: document.getElementById('categoryBars'),

    loadDemoBtn: document.getElementById('loadDemoBtn'),
    exportBtn: document.getElementById('exportBtn'),
    importInput: document.getElementById('importInput'),
    syncStatus: document.getElementById('syncStatus'),

    tripModal: document.getElementById('tripModal'),
    tripModalForm: document.getElementById('tripModalForm'),
    tripModalTitle: document.getElementById('tripModalTitle'),
    tripNameInput: document.getElementById('tripNameInput'),
    creatorNameField: document.getElementById('creatorNameField'),
    creatorNameInput: document.getElementById('creatorNameInput'),
    tripModalCancel: document.getElementById('tripModalCancel'),

    joinModal: document.getElementById('joinModal'),
    joinModalClose: document.getElementById('joinModalClose'),
    joinLookupForm: document.getElementById('joinLookupForm'),
    joinCodeInput: document.getElementById('joinCodeInput'),
    joinPreviewBox: document.getElementById('joinPreviewBox'),
    joinTripTitle: document.getElementById('joinTripTitle'),
    joinTripMeta: document.getElementById('joinTripMeta'),
    joinClaimSection: document.getElementById('joinClaimSection'),
    joinClaimList: document.getElementById('joinClaimList'),
    joinNickInput: document.getElementById('joinNickInput'),
    joinCancelBtn: document.getElementById('joinCancelBtn'),
    joinConfirmBtn: document.getElementById('joinConfirmBtn'),

    toast: document.getElementById('toast')
  };

  let toastTimer = null;
  function showToast(msg) {
    el.toast.textContent = msg;
    el.toast.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => el.toast.classList.remove('show'), 2500);
  }

  function buildInviteUrl(trip) {
    if (!trip || !trip.inviteCode) return location.href.split('?')[0];
    const base = `${location.origin}${location.pathname}`;
    return `${base}?join=${encodeURIComponent(trip.inviteCode)}`;
  }

  // ---------- 渲染 ----------
  function renderAll({ preserveForm = false } = {}) {
    const trip = getCurrentTrip();
    if (!trip) return;
    const settlement = computeSettlement(trip);

    renderTripSelector(trip);
    renderCollabBanner(trip);
    renderStats(trip, settlement);
    renderMembers(trip);
    if (!preserveForm) {
      renderExpenseFormOptions(trip);
    }
    renderFilters(trip);
    renderExpenseList(trip);
    renderSettlement(trip, settlement);
  }

  function renderTripSelector(trip) {
    el.tripSelect.innerHTML = state.trips
      .map(
        (t) =>
          `<option value="${escapeHtml(t.id)}" ${t.id === trip.id ? 'selected' : ''}>${escapeHtml(t.name)}</option>`
      )
      .join('');
  }

  function renderCollabBanner(trip) {
    if (serverEnabled) {
      el.syncDot.classList.remove('local');
      el.syncBadgeText.textContent = '多人实时同步已开启';
      el.inviteCodeWrap.classList.remove('hidden');
      el.inviteCodeDisplay.textContent = trip.inviteCode || '------';
      el.copyInviteLinkBtn.classList.remove('hidden');
      el.copyInviteMsgBtn.classList.remove('hidden');
      el.syncStatus.textContent = '多人协作模式：所有成员的记账与结算状态每 3 秒自动实时同步。';
    } else {
      el.syncDot.classList.add('local');
      el.syncBadgeText.textContent = '单机本地模式（运行 node server.js 即可生成多人邀请链接）';
      el.inviteCodeWrap.classList.add('hidden');
      el.copyInviteLinkBtn.classList.add('hidden');
      el.copyInviteMsgBtn.classList.add('hidden');
      el.syncStatus.textContent = '本地存储模式：数据保存在当前浏览器；启动 server.js 后支持多人实时邀请加入。';
    }
  }

  function renderStats(trip, settlement) {
    el.statTotal.textContent = formatYuan(settlement.totalCents);
    el.statCount.textContent = `共 ${trip.expenses.length} 笔消费`;
    el.statMembers.textContent = `${trip.members.length} 人`;
    const avgCents = trip.members.length > 0 ? Math.round(settlement.totalCents / trip.members.length) : 0;
    el.statAvg.textContent = `总人均约 ${formatYuan(avgCents)}`;

    if (trip.expenses.length === 0) {
      el.statStatus.textContent = '待记账';
      el.statStatusMeta.textContent = '先添加/邀请成员并录入花费';
    } else if (settlement.transfers.length === 0) {
      el.statStatus.textContent = '已持平';
      el.statStatusMeta.textContent = '无需额外转账';
    } else {
      const done = settlement.transfers.filter((t) => trip.settledTransfers[t.key]).length;
      if (done === settlement.transfers.length) {
        el.statStatus.textContent = '全部结清';
        el.statStatusMeta.textContent = `${done}/${settlement.transfers.length} 笔转账已完成`;
      } else {
        el.statStatus.textContent = `需 ${settlement.transfers.length} 笔转账`;
        el.statStatusMeta.textContent =
          done > 0 ? `已结清 ${done}/${settlement.transfers.length} 笔` : '点击按钮查看每人均摊与转账方案';
      }
    }
  }

  function renderMembers(trip) {
    const myMemberId = getMyMemberId(trip);
    el.memberCountBadge.textContent = `${trip.members.length} 人`;
    if (trip.members.length === 0) {
      el.memberList.innerHTML =
        '<div class="empty-state empty-state-compact">还没有成员，可手动添加或点击上方「复制邀请链接」让同行伙伴加入</div>';
      return;
    }

    el.memberList.innerHTML = trip.members
      .map((m) => {
        const isMe = m.id === myMemberId;
        return `
        <span class="member-chip ${isMe ? 'is-me' : ''}">
          <span class="avatar" style="background:${escapeHtml(m.color)}">${escapeHtml(m.name.slice(0, 1))}</span>
          <span>${escapeHtml(m.name)}</span>
          ${isMe ? '<span class="me-pill">我</span>' : ''}
          <button class="chip-remove" type="button" data-remove-member="${escapeHtml(m.id)}" title="移除成员">×</button>
        </span>`;
      })
      .join('');
  }

  function renderExpenseFormOptions(trip, presetParticipantIds = null, presetPayerId = null) {
    const myId = getMyMemberId(trip);
    const prevPayer = presetPayerId || el.expensePayer.value || myId;
    const prevChecked =
      presetParticipantIds ||
      Array.from(el.participantsBox.querySelectorAll('input[type="checkbox"]:checked')).map((i) => i.value);

    if (trip.members.length === 0) {
      el.expensePayer.innerHTML = '<option value="">请先添加成员</option>';
      el.participantsBox.innerHTML = '<span class="helper-text">暂无成员</span>';
      updatePerPersonPreview();
      return;
    }

    const validPayer = trip.members.some((m) => m.id === prevPayer)
      ? prevPayer
      : myId || trip.members[0].id;

    el.expensePayer.innerHTML = trip.members
      .map(
        (m) =>
          `<option value="${escapeHtml(m.id)}" ${m.id === validPayer ? 'selected' : ''}>${escapeHtml(m.name)}</option>`
      )
      .join('');

    const useAll = prevChecked.length === 0 && !presetParticipantIds;
    el.participantsBox.innerHTML = trip.members
      .map((m) => {
        const checked = useAll || prevChecked.includes(m.id);
        return `
          <label class="participant-option ${checked ? 'checked' : ''}">
            <input type="checkbox" value="${escapeHtml(m.id)}" ${checked ? 'checked' : ''} />
            <span>${escapeHtml(m.name)}</span>
          </label>`;
      })
      .join('');

    updatePerPersonPreview();
  }

  function updatePerPersonPreview() {
    const checked = el.participantsBox.querySelectorAll('input[type="checkbox"]:checked');
    const amount = Number(el.expenseAmount.value);
    if (checked.length === 0) {
      el.perPersonPreview.textContent = '请至少选择 1 位分摊成员';
      return;
    }
    if (amount > 0) {
      const each = Math.round(toCents(amount) / checked.length);
      el.perPersonPreview.textContent = `已选 ${checked.length} 人分摊，每人约 ${formatYuan(each)}`;
    } else {
      el.perPersonPreview.textContent = `已选 ${checked.length} 人参与均摊`;
    }
  }

  function renderFilters(trip) {
    const curPayer = el.filterPayer.value;
    el.filterPayer.innerHTML =
      '<option value="all">全部付款人</option>' +
      trip.members
        .map(
          (m) =>
            `<option value="${escapeHtml(m.id)}" ${m.id === curPayer ? 'selected' : ''}>${escapeHtml(m.name)}</option>`
        )
        .join('');
  }

  function renderExpenseList(trip) {
    const payerFilter = el.filterPayer.value;
    const catFilter = el.filterCategory.value;
    const memberById = new Map(trip.members.map((m) => [m.id, m]));

    const filtered = trip.expenses
      .filter((e) => (payerFilter === 'all' ? true : e.payerId === payerFilter))
      .filter((e) => (catFilter === 'all' ? true : e.category === catFilter))
      .slice()
      .sort((a, b) => (b.date || '').localeCompare(a.date || ''));

    if (filtered.length === 0) {
      el.expenseList.innerHTML =
        trip.expenses.length === 0
          ? '<div class="empty-state">还没有记录任何花费。在左侧填写消费项目与金额，所有同行成员都能随时记入自己的开销。</div>'
          : '<div class="empty-state">当前筛选条件下没有匹配的花费记录。</div>';
      return;
    }

    el.expenseList.innerHTML = filtered
      .map((exp) => {
        const payer = memberById.get(exp.payerId);
        const payerName = payer ? payer.name : '已移除成员';
        const participants = (exp.participantIds || [])
          .map((id) => memberById.get(id))
          .filter(Boolean);
        const isAll = participants.length === trip.members.length && trip.members.length > 0;
        const partText = isAll
          ? `全员 (${participants.length}人)`
          : participants.map((p) => p.name).join('、') || '无';
        const perCents =
          participants.length > 0 ? Math.round(exp.amountCents / participants.length) : exp.amountCents;

        const extractedUrl = extractFirstUrl(exp.link);
        const linkHtml = extractedUrl
          ? `<div class="expense-link-row">
              <a class="expense-link-btn" href="${escapeHtml(extractedUrl)}" target="_blank" rel="noopener noreferrer">
                <span>打开${escapeHtml(detectPlatformLabel(extractedUrl))}链接</span>
                <span aria-hidden="true">↗</span>
              </a>
              <button class="expense-link-copy" type="button" data-copy-link="${escapeHtml(exp.link)}">复制</button>
            </div>`
          : exp.link
            ? `<div class="expense-link-row">
                <button class="expense-link-copy" type="button" data-copy-link="${escapeHtml(exp.link)}">复制分享口令</button>
              </div>`
            : '';

        return `
          <article class="expense-item">
            <div class="expense-main">
              <div class="expense-title-row">
                <span class="expense-title">${escapeHtml(exp.title)}</span>
                <span class="cat-tag">${escapeHtml(exp.category || '其他')}</span>
              </div>
              <div class="expense-meta">
                <span>付款：<strong>${escapeHtml(payerName)}</strong></span>
                <span>分摊：${escapeHtml(partText)}</span>
                <span>日期：${escapeHtml(exp.date || '-')}</span>
              </div>
              ${linkHtml}
              ${exp.note ? `<div class="expense-note">${renderNoteWithLinks(exp.note)}</div>` : ''}
            </div>
            <div class="expense-right">
              <div>
                <div class="expense-amount">${formatYuan(exp.amountCents)}</div>
                <div class="expense-per">人均 ${formatYuan(perCents)}</div>
              </div>
              <div class="expense-actions">
                <button class="btn btn-ghost btn-sm" type="button" data-edit-expense="${escapeHtml(exp.id)}">编辑</button>
                <button class="btn btn-ghost btn-danger-text btn-sm" type="button" data-delete-expense="${escapeHtml(exp.id)}">删除</button>
              </div>
            </div>
          </article>`;
      })
      .join('');
  }

  function renderSettlement(trip, settlement) {
    if (!isSettlementOpen) {
      el.settlementSection.classList.add('hidden');
      return;
    }
    el.settlementSection.classList.remove('hidden');

    if (settlement.summaries.length === 0) {
      el.memberSummaryBody.innerHTML =
        '<tr><td colspan="4" style="text-align:center;color:#667085;">暂无成员数据</td></tr>';
    } else {
      el.memberSummaryBody.innerHTML = settlement.summaries
        .map((s) => {
          const cls = s.netCents > 0 ? 'net-positive' : s.netCents < 0 ? 'net-negative' : 'net-zero';
          const tag = s.netCents > 0 ? '（应收）' : s.netCents < 0 ? '（应付）' : '（已平）';
          return `
            <tr>
              <td>
                <div class="member-cell">
                  <span class="avatar" style="background:${escapeHtml(s.color)}">${escapeHtml(s.name.slice(0, 1))}</span>
                  <span>${escapeHtml(s.name)}</span>
                </div>
              </td>
              <td class="num">${formatYuan(s.paidCents)}</td>
              <td class="num">${formatYuan(s.owedCents)}</td>
              <td class="num ${cls}">${formatSignedYuan(s.netCents)} <small>${tag}</small></td>
            </tr>`;
        })
        .join('');
    }

    if (settlement.transfers.length === 0) {
      el.transferProgress.textContent = '无需转账';
      el.transferList.innerHTML =
        '<div class="empty-state empty-state-compact">大家实付和应摊完全持平，不需要互相转账！</div>';
    } else {
      const settledCount = settlement.transfers.filter((t) => trip.settledTransfers[t.key]).length;
      el.transferProgress.textContent = `已结清 ${settledCount} / ${settlement.transfers.length} 笔`;

      el.transferList.innerHTML = settlement.transfers
        .map((t) => {
          const checked = Boolean(trip.settledTransfers[t.key]);
          return `
            <div class="transfer-item ${checked ? 'settled' : ''}">
              <div class="transfer-left">
                <span class="avatar" style="background:${escapeHtml(t.fromColor)}">${escapeHtml(t.fromName.slice(0, 1))}</span>
                <strong>${escapeHtml(t.fromName)}</strong>
                <span class="transfer-arrow">转给 →</span>
                <span class="avatar" style="background:${escapeHtml(t.toColor)}">${escapeHtml(t.toName.slice(0, 1))}</span>
                <strong>${escapeHtml(t.toName)}</strong>
              </div>
              <div class="transfer-right">
                <span class="transfer-amount">${formatYuan(t.amountCents)}</span>
                <label class="settle-check">
                  <input type="checkbox" data-transfer-key="${escapeHtml(t.key)}" ${checked ? 'checked' : ''} />
                  <span>${checked ? '已结清' : '标记结清'}</span>
                </label>
              </div>
            </div>`;
        })
        .join('');
    }

    if (settlement.categories.length === 0) {
      el.categoryBars.innerHTML = '<div class="empty-state empty-state-compact">暂无消费分类统计</div>';
    } else {
      el.categoryBars.innerHTML = settlement.categories
        .map(
          (c) => `
          <div class="cat-bar-row">
            <div class="cat-bar-head">
              <span><strong>${escapeHtml(c.name)}</strong></span>
              <span>${formatYuan(c.amountCents)}（${c.percent.toFixed(1)}%）</span>
            </div>
            <div class="cat-bar-track">
              <div class="cat-bar-fill" style="width:${c.percent.toFixed(1)}%"></div>
            </div>
          </div>`
        )
        .join('');
    }
  }

  function buildReportText(trip, settlement) {
    const lines = [
      `【${trip.name}】AA出游记费用结算单`,
      `总花费：${formatYuan(settlement.totalCents)}（共 ${trip.expenses.length} 笔，${trip.members.length} 人）`,
      '',
      '一、每人均摊明细：'
    ];
    settlement.summaries.forEach((s) => {
      const label = s.netCents > 0 ? '应收' : s.netCents < 0 ? '应付' : '持平';
      lines.push(
        `- ${s.name}：实付 ${formatYuan(s.paidCents)} ｜ 应摊 ${formatYuan(s.owedCents)} ｜ ${label} ${formatYuan(Math.abs(s.netCents))}`
      );
    });
    lines.push('', '二、转账结算方案：');
    if (settlement.transfers.length === 0) {
      lines.push('- 费用已持平，无需互相转账');
    } else {
      settlement.transfers.forEach((t, idx) => {
        const mark = trip.settledTransfers[t.key] ? ' [已结清]' : '';
        lines.push(`${idx + 1}. ${t.fromName} → ${t.toName}：${formatYuan(t.amountCents)}${mark}`);
      });
    }
    return lines.join('\n');
  }

  function updateLinkPreviewHint() {
    const raw = (el.expenseLink.value || '').trim();
    if (!raw) {
      el.linkPreviewHint.classList.add('hidden');
      el.linkPreviewHint.classList.remove('link-hint-ok');
      el.linkPreviewHint.textContent = '';
      return;
    }
    const url = extractFirstUrl(raw);
    el.linkPreviewHint.classList.remove('hidden');
    if (url) {
      const platform = detectPlatformLabel(url);
      el.linkPreviewHint.classList.add('link-hint-ok');
      el.linkPreviewHint.textContent = `已识别 ${platform} 链接，保存后可点击直接跳转`;
      // 若消费项目尚未填写，且分享文案里带有【标题】，自动帮用户填入
      if (!el.expenseTitle.value.trim()) {
        const titleMatch = raw.match(/【([^】]{2,36})】/);
        if (titleMatch && titleMatch[1]) {
          el.expenseTitle.value = titleMatch[1].trim();
        }
      }
    } else {
      el.linkPreviewHint.classList.remove('link-hint-ok');
      el.linkPreviewHint.textContent = '未检测到 http(s) 网址，将作为分享口令保存（支持一键复制）';
    }
  }

  function resetExpenseForm() {
    el.editingExpenseId.value = '';
    el.expenseFormTitle.textContent = '记录一笔花费';
    el.expenseSubmitBtn.textContent = '保存这笔花费';
    el.cancelEditBtn.classList.add('hidden');
    el.expenseTitle.value = '';
    el.expenseAmount.value = '';
    el.expenseLink.value = '';
    updateLinkPreviewHint();
    el.expenseNote.value = '';
    el.expenseDate.value = todayStr();
    const trip = getCurrentTrip();
    if (trip) {
      renderExpenseFormOptions(
        trip,
        trip.members.map((m) => m.id),
        getMyMemberId(trip)
      );
    }
  }

  // ---------- 加入行程弹窗逻辑 ----------
  function openJoinModal(prefillCode = '') {
    if (!serverEnabled) {
      showToast('请通过 node server.js 启动服务后再使用多人邀请码加入');
      return;
    }
    joinTargetTrip = null;
    joinClaimMemberId = '';
    el.joinPreviewBox.classList.add('hidden');
    el.joinCodeInput.value = prefillCode.toUpperCase();
    el.joinNickInput.value = profile.nickname || '';
    el.joinModal.showModal();
    if (prefillCode) {
      lookupInviteCode(prefillCode);
    } else {
      el.joinCodeInput.focus();
    }
  }

  async function lookupInviteCode(code) {
    const clean = String(code || '').trim().toUpperCase();
    if (!clean) return;
    try {
      const { trip } = await api(`/api/invite/${encodeURIComponent(clean)}`);
      joinTargetTrip = trip;
      joinClaimMemberId = '';

      el.joinTripTitle.textContent = trip.name;
      el.joinTripMeta.textContent = `邀请码：${trip.inviteCode} ｜ 已有 ${trip.members.length} 位成员 ｜ ${trip.expenses.length} 笔花费`;

      if (trip.members.length > 0) {
        el.joinClaimSection.classList.remove('hidden');
        el.joinClaimList.innerHTML = trip.members
          .map(
            (m) => `
            <button type="button" class="claim-btn" data-claim-id="${escapeHtml(m.id)}">
              <span class="avatar" style="background:${escapeHtml(m.color)}">${escapeHtml(m.name.slice(0, 1))}</span>
              <span>${escapeHtml(m.name)}</span>
            </button>`
          )
          .join('');
      } else {
        el.joinClaimSection.classList.add('hidden');
        el.joinClaimList.innerHTML = '';
      }

      el.joinPreviewBox.classList.remove('hidden');
    } catch (err) {
      joinTargetTrip = null;
      el.joinPreviewBox.classList.add('hidden');
      showToast(err.message || '未找到该行程');
    }
  }

  // ---------- 服务端初始化与自动同步 ----------
  async function initServer() {
    if (location.protocol !== 'http:' && location.protocol !== 'https:') {
      renderAll();
      return;
    }

    try {
      await api('/api/ping');
      serverEnabled = true;

      // 拉取服务器行程（优先拉取用户参与过的；若没有则拉取服务器现有行程，空则自动创建一个）
      let res = await api('/api/trips');
      let trips = res.trips || [];

      if (trips.length === 0) {
        const created = await api('/api/trips', {
          method: 'POST',
          body: JSON.stringify({ name: '我的第一次出行', creatorName: profile.nickname })
        });
        trips = [created.trip];
        rememberTrip(created.trip, created.boundMemberId);
      }

      const prevId = state.currentTripId;
      state.trips = trips;
      state.currentTripId = trips.some((t) => t.id === prevId) ? prevId : trips[0].id;
      saveLocalState();
      renderAll();

      // 检查 URL 是否带了 ?join=XXXXXX 邀请码
      const urlCode = new URLSearchParams(location.search).get('join');
      if (urlCode) {
        openJoinModal(urlCode);
      }

      // 每 3 秒静默拉取当前行程最新状态
      setInterval(async () => {
        const cur = getCurrentTrip();
        if (!cur) return;
        try {
          const { trip: latest } = await api(`/api/trips/${encodeURIComponent(cur.id)}`);
          if (latest.updatedAt !== cur.updatedAt) {
            const membersChanged =
              JSON.stringify((cur.members || []).map((m) => m.id)) !==
              JSON.stringify((latest.members || []).map((m) => m.id));
            upsertTrip(latest, false);
            const isEditing = Boolean(el.editingExpenseId.value);
            renderAll({ preserveForm: !membersChanged || isEditing });
          }
        } catch (_) {}
      }, 3000);
    } catch (_) {
      serverEnabled = false;
      renderAll();
    }
  }

  // ---------- 事件绑定 ----------
  el.tripSelect.addEventListener('change', () => {
    state.currentTripId = el.tripSelect.value;
    saveLocalState();
    isSettlementOpen = false;
    resetExpenseForm();
    renderAll();
  });

  // 复制邀请码 / 邀请链接 / 群邀请文案
  el.inviteCodeWrap.addEventListener('click', async () => {
    const trip = getCurrentTrip();
    if (!trip || !trip.inviteCode) return;
    await copyText(trip.inviteCode);
    showToast(`邀请码 ${trip.inviteCode} 已复制`);
  });

  el.copyInviteLinkBtn.addEventListener('click', async () => {
    const trip = getCurrentTrip();
    const url = buildInviteUrl(trip);
    await copyText(url);
    showToast('邀请链接已复制，发给同行伙伴即可加入');
  });

  el.copyInviteMsgBtn.addEventListener('click', async () => {
    const trip = getCurrentTrip();
    const url = buildInviteUrl(trip);
    const msg = `邀请你加入【${trip.name}】一起 AA 记账！\n打开链接直接加入：${url}\n或输入 6 位邀请码：${trip.inviteCode}`;
    await copyText(msg);
    showToast('微信群邀请文案已复制');
  });

  // 加入行程弹窗事件
  el.openJoinBtn.addEventListener('click', () => openJoinModal(''));
  el.joinModalClose.addEventListener('click', () => el.joinModal.close());
  el.joinCancelBtn.addEventListener('click', () => el.joinModal.close());

  el.joinLookupForm.addEventListener('submit', (e) => {
    e.preventDefault();
    lookupInviteCode(el.joinCodeInput.value);
  });

  el.joinClaimList.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-claim-id]');
    if (!btn) return;
    const id = btn.dataset.claimId;
    joinClaimMemberId = joinClaimMemberId === id ? '' : id;
    el.joinClaimList.querySelectorAll('.claim-btn').forEach((b) => {
      b.classList.toggle('selected', b.dataset.claimId === joinClaimMemberId);
    });
    if (joinClaimMemberId) {
      el.joinNickInput.value = '';
    }
  });

  el.joinNickInput.addEventListener('input', () => {
    if (el.joinNickInput.value.trim()) {
      joinClaimMemberId = '';
      el.joinClaimList.querySelectorAll('.claim-btn').forEach((b) => b.classList.remove('selected'));
    }
  });

  el.joinConfirmBtn.addEventListener('click', async () => {
    if (!joinTargetTrip) return;
    const nick = el.joinNickInput.value.trim();
    if (!joinClaimMemberId && !nick) {
      showToast('请点选认领已有名字，或输入你的昵称');
      return;
    }

    try {
      const res = await api(`/api/trips/${encodeURIComponent(joinTargetTrip.id)}/join`, {
        method: 'POST',
        body: JSON.stringify({
          claimMemberId: joinClaimMemberId || undefined,
          memberName: nick || undefined
        })
      });
      if (nick) profile.nickname = nick;
      rememberTrip(res.trip, res.boundMemberId);
      upsertTrip(res.trip, true);
      el.joinModal.close();
      // 清理 URL 里的 ?join= 参数，避免刷新重复弹出
      if (location.search.includes('join=')) {
        history.replaceState(null, '', location.pathname);
      }
      resetExpenseForm();
      renderAll();
      showToast(`已成功加入「${res.trip.name}」`);
    } catch (err) {
      showToast(err.message || '加入失败');
    }
  });

  // 新建 / 重命名 / 删除行程
  el.newTripBtn.addEventListener('click', () => {
    tripModalMode = 'new';
    el.tripModalTitle.textContent = '新建出行行程';
    el.tripNameInput.value = '';
    el.creatorNameField.classList.remove('hidden');
    el.creatorNameInput.value = profile.nickname || '';
    el.tripModal.showModal();
    el.tripNameInput.focus();
  });

  el.renameTripBtn.addEventListener('click', () => {
    tripModalMode = 'rename';
    el.tripModalTitle.textContent = '重命名当前行程';
    el.tripNameInput.value = getCurrentTrip().name;
    el.creatorNameField.classList.add('hidden');
    el.tripModal.showModal();
    el.tripNameInput.select();
  });

  el.tripModalCancel.addEventListener('click', () => el.tripModal.close());

  el.tripModalForm.addEventListener('submit', async (e) => {
    e.preventDefault();
    const name = el.tripNameInput.value.trim();
    if (!name) return;

    try {
      if (tripModalMode === 'new') {
        const creatorName = el.creatorNameInput.value.trim();
        if (creatorName) {
          profile.nickname = creatorName;
          saveProfile();
        }
        if (serverEnabled) {
          const res = await api('/api/trips', {
            method: 'POST',
            body: JSON.stringify({ name, creatorName })
          });
          rememberTrip(res.trip, res.boundMemberId);
          upsertTrip(res.trip, true);
        } else {
          const trip = createEmptyTrip(name);
          if (creatorName) {
            const m = { id: uid(), name: creatorName, color: pickColor(0) };
            trip.members.push(m);
            rememberTrip(trip, m.id);
          }
          upsertTrip(trip, true);
        }
        isSettlementOpen = false;
        showToast(`已创建行程「${name}」`);
      } else {
        const trip = getCurrentTrip();
        if (serverEnabled) {
          const res = await api(`/api/trips/${encodeURIComponent(trip.id)}`, {
            method: 'PATCH',
            body: JSON.stringify({ name })
          });
          upsertTrip(res.trip, true);
        } else {
          trip.name = name;
          saveLocalState();
        }
        showToast('行程名称已更新');
      }
      el.tripModal.close();
      resetExpenseForm();
      renderAll();
    } catch (err) {
      showToast(err.message || '操作失败');
    }
  });

  el.deleteTripBtn.addEventListener('click', async () => {
    const trip = getCurrentTrip();
    if (!confirm(`确定要删除行程「${trip.name}」吗？此操作无法撤销。`)) return;

    try {
      if (serverEnabled) {
        await api(`/api/trips/${encodeURIComponent(trip.id)}`, { method: 'DELETE' });
        state.trips = state.trips.filter((t) => t.id !== trip.id);
        if (state.trips.length === 0) {
          const created = await api('/api/trips', {
            method: 'POST',
            body: JSON.stringify({ name: '我的第一次出行', creatorName: profile.nickname })
          });
          state.trips = [created.trip];
          rememberTrip(created.trip, created.boundMemberId);
        }
        state.currentTripId = state.trips[0].id;
        saveLocalState();
      } else {
        if (state.trips.length === 1) {
          state.trips[0] = createEmptyTrip('我的第一次出行');
          state.currentTripId = state.trips[0].id;
        } else {
          state.trips = state.trips.filter((t) => t.id !== trip.id);
          state.currentTripId = state.trips[0].id;
        }
        saveLocalState();
      }
      isSettlementOpen = false;
      resetExpenseForm();
      renderAll();
      showToast('行程已删除');
    } catch (err) {
      showToast(err.message || '删除失败');
    }
  });

  // 添加成员
  el.memberForm.addEventListener('submit', async (e) => {
    e.preventDefault();
    const name = el.memberNameInput.value.trim();
    if (!name) return;
    const trip = getCurrentTrip();

    try {
      if (serverEnabled) {
        const res = await api(`/api/trips/${encodeURIComponent(trip.id)}/members`, {
          method: 'POST',
          body: JSON.stringify({ name })
        });
        upsertTrip(res.trip, true);
      } else {
        if (trip.members.some((m) => m.name === name)) {
          showToast(`成员「${name}」已存在`);
          return;
        }
        trip.members.push({ id: uid(), name, color: pickColor(trip.members.length) });
        trip.updatedAt = Date.now();
        saveLocalState();
      }
      el.memberNameInput.value = '';
      const updated = getCurrentTrip();
      renderAll();
      renderExpenseFormOptions(updated, updated.members.map((m) => m.id));
      showToast(`已添加成员「${name}」`);
    } catch (err) {
      showToast(err.message || '添加失败');
    }
  });

  // 移除成员
  el.memberList.addEventListener('click', async (e) => {
    const btn = e.target.closest('[data-remove-member]');
    if (!btn) return;
    const memberId = btn.dataset.removeMember;
    const trip = getCurrentTrip();
    const member = trip.members.find((m) => m.id === memberId);
    if (!member) return;

    if (trip.expenses.some((exp) => exp.payerId === memberId)) {
      showToast(`「${member.name}」仍有付款记录，请先修改或删除相关花费`);
      return;
    }
    if (!confirm(`确定移除成员「${member.name}」吗？`)) return;

    try {
      if (serverEnabled) {
        const res = await api(
          `/api/trips/${encodeURIComponent(trip.id)}/members/${encodeURIComponent(memberId)}`,
          { method: 'DELETE' }
        );
        upsertTrip(res.trip, true);
      } else {
        trip.members = trip.members.filter((m) => m.id !== memberId);
        trip.expenses.forEach((exp) => {
          exp.participantIds = (exp.participantIds || []).filter((id) => id !== memberId);
        });
        saveLocalState();
      }
      renderAll();
      showToast(`已移除「${member.name}」`);
    } catch (err) {
      showToast(err.message || '移除失败');
    }
  });

  // 参与者勾选交互
  el.participantsBox.addEventListener('change', (e) => {
    if (e.target.type === 'checkbox') {
      e.target.closest('.participant-option')?.classList.toggle('checked', e.target.checked);
      updatePerPersonPreview();
    }
  });

  el.expenseAmount.addEventListener('input', updatePerPersonPreview);
  el.expenseLink.addEventListener('input', updateLinkPreviewHint);

  el.selectAllParticipants.addEventListener('click', () => {
    el.participantsBox.querySelectorAll('input[type="checkbox"]').forEach((cb) => {
      cb.checked = true;
      cb.closest('.participant-option')?.classList.add('checked');
    });
    updatePerPersonPreview();
  });

  el.clearParticipants.addEventListener('click', () => {
    el.participantsBox.querySelectorAll('input[type="checkbox"]').forEach((cb) => {
      cb.checked = false;
      cb.closest('.participant-option')?.classList.remove('checked');
    });
    updatePerPersonPreview();
  });

  // 提交/更新花费
  el.expenseForm.addEventListener('submit', async (e) => {
    e.preventDefault();
    const trip = getCurrentTrip();
    if (trip.members.length === 0) {
      showToast('请先添加至少一位出行成员');
      el.memberNameInput.focus();
      return;
    }

    const title = el.expenseTitle.value.trim();
    const amountCents = toCents(el.expenseAmount.value);
    const payerId = el.expensePayer.value;
    const category = el.expenseCategory.value;
    const date = el.expenseDate.value || todayStr();
    const link = el.expenseLink.value.trim();
    const note = el.expenseNote.value.trim();
    const participantIds = Array.from(
      el.participantsBox.querySelectorAll('input[type="checkbox"]:checked')
    ).map((i) => i.value);

    if (!title) return showToast('请输入消费项目');
    if (!Number.isFinite(amountCents) || amountCents <= 0) return showToast('请输入大于 0 的有效金额');
    if (!payerId) return showToast('请选择付款人');
    if (participantIds.length === 0) return showToast('请至少选择 1 位分摊成员');

    const editingId = el.editingExpenseId.value;
    const payload = { title, amountCents, payerId, participantIds, category, date, link, note };

    try {
      if (serverEnabled) {
        if (editingId) {
          const res = await api(
            `/api/trips/${encodeURIComponent(trip.id)}/expenses/${encodeURIComponent(editingId)}`,
            { method: 'PUT', body: JSON.stringify(payload) }
          );
          upsertTrip(res.trip, true);
          showToast('花费记录已更新');
        } else {
          const res = await api(`/api/trips/${encodeURIComponent(trip.id)}/expenses`, {
            method: 'POST',
            body: JSON.stringify(payload)
          });
          upsertTrip(res.trip, true);
          showToast('已记入一笔花费');
        }
      } else {
        if (editingId) {
          const idx = trip.expenses.findIndex((x) => x.id === editingId);
          if (idx !== -1) trip.expenses[idx] = { id: editingId, ...payload };
          showToast('花费记录已更新');
        } else {
          trip.expenses.push({ id: uid(), ...payload });
          showToast('已记入一笔花费');
        }
        trip.updatedAt = Date.now();
        saveLocalState();
      }
      resetExpenseForm();
      renderAll();
    } catch (err) {
      showToast(err.message || '保存失败');
    }
  });

  el.cancelEditBtn.addEventListener('click', resetExpenseForm);

  // 编辑 / 删除花费 / 复制链接
  el.expenseList.addEventListener('click', async (e) => {
    const copyLinkBtn = e.target.closest('[data-copy-link]');
    if (copyLinkBtn) {
      await copyText(copyLinkBtn.dataset.copyLink || '');
      showToast('已复制分享链接/文案');
      return;
    }

    const editBtn = e.target.closest('[data-edit-expense]');
    const delBtn = e.target.closest('[data-delete-expense]');
    const trip = getCurrentTrip();

    if (editBtn) {
      const exp = trip.expenses.find((x) => x.id === editBtn.dataset.editExpense);
      if (!exp) return;
      el.editingExpenseId.value = exp.id;
      el.expenseFormTitle.textContent = '编辑花费记录';
      el.expenseSubmitBtn.textContent = '保存修改';
      el.cancelEditBtn.classList.remove('hidden');
      el.expenseTitle.value = exp.title;
      el.expenseAmount.value = (exp.amountCents / 100).toFixed(2);
      el.expenseCategory.value = exp.category || '其他';
      el.expenseDate.value = exp.date || todayStr();
      el.expenseLink.value = exp.link || '';
      updateLinkPreviewHint();
      el.expenseNote.value = exp.note || '';
      renderExpenseFormOptions(trip, exp.participantIds, exp.payerId);
      el.expenseTitle.focus();
      el.expenseForm.scrollIntoView({ behavior: 'smooth', block: 'center' });
      return;
    }

    if (delBtn) {
      const exp = trip.expenses.find((x) => x.id === delBtn.dataset.deleteExpense);
      if (!exp) return;
      if (!confirm(`确定删除「${exp.title}（${formatYuan(exp.amountCents)}）」吗？`)) return;

      try {
        if (serverEnabled) {
          const res = await api(
            `/api/trips/${encodeURIComponent(trip.id)}/expenses/${encodeURIComponent(exp.id)}`,
            { method: 'DELETE' }
          );
          upsertTrip(res.trip, true);
        } else {
          trip.expenses = trip.expenses.filter((x) => x.id !== exp.id);
          saveLocalState();
        }
        if (el.editingExpenseId.value === exp.id) resetExpenseForm();
        renderAll();
        showToast('已删除该笔花费');
      } catch (err) {
        showToast(err.message || '删除失败');
      }
    }
  });

  // 筛选
  el.filterPayer.addEventListener('change', () => renderExpenseList(getCurrentTrip()));
  el.filterCategory.addEventListener('change', () => renderExpenseList(getCurrentTrip()));

  // 结算
  el.openSettleBtn.addEventListener('click', () => {
    const trip = getCurrentTrip();
    if (trip.members.length === 0) return showToast('请先添加出行成员');
    if (trip.expenses.length === 0) return showToast('请先录入至少一笔花费再结算');
    isSettlementOpen = true;
    renderAll();
    el.settlementSection.scrollIntoView({ behavior: 'smooth', block: 'start' });
  });

  el.closeSettleBtn.addEventListener('click', () => {
    isSettlementOpen = false;
    el.settlementSection.classList.add('hidden');
  });

  el.transferList.addEventListener('change', async (e) => {
    const key = e.target.dataset.transferKey;
    if (!key) return;
    const trip = getCurrentTrip();
    const settled = Boolean(e.target.checked);

    try {
      if (serverEnabled) {
        const res = await api(`/api/trips/${encodeURIComponent(trip.id)}/settled`, {
          method: 'POST',
          body: JSON.stringify({ key, settled })
        });
        upsertTrip(res.trip, true);
      } else {
        if (settled) trip.settledTransfers[key] = true;
        else delete trip.settledTransfers[key];
        saveLocalState();
      }
      renderAll({ preserveForm: true });
    } catch (err) {
      showToast(err.message || '同步失败');
    }
  });

  el.copyReportBtn.addEventListener('click', async () => {
    const trip = getCurrentTrip();
    const text = buildReportText(trip, computeSettlement(trip));
    await copyText(text);
    showToast('结算账单已复制，可直接粘贴到微信群');
  });

  // 示例行程
  el.loadDemoBtn.addEventListener('click', async () => {
    const demo = createDemoTripData();
    try {
      if (serverEnabled) {
        const res = await api('/api/trips', {
          method: 'POST',
          body: JSON.stringify({
            name: demo.name,
            members: demo.members,
            expenses: demo.expenses
          })
        });
        rememberTrip(res.trip);
        upsertTrip(res.trip, true);
      } else {
        upsertTrip(demo, true);
      }
      isSettlementOpen = true;
      resetExpenseForm();
      renderAll();
      showToast('已加载示例行程并展开结算方案');
      el.settlementSection.scrollIntoView({ behavior: 'smooth', block: 'start' });
    } catch (err) {
      showToast(err.message || '加载示例失败');
    }
  });

  // 导出 JSON
  el.exportBtn.addEventListener('click', () => {
    const blob = new Blob([JSON.stringify(state, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `AA出游记备份-${todayStr()}.json`;
    a.click();
    URL.revokeObjectURL(url);
    showToast('已导出 JSON 备份文件');
  });

  // 导入 JSON
  el.importInput.addEventListener('change', (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = async () => {
      try {
        const parsed = JSON.parse(String(reader.result));
        if (!parsed || !Array.isArray(parsed.trips) || parsed.trips.length === 0) {
          throw new Error('invalid');
        }
        if (serverEnabled) {
          for (const t of parsed.trips) {
            const res = await api('/api/trips', {
              method: 'POST',
              body: JSON.stringify({
                name: t.name,
                members: t.members,
                expenses: t.expenses,
                settledTransfers: t.settledTransfers
              })
            });
            rememberTrip(res.trip);
            upsertTrip(res.trip, true);
          }
        } else {
          state = parsed;
          if (!state.trips.some((t) => t.id === state.currentTripId)) {
            state.currentTripId = state.trips[0].id;
          }
          saveLocalState();
        }
        isSettlementOpen = false;
        resetExpenseForm();
        renderAll();
        showToast(`成功导入 ${parsed.trips.length} 个行程`);
      } catch (_) {
        showToast('导入失败：JSON 文件格式不正确');
      } finally {
        el.importInput.value = '';
      }
    };
    reader.readAsText(file);
  });

  if (typeof window !== 'undefined') {
    window.__tripSplitter = { computeSettlement };
  }

  el.expenseDate.value = todayStr();
  initServer();
})();
