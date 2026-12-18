import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { createDatabase } from '../src/db/database.js';
import { seedDatabase } from '../src/db/seed.js';
import { createApp } from '../src/app.js';
import { resetRateLimits } from '../src/auth/rbac.js';
import { queueDeviceCommand, runTelemetryRetention, sweepTimedOutDeviceCommands } from '../src/domain/hardware.js';

let server: http.Server;
let baseUrl = '';
const db = createDatabase(':memory:');

async function reqJson(
  path: string,
  opts: { method?: string; cookie?: string; headers?: Record<string, string>; body?: unknown } = {}
) {
  const headers: Record<string, string> = { ...(opts.headers ?? {}) };
  if (opts.cookie) headers.Cookie = opts.cookie;
  if (opts.body !== undefined) headers['Content-Type'] = 'application/json';
  const res = await fetch(`${baseUrl}${path}`, {
    method: opts.method ?? 'GET',
    headers,
    body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined,
  });
  const text = await res.text();
  return { status: res.status, data: text ? (JSON.parse(text) as Record<string, unknown>) : {} };
}

async function loginCookie(email: string): Promise<string> {
  resetRateLimits();
  const res = await fetch(`${baseUrl}/api/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email, password: 'compostiq2026' }),
  });
  const cookie = res.headers.get('set-cookie')?.match(/ciq_session=([^;]+)/)?.[1];
  assert.ok(cookie);
  return `ciq_session=${cookie}`;
}

describe('Phase 3: Device Keys, Batch Ingestion, Command Lifecycle, Remote Config & Retention', () => {
  before(async () => {
    process.env.DEMO_MODE = 'true';
    seedDatabase(db);
    const app = createApp(db);
    await new Promise<void>((resolve) => {
      server = app.listen(0, () => {
        const addr = server.address();
        if (addr && typeof addr === 'object') baseUrl = `http://127.0.0.1:${addr.port}`;
        resolve();
      });
    });
  });

  after(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    db.close();
  });

  it('provisions hashed device keys shown ONCE, rotates, revokes, and blocks invalid keys', async () => {
    const adminCookie = await loginCookie('admin@shantiniketan.in');

    const created = await reqJson('/api/devices/CIQ-UNIT-01/keys', {
      method: 'POST',
      cookie: adminCookie,
      body: { label: 'Field ESP32 Test' },
    });
    assert.equal(created.status, 201);
    const plaintext = created.data.plaintextKey as string;
    const keyMeta = created.data.key as { id: string; keyPrefix: string };
    assert.ok(plaintext.startsWith('ciq_'));

    // DB stores only SHA-256 hash, never plaintext
    const dbRow = db.prepare('SELECT key_hash FROM device_keys WHERE id = ?').get(keyMeta.id) as { key_hash: string };
    assert.notEqual(dbRow.key_hash, plaintext);
    assert.equal(dbRow.key_hash.length, 64);

    // GET /keys never reveals plaintext
    const listed = await reqJson('/api/devices/CIQ-UNIT-01/keys', { cookie: adminCookie });
    assert.equal(listed.status, 200);
    assert.equal(JSON.stringify(listed.data).includes(plaintext), false);

    // Key authenticates heartbeat
    const hb = await reqJson('/api/devices/CIQ-UNIT-01/heartbeat', {
      method: 'POST',
      headers: { 'X-Device-Key': plaintext },
      body: { firmwareVersion: '2.0.0-s3', wifiRssi: -55, doorOpen: false },
    });
    assert.equal(hb.status, 200);
    assert.equal(hb.data.ok, true);

    // Rotate key -> old key stops working, new key works
    const rotated = await reqJson(`/api/devices/CIQ-UNIT-01/keys/${keyMeta.id}/rotate`, {
      method: 'POST',
      cookie: adminCookie,
    });
    assert.equal(rotated.status, 201);
    const rotatedKey = rotated.data.plaintextKey as string;
    const rotatedId = (rotated.data.key as { id: string }).id;

    const oldAttempt = await reqJson('/api/devices/CIQ-UNIT-01/heartbeat', {
      method: 'POST',
      headers: { 'X-Device-Key': plaintext },
      body: {},
    });
    assert.equal(oldAttempt.status, 401);

    const newAttempt = await reqJson('/api/devices/CIQ-UNIT-01/heartbeat', {
      method: 'POST',
      headers: { 'X-Device-Key': rotatedKey },
      body: {},
    });
    assert.equal(newAttempt.status, 200);

    // Revoke rotated key
    const revoked = await reqJson(`/api/devices/CIQ-UNIT-01/keys/${rotatedId}/revoke`, {
      method: 'POST',
      cookie: adminCookie,
    });
    assert.equal(revoked.status, 200);

    const afterRevoke = await reqJson('/api/devices/CIQ-UNIT-01/heartbeat', {
      method: 'POST',
      headers: { 'X-Device-Key': rotatedKey },
      body: {},
    });
    assert.equal(afterRevoke.status, 401);
  });

  it('ingests batch offline-buffer replay, flags sensor faults, and downloads remote config', async () => {
    const adminCookie = await loginCookie('admin@shantiniketan.in');
    await reqJson('/api/units/CIQ-UNIT-01/device-config', {
      method: 'PUT',
      cookie: adminCookie,
      body: {
        hx711ScaleFactor: 2310,
        ds18b20Addresses: { '1': '28FF641E8216047A', '2': '28FF641E8216047B' },
      },
    });

    const devCfg = await reqJson('/api/devices/CIQ-UNIT-01/config', {
      headers: { 'X-Device-Key': 'ciq-dev-shanti-01' },
    });
    assert.equal(devCfg.status, 200);
    assert.equal((devCfg.data.calibration as { hx711ScaleFactor: number }).hx711ScaleFactor, 2310);
    assert.equal((devCfg.data.ds18b20Addresses as Record<string, string>)['1'], '28FF641E8216047A');

    const t1 = new Date(Date.now() - 120_000).toISOString();
    const t2 = new Date(Date.now() - 30_000).toISOString();
    const batchIngest = await reqJson('/api/readings', {
      method: 'POST',
      headers: { 'X-Device-Key': 'ciq-dev-shanti-01' },
      body: {
        readings: [
          { slot_number: 3, temperature_c: 55.2, moisture_pct: 51.0, recorded_at: t1 },
          { slot_number: 3, temperature_c: 57.8, moisture_pct: 50.4, recorded_at: t2 },
          { slot_number: 4, temperature_c: -127.0, moisture_pct: 50.0, recorded_at: t2 },
        ],
      },
    });
    assert.equal(batchIngest.status, 201);
    assert.equal(batchIngest.data.count, 3);

    const slot3 = db
      .prepare("SELECT temp_c, source FROM slots WHERE unit_id = 'CIQ-UNIT-01' AND slot_number = 3")
      .get() as { temp_c: number; source: string };
    assert.equal(slot3.source, 'real_device');
    assert.equal(slot3.temp_c, 57.8);

    const slot4 = db
      .prepare("SELECT fault_code FROM slots WHERE unit_id = 'CIQ-UNIT-01' AND slot_number = 4")
      .get() as { fault_code: string };
    assert.equal(slot4.fault_code, 'SENSOR_FAULT');
  });

  it('executes full device command lifecycle (queued -> delivered -> acked -> executed / failed / timed_out)', async () => {
    const opCookie = await loginCookie('ramesh@shantiniketan.in');
    // Slot 3 is now real_device -> actuator command queues for ESP32 polling (202)
    const queuedRes = await reqJson('/api/units/CIQ-UNIT-01/actuators', {
      method: 'POST',
      cookie: opCookie,
      body: { slotNumber: 3, type: 'STIR', durationSec: 25 },
    });
    assert.equal(queuedRes.status, 202);
    const cmdId = queuedRes.data.commandId as string;
    assert.ok(cmdId);

    // ESP32 polls commands -> transitions to delivered
    const polled = await reqJson('/api/devices/CIQ-UNIT-01/commands', {
      headers: { 'X-Device-Key': 'ciq-dev-shanti-01' },
    });
    assert.equal(polled.status, 200);
    const cmds = polled.data.commands as Array<{ id: string; status: string }>;
    assert.ok(cmds.some((c) => c.id === cmdId && c.status === 'delivered'));

    // Ack -> acked -> executed
    const ack1 = await reqJson(`/api/devices/CIQ-UNIT-01/commands/${cmdId}/ack`, {
      method: 'POST',
      headers: { 'X-Device-Key': 'ciq-dev-shanti-01' },
      body: { status: 'acked' },
    });
    assert.equal(ack1.status, 200);
    assert.equal((ack1.data.command as { status: string }).status, 'acked');

    const ack2 = await reqJson(`/api/devices/CIQ-UNIT-01/commands/${cmdId}/ack`, {
      method: 'POST',
      headers: { 'X-Device-Key': 'ciq-dev-shanti-01' },
      body: { status: 'executed', result: { currentA: 1.9 } },
    });
    assert.equal(ack2.status, 200);
    assert.equal((ack2.data.command as { status: string }).status, 'executed');

    // Timeout sweeper marks expired commands as timed_out
    const expiredCmd = queueDeviceCommand(db, {
      unitId: 'CIQ-UNIT-01',
      slotNumber: 3,
      commandType: 'NEEM_MIST',
      payload: { durationSec: 5 },
      requestedBy: 'Test',
      requestedRole: 'operator',
      automated: false,
      ttlSeconds: -10,
    });
    const swept = sweepTimedOutDeviceCommands(db);
    assert.ok(swept >= 1);
    const row = db.prepare('SELECT status FROM device_commands WHERE id = ?').get(expiredCmd.id) as { status: string };
    assert.equal(row.status, 'timed_out');
  });

  it('rolls up raw telemetry older than 7 days into hourly averages and deletes raw rows', () => {
    const oldIso = new Date(Date.now() - 10 * 24 * 3600 * 1000).toISOString();
    db.prepare(`
      INSERT INTO sensor_readings (unit_id, slot_number, batch_id, temp_c, moisture_pct, weight_kg, motor_current_a, source, recorded_at)
      VALUES ('CIQ-UNIT-01', 1, NULL, 50.0, 52.0, 4.0, 1.7, 'simulated', ?),
             ('CIQ-UNIT-01', 1, NULL, 54.0, 56.0, 4.0, 1.7, 'simulated', ?)
    `).run(oldIso, oldIso);

    const beforeOld = (
      db.prepare('SELECT COUNT(*) as cnt FROM sensor_readings WHERE recorded_at = ?').get(oldIso) as { cnt: number }
    ).cnt;
    assert.ok(beforeOld >= 2);

    const res = runTelemetryRetention(db);
    assert.ok(res.rolledUp >= 1);
    assert.ok(res.deleted >= 2);

    const afterOld = (
      db.prepare('SELECT COUNT(*) as cnt FROM sensor_readings WHERE recorded_at = ?').get(oldIso) as { cnt: number }
    ).cnt;
    assert.equal(afterOld, 0);

    const hourly = db
      .prepare("SELECT * FROM sensor_readings_hourly WHERE unit_id = 'CIQ-UNIT-01' AND slot_number = 1")
      .all();
    assert.ok(hourly.length >= 1);
  });
});
