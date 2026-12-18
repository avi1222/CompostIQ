/**
 * CompostIQ Real-Protocol ESP32-S3 Device Simulator
 * Speaks the exact ESP32 HTTP protocol:
 *   - GET  /api/devices/:unitId/config
 *   - POST /api/devices/:unitId/heartbeat
 *   - POST /api/readings (single and batch)
 *   - GET  /api/devices/:unitId/commands
 *   - POST /api/devices/:unitId/commands/:cid/ack
 *
 * Usage:
 *   DEVICE_KEY=ciq-dev-shanti-01 UNIT_ID=CIQ-UNIT-01 SERVER_URL=http://127.0.0.1:3001 npm run sim:device
 *   Add --once to run one full cycle and exit (for smoke tests).
 */

const SERVER_URL = process.env.SERVER_URL || 'http://127.0.0.1:3001';
const UNIT_ID = process.env.UNIT_ID || 'CIQ-UNIT-01';
const DEVICE_KEY = process.env.DEVICE_KEY || 'ciq-dev-shanti-01';
const SLOTS = (process.env.SLOTS || '2,3')
  .split(',')
  .map((s) => Number(s.trim()))
  .filter((n) => n >= 1 && n <= 7);
const ONCE = process.argv.includes('--once');

async function req(path: string, init: RequestInit = {}) {
  const res = await fetch(`${SERVER_URL}${path}`, {
    ...init,
    headers: {
      'Content-Type': 'application/json',
      'X-Device-Key': DEVICE_KEY,
      ...(init.headers || {}),
    },
  });
  const text = await res.text();
  if (!res.ok) {
    throw new Error(`${init.method || 'GET'} ${path} -> HTTP ${res.status}: ${text}`);
  }
  return text ? JSON.parse(text) : {};
}

async function runCycle() {
  const cfg = await req(`/api/devices/${UNIT_ID}/config`);
  console.log(`[sim:device] Config synced for ${cfg.unitId} (emergencyStop=${cfg.emergencyStop})`);

  const hb = await req(`/api/devices/${UNIT_ID}/heartbeat`, {
    method: 'POST',
    body: JSON.stringify({
      firmwareVersion: '2.0.0-s3-sim',
      wifiRssi: -52,
      freeHeap: 215000,
      uptimeSec: Math.round(process.uptime()),
      doorOpen: false,
    }),
  });
  console.log(`[sim:device] Heartbeat OK at ${hb.lastHeartbeatAt}`);

  const readings = SLOTS.map((slot) => ({
    slot_number: slot,
    temperature_c: Number((56 + Math.random() * 4).toFixed(1)),
    moisture_pct: Number((50 + Math.random() * 4).toFixed(1)),
    weight_kg: Number((5.2 + Math.random() * 0.8).toFixed(2)),
    motor_current_a: 1.7,
    door_open: false,
    recorded_at: new Date().toISOString(),
  }));

  const ingest = await req('/api/readings', {
    method: 'POST',
    body: JSON.stringify({ readings }),
  });
  console.log(`[sim:device] Batch posted ${ingest.count} reading(s) -> source=${ingest.source}`);

  const cmdRes = (await req(`/api/devices/${UNIT_ID}/commands`)) as {
    commands: Array<{ id: string; commandType: string; slotNumber: number }>;
  };
  for (const cmd of cmdRes.commands) {
    console.log(`[sim:device] Polling received command ${cmd.id} (${cmd.commandType} Slot ${cmd.slotNumber})`);
    await req(`/api/devices/${UNIT_ID}/commands/${cmd.id}/ack`, {
      method: 'POST',
      body: JSON.stringify({ status: 'acked' }),
    });
    await req(`/api/devices/${UNIT_ID}/commands/${cmd.id}/ack`, {
      method: 'POST',
      body: JSON.stringify({ status: 'executed', result: { simulatedBy: 'sim:device' } }),
    });
    console.log(`[sim:device] Command ${cmd.id} -> executed`);
  }
}

async function main() {
  console.log(`[sim:device] Connecting to ${SERVER_URL} as ${UNIT_ID} (slots: ${SLOTS.join(',')})`);
  await runCycle();
  if (ONCE) return;
  setInterval(() => {
    runCycle().catch((err) => console.error('[sim:device error]', err.message));
  }, 15000);
}

main().catch((err) => {
  console.error('[sim:device fatal]', err);
  process.exit(1);
});
