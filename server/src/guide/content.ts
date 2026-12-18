import type { UserRole } from '../types.js';

export interface GuideSection {
  id: string;
  title: string;
  roles: UserRole[] | 'all';
  screenshotKey?: string;
  summary: string;
  bodyMarkdown: string;
}

export const GUIDE_SECTIONS: GuideSection[] = [
  {
    id: 'quick_start',
    title: '1. Quick Start & Architecture Overview',
    roles: 'all',
    screenshotKey: 'login',
    summary: 'Sign in with your assigned role, inspect live or simulated data honesty badges, and navigate your workspace.',
    bodyMarkdown: `CompostIQ Virtual Twin models our decentralized smart housing-society composting unit (Blueprint CIQ-BP-003 Rev 4).
- **Authentication:** Sign in at \`/login\` using email & password (or one-click Demo Cards when \`DEMO_MODE=true\`). Sessions use httpOnly SameSite cookies.
- **Data Honesty Badges:** Every reading and metric is explicitly labelled **Simulated** (virtual twin), **Real device** (physical ESP32-S3 telemetry), or **Estimate** (AI maturity & mass-balance projections).
- **5-Step Pipeline:** Sense (DS18B20, capacitive moisture, HX711, ACS712, reed switch) -> Act (interlock-guarded stirring, water mist, dry-leaf dosing, neem mist) -> Analyze (maturity & anomaly engine) -> Track (2x4 sliding puzzle + Age-Gated Harvest Lock) -> Circulate (society reuse & verified QR marketplace).`,
  },
  {
    id: 'society_admin',
    title: '2. Society Admin Guide',
    roles: ['society_admin', 'platform_admin'],
    screenshotKey: 'impact',
    summary: 'Manage society settings, CO2e assumptions, user password resets, device API keys, autopilot modes, and marketplace listings.',
    bodyMarkdown: `As a **Society Admin**, you oversee your housing society's composting unit, economics, and compliance:
- **Live Twin (\`/\`):** Monitor all 7 active compartments + NULL indexing space, consumables (Water, Dry-Leaf Hopper, Neem), and Emergency Stop.
- **Impact & Settings (\`/impact\`):** Adjust compost yield ratios, Age-Gated Harvest Lock thresholds (default 85% pre-lock, >=21 days, >=90% AI maturity), and the CO2e factor (**Assumption** with editable source note). Reset society user passwords from the User Access panel.
- **Autopilot (\`/autopilot\`):** Choose \`Off\`, \`Assist\` (one-click confirmation), or \`Auto\` (executes within safety limits). Manual actions automatically pause autopilot for that slot/actuator.
- **ESP32 / IoT (\`/iot\`):** Provision, rotate, and revoke per-device \`X-Device-Key\` credentials (shown once).`,
  },
  {
    id: 'resident',
    title: '3. Resident Guide',
    roles: ['resident', 'society_admin', 'platform_admin'],
    screenshotKey: 'intake',
    summary: 'Deposit wet or dry waste at the overhead intake, track wing participation, and inspect society impact.',
    bodyMarkdown: `As a **Resident**, your landing workspace is **Intake (\`/intake\`)**:
- **RFID / QR Shutter:** Tap RFID or 1-Tap QR to weigh waste on the HX711 load cell.
- **Wet Organic vs. Dry Recyclables:** Wet kitchen waste enters Slot 1 (Day 1) while the 180-degree rotating neodymium magnet extracts ferrous metal into the Front Dry/Metal Bay. Dry recyclables route directly to the Front Dry Bay.
- **Read-Only Twin & Impact (\`/\`, \`/batches\`, \`/impact\`):** Follow active composting temperatures, wing participation leaderboards, and landfill methane avoided.`,
  },
  {
    id: 'operator',
    title: '4. Operator Guide',
    roles: ['operator', 'society_admin', 'platform_admin'],
    screenshotKey: 'dashboard',
    summary: 'Run daily operations, sweep Day 6-7 sieve rejects, complete physical inspections, approve harvests, and manage safety interlocks.',
    bodyMarkdown: `As an **Operator**, you operate the unit safely and sign off on every harvest:
- **Manual Actuators & Interlocks (\`/\`):** Trigger Stir, Water Spray, Dry-Leaf Dose, Neem Mist, or Day 6-7 Sieve Reject Sweep. Any manual action pauses autopilot for that slot/actuator for the configured pause window.
- **Emergency Stop:** Available in the top bar and Autopilot console; immediately disables all actuators and automation until cleared.
- **Age-Gated Harvest Lock (\`/batches/:id\`):** A curing drawer unlocks ONLY when all 5 gates pass: >=85% fullness pre-lock, >=21 days curing, >=90% AI maturity estimate, **Operator Physical Inspection PASSED**, and **Operator Digital Approval**. Autopilot never approves harvests.
- **Autopilot & Bring-up (\`/autopilot\`, \`/bringup\`):** Confirm Assist recommendations, review automated moisture recheck results, and execute hardware commissioning checks.`,
  },
  {
    id: 'buyer',
    title: '5. Buyer Guide',
    roles: ['buyer', 'society_admin', 'platform_admin'],
    screenshotKey: 'marketplace',
    summary: 'Browse inspected, operator-approved compost lots, verify public QR batch passports, and track orders.',
    bodyMarkdown: `As a **Buyer**, you access the **Verified Circular Marketplace (\`/marketplace\`)**:
- **Verified Lots Only:** Only batches that passed physical inspection, operator approval, and harvesting can appear as active listings.
- **Public QR Batch Passport (\`/public/batch/:batchId\`):** Click **Verify Batch QR** on any listing to inspect thermal sanitization curves (peak >=55 C), curing age, and audit events without extra login.
- **Orders:** Place orders with delivery address and track progression (\`PLACED -> CONFIRMED -> DISPATCHED -> DELIVERED\`).`,
  },
  {
    id: 'platform_admin',
    title: '6. Platform Admin Guide',
    roles: ['platform_admin'],
    screenshotKey: 'admin',
    summary: 'Manage multiple societies, onboard new societies/units, review daily/weekly digests, and trigger global E-Stop.',
    bodyMarkdown: `As **Platform Admin**, your command center is **Multi-Society Overview (\`/admin\`)**:
- **Onboarding Wizard:** Provision a new housing society, settings, composting unit, 7 slots, 7 curing drawers, Autopilot config, and initial Society Admin account in one step.
- **Automated Digests & Reports:** Generate and inspect cross-society Daily Health Digests (stale device alerts, open alerts) and Weekly Impact Reports.
- **Global Controls:** Toggle platform-wide Autopilot, engage Global Emergency Stop across all societies, and reset passwords for any user.`,
  },
  {
    id: 'hardware_bringup',
    title: '7. Hardware Connection, Wiring & Local Hardware Mode',
    roles: ['operator', 'society_admin', 'platform_admin'],
    screenshotKey: 'bringup',
    summary: 'Wire ESP32-S3 (DS18B20 1-Wire + CD74HC4067 mux on ADC1), provision via captive portal, and run Local Hardware Mode.',
    bodyMarkdown: `Follow **Hardware Bring-up (\`/bringup\`)** and \`firmware/README.md\` to connect a physical ESP32-S3:
- **Corrected Sensor Wiring:** Waterproof **DS18B20** probes share a digital **1-Wire bus on GPIO15** with a 4.7k ohm pull-up to 3.3V (addressed by 64-bit ROM address, NOT on the analog mux). The **CD74HC4067** 16-channel analog mux reads 7 capacitive moisture sensors (C0-C6) onto **ADC1 GPIO1**. ACS712 motor current uses **ADC1 GPIO2** (ADC2 pins conflict with Wi-Fi).
- **Avoid Pin Conflicts:** Do not use strapping pins (GPIO0, 3, 45, 46) or octal flash/PSRAM pins (GPIO26-37).
- **Wi-Fi Captive Portal:** On first boot (or hold GPIO9 LOW for 3s), connect to AP \`CompostIQ-Setup\` -> \`http://192.168.4.1\` and enter Wi-Fi credentials, Server URL, Unit ID, and your one-time \`X-Device-Key\`.
- **Local Hardware Mode:** Run the server locally (bound to \`0.0.0.0:3001\`). Use the LAN IP banner shown on \`/iot\` (e.g. \`http://192.168.1.50:3001\`) as the Server Base URL in the ESP32 portal, and allow port 3001 through your laptop firewall.
- **Simulator Script:** Test the exact ESP32 HTTP protocol without hardware using \`npm run sim:device\`.`,
  },
  {
    id: 'troubleshooting',
    title: '8. Troubleshooting',
    roles: 'all',
    summary: 'Resolve door/motor interlocks, DS18B20 -127 C faults, stale devices, and Wi-Fi connection issues.',
    bodyMarkdown: `- **Actuator Blocked (\`DOOR_OPEN\`):** Service door magnetic reed switch (GPIO18) reads HIGH. Close and latch the door.
- **Motor Auto-Reversed (\`MOTOR_OVERCURRENT\`):** ACS712 detected >4.5 A. Engage E-Stop or open door, clear hard shells/obstructions, then clear faults.
- **DS18B20 reads \`-127.0 C\` (\`SENSOR_FAULT\`):** Probe disconnected or missing 4.7k ohm pull-up on GPIO15. Moisture dosing is automatically locked until readings stabilize.
- **ESP32 Offline / Stale Device:** Verify laptop LAN IP in \`/iot\`, ensure ESP32 and laptop share the same 2.4 GHz Wi-Fi subnet, and check firewall rules on port 3001. Buffered readings replay automatically from LittleFS on reconnect.`,
  },
  {
    id: 'faq',
    title: '9. Frequently Asked Questions (FAQ)',
    roles: 'all',
    summary: 'Answers on Autopilot limits, Simulated vs. Real data, and harvest approvals.',
    bodyMarkdown: `- **Can Autopilot approve or unlock a compost harvest?** No. By non-negotiable design, harvest requires human physical inspection and digital approval.
- **What happens to the simulator when real hardware connects?** Only slots receiving valid \`POST /api/readings\` payloads switch to **Real device** and pause simulation; remaining slots stay **Simulated**.
- **Where are device API keys stored?** Only SHA-256 hashes are stored in SQLite (\`device_keys\`). Plaintext keys are shown once at provisioning/rotation.`,
  },
  {
    id: 'glossary',
    title: '10. Glossary',
    roles: 'all',
    summary: 'Key terms used across CompostIQ Virtual Twin and hardware firmware.',
    bodyMarkdown: `- **2x4 Sliding Puzzle / NULL Space:** 7 active day compartments + 1 empty \`NULL\` indexing space enabling daily 24h tray rotation via X-Y linear actuators.
- **85% Pre-Lock:** Stops additional sifted compost from dropping into a curing drawer once it reaches 85% capacity so curing age tracks cleanly.
- **Thermophilic Sanitization:** Reaching >=55 C in active composting to sanitize pathogens and weed seeds.
- **MOISTURE_RECHECK:** Mandatory sensor read logged after every water spray, dry-leaf dose, or stir to verify moisture moved toward the optimal 42-65% band.`,
  },
];

export function getGuideSectionsForRole(role: UserRole): GuideSection[] {
  return GUIDE_SECTIONS.filter((s) => s.roles === 'all' || s.roles.includes(role));
}

export function searchGuideSections(query: string, role: UserRole, limit = 3): GuideSection[] {
  const allowed = getGuideSectionsForRole(role);
  const tokens = query
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((t) => t.length >= 3);
  if (tokens.length === 0) return allowed.slice(0, limit);

  const scored = allowed
    .map((sec) => {
      const hay = `${sec.title} ${sec.summary} ${sec.bodyMarkdown}`.toLowerCase();
      let score = 0;
      for (const tok of tokens) {
        if (hay.includes(tok)) score += 1;
      }
      return { sec, score };
    })
    .sort((a, b) => b.score - a.score);

  return scored.slice(0, limit).map((s) => s.sec);
}
