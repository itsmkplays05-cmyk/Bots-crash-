# AFK Bot Panel

A minimal web panel to spawn Minecraft AFK bots.

## Features
- Server IP + port input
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
