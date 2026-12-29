const db = require('./db');
const sse = require('./sse');
const { computeSettlement, formatYuan } = require('./settlement');

const AI_PRESETS = [
  {
    id: 'deepseek',
    label: 'DeepSeek',
    baseUrl: 'https://api.deepseek.com/v1',
    defaultModel: 'deepseek-chat',
    models: ['deepseek-chat', 'deepseek-reasoner']
  },
  {
    id: 'qwen',
    label: '通义千问（阿里云百炼）',
    baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1',
    defaultModel: 'qwen-plus',
    models: ['qwen-plus', 'qwen-turbo', 'qwen-max']
  },
  {
    id: 'kimi',
    label: 'Kimi（月之暗面）',
    baseUrl: 'https://api.moonshot.cn/v1',
    defaultModel: 'moonshot-v1-8k',
    models: ['moonshot-v1-8k', 'moonshot-v1-32k']
  },
  {
    id: 'zhipu',
    label: '智谱 GLM',
    baseUrl: 'https://open.bigmodel.cn/api/paas/v4',
    defaultModel: 'glm-4-flash',
    models: ['glm-4-flash', 'glm-4-plus']
  },
  {
    id: 'doubao',
    label: '火山豆包（方舟）',
    baseUrl: 'https://ark.cn-beijing.volces.com/api/v3',
    defaultModel: 'doubao-1-5-pro-32k-250115',
    models: ['doubao-1-5-pro-32k-250115']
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

// ---------- 可选联网搜索 ----------
async function runWebSearch(query, provider, apiKey) {
  if (!apiKey || provider === 'none') {
    return { ok: false, message: '未配置联网搜索 API Key' };
  }
  const cleanQuery = String(query || '').trim();
  if (!cleanQuery) return { ok: false, message: '搜索词为空' };

  if (provider === 'tavily') {
    const res = await fetch('https://api.tavily.com/search', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        api_key: apiKey,
        query: cleanQuery,
        max_results: 5,
        search_depth: 'basic'
      })
    });
    if (!res.ok) throw new Error(`Tavily 搜索失败 (${res.status})`);
    const data = await res.json();
    const items = (data.results || []).map((r) => ({
      title: r.title,
      url: r.url,
      snippet: String(r.content || '').slice(0, 320)
    }));
    return { ok: true, results: items };
  }

  if (provider === 'bocha') {
    const res = await fetch('https://api.bochaai.com/v1/web-search', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${apiKey}`
      },
      body: JSON.stringify({
        query: cleanQuery,
        summary: true,
        count: 5
      })
    });
    if (!res.ok) throw new Error(`博查搜索失败 (${res.status})`);
    const data = await res.json();
    const pages = (data.data && data.data.webPages && data.data.webPages.value) || [];
    const items = pages.map((r) => ({
      title: r.name,
      url: r.url,
      snippet: String(r.summary || r.snippet || '').slice(0, 320)
    }));
    return { ok: true, results: items };
  }

  return { ok: false, message: `不支持的搜索服务: ${provider}` };
}

// ---------- 定义 AI 工具（OpenAI Function Calling） ----------
function buildTools(cfg) {
  const tools = [
    {
      type: 'function',
      function: {
        name: 'add_expense',
        description:
          '当群成员提到自己付了钱、买单或要求记一笔出行花费时调用。会自动写入数据库并展示记账卡片。',
        parameters: {
          type: 'object',
          properties: {
            title: { type: 'string', description: '消费项目名称，如：西湖民宿、晚餐火锅、打车' },
            amount_yuan: { type: 'number', description: '总金额（人民币元，例如 128.5）' },
            payer_name: {
              type: 'string',
              description: '付款人姓名（须匹配群成员名；若成员说“我付了”，请填当前发言人姓名）'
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
            note: { type: 'string', description: '备注说明（可选）' }
          },
          required: ['title', 'amount_yuan', 'payer_name']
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
          '将当前出游团商定好的目的地攻略、每日路线安排、推荐酒店/餐厅链接、注意事项整理为 Markdown，保存到右侧「行程攻略板」供所有人随时查看。',
        parameters: {
          type: 'object',
          properties: {
            itinerary_markdown: {
              type: 'string',
              description: '完整、条理清晰的 Markdown 格式行程攻略（覆盖更新现有行程板，因此请保留之前确认的有效内容并合并新内容）'
            }
          },
          required: ['itinerary_markdown']
        }
      }
    }
  ];

  if (cfg.searchProvider && cfg.searchProvider !== 'none' && cfg.searchApiKey) {
    tools.push({
      type: 'function',
      function: {
        name: 'web_search',
        description: '实时联网搜索旅游攻略、景点开放时间、门票价格、交通路线、酒店或美食推荐。',
        parameters: {
          type: 'object',
          properties: {
            query: { type: 'string', description: '简洁具体的中文搜索关键词' }
          },
          required: ['query']
        }
      }
    });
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
            return `${i + 1}. [id:${e.id}] ${e.title}｜${formatYuan(e.amountCents)}｜付款:${payer ? payer.name : '未知'}｜分摊:${parts.join('、') || '全员'}｜分类:${e.category}｜日期:${e.date || '-'}${e.link ? '｜含分享链接' : ''}`;
          })
          .join('\n');

  const itinerarySection = trip.context && trip.context.itineraryMd
    ? trip.context.itineraryMd
    : '（尚未整理行程攻略，讨论确定后请调用 update_itinerary 保存）';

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
- 当前总花费：${formatYuan(settlement.totalCents)}（共 ${trip.expenses.length} 笔）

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
    const amountCents = Math.round(Number(args.amount_yuan) * 100);
    if (!title || !Number.isFinite(amountCents) || amountCents <= 0) {
      return { ok: false, error: '消费项目或金额无效' };
    }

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
      perPersonCents: Math.round(expense.amountCents / Math.max(participantIds.length, 1))
    });

    sse.broadcast(tripId, 'context_update', {
      trip: updatedTrip,
      settlement: computeSettlement(updatedTrip)
    });

    return {
      ok: true,
      expenseId: expense.id,
      title: expense.title,
      amountYuan: (expense.amountCents / 100).toFixed(2),
      payer: payer.name,
      participants: participantNames,
      perPersonYuan: (Math.round(expense.amountCents / Math.max(participantIds.length, 1)) / 100).toFixed(2)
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
    const md = String(args.itinerary_markdown || '').trim();
    if (!md) return { ok: false, error: '攻略内容不能为空' };
    const updatedTrip = await db.updateItinerary(tripId, md);
    cards.push({
      type: 'itinerary',
      updatedAt: Date.now()
    });
    sse.broadcast(tripId, 'context_update', {
      trip: updatedTrip,
      settlement: computeSettlement(updatedTrip)
    });
    return { ok: true, message: '已同步更新右侧「行程攻略板」' };
  }

  if (toolName === 'web_search') {
    return runWebSearch(args.query, cfg.searchProvider, cfg.searchApiKey);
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

    for (const m of recentMsgs) {
      if (m.senderType === 'system') continue;
      if (m.senderType === 'ai') {
        llmMessages.push({ role: 'assistant', content: m.content });
      } else {
        llmMessages.push({
          role: 'user',
          content: `[${m.senderName}]: ${m.content}`
        });
      }
    }

    const tools = buildTools(cfg);
    const cards = [];
    let finalText = '';

    const TOOL_STATUS_LABELS = {
      add_expense: '正在帮你记账并写入数据库...',
      delete_expense: '正在撤回指定账单...',
      get_settlement_summary: '正在精确核算每人均摊与转账方案...',
      update_itinerary: '正在更新右侧行程攻略板...',
      web_search: '正在联网搜索最新攻略与路线...'
    };

    for (let round = 0; round < 4; round++) {
      let streamedAny = false;
      const result = await streamChatCompletion(cfg, llmMessages, tools, (delta) => {
        streamedAny = true;
        sse.broadcast(tripId, 'ai_delta', { tempId, delta });
      });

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
  testAiConnection
};
