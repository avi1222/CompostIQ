import { EventEmitter } from 'node:events';
import { DatabaseSync } from 'node:sqlite';
import type { BatchRow, DrawerRow, FaultCode, SettingsRow, SlotRow, UnitRow } from '../types.js';
import { defaultAiEngine } from '../ai/engine.js';
import { evaluateHarvestLock } from './harvestLock.js';

export const twinEvents = new EventEmitter();
twinEvents.setMaxListeners(100);

// Throttle simulated sensor_readings inserts to once every 30s per slot (live slot values still update every tick)
const lastSimReadingPersistMs = new Map<string, number>();

// Exact clockwise loop on Blueprint 2x4 grid:
// Back row (row 0): (0,0)=Slot5, (0,1)=Slot6, (0,2)=Slot7, (0,3)=NULL
// Front row (row 1): (1,0)=Slot4, (1,1)=Slot3, (1,2)=Slot2, (1,3)=Slot1 (IN)
const RING_COORDS: Array<{ row: number; col: number }> = [
  { row: 1, col: 3 }, // Day 1 -> Slot 1 (under Fixed Intake)
  { row: 1, col: 2 }, // Day 2 -> Slot 2
  { row: 1, col: 1 }, // Day 3 -> Slot 3
  { row: 1, col: 0 }, // Day 4 -> Slot 4
  { row: 0, col: 0 }, // Day 5 -> Slot 5
  { row: 0, col: 1 }, // Day 6 -> Slot 6
  { row: 0, col: 2 }, // Day 7 -> Slot 7 (next to NULL at 0,3)
];

function formatBatchId(dateIso: string, suffix: string): string {
  const d = new Date(dateIso);
  const yy = String(d.getUTCFullYear()).slice(-2);
  const mm = String(d.getUTCMonth() + 1).padStart(2, '0');
  const dd = String(d.getUTCDate()).padStart(2, '0');
  const rand = String(Math.floor(10 + Math.random() * 89));
  return `CIQ-${yy}${mm}${dd}-${suffix}-${rand}`;
}

export function performDailyShift(db: DatabaseSync, unitId: string, actorName = '24h Shift Controller') {
  const unit = db.prepare('SELECT * FROM units WHERE id = ?').get(unitId) as UnitRow | undefined;
  if (!unit) throw new Error(`Unit ${unitId} not found`);

  const settings = db.prepare('SELECT * FROM settings WHERE society_id = ?').get(unit.society_id) as unknown as SettingsRow;
  const slots = db.prepare('SELECT * FROM slots WHERE unit_id = ? ORDER BY day_in_cycle ASC').all(unitId) as unknown as SlotRow[];
  const drawers = db.prepare('SELECT * FROM drawers WHERE unit_id = ?').all(unitId) as unknown as DrawerRow[];

  const nextClock = new Date(Date.parse(unit.sim_clock_iso) + 24 * 3600 * 1000).toISOString();

  // Advance existing curing / ready drawers by +1 day and re-evaluate maturity
  for (const drw of drawers) {
    if (!drw.batch_id) continue;
    const batch = db.prepare('SELECT * FROM batches WHERE id = ?').get(drw.batch_id) as BatchRow | undefined;
    if (!batch || batch.stage === 'Harvested') continue;

    const newAge = batch.age_days + 1;
    const newPostDrop = drw.post_drop_curing_days + 1;
    const curTemp = Math.max(29.5, 42 - newAge * 0.45);
    const est = defaultAiEngine.estimateMaturity({
      batch: { ...batch, age_days: newAge },
      currentTempC: curTemp,
      currentMoisturePct: 45,
      stirEventsCount: 4,
    });

    let newStage = batch.stage;
    let readyAt = batch.ready_at;
    if (
      drw.fill_pct >= settings.prelock_fill_pct &&
      newAge >= settings.min_harvest_age_days &&
      est.scorePct >= settings.min_harvest_maturity_pct &&
      batch.stage !== 'Ready for Harvest'
    ) {
      newStage = 'Ready for Harvest';
      readyAt = nextClock;
    }

    db.prepare('UPDATE batches SET age_days = ?, stage = ?, ready_at = ? WHERE id = ?').run(
      newAge,
      newStage,
      readyAt,
      batch.id
    );
    db.prepare('UPDATE drawers SET post_drop_curing_days = ? WHERE id = ?').run(newPostDrop, drw.id);

    const updatedBatch = db.prepare('SELECT * FROM batches WHERE id = ?').get(batch.id) as unknown as BatchRow;
    const lock = evaluateHarvestLock({ ...drw, post_drop_curing_days: newPostDrop }, updatedBatch, est.scorePct, settings);
    if (lock.preLocked && newStage === 'Ready for Harvest' && updatedBatch.inspection_status === 'PENDING') {
      const existsAlert = db
        .prepare("SELECT id FROM alerts WHERE unit_id = ? AND batch_id = ? AND code = 'DRAWER_READY_INSPECTION' AND resolved = 0")
        .get(unitId, batch.id);
      if (!existsAlert) {
        db.prepare(`
          INSERT INTO alerts (unit_id, slot_number, batch_id, severity, code, title, reason, recommendation, supporting_data_json, resolved, created_at)
          VALUES (?, NULL, ?, 'info', 'DRAWER_READY_INSPECTION', ?, ?, ?, ?, 0, ?)
        `).run(
          unitId,
          batch.id,
          `Drawer ${drw.drawer_code} Ready for Inspection`,
          `Batch ${batch.id} reached ${drw.fill_pct.toFixed(0)}% fill and ${newAge}d curing.`,
          'Inspect compost and approve harvest to unlock drawer.',
          JSON.stringify({ fillPct: drw.fill_pct, ageDays: newAge, aiMaturityEstimatePct: est.scorePct }),
          nextClock
        );
      }
    }
  }

  // Pick a target curing drawer that is NOT pre-locked (<85%) for sifting Days 6–7
  const availableDrawer =
    drawers.find((d) => d.fill_pct < settings.prelock_fill_pct && d.batch_id) ??
    drawers.find((d) => d.fill_pct < settings.prelock_fill_pct) ??
    drawers[0];

  // Shift each compartment through the 2x4 ring (Slot 7 exits via NULL into Slot 1 position)
  for (const s of slots) {
    const isOldDay7 = s.day_in_cycle === 7;
    if (isOldDay7) {
      // Sift remaining fine compost into non-prelocked lower drawer if any
      if (s.upper_weight_kg > 0.2 && availableDrawer && availableDrawer.fill_pct < settings.prelock_fill_pct) {
        const siftedKg = Number(Math.max(0, s.upper_weight_kg * 0.45 - s.trapped_rejects_kg).toFixed(2));
        const newDrwWeight = Number(Math.min(availableDrawer.capacity_kg, availableDrawer.current_weight_kg + siftedKg).toFixed(2));
        const newFill = Number(((newDrwWeight / availableDrawer.capacity_kg) * 100).toFixed(1));
        const preLocked = newFill >= settings.prelock_fill_pct ? 1 : 0;
        db.prepare(
          'UPDATE drawers SET current_weight_kg = ?, fill_pct = ?, pre_locked = ?, post_drop_curing_days = 0, last_sift_at = ? WHERE id = ?'
        ).run(newDrwWeight, newFill, preLocked, nextClock, availableDrawer.id);
      }

      // Close out upper-tray batch as Curing (moved to lower drawer) if active
      if (s.active_batch_id) {
        db.prepare(
          "UPDATE batches SET stage = 'Curing', curing_started_at = COALESCE(curing_started_at, ?), slot_number = NULL WHERE id = ? AND stage = 'Active'"
        ).run(nextClock, s.active_batch_id);
      }

      // Create fresh empty Day-1 batch under Slot 1 intake
      const newBatchId = formatBatchId(nextClock, `S${s.slot_number}`);
      db.prepare(`
        INSERT INTO batches (
          id, society_id, unit_id, slot_number, drawer_id, stage, waste_type, source_label,
          starting_weight_kg, predicted_output_kg, age_days, peak_temp_c, created_at,
          inspection_status, operator_approved, data_source
        ) VALUES (?, ?, ?, ?, ?, 'Active', 'Daily Kitchen Organic Waste', 'Society Intake Slot 1', 0, 0, 1, 30.0, ?, 'PENDING', 0, 'simulated')
      `).run(newBatchId, unit.society_id, unitId, s.slot_number, availableDrawer.id, nextClock);

      const coord = RING_COORDS[0];
      db.prepare(`
        UPDATE slots
        SET grid_row = ?, grid_col = ?, day_in_cycle = 1, sieve_open = 0,
            trapped_rejects_kg = 0, trapped_rejects_desc = NULL, upper_weight_kg = 0,
            active_batch_id = ?, lower_drawer_id = ?, temp_c = 30.5, moisture_pct = 55,
            motor_current_a = 1.6, fault_code = 'NONE', last_reading_at = ?
        WHERE id = ?
      `).run(coord.row, coord.col, newBatchId, availableDrawer.id, nextClock, s.id);
    } else {
      const nextDay = s.day_in_cycle + 1;
      const coord = RING_COORDS[nextDay - 1];
      const sieveOpen = nextDay >= 6 ? 1 : 0;

      // Simulate Day 6->7 sifting drop into lower drawer if not prelocked
      let newUpperWeight = s.upper_weight_kg;
      if (sieveOpen && availableDrawer && availableDrawer.fill_pct < settings.prelock_fill_pct && s.upper_weight_kg > 0.5) {
        const dropKg = Number((s.upper_weight_kg * 0.28).toFixed(2));
        newUpperWeight = Number(Math.max(0.4, s.upper_weight_kg - dropKg).toFixed(2));
        const newDrwWeight = Number(Math.min(availableDrawer.capacity_kg, availableDrawer.current_weight_kg + dropKg).toFixed(2));
        const newFill = Number(((newDrwWeight / availableDrawer.capacity_kg) * 100).toFixed(1));
        const preLocked = newFill >= settings.prelock_fill_pct ? 1 : 0;
        db.prepare(
          'UPDATE drawers SET current_weight_kg = ?, fill_pct = ?, pre_locked = ?, post_drop_curing_days = 0, last_sift_at = ? WHERE id = ?'
        ).run(newDrwWeight, newFill, preLocked, nextClock, availableDrawer.id);
      }

      // Natural temp progression across Days 2–7
      const targetTemp = nextDay === 2 ? 54 : nextDay === 3 ? 62 : nextDay === 4 ? 60 : nextDay === 5 ? 56 : nextDay === 6 ? 49 : 44;
      const nextTemp = s.source === 'real_device' ? s.temp_c : Number((targetTemp + (Math.random() * 2 - 1)).toFixed(1));

      db.prepare(`
        UPDATE slots
        SET grid_row = ?, grid_col = ?, day_in_cycle = ?, sieve_open = ?,
            upper_weight_kg = ?, temp_c = ?, last_reading_at = ?
        WHERE id = ?
      `).run(coord.row, coord.col, nextDay, sieveOpen, newUpperWeight, nextTemp, nextClock, s.id);

      if (s.active_batch_id) {
        db.prepare('UPDATE batches SET age_days = age_days + 1, peak_temp_c = MAX(peak_temp_c, ?) WHERE id = ?').run(
          nextTemp,
          s.active_batch_id
        );
      }
    }
  }

  db.prepare('UPDATE units SET sim_clock_iso = ?, last_heartbeat_at = ? WHERE id = ?').run(nextClock, nextClock, unitId);

  db.prepare(`
    INSERT INTO processing_events (unit_id, slot_number, batch_id, event_type, actor_name, actor_role, status, details_json, source, created_at)
    VALUES (?, NULL, NULL, 'DAILY_24H_SHIFT', ?, 'system', 'EXECUTED', ?, 'simulated', ?)
  `).run(
    unitId,
    actorName,
    JSON.stringify({ shiftedAt: nextClock, mechanism: '2x4 X-Y linear actuators via NULL indexing space' }),
    new Date().toISOString()
  );

  twinEvents.emit(`unit:${unitId}`, { type: 'shift', unitId, simClockIso: nextClock });
  return { simClockIso: nextClock };
}

export function stepSimulationTick(db: DatabaseSync, unitId: string): void {
  const unit = db.prepare('SELECT * FROM units WHERE id = ?').get(unitId) as UnitRow | undefined;
  if (!unit || unit.sim_paused === 1) return;

  const nowMs = Date.now();
  const nowIso = new Date(nowMs).toISOString();
  const prevClockMs = Date.parse(unit.sim_clock_iso);
  // Real tick interval is 3 seconds; sim_speed = 60 -> +3 min/tick; sim_speed = 1440 -> +72 min/tick (1 day per real minute!)
  const simulatedDeltaMs = 3000 * unit.sim_speed;
  const nextClockMs = (Number.isFinite(prevClockMs) ? prevClockMs : nowMs) + simulatedDeltaMs;
  const nextClockIso = new Date(nextClockMs).toISOString();

  // Check if a simulated day boundary crossed
  const prevDay = Math.floor((Number.isFinite(prevClockMs) ? prevClockMs : nowMs) / 86400000);
  const nextDay = Math.floor(nextClockMs / 86400000);

  const slots = db.prepare('SELECT * FROM slots WHERE unit_id = ?').all(unitId) as unknown as SlotRow[];

  for (const s of slots) {
    // CRITICAL REQUIREMENT: Simulator pauses per slot when real device data is active!
    if (s.source === 'real_device' && s.real_override_until) {
      if (Date.parse(s.real_override_until) > nowMs) {
        continue;
      } else {
        // Override expired; return slot to simulated only if stale
        db.prepare("UPDATE slots SET source = 'simulated', real_override_until = NULL WHERE id = ?").run(s.id);
      }
    }

    if (s.fault_code === 'SENSOR_FAULT' || s.fault_code === 'STALE_DEVICE') {
      continue;
    }

    // Gentle organic drift for simulated slots
    const tempDrift = (Math.random() - 0.48) * 0.35;
    const moistDrift = -0.08 + (Math.random() - 0.5) * 0.25;
    const nextTemp = Number(Math.max(25, Math.min(75, s.temp_c + tempDrift)).toFixed(1));
    const nextMoist = Number(Math.max(22, Math.min(85, s.moisture_pct + moistDrift)).toFixed(1));

    db.prepare('UPDATE slots SET temp_c = ?, moisture_pct = ?, last_reading_at = ? WHERE id = ?').run(
      nextTemp,
      nextMoist,
      nowIso,
      s.id
    );

    if (s.active_batch_id) {
      db.prepare('UPDATE batches SET peak_temp_c = MAX(peak_temp_c, ?) WHERE id = ?').run(
        nextTemp,
        s.active_batch_id
      );
    }

    const persistKey = `${unitId}:${s.slot_number}`;
    const lastPersist = lastSimReadingPersistMs.get(persistKey) ?? 0;
    if (nowMs - lastPersist >= 30_000) {
      lastSimReadingPersistMs.set(persistKey, nowMs);
      db.prepare(`
        INSERT INTO sensor_readings (unit_id, slot_number, batch_id, temp_c, moisture_pct, weight_kg, motor_current_a, source, recorded_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, 'simulated', ?)
      `).run(unitId, s.slot_number, s.active_batch_id, nextTemp, nextMoist, s.upper_weight_kg, s.motor_current_a, nextClockIso);
    }
  }

  db.prepare('UPDATE units SET sim_clock_iso = ?, last_heartbeat_at = ? WHERE id = ?').run(
    nextClockIso,
    nowIso,
    unitId
  );

  if (nextDay > prevDay) {
    performDailyShift(db, unitId, 'Midnight Auto-Shift');
  } else {
    twinEvents.emit(`unit:${unitId}`, { type: 'tick', unitId, simClockIso: nextClockIso });
  }
}

export function injectFault(
  db: DatabaseSync,
  unitId: string,
  slotNumber: number,
  faultType: FaultCode | 'DOOR_OPEN' | 'CLEAR_FAULTS',
  actorName: string
) {
  const nowIso = new Date().toISOString();

  if (faultType === 'DOOR_OPEN') {
    db.prepare('UPDATE units SET door_open = CASE WHEN door_open = 1 THEN 0 ELSE 1 END WHERE id = ?').run(unitId);
    const unit = db.prepare('SELECT door_open FROM units WHERE id = ?').get(unitId) as { door_open: number };
    db.prepare(`
      INSERT INTO processing_events (unit_id, slot_number, batch_id, event_type, actor_name, actor_role, status, details_json, source, created_at)
      VALUES (?, NULL, NULL, 'DOOR_INTERLOCK_TOGGLE', ?, 'operator', 'INFO', ?, 'simulated', ?)
    `).run(unitId, actorName, JSON.stringify({ doorOpen: unit.door_open === 1 }), nowIso);
    twinEvents.emit(`unit:${unitId}`, { type: 'fault', unitId });
    return { doorOpen: unit.door_open === 1 };
  }

  if (faultType === 'CLEAR_FAULTS') {
    db.prepare("UPDATE slots SET fault_code = 'NONE', motor_current_a = 1.8, temp_c = CASE WHEN temp_c < 0 OR temp_c > 68 THEN 56.0 ELSE temp_c END, moisture_pct = CASE WHEN moisture_pct < 38 OR moisture_pct > 68 THEN 54.0 ELSE moisture_pct END, last_reading_at = ? WHERE unit_id = ?").run(
      nowIso,
      unitId
    );
    db.prepare('UPDATE units SET door_open = 0 WHERE id = ?').run(unitId);
    db.prepare('UPDATE alerts SET resolved = 1 WHERE unit_id = ? AND resolved = 0').run(unitId);
    twinEvents.emit(`unit:${unitId}`, { type: 'fault_cleared', unitId });
    return { cleared: true };
  }

  const slot = db
    .prepare('SELECT * FROM slots WHERE unit_id = ? AND slot_number = ?')
    .get(unitId, slotNumber) as SlotRow | undefined;
  if (!slot) throw new Error('Slot not found');

  let temp = slot.temp_c;
  let moist = slot.moisture_pct;
  let current = 1.8;

  if (faultType === 'DRY_BATCH') {
    moist = 31.0;
  } else if (faultType === 'WET_BATCH') {
    moist = 74.0;
  } else if (faultType === 'OVERHEATING') {
    temp = 72.5;
  } else if (faultType === 'SENSOR_FAULT') {
    temp = -127.0; // classic disconnected DS18B20 signature!
  } else if (faultType === 'MOTOR_JAM') {
    current = 5.6;
  }

  db.prepare(
    'UPDATE slots SET fault_code = ?, temp_c = ?, moisture_pct = ?, motor_current_a = ?, last_reading_at = ? WHERE id = ?'
  ).run(faultType, temp, moist, current, nowIso, slot.id);

  const unit = db.prepare('SELECT * FROM units WHERE id = ?').get(unitId) as unknown as UnitRow;
  const updatedSlot = db.prepare('SELECT * FROM slots WHERE id = ?').get(slot.id) as unknown as SlotRow;
  const anomalies = defaultAiEngine.detectAnomalies({ unit, slot: updatedSlot });

  for (const a of anomalies) {
    db.prepare(`
      INSERT INTO alerts (unit_id, slot_number, batch_id, severity, code, title, reason, recommendation, supporting_data_json, resolved, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?)
    `).run(
      unitId,
      slotNumber,
      slot.active_batch_id,
      a.severity,
      a.code,
      a.title,
      a.reason,
      a.recommendation,
      JSON.stringify(a.supportingData),
      nowIso
    );
  }

  db.prepare(`
    INSERT INTO processing_events (unit_id, slot_number, batch_id, event_type, actor_name, actor_role, status, details_json, source, created_at)
    VALUES (?, ?, ?, 'FAULT_INJECTED', ?, 'operator', 'INFO', ?, 'simulated', ?)
  `).run(unitId, slotNumber, slot.active_batch_id, actorName, JSON.stringify({ faultType, temp, moist, current }), nowIso);

  twinEvents.emit(`unit:${unitId}`, { type: 'fault', unitId, slotNumber, faultType });
  return { slotNumber, faultType, anomalies };
}
