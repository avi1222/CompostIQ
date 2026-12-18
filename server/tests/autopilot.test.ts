import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { createDatabase } from '../src/db/database.js';
import { seedDatabase } from '../src/db/seed.js';
import { createApp } from '../src/app.js';
import { resetRateLimits } from '../src/auth/rbac.js';
import {
  confirmAutopilotRun,
  evaluateUnitAutopilot,
  updateUnitAutopilotConfig,
} from '../src/domain/autopilot.js';

let server: http.Server;
let baseUrl = '';
const db = createDatabase(':memory:');

async function reqJson(
  path: string,
  opts: { method?: string; cookie?: string; body?: unknown } = {}
) {
  const headers: Record<string, string> = {};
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

describe('Phase 2: Autopilot Rules, Safety Invariants, Emergency Stop & Marketplace Auto-Draft', () => {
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

  it('NEVER approves a harvest or unlocks a curing drawer in AUTO mode', () => {
    updateUnitAutopilotConfig(db, 'CIQ-UNIT-01', { mode: 'AUTO', enabled: true });

    // DRW-3 (CIQ-261124-D3) is 92% full and 23 days old, PENDING inspection & approval
    evaluateUnitAutopilot(db, 'CIQ-UNIT-01');

    const batch = db.prepare("SELECT * FROM batches WHERE id = 'CIQ-261124-D3'").get() as {
      inspection_status: string;
      operator_approved: number;
      stage: string;
    };
    const drawer = db
      .prepare("SELECT * FROM drawers WHERE unit_id = 'CIQ-UNIT-01' AND drawer_code = 'DRW-3'")
      .get() as {
      unlocked: number;
      pre_locked: number;
    };
    assert.equal(batch.inspection_status, 'PENDING');
    assert.equal(batch.operator_approved, 0);
    assert.equal(drawer.unlocked, 0);
    assert.equal(drawer.pre_locked, 1);

    const alert = db
      .prepare("SELECT * FROM alerts WHERE unit_id = 'CIQ-UNIT-01' AND batch_id = 'CIQ-261124-D3' AND code = 'DRAWER_READY_INSPECTION' AND resolved = 0")
      .get();
    assert.ok(alert);
  });

  it('Emergency Stop blocks both Autopilot and manual actuators until cleared', async () => {
    const opCookie = await loginCookie('ramesh@shantiniketan.in');
    const stopRes = await reqJson('/api/units/CIQ-UNIT-01/emergency-stop', {
      method: 'POST',
      cookie: opCookie,
      body: { active: true, reason: 'Safety inspection' },
    });
    assert.equal(stopRes.status, 200);

    // Manual actuator blocked
    const manualAct = await reqJson('/api/units/CIQ-UNIT-01/actuators', {
      method: 'POST',
      cookie: opCookie,
      body: { slotNumber: 2, type: 'STIR', durationSec: 20 },
    });
    assert.equal(manualAct.status, 409);
    assert.equal(manualAct.data.interlockCode, 'EMERGENCY_STOP');

    // Autopilot halted
    const autoRes = evaluateUnitAutopilot(db, 'CIQ-UNIT-01');
    assert.equal(autoRes.items[0]?.status, 'BLOCKED');

    // Clear Emergency Stop
    const clearRes = await reqJson('/api/units/CIQ-UNIT-01/emergency-stop', {
      method: 'POST',
      cookie: opCookie,
      body: { active: false },
    });
    assert.equal(clearRes.status, 200);
  });

  it('manual actuator action pauses Autopilot for that slot and actuator', async () => {
    updateUnitAutopilotConfig(db, 'CIQ-UNIT-01', { mode: 'AUTO', manualPauseMinutes: 30 });
    db.prepare("UPDATE slots SET moisture_pct = 30.0 WHERE unit_id = 'CIQ-UNIT-01' AND slot_number = 5").run();
    db.prepare("DELETE FROM processing_events WHERE unit_id = 'CIQ-UNIT-01' AND slot_number = 5").run();

    const opCookie = await loginCookie('ramesh@shantiniketan.in');
    const manualWater = await reqJson('/api/units/CIQ-UNIT-01/actuators', {
      method: 'POST',
      cookie: opCookie,
      body: { slotNumber: 5, type: 'WATER_SPRAY', durationSec: 12, amount: 120 },
    });
    assert.equal(manualWater.status, 200);

    // Force moisture low again; Autopilot must skip WATER_SPRAY on Slot 5 while paused
    db.prepare("UPDATE slots SET moisture_pct = 30.0 WHERE unit_id = 'CIQ-UNIT-01' AND slot_number = 5").run();
    const evalRes = evaluateUnitAutopilot(db, 'CIQ-UNIT-01');
    const waterItem = evalRes.items.find((i) => i.slotNumber === 5 && i.ruleId === 'moisture_control');
    assert.equal(waterItem, undefined);
  });

  it('ASSIST mode creates recommendations and Confirm executes through interlocks', () => {
    updateUnitAutopilotConfig(db, 'CIQ-UNIT-01', { mode: 'ASSIST' });
    db.prepare('DELETE FROM autopilot_pauses').run();
    db.prepare("DELETE FROM autopilot_runs WHERE unit_id = 'CIQ-UNIT-01'").run();
    db.prepare("DELETE FROM processing_events WHERE unit_id = 'CIQ-UNIT-01' AND slot_number = 6").run();
    db.prepare("UPDATE slots SET moisture_pct = 32.0, fault_code = 'NONE' WHERE unit_id = 'CIQ-UNIT-01' AND slot_number = 6").run();

    const evalRes = evaluateUnitAutopilot(db, 'CIQ-UNIT-01');
    const rec = evalRes.items.find((i) => i.slotNumber === 6 && i.ruleId === 'moisture_control');
    assert.ok(rec && rec.runId);
    assert.equal(rec.status, 'RECOMMENDED');

    const confirmed = confirmAutopilotRun(db, rec.runId!, 'Ramesh Bhai');
    assert.equal(confirmed.httpStatus, 200);
    assert.equal(confirmed.status, 'EXECUTED');

    const recheck = db
      .prepare("SELECT * FROM processing_events WHERE unit_id = 'CIQ-UNIT-01' AND slot_number = 6 AND event_type = 'MOISTURE_RECHECK' ORDER BY id DESC LIMIT 1")
      .get();
    assert.ok(recheck);
  });

  it('escalates alert when moisture correction fails to bring moisture into safe range', () => {
    updateUnitAutopilotConfig(db, 'CIQ-UNIT-01', { mode: 'AUTO' });
    db.prepare('DELETE FROM autopilot_pauses').run();
    db.prepare("DELETE FROM processing_events WHERE unit_id = 'CIQ-UNIT-01' AND slot_number = 3").run();
    // 95% extreme wet -> max 600g dry-leaf dose leaves moisture at 68% (>66%) -> not improved -> ESCALATED alert
    db.prepare("UPDATE slots SET moisture_pct = 95.0, fault_code = 'NONE' WHERE unit_id = 'CIQ-UNIT-01' AND slot_number = 3").run();

    const evalRes = evaluateUnitAutopilot(db, 'CIQ-UNIT-01');
    const moistRun = evalRes.items.find((i) => i.slotNumber === 3 && i.ruleId === 'moisture_control');
    assert.ok(moistRun);
    assert.equal(moistRun.status, 'ESCALATED');

    const escalatedAlert = db
      .prepare("SELECT * FROM alerts WHERE unit_id = 'CIQ-UNIT-01' AND slot_number = 3 AND code = 'MOISTURE_CORRECTION_FAILED' AND resolved = 0")
      .get();
    assert.ok(escalatedAlert);
  });

  it('auto-drafts a DRAFT marketplace listing after human harvest and hides it from buyers until published', async () => {
    const opCookie = await loginCookie('ramesh@shantiniketan.in');
    const buyerCookie = await loginCookie('aarav@greenroots.in');

    // Human inspects & approves DRW-3 (CIQ-261124-D3)
    const insp = await reqJson('/api/batches/CIQ-261124-D3/inspect', {
      method: 'POST',
      cookie: opCookie,
      body: {
        passed: true,
        color: 'Dark brown',
        odor: 'Earthy',
        texture: 'Crumbly',
        moistureFeel: '45%',
      },
    });
    assert.equal(insp.status, 200);

    const appr = await reqJson('/api/batches/CIQ-261124-D3/approve-harvest', {
      method: 'POST',
      cookie: opCookie,
    });
    assert.equal(appr.status, 200);

    const harv = await reqJson('/api/batches/CIQ-261124-D3/harvest', {
      method: 'POST',
      cookie: opCookie,
      body: { measuredWeightKg: 9.2 },
    });
    assert.equal(harv.status, 201);
    const autoDraft = harv.data.autoDraft as { listingId: string } | null;
    assert.ok(autoDraft && autoDraft.listingId);

    // Buyer cannot see DRAFT listing yet
    const buyerListBefore = await reqJson('/api/marketplace/listings', { cookie: buyerCookie });
    const buyerIdsBefore = (buyerListBefore.data.listings as Array<{ id: string }>).map((l) => l.id);
    assert.equal(buyerIdsBefore.includes(autoDraft.listingId), false);

    // Operator sees DRAFT and publishes it
    const opList = await reqJson('/api/marketplace/listings', { cookie: opCookie });
    const draft = (opList.data.listings as Array<{ id: string; status: string }>).find((l) => l.id === autoDraft.listingId);
    assert.equal(draft?.status, 'DRAFT');

    const pub = await reqJson(`/api/marketplace/listings/${autoDraft.listingId}/publish`, {
      method: 'POST',
      cookie: opCookie,
      body: { pricePerKg: 30 },
    });
    assert.equal(pub.status, 200);

    // Buyer now sees published listing
    const buyerListAfter = await reqJson('/api/marketplace/listings', { cookie: buyerCookie });
    const buyerIdsAfter = (buyerListAfter.data.listings as Array<{ id: string }>).map((l) => l.id);
    assert.equal(buyerIdsAfter.includes(autoDraft.listingId), true);
  });

  it('supports Platform Admin society onboarding wizard and automated reports', async () => {
    const platCookie = await loginCookie('platform@compostiq.io');
    const onboard = await reqJson('/api/admin/societies', {
      method: 'POST',
      cookie: platCookie,
      body: {
        name: 'Lotus Enclave',
        city: 'Thane',
        flatCount: 150,
        wings: ['Tower 1', 'Tower 2'],
      },
    });
    assert.equal(onboard.status, 201);
    assert.ok(onboard.data.societyId);
    assert.ok(onboard.data.unitId);

    const rep = await reqJson('/api/admin/reports/generate', {
      method: 'POST',
      cookie: platCookie,
    });
    assert.equal(rep.status, 201);
    assert.ok(rep.data.daily);
    assert.ok(rep.data.weekly);
  });
});
