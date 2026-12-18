import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { evaluateActuatorCommand } from '../src/domain/interlocks.js';
import type { SettingsRow, SlotRow, UnitRow } from '../src/types.js';

const settings: SettingsRow = {
  society_id: 'soc-shanti',
  compost_yield_ratio: 0.2381,
  water_evap_ratio: 0.631,
  co2_resp_ratio: 0.0905,
  rejects_ratio: 0.0404,
  co2e_saved_per_kg_waste: 0.58,
  stir_max_sec: 120,
  stir_cooldown_min: 30,
  water_max_sec: 30,
  water_max_ml_shot: 250,
  water_daily_limit_ml: 1000,
  water_cooldown_min: 15,
  dry_leaf_max_sec: 15,
  dry_leaf_cooldown_min: 20,
  neem_max_sec: 10,
  neem_cooldown_min: 60,
  motor_overcurrent_amps: 4.5,
  prelock_fill_pct: 85,
  min_harvest_age_days: 21,
  min_harvest_maturity_pct: 90,
};

const unit: UnitRow = {
  id: 'CIQ-UNIT-01',
  society_id: 'soc-shanti',
  name: 'Unit 1',
  device_key: 'key',
  door_open: 0,
  water_tank_pct: 80,
  neem_tank_pct: 75,
  dry_leaf_hopper_pct: 85,
  dry_bay_weight_kg: 10,
  metal_caught_count: 5,
  metal_caught_kg: 0.3,
  carbon_filter_health_pct: 90,
  last_heartbeat_at: new Date().toISOString(),
  sim_paused: 0,
  sim_speed: 60,
  sim_clock_iso: new Date().toISOString(),
};

const slot: SlotRow = {
  id: 'S3',
  unit_id: 'CIQ-UNIT-01',
  slot_number: 3,
  grid_row: 1,
  grid_col: 1,
  day_in_cycle: 3,
  sieve_open: 0,
  trapped_rejects_kg: 0,
  trapped_rejects_desc: null,
  upper_weight_kg: 5.0,
  active_batch_id: 'CIQ-261215-S3',
  lower_drawer_id: 'DRW-SN-2',
  source: 'simulated',
  real_override_until: null,
  last_reading_at: new Date().toISOString(),
  temp_c: 58.0,
  moisture_pct: 52.0,
  motor_current_a: 1.8,
  fault_code: 'NONE',
};

describe('Hardware & Actuator Safety Interlocks', () => {
  it('blocks all actuators when magnetic reed door interlock is open', () => {
    const res = evaluateActuatorCommand(
      { type: 'STIR', durationSec: 30 },
      { unit: { ...unit, door_open: 1 }, slot, settings, lastRunAtIso: null, waterUsedLast24hMl: 0 }
    );
    assert.equal(res.allowed, false);
    assert.equal(res.interlockCode, 'DOOR_OPEN');
  });

  it('blocks moisture dosing when slot has SENSOR_FAULT', () => {
    const res = evaluateActuatorCommand(
      { type: 'WATER_SPRAY', durationSec: 10, amount: 150 },
      {
        unit,
        slot: { ...slot, fault_code: 'SENSOR_FAULT', temp_c: -127 },
        settings,
        lastRunAtIso: null,
        waterUsedLast24hMl: 0,
      }
    );
    assert.equal(res.allowed, false);
    assert.equal(res.interlockCode, 'SENSOR_FAULT');
  });

  it('enforces max run time limit', () => {
    const res = evaluateActuatorCommand(
      { type: 'STIR', durationSec: 200 },
      { unit, slot, settings, lastRunAtIso: null, waterUsedLast24hMl: 0 }
    );
    assert.equal(res.allowed, false);
    assert.equal(res.interlockCode, 'MAX_RUNTIME_EXCEEDED');
  });

  it('enforces cooldown window between runs', () => {
    const fiveMinAgo = new Date(Date.now() - 5 * 60000).toISOString();
    const res = evaluateActuatorCommand(
      { type: 'STIR', durationSec: 30 },
      { unit, slot, settings, lastRunAtIso: fiveMinAgo, waterUsedLast24hMl: 0 }
    );
    assert.equal(res.allowed, false);
    assert.equal(res.interlockCode, 'COOLDOWN_ACTIVE');
  });

  it('enforces single-shot and 24h cumulative water spray limits', () => {
    const shotRes = evaluateActuatorCommand(
      { type: 'WATER_SPRAY', durationSec: 15, amount: 400 },
      { unit, slot, settings, lastRunAtIso: null, waterUsedLast24hMl: 0 }
    );
    assert.equal(shotRes.allowed, false);
    assert.equal(shotRes.interlockCode, 'WATER_SHOT_LIMIT');

    const dailyRes = evaluateActuatorCommand(
      { type: 'WATER_SPRAY', durationSec: 15, amount: 200 },
      { unit, slot, settings, lastRunAtIso: null, waterUsedLast24hMl: 900 }
    );
    assert.equal(dailyRes.allowed, false);
    assert.equal(dailyRes.interlockCode, 'WATER_DAILY_LIMIT');
  });

  it('triggers AUTO_REVERSED on ACS712 paddle motor overcurrent', () => {
    const res = evaluateActuatorCommand(
      { type: 'STIR', durationSec: 30 },
      {
        unit,
        slot: { ...slot, motor_current_a: 5.4, fault_code: 'MOTOR_JAM' },
        settings,
        lastRunAtIso: null,
        waterUsedLast24hMl: 0,
      }
    );
    assert.equal(res.allowed, false);
    assert.equal(res.status, 'AUTO_REVERSED');
    assert.equal(res.interlockCode, 'MOTOR_OVERCURRENT');
  });
});
