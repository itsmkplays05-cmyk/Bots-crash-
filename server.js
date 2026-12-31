const express = require('express');
const path = require('path');
const mineflayer = require('mineflayer');
const { WebSocketServer } = require('ws');
const http = require('http');

const app = express();
app.use(express.json());
app.use(express.static(__dirname));

const server = http.createServer(app);
const wss = new WebSocketServer({ server });

// ---- bot name generator ----
const ADJ = ['Silent', 'Shadow', 'Swift', 'Lone', 'Iron', 'Night', 'Rusty', 'Storm', 'Cold', 'Quiet', 'Dark', 'Sly', 'Grim', 'Lucky', 'Wild'];
const NOUN = ['Wolf', 'Hawk', 'Miner', 'Ranger', 'Ghost', 'Falcon', 'Drifter', 'Rogue', 'Fox', 'Raven', 'Walker', 'Nomad', 'Bandit', 'Scout', 'Viper'];
function generateBotName(existingNames) {
  let name;
  do {
    const a = ADJ[Math.floor(Math.random() * ADJ.length)];
    const n = NOUN[Math.floor(Math.random() * NOUN.length)];
    const num = Math.floor(Math.random() * 900) + 100;
    name = `${a}${n}${num}`;
  } while (existingNames.has(name));
  return name;
}

// ---- bot state ----
/** @type {Map<string, {bot: any, name: string, status: string, error?: string}>} */
const bots = new Map();
let sessionConfig = null;
let joinTimer = null;
let joinQueue = [];

function broadcast() {
  const payload = JSON.stringify({
    type: 'status',
    running: !!sessionConfig,
    config: sessionConfig,
    bots: Array.from(bots.values()).map(b => ({ name: b.name, status: b.status, error: b.error || null }))
  });
  wss.clients.forEach(client => {
    if (client.readyState === 1) client.send(payload);
  });
}

function spawnBot(name, config) {
  const entry = { bot: null, name, status: 'connecting' };
  bots.set(name, entry);
  broadcast();

  const options = {
    host: config.ip,
    port: config.port,
    username: name,
    version: config.version === 'auto' ? false : config.version
  };

  try {
    const bot = mineflayer.createBot(options);
    entry.bot = bot;

    bot.once('spawn', () => {
      entry.status = 'online';
      broadcast();
    });

    bot.once('login', () => {
      entry.status = 'connecting';
      broadcast();
    });

    bot.on('kicked', (reason) => {
      entry.status = 'kicked';
      let text = typeof reason === 'string' ? reason : JSON.stringify(reason);
      try {
        const parsed = typeof reason === 'string' ? JSON.parse(reason) : reason;
        if (parsed && parsed.text) text = parsed.text;
        else if (parsed && parsed.extra) text = parsed.extra.map(e => e.text || '').join('');
      } catch (e) { /* keep raw text */ }
      entry.error = text;
      broadcast();
    });

    bot.on('error', (err) => {
      entry.status = 'error';
      const code = err && err.code;
      if (code === 'ENOTFOUND') entry.error = 'Server address not found. Check the IP.';
      else if (code === 'ECONNREFUSED') entry.error = 'Connection refused. Check the IP/port and that the server is online.';
      else if (code === 'ETIMEDOUT' || code === 'ECONNRESET') entry.error = 'Connection timed out/reset. Server may be unreachable from this host.';
      else if (err && /partial payload/i.test(err.message || '')) entry.error = 'Server did not respond like a Minecraft server (wrong port, or server is offline).';
      else entry.error = (err && err.message) || String(err);
      broadcast();
    });

    bot.on('end', () => {
      if (entry.status !== 'kicked' && entry.status !== 'error') {
        entry.status = 'disconnected';
      }
      broadcast();
    });
  } catch (err) {
    entry.status = 'error';
    entry.error = err.message || String(err);
    broadcast();
  }
}

function startSession(config) {
  stopSession();
  sessionConfig = config;
  bots.clear();

  const names = new Set();
  joinQueue = [];
  for (let i = 0; i < config.count; i++) {
    const name = generateBotName(names);
    names.add(name);
    joinQueue.push(name);
  }

  let idx = 0;
  function joinNext() {
    if (idx >= joinQueue.length) return;
    const name = joinQueue[idx];
    idx++;
    spawnBot(name, config);
    if (idx < joinQueue.length) {
      joinTimer = setTimeout(joinNext, config.delay * 1000);
    }
  }
  joinNext();
  broadcast();
}

function stopSession() {
  if (joinTimer) {
    clearTimeout(joinTimer);
    joinTimer = null;
  }
  for (const entry of bots.values()) {
    if (entry.bot) {
      try { entry.bot.end(); } catch (e) { /* already ended */ }
    }
  }
  bots.clear();
  sessionConfig = null;
  joinQueue = [];
  broadcast();
}

// ---- API ----
function parseHostPort(raw) {
  const trimmed = (raw || '').trim();
  // supports "host", "host:port"
  const lastColon = trimmed.lastIndexOf(':');
  if (lastColon === -1) {
    return { host: trimmed, port: 25565 };
  }
  const host = trimmed.slice(0, lastColon);
  const portPart = trimmed.slice(lastColon + 1);
  const port = parseInt(portPart, 10);
  if (!host || isNaN(port)) {
    return { host: trimmed, port: 25565 };
  }
  return { host, port };
}

app.post('/api/start', (req, res) => {
  const { ip, version, count, delay } = req.body || {};

  if (!ip || typeof ip !== 'string') {
    return res.status(400).json({ error: 'Server IP is required.' });
  }
  const { host, port: parsedPort } = parseHostPort(ip);
  if (!host) {
    return res.status(400).json({ error: 'Could not read the server IP.' });
  }
  const parsedCount = parseInt(count, 10);
  const parsedDelay = parseFloat(delay);

  if (!parsedCount || parsedCount < 1) {
    return res.status(400).json({ error: 'Bot count must be at least 1.' });
  }
  if (isNaN(parsedDelay) || parsedDelay < 0) {
    return res.status(400).json({ error: 'Delay must be a non-negative number.' });
  }

  startSession({
    ip: host,
    port: parsedPort,
    version: version && version !== 'auto' ? version : 'auto',
    count: parsedCount,
    delay: parsedDelay
  });

  res.json({ ok: true });
});

app.post('/api/stop', (req, res) => {
  stopSession();
  res.json({ ok: true });
});

app.get('/api/status', (req, res) => {
  res.json({
    running: !!sessionConfig,
    config: sessionConfig,
    bots: Array.from(bots.values()).map(b => ({ name: b.name, status: b.status, error: b.error || null }))
  });
});

wss.on('connection', (ws) => {
  ws.send(JSON.stringify({
    type: 'status',
    running: !!sessionConfig,
    config: sessionConfig,
    bots: Array.from(bots.values()).map(b => ({ name: b.name, status: b.status, error: b.error || null }))
  }));
});

const PORT = process.env.PORT || 3000;
server.listen(PORT, () => {
  console.log(`AFK Bot Panel running on port ${PORT}`);
});
