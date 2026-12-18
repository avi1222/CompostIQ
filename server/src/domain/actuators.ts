import type { DatabaseSync } from 'node:sqlite';
import { evaluateActuatorCommand, type ActuatorType, type InterlockResult } from './interlocks.js';
import { queueDeviceCommand } from './hardware.js';
import { twinEvents } from './simulation.js';
import type { SettingsRow, SlotRow, UnitRow } from '../types.js';

export interface ExecuteActuatorInput {
  unitId: string;
  slotNumber: number;
  type: ActuatorType | 'SWEEP_REJECTS';
  durationSec?: number;
  amount?: number;
  simulatedMotorCurrentA?: number;
  actorName: string;
  actorRole: string;
  automated?: boolean;
  ruleId?: string;
  nowMs?: number;
}

export interface ExecuteActuatorOutcome extends InterlockResult {
  httpStatus: number;
  commandId?: string;
  commandLifecycle?: string;
  beforeMoisturePct?: number;
  afterMoisturePct?: number;
  afterTempC?: number;
  moistureImproved?: boolean;
}

export function getUnitManualPauseMinutes(db: DatabaseSync, unitId: string): number {
  const row = db
    .prepare('SELECT manual_pause_minutes FROM autopilot_config WHERE unit_id = ?')
    .get(unitId) as { manual_pause_minutes: number } | undefined;
  return row?.manual_pause_minutes ?? 30;
}

export function recordManualAutopilotPause(
  db: DatabaseSync,
  unitId: string,
  slotNumber: number,
  actuatorType: string,
  nowMs: number
): string {
  const pauseMin = getUnitManualPauseMinutes(db, unitId);
  const pausedUntil = new Date(nowMs + pauseMin * 60_000).toISOString();
  const createdAt = new Date(nowMs).toISOString();
  db.prepare(
    'DELETE FROM autopilot_pauses WHERE unit_id = ? AND slot_number = ? AND actuator_type = ?'
  ).run(unitId, slotNumber, actuatorType);
  db.prepare(
    'INSERT INTO autopilot_pauses (unit_id, slot_number, actuator_type, paused_until, reason, created_at) VALUES (?, ?, ?, ?, ?, ?)'
  ).run(
    unitId,
    slotNumber,
    actuatorType,
    pausedUntil,
    `Manual ${actuatorType} on Slot ${slotNumber} paused autopilot for ${pauseMin} min`,
    createdAt
  );
  return pausedUntil;
}

export function executeActuatorAction(db: DatabaseSync, input: ExecuteActuatorInput): ExecuteActuatorOutcome {
  const nowMs = input.nowMs ?? Date.now();
  const nowIso = new Date(nowMs).toISOString();
  const unit = db.prepare('SELECT * FROM units WHERE id = ?').get(input.unitId) as UnitRow | undefined;
  if (!unit) {
    return { allowed: false, status: 'BLOCKED', reason: 'Unit not found', httpStatus: 404 };
  }

  const slot = db
    .prepare('SELECT * FROM slots WHERE unit_id = ? AND slot_number = ?')
    .get(input.unitId, input.slotNumber) as SlotRow | undefined;
  if (!slot) {
    return { allowed: false, status: 'BLOCKED', reason: 'Slot not found', httpStatus: 404 };
  }

  // Record manual pause whenever human triggers an actuator
  if (!input.automated) {
    recordManualAutopilotPause(db, input.unitId, input.slotNumber, input.type, nowMs);
  }

  if (input.type === 'SWEEP_REJECTS') {
    if (unit.emergency_stop === 1) {
      return {
        allowed: false,
        status: 'BLOCKED',
        interlockCode: 'EMERGENCY_STOP',
        reason: 'Blocked by Emergency Stop.',
        httpStatus: 409,
      };
    }
    const sweptKg = slot.trapped_rejects_kg;
    db.prepare('UPDATE units SET dry_bay_weight_kg = ROUND(dry_bay_weight_kg + ?, 2) WHERE id = ?').run(
      sweptKg,
      input.unitId
    );
    db.prepare('UPDATE slots SET trapped_rejects_kg = 0, trapped_rejects_desc = NULL WHERE id = ?').run(slot.id);
    db.prepare("UPDATE alerts SET resolved = 1 WHERE unit_id = ? AND slot_number = ? AND code = 'SIEVE_SWEEP_DUE'").run(
      input.unitId,
      input.slotNumber
    );
    db.prepare(`
      INSERT INTO processing_events (unit_id, slot_number, batch_id, event_type, actor_name, actor_role, status, details_json, source, created_at)
      VALUES (?, ?, ?, 'SIEVE_REJECTS_SWEPT', ?, ?, 'EXECUTED', ?, ?, ?)
    `).run(
      input.unitId,
      input.slotNumber,
      slot.active_batch_id,
      input.actorName,
      input.actorRole,
      JSON.stringify({ sweptKg, automated: Boolean(input.automated), ruleId: input.ruleId }),
      slot.source,
      nowIso
    );
    twinEvents.emit(`unit:${input.unitId}`, { type: 'actuator', unitId: input.unitId });
    return {
      allowed: true,
      status: 'EXECUTED',
      reason: `Swept ${sweptKg.toFixed(2)} kg trapped rejects into Front Dry Waste Bay.`,
      httpStatus: 200,
    };
  }

  const settings = db
    .prepare('SELECT * FROM settings WHERE society_id = ?')
    .get(unit.society_id) as unknown as SettingsRow;

  const lastRunRow = db
    .prepare(
      "SELECT created_at FROM processing_events WHERE unit_id = ? AND slot_number = ? AND event_type = ? AND status = 'EXECUTED' ORDER BY id DESC LIMIT 1"
    )
    .get(input.unitId, input.slotNumber, input.type) as { created_at: string } | undefined;

  const since24hIso = new Date(nowMs - 24 * 3600 * 1000).toISOString();
  const waterEvents = db
    .prepare(
      "SELECT details_json FROM processing_events WHERE unit_id = ? AND event_type = 'WATER_SPRAY' AND status = 'EXECUTED' AND created_at >= ?"
    )
    .all(input.unitId, since24hIso) as Array<{ details_json: string }>;

  const waterUsedLast24hMl = waterEvents.reduce((acc, ev) => {
    try {
      const parsedDetails = JSON.parse(ev.details_json) as { amountMl?: number };
      return acc + (parsedDetails.amountMl ?? 0);
    } catch {
      return acc;
    }
  }, 0);

  const durationSec = input.durationSec ?? 20;
  const evaluation = evaluateActuatorCommand(
    {
      type: input.type,
      durationSec,
      amount: input.amount,
      simulatedMotorCurrentA: input.simulatedMotorCurrentA,
    },
    {
      unit,
      slot,
      settings,
      lastRunAtIso: lastRunRow?.created_at ?? null,
      waterUsedLast24hMl,
      nowMs,
    }
  );

  if (!evaluation.allowed) {
    db.prepare(`
      INSERT INTO processing_events (unit_id, slot_number, batch_id, event_type, actor_name, actor_role, status, details_json, source, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      input.unitId,
      input.slotNumber,
      slot.active_batch_id,
      input.type,
      input.actorName,
      input.actorRole,
      evaluation.status,
      JSON.stringify({
        interlockCode: evaluation.interlockCode,
        reason: evaluation.reason,
        automated: Boolean(input.automated),
        ruleId: input.ruleId,
      }),
      slot.source,
      nowIso
    );

    if (evaluation.status === 'AUTO_REVERSED') {
      db.prepare(`
        INSERT INTO alerts (unit_id, slot_number, batch_id, severity, code, title, reason, recommendation, supporting_data_json, resolved, created_at)
        VALUES (?, ?, ?, 'critical', 'MOTOR_OVERCURRENT', ?, ?, ?, ?, 0, ?)
      `).run(
        input.unitId,
        input.slotNumber,
        slot.active_batch_id,
        `Motor Auto-Reversed on Slot ${input.slotNumber}`,
        evaluation.reason,
        'Open service door, inspect paddles for hard shell/obstruction, then clear fault.',
        JSON.stringify({ thresholdA: settings.motor_overcurrent_amps }),
        nowIso
      );
    }

    twinEvents.emit(`unit:${input.unitId}`, { type: 'interlock', unitId: input.unitId });
    return { ...evaluation, httpStatus: 409 };
  }

  const beforeMoisture = slot.moisture_pct;
  const cmdRow = queueDeviceCommand(db, {
    unitId: input.unitId,
    slotNumber: input.slotNumber,
    commandType: input.type,
    payload: { durationSec, amount: input.amount },
    requestedBy: input.actorName,
    requestedRole: input.actorRole,
    automated: Boolean(input.automated),
    nowMs,
  });

  // If this slot is driven by real ESP32 hardware, leave command in 'queued' for HTTP polling
  if (slot.source === 'real_device') {
    db.prepare(`
      INSERT INTO processing_events (unit_id, slot_number, batch_id, event_type, actor_name, actor_role, status, details_json, source, created_at)
      VALUES (?, ?, ?, ?, ?, ?, 'SCHEDULED', ?, 'real_device', ?)
    `).run(
      input.unitId,
      input.slotNumber,
      slot.active_batch_id,
      input.type,
      input.actorName,
      input.actorRole,
      JSON.stringify({ commandId: cmdRow.id, durationSec, amount: input.amount, automated: Boolean(input.automated), lifecycle: 'queued' }),
      nowIso
    );
    twinEvents.emit(`unit:${input.unitId}`, { type: 'actuator', unitId: input.unitId, commandId: cmdRow.id });
    return {
      allowed: true,
      status: 'EXECUTED',
      reason: `${input.type} queued for ESP32-S3 (${cmdRow.id}). Device will poll and ack.`,
      httpStatus: 202,
      commandId: cmdRow.id,
      commandLifecycle: 'queued',
    };
  }

  // Simulated slot: transition command virtually through queued -> delivered -> acked -> executed
  db.prepare(`
    UPDATE device_commands
    SET status = 'executed', delivered_at = ?, acked_at = ?, completed_at = ?, result_json = ?
    WHERE id = ?
  `).run(nowIso, nowIso, nowIso, JSON.stringify({ virtualExecution: true }), cmdRow.id);

  let afterMoisture = beforeMoisture;
  let afterTemp = slot.temp_c;
  const details: Record<string, unknown> = {
    commandId: cmdRow.id,
    durationSec,
    automated: Boolean(input.automated),
    ruleId: input.ruleId,
  };

  if (input.type === 'WATER_SPRAY') {
    const ml = input.amount ?? 150;
    afterMoisture = Number(Math.min(72, beforeMoisture + ml * 0.065).toFixed(1));
    details.amountMl = ml;
    db.prepare('UPDATE units SET water_tank_pct = MAX(0, ROUND(water_tank_pct - ?, 1)) WHERE id = ?').run(
      ml * 0.015,
      input.unitId
    );
    db.prepare(
      "UPDATE slots SET moisture_pct = ?, fault_code = CASE WHEN ? >= 40 THEN 'NONE' ELSE fault_code END WHERE id = ?"
    ).run(afterMoisture, afterMoisture, slot.id);
    if (afterMoisture >= 40) {
      db.prepare("UPDATE alerts SET resolved = 1 WHERE unit_id = ? AND slot_number = ? AND code = 'TOO_DRY'").run(
        input.unitId,
        input.slotNumber
      );
    }
  } else if (input.type === 'DRY_LEAF_DOSE') {
    const grams = input.amount ?? 250;
    afterMoisture = Number(Math.max(42, beforeMoisture - grams * 0.045).toFixed(1));
    details.amountGrams = grams;
    db.prepare('UPDATE units SET dry_leaf_hopper_pct = MAX(0, ROUND(dry_leaf_hopper_pct - ?, 1)) WHERE id = ?').run(
      grams * 0.012,
      input.unitId
    );
    db.prepare(
      "UPDATE slots SET moisture_pct = ?, fault_code = CASE WHEN ? <= 65 THEN 'NONE' ELSE fault_code END WHERE id = ?"
    ).run(afterMoisture, afterMoisture, slot.id);
    if (afterMoisture <= 65) {
      db.prepare("UPDATE alerts SET resolved = 1 WHERE unit_id = ? AND slot_number = ? AND code = 'TOO_WET'").run(
        input.unitId,
        input.slotNumber
      );
    }
  } else if (input.type === 'STIR') {
    afterTemp = Number((slot.temp_c > 68 ? slot.temp_c - 3.5 : slot.temp_c + 0.6).toFixed(1));
    afterMoisture = Number((beforeMoisture - 0.8).toFixed(1));
    db.prepare(
      "UPDATE slots SET temp_c = ?, moisture_pct = ?, fault_code = CASE WHEN ? <= 68 AND fault_code = 'OVERHEATING' THEN 'NONE' ELSE fault_code END WHERE id = ?"
    ).run(afterTemp, afterMoisture, afterTemp, slot.id);
    if (afterTemp <= 68) {
      db.prepare("UPDATE alerts SET resolved = 1 WHERE unit_id = ? AND slot_number = ? AND code = 'OVERHEATING'").run(
        input.unitId,
        input.slotNumber
      );
    }
  } else if (input.type === 'NEEM_MIST') {
    db.prepare('UPDATE units SET neem_tank_pct = MAX(0, ROUND(neem_tank_pct - 1.5, 1)) WHERE id = ?').run(input.unitId);
    details.repellent = 'Natural Neem & Citronella Mist';
  }

  db.prepare(`
    INSERT INTO processing_events (unit_id, slot_number, batch_id, event_type, actor_name, actor_role, status, details_json, source, created_at)
    VALUES (?, ?, ?, ?, ?, ?, 'EXECUTED', ?, ?, ?)
  `).run(
    input.unitId,
    input.slotNumber,
    slot.active_batch_id,
    input.type,
    input.actorName,
    input.actorRole,
    JSON.stringify(details),
    slot.source,
    nowIso
  );

  let moistureImproved: boolean | undefined;
  if (input.type === 'WATER_SPRAY' || input.type === 'DRY_LEAF_DOSE' || input.type === 'STIR') {
    const recheckIso = new Date(nowMs + 500).toISOString();
    if (input.type === 'WATER_SPRAY') {
      moistureImproved = afterMoisture > beforeMoisture && afterMoisture >= 38;
    } else if (input.type === 'DRY_LEAF_DOSE') {
      moistureImproved = afterMoisture < beforeMoisture && afterMoisture <= 66;
    } else {
      moistureImproved = afterMoisture >= 40 && afterMoisture <= 65;
    }

    db.prepare(`
      INSERT INTO processing_events (unit_id, slot_number, batch_id, event_type, actor_name, actor_role, status, details_json, source, created_at)
      VALUES (?, ?, ?, 'MOISTURE_RECHECK', 'Sensor Loop', 'system', 'EXECUTED', ?, ?, ?)
    `).run(
      input.unitId,
      input.slotNumber,
      slot.active_batch_id,
      JSON.stringify({
        triggerAction: input.type,
        beforeMoisturePct: beforeMoisture,
        afterMoisturePct: afterMoisture,
        improved: moistureImproved,
        automated: Boolean(input.automated),
        status: afterMoisture >= 42 && afterMoisture <= 65 ? 'Optimal 42-65%' : 'Follow-up monitoring',
      }),
      slot.source,
      recheckIso
    );
  }

  twinEvents.emit(`unit:${input.unitId}`, { type: 'actuator', unitId: input.unitId, slotNumber: input.slotNumber });

  return {
    ...evaluation,
    httpStatus: 200,
    commandId: cmdRow.id,
    commandLifecycle: 'executed',
    beforeMoisturePct: beforeMoisture,
    afterMoisturePct: afterMoisture,
    afterTempC: afterTemp,
    moistureImproved,
  };
}
