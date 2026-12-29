// 按 tripId 维护 SSE 在线群聊客户端
const channels = new Map();

function addClient(tripId, res) {
  if (!channels.has(tripId)) {
    channels.set(tripId, new Set());
  }
  const set = channels.get(tripId);
  set.add(res);

  // 每 25 秒发一次注释心跳，防止 Nginx / 代理超时断开
  const heartbeat = setInterval(() => {
    try {
      res.write(': ping\n\n');
    } catch (_) {
      clearInterval(heartbeat);
    }
  }, 25000);

  return () => {
    clearInterval(heartbeat);
    set.delete(res);
    if (set.size === 0) channels.delete(tripId);
  };
}

function broadcast(tripId, event, data) {
  const set = channels.get(tripId);
  if (!set || set.size === 0) return;
  const payload = `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
  for (const res of set) {
    try {
      res.write(payload);
    } catch (_) {
      set.delete(res);
    }
  }
}

module.exports = {
  addClient,
  broadcast
};
