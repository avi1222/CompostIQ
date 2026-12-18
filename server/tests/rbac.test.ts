import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { createDatabase } from '../src/db/database.js';
import { seedDatabase } from '../src/db/seed.js';
import { createApp } from '../src/app.js';
import { resetRateLimits } from '../src/auth/rbac.js';

let server: http.Server;
let baseUrl = '';
const db = createDatabase(':memory:');

async function reqJson(
  path: string,
  opts: {
    method?: string;
    token?: string;
    cookie?: string;
    headers?: Record<string, string>;
    body?: unknown;
  } = {}
) {
  const headers: Record<string, string> = { ...(opts.headers ?? {}) };
  if (opts.token) headers.Authorization = `Bearer ${opts.token}`;
  if (opts.cookie) headers.Cookie = opts.cookie;
  if (opts.body !== undefined) headers['Content-Type'] = 'application/json';

  const res = await fetch(`${baseUrl}${path}`, {
    method: opts.method ?? 'GET',
    headers,
    body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined,
  });
  const text = await res.text();
  let data: Record<string, unknown> = {};
  try {
    data = text ? (JSON.parse(text) as Record<string, unknown>) : {};
  } catch {
    data = { raw: text };
  }
  const setCookie = res.headers.get('set-cookie') ?? '';
  return { status: res.status, data, setCookie, headers: res.headers };
}

async function loginCookie(email: string, password = 'compostiq2026'): Promise<string> {
  resetRateLimits();
  const res = await reqJson('/api/auth/login', {
    method: 'POST',
    body: { email, password },
  });
  assert.equal(res.status, 200);
  const match = res.setCookie.match(/ciq_session=([^;]+)/);
  assert.ok(match, 'Expected httpOnly ciq_session cookie');
  assert.match(res.setCookie, /HttpOnly/i);
  assert.match(res.setCookie, /SameSite=Lax/i);
  return `ciq_session=${match[1]}`;
}

describe('Phase 1: Cookie Auth, RBAC Matrix, Password Management & Real Device Ingestion', () => {
  before(async () => {
    process.env.DEMO_MODE = 'true';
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

  it('stores bcrypt password hashes and authenticates via httpOnly SameSite cookies + logout', async () => {
    const userRow = db
      .prepare("SELECT password_hash FROM users WHERE email = 'sharma302@shantiniketan.in'")
      .get() as { password_hash: string };
    assert.ok(userRow.password_hash.startsWith('$2'), 'Expected bcrypt hash');

    const cookie = await loginCookie('sharma302@shantiniketan.in');
    const me = await reqJson('/api/auth/me', { cookie });
    assert.equal(me.status, 200);
    assert.equal((me.data.user as { role: string }).role, 'resident');

    const logout = await reqJson('/api/auth/logout', { method: 'POST', cookie });
    assert.equal(logout.status, 200);
    assert.match(logout.setCookie, /ciq_session=;/);
  });

  it('rejects unauthenticated access to protected endpoints but allows public QR & config', async () => {
    const priv = await reqJson('/api/units/CIQ-UNIT-01/state');
    assert.equal(priv.status, 401);

    const cfg = await reqJson('/api/config/public');
    assert.equal(cfg.status, 200);
    assert.equal(cfg.data.demoMode, true);

    const pub = await reqJson('/api/public/batches/CIQ-261110-D1');
    assert.equal(pub.status, 200);
    assert.equal((pub.data.batch as { id: string }).id, 'CIQ-261110-D1');
  });

  it('passes complete Role x Route x API-verb RBAC test matrix & strips device_key', async () => {
    const cookies = {
      anon: '',
      resident: await loginCookie('sharma302@shantiniketan.in'),
      operator: await loginCookie('ramesh@shantiniketan.in'),
      society_admin: await loginCookie('admin@shantiniketan.in'),
      buyer: await loginCookie('aarav@greenroots.in'),
      platform_admin: await loginCookie('platform@compostiq.io'),
    };

    type RoleKey = keyof typeof cookies;
    const matrix: Array<{
      method: string;
      path: string;
      body?: unknown;
      allowed: RoleKey[];
    }> = [
      { method: 'GET', path: '/api/units/CIQ-UNIT-01/state', allowed: ['resident', 'operator', 'society_admin', 'platform_admin'] },
      { method: 'GET', path: '/api/units/CIQ-UNIT-02/state', allowed: ['platform_admin'] }, // cross-society blocked
      {
        method: 'POST',
        path: '/api/units/CIQ-UNIT-01/intake',
        body: {
          residentName: 'Mrs. Sharma',
          flatNumber: 'Flat 302',
          wing: 'Wing B',
          authMethod: 'RFID',
          wasteStream: 'dry',
          wasteType: 'Paper',
          weightKg: 0.5,
        },
        allowed: ['resident', 'operator', 'society_admin', 'platform_admin'],
      },
      {
        method: 'POST',
        path: '/api/units/CIQ-UNIT-01/actuators',
        body: { slotNumber: 2, type: 'SWEEP_REJECTS' },
        allowed: ['operator', 'society_admin', 'platform_admin'],
      },
      { method: 'POST', path: '/api/units/CIQ-UNIT-01/door', allowed: ['operator', 'society_admin', 'platform_admin'] },
      { method: 'POST', path: '/api/units/CIQ-UNIT-01/shift', allowed: ['operator', 'society_admin', 'platform_admin'] },
      { method: 'GET', path: '/api/readings', allowed: ['operator', 'society_admin', 'platform_admin'] },
      { method: 'GET', path: '/api/batches', allowed: ['resident', 'operator', 'society_admin', 'platform_admin'] },
      { method: 'GET', path: '/api/inventory', allowed: ['operator', 'society_admin', 'platform_admin'] },
      { method: 'GET', path: '/api/marketplace/listings', allowed: ['buyer', 'operator', 'society_admin', 'platform_admin'] },
      { method: 'GET', path: '/api/marketplace/recommendations?lotId=LOT-NONE', allowed: ['operator', 'society_admin', 'platform_admin'] },
      { method: 'GET', path: '/api/orders', allowed: ['buyer', 'operator', 'society_admin', 'platform_admin'] },
      { method: 'GET', path: '/api/impact', allowed: ['resident', 'operator', 'society_admin', 'platform_admin'] },
      { method: 'GET', path: '/api/settings', allowed: ['operator', 'society_admin', 'platform_admin'] },
      { method: 'PUT', path: '/api/settings', body: { societyId: 'soc-shanti', prelock_fill_pct: 85 }, allowed: ['society_admin', 'platform_admin'] },
      { method: 'GET', path: '/api/admin/users', allowed: ['society_admin', 'platform_admin'] },
      { method: 'GET', path: '/api/admin/societies', allowed: ['platform_admin'] },
    ];

    const roles: RoleKey[] = ['anon', 'resident', 'operator', 'society_admin', 'buyer', 'platform_admin'];

    for (const row of matrix) {
      for (const role of roles) {
        const res = await reqJson(row.path, {
          method: row.method,
          cookie: cookies[role] || undefined,
          body: row.body,
        });
        if (role === 'anon') {
          assert.equal(res.status, 401, `${row.method} ${row.path} for anon should be 401, got ${res.status}`);
        } else if (row.allowed.includes(role)) {
          assert.ok(
            res.status >= 200 && res.status < 300,
            `${row.method} ${row.path} for ${role} should be 2xx, got ${res.status}: ${JSON.stringify(res.data)}`
          );
        } else {
          assert.equal(res.status, 403, `${row.method} ${row.path} for ${role} should be 403, got ${res.status}`);
        }
      }
    }

    // Verify device_key is never leaked in unit state or admin societies
    const unitState = await reqJson('/api/units/CIQ-UNIT-01/state', { cookie: cookies.society_admin });
    assert.equal((unitState.data.unit as Record<string, unknown>).device_key, undefined);
    const adminSoc = await reqJson('/api/admin/societies', { cookie: cookies.platform_admin });
    const firstUnit = ((adminSoc.data.societies as Array<{ units: Array<Record<string, unknown>> }>)[0]).units[0];
    assert.equal(firstUnit.deviceKey, undefined);
    assert.equal(firstUnit.device_key, undefined);

    // Ensure door is closed after odd number of toggles in matrix test
    db.prepare("UPDATE units SET door_open = 0 WHERE id = 'CIQ-UNIT-01'").run();
  });

  it('supports user password change and society-scoped admin password reset', async () => {
    const resCookie = await loginCookie('sharma302@shantiniketan.in');
    const badChange = await reqJson('/api/auth/change-password', {
      method: 'POST',
      cookie: resCookie,
      body: { currentPassword: 'wrong', newPassword: 'newpassword123' },
    });
    assert.equal(badChange.status, 401);

    const goodChange = await reqJson('/api/auth/change-password', {
      method: 'POST',
      cookie: resCookie,
      body: { currentPassword: 'compostiq2026', newPassword: 'newpassword123' },
    });
    assert.equal(goodChange.status, 200);

    const newCookie = await loginCookie('sharma302@shantiniketan.in', 'newpassword123');
    assert.ok(newCookie);

    // Society admin resets resident back, but cannot reset platform_admin
    const socAdminCookie = await loginCookie('admin@shantiniketan.in');
    const resetPlatform = await reqJson('/api/admin/users/usr-platform-admin/reset-password', {
      method: 'POST',
      cookie: socAdminCookie,
      body: { newPassword: 'compostiq2026' },
    });
    assert.equal(resetPlatform.status, 403);

    const resetResident = await reqJson('/api/admin/users/usr-resident-shanti/reset-password', {
      method: 'POST',
      cookie: socAdminCookie,
      body: { newPassword: 'compostiq2026' },
    });
    assert.equal(resetResident.status, 200);
  });

  it('rate-limits login attempts and disables demo endpoints when DEMO_MODE=false', async () => {
    resetRateLimits();
    let got429 = false;
    for (let i = 0; i < 18; i++) {
      const attempt = await reqJson('/api/auth/login', {
        method: 'POST',
        body: { email: 'sharma302@shantiniketan.in', password: 'wrong-password' },
      });
      if (attempt.status === 429) {
        got429 = true;
        break;
      }
    }
    assert.equal(got429, true, 'Expected 429 rate-limit response');
    resetRateLimits();

    process.env.DEMO_MODE = 'false';
    const pubCfg = await reqJson('/api/config/public');
    assert.equal(pubCfg.data.demoMode, false);

    const demoLogin = await reqJson('/api/auth/demo-login', {
      method: 'POST',
      body: { role: 'resident' },
    });
    assert.equal(demoLogin.status, 403);

    const opCookie = await loginCookie('ramesh@shantiniketan.in');
    const resetDemo = await reqJson('/api/simulation/control', {
      method: 'POST',
      cookie: opCookie,
      body: { unitId: 'CIQ-UNIT-01', action: 'RESET' },
    });
    assert.equal(resetDemo.status, 403);

    process.env.DEMO_MODE = 'true';
  });

  it('automatically logs MOISTURE_RECHECK after dry-leaf dosing', async () => {
    const operatorCookie = await loginCookie('ramesh@shantiniketan.in');
    const act = await reqJson('/api/units/CIQ-UNIT-01/actuators', {
      method: 'POST',
      cookie: operatorCookie,
      body: { slotNumber: 4, type: 'DRY_LEAF_DOSE', durationSec: 8, amount: 200 },
    });
    assert.equal(act.status, 200, `Expected 200, got ${act.status}: ${JSON.stringify(act.data)}`);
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

    const adminCookie = await loginCookie('admin@shantiniketan.in');
    const state = await reqJson('/api/units/CIQ-UNIT-01/state', { cookie: adminCookie });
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
