const el = (id) => document.getElementById(id);

const ipInput = el('ip');
const portInput = el('port');
const versionInput = el('version');
const countInput = el('count');
const delayInput = el('delay');
const startBtn = el('startBtn');
const stopBtn = el('stopBtn');
const formError = el('formError');
const botList = el('botList');
const botCount = el('botCount');
const connState = el('connState');

function renderBots(bots) {
  botCount.textContent = bots.length;
  if (!bots.length) {
    botList.innerHTML = '<p class="empty">No bots running.</p>';
    return;
  }
  botList.innerHTML = bots.map(b => `
    <div class="bot-row">
      <span class="bot-name">${b.name}</span>
      <span class="bot-status status-${b.status}">${b.status}</span>
    </div>
  `).join('');
}

function connectWS() {
  const proto = location.protocol === 'https:' ? 'wss://' : 'ws://';
  const ws = new WebSocket(proto + location.host);

  ws.onopen = () => { connState.textContent = 'connected'; };
  ws.onclose = () => {
    connState.textContent = 'reconnecting…';
    setTimeout(connectWS, 1500);
  };
  ws.onerror = () => ws.close();
  ws.onmessage = (ev) => {
    try {
      const msg = JSON.parse(ev.data);
      if (msg.type === 'status') renderBots(msg.bots || []);
    } catch (e) { /* ignore malformed */ }
  };
}
connectWS();

async function refreshStatus() {
  try {
    const res = await fetch('/api/status');
    const data = await res.json();
    renderBots(data.bots || []);
    if (data.config) {
      ipInput.value = data.config.ip || '';
      portInput.value = data.config.port || '';
      versionInput.value = data.config.version || 'auto';
      countInput.value = data.config.count || 1;
      delayInput.value = data.config.delay ?? 2;
    }
  } catch (e) { /* server may still be starting */ }
}
refreshStatus();

startBtn.addEventListener('click', async () => {
  formError.textContent = '';
  const payload = {
    ip: ipInput.value.trim(),
    port: portInput.value.trim() || 25565,
    version: versionInput.value.trim() || 'auto',
    count: countInput.value.trim() || 1,
    delay: delayInput.value.trim() || 0
  };

  startBtn.disabled = true;
  try {
    const res = await fetch('/api/start', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload)
    });
    const data = await res.json();
    if (!res.ok) {
      formError.textContent = data.error || 'Failed to start.';
    }
  } catch (e) {
    formError.textContent = 'Could not reach the server.';
  } finally {
    startBtn.disabled = false;
  }
});

stopBtn.addEventListener('click', async () => {
  stopBtn.disabled = true;
  try {
    await fetch('/api/stop', { method: 'POST' });
  } finally {
    stopBtn.disabled = false;
  }
});
