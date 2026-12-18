import { DatabaseSync } from 'node:sqlite';
import { hashPassword } from '../auth/password.js';
import { provisionDeviceKey } from '../auth/deviceKeys.js';
import { DEFAULT_DEVICE_CONFIG } from '../domain/hardware.js';
import {
  DEFAULT_AUTOPILOT_RULES,
  PLATFORM_CONFIG_ID,
  generateDailyHealthDigest,
  generateWeeklyImpactReport,
} from '../domain/autopilot.js';

function isoHoursAgo(base: Date, hoursAgo: number): string {
  return new Date(base.getTime() - hoursAgo * 3600 * 1000).toISOString();
}

function isoDaysAgo(base: Date, daysAgo: number): string {
  return new Date(base.getTime() - daysAgo * 24 * 3600 * 1000).toISOString();
}

export function clearAllData(db: DatabaseSync): void {
  db.exec(`
    DELETE FROM bringup_checks;
    DELETE FROM device_configs;
    DELETE FROM device_commands;
    DELETE FROM device_keys;
    DELETE FROM sensor_readings_hourly;
    DELETE FROM platform_reports;
    DELETE FROM autopilot_runs;
    DELETE FROM autopilot_pauses;
    DELETE FROM autopilot_config;
    DELETE FROM reuse_logs;
    DELETE FROM orders;
    DELETE FROM marketplace_listings;
    DELETE FROM inventory_lots;
    DELETE FROM alerts;
    DELETE FROM intake_logs;
    DELETE FROM processing_events;
    DELETE FROM sensor_readings;
    DELETE FROM batches;
    DELETE FROM slots;
    DELETE FROM drawers;
    DELETE FROM units;
    DELETE FROM settings;
    DELETE FROM users;
    DELETE FROM societies;
  `);
}

export function seedDatabase(db: DatabaseSync, options?: { force?: boolean }): void {
  const existing = db.prepare('SELECT COUNT(*) as cnt FROM societies').get() as { cnt: number };
  if (existing.cnt > 0 && !options?.force) {
    return;
  }

  if (options?.force) {
    clearAllData(db);
  }

  const now = new Date();
  const nowIso = now.toISOString();
  const demoPassHash = hashPassword('compostiq2026');

  // 1. Societies
  const insertSociety = db.prepare(
    'INSERT INTO societies (id, name, city, flat_count, wings_json, created_at) VALUES (?, ?, ?, ?, ?, ?)'
  );
  insertSociety.run(
    'soc-shanti',
    'Shanti Niketan Housing Society',
    'Mumbai',
    320,
    JSON.stringify(['Wing A', 'Wing B', 'Wing C']),
    isoDaysAgo(now, 45)
  );
  insertSociety.run(
    'soc-greenview',
    'Greenview Residency',
    'Pune',
    210,
    JSON.stringify(['East Wing', 'West Wing']),
    isoDaysAgo(now, 30)
  );

  // 2. Settings (no hard-coded mass balance in impact — computed from here)
  const insertSettings = db.prepare(`
    INSERT INTO settings (
      society_id, compost_yield_ratio, water_evap_ratio, co2_resp_ratio, rejects_ratio,
      co2e_saved_per_kg_waste, stir_max_sec, stir_cooldown_min, water_max_sec, water_max_ml_shot,
      water_daily_limit_ml, water_cooldown_min, dry_leaf_max_sec, dry_leaf_cooldown_min,
      neem_max_sec, neem_cooldown_min, motor_overcurrent_amps, prelock_fill_pct,
      min_harvest_age_days, min_harvest_maturity_pct
    ) VALUES (?, 0.2381, 0.6310, 0.0905, 0.0404, 0.58, 120, 30, 30, 250, 1000, 15, 15, 20, 10, 60, 4.5, 85, 21, 90)
  `);
  insertSettings.run('soc-shanti');
  insertSettings.run('soc-greenview');

  // 3. Users (5 distinct roles)
  const insertUser = db.prepare(`
    INSERT INTO users (id, name, email, password_hash, role, society_id, flat_number, wing, rfid_tag, location, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);
  insertUser.run(
    'usr-admin-shanti',
    'Meera Kulkarni',
    'admin@shantiniketan.in',
    demoPassHash,
    'society_admin',
    'soc-shanti',
    'A-101',
    'Wing A',
    'RFID-SN-101',
    'Mumbai',
    isoDaysAgo(now, 45)
  );
  insertUser.run(
    'usr-operator-shanti',
    'Ramesh Bhai',
    'ramesh@shantiniketan.in',
    demoPassHash,
    'operator',
    'soc-shanti',
    null,
    null,
    'RFID-OP-001',
    'Mumbai',
    isoDaysAgo(now, 45)
  );
  insertUser.run(
    'usr-resident-shanti',
    'Mrs. Sharma',
    'sharma302@shantiniketan.in',
    demoPassHash,
    'resident',
    'soc-shanti',
    'Flat 302',
    'Wing B',
    'RFID-SN-302',
    'Mumbai',
    isoDaysAgo(now, 40)
  );
  insertUser.run(
    'usr-buyer-aarav',
    'Aarav Patel (GreenRoots Nursery)',
    'aarav@greenroots.in',
    demoPassHash,
    'buyer',
    null,
    null,
    null,
    null,
    'Dadar, Mumbai',
    isoDaysAgo(now, 35)
  );
  insertUser.run(
    'usr-platform-admin',
    'Avishkar Shinde',
    'platform@compostiq.io',
    demoPassHash,
    'platform_admin',
    null,
    null,
    null,
    null,
    'Mumbai HQ',
    isoDaysAgo(now, 45)
  );
  insertUser.run(
    'usr-admin-greenview',
    'Vikram Joshi',
    'admin@greenview.in',
    demoPassHash,
    'society_admin',
    'soc-greenview',
    'E-204',
    'East Wing',
    'RFID-GV-204',
    'Pune',
    isoDaysAgo(now, 30)
  );

  // 4. Units
  const insertUnit = db.prepare(`
    INSERT INTO units (
      id, society_id, name, device_key, door_open, water_tank_pct, neem_tank_pct,
      dry_leaf_hopper_pct, dry_bay_weight_kg, metal_caught_count, metal_caught_kg,
      carbon_filter_health_pct, last_heartbeat_at, sim_paused, sim_speed, sim_clock_iso
    ) VALUES (?, ?, ?, ?, 0, ?, ?, ?, ?, ?, ?, ?, ?, 0, 60, ?)
  `);
  insertUnit.run(
    'CIQ-UNIT-01',
    'soc-shanti',
    'Shanti Niketan CompostIQ Unit #1',
    'ciq-dev-shanti-01',
    82,
    76,
    84,
    14.6,
    12,
    0.72,
    93,
    nowIso,
    nowIso
  );
  insertUnit.run(
    'CIQ-UNIT-02',
    'soc-greenview',
    'Greenview Residency CompostIQ Unit #1',
    'ciq-dev-greenview-02',
    74,
    81,
    79,
    9.4,
    7,
    0.41,
    95,
    nowIso,
    nowIso
  );

  // 5. Lower Curing Drawers
  const insertDrawer = db.prepare(`
    INSERT INTO drawers (
      id, unit_id, drawer_code, capacity_kg, current_weight_kg, fill_pct,
      pre_locked, post_drop_curing_days, batch_id, unlocked, last_sift_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);

  // Shanti Niketan drawers (7 curing drawers, one per compartment):
  // DRW-3 is 92% full (pre-locked at >=85%), age 23 days, Ready for Harvest (awaiting inspection + approval + unlock!)
  insertDrawer.run('DRW-SN-3', 'CIQ-UNIT-01', 'DRW-3', 10.0, 9.2, 92, 1, 16, 'CIQ-261124-D3', 0, isoDaysAgo(now, 16));
  // DRW-2 is 64% full, 14 days old, still Curing (locked)
  insertDrawer.run('DRW-SN-2', 'CIQ-UNIT-01', 'DRW-2', 10.0, 6.4, 64, 0, 7, 'CIQ-261203-D2', 0, isoDaysAgo(now, 1));
  // DRW-1 was recently harvested and is now collecting new sifted compost
  insertDrawer.run('DRW-SN-1', 'CIQ-UNIT-01', 'DRW-1', 10.0, 2.1, 21, 0, 2, 'CIQ-261215-D1', 0, isoHoursAgo(now, 4));
  // DRW-4..DRW-7 ready for upcoming compartment drops
  for (let d = 4; d <= 7; d++) {
    insertDrawer.run(`DRW-SN-${d}`, 'CIQ-UNIT-01', `DRW-${d}`, 10.0, 0, 0, 0, 0, null, 0, null);
  }

  // Greenview drawers (7 curing drawers, one per compartment)
  insertDrawer.run('DRW-GV-1', 'CIQ-UNIT-02', 'DRW-1', 10.0, 5.2, 52, 0, 9, 'CIQ-261201-G1', 0, isoDaysAgo(now, 2));
  insertDrawer.run('DRW-GV-2', 'CIQ-UNIT-02', 'DRW-2', 10.0, 8.8, 88, 1, 18, 'CIQ-261120-G2', 0, isoDaysAgo(now, 18));
  for (let d = 3; d <= 7; d++) {
    insertDrawer.run(`DRW-GV-${d}`, 'CIQ-UNIT-02', `DRW-${d}`, 10.0, 0, 0, 0, 0, null, 0, null);
  }

  // 6. Batches
  const insertBatch = db.prepare(`
    INSERT INTO batches (
      id, society_id, unit_id, slot_number, drawer_id, stage, waste_type, source_label,
      starting_weight_kg, predicted_output_kg, measured_final_weight_kg, age_days, peak_temp_c,
      created_at, curing_started_at, ready_at, harvested_at, inspection_status, inspection_json,
      operator_approved, approved_by, approved_at, data_source
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);

  // Already harvested batch (42.0 kg -> 10.0 kg) matching Working Model Guide!
  insertBatch.run(
    'CIQ-261110-D1',
    'soc-shanti',
    'CIQ-UNIT-01',
    null,
    'DRW-SN-1',
    'Harvested',
    'Vegetable peels, fruit peels, tea leaves',
    'Shanti Niketan Wings A/B/C',
    42.0,
    10.0,
    10.0,
    24,
    62.8,
    isoDaysAgo(now, 37),
    isoDaysAgo(now, 30),
    isoDaysAgo(now, 15),
    isoDaysAgo(now, 13),
    'PASSED',
    JSON.stringify({
      color: 'Dark earthy brown-black',
      odor: 'Clean forest soil, zero ammonia/rot',
      texture: 'Crumbly 8mm-sifted humus, zero plastic/glass',
      moistureFeel: 'Moist sponge feel (45%)',
      notes: 'Reached 62.8C thermophilic sanitization and cured 24 days.',
      inspectedBy: 'Ramesh Bhai',
      inspectedAt: isoDaysAgo(now, 13),
    }),
    1,
    'Ramesh Bhai',
    isoDaysAgo(now, 13),
    'simulated'
  );

  // Ready for Harvest batch in DRW-SN-3 (92% full, 23 days, needs Ramesh Bhai inspection & approval to unlock!)
  insertBatch.run(
    'CIQ-261124-D3',
    'soc-shanti',
    'CIQ-UNIT-01',
    null,
    'DRW-SN-3',
    'Ready for Harvest',
    'Kitchen peels, tea leaves, cooked scraps',
    'Shanti Niketan Wings A/B/C',
    38.6,
    9.19,
    null,
    23,
    62.4,
    isoDaysAgo(now, 23),
    isoDaysAgo(now, 16),
    isoDaysAgo(now, 2),
    null,
    'PENDING',
    null,
    0,
    null,
    null,
    'simulated'
  );

  // Curing batch in DRW-SN-2 (14 days, 64% full — proves harvest lock blocks premature harvest)
  insertBatch.run(
    'CIQ-261203-D2',
    'soc-shanti',
    'CIQ-UNIT-01',
    null,
    'DRW-SN-2',
    'Curing',
    'Fruit & vegetable scraps, tea leaves',
    'Shanti Niketan Wings A/B/C',
    27.0,
    6.43,
    null,
    14,
    60.9,
    isoDaysAgo(now, 14),
    isoDaysAgo(now, 7),
    null,
    null,
    'PENDING',
    null,
    0,
    null,
    null,
    'simulated'
  );

  // Active drawer collector batch
  insertBatch.run(
    'CIQ-261215-D1',
    'soc-shanti',
    'CIQ-UNIT-01',
    null,
    'DRW-SN-1',
    'Curing',
    'Mixed organic kitchen waste',
    'Shanti Niketan Wings A/B/C',
    8.8,
    2.1,
    null,
    9,
    58.2,
    isoDaysAgo(now, 9),
    isoDaysAgo(now, 2),
    null,
    null,
    'PENDING',
    null,
    0,
    null,
    null,
    'simulated'
  );

  // 7 Active Upper Tray Batches for Shanti Niketan (Slots 1..7)
  const shantiSlotsMeta = [
    { slot: 1, row: 1, col: 3, day: 1, sieve: 0, rejects: 0, rejDesc: null, weight: 4.5, temp: 38.4, moist: 62, drawer: 'DRW-SN-1', batchId: 'CIQ-261217-S1', waste: 'Vegetable peels, tea leaves', peak: 39.2 },
    { slot: 2, row: 1, col: 2, day: 2, sieve: 0, rejects: 0, rejDesc: null, weight: 6.2, temp: 55.8, moist: 60, drawer: 'DRW-SN-1', batchId: 'CIQ-261216-S2', waste: 'Fruit peels, kitchen greens', peak: 56.4 },
    { slot: 3, row: 1, col: 1, day: 3, sieve: 0, rejects: 0, rejDesc: null, weight: 5.8, temp: 62.7, moist: 57, drawer: 'DRW-SN-2', batchId: 'CIQ-261215-S3', waste: 'Mixed kitchen scraps, coffee/tea', peak: 63.1 },
    { slot: 4, row: 1, col: 0, day: 4, sieve: 0, rejects: 0, rejDesc: null, weight: 5.1, temp: 60.5, moist: 55, drawer: 'DRW-SN-2', batchId: 'CIQ-261214-S4', waste: 'Vegetable peels, cooked scraps', peak: 62.0 },
    { slot: 5, row: 0, col: 0, day: 5, sieve: 0, rejects: 0, rejDesc: null, weight: 4.4, temp: 57.9, moist: 53, drawer: 'DRW-SN-2', batchId: 'CIQ-261213-S5', waste: 'Fruit waste, crushed leaves', peak: 61.5 },
    { slot: 6, row: 0, col: 1, day: 6, sieve: 1, rejects: 0.08, rejDesc: 'Small foil lid trapped above 8mm sieve', weight: 2.9, temp: 50.4, moist: 49, drawer: 'DRW-SN-1', batchId: 'CIQ-261212-S6', waste: 'Mixed organic kitchen waste', peak: 61.8 },
    { slot: 7, row: 0, col: 2, day: 7, sieve: 1, rejects: 0.15, rejDesc: 'Plastic biscuit wrapper trapped on 8mm sieve — ready for Day 7 sweep', weight: 1.6, temp: 45.2, moist: 47, drawer: 'DRW-SN-1', batchId: 'CIQ-261211-S7', waste: 'Vegetable peels, tea leaves', peak: 62.2 },
  ];

  const insertSlot = db.prepare(`
    INSERT INTO slots (
      id, unit_id, slot_number, grid_row, grid_col, day_in_cycle, sieve_open,
      trapped_rejects_kg, trapped_rejects_desc, upper_weight_kg, active_batch_id,
      lower_drawer_id, source, real_override_until, last_reading_at, temp_c, moisture_pct,
      motor_current_a, fault_code
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'simulated', NULL, ?, ?, ?, 1.8, 'NONE')
  `);

  for (const s of shantiSlotsMeta) {
    insertBatch.run(
      s.batchId,
      'soc-shanti',
      'CIQ-UNIT-01',
      s.slot,
      s.drawer,
      'Active',
      s.waste,
      'Shanti Niketan Resident Intake',
      s.weight + (s.day - 1) * 0.45,
      Number(((s.weight + (s.day - 1) * 0.45) * 0.2381).toFixed(2)),
      null,
      s.day,
      s.peak,
      isoDaysAgo(now, s.day - 1),
      null,
      null,
      null,
      'PENDING',
      null,
      0,
      null,
      null,
      'simulated'
    );

    insertSlot.run(
      `CIQ-UNIT-01-S${s.slot}`,
      'CIQ-UNIT-01',
      s.slot,
      s.row,
      s.col,
      s.day,
      s.sieve,
      s.rejects,
      s.rejDesc,
      s.weight,
      s.batchId,
      s.drawer,
      nowIso,
      s.temp,
      s.moist
    );
  }

  // Greenview Unit 2 Batches & Slots
  insertBatch.run(
    'CIQ-261112-G0',
    'soc-greenview',
    'CIQ-UNIT-02',
    null,
    'DRW-GV-1',
    'Harvested',
    'Vegetable peels, garden greens',
    'Greenview East/West Wings',
    30.0,
    7.14,
    7.2,
    25,
    61.4,
    isoDaysAgo(now, 35),
    isoDaysAgo(now, 28),
    isoDaysAgo(now, 12),
    isoDaysAgo(now, 10),
    'PASSED',
    JSON.stringify({ color: 'Dark humus', odor: 'Earthy', texture: 'Fine sifted', notes: 'Approved' }),
    1,
    'Vikram Joshi',
    isoDaysAgo(now, 10),
    'simulated'
  );
  insertBatch.run(
    'CIQ-261120-G2',
    'soc-greenview',
    'CIQ-UNIT-02',
    null,
    'DRW-GV-2',
    'Ready for Harvest',
    'Kitchen food waste',
    'Greenview East/West Wings',
    37.0,
    8.81,
    null,
    27,
    61.9,
    isoDaysAgo(now, 27),
    isoDaysAgo(now, 20),
    isoDaysAgo(now, 3),
    null,
    'PASSED',
    JSON.stringify({ color: 'Rich dark brown', odor: 'Clean soil', texture: 'Uniform 8mm sifted' }),
    1,
    'Vikram Joshi',
    isoDaysAgo(now, 2),
    'simulated'
  );
  insertBatch.run(
    'CIQ-261201-G1',
    'soc-greenview',
    'CIQ-UNIT-02',
    null,
    'DRW-GV-1',
    'Curing',
    'Fruit peels, tea leaves',
    'Greenview East/West Wings',
    22.0,
    5.24,
    null,
    16,
    59.5,
    isoDaysAgo(now, 16),
    isoDaysAgo(now, 9),
    null,
    null,
    'PENDING',
    null,
    0,
    null,
    null,
    'simulated'
  );

  const gvCoords = [
    { slot: 1, row: 1, col: 3, day: 1, temp: 36.5, moist: 60, weight: 3.4 },
    { slot: 2, row: 1, col: 2, day: 2, temp: 54.0, moist: 58, weight: 4.8 },
    { slot: 3, row: 1, col: 1, day: 3, temp: 60.2, moist: 56, weight: 4.5 },
    { slot: 4, row: 1, col: 0, day: 4, temp: 59.1, moist: 54, weight: 4.0 },
    { slot: 5, row: 0, col: 0, day: 5, temp: 56.4, moist: 52, weight: 3.5 },
    { slot: 6, row: 0, col: 1, day: 6, temp: 49.0, moist: 49, weight: 2.3 },
    { slot: 7, row: 0, col: 2, day: 7, temp: 44.1, moist: 47, weight: 1.4 },
  ];
  for (const s of gvCoords) {
    const bId = `CIQ-26121${8 - s.day}-G${s.slot}`;
    insertBatch.run(
      bId,
      'soc-greenview',
      'CIQ-UNIT-02',
      s.slot,
      'DRW-GV-1',
      'Active',
      'Kitchen organic scraps',
      'Greenview Resident Intake',
      s.weight + 1.0,
      Number(((s.weight + 1.0) * 0.2381).toFixed(2)),
      null,
      s.day,
      s.temp + 1.2,
      isoDaysAgo(now, s.day - 1),
      null,
      null,
      null,
      'PENDING',
      null,
      0,
      null,
      null,
      'simulated'
    );
    insertSlot.run(
      `CIQ-UNIT-02-S${s.slot}`,
      'CIQ-UNIT-02',
      s.slot,
      s.row,
      s.col,
      s.day,
      s.day >= 6 ? 1 : 0,
      0,
      null,
      s.weight,
      bId,
      'DRW-GV-1',
      nowIso,
      s.temp,
      s.moist
    );
  }

  // 7. Historical Sensor Readings for smooth charts
  const insertReading = db.prepare(`
    INSERT INTO sensor_readings (unit_id, slot_number, batch_id, temp_c, moisture_pct, weight_kg, motor_current_a, source, recorded_at)
    VALUES (?, ?, ?, ?, ?, ?, 1.8, 'simulated', ?)
  `);

  for (const s of shantiSlotsMeta) {
    const points = 12;
    for (let i = points; i >= 0; i--) {
      const progress = (points - i) / points;
      const tempCurve = s.day <= 3
        ? 30 + (s.temp - 30) * (0.4 + 0.6 * progress)
        : s.temp + Math.sin(i * 0.7) * 1.4;
      const moistCurve = s.moist + (points - i === points ? 0 : (i * 0.4));
      insertReading.run(
        'CIQ-UNIT-01',
        s.slot,
        s.batchId,
        Number(tempCurve.toFixed(1)),
        Number(Math.min(72, moistCurve).toFixed(1)),
        Number((s.weight + i * 0.04).toFixed(2)),
        isoHoursAgo(now, i * 2)
      );
    }
  }

  // Curing / Harvested batch history for charts & QR page
  const historyCurve = [34, 48, 59, 62.8, 61.5, 57, 50, 44, 39, 36, 33, 31, 30.2];
  for (let i = 0; i < historyCurve.length; i++) {
    insertReading.run(
      'CIQ-UNIT-01',
      7,
      'CIQ-261110-D1',
      historyCurve[i],
      Number((64 - i * 1.5).toFixed(1)),
      Number((42 - i * 2.6).toFixed(1)),
      isoDaysAgo(now, 37 - i * 2)
    );
    insertReading.run(
      'CIQ-UNIT-01',
      7,
      'CIQ-261124-D3',
      Number((historyCurve[i] - 0.4).toFixed(1)),
      Number((63 - i * 1.4).toFixed(1)),
      Number((38.6 - i * 2.4).toFixed(1)),
      isoDaysAgo(now, 23 - Math.min(22, i * 2))
    );
  }

  // 8. Intake Logs (matching Working Model Guide: Mrs. Sharma Flat 302 + steel spoon + biscuit wrapper)
  const insertIntake = db.prepare(`
    INSERT INTO intake_logs (
      unit_id, batch_id, resident_name, flat_number, wing, auth_method,
      waste_stream, waste_type, weight_kg, metal_detected, metal_item, plastic_present, recorded_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);
  insertIntake.run('CIQ-UNIT-01', 'CIQ-261217-S1', 'Mrs. Sharma', 'Flat 302', 'Wing B', 'RFID', 'wet', 'Vegetable peels & tea leaves', 1.5, 1, 'Stainless steel spoon -> Front Dry/Metal Bay', 1, isoHoursAgo(now, 3));
  insertIntake.run('CIQ-UNIT-01', 'CIQ-261217-S1', 'Mr. Deshmukh', 'Flat 104', 'Wing A', 'QR', 'wet', 'Fruit peels & kitchen scraps', 1.8, 0, null, 0, isoHoursAgo(now, 2));
  insertIntake.run('CIQ-UNIT-01', null, 'Mrs. Iyer', 'Flat 405', 'Wing C', 'RFID', 'dry', 'Cardboard & PET bottles', 1.2, 0, null, 0, isoHoursAgo(now, 1.5));
  insertIntake.run('CIQ-UNIT-01', 'CIQ-261217-S1', 'Kulkarni Family', 'Flat 201', 'Wing A', 'RFID', 'wet', 'Vegetable trimmings', 1.2, 1, 'Bottle cap -> Front Dry/Metal Bay', 0, isoHoursAgo(now, 1));

  // 9. Processing Events
  const insertEvent = db.prepare(`
    INSERT INTO processing_events (unit_id, slot_number, batch_id, event_type, actor_name, actor_role, status, details_json, source, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'simulated', ?)
  `);
  insertEvent.run('CIQ-UNIT-01', 1, 'CIQ-261217-S1', 'INTAKE_DEPOSIT', 'Mrs. Sharma (Flat 302)', 'resident', 'EXECUTED', JSON.stringify({ weightKg: 1.5, authMethod: 'RFID', metalExtracted: 'Stainless steel spoon' }), isoHoursAgo(now, 3));
  insertEvent.run('CIQ-UNIT-01', 3, 'CIQ-261215-S3', 'STIR', 'Auto-Scheduler', 'system', 'EXECUTED', JSON.stringify({ durationSec: 45, motorCurrentA: 1.8, note: '6h periodic aeration' }), isoHoursAgo(now, 2));
  insertEvent.run('CIQ-UNIT-01', 3, 'CIQ-261215-S3', 'MOISTURE_RECHECK', 'Sensor Loop', 'system', 'EXECUTED', JSON.stringify({ beforePct: 58.2, afterPct: 57.0, status: 'Optimal 45-60%' }), isoHoursAgo(now, 1.9));
  insertEvent.run('CIQ-UNIT-01', 7, 'CIQ-261211-S7', 'SIEVE_OPEN', '24h Shift Controller', 'system', 'EXECUTED', JSON.stringify({ sieveMesh: '8mm SS304', siftedKg: 1.4, trappedRejectsKg: 0.15 }), isoHoursAgo(now, 6));
  insertEvent.run('CIQ-UNIT-01', null, 'CIQ-261124-D3', 'HARVEST_PRELOCK', 'Harvest Lock Engine', 'system', 'INFO', JSON.stringify({ fillPct: 92, message: 'Drawer DRW-3 reached >=85% capacity; routing paused for completion' }), isoDaysAgo(now, 2));

  // 10. Active Alerts
  const insertAlert = db.prepare(`
    INSERT INTO alerts (unit_id, slot_number, batch_id, severity, code, title, reason, recommendation, supporting_data_json, resolved, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?)
  `);
  insertAlert.run(
    'CIQ-UNIT-01',
    7,
    'CIQ-261211-S7',
    'warning',
    'SIEVE_SWEEP_DUE',
    'Day 7 Sieve Reject Sweep Due (Slot 7)',
    '8mm SS304 sieve retained 0.15 kg non-compostable material (plastic biscuit wrapper) above Slot 7 after sifting.',
    'Open upper hatch, sweep trapped wrapper into Front Dry/Metal Bay (5s), and mark Slot 7 clear before midnight shift.',
    JSON.stringify({ trappedKg: 0.15, dayInCycle: 7, sieveOpen: true }),
    isoHoursAgo(now, 1)
  );
  insertAlert.run(
    'CIQ-UNIT-01',
    null,
    'CIQ-261124-D3',
    'info',
    'DRAWER_READY_INSPECTION',
    'Drawer DRW-3 Ready for Operator Inspection',
    'Batch CIQ-261124-D3 is 92% full (pre-locked) and has cured 23 days with peak heat 62.4°C.',
    'Complete physical inspection (odor, color, texture) and approve harvest to unlock DRW-3.',
    JSON.stringify({ fillPct: 92, ageDays: 23, peakTempC: 62.4 }),
    isoHoursAgo(now, 2)
  );

  // 11. Inventory, Marketplace, Reuse & Orders
  db.prepare(`
    INSERT INTO inventory_lots (id, society_id, batch_id, total_kg, available_kg, reused_kg, sold_kg, package_size_kg, quality_grade, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run('LOT-SN-001', 'soc-shanti', 'CIQ-261110-D1', 10.0, 2.0, 5.0, 3.0, 1.0, 'Grade A — Thermophilic 62.8°C, 24d Cured', isoDaysAgo(now, 13));

  db.prepare(`
    INSERT INTO inventory_lots (id, society_id, batch_id, total_kg, available_kg, reused_kg, sold_kg, package_size_kg, quality_grade, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run('LOT-GV-001', 'soc-greenview', 'CIQ-261112-G0', 7.2, 4.2, 3.0, 0.0, 1.0, 'Grade A — Thermophilic 61.4°C, 25d Cured', isoDaysAgo(now, 10));

  db.prepare(`
    INSERT INTO reuse_logs (society_id, inventory_lot_id, batch_id, quantity_kg, purpose, recorded_by, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?)
  `).run('soc-shanti', 'LOT-SN-001', 'CIQ-261110-D1', 5.0, 'Shanti Niketan Society Garden Beds & Landscaping', 'Meera Kulkarni', isoDaysAgo(now, 12));

  db.prepare(`
    INSERT INTO reuse_logs (society_id, inventory_lot_id, batch_id, quantity_kg, purpose, recorded_by, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?)
  `).run('soc-greenview', 'LOT-GV-001', 'CIQ-261112-G0', 3.0, 'Greenview Courtyard Planters', 'Vikram Joshi', isoDaysAgo(now, 9));

  db.prepare(`
    INSERT INTO marketplace_listings (id, society_id, inventory_lot_id, batch_id, title, available_kg, price_per_kg, indicative_price_per_kg, status, created_by, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'ACTIVE', ?, ?)
  `).run('LST-SN-001', 'soc-shanti', 'LOT-SN-001', 'CIQ-261110-D1', 'Shanti Niketan Certified Organic Humus (Batch CIQ-261110-D1)', 2.0, 28, 28, 'Meera Kulkarni', isoDaysAgo(now, 11));

  db.prepare(`
    INSERT INTO marketplace_listings (id, society_id, inventory_lot_id, batch_id, title, available_kg, price_per_kg, indicative_price_per_kg, status, created_by, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'ACTIVE', ?, ?)
  `).run('LST-GV-001', 'soc-greenview', 'LOT-GV-001', 'CIQ-261112-G0', 'Greenview Garden Compost Bags (Batch CIQ-261112-G0)', 4.2, 26, 26, 'Vikram Joshi', isoDaysAgo(now, 8));

  db.prepare(`
    INSERT INTO orders (id, listing_id, batch_id, society_id, buyer_id, buyer_name, quantity_kg, unit_price, total_price, status, delivery_address, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run('ORD-1001', 'LST-SN-001', 'CIQ-261110-D1', 'soc-shanti', 'usr-buyer-aarav', 'Aarav Patel (GreenRoots Nursery)', 3.0, 28, 84, 'DELIVERED', 'GreenRoots Plant Nursery, Dadar West, Mumbai', isoDaysAgo(now, 9), isoDaysAgo(now, 7));

  // 12. Autopilot Config & Initial Platform Reports
  const insertAutopilot = db.prepare(`
    INSERT OR IGNORE INTO autopilot_config (unit_id, mode, enabled, manual_pause_minutes, rules_json, updated_at)
    VALUES (?, ?, 1, 30, ?, ?)
  `);
  const rulesStr = JSON.stringify(DEFAULT_AUTOPILOT_RULES);
  insertAutopilot.run(PLATFORM_CONFIG_ID, 'AUTO', rulesStr, nowIso);
  insertAutopilot.run('CIQ-UNIT-01', 'ASSIST', rulesStr, nowIso);
  insertAutopilot.run('CIQ-UNIT-02', 'ASSIST', rulesStr, nowIso);

  generateDailyHealthDigest(db, now.getTime());
  generateWeeklyImpactReport(db, now.getTime());

  // 13. Hashed Per-Device API Keys & Remote Configs
  provisionDeviceKey(db, 'CIQ-UNIT-01', 'Shanti Niketan ESP32-S3 Primary', 'Seed Provisioner', 'ciq-dev-shanti-01');
  provisionDeviceKey(db, 'CIQ-UNIT-02', 'Greenview ESP32-S3 Primary', 'Seed Provisioner', 'ciq-dev-greenview-02');
  const insertCfg = db.prepare('INSERT OR IGNORE INTO device_configs (unit_id, config_json, updated_at) VALUES (?, ?, ?)');
  insertCfg.run('CIQ-UNIT-01', JSON.stringify(DEFAULT_DEVICE_CONFIG), nowIso);
  insertCfg.run('CIQ-UNIT-02', JSON.stringify(DEFAULT_DEVICE_CONFIG), nowIso);
}
