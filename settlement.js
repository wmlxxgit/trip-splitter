function formatYuan(cents) {
  const sign = cents < 0 ? '-' : '';
  const abs = Math.abs(cents || 0);
  return `${sign}¥${(abs / 100).toFixed(2)}`;
}

function formatSignedYuan(cents) {
  if (cents > 0) return `+¥${(cents / 100).toFixed(2)}`;
  if (cents < 0) return `-¥${(Math.abs(cents) / 100).toFixed(2)}`;
  return '¥0.00';
}

function computeSettlement(trip) {
  const members = (trip && trip.members) || [];
  const expenses = (trip && trip.expenses) || [];
  const settledMap = (trip && trip.settledTransfers) || {};

  const memberMap = new Map();
  members.forEach((m) => {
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

  expenses.forEach((exp) => {
    const amount = Number(exp.amountCents) || 0;
    if (amount <= 0) return;
    totalCents += amount;

    const cat = exp.category || '其他';
    categoryTotals.set(cat, (categoryTotals.get(cat) || 0) + amount);

    const payer = memberMap.get(exp.payerId);
    if (payer) payer.paidCents += amount;

    let participants = (exp.participantIds || []).filter((id) => memberMap.has(id));
    if (participants.length === 0) {
      participants = members.map((m) => m.id);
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
    return {
      ...rec,
      paidYuan: (rec.paidCents / 100).toFixed(2),
      owedYuan: (rec.owedCents / 100).toFixed(2),
      netYuan: (rec.netCents / 100).toFixed(2)
    };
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
      const key = `${d.id}->${c.id}:${pay}`;
      transfers.push({
        key,
        fromId: d.id,
        fromName: d.name,
        fromColor: d.color,
        toId: c.id,
        toName: c.name,
        toColor: c.color,
        amountCents: pay,
        amountYuan: (pay / 100).toFixed(2),
        settled: Boolean(settledMap[key])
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
      amountYuan: (amountCents / 100).toFixed(2),
      percent: totalCents > 0 ? Number(((amountCents / totalCents) * 100).toFixed(1)) : 0
    }))
    .sort((a, b) => b.amountCents - a.amountCents);

  return {
    totalCents,
    totalYuan: (totalCents / 100).toFixed(2),
    avgCents: members.length > 0 ? Math.round(totalCents / members.length) : 0,
    summaries,
    transfers,
    categories
  };
}

function buildReportText(trip, settlement) {
  const lines = [
    `【${trip.name}】出行费用结算单`,
    `总花费：${formatYuan(settlement.totalCents)}（共 ${(trip.expenses || []).length} 笔，${(trip.members || []).length} 人）`,
    '',
    '一、每人均摊明细：'
  ];
  settlement.summaries.forEach((s) => {
    const label = s.netCents > 0 ? '应收' : s.netCents < 0 ? '应付' : '持平';
    lines.push(
      `- ${s.name}：实付 ${formatYuan(s.paidCents)} ｜ 应摊 ${formatYuan(s.owedCents)} ｜ ${label} ${formatYuan(Math.abs(s.netCents))}`
    );
  });
  lines.push('', '二、最优转账方案：');
  if (settlement.transfers.length === 0) {
    lines.push('- 费用已持平，无需互相转账');
  } else {
    settlement.transfers.forEach((t, idx) => {
      const mark = t.settled ? ' [已结清]' : '';
      lines.push(`${idx + 1}. ${t.fromName} → ${t.toName}：${formatYuan(t.amountCents)}${mark}`);
    });
  }
  return lines.join('\n');
}

module.exports = {
  formatYuan,
  formatSignedYuan,
  computeSettlement,
  buildReportText
};
