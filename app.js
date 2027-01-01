const el = (id) => document.getElementById(id);

const ipInput = el('ip');
const versionInput = el('version');
const countInput = el('count');
const delayInput = el('delay');
const startBtn = el('startBtn');
const stopBtn = el('stopBtn');
const wanderAllBtn = el('wanderAllBtn');
const stopWanderAllBtn = el('stopWanderAllBtn');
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
      <div class="bot-row-top">
        <span class="bot-name">${b.name}</span>
        <span class="bot-status status-${b.status}">${b.status}</span>
      </div>
      ${b.error ? `<div class="bot-error">${escapeHtml(b.error)}</div>` : ''}
      <button class="wander-toggle" data-name="${escapeHtml(b.name)}" data-wandering="${b.wandering ? '1' : '0'}">
        ${b.wandering ? 'Stop Wander' : 'Wander'}
      </button>
    </div>
  `).join('');

  botList.querySelectorAll('.wander-toggle').forEach(btn => {
    btn.addEventListener('click', async () => {
      const name = btn.dataset.name;
      const enable = btn.dataset.wandering !== '1';
      btn.disabled = true;
      try {
        await fetch('/api/wander', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ name, enable })
        });
      } finally {
        btn.disabled = false;
      }
    });
  });
}

function escapeHtml(str) {
  const div = document.createElement('div');
  div.textContent = str;
  return div.innerHTML;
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
      ipInput.value = data.config.port && data.config.port !== 25565
        ? `${data.config.ip}:${data.config.port}`
        : (data.config.ip || '');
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

wanderAllBtn.addEventListener('click', async () => {
  await fetch('/api/wander', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ all: true, enable: true })
  });
});

stopWanderAllBtn.addEventListener('click', async () => {
  await fetch('/api/wander', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ all: true, enable: false })
  });
});
