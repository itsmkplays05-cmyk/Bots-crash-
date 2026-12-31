# AFK Bot Panel

A minimal web panel to spawn Minecraft AFK bots.

## Features
- Single IP field (`host` or `host:port`, port defaults to 25565)
- Version auto-detect (or set manually)
- Auto-generated bot usernames
- Configurable number of bots
- Bots join one at a time with a configurable delay between joins
- Live status (connecting / online / kicked / error / disconnected)
- No proxy support, no hardcoded bot limits

## Run locally
```
npm install
npm start
```
Then open http://localhost:3000

## Deploy on Railway
1. Push this folder to a GitHub repo.
2. In Railway: New Project → Deploy from GitHub repo.
3. Railway auto-detects Node.js and runs `npm start`.
4. Railway sets `PORT` automatically — the app already reads `process.env.PORT`.
5. Open the generated Railway URL — works on phone and desktop.

## Notes
- "Version: auto" lets mineflayer negotiate the protocol version with the server automatically.
- Increase "Join delay" if the server rate-limits fast reconnects/joins.

## If bots show "error" or "kicked" and never join
The exact message is now shown under each bot in the panel. Most common causes:
- **Server is in "online mode"** (requires a real, authenticated Microsoft account to join). This panel connects bots in offline mode, so it only works on **offline-mode / cracked servers**. There is no way around this without real Microsoft accounts per bot.
- **Wrong IP/port** — check the address and that the server is actually online.
- **Server unreachable from Railway's network** — some hosts block certain outbound regions/ports.
