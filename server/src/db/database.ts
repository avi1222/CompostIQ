import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';
import path from 'node:path';

function ensureColumn(db: DatabaseSync, table: string, column: string, definition: string): void {
  const cols = db.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>;
  if (!cols.some((c) => c.name === column)) {
    db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition};`);
  }
}

function ensureMarketplaceDraftSupport(db: DatabaseSync): void {
  const row = db
    .prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'marketplace_listings'")
    .get() as { sql: string } | undefined;
  if (!row || row.sql.includes("'DRAFT'")) return;

  db.exec('PRAGMA foreign_keys = OFF;');
  db.exec(`
    BEGIN TRANSACTION;
    CREATE TABLE marketplace_listings_new (
      id TEXT PRIMARY KEY,
      society_id TEXT NOT NULL REFERENCES societies(id),
      inventory_lot_id TEXT NOT NULL REFERENCES inventory_lots(id),
      batch_id TEXT NOT NULL REFERENCES batches(id),
      title TEXT NOT NULL,
      available_kg REAL NOT NULL,
      price_per_kg REAL NOT NULL,
      indicative_price_per_kg REAL NOT NULL,
      status TEXT NOT NULL DEFAULT 'ACTIVE' CHECK(status IN ('DRAFT', 'ACTIVE', 'SOLD_OUT', 'PAUSED')),
      auto_drafted INTEGER NOT NULL DEFAULT 0,
      buyer_matches_json TEXT,
      created_by TEXT NOT NULL,
      created_at TEXT NOT NULL
    );
    INSERT INTO marketplace_listings_new (id, society_id, inventory_lot_id, batch_id, title, available_kg, price_per_kg, indicative_price_per_kg, status, auto_drafted, buyer_matches_json, created_by, created_at)
    SELECT id, society_id, inventory_lot_id, batch_id, title, available_kg, price_per_kg, indicative_price_per_kg, status, 0, NULL, created_by, created_at
    FROM marketplace_listings;
    DROP TABLE marketplace_listings;
    ALTER TABLE marketplace_listings_new RENAME TO marketplace_listings;
    COMMIT;
  `);
  db.exec('PRAGMA foreign_keys = ON;');
}

export function createDatabase(dbPath: string): DatabaseSync {
  if (dbPath !== ':memory:') {
    const dir = path.dirname(dbPath);
    fs.mkdirSync(dir, { recursive: true });
  }

  const db = new DatabaseSync(dbPath);
  db.exec('PRAGMA journal_mode = WAL;');
  db.exec('PRAGMA foreign_keys = ON;');

  db.exec(`
    CREATE TABLE IF NOT EXISTS societies (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      city TEXT NOT NULL,
      flat_count INTEGER NOT NULL,
      wings_json TEXT NOT NULL,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS users (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      email TEXT UNIQUE NOT NULL,
      password_hash TEXT NOT NULL,
      role TEXT NOT NULL CHECK(role IN ('society_admin', 'operator', 'resident', 'buyer', 'platform_admin')),
      society_id TEXT REFERENCES societies(id),
      flat_number TEXT,
      wing TEXT,
      rfid_tag TEXT,
      location TEXT,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS units (
      id TEXT PRIMARY KEY,
      society_id TEXT NOT NULL REFERENCES societies(id),
      name TEXT NOT NULL,
      device_key TEXT UNIQUE NOT NULL,
      door_open INTEGER NOT NULL DEFAULT 0,
      water_tank_pct REAL NOT NULL DEFAULT 82,
      neem_tank_pct REAL NOT NULL DEFAULT 76,
      dry_leaf_hopper_pct REAL NOT NULL DEFAULT 84,
      dry_bay_weight_kg REAL NOT NULL DEFAULT 14.2,
      metal_caught_count INTEGER NOT NULL DEFAULT 11,
      metal_caught_kg REAL NOT NULL DEFAULT 0.68,
      carbon_filter_health_pct REAL NOT NULL DEFAULT 93,
      last_heartbeat_at TEXT NOT NULL,
      sim_paused INTEGER NOT NULL DEFAULT 0,
      sim_speed INTEGER NOT NULL DEFAULT 60,
      sim_clock_iso TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS drawers (
      id TEXT PRIMARY KEY,
      unit_id TEXT NOT NULL REFERENCES units(id),
      drawer_code TEXT NOT NULL,
      capacity_kg REAL NOT NULL DEFAULT 10.0,
      current_weight_kg REAL NOT NULL DEFAULT 0,
      fill_pct REAL NOT NULL DEFAULT 0,
      pre_locked INTEGER NOT NULL DEFAULT 0,
      post_drop_curing_days INTEGER NOT NULL DEFAULT 0,
      batch_id TEXT,
      unlocked INTEGER NOT NULL DEFAULT 0,
      last_sift_at TEXT
    );

    CREATE TABLE IF NOT EXISTS slots (
      id TEXT PRIMARY KEY,
      unit_id TEXT NOT NULL REFERENCES units(id),
      slot_number INTEGER NOT NULL CHECK(slot_number BETWEEN 1 AND 7),
      grid_row INTEGER NOT NULL CHECK(grid_row IN (0, 1)),
      grid_col INTEGER NOT NULL CHECK(grid_col BETWEEN 0 AND 3),
      day_in_cycle INTEGER NOT NULL CHECK(day_in_cycle BETWEEN 1 AND 7),
      sieve_open INTEGER NOT NULL DEFAULT 0,
      trapped_rejects_kg REAL NOT NULL DEFAULT 0,
      trapped_rejects_desc TEXT,
      upper_weight_kg REAL NOT NULL DEFAULT 0,
      active_batch_id TEXT,
      lower_drawer_id TEXT NOT NULL REFERENCES drawers(id),
      source TEXT NOT NULL DEFAULT 'simulated' CHECK(source IN ('simulated', 'real_device')),
      real_override_until TEXT,
      last_reading_at TEXT NOT NULL,
      temp_c REAL NOT NULL,
      moisture_pct REAL NOT NULL,
      motor_current_a REAL NOT NULL DEFAULT 1.8,
      fault_code TEXT NOT NULL DEFAULT 'NONE',
      UNIQUE(unit_id, slot_number)
    );

    CREATE TABLE IF NOT EXISTS batches (
      id TEXT PRIMARY KEY,
      society_id TEXT NOT NULL REFERENCES societies(id),
      unit_id TEXT NOT NULL REFERENCES units(id),
      slot_number INTEGER,
      drawer_id TEXT,
      stage TEXT NOT NULL CHECK(stage IN ('Active', 'Curing', 'Ready for Harvest', 'Harvested')),
      waste_type TEXT NOT NULL,
      source_label TEXT NOT NULL,
      starting_weight_kg REAL NOT NULL,
      predicted_output_kg REAL NOT NULL,
      measured_final_weight_kg REAL,
      age_days INTEGER NOT NULL DEFAULT 1,
      peak_temp_c REAL NOT NULL DEFAULT 35,
      created_at TEXT NOT NULL,
      curing_started_at TEXT,
      ready_at TEXT,
      harvested_at TEXT,
      inspection_status TEXT NOT NULL DEFAULT 'PENDING' CHECK(inspection_status IN ('PENDING', 'PASSED', 'FAILED')),
      inspection_json TEXT,
      operator_approved INTEGER NOT NULL DEFAULT 0,
      approved_by TEXT,
      approved_at TEXT,
      data_source TEXT NOT NULL DEFAULT 'simulated' CHECK(data_source IN ('simulated', 'real_device'))
    );

    CREATE TABLE IF NOT EXISTS sensor_readings (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      unit_id TEXT NOT NULL REFERENCES units(id),
      slot_number INTEGER NOT NULL,
      batch_id TEXT,
      temp_c REAL NOT NULL,
      moisture_pct REAL NOT NULL,
      weight_kg REAL NOT NULL,
      motor_current_a REAL NOT NULL DEFAULT 1.8,
      source TEXT NOT NULL DEFAULT 'simulated' CHECK(source IN ('simulated', 'real_device')),
      recorded_at TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_readings_unit_slot_time
      ON sensor_readings(unit_id, slot_number, recorded_at DESC);
    CREATE INDEX IF NOT EXISTS idx_readings_batch_time
      ON sensor_readings(batch_id, recorded_at ASC);

    CREATE TABLE IF NOT EXISTS processing_events (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      unit_id TEXT NOT NULL REFERENCES units(id),
      slot_number INTEGER,
      batch_id TEXT,
      event_type TEXT NOT NULL,
      actor_name TEXT NOT NULL,
      actor_role TEXT NOT NULL,
      status TEXT NOT NULL CHECK(status IN ('EXECUTED', 'BLOCKED', 'AUTO_REVERSED', 'SCHEDULED', 'INFO')),
      details_json TEXT NOT NULL,
      source TEXT NOT NULL DEFAULT 'simulated' CHECK(source IN ('simulated', 'real_device')),
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS intake_logs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      unit_id TEXT NOT NULL REFERENCES units(id),
      batch_id TEXT,
      resident_name TEXT NOT NULL,
      flat_number TEXT NOT NULL,
      wing TEXT NOT NULL,
      auth_method TEXT NOT NULL CHECK(auth_method IN ('RFID', 'QR')),
      waste_stream TEXT NOT NULL CHECK(waste_stream IN ('wet', 'dry')),
      waste_type TEXT NOT NULL,
      weight_kg REAL NOT NULL,
      metal_detected INTEGER NOT NULL DEFAULT 0,
      metal_item TEXT,
      plastic_present INTEGER NOT NULL DEFAULT 0,
      recorded_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS alerts (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      unit_id TEXT NOT NULL REFERENCES units(id),
      slot_number INTEGER,
      batch_id TEXT,
      severity TEXT NOT NULL CHECK(severity IN ('info', 'warning', 'critical')),
      code TEXT NOT NULL,
      title TEXT NOT NULL,
      reason TEXT NOT NULL,
      recommendation TEXT NOT NULL,
      supporting_data_json TEXT NOT NULL,
      resolved INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS inventory_lots (
      id TEXT PRIMARY KEY,
      society_id TEXT NOT NULL REFERENCES societies(id),
      batch_id TEXT NOT NULL REFERENCES batches(id),
      total_kg REAL NOT NULL,
      available_kg REAL NOT NULL,
      reused_kg REAL NOT NULL DEFAULT 0,
      sold_kg REAL NOT NULL DEFAULT 0,
      package_size_kg REAL NOT NULL DEFAULT 5,
      quality_grade TEXT NOT NULL,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS marketplace_listings (
      id TEXT PRIMARY KEY,
      society_id TEXT NOT NULL REFERENCES societies(id),
      inventory_lot_id TEXT NOT NULL REFERENCES inventory_lots(id),
      batch_id TEXT NOT NULL REFERENCES batches(id),
      title TEXT NOT NULL,
      available_kg REAL NOT NULL,
      price_per_kg REAL NOT NULL,
      indicative_price_per_kg REAL NOT NULL,
      status TEXT NOT NULL DEFAULT 'ACTIVE' CHECK(status IN ('DRAFT', 'ACTIVE', 'SOLD_OUT', 'PAUSED')),
      auto_drafted INTEGER NOT NULL DEFAULT 0,
      buyer_matches_json TEXT,
      created_by TEXT NOT NULL,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS orders (
      id TEXT PRIMARY KEY,
      listing_id TEXT NOT NULL REFERENCES marketplace_listings(id),
      batch_id TEXT NOT NULL REFERENCES batches(id),
      society_id TEXT NOT NULL REFERENCES societies(id),
      buyer_id TEXT NOT NULL REFERENCES users(id),
      buyer_name TEXT NOT NULL,
      quantity_kg REAL NOT NULL,
      unit_price REAL NOT NULL,
      total_price REAL NOT NULL,
      status TEXT NOT NULL CHECK(status IN ('PLACED', 'CONFIRMED', 'DISPATCHED', 'DELIVERED')),
      delivery_address TEXT NOT NULL,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS reuse_logs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      society_id TEXT NOT NULL REFERENCES societies(id),
      inventory_lot_id TEXT NOT NULL REFERENCES inventory_lots(id),
      batch_id TEXT NOT NULL REFERENCES batches(id),
      quantity_kg REAL NOT NULL,
      purpose TEXT NOT NULL,
      recorded_by TEXT NOT NULL,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS settings (
      society_id TEXT PRIMARY KEY REFERENCES societies(id),
      compost_yield_ratio REAL NOT NULL DEFAULT 0.2381,
      water_evap_ratio REAL NOT NULL DEFAULT 0.6310,
      co2_resp_ratio REAL NOT NULL DEFAULT 0.0905,
      rejects_ratio REAL NOT NULL DEFAULT 0.0404,
      co2e_saved_per_kg_waste REAL NOT NULL DEFAULT 0.58,
      stir_max_sec INTEGER NOT NULL DEFAULT 120,
      stir_cooldown_min INTEGER NOT NULL DEFAULT 30,
      water_max_sec INTEGER NOT NULL DEFAULT 30,
      water_max_ml_shot INTEGER NOT NULL DEFAULT 250,
      water_daily_limit_ml INTEGER NOT NULL DEFAULT 1000,
      water_cooldown_min INTEGER NOT NULL DEFAULT 15,
      dry_leaf_max_sec INTEGER NOT NULL DEFAULT 15,
      dry_leaf_cooldown_min INTEGER NOT NULL DEFAULT 20,
      neem_max_sec INTEGER NOT NULL DEFAULT 10,
      neem_cooldown_min INTEGER NOT NULL DEFAULT 60,
      motor_overcurrent_amps REAL NOT NULL DEFAULT 4.5,
      prelock_fill_pct REAL NOT NULL DEFAULT 85,
      min_harvest_age_days INTEGER NOT NULL DEFAULT 21,
      min_harvest_maturity_pct INTEGER NOT NULL DEFAULT 90,
      co2e_source_note TEXT NOT NULL DEFAULT 'IPCC / EPA organic waste landfill methane diversion assumption'
    );

    CREATE TABLE IF NOT EXISTS sensor_readings_hourly (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      unit_id TEXT NOT NULL REFERENCES units(id),
      slot_number INTEGER NOT NULL,
      hour_bucket TEXT NOT NULL,
      avg_temp_c REAL NOT NULL,
      avg_moisture_pct REAL NOT NULL,
      avg_weight_kg REAL NOT NULL,
      avg_motor_current_a REAL NOT NULL,
      sample_count INTEGER NOT NULL,
      source TEXT NOT NULL,
      UNIQUE(unit_id, slot_number, hour_bucket, source)
    );

    CREATE TABLE IF NOT EXISTS device_keys (
      id TEXT PRIMARY KEY,
      unit_id TEXT NOT NULL REFERENCES units(id),
      label TEXT NOT NULL,
      key_prefix TEXT NOT NULL,
      key_hash TEXT NOT NULL UNIQUE,
      status TEXT NOT NULL DEFAULT 'ACTIVE' CHECK(status IN ('ACTIVE', 'REVOKED')),
      created_by TEXT NOT NULL,
      created_at TEXT NOT NULL,
      revoked_at TEXT,
      last_used_at TEXT
    );

    CREATE TABLE IF NOT EXISTS device_commands (
      id TEXT PRIMARY KEY,
      unit_id TEXT NOT NULL REFERENCES units(id),
      slot_number INTEGER,
      command_type TEXT NOT NULL,
      payload_json TEXT NOT NULL,
      status TEXT NOT NULL CHECK(status IN ('queued', 'delivered', 'acked', 'executed', 'failed', 'timed_out')),
      requested_by TEXT NOT NULL,
      requested_role TEXT NOT NULL,
      automated INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL,
      delivered_at TEXT,
      acked_at TEXT,
      completed_at TEXT,
      expires_at TEXT NOT NULL,
      result_json TEXT
    );

    CREATE INDEX IF NOT EXISTS idx_device_commands_unit_status
      ON device_commands(unit_id, status, created_at ASC);

    CREATE TABLE IF NOT EXISTS device_configs (
      unit_id TEXT PRIMARY KEY REFERENCES units(id),
      config_json TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS bringup_checks (
      unit_id TEXT NOT NULL REFERENCES units(id),
      step_id TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'PENDING' CHECK(status IN ('PENDING', 'PASSED', 'FAILED')),
      measured_value TEXT,
      notes TEXT,
      updated_by TEXT,
      updated_at TEXT NOT NULL,
      PRIMARY KEY (unit_id, step_id)
    );

    CREATE TABLE IF NOT EXISTS autopilot_config (
      unit_id TEXT PRIMARY KEY,
      mode TEXT NOT NULL DEFAULT 'ASSIST' CHECK(mode IN ('OFF', 'ASSIST', 'AUTO')),
      enabled INTEGER NOT NULL DEFAULT 1,
      manual_pause_minutes INTEGER NOT NULL DEFAULT 30,
      rules_json TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS autopilot_pauses (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      unit_id TEXT NOT NULL REFERENCES units(id),
      slot_number INTEGER,
      actuator_type TEXT,
      paused_until TEXT NOT NULL,
      reason TEXT NOT NULL,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS autopilot_runs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      unit_id TEXT NOT NULL,
      slot_number INTEGER,
      rule_id TEXT NOT NULL,
      mode TEXT NOT NULL,
      dry_run INTEGER NOT NULL DEFAULT 0,
      status TEXT NOT NULL CHECK(status IN ('RECOMMENDED', 'EXECUTED', 'BLOCKED', 'DISMISSED', 'ESCALATED', 'DRY_RUN', 'INFO')),
      inputs_json TEXT NOT NULL,
      action_json TEXT NOT NULL,
      result_json TEXT NOT NULL,
      created_at TEXT NOT NULL,
      resolved_at TEXT
    );

    CREATE INDEX IF NOT EXISTS idx_autopilot_runs_unit_time
      ON autopilot_runs(unit_id, id DESC);

    CREATE TABLE IF NOT EXISTS platform_reports (
      id TEXT PRIMARY KEY,
      report_type TEXT NOT NULL CHECK(report_type IN ('DAILY_DIGEST', 'WEEKLY_IMPACT')),
      summary_json TEXT NOT NULL,
      created_at TEXT NOT NULL
    );
  `);

  ensureColumn(db, 'units', 'emergency_stop', 'INTEGER NOT NULL DEFAULT 0');
  ensureColumn(db, 'units', 'emergency_stop_reason', 'TEXT');
  ensureColumn(db, 'units', 'emergency_stop_at', 'TEXT');
  ensureColumn(db, 'units', 'emergency_stop_by', 'TEXT');
  ensureColumn(db, 'units', 'device_meta_json', 'TEXT');
  ensureColumn(
    db,
    'settings',
    'co2e_source_note',
    "TEXT NOT NULL DEFAULT 'IPCC / EPA organic waste landfill methane diversion assumption'"
  );
  ensureMarketplaceDraftSupport(db);

  return db;
}
