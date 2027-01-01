const express = require('express');
const path = require('path');
const net = require('net');
const dns = require('dns').promises;
const mineflayer = require('mineflayer');
const { WebSocketServer } = require('ws');
const http = require('http');

let MCD = null;
try { MCD = require('minecraft-data'); } catch (e) { /* version auto-detect disabled without it */ }

const app = express();
app.use(express.json());
app.use(express.static(__dirname));

const server = http.createServer(app);
const wss = new WebSocketServer({ server });

// ======================================================================
// Version detection / negotiation
// Real join system: ping the server first (like the MC server list does),
// work out which Minecraft versions it could be, and try them in order.
// If a join is kicked for a wrong version, read the kick message for a
// version hint and retry with that one. Floor is 1.8, no upper cap.
// ======================================================================

const MIN_VERSION = '1.8';

function verCmp(a, b) {
  const x = String(a).split('.').map(n => parseInt(n) || 0);
  const y = String(b).split('.').map(n => parseInt(n) || 0);
  for (let i = 0; i < 3; i++) {
    const d = (x[i] || 0) - (y[i] || 0);
    if (d) return d;
  }
  return 0;
}

// every release version the installed mineflayer/minecraft-data can speak, newest first
function supportedVers() {
  const out = [];
  if (!MCD) return out;
  try {
    const known = MCD.versionsByMinecraftVersion.pc;
    for (const x of MCD.versions.pc) {
      const v = x.minecraftVersion;
      if (x.releaseType === 'release' && /^\d+\.\d+(\.\d+)?$/.test(v) && known[v] && !out.includes(v)) out.push(v);
    }
  } catch (e) { /* ignore */ }
  try {
    for (const v of (MCD.supportedVersions.pc || [])) {
      if (!out.includes(v) && /^\d+\.\d+(\.\d+)?$/.test(v)) out.push(v);
    }
  } catch (e) { /* ignore */ }
  return out.sort((a, b) => verCmp(b, a)).filter(v => verCmp(v, MIN_VERSION) >= 0);
}

function protocolFor(versionName) {
  try { return MCD.versionsByMinecraftVersion.pc[versionName]?.version; } catch (e) { return 0; }
}

// ---- raw Server List Ping (no mineflayer needed) ----
function varint(n) {
  const bytes = [];
  do {
    let b = n & 127;
    n >>>= 7;
    if (n) b |= 128;
    bytes.push(b);
  } while (n);
  return Buffer.from(bytes);
}
function varstring(s) {
  const b = Buffer.from(s, 'utf8');
  return Buffer.concat([varint(b.length), b]);
}

async function resolveTarget(host, port) {
  let h = host, p = port;
  if (!net.isIP(h) && port === 25565) {
    try {
      const recs = await dns.resolveSrv('_minecraft._tcp.' + host);
      if (recs && recs[0]) { h = recs[0].name; p = recs[0].port; }
    } catch (e) { /* no SRV record, use as given */ }
  }
  return { h, p };
}

function serverListPing(host, target, protocol, timeoutMs) {
  return new Promise((resolve) => {
    let done = false;
    let buf = Buffer.alloc(0);
    const sock = net.connect({ host: target.h, port: target.p });
    const finish = (v) => {
      if (done) return;
      done = true;
      try { sock.destroy(); } catch (e) { /* ignore */ }
      resolve(v);
    };
    sock.setTimeout(timeoutMs, () => finish(null));
    sock.on('error', () => finish(null));
    sock.on('connect', () => {
      const handshake = Buffer.concat([varint(0), varint(protocol), varstring(host), Buffer.from([(target.p >> 8) & 255, target.p & 255]), varint(1)]);
      sock.write(Buffer.concat([varint(handshake.length), handshake]));
      sock.write(Buffer.from([1, 0])); // status request
    });
    sock.on('data', (d) => {
      buf = Buffer.concat([buf, d]);
      let offset = 0;
      const readVarint = () => {
        let n = 0, shift = 0, b;
        do {
          if (offset >= buf.length) return -1;
          b = buf[offset++];
          n |= (b & 127) << shift;
          shift += 7;
        } while (b & 128);
        return n;
      };
      const packetLen = readVarint();
      if (packetLen < 0 || buf.length < offset + packetLen) return;
      if (readVarint() !== 0) return finish(null);
      const strLen = readVarint();
      if (strLen < 0 || buf.length < offset + strLen) return;
      try {
        const json = JSON.parse(buf.slice(offset, offset + strLen).toString('utf8'));
        finish(json);
      } catch (e) { finish(null); }
    });
  });
}

async function pingServer(host, target, timeoutMs) {
  const list = supportedVers();
  const protocol = (list[0] && protocolFor(list[0])) || 767;
  let json = await serverListPing(host, target, protocol, timeoutMs);
  if (!json) json = await serverListPing(host, target, protocol, timeoutMs);
  if (!json || !json.version) return null;
  return { name: String(json.version.name || ''), protocol: +json.version.protocol || 0 };
}

// work out which version(s) to try, best guess first
function versionCandidates(pg, state) {
  const all = supportedVers();
  const out = [];
  const add = (v) => { if (v && all.includes(v) && !out.includes(v)) out.push(v); };

  if (pg) {
    if (pg.protocol > 0 && pg.protocol < 0x40000000) {
      try {
        MCD.versions.pc
          .filter(x => x.version === pg.protocol && x.releaseType === 'release')
          .map(x => x.minecraftVersion)
          .sort((a, b) => verCmp(b, a))
          .forEach(add);
      } catch (e) { /* ignore */ }
    }
    const nums = String(pg.name || '').match(/\d+\.\d+(?:\.\d+)?/g) || [];
    for (const x of nums.slice().reverse()) {
      if (all.includes(x)) { add(x); continue; }
      const mm = x.split('.').slice(0, 2).join('.');
      add(all.find(a => a.startsWith(x + '.')) || all.find(a => verCmp(a, x) <= 0 && a.split('.').slice(0, 2).join('.') === mm));
    }
  }
  if (state.lastGood) add(state.lastGood);
  // fill in the rest of the known versions, closest to our current best guess first
  const ref = out.length ? all.indexOf(out[0]) : 0;
  all.filter(v => !out.includes(v))
    .sort((x, y) => Math.abs(all.indexOf(x) - ref) - Math.abs(all.indexOf(y) - ref))
    .forEach(add);
  return out;
}

// read a kicked/error message for an explicit version mention ("please use 1.21.4")
function versionHintFromText(text) {
  if (!MCD || !text) return null;
  if (!/outdated|incompatible|unsupported|please use|requires|only (supports|allows)|use (minecraft|version)|protocol/i.test(text)) return null;
  const all = supportedVers();
  const nums = String(text).match(/\d+\.\d+(?:\.\d+)?/g);
  if (!nums) return null;
  for (const x of nums.reverse()) {
    const v = all.includes(x) ? x : all.find(a => a.startsWith(x + '.'));
    if (v) return v;
  }
  return null;
}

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

function botSnapshot(b) {
  return { name: b.name, status: b.status, error: b.error || null, wandering: !!b.wandering };
}

function broadcast() {
  const payload = JSON.stringify({
    type: 'status',
    running: !!sessionConfig,
    config: sessionConfig,
    bots: Array.from(bots.values()).map(botSnapshot)
  });
  wss.clients.forEach(client => {
    if (client.readyState === 1) client.send(payload);
  });
}

function startWander(entry) {
  if (entry.wanderInterval) return;
  entry.wandering = true;
  const tick = () => {
    const bot = entry.bot;
    if (!bot || !bot.entity) return;
    // pick a random new heading and walk that way for a bit, jumping along the way
    const yaw = Math.random() * Math.PI * 2;
    bot.look(yaw, 0, true);
    bot.setControlState('forward', true);
    bot.setControlState('sprint', true);
    bot.setControlState('jump', Math.random() < 0.5);
  };
  tick();
  entry.wanderInterval = setInterval(tick, 2500 + Math.random() * 2500);
  broadcast();
}

function stopWander(entry) {
  entry.wandering = false;
  if (entry.wanderInterval) {
    clearInterval(entry.wanderInterval);
    entry.wanderInterval = null;
  }
  const bot = entry.bot;
  if (bot) {
    bot.setControlState('forward', false);
    bot.setControlState('sprint', false);
    bot.setControlState('jump', false);
  }
  broadcast();
}

function getOrCreateEntry(name) {
  let entry = bots.get(name);
  if (!entry) {
    entry = { bot: null, name, status: 'connecting', wandering: false, wanderInterval: null, verState: { verIdx: 0, candidates: null, lastGood: null, forceVer: null } };
    bots.set(name, entry);
  }
  return entry;
}

async function spawnBot(name, config) {
  const entry = getOrCreateEntry(name);
  entry.status = 'connecting';
  entry.error = null;
  broadcast();

  let versionToUse;
  if (config.version !== 'auto') {
    // fixed version requested - no negotiation
    versionToUse = config.version;
  } else {
    const st = entry.verState;
    if (st.forceVer) {
      versionToUse = st.forceVer;
    } else if (st.candidates) {
      versionToUse = st.candidates[Math.min(st.verIdx, st.candidates.length - 1)] || undefined;
    } else if (MCD) {
      // first attempt for this bot: ping the server, then build the candidate list
      try {
        const target = await resolveTarget(config.ip, config.port);
        const pg = await pingServer(config.ip, target, 4000);
        st.candidates = versionCandidates(pg, st);
        versionToUse = st.candidates[0];
      } catch (e) {
        versionToUse = undefined; // fall back to mineflayer's own auto-detect
      }
    } else {
      versionToUse = undefined; // minecraft-data missing - let mineflayer guess
    }
  }

  const options = {
    host: config.ip,
    port: config.port,
    username: name,
    version: versionToUse || false
  };

  function retryWithNextVersion(reasonText) {
    const st = entry.verState;
    const hinted = versionHintFromText(reasonText);
    if (hinted) {
      st.forceVer = hinted;
    } else if (st.candidates && st.verIdx + 1 < st.candidates.length) {
      st.verIdx += 1;
      st.forceVer = null;
    } else {
      return false; // no more versions left to try
    }
    setTimeout(() => spawnBot(name, config), 1500);
    return true;
  }

  try {
    const bot = mineflayer.createBot(options);
    entry.bot = bot;

    bot.once('login', () => {
      entry.status = 'connecting';
      broadcast();
    });

    bot.once('spawn', () => {
      entry.status = 'online';
      entry.error = null;
      entry.verState.lastGood = versionToUse || entry.verState.lastGood;
      broadcast();
    });

    bot.on('kicked', (reason) => {
      if (entry.wanderInterval) { clearInterval(entry.wanderInterval); entry.wanderInterval = null; entry.wandering = false; }
      let text = typeof reason === 'string' ? reason : JSON.stringify(reason);
      try {
        const parsed = typeof reason === 'string' ? JSON.parse(reason) : reason;
        if (parsed && parsed.text) text = parsed.text;
        else if (parsed && parsed.extra) text = parsed.extra.map(e => e.text || '').join('');
      } catch (e) { /* keep raw text */ }

      if (config.version === 'auto' && /version|outdated|incompatible|protocol/i.test(text) && retryWithNextVersion(text)) {
        entry.status = 'connecting';
        entry.error = `Wrong version, retrying (was trying ${versionToUse || 'auto'})…`;
      } else {
        entry.status = 'kicked';
        entry.error = text;
      }
      broadcast();
    });

    bot.on('error', (err) => {
      if (entry.wanderInterval) { clearInterval(entry.wanderInterval); entry.wanderInterval = null; entry.wandering = false; }
      const code = err && err.code;
      const msg = (err && err.message) || String(err);

      if (config.version === 'auto' && /partial payload|protocol|version/i.test(msg) && retryWithNextVersion(msg)) {
        entry.status = 'connecting';
        entry.error = `Wrong version, retrying (was trying ${versionToUse || 'auto'})…`;
        broadcast();
        return;
      }

      entry.status = 'error';
      if (code === 'ENOTFOUND') entry.error = 'Server address not found. Check the IP.';
      else if (code === 'ECONNREFUSED') entry.error = 'Connection refused. Check the IP/port and that the server is online.';
      else if (code === 'ETIMEDOUT' || code === 'ECONNRESET') entry.error = 'Connection timed out/reset. Server may be unreachable from this host.';
      else if (/partial payload/i.test(msg)) entry.error = 'Server did not respond like a Minecraft server (wrong port, or server is offline), or ran out of versions to try.';
      else entry.error = msg;
      broadcast();
    });

    bot.on('end', () => {
      if (entry.wanderInterval) { clearInterval(entry.wanderInterval); entry.wanderInterval = null; entry.wandering = false; }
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
    if (entry.wanderInterval) clearInterval(entry.wanderInterval);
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
    bots: Array.from(bots.values()).map(botSnapshot)
  });
});

app.post('/api/wander', (req, res) => {
  const { name, all, enable } = req.body || {};
  const shouldEnable = enable !== false;

  if (all) {
    for (const entry of bots.values()) {
      shouldEnable ? startWander(entry) : stopWander(entry);
    }
    return res.json({ ok: true });
  }

  if (!name || !bots.has(name)) {
    return res.status(400).json({ error: 'Unknown bot.' });
  }
  const entry = bots.get(name);
  shouldEnable ? startWander(entry) : stopWander(entry);
  res.json({ ok: true });
});

wss.on('connection', (ws) => {
  ws.send(JSON.stringify({
    type: 'status',
    running: !!sessionConfig,
    config: sessionConfig,
    bots: Array.from(bots.values()).map(botSnapshot)
  }));
});

const PORT = process.env.PORT || 3000;
server.listen(PORT, () => {
  console.log(`AFK Bot Panel running on port ${PORT}`);
});
