import crypto from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { defaultAiEngine } from '../ai/engine.js';
import { twinEvents } from './simulation.js';
import type { DeviceCommandRow, FaultCode, SettingsRow, SlotRow, UnitRow } from '../types.js';

export interface DeviceConfigShape {
  hx711ScaleFactor: number;
  hx711TareOffset: number;
  moistureDryAdc: number;
  moistureWetAdc: number;
  postIntervalSec: number;
  commandPollSec: number;
  heartbeatSec: number;
  slotMap: Record<string, number>;
  ds18b20Addresses: Record<string, string>;
}

export const DEFAULT_DEVICE_CONFIG: DeviceConfigShape = {
  hx711ScaleFactor: 2280.0,
  hx711TareOffset: 0,
  moistureDryAdc: 3100,
  moistureWetAdc: 1350,
  postIntervalSec: 30,
  commandPollSec: 5,
  heartbeatSec: 30,
  slotMap: { '1': 0, '2': 1, '3': 2, '4': 3, '5': 4, '6': 5, '7': 6 },
  ds18b20Addresses: { '1': '', '2': '', '3': '', '4': '', '5': '', '6': '', '7': '' },
};

export function getUnitDeviceConfig(db: DatabaseSync, unitId: string): {
  config: DeviceConfigShape;
  updatedAt: string;
} {
  const row = db
    .prepare('SELECT config_json, updated_at FROM device_configs WHERE unit_id = ?')
    .get(unitId) as { config_json: string; updated_at: string } | undefined;

  if (!row) {
    const nowIso = new Date().toISOString();
    db.prepare('INSERT OR IGNORE INTO device_configs (unit_id, config_json, updated_at) VALUES (?, ?, ?)').run(
      unitId,
      JSON.stringify(DEFAULT_DEVICE_CONFIG),
      nowIso
    );
    return { config: structuredClone(DEFAULT_DEVICE_CONFIG), updatedAt: nowIso };
  }

  try {
    const parsed = JSON.parse(row.config_json) as Partial<DeviceConfigShape>;
    return {
      config: {
        ...DEFAULT_DEVICE_CONFIG,
        ...parsed,
        slotMap: { ...DEFAULT_DEVICE_CONFIG.slotMap, ...(parsed.slotMap ?? {}) },
        ds18b20Addresses: { ...DEFAULT_DEVICE_CONFIG.ds18b20Addresses, ...(parsed.ds18b20Addresses ?? {}) },
      },
      updatedAt: row.updated_at,
    };
  } catch {
    return { config: structuredClone(DEFAULT_DEVICE_CONFIG), updatedAt: row.updated_at };
  }
}

export function updateUnitDeviceConfig(
  db: DatabaseSync,
  unitId: string,
  patch: Partial<DeviceConfigShape>
) {
  const { config: current } = getUnitDeviceConfig(db, unitId);
  const merged: DeviceConfigShape = {
    ...current,
    ...patch,
    slotMap: { ...current.slotMap, ...(patch.slotMap ?? {}) },
    ds18b20Addresses: { ...current.ds18b20Addresses, ...(patch.ds18b20Addresses ?? {}) },
  };
  const nowIso = new Date().toISOString();
  db.prepare(`
    INSERT INTO device_configs (unit_id, config_json, updated_at)
    VALUES (?, ?, ?)
    ON CONFLICT(unit_id) DO UPDATE SET config_json = excluded.config_json, updated_at = excluded.updated_at
  `).run(unitId, JSON.stringify(merged), nowIso);
  return { config: merged, updatedAt: nowIso };
}

export function buildEsp32ConfigPayload(db: DatabaseSync, unit: UnitRow) {
  const { config, updatedAt } = getUnitDeviceConfig(db, unit.id);
  const settings = db.prepare('SELECT * FROM settings WHERE society_id = ?').get(unit.society_id) as unknown as SettingsRow;

  return {
    unitId: unit.id,
    updatedAt,
    emergencyStop: unit.emergency_stop === 1,
    calibration: {
      hx711ScaleFactor: config.hx711ScaleFactor,
      hx711TareOffset: config.hx711TareOffset,
      moistureDryAdc: config.moistureDryAdc,
      moistureWetAdc: config.moistureWetAdc,
    },
    schedules: {
      postIntervalSec: config.postIntervalSec,
      commandPollSec: config.commandPollSec,
      heartbeatSec: config.heartbeatSec,
    },
    slotMap: config.slotMap,
    ds18b20Addresses: config.ds18b20Addresses,
    safetyLimits: {
      stirMaxSec: settings.stir_max_sec,
      stirCooldownMin: settings.stir_cooldown_min,
      waterMaxSec: settings.water_max_sec,
      waterMaxMlShot: settings.water_max_ml_shot,
      waterDailyLimitMl: settings.water_daily_limit_ml,
      waterCooldownMin: settings.water_cooldown_min,
      dryLeafMaxSec: settings.dry_leaf_max_sec,
      dryLeafCooldownMin: settings.dry_leaf_cooldown_min,
      neemMaxSec: settings.neem_max_sec,
      neemCooldownMin: settings.neem_cooldown_min,
      motorOvercurrentAmps: settings.motor_overcurrent_amps,
    },
  };
}

export interface IncomingReading {
  slot_number: number;
  temperature_c: number;
  moisture_pct: number;
  weight_kg?: number;
  motor_current_a?: number;
  door_open?: boolean;
  recorded_at?: string;
}

export function processReadingBatch(db: DatabaseSync, unit: UnitRow, rawReadings: IncomingReading[]) {
  // Sort chronologically so offline-buffer replays leave the latest reading on the live slot
  const sorted = [...rawReadings].sort((a, b) => {
    const tA = a.recorded_at ? Date.parse(a.recorded_at) : Date.now();
    const tB = b.recorded_at ? Date.parse(b.recorded_at) : Date.now();
    return tA - tB;
  });

  const nowMs = Date.now();
  const overrideUntil = new Date(nowMs + 10 * 60 * 1000).toISOString();
  const processed: Array<{
    slotNumber: number;
    recordedAt: string;
    faultCode: FaultCode;
    anomaliesCount: number;
  }> = [];

  for (const d of sorted) {
    const recordedAt = d.recorded_at ?? new Date().toISOString();
    const slot = db
      .prepare('SELECT * FROM slots WHERE unit_id = ? AND slot_number = ?')
      .get(unit.id, d.slot_number) as SlotRow | undefined;
    if (!slot) continue;

    const faultCode: FaultCode =
      d.temperature_c <= -50 || d.temperature_c > 110 || d.moisture_pct < 0 || d.moisture_pct > 100
        ? 'SENSOR_FAULT'
        : d.motor_current_a && d.motor_current_a > 4.5
        ? 'MOTOR_JAM'
        : 'NONE';

    const newWeight = d.weight_kg ?? slot.upper_weight_kg;
    const newCurrent = d.motor_current_a ?? slot.motor_current_a;

    if (typeof d.door_open === 'boolean') {
      db.prepare('UPDATE units SET door_open = ?, last_heartbeat_at = ? WHERE id = ?').run(
        d.door_open ? 1 : 0,
        new Date().toISOString(),
        unit.id
      );
    } else {
      db.prepare('UPDATE units SET last_heartbeat_at = ? WHERE id = ?').run(new Date().toISOString(), unit.id);
    }

    db.prepare(`
      UPDATE slots
      SET temp_c = ?, moisture_pct = ?, upper_weight_kg = ?, motor_current_a = ?,
          source = 'real_device', real_override_until = ?, last_reading_at = ?, fault_code = ?
      WHERE id = ?
    `).run(d.temperature_c, d.moisture_pct, newWeight, newCurrent, overrideUntil, recordedAt, faultCode, slot.id);

    db.prepare(`
      INSERT INTO sensor_readings (unit_id, slot_number, batch_id, temp_c, moisture_pct, weight_kg, motor_current_a, source, recorded_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, 'real_device', ?)
    `).run(unit.id, d.slot_number, slot.active_batch_id, d.temperature_c, d.moisture_pct, newWeight, newCurrent, recordedAt);

    if (slot.active_batch_id && faultCode !== 'SENSOR_FAULT') {
      db.prepare("UPDATE batches SET peak_temp_c = MAX(peak_temp_c, ?), data_source = 'real_device' WHERE id = ?").run(
        d.temperature_c,
        slot.active_batch_id
      );
    }

    db.prepare(`
      INSERT INTO processing_events (unit_id, slot_number, batch_id, event_type, actor_name, actor_role, status, details_json, source, created_at)
      VALUES (?, ?, ?, 'REAL_DEVICE_TELEMETRY', 'ESP32-S3 Edge Node', 'device', 'EXECUTED', ?, 'real_device', ?)
    `).run(
      unit.id,
      d.slot_number,
      slot.active_batch_id,
      JSON.stringify({
        temperatureC: d.temperature_c,
        moisturePct: d.moisture_pct,
        weightKg: newWeight,
        simulatorPausedUntil: overrideUntil,
        replayedTimestamp: Boolean(d.recorded_at),
      }),
      recordedAt
    );

    const updatedUnit = db.prepare('SELECT * FROM units WHERE id = ?').get(unit.id) as unknown as UnitRow;
    const updatedSlot = db.prepare('SELECT * FROM slots WHERE id = ?').get(slot.id) as unknown as SlotRow;
    const anomalies = defaultAiEngine.detectAnomalies({ unit: updatedUnit, slot: updatedSlot });

    for (const a of anomalies) {
      const exists = db
        .prepare("SELECT id FROM alerts WHERE unit_id = ? AND slot_number = ? AND code = ? AND resolved = 0")
        .get(unit.id, d.slot_number, a.code);
      if (!exists) {
        db.prepare(`
          INSERT INTO alerts (unit_id, slot_number, batch_id, severity, code, title, reason, recommendation, supporting_data_json, resolved, created_at)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?)
        `).run(
          unit.id,
          d.slot_number,
          slot.active_batch_id,
          a.severity,
          a.code,
          a.title,
          a.reason,
          a.recommendation,
          JSON.stringify(a.supportingData),
          recordedAt
        );
      }
    }

    processed.push({
      slotNumber: d.slot_number,
      recordedAt,
      faultCode,
      anomaliesCount: anomalies.length,
    });
  }

  twinEvents.emit(`unit:${unit.id}`, { type: 'real_reading', unitId: unit.id, count: processed.length });
  return {
    accepted: true,
    count: processed.length,
    unitId: unit.id,
    source: 'real_device' as const,
    simulatorPausedForSlotUntil: overrideUntil,
    processed,
  };
}

export function recordDeviceHeartbeat(
  db: DatabaseSync,
  unitId: string,
  payload: {
    firmwareVersion?: string;
    wifiRssi?: number;
    freeHeap?: number;
    uptimeSec?: number;
    doorOpen?: boolean;
    waterTankPct?: number;
    neemTankPct?: number;
    dryLeafHopperPct?: number;
    ds18b20DetectedAddresses?: string[];
  }
) {
  const nowIso = new Date().toISOString();
  const unit = db.prepare('SELECT * FROM units WHERE id = ?').get(unitId) as unknown as UnitRow;
  const prevMeta = unit.device_meta_json ? (JSON.parse(unit.device_meta_json) as Record<string, unknown>) : {};
  const nextMeta = { ...prevMeta, ...payload, lastHeartbeatAt: nowIso };

  db.prepare(`
    UPDATE units
    SET last_heartbeat_at = ?,
        device_meta_json = ?,
        door_open = COALESCE(?, door_open),
        water_tank_pct = COALESCE(?, water_tank_pct),
        neem_tank_pct = COALESCE(?, neem_tank_pct),
        dry_leaf_hopper_pct = COALESCE(?, dry_leaf_hopper_pct)
    WHERE id = ?
  `).run(
    nowIso,
    JSON.stringify(nextMeta),
    typeof payload.doorOpen === 'boolean' ? (payload.doorOpen ? 1 : 0) : null,
    payload.waterTankPct ?? null,
    payload.neemTankPct ?? null,
    payload.dryLeafHopperPct ?? null,
    unitId
  );

  db.prepare("UPDATE alerts SET resolved = 1 WHERE unit_id = ? AND code = 'STALE_UNIT_HEARTBEAT' AND resolved = 0").run(
    unitId
  );
  twinEvents.emit(`unit:${unitId}`, { type: 'heartbeat', unitId });

  return { ok: true, unitId, lastHeartbeatAt: nowIso, emergencyStop: unit.emergency_stop === 1 };
}

export function queueDeviceCommand(
  db: DatabaseSync,
  params: {
    unitId: string;
    slotNumber: number | null;
    commandType: string;
    payload: Record<string, unknown>;
    requestedBy: string;
    requestedRole: string;
    automated: boolean;
    ttlSeconds?: number;
    nowMs?: number;
  }
): DeviceCommandRow {
  const nowMs = params.nowMs ?? Date.now();
  const nowIso = new Date(nowMs).toISOString();
  const expiresAt = new Date(nowMs + (params.ttlSeconds ?? 120) * 1000).toISOString();
  const id = `CMD-${crypto.randomBytes(5).toString('hex')}`;

  db.prepare(`
    INSERT INTO device_commands (
      id, unit_id, slot_number, command_type, payload_json, status,
      requested_by, requested_role, automated, created_at, expires_at
    ) VALUES (?, ?, ?, ?, ?, 'queued', ?, ?, ?, ?, ?)
  `).run(
    id,
    params.unitId,
    params.slotNumber,
    params.commandType,
    JSON.stringify(params.payload),
    params.requestedBy,
    params.requestedRole,
    params.automated ? 1 : 0,
    nowIso,
    expiresAt
  );

  return db.prepare('SELECT * FROM device_commands WHERE id = ?').get(id) as unknown as DeviceCommandRow;
}

export function deliverQueuedCommands(db: DatabaseSync, unitId: string, nowMs = Date.now()) {
  sweepTimedOutDeviceCommands(db, nowMs);
  const nowIso = new Date(nowMs).toISOString();
  const unit = db.prepare('SELECT emergency_stop FROM units WHERE id = ?').get(unitId) as { emergency_stop: number } | undefined;
  if (unit?.emergency_stop === 1) {
    return [];
  }

  const queued = db
    .prepare("SELECT * FROM device_commands WHERE unit_id = ? AND status = 'queued' AND expires_at > ? ORDER BY created_at ASC LIMIT 10")
    .all(unitId, nowIso) as unknown as DeviceCommandRow[];

  for (const cmd of queued) {
    db.prepare("UPDATE device_commands SET status = 'delivered', delivered_at = ? WHERE id = ?").run(nowIso, cmd.id);
  }
  return queued.map((c) => ({
    id: c.id,
    slotNumber: c.slot_number,
    commandType: c.command_type,
    payload: JSON.parse(c.payload_json),
    status: 'delivered',
    createdAt: c.created_at,
    expiresAt: c.expires_at,
  }));
}

export function ackDeviceCommand(
  db: DatabaseSync,
  unitId: string,
  commandId: string,
  ack: { status: 'acked' | 'executed' | 'failed'; result?: Record<string, unknown>; error?: string },
  nowMs = Date.now()
) {
  const cmd = db
    .prepare('SELECT * FROM device_commands WHERE id = ? AND unit_id = ?')
    .get(commandId, unitId) as DeviceCommandRow | undefined;
  if (!cmd) return null;

  const nowIso = new Date(nowMs).toISOString();
  const ackedAt = cmd.acked_at ?? nowIso;
  const completedAt = ack.status === 'executed' || ack.status === 'failed' ? nowIso : cmd.completed_at;
  const resultJson = JSON.stringify({ ...(ack.result ?? {}), error: ack.error });

  db.prepare(`
    UPDATE device_commands
    SET status = ?, acked_at = ?, completed_at = ?, result_json = ?
    WHERE id = ?
  `).run(ack.status, ackedAt, completedAt, resultJson, commandId);

  if (ack.status === 'executed' || ack.status === 'failed') {
    db.prepare(`
      INSERT INTO processing_events (unit_id, slot_number, batch_id, event_type, actor_name, actor_role, status, details_json, source, created_at)
      VALUES (?, ?, NULL, ?, 'ESP32-S3 Edge Node', 'device', ?, ?, 'real_device', ?)
    `).run(
      unitId,
      cmd.slot_number,
      cmd.command_type,
      ack.status === 'executed' ? 'EXECUTED' : 'BLOCKED',
      JSON.stringify({ commandId, lifecycle: ack.status, result: ack.result ?? {}, error: ack.error }),
      nowIso
    );
    twinEvents.emit(`unit:${unitId}`, { type: 'actuator', unitId, commandId });
  }

  return db.prepare('SELECT * FROM device_commands WHERE id = ?').get(commandId) as unknown as DeviceCommandRow;
}

export function sweepTimedOutDeviceCommands(db: DatabaseSync, nowMs = Date.now()): number {
  const nowIso = new Date(nowMs).toISOString();
  const res = db
    .prepare(
      "UPDATE device_commands SET status = 'timed_out', completed_at = ? WHERE status IN ('queued', 'delivered') AND expires_at <= ?"
    )
    .run(nowIso, nowIso);
  return Number(res.changes);
}

export function runTelemetryRetention(db: DatabaseSync, nowMs = Date.now()): { rolledUp: number; deleted: number } {
  const cutoffIso = new Date(nowMs - 7 * 24 * 3600 * 1000).toISOString();
  const oldRows = db
    .prepare(
      `SELECT unit_id, slot_number, substr(recorded_at, 1, 13) || ':00:00.000Z' as hour_bucket,
              ROUND(AVG(temp_c), 2) as avg_temp_c,
              ROUND(AVG(moisture_pct), 2) as avg_moisture_pct,
              ROUND(AVG(weight_kg), 2) as avg_weight_kg,
              ROUND(AVG(motor_current_a), 2) as avg_motor_current_a,
              COUNT(*) as sample_count,
              source
       FROM sensor_readings
       WHERE recorded_at < ?
       GROUP BY unit_id, slot_number, hour_bucket, source`
    )
    .all(cutoffIso) as Array<{
    unit_id: string;
    slot_number: number;
    hour_bucket: string;
    avg_temp_c: number;
    avg_moisture_pct: number;
    avg_weight_kg: number;
    avg_motor_current_a: number;
    sample_count: number;
    source: string;
  }>;

  const upsert = db.prepare(`
    INSERT INTO sensor_readings_hourly (
      unit_id, slot_number, hour_bucket, avg_temp_c, avg_moisture_pct, avg_weight_kg, avg_motor_current_a, sample_count, source
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(unit_id, slot_number, hour_bucket, source) DO UPDATE SET
      avg_temp_c = excluded.avg_temp_c,
      avg_moisture_pct = excluded.avg_moisture_pct,
      avg_weight_kg = excluded.avg_weight_kg,
      avg_motor_current_a = excluded.avg_motor_current_a,
      sample_count = excluded.sample_count
  `);

  for (const r of oldRows) {
    upsert.run(
      r.unit_id,
      r.slot_number,
      r.hour_bucket,
      r.avg_temp_c,
      r.avg_moisture_pct,
      r.avg_weight_kg,
      r.avg_motor_current_a,
      r.sample_count,
      r.source
    );
  }

  const del = db.prepare('DELETE FROM sensor_readings WHERE recorded_at < ?').run(cutoffIso);
  return { rolledUp: oldRows.length, deleted: Number(del.changes) };
}

export const BRINGUP_STEPS: Array<{ id: string; title: string; category: string; instructions: string }> = [
  { id: 'power_rails', title: '1. Power Rails & Buck Converter Check', category: 'Power', instructions: 'Verify 24V motor supply, 5V relay rail, and stable 3.3V ESP32-S3 logic rail before connecting probes.' },
  { id: 'wifi_portal', title: '2. Wi-Fi Captive Portal & Heartbeat', category: 'Connectivity', instructions: 'Provision SSID, server URL, and provisioned X-Device-Key via CompostIQ-Setup AP; confirm online heartbeat.' },
  { id: 'ds18b20_bus', title: '3. DS18B20 1-Wire Probe Discovery', category: 'Sensors', instructions: 'Verify 4.7kΩ pull-up on GPIO15 and map each 64-bit ROM address to Slots 1–7 (no -127°C faults).' },
  { id: 'moisture_cal', title: '4. Capacitive Moisture Dry/Wet Calibration', category: 'Sensors', instructions: 'Record dry-air ADC (~3100) and submerged-wet ADC (~1350) via CD74HC4067 mux on ADC1 GPIO1 and save to config.' },
  { id: 'hx711_cal', title: '5. HX711 Load Cell Tare & Known-Weight Calibration', category: 'Sensors', instructions: 'Tare empty platform, place a known 2.0 kg test weight, and tune hx711ScaleFactor until reading matches within ±0.05 kg.' },
  { id: 'actuator_pulses', title: '6. Actuator Relay Pulse Test', category: 'Actuators', instructions: 'Pulse Stir, Water Pump, Dry-Leaf Auger, and Neem Mist relays sequentially and verify command ack lifecycle.' },
  { id: 'door_interlock', title: '7. Magnetic Reed Door Interlock Test', category: 'Safety', instructions: 'Open service door -> confirm reed switch reads HIGH and blocks Stir/Spray commands with DOOR_OPEN.' },
  { id: 'estop_test', title: '8. Hardware & Global Emergency Stop Test', category: 'Safety', instructions: 'Engage Emergency Stop -> confirm all relays drop immediately and Autopilot halts until cleared.' },
];

export function getBringupChecklist(db: DatabaseSync, unitId: string) {
  const rows = db
    .prepare('SELECT * FROM bringup_checks WHERE unit_id = ?')
    .all(unitId) as Array<{
    step_id: string;
    status: 'PENDING' | 'PASSED' | 'FAILED';
    measured_value: string | null;
    notes: string | null;
    updated_by: string | null;
    updated_at: string;
  }>;
  const map = new Map(rows.map((r) => [r.step_id, r]));
  return BRINGUP_STEPS.map((s) => {
    const saved = map.get(s.id);
    return {
      ...s,
      status: saved?.status ?? 'PENDING',
      measuredValue: saved?.measured_value ?? '',
      notes: saved?.notes ?? '',
      updatedBy: saved?.updated_by ?? null,
      updatedAt: saved?.updated_at ?? null,
    };
  });
}

export function updateBringupStep(
  db: DatabaseSync,
  unitId: string,
  stepId: string,
  patch: { status: 'PENDING' | 'PASSED' | 'FAILED'; measuredValue?: string; notes?: string },
  actorName: string
) {
  const nowIso = new Date().toISOString();
  db.prepare(`
    INSERT INTO bringup_checks (unit_id, step_id, status, measured_value, notes, updated_by, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(unit_id, step_id) DO UPDATE SET
      status = excluded.status,
      measured_value = excluded.measured_value,
      notes = excluded.notes,
      updated_by = excluded.updated_by,
      updated_at = excluded.updated_at
  `).run(unitId, stepId, patch.status, patch.measuredValue ?? null, patch.notes ?? null, actorName, nowIso);
  return getBringupChecklist(db, unitId);
}
