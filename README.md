# CompostIQ Virtual Twin

**AI-Powered IoT Smart Dustbin & Decentralized Organic Waste-to-Compost Platform**  
**Quasar 5.0 · Track 02: Waste Management (PS02) · Team Doom's Brigade (Avishkar Shinde, Rohit Adepu, Dheeraj Mohite)**  
**Blueprint Reference:** `CIQ-BP-003 Rev 4`

---

## What It Is

CompostIQ Virtual Twin simulates our smart housing-society composting unit end-to-end while supporting live physical telemetry from an ESP32-S3 via `POST /api/readings`:

1. **Sense:** ESP32-S3 + DS18B20 temperature probes, capacitive moisture sensors, HX711 load cells, magnetic reed door interlock, ACS712 motor current sensor.
2. **Act:** Automated paddle stirring, controlled water spray (single-shot + 24h limits), overhead dry-leaf dosing when moisture > 65%, eco-safe neem mist, hardware safety interlocks, and mandatory post-correction moisture recheck.
3. **Analyze:** Pluggable rule-based AI engine (`ICompostIntelligenceEngine`) providing explainable maturity scores (`Estimate`), anomaly detection, plain-language reasons with supporting sensor values, and predicted vs. measured output.
4. **Track:** 2×4 sliding-puzzle grid (7 active slots + `NULL`), 24h shift via `NULL`, dual-tray vertical separation (8 mm SS304 sieve Days 6–7 + passive lower curing drawers Days 8–28), Age-Gated Harvest Lock (85% pre-lock + ≥ 21 days + ≥ 90% maturity + operator inspection & approval), and printable QR stickers.
5. **Circulate:** Harvested inventory lots, internal society garden reuse, approved-only circular marketplace, AI indicative pricing & buyer matching (`Estimate`), order tracking, and public unauthenticated QR batch passports.

---

## Quick Start (One Command)

```bash
npm install
npm run dev
```

- **Frontend (Vite):** `http://localhost:5173`
- **Backend API & SSE (Express + SQLite):** `http://localhost:3001`

### Production / Single-Process Build

```bash
npm run build
npm start
```

Serves both the built React app and `/api/*` on `http://localhost:3001`.

### Run Automated Tests

```bash
npm test
```

Covers Age-Gated Harvest Lock (`harvestLock.test.ts`), Actuator Safety Interlocks & Moisture Recheck (`interlocks.test.ts`), and Role-Based Access Control + ESP32 `POST /api/readings` (`rbac.test.ts`).

---

## Demo Accounts & Roles

All seeded accounts use password **`compostiq2026`** (or click the **Role** dropdown in the top bar for instant demo switching):

| Role | Name | Email | Scope |
|---|---|---|---|
| `society_admin` | Meera Kulkarni | `admin@shantiniketan.in` | Full Shanti Niketan unit, listings, orders, settings |
| `operator` | Ramesh Bhai | `ramesh@shantiniketan.in` | Unit controls, interlocks, sieve sweep, inspection, approval, harvest |
| `resident` | Mrs. Sharma (Flat 302) | `sharma302@shantiniketan.in` | Intake drop simulator, read-only twin & impact |
| `buyer` | Aarav Patel (GreenRoots Nursery) | `aarav@greenroots.in` | Verified marketplace, orders, public batch QR passport |
| `platform_admin` | Avishkar Shinde | `platform@compostiq.io` | Multi-society overview (Mumbai + Pune) & full access |

---

## 3-Minute Judge Demo Script

1. **0:00 – 0:35 · 2×4 Sliding-Puzzle Twin & Cross-Section (`/`):**
   - Point out the 7 isolated day compartments + `NULL (Ø)` space, Overhead Intake stacked above Slot 1, and Unified Front Dry/Metal Bay.
   - Toggle **Dual-Tray Cross Section** and **Blueprint** to show how the software matches `CIQ-BP-003 Rev 4`.
   - Click **24h Shift** (or set speed to `1440× (1 day = 1 min)`) and watch the tiles slide smoothly through `NULL`.
2. **0:35 – 1:10 · Sense & Segregate (`/intake`):**
   - Select **Mrs. Sharma (Flat 302)**, keep **Accidental steel spoon** and **Accidental biscuit wrapper** checked, and tap **Tap Card & Deposit Waste**.
   - Show HX711 net weight logged to Batch ID + steel spoon extracted by the 180° Neodymium Magnetic Drum into the Front Dry/Metal Bay.
3. **1:10 – 1:50 · Act, Safety Interlocks & Explainable AI (`/`):**
   - Click **Dry Batch** or **Wet Batch (>65%)** on Slot 3 → show the plain-language anomaly card and recommended water/dry-leaf quantity.
   - Click **Dose Dry Leaves** or **Spray Water** → show the automatic **MOISTURE_RECHECK** event (`before → after`).
   - Click **Open Door** (or **Motor Jam**) and try **Stir Now** → show the hardware reed-switch interlock / ACS712 auto-reverse blocking unsafe operation. Click **Clear Faults**.
4. **1:50 – 2:30 · Age-Gated Harvest Lock & Public QR (`/batches/CIQ-261124-D3`):**
   - Show `DRW-3` is **92% full (85% Pre-Locked)** and **23 days old**, yet still locked until inspected & approved.
   - Submit the **Operator Quality Inspection Form**, click **Sign Operator Harvest Approval**, then weigh & harvest (`9.2 kg` Measured).
   - Click **View Public QR Passport** (`/public/batch/CIQ-261110-D1`) to show buyer-facing proof of peak 62.8°C heat & curing days.
5. **2:30 – 3:00 · Circular Marketplace, Real ESP32 & Multi-Society (`/marketplace`, `/iot`, `/admin`):**
   - Switch role to **Buyer** (`Aarav Patel`) and buy compost from the approved listing.
   - Visit `/iot` and fire a live `POST /api/readings` payload → watch that slot flip from `Simulated` to `Real device` and pause synthetic updates.
   - Switch role to **Platform Admin** (`/admin`) to show Shanti Niketan (Mumbai) + Greenview Residency (Pune).

---

## API Reference

- `POST /api/auth/login` · `POST /api/auth/demo-login` · `GET /api/auth/me`
- `GET /api/units/:unitId/state` · `GET /api/units/:unitId/stream` (SSE)
- `POST /api/units/:unitId/intake` · `POST /api/units/:unitId/actuators` · `POST /api/units/:unitId/door` · `POST /api/units/:unitId/shift`
- `GET /api/batches` · `GET /api/batches/:batchId` · `POST /api/batches/:batchId/inspect` · `POST /api/batches/:batchId/approve-harvest` · `POST /api/batches/:batchId/harvest`
- `GET /api/public/batches/:batchId` (Public unauthenticated QR endpoint)
- `GET /api/inventory` · `POST /api/inventory/reuse` · `GET /api/marketplace/listings` · `POST /api/marketplace/listings` · `GET /api/orders` · `POST /api/orders` · `PATCH /api/orders/:id/status`
- `GET /api/impact` · `GET /api/settings` · `PUT /api/settings`
- `GET /api/admin/societies` (`platform_admin` only)

### Real ESP32 Ingestion: `POST /api/readings`

- **Header:** `X-Device-Key: ciq-dev-shanti-01` (matches `units.device_key`)
- **JSON Schema:**
  ```json
  {
    "slot_number": 2,
    "temperature_c": 58.4,
    "moisture_pct": 52.0,
    "weight_kg": 5.9,
    "motor_current_a": 1.7,
    "door_open": false,
    "recorded_at": "2026-12-17T15:00:00.000Z"
  }
  ```
- **Example `curl`:**
  ```bash
  curl -X POST http://localhost:3001/api/readings \
    -H "Content-Type: application/json" \
    -H "X-Device-Key: ciq-dev-shanti-01" \
    -d '{"slot_number":2,"temperature_c":58.4,"moisture_pct":52.0,"weight_kg":5.9}'
  ```

### HTTP vs. MQTT Integration for ESP32

- **Direct HTTP/HTTPS (Included Sketch):** `firmware/esp32_compostiq/esp32_compostiq.ino` posts JSON directly over Wi-Fi to `POST /api/readings` with `X-Device-Key`. Ideal for LAN or TLS deployments with zero extra broker infrastructure.
- **MQTT Bridge Pattern (Optional Production):** Configure the ESP32 to publish the identical JSON payload to topic `compostiq/{unitId}/slots/{slot}/readings` on an MQTT broker (e.g., Mosquitto / HiveMQ Cloud free tier) and run a lightweight subscriber worker that forwards each message with `X-Device-Key` to `POST /api/readings`. The backend's per-slot simulator pause and anomaly evaluation work identically for both transports.

---

## Free-Tier Deployment

1. Set environment variables from `.env.example`: `PORT=3001`, `DB_PATH=./data/compostiq.db`, `SESSION_SECRET=<random-hex>`, `NODE_ENV=production`.
2. Deploy to Render / Railway / Fly.io with build command `npm install && npm run build` and start command `npm start` (Node 22+ required for built-in `node:sqlite`).
# CompostIQ
