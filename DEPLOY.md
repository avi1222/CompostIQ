# Deploying CompostIQ Virtual Twin (SQLite)

This guide covers deploying the full-stack CompostIQ Virtual Twin (React + Express + built-in Node 22 `node:sqlite`) to **Render** directly from GitHub, plus **Local Hardware Mode** for testing with a real ESP32-S3.

---

## Option A: Click-by-Click Deployment on Render (GitHub → Render)

> **Free-Tier Ephemeral Disk Notice:** Free Render Web Services use an ephemeral filesystem. When the service restarts or spins down, the SQLite database resets and automatically re-seeds demo data on startup (when empty). For persistent physical ESP32 hardware testing, use **Local Hardware Mode** (Option B) or attach a paid Render Persistent Disk mounted at `/var/data` (`DB_PATH=/var/data/compostiq.db`).

### 1. Push Repository to GitHub
Ensure your local commits are pushed to your GitHub repository (`git push origin main`). Verify `.env` is ignored and never committed.

### 2. Create Web Service on Render
1. Log in to [Render Dashboard](https://dashboard.render.com).
2. Click **New +** → **Web Service** (or **Blueprint** to auto-import `render.yaml`).
3. Connect your GitHub account and select the **WasteManagement** repository.
4. Configure the service:
   - **Runtime:** `Node` (Node 22+ is required for `node:sqlite`)
   - **Build Command:** `npm install && npm run build`
   - **Start Command:** `npm start`
   - **Health Check Path:** `/healthz`

### 3. Configure Environment Variables (Render → Environment)
Add these environment variables in the Render dashboard (never paste secrets into git):

| Key | Value | Notes |
|---|---|---|
| `NODE_ENV` | `production` | Enables production static serving & secure cookies |
| `HOST` | `0.0.0.0` | Required for container / PaaS binding |
| `DB_PATH` | `/tmp/compostiq.db` | Or `/var/data/compostiq.db` if using a Persistent Disk |
| `DEMO_MODE` | `true` (or `false`) | `true` shows one-click demo cards & reset notice; `false` disables demo login/fault injectors |
| `COOKIE_SECURE` | `true` | Render terminates TLS at the proxy (`trust proxy` is enabled) |
| `SESSION_SECRET` | *(Click Generate)* | Long random secret for HMAC cookie signing |
| `GEMINI_API_KEY` | *(Your Gemini API key)* | Optional; falls back to rule-based helper if omitted |
| `GEMINI_MODEL` | `gemini-2.5-flash` | Configurable Gemini model ID |

### 4. Deploy & Verify
1. Click **Create Web Service**.
2. Wait for the build to complete and verify `GET https://<your-app>.onrender.com/healthz` returns `{"status":"ok","db":"sqlite",...}`.
3. Open `https://<your-app>.onrender.com/login` to sign in.

---

## Option B: Local Hardware Mode (Real ESP32-S3 on Your Laptop)

Because free cloud tiers sleep and reset ephemeral SQLite disks, **real hardware testing** works best directly on your local Wi-Fi network:

1. Build and start locally:
   ```bash
   npm install
   npm run build
   npm start
   ```
   The server binds to `0.0.0.0:3001` and persists telemetry in `./data/compostiq.db`.
2. Sign in at `http://localhost:3001/login` as Society Admin or Platform Admin and open **`/iot`**.
3. Copy your laptop's **Local Hardware Mode URL** shown on `/iot` (for example `http://192.168.1.50:3001`).
4. In `/iot` → **Device Key Provisioning Wizard**, generate a key and copy it once.
5. Power on the ESP32-S3, connect your phone to Wi-Fi **`CompostIQ-Setup`**, open `http://192.168.4.1`, and enter your Wi-Fi credentials, the laptop LAN URL, `CIQ-UNIT-01`, and the provisioned `X-Device-Key`.
6. **Firewall Tip:** Ensure macOS Firewall / Windows Defender allows incoming connections on TCP port `3001` on your private Wi-Fi network.
