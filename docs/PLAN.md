# CompostIQ Virtual Twin — Architecture & Traceability Plan

**Project:** CompostIQ Virtual Twin — AI-Powered IoT-Enabled Smart Dustbin & Decentralized Organic Waste-to-Compost Platform  
**Event:** Quasar 5.0 (VPPCOE & VA, Mumbai) — Track 02: Waste Management (PS02)  
**Team:** Team Doom's Brigade (Avishkar Shinde, Rohit Adepu, Dheeraj Mohite)  
**Blueprint Reference:** `CIQ-BP-003 Rev 4`  
**5-Step Story:** **1. Sense → 2. Act → 3. Analyze → 4. Track → 5. Circulate**

---

## 1. Document Precedence & Conflict Resolution

1. **PS02 Problem Statement (`Waste Management (2).pdf`)** defines all mandatory functional, analytical, traceability, marketplace, impact, and role-based access acceptance criteria. Every PS02 requirement is satisfied.
2. **Engineering Blueprint (`CompostIQ_Blueprint_and_Engineering_Report-v3.pdf` + `image_326f2527.jpg`, `CIQ-BP-003 Rev 4`)** is the single source of truth for all physical/mechanical architecture:
   - **2×4 Sliding-Puzzle Grid**: 7 active compartments (`Slot 1`–`Slot 7`) + 1 empty `NULL (Ø)` indexing space.
   - **Overhead Intake Assembly stacked strictly above Slot 1 (IN)**: 30° monsoon canopy + EPDM seal, RFID/QR shutter, IR break-beam safety close, HX711 load cell, and self-cleaning rotating 180° neodymium magnetic drum.
   - **Unified Front Dry Waste & Separated Metals Bay**: angled metal drop chute routes extracted ferrous metals directly into the front dry-waste bay alongside dry recyclables (100% isolated from wet chambers).
   - **Dual-Tray Vertical Separation**: Upper Active Tray (Days 1–5 closed sieve; Days 6–7 sliding shutter opens beneath 8 mm SS304 perforated sieve) + Lower Passive Curing Drawer (Days 8–28, gasket-sealed, micro-mesh vents, no stirrer).
   - **Age-Gated Harvest Lock**: 85% fullness pre-lock halts further sifted drops; true harvest unlock requires full drawer AND mature (`≥ 21 days` & `AI Maturity ≥ 90%`) AND physical operator inspection AND digital approval.
3. **Working Model Guide (`CompostIQ_Simple_Working_Model_Guide.pdf`)** & **Pitch Deck (`Doom's_Brigade_Waste-site_Quasar5_PS02 (3).pdf`)** provide the Shanti Niketan Housing Society (Mumbai) characters (Mrs. Sharma Flat 302, Ramesh Bhai Operator, Aarav Nursery Buyer), the `42 kg → 10 kg` mass balance example, and the 5-step story (**Sense, Act, Analyze, Track, Circulate**).

---

## 2. Honesty & Labelling Contract

- **Simulated vs. Real Device:** Every sensor reading, slot card, and telemetry header renders an explicit `Simulated` or `Real device` badge. When a real ESP32 posts via `POST /api/readings` with a valid `X-Device-Key`, the simulator automatically pauses synthetic updates for that specific slot for a 10-minute override window (configurable) and marks incoming readings as `Real device`.
- **Estimate Labelling:** All AI maturity scores, expected compost output predictions, indicative marketplace prices, and environmental/CO₂e impact numbers are explicitly labelled `Estimate` and never presented as physically measured results. Measured HX711 weights are clearly separated from predicted outputs.

---

## 3. PS02 & Blueprint Traceability Matrix

| # | PS02 / Blueprint Requirement | Screen / UI Feature | Backend Module / API Endpoint | Verification / Test |
|---|---|---|---|---|
| 1 | **Smart Dustbin & Wet/Dry Segregation + Rotating Magnetic Drum + Front Dry/Metal Bay** | Intake Simulator (`/intake`) & Live Twin Front Bay (`/`) | `POST /api/units/:unitId/intake` | Playwright E2E: Mrs. Sharma deposits 1.5 kg peels + accidental steel spoon → metal routed to Front Dry/Metal Bay; dry waste isolated |
| 2 | **2×4 Sliding-Puzzle Grid (7 active slots + NULL) & 24h Auto-Shift** | Animated 2×4 Grid (`/`) with smooth CSS tile transitions through `NULL` | `server/src/domain/simulation.ts`, `POST /api/units/:unitId/shift`, `GET /api/units/:unitId/stream` | Playwright E2E: trigger 24h shift & verify batch IDs (`CIQ-YYMMDD-S1`), day increments, and `NULL` indexing |
| 3 | **Dual-Tray Separation (Upper Active Days 1–5, Sifting Days 6–7 w/ 8 mm SS304 Sieve, Lower Curing Days 8–28)** | Top View / Cross-Section View toggle + Blueprint modal + Slot & Drawer Inspector (`/`) | `GET /api/units/:unitId/state`, `slots` & `drawers` tables | Playwright E2E: toggle Cross-Section view, inspect Day 6/7 sieve open & trapped wrapper sweep |
| 4 | **IoT Sensor Monitoring (ESP32-S3, DS18B20, Capacitive Moisture, HX711, Connectivity/Stale/Fault Detection)** | Live Dashboard (`/`), Slot Trend Chart, IoT Integration (`/iot`) | `POST /api/readings`, `GET /api/readings`, `server/src/ai/engine.ts` | `rbac.test.ts` + Playwright: valid/invalid device key, slot flips to `Real device`, sensor fault & stale device alerts |
| 5 | **Automated Stirring, Controlled Water Spray, Overhead Dry-Leaf Dosing (>65% Moisture), Neem Mist & Mandatory Moisture Recheck** | Slot Inspector Actuator Controls & Live Event Log (`/`) | `POST /api/units/:unitId/actuators`, `server/src/domain/interlocks.ts` | `interlocks.test.ts` + Playwright: moisture recheck logged after every correction; dry-leaf dosing triggered when moisture >65% |
| 6 | **Hardware Safety Interlocks (Door/Lid Reed Switch, Max Run Time, Cooldown, ACS712 Auto-Reverse, Water Daily Limits)** | Interlock Status Panel & Fault Injector (`/`) | `server/src/domain/interlocks.ts`, `POST /api/units/:unitId/door`, `POST /api/simulation/inject-fault` | `interlocks.test.ts`: door open blocks all actuators; max runtime & cooldown block; ACS712 spike triggers `AUTO_REVERSED`; daily water limit enforced |
| 7 | **Rule-Based AI Behind Pluggable Interface (Maturity Estimate, Anomaly Detection, Plain-Language Reasons, Predicted Output)** | AI Insights Card (`/`, `/batches/:id`, `/marketplace`) | `ICompostIntelligenceEngine` in `server/src/ai/engine.ts` | `harvestLock.test.ts` + Playwright: `Estimate` badge visible, plain-language reasons & supporting sensor data rendered |
| 8 | **Batch Traceability (`CIQ-YYMMDD-S#`), Stage Transitions (Active / Curing / Ready for Harvest / Harvested), Inspection & Operator Approval** | Batches List (`/batches`), Batch Detail (`/batches/:batchId`) | `GET /api/batches`, `GET /api/batches/:batchId`, `POST /api/batches/:batchId/inspect`, `POST /api/batches/:batchId/approve-harvest` | Playwright E2E: full audit log, stage timestamps, inspection submission, operator approval |
| 9 | **Age-Gated Harvest Lock (85% Pre-Lock; Unlock ONLY when Full + Mature ≥21d & ≥90% + Inspected + Approved)** | 4-Gate Harvest Lock Card (`/batches/:batchId`) & Lower Drawer Card (`/`) | `server/src/domain/harvestLock.ts`, `POST /api/batches/:batchId/harvest` | `harvestLock.test.ts`: tests every failing gate combination and verifies unlock only when all gates pass |
| 10 | **Inventory, Approved-Only Marketplace Listings, Buyer View, Orders & Status, Internal Reuse, Indicative Price, Public QR Batch Page** | Inventory & Marketplace (`/marketplace`), Public QR Page (`/public/batch/:batchId`) | `/api/inventory/*`, `/api/marketplace/*`, `/api/orders/*`, `GET /api/public/batches/:batchId` | `rbac.test.ts` + Playwright: unapproved batch blocked from listing; order placed & status advanced; unauthenticated QR page works |
| 11 | **Environmental Impact & Dynamic Mass Balance (Settings-Driven, Never Hard-Coded)** | Impact & Mass Balance (`/impact`) + Settings Editor | `GET /api/impact`, `GET /api/settings`, `PUT /api/settings` | Playwright E2E: verify 42 kg → 10 kg breakdown & CO₂e `Estimate`; edit setting ratio and observe live recalculation |
| 12 | **Role-Based Access Control (5 Roles) & Multi-Society Scalability** | Top-Bar Role Switcher, Sign-In Modal, Platform Admin (`/admin`) | `server/src/auth/rbac.ts`, `GET /api/admin/societies` | `rbac.test.ts`: server-side 401/403 enforcement across `society_admin`, `operator`, `resident`, `buyer`, `platform_admin` |
| 13 | **Simulation Controls (1 day = 1 min, Pause, Reset, Fault Injection)** | Simulation Control Bar (`/`) | `POST /api/simulation/control`, `POST /api/simulation/inject-fault` | Playwright E2E: speed toggle, pause/resume, fault injection (`DRY_BATCH`, `OVERHEATING`, `SENSOR_FAULT`, `MOTOR_JAM`) |
| 14 | **Real Device Integration & Firmware Example** | IoT & ESP32 Page (`/iot`), `firmware/esp32_compostiq/esp32_compostiq.ino`, `README.md` | `POST /api/readings` | `rbac.test.ts` + Playwright: live JSON ingestion from `/iot` tester + `curl` verified |

---

## 4. Visual & UX Design Tokens

- **Palette (Strict Compliance):**
  - Cream Canvas: `#EFEBDD`
  - Forest Primary Ink & Active Controls: `#1F3D2F`
  - Sage Surfaces & Borders: `#A9BBA3`, `#8FA68C` (always paired with `#1F3D2F` text for ≥ 4.5:1 contrast)
  - Compost Brown Secondary Ink: `#5A4632`
  - Amber Caution / Curing / Thermal Accent: `#B07A3E` (high-contrast `#5A4632` / `#1F3D2F` text on tinted cream)
  - Terracotta Alerts & Safety Interlocks: `#A4543A` (`#EFEBDD` text on solid `#A4543A`, or `#A4543A` text on `#EFEBDD`)
- **Typography:** `Poppins` (headings, slot numbers, KPI figures) + `Inter` (body, tables, logs).
- **Mobile Readiness:** Operator view and dashboard stack cleanly down to `390×844` with a sticky bottom navigation bar on mobile.
