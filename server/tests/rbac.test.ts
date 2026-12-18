import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { createDatabase } from '../src/db/database.js';
import { seedDatabase } from '../src/db/seed.js';
import { createApp } from '../src/app.js';

let server: http.Server;
let baseUrl = '';
const db = createDatabase(':memory:');

async function reqJson(
  path: string,
  opts: { method?: string; token?: string; headers?: Record<string, string>; body?: unknown } = {}
) {
  const headers: Record<string, string> = { ...(opts.headers ?? {}) };
  if (opts.token) headers.Authorization = `Bearer ${opts.token}`;
  if (opts.body !== undefined) headers['Content-Type'] = 'application/json';

  const res = await fetch(`${baseUrl}${path}`, {
    method: opts.method ?? 'GET',
    headers,
    body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined,
  });
  const data = (await res.json()) as Record<string, unknown>;
  return { status: res.status, data };
}

async function loginRole(role: string) {
  const res = await reqJson('/api/auth/demo-login', {
    method: 'POST',
    body: { role },
  });
  assert.equal(res.status, 200);
  return res.data.token as string;
}

describe('Server-Side RBAC, Real Device Readings & Moisture Recheck', () => {
  before(async () => {
    seedDatabase(db);
    const app = createApp(db);
    await new Promise<void>((resolve) => {
      server = app.listen(0, () => {
        const addr = server.address();
        if (addr && typeof addr === 'object') {
          baseUrl = `http://127.0.0.1:${addr.port}`;
        }
        resolve();
      });
    });
  });

  after(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    db.close();
  });

  it('rejects unauthenticated access to protected endpoints but allows public batch QR', async () => {
    const priv = await reqJson('/api/units/CIQ-UNIT-01/state');
    assert.equal(priv.status, 401);

    const pub = await reqJson('/api/public/batches/CIQ-261110-D1');
    assert.equal(pub.status, 200);
    assert.equal((pub.data.batch as { id: string }).id, 'CIQ-261110-D1');
  });

  it('enforces role boundaries across Resident, Buyer, Operator, Society Admin, and Platform Admin', async () => {
    const residentToken = await loginRole('resident');
    const buyerToken = await loginRole('buyer');
    const operatorToken = await loginRole('operator');
    const adminToken = await loginRole('society_admin');
    const platformToken = await loginRole('platform_admin');

    // Resident cannot trigger actuators or view platform admin
    const resAct = await reqJson('/api/units/CIQ-UNIT-01/actuators', {
      method: 'POST',
      token: residentToken,
      body: { slotNumber: 2, type: 'STIR', durationSec: 20 },
    });
    assert.equal(resAct.status, 403);

    // Buyer cannot access internal society twin or batches
    const buyerUnit = await reqJson('/api/units/CIQ-UNIT-01/state', { token: buyerToken });
    assert.equal(buyerUnit.status, 403);

    const buyerListings = await reqJson('/api/marketplace/listings', { token: buyerToken });
    assert.equal(buyerListings.status, 200);

    // Society Admin cannot view cross-society Unit 2 or Platform Admin overview
    const crossUnit = await reqJson('/api/units/CIQ-UNIT-02/state', { token: adminToken });
    assert.equal(crossUnit.status, 403);

    const nonPlatform = await reqJson('/api/admin/societies', { token: adminToken });
    assert.equal(nonPlatform.status, 403);

    // Operator cannot edit settings
    const opSettings = await reqJson('/api/settings', {
      method: 'PUT',
      token: operatorToken,
      body: { prelock_fill_pct: 80 },
    });
    assert.equal(opSettings.status, 403);

    // Platform Admin can inspect both societies
    const plat = await reqJson('/api/admin/societies', { token: platformToken });
    assert.equal(plat.status, 200);
    assert.equal((plat.data.societies as unknown[]).length, 2);
  });

  it('automatically logs MOISTURE_RECHECK after dry-leaf dosing', async () => {
    const operatorToken = await loginRole('operator');
    const act = await reqJson('/api/units/CIQ-UNIT-01/actuators', {
      method: 'POST',
      token: operatorToken,
      body: { slotNumber: 4, type: 'DRY_LEAF_DOSE', durationSec: 8, amount: 200 },
    });
    assert.equal(act.status, 200);
    assert.ok(typeof act.data.afterMoisturePct === 'number');

    const ev = db
      .prepare("SELECT * FROM processing_events WHERE unit_id = 'CIQ-UNIT-01' AND slot_number = 4 AND event_type = 'MOISTURE_RECHECK' ORDER BY id DESC LIMIT 1")
      .get() as { event_type: string; status: string } | undefined;
    assert.ok(ev);
    assert.equal(ev.status, 'EXECUTED');
  });

  it('authenticates ESP32 POST /api/readings by device key and pauses simulator for that slot', async () => {
    const bad = await reqJson('/api/readings', {
      method: 'POST',
      headers: { 'X-Device-Key': 'wrong-key' },
      body: { slot_number: 2, temperature_c: 59.1, moisture_pct: 51.0 },
    });
    assert.equal(bad.status, 401);

    const ok = await reqJson('/api/readings', {
      method: 'POST',
      headers: { 'X-Device-Key': 'ciq-dev-shanti-01' },
      body: { slot_number: 2, temperature_c: 59.1, moisture_pct: 51.0, weight_kg: 6.1 },
    });
    assert.equal(ok.status, 201);
    assert.equal(ok.data.source, 'real_device');

    const adminToken = await loginRole('society_admin');
    const state = await reqJson('/api/units/CIQ-UNIT-01/state', { token: adminToken });
    const slots = state.data.slots as Array<{
      slot_number: number;
      source: string;
      realOverrideActive: boolean;
      temp_c: number;
    }>;
    const slot2 = slots.find((s) => s.slot_number === 2)!;
    assert.equal(slot2.source, 'real_device');
    assert.equal(slot2.realOverrideActive, true);
    assert.equal(slot2.temp_c, 59.1);
  });
});
