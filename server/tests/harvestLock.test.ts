import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { evaluateHarvestLock } from '../src/domain/harvestLock.js';
import type { BatchRow, DrawerRow, SettingsRow } from '../src/types.js';

const baseSettings: SettingsRow = {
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

const baseDrawer: DrawerRow = {
  id: 'DRW-SN-3',
  unit_id: 'CIQ-UNIT-01',
  drawer_code: 'DRW-3',
  capacity_kg: 10,
  current_weight_kg: 9.2,
  fill_pct: 92,
  pre_locked: 1,
  post_drop_curing_days: 16,
  batch_id: 'CIQ-261124-D3',
  unlocked: 0,
  last_sift_at: null,
};

const baseBatch: BatchRow = {
  id: 'CIQ-261124-D3',
  society_id: 'soc-shanti',
  unit_id: 'CIQ-UNIT-01',
  slot_number: null,
  drawer_id: 'DRW-SN-3',
  stage: 'Ready for Harvest',
  waste_type: 'Kitchen waste',
  source_label: 'Shanti Niketan',
  starting_weight_kg: 38.6,
  predicted_output_kg: 9.19,
  measured_final_weight_kg: null,
  age_days: 23,
  peak_temp_c: 62.4,
  created_at: new Date().toISOString(),
  curing_started_at: null,
  ready_at: null,
  harvested_at: null,
  inspection_status: 'PASSED',
  inspection_json: '{}',
  operator_approved: 1,
  approved_by: 'Ramesh Bhai',
  approved_at: new Date().toISOString(),
  data_source: 'simulated',
};

describe('Age-Gated Harvest Lock', () => {
  it('enforces 85% fullness pre-lock to stop premature sifted drops', () => {
    const lock = evaluateHarvestLock(
      { ...baseDrawer, fill_pct: 85 },
      baseBatch,
      94,
      baseSettings
    );
    assert.equal(lock.preLocked, true);
    assert.equal(lock.canAcceptSiftedDrops, false);

    const belowLock = evaluateHarvestLock(
      { ...baseDrawer, fill_pct: 70 },
      baseBatch,
      94,
      baseSettings
    );
    assert.equal(belowLock.preLocked, false);
    assert.equal(belowLock.canAcceptSiftedDrops, true);
    assert.equal(belowLock.unlocked, false);
  });

  it('blocks unlock when batch age < 21 days even if drawer is 100% full', () => {
    const lock = evaluateHarvestLock(
      { ...baseDrawer, fill_pct: 100 },
      { ...baseBatch, age_days: 15 },
      94,
      baseSettings
    );
    assert.equal(lock.unlocked, false);
    assert.equal(lock.gates.matureAge.passed, false);
    assert.ok(lock.blockingReasons.some((r) => r.includes('15 days')));
  });

  it('blocks unlock when AI maturity estimate < 90%', () => {
    const lock = evaluateHarvestLock(baseDrawer, baseBatch, 82, baseSettings);
    assert.equal(lock.unlocked, false);
    assert.equal(lock.gates.matureAi.passed, false);
  });

  it('blocks unlock when physical inspection is PENDING or FAILED', () => {
    const lock = evaluateHarvestLock(
      baseDrawer,
      { ...baseBatch, inspection_status: 'PENDING' },
      94,
      baseSettings
    );
    assert.equal(lock.unlocked, false);
    assert.equal(lock.gates.inspected.passed, false);
  });

  it('blocks unlock when operator approval is missing', () => {
    const lock = evaluateHarvestLock(
      baseDrawer,
      { ...baseBatch, operator_approved: 0, approved_by: null },
      94,
      baseSettings
    );
    assert.equal(lock.unlocked, false);
    assert.equal(lock.gates.approved.passed, false);
  });

  it('unlocks ONLY when full AND mature >=21d & >=90% AND inspected AND approved', () => {
    const lock = evaluateHarvestLock(baseDrawer, baseBatch, 94, baseSettings);
    assert.equal(lock.unlocked, true);
    assert.equal(lock.blockingReasons.length, 0);
  });
});
