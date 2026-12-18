# BotForge Studio

A personal, zero-account Node.js web dashboard & IDE to create, upload, edit, and host Discord bots locally.

## Features
- **No Accounts Needed** — Personal dashboard ready immediately.
- **Upload Whole Project Folder** — Select any Discord bot folder from your desktop and upload it in one click.
- **Built-in File & Folder IDE** — Create/rename/delete files & folders, edit code with Ctrl+S saving, and configure `.env` tokens.
- **Persistent Background Running** — Click **Run** and close the browser; your bot stays online in the background until you return and click **Stop**.
- **SQLite Database** — Stores all projects, entry file settings, status, and recent console log history (`data/database.sqlite`).
- **Live WebSocket Console** — Real-time stdout/stderr logs + one-click **Install Deps** (`npm install`).

## Quick Start

```bash
npm install
npm start
```

Then open `http://localhost:3000` in your browser.

## Deploying the Frontend to Vercel

Vercel cannot run this Node.js backend (it needs a persistent process + filesystem). Host **only the static UI** on Vercel, and run the backend on your PC or a Node host:

1. Push this repo to GitHub and import it in Vercel. The included `vercel.json` + `.vercelignore` serve only `public/` as static files, so no serverless function is invoked.
2. Run the backend anywhere Node runs (`npm install && npm start`). Expose it (e.g. `ngrok http 3000` or deploy to Railway/Render).
3. Open the Vercel site, click the 🌐 button in the sidebar, and paste your runner URL (e.g. `https://your-ngrok-url.ngrok.app`). Reload.

The browser will now talk to your runner over CORS (enabled by `server.js`) and WebSocket for live logs/status.

## Run 24/7 (recommended — no PC, no ngrok, no open terminal)

Host the **whole app** (backend + UI) on a persistent Node host. Open one URL from any device; bots keep running after you close the browser.

### Option A — Railway (easiest, ~$5/mo Hobby)
1. Push this folder to a GitHub repo.
2. On railway.app: **New Project → Deploy from GitHub repo** (auto-detects `Dockerfile`).
3. Service → **Settings → Volumes → Add volume**, mount path `/data` (SQLite DB + workspaces live here).
4. Open the generated URL (`https://xxx.up.railway.app`). Frontend and backend share one origin — no runner URL needed.
5. Running bots are restored automatically after redeploys/restarts (`desired_state` is persisted).

> Security: the dashboard has no login — anyone with the URL can open projects and env vars (Discord tokens). Keep the URL private or put Cloudflare Access / Tailscale in front.

### Option B — Render (Starter plan with disk)
Import the repo; Render reads `render.yaml` (Docker + 1 GB disk at `/data`). The free plan has no persistent disk — don't use it for bots.

### Option C — VPS / Oracle Cloud Always-Free VM
```bash
docker build -t botstudio .
docker run -d --restart unless-stopped -p 3000:3000 -v botstudio-data:/data --name botstudio botstudio
```
Put Caddy/Nginx or Cloudflare Tunnel in front for HTTPS.

### Option D — Keep your PC running it
- Add a shortcut to `start.bat` in `shell:startup` (Win+R → `shell:startup`) so it launches on login.
- Bots keep running while the terminal stays open, even if you close the browser tab.
- For resilience: `npm i -g pm2 && pm2 start server.js --name botstudio && pm2 save && pm2 startup`.

### Why Vercel alone can't run bots
Vercel is serverless: no long-lived process, no child processes, no persistent disk, no WebSockets. `vercel.json` now serves only `public/` statically; use it only as the UI with the 🌐 runner URL if you host the backend elsewhere.
