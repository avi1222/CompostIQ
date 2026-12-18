import type { DatabaseSync } from 'node:sqlite';
import { defaultAiEngine } from '../ai/engine.js';
import { executeActuatorAction } from './actuators.js';
import { evaluateHarvestLock } from './harvestLock.js';
import { performDailyShift, twinEvents } from './simulation.js';
import type {
  AutopilotConfigRow,
  AutopilotMode,
  AutopilotRulesConfig,
  AutopilotRunRow,
  BatchRow,
  DrawerRow,
  SettingsRow,
  SlotRow,
  SocietyRow,
  UnitRow,
} from '../types.js';

export const PLATFORM_CONFIG_ID = '__PLATFORM__';

export const DEFAULT_AUTOPILOT_RULES: AutopilotRulesConfig = {
  midnight_shift: { enabled: true, requireDoorClosed: true },
  stir_schedule: { enabled: true, youngIntervalHours: 4, midIntervalHours: 6, lateIntervalHours: 12, durationSec: 45 },
  moisture_control: { enabled: true, dryThresholdPct: 40, wetThresholdPct: 65, defaultWaterMl: 180, defaultDryLeafG: 260 },
  neem_mist: { enabled: true, youngIntervalHours: 6, lateIntervalHours: 12, lowTankAlertPct: 20 },
  sieve_control: { enabled: true, sweepReminderDay: 7 },
  curing_drawer: { enabled: true },
  anomaly_handling: { enabled: true, overheatC: 68, staleMinutes: 30 },
  marketplace_automation: { enabled: true, autoDraftOnHarvest: true, autoProgressOrders: false },
  platform_admin_automation: { enabled: true, staleDeviceAlertMinutes: 20 },
};

export function mergeRulesConfig(rawJson?: string | null): AutopilotRulesConfig {
  if (!rawJson) return structuredClone(DEFAULT_AUTOPILOT_RULES);
  try {
    const parsed = JSON.parse(rawJson) as Partial<AutopilotRulesConfig>;
    return {
      midnight_shift: { ...DEFAULT_AUTOPILOT_RULES.midnight_shift, ...(parsed.midnight_shift ?? {}) },
      stir_schedule: { ...DEFAULT_AUTOPILOT_RULES.stir_schedule, ...(parsed.stir_schedule ?? {}) },
      moisture_control: { ...DEFAULT_AUTOPILOT_RULES.moisture_control, ...(parsed.moisture_control ?? {}) },
      neem_mist: { ...DEFAULT_AUTOPILOT_RULES.neem_mist, ...(parsed.neem_mist ?? {}) },
      sieve_control: { ...DEFAULT_AUTOPILOT_RULES.sieve_control, ...(parsed.sieve_control ?? {}) },
      curing_drawer: { ...DEFAULT_AUTOPILOT_RULES.curing_drawer, ...(parsed.curing_drawer ?? {}) },
      anomaly_handling: { ...DEFAULT_AUTOPILOT_RULES.anomaly_handling, ...(parsed.anomaly_handling ?? {}) },
      marketplace_automation: { ...DEFAULT_AUTOPILOT_RULES.marketplace_automation, ...(parsed.marketplace_automation ?? {}) },
      platform_admin_automation: { ...DEFAULT_AUTOPILOT_RULES.platform_admin_automation, ...(parsed.platform_admin_automation ?? {}) },
    };
  } catch {
    return structuredClone(DEFAULT_AUTOPILOT_RULES);
  }
}

export function getPlatformAutopilotEnabled(db: DatabaseSync): boolean {
  const row = db
    .prepare('SELECT enabled FROM autopilot_config WHERE unit_id = ?')
    .get(PLATFORM_CONFIG_ID) as { enabled: number } | undefined;
  return row ? row.enabled === 1 : true;
}

export function setPlatformAutopilotEnabled(db: DatabaseSync, enabled: boolean): void {
  const nowIso = new Date().toISOString();
  db.prepare(`
    INSERT INTO autopilot_config (unit_id, mode, enabled, manual_pause_minutes, rules_json, updated_at)
    VALUES (?, 'AUTO', ?, 30, ?, ?)
    ON CONFLICT(unit_id) DO UPDATE SET enabled = excluded.enabled, updated_at = excluded.updated_at
  `).run(PLATFORM_CONFIG_ID, enabled ? 1 : 0, JSON.stringify(DEFAULT_AUTOPILOT_RULES), nowIso);
}

export function getUnitAutopilotConfig(db: DatabaseSync, unitId: string): {
  unitId: string;
  mode: AutopilotMode;
  enabled: boolean;
  manualPauseMinutes: number;
  rules: AutopilotRulesConfig;
  updatedAt: string;
} {
  const row = db
    .prepare('SELECT * FROM autopilot_config WHERE unit_id = ?')
    .get(unitId) as AutopilotConfigRow | undefined;
  if (!row) {
    const nowIso = new Date().toISOString();
    db.prepare(`
      INSERT OR IGNORE INTO autopilot_config (unit_id, mode, enabled, manual_pause_minutes, rules_json, updated_at)
      VALUES (?, 'ASSIST', 1, 30, ?, ?)
    `).run(unitId, JSON.stringify(DEFAULT_AUTOPILOT_RULES), nowIso);
    return {
      unitId,
      mode: 'ASSIST',
      enabled: true,
      manualPauseMinutes: 30,
      rules: structuredClone(DEFAULT_AUTOPILOT_RULES),
      updatedAt: nowIso,
    };
  }
  return {
    unitId: row.unit_id,
    mode: row.mode,
    enabled: row.enabled === 1,
    manualPauseMinutes: row.manual_pause_minutes,
    rules: mergeRulesConfig(row.rules_json),
    updatedAt: row.updated_at,
  };
}

export function updateUnitAutopilotConfig(
  db: DatabaseSync,
  unitId: string,
  patch: {
    mode?: AutopilotMode;
    enabled?: boolean;
    manualPauseMinutes?: number;
    rules?: Partial<AutopilotRulesConfig>;
  }
) {
  const current = getUnitAutopilotConfig(db, unitId);
  const mergedRules = patch.rules
    ? mergeRulesConfig(JSON.stringify({ ...current.rules, ...patch.rules }))
    : current.rules;
  // Deep merge per rule key if partial sub-objects provided
  if (patch.rules) {
    for (const k of Object.keys(DEFAULT_AUTOPILOT_RULES) as Array<keyof AutopilotRulesConfig>) {
      if (patch.rules[k]) {
        mergedRules[k] = { ...current.rules[k], ...(patch.rules[k] as object) } as never;
      }
    }
  }
  const nextMode = patch.mode ?? current.mode;
  const nextEnabled = patch.enabled ?? current.enabled;
  const nextPause = patch.manualPauseMinutes ?? current.manualPauseMinutes;
  const nowIso = new Date().toISOString();

  db.prepare(`
    INSERT INTO autopilot_config (unit_id, mode, enabled, manual_pause_minutes, rules_json, updated_at)
    VALUES (?, ?, ?, ?, ?, ?)
    ON CONFLICT(unit_id) DO UPDATE SET
      mode = excluded.mode,
      enabled = excluded.enabled,
      manual_pause_minutes = excluded.manual_pause_minutes,
      rules_json = excluded.rules_json,
      updated_at = excluded.updated_at
  `).run(unitId, nextMode, nextEnabled ? 1 : 0, nextPause, JSON.stringify(mergedRules), nowIso);

  return getUnitAutopilotConfig(db, unitId);
}

export function isSlotActuatorPaused(
  db: DatabaseSync,
  unitId: string,
  slotNumber: number | null,
  actuatorType: string,
  nowMs: number
): boolean {
  const nowIso = new Date(nowMs).toISOString();
  const row = db
    .prepare(
      `SELECT id FROM autopilot_pauses
       WHERE unit_id = ?
         AND (slot_number IS NULL OR slot_number = ?)
         AND (actuator_type IS NULL OR actuator_type = ?)
         AND paused_until > ?
       LIMIT 1`
    )
    .get(unitId, slotNumber, actuatorType, nowIso);
  return Boolean(row);
}

function ensureOpenAlert(
  db: DatabaseSync,
  params: {
    unitId: string;
    slotNumber: number | null;
    batchId: string | null;
    severity: 'info' | 'warning' | 'critical';
    code: string;
    title: string;
    reason: string;
    recommendation: string;
    supportingData: Record<string, unknown>;
    nowIso: string;
  }
): boolean {
  const existing = db
    .prepare(
      `SELECT id FROM alerts
       WHERE unit_id = ?
         AND COALESCE(slot_number, -1) = COALESCE(?, -1)
         AND COALESCE(batch_id, '') = COALESCE(?, '')
         AND code = ?
         AND resolved = 0`
    )
    .get(params.unitId, params.slotNumber, params.batchId, params.code);
  if (existing) return false;

  db.prepare(`
    INSERT INTO alerts (unit_id, slot_number, batch_id, severity, code, title, reason, recommendation, supporting_data_json, resolved, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?)
  `).run(
    params.unitId,
    params.slotNumber,
    params.batchId,
    params.severity,
    params.code,
    params.title,
    params.reason,
    params.recommendation,
    JSON.stringify(params.supportingData),
    params.nowIso
  );
  return true;
}

function recordAutopilotRun(
  db: DatabaseSync,
  params: {
    unitId: string;
    slotNumber: number | null;
    ruleId: string;
    mode: string;
    dryRun: boolean;
    status: 'RECOMMENDED' | 'EXECUTED' | 'BLOCKED' | 'DISMISSED' | 'ESCALATED' | 'DRY_RUN' | 'INFO';
    inputs: Record<string, unknown>;
    action: Record<string, unknown>;
    result: Record<string, unknown>;
    nowIso: string;
  }
): number {
  const res = db
    .prepare(`
      INSERT INTO autopilot_runs (unit_id, slot_number, rule_id, mode, dry_run, status, inputs_json, action_json, result_json, created_at, resolved_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `)
    .run(
      params.unitId,
      params.slotNumber,
      params.ruleId,
      params.mode,
      params.dryRun ? 1 : 0,
      params.status,
      JSON.stringify(params.inputs),
      JSON.stringify(params.action),
      JSON.stringify(params.result),
      params.nowIso,
      params.status === 'RECOMMENDED' ? null : params.nowIso
    );
  return Number(res.lastInsertRowid);
}

function hasRecentRecommendation(
  db: DatabaseSync,
  unitId: string,
  slotNumber: number | null,
  ruleId: string
): boolean {
  const row = db
    .prepare(
      `SELECT id FROM autopilot_runs
       WHERE unit_id = ? AND COALESCE(slot_number, -1) = COALESCE(?, -1)
         AND rule_id = ? AND status = 'RECOMMENDED'`
    )
    .get(unitId, slotNumber, ruleId);
  return Boolean(row);
}

export function autoDraftListingForBatch(db: DatabaseSync, batchId: string, nowIso = new Date().toISOString()) {
  const batch = db.prepare('SELECT * FROM batches WHERE id = ?').get(batchId) as BatchRow | undefined;
  if (!batch || batch.stage !== 'Harvested' || batch.inspection_status !== 'PASSED' || batch.operator_approved !== 1) {
    return null;
  }
  const lot = db
    .prepare('SELECT * FROM inventory_lots WHERE batch_id = ? ORDER BY created_at DESC LIMIT 1')
    .get(batch.id) as { id: string; society_id: string; available_kg: number; quality_grade: string } | undefined;
  if (!lot || lot.available_kg <= 0) return null;

  const existingListing = db
    .prepare('SELECT id FROM marketplace_listings WHERE inventory_lot_id = ?')
    .get(lot.id);
  if (existingListing) return null;

  const buyers = db.prepare("SELECT id, name, location FROM users WHERE role = 'buyer'").all() as Array<{
    id: string;
    name: string;
    location: string | null;
  }>;
  const rec = defaultAiEngine.recommendBuyersAndPrice({
    availableKg: lot.available_kg,
    maturityEstimatePct: 95,
    peakTempC: batch.peak_temp_c,
    buyers,
  });

  const society = db.prepare('SELECT name FROM societies WHERE id = ?').get(batch.society_id) as { name: string } | undefined;
  const listingId = `LST-AUTO-${Date.now().toString().slice(-6)}`;
  const title = `${society?.name ?? 'Society'} Organic Compost (${batch.id})`;

  db.prepare(`
    INSERT INTO marketplace_listings (
      id, society_id, inventory_lot_id, batch_id, title, available_kg, price_per_kg, indicative_price_per_kg,
      status, auto_drafted, buyer_matches_json, created_by, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'DRAFT', 1, ?, 'Autopilot', ?)
  `).run(
    listingId,
    batch.society_id,
    lot.id,
    batch.id,
    title,
    lot.available_kg,
    rec.indicativePricePerKg,
    rec.indicativePricePerKg,
    JSON.stringify({
      priceRationale: rec.priceRationale,
      qualityGrade: lot.quality_grade,
      peakTempC: batch.peak_temp_c,
      ageDays: batch.age_days,
      topBuyers: rec.recommendations.slice(0, 3),
    }),
    nowIso
  );

  db.prepare(`
    INSERT INTO processing_events (unit_id, slot_number, batch_id, event_type, actor_name, actor_role, status, details_json, source, created_at)
    VALUES (?, NULL, ?, 'MARKETPLACE_LISTING_DRAFTED', 'Autopilot', 'autopilot', 'EXECUTED', ?, ?, ?)
  `).run(
    batch.unit_id,
    batch.id,
    JSON.stringify({
      automated: true,
      ruleId: 'marketplace_automation',
      listingId,
      availableKg: lot.available_kg,
      indicativePricePerKg: rec.indicativePricePerKg,
      note: 'Auto-drafted after human harvest approval; awaits human publish/edit.',
    }),
    batch.data_source,
    nowIso
  );

  return { listingId, indicativePricePerKg: rec.indicativePricePerKg, topBuyers: rec.recommendations.slice(0, 3) };
}

export interface EvaluatedAutopilotItem {
  ruleId: string;
  slotNumber: number | null;
  status: string;
  summary: string;
  action: Record<string, unknown>;
  inputs: Record<string, unknown>;
  result: Record<string, unknown>;
  runId?: number;
}

export function evaluateUnitAutopilot(
  db: DatabaseSync,
  unitId: string,
  options: { dryRun?: boolean; nowMs?: number; ignoreModeOff?: boolean } = {}
): {
  unitId: string;
  mode: AutopilotMode;
  platformEnabled: boolean;
  dryRun: boolean;
  items: EvaluatedAutopilotItem[];
} {
  const nowMs = options.nowMs ?? Date.now();
  const nowIso = new Date(nowMs).toISOString();
  const dryRun = Boolean(options.dryRun);
  const platformEnabled = getPlatformAutopilotEnabled(db);
  const config = getUnitAutopilotConfig(db, unitId);

  const unit = db.prepare('SELECT * FROM units WHERE id = ?').get(unitId) as UnitRow | undefined;
  if (!unit) throw new Error(`Unit ${unitId} not found`);

  if (!dryRun && (!platformEnabled || !config.enabled || (config.mode === 'OFF' && !options.ignoreModeOff))) {
    return { unitId, mode: config.mode, platformEnabled, dryRun, items: [] };
  }

  if (unit.emergency_stop === 1) {
    if (!dryRun) {
      recordAutopilotRun(db, {
        unitId,
        slotNumber: null,
        ruleId: 'emergency_stop_guard',
        mode: config.mode,
        dryRun: false,
        status: 'BLOCKED',
        inputs: { emergencyStop: true, reason: unit.emergency_stop_reason },
        action: { type: 'NONE' },
        result: { blocked: true, reason: 'Global/Unit Emergency Stop is active.' },
        nowIso,
      });
    }
    return {
      unitId,
      mode: config.mode,
      platformEnabled,
      dryRun,
      items: [
        {
          ruleId: 'emergency_stop_guard',
          slotNumber: null,
          status: 'BLOCKED',
          summary: 'All automation halted while Emergency Stop is engaged.',
          action: { type: 'NONE' },
          inputs: { emergencyStop: true },
          result: { blocked: true },
        },
      ],
    };
  }

  const settings = db
    .prepare('SELECT * FROM settings WHERE society_id = ?')
    .get(unit.society_id) as unknown as SettingsRow;
  const slots = db
    .prepare('SELECT * FROM slots WHERE unit_id = ? ORDER BY slot_number ASC')
    .all(unitId) as unknown as SlotRow[];
  const drawers = db
    .prepare('SELECT * FROM drawers WHERE unit_id = ? ORDER BY drawer_code ASC')
    .all(unitId) as unknown as DrawerRow[];

  const rules = config.rules;
  const effectiveMode = dryRun ? 'DRY_RUN' : config.mode;
  const items: EvaluatedAutopilotItem[] = [];

  const handleActuatorCandidate = (params: {
    ruleId: string;
    slotNumber: number;
    type: 'STIR' | 'WATER_SPRAY' | 'DRY_LEAF_DOSE' | 'NEEM_MIST';
    durationSec: number;
    amount?: number;
    summary: string;
    inputs: Record<string, unknown>;
  }) => {
    if (isSlotActuatorPaused(db, unitId, params.slotNumber, params.type, nowMs)) {
      return;
    }
    const action = {
      type: params.type,
      slotNumber: params.slotNumber,
      durationSec: params.durationSec,
      amount: params.amount,
    };

    if (dryRun) {
      items.push({
        ruleId: params.ruleId,
        slotNumber: params.slotNumber,
        status: 'DRY_RUN',
        summary: `[Dry Run] Would run ${params.type} on Slot ${params.slotNumber}: ${params.summary}`,
        action,
        inputs: params.inputs,
        result: { simulatedDryRun: true },
      });
      return;
    }

    if (config.mode === 'ASSIST') {
      if (hasRecentRecommendation(db, unitId, params.slotNumber, params.ruleId)) return;
      const runId = recordAutopilotRun(db, {
        unitId,
        slotNumber: params.slotNumber,
        ruleId: params.ruleId,
        mode: config.mode,
        dryRun: false,
        status: 'RECOMMENDED',
        inputs: params.inputs,
        action,
        result: { summary: params.summary, awaitingConfirm: true },
        nowIso,
      });
      items.push({
        ruleId: params.ruleId,
        slotNumber: params.slotNumber,
        status: 'RECOMMENDED',
        summary: params.summary,
        action,
        inputs: params.inputs,
        result: { awaitingConfirm: true },
        runId,
      });
      return;
    }

    // AUTO mode execution through shared interlocks
    const outcome = executeActuatorAction(db, {
      unitId,
      slotNumber: params.slotNumber,
      type: params.type,
      durationSec: params.durationSec,
      amount: params.amount,
      actorName: `Autopilot (${params.ruleId})`,
      actorRole: 'autopilot',
      automated: true,
      ruleId: params.ruleId,
      nowMs,
    });

    let status: 'EXECUTED' | 'BLOCKED' | 'ESCALATED' = outcome.allowed ? 'EXECUTED' : 'BLOCKED';
    const resultPayload: Record<string, unknown> = {
      allowed: outcome.allowed,
      interlockStatus: outcome.status,
      reason: outcome.reason,
      beforeMoisturePct: outcome.beforeMoisturePct,
      afterMoisturePct: outcome.afterMoisturePct,
      afterTempC: outcome.afterTempC,
      moistureImproved: outcome.moistureImproved,
    };

    // Moisture correction recheck escalation check
    if (
      outcome.allowed &&
      params.ruleId === 'moisture_control' &&
      outcome.moistureImproved === false
    ) {
      status = 'ESCALATED';
      const slot = slots.find((s) => s.slot_number === params.slotNumber);
      ensureOpenAlert(db, {
        unitId,
        slotNumber: params.slotNumber,
        batchId: slot?.active_batch_id ?? null,
        severity: 'critical',
        code: 'MOISTURE_CORRECTION_FAILED',
        title: `Moisture Recheck Not Improved on Slot ${params.slotNumber}`,
        reason: `Automated ${params.type} left moisture at ${outcome.afterMoisturePct?.toFixed(1)}% (was ${outcome.beforeMoisturePct?.toFixed(1)}%).`,
        recommendation: 'Inspect sprayer nozzle / dry-leaf chute and capacitive sensor probe manually.',
        supportingData: resultPayload,
        nowIso,
      });
    }

    const runId = recordAutopilotRun(db, {
      unitId,
      slotNumber: params.slotNumber,
      ruleId: params.ruleId,
      mode: config.mode,
      dryRun: false,
      status,
      inputs: params.inputs,
      action,
      result: resultPayload,
      nowIso,
    });

    items.push({
      ruleId: params.ruleId,
      slotNumber: params.slotNumber,
      status,
      summary: `${params.summary} → ${outcome.reason}`,
      action,
      inputs: params.inputs,
      result: resultPayload,
      runId,
    });
  };

  // Rule 1: Midnight 24h shift via NULL space (with sensor & door precondition checks)
  if (rules.midnight_shift.enabled) {
    const lastShift = db
      .prepare(
        "SELECT created_at FROM processing_events WHERE unit_id = ? AND event_type = 'DAILY_24H_SHIFT' ORDER BY id DESC LIMIT 1"
      )
      .get(unitId) as { created_at: string } | undefined;
    const hoursSinceShift = lastShift ? (nowMs - Date.parse(lastShift.created_at)) / 3600_000 : 25;
    const faultySlot = slots.find((s) => s.fault_code === 'SENSOR_FAULT' || s.fault_code === 'MOTOR_JAM');
    const doorBlocked = rules.midnight_shift.requireDoorClosed && unit.door_open === 1;

    if (hoursSinceShift >= 24) {
      const inputs = {
        hoursSinceShift: Number(hoursSinceShift.toFixed(1)),
        doorOpen: unit.door_open === 1,
        faultSlot: faultySlot?.slot_number ?? null,
      };
      if (doorBlocked || faultySlot) {
        const reason = doorBlocked
          ? 'Precondition failed: service door is open.'
          : `Precondition failed: Slot ${faultySlot!.slot_number} has ${faultySlot!.fault_code}.`;
        if (!dryRun) {
          recordAutopilotRun(db, {
            unitId,
            slotNumber: faultySlot?.slot_number ?? null,
            ruleId: 'midnight_shift',
            mode: effectiveMode,
            dryRun: false,
            status: 'BLOCKED',
            inputs,
            action: { type: 'DAILY_24H_SHIFT' },
            result: { blocked: true, reason },
            nowIso,
          });
        }
        items.push({
          ruleId: 'midnight_shift',
          slotNumber: null,
          status: dryRun ? 'DRY_RUN' : 'BLOCKED',
          summary: reason,
          action: { type: 'DAILY_24H_SHIFT' },
          inputs,
          result: { blocked: true, reason },
        });
      } else if (dryRun) {
        items.push({
          ruleId: 'midnight_shift',
          slotNumber: null,
          status: 'DRY_RUN',
          summary: '[Dry Run] Would execute 24h slot shift via NULL space (all preconditions clear).',
          action: { type: 'DAILY_24H_SHIFT' },
          inputs,
          result: { preconditionsOk: true },
        });
      } else if (config.mode === 'AUTO') {
        const shiftRes = performDailyShift(db, unitId, 'Autopilot (midnight_shift)');
        const runId = recordAutopilotRun(db, {
          unitId,
          slotNumber: null,
          ruleId: 'midnight_shift',
          mode: config.mode,
          dryRun: false,
          status: 'EXECUTED',
          inputs,
          action: { type: 'DAILY_24H_SHIFT' },
          result: shiftRes,
          nowIso,
        });
        items.push({
          ruleId: 'midnight_shift',
          slotNumber: null,
          status: 'EXECUTED',
          summary: 'Executed midnight 24h slot shift via NULL space.',
          action: { type: 'DAILY_24H_SHIFT' },
          inputs,
          result: shiftRes,
          runId,
        });
      } else if (!hasRecentRecommendation(db, unitId, null, 'midnight_shift')) {
        const runId = recordAutopilotRun(db, {
          unitId,
          slotNumber: null,
          ruleId: 'midnight_shift',
          mode: config.mode,
          dryRun: false,
          status: 'RECOMMENDED',
          inputs,
          action: { type: 'DAILY_24H_SHIFT' },
          result: { summary: '24h elapsed and preconditions clear — shift grid via NULL space.' },
          nowIso,
        });
        items.push({
          ruleId: 'midnight_shift',
          slotNumber: null,
          status: 'RECOMMENDED',
          summary: '24h slot shift due (preconditions clear).',
          action: { type: 'DAILY_24H_SHIFT' },
          inputs,
          result: { awaitingConfirm: true },
          runId,
        });
      }
    }
  }

  // Per-slot rules (2, 3, 4, 5, 7)
  for (const slot of slots) {
    // Rule 7: Anomaly handling first (overheat, sensor fault, stale, motor jam)
    if (rules.anomaly_handling.enabled) {
      if (slot.temp_c > rules.anomaly_handling.overheatC) {
        ensureOpenAlert(db, {
          unitId,
          slotNumber: slot.slot_number,
          batchId: slot.active_batch_id,
          severity: 'critical',
          code: 'OVERHEATING',
          title: `Overheating on Slot ${slot.slot_number} (${slot.temp_c.toFixed(1)}°C)`,
          reason: `Core temperature exceeds ${rules.anomaly_handling.overheatC}°C ceiling.`,
          recommendation: 'Run 45s aeration stir to cool core and protect beneficial microbes.',
          supportingData: { tempC: slot.temp_c, thresholdC: rules.anomaly_handling.overheatC },
          nowIso,
        });
        handleActuatorCandidate({
          ruleId: 'anomaly_handling',
          slotNumber: slot.slot_number,
          type: 'STIR',
          durationSec: 45,
          summary: `Cool overheating Slot ${slot.slot_number} (${slot.temp_c.toFixed(1)}°C > ${rules.anomaly_handling.overheatC}°C)`,
          inputs: { tempC: slot.temp_c, overheatC: rules.anomaly_handling.overheatC },
        });
      }

      const lastMs = Date.parse(slot.last_reading_at);
      const staleMin = Number.isFinite(lastMs) ? (nowMs - lastMs) / 60_000 : 0;
      if (slot.fault_code === 'SENSOR_FAULT' || slot.temp_c <= -50 || slot.moisture_pct < 0 || slot.moisture_pct > 100) {
        ensureOpenAlert(db, {
          unitId,
          slotNumber: slot.slot_number,
          batchId: slot.active_batch_id,
          severity: 'critical',
          code: 'SENSOR_FAULT',
          title: `Sensor Fault on Slot ${slot.slot_number}`,
          reason: `Out-of-range reading (${slot.temp_c}°C, ${slot.moisture_pct}%).`,
          recommendation: 'Inspect DS18B20 1-Wire bus & CD74HC4067 pogo-pin dock.',
          supportingData: { tempC: slot.temp_c, moisturePct: slot.moisture_pct },
          nowIso,
        });
      } else if (slot.fault_code === 'STALE_DEVICE' || (slot.source === 'real_device' && staleMin > rules.anomaly_handling.staleMinutes)) {
        ensureOpenAlert(db, {
          unitId,
          slotNumber: slot.slot_number,
          batchId: slot.active_batch_id,
          severity: 'warning',
          code: 'STALE_DEVICE',
          title: `Stale Device on Slot ${slot.slot_number}`,
          reason: `No telemetry for ${Math.round(staleMin)} minutes.`,
          recommendation: 'Check ESP32 Wi-Fi connectivity and power.',
          supportingData: { staleMinutes: Math.round(staleMin) },
          nowIso,
        });
      } else if (slot.fault_code === 'MOTOR_JAM' || slot.motor_current_a > settings.motor_overcurrent_amps) {
        ensureOpenAlert(db, {
          unitId,
          slotNumber: slot.slot_number,
          batchId: slot.active_batch_id,
          severity: 'critical',
          code: 'MOTOR_OVERCURRENT',
          title: `Motor Jam / Overcurrent on Slot ${slot.slot_number}`,
          reason: `ACS712 measured ${slot.motor_current_a.toFixed(1)} A (> ${settings.motor_overcurrent_amps} A).`,
          recommendation: 'Auto-reverse halted paddle. Clear physical obstruction.',
          supportingData: { motorCurrentA: slot.motor_current_a },
          nowIso,
        });
      }
    }

    // Rule 3: Moisture control (dry -> water spray, wet >65% -> dry-leaf dosing) + mandatory recheck
    if (rules.moisture_control.enabled && slot.fault_code !== 'SENSOR_FAULT' && slot.moisture_pct >= 0 && slot.moisture_pct <= 100) {
      if (slot.moisture_pct < rules.moisture_control.dryThresholdPct) {
        const deficit = 50 - slot.moisture_pct;
        const ml = Math.min(settings.water_max_ml_shot, Math.max(80, Math.round(deficit * 12)));
        handleActuatorCandidate({
          ruleId: 'moisture_control',
          slotNumber: slot.slot_number,
          type: 'WATER_SPRAY',
          durationSec: Math.min(settings.water_max_sec, 18),
          amount: ml,
          summary: `Slot ${slot.slot_number} dry (${slot.moisture_pct.toFixed(1)}% < ${rules.moisture_control.dryThresholdPct}%): spray ${ml} ml water`,
          inputs: { moisturePct: slot.moisture_pct, dryThresholdPct: rules.moisture_control.dryThresholdPct, calculatedMl: ml },
        });
      } else if (slot.moisture_pct > rules.moisture_control.wetThresholdPct) {
        const excess = slot.moisture_pct - 55;
        const grams = Math.min(600, Math.max(150, Math.round(excess * 20)));
        handleActuatorCandidate({
          ruleId: 'moisture_control',
          slotNumber: slot.slot_number,
          type: 'DRY_LEAF_DOSE',
          durationSec: Math.min(settings.dry_leaf_max_sec, 10),
          amount: grams,
          summary: `Slot ${slot.slot_number} wet (${slot.moisture_pct.toFixed(1)}% > ${rules.moisture_control.wetThresholdPct}%): dose ${grams} g dry leaves`,
          inputs: { moisturePct: slot.moisture_pct, wetThresholdPct: rules.moisture_control.wetThresholdPct, calculatedGrams: grams },
        });
      }
    }

    // Rule 2: Stirring schedule tuned to batch age
    if (rules.stir_schedule.enabled && slot.upper_weight_kg > 0.2 && slot.fault_code !== 'MOTOR_JAM') {
      const intervalH =
        slot.day_in_cycle <= 3
          ? rules.stir_schedule.youngIntervalHours
          : slot.day_in_cycle <= 5
          ? rules.stir_schedule.midIntervalHours
          : rules.stir_schedule.lateIntervalHours;
      const lastStir = db
        .prepare(
          "SELECT created_at FROM processing_events WHERE unit_id = ? AND slot_number = ? AND event_type = 'STIR' AND status = 'EXECUTED' ORDER BY id DESC LIMIT 1"
        )
        .get(unitId, slot.slot_number) as { created_at: string } | undefined;
      const elapsedH = lastStir ? (nowMs - Date.parse(lastStir.created_at)) / 3600_000 : intervalH + 1;
      if (elapsedH >= intervalH) {
        handleActuatorCandidate({
          ruleId: 'stir_schedule',
          slotNumber: slot.slot_number,
          type: 'STIR',
          durationSec: Math.min(settings.stir_max_sec, rules.stir_schedule.durationSec),
          summary: `Day ${slot.day_in_cycle} stir due on Slot ${slot.slot_number} (${elapsedH.toFixed(1)}h >= ${intervalH}h)`,
          inputs: { dayInCycle: slot.day_in_cycle, hoursSinceStir: Number(elapsedH.toFixed(1)), intervalHours: intervalH },
        });
      }
    }

    // Rule 4: Neem mist schedule (more frequent for fresh batches)
    if (rules.neem_mist.enabled && slot.upper_weight_kg > 0.2) {
      const neemIntervalH =
        slot.day_in_cycle <= 3 ? rules.neem_mist.youngIntervalHours : rules.neem_mist.lateIntervalHours;
      const lastNeem = db
        .prepare(
          "SELECT created_at FROM processing_events WHERE unit_id = ? AND slot_number = ? AND event_type = 'NEEM_MIST' AND status = 'EXECUTED' ORDER BY id DESC LIMIT 1"
        )
        .get(unitId, slot.slot_number) as { created_at: string } | undefined;
      const elapsedH = lastNeem ? (nowMs - Date.parse(lastNeem.created_at)) / 3600_000 : neemIntervalH + 1;
      if (elapsedH >= neemIntervalH) {
        handleActuatorCandidate({
          ruleId: 'neem_mist',
          slotNumber: slot.slot_number,
          type: 'NEEM_MIST',
          durationSec: Math.min(settings.neem_max_sec, 6),
          summary: `Day ${slot.day_in_cycle} neem mist due on Slot ${slot.slot_number} (${elapsedH.toFixed(1)}h >= ${neemIntervalH}h)`,
          inputs: { dayInCycle: slot.day_in_cycle, hoursSinceNeem: Number(elapsedH.toFixed(1)), intervalHours: neemIntervalH },
        });
      }
    }

    // Rule 5: Day 6-7 sieve open/close + Day 7 reject-sweep reminder
    if (rules.sieve_control.enabled) {
      const shouldBeOpen = slot.day_in_cycle >= 6 ? 1 : 0;
      if (slot.sieve_open !== shouldBeOpen) {
        if (dryRun) {
          items.push({
            ruleId: 'sieve_control',
            slotNumber: slot.slot_number,
            status: 'DRY_RUN',
            summary: `[Dry Run] Would ${shouldBeOpen ? 'OPEN' : 'CLOSE'} 8mm SS304 sieve on Slot ${slot.slot_number} (Day ${slot.day_in_cycle}).`,
            action: { type: shouldBeOpen ? 'SIEVE_OPEN' : 'SIEVE_CLOSE', slotNumber: slot.slot_number },
            inputs: { dayInCycle: slot.day_in_cycle, currentSieveOpen: slot.sieve_open === 1 },
            result: { targetSieveOpen: shouldBeOpen === 1 },
          });
        } else if (config.mode === 'AUTO') {
          db.prepare('UPDATE slots SET sieve_open = ? WHERE id = ?').run(shouldBeOpen, slot.id);
          db.prepare(`
            INSERT INTO processing_events (unit_id, slot_number, batch_id, event_type, actor_name, actor_role, status, details_json, source, created_at)
            VALUES (?, ?, ?, ?, 'Autopilot (sieve_control)', 'autopilot', 'EXECUTED', ?, ?, ?)
          `).run(
            unitId,
            slot.slot_number,
            slot.active_batch_id,
            shouldBeOpen ? 'SIEVE_OPEN' : 'SIEVE_CLOSE',
            JSON.stringify({ automated: true, ruleId: 'sieve_control', dayInCycle: slot.day_in_cycle }),
            slot.source,
            nowIso
          );
          recordAutopilotRun(db, {
            unitId,
            slotNumber: slot.slot_number,
            ruleId: 'sieve_control',
            mode: config.mode,
            dryRun: false,
            status: 'EXECUTED',
            inputs: { dayInCycle: slot.day_in_cycle },
            action: { type: shouldBeOpen ? 'SIEVE_OPEN' : 'SIEVE_CLOSE' },
            result: { sieveOpen: shouldBeOpen === 1 },
            nowIso,
          });
        }
      }
      if (slot.day_in_cycle >= rules.sieve_control.sweepReminderDay && slot.trapped_rejects_kg > 0) {
        ensureOpenAlert(db, {
          unitId,
          slotNumber: slot.slot_number,
          batchId: slot.active_batch_id,
          severity: 'warning',
          code: 'SIEVE_SWEEP_DUE',
          title: `Day ${slot.day_in_cycle} Sieve Reject Sweep Due (Slot ${slot.slot_number})`,
          reason: `${slot.trapped_rejects_kg.toFixed(2)} kg non-compostable rejects trapped above 8mm SS304 sieve.`,
          recommendation: 'Operator: sweep trapped rejects into Front Dry/Metal Bay before next rotation.',
          supportingData: { trappedRejectsKg: slot.trapped_rejects_kg, dayInCycle: slot.day_in_cycle },
          nowIso,
        });
      }
    }
  }

  // Rule 4b: Low-tank alerts (water, neem, dry-leaf hopper)
  if (rules.neem_mist.enabled) {
    const lowPct = rules.neem_mist.lowTankAlertPct;
    const tanks: Array<{ key: string; pct: number; label: string }> = [
      { key: 'LOW_WATER_TANK', pct: unit.water_tank_pct, label: 'Water Spray Reservoir' },
      { key: 'LOW_NEEM_TANK', pct: unit.neem_tank_pct, label: 'Neem Repellent Tank' },
      { key: 'LOW_DRY_LEAF_HOPPER', pct: unit.dry_leaf_hopper_pct, label: 'Overhead Dry-Leaf Hopper' },
    ];
    for (const t of tanks) {
      if (t.pct < lowPct) {
        ensureOpenAlert(db, {
          unitId,
          slotNumber: null,
          batchId: null,
          severity: t.pct < 10 ? 'critical' : 'warning',
          code: t.key,
          title: `Low ${t.label} (${t.pct.toFixed(0)}%)`,
          reason: `${t.label} dropped below ${lowPct}% threshold.`,
          recommendation: `Refill ${t.label} to keep automated moisture/odor control active.`,
          supportingData: { tankPct: t.pct, thresholdPct: lowPct },
          nowIso,
        });
      }
    }
  }

  // Rule 6: Curing drawer logic (85% pre-lock + age-gated unlock evaluation + "Ready for inspection" alert)
  // INVARIANT: Autopilot NEVER approves a harvest, NEVER sets inspection PASSED, NEVER unlocks drawer!
  if (rules.curing_drawer.enabled) {
    for (const drw of drawers) {
      const shouldPrelock = drw.fill_pct >= settings.prelock_fill_pct ? 1 : 0;
      if (drw.pre_locked !== shouldPrelock && !dryRun) {
        db.prepare('UPDATE drawers SET pre_locked = ? WHERE id = ?').run(shouldPrelock, drw.id);
      }
      if (!drw.batch_id) continue;
      const batch = db.prepare('SELECT * FROM batches WHERE id = ?').get(drw.batch_id) as BatchRow | undefined;
      if (!batch || batch.stage === 'Harvested') continue;

      const curTemp = Math.max(29.5, 42 - batch.age_days * 0.45);
      const maturity = defaultAiEngine.estimateMaturity({
        batch,
        currentTempC: curTemp,
        currentMoisturePct: 45,
        stirEventsCount: 4,
      });
      const lock = evaluateHarvestLock({ ...drw, pre_locked: shouldPrelock }, batch, maturity.scorePct, settings);
      if (
        lock.gates.full.passed &&
        lock.gates.matureAge.passed &&
        lock.gates.matureAi.passed &&
        !lock.unlocked
      ) {
        if (dryRun) {
          items.push({
            ruleId: 'curing_drawer',
            slotNumber: null,
            status: 'DRY_RUN',
            summary: `[Dry Run] Drawer ${drw.drawer_code} (${batch.id}) eligible for Ready for Inspection alert (human approval still required).`,
            action: { type: 'READY_FOR_INSPECTION_ALERT', drawerCode: drw.drawer_code, batchId: batch.id },
            inputs: { fillPct: drw.fill_pct, ageDays: batch.age_days, maturityPct: maturity.scorePct },
            result: { humanInspectionRequired: true },
          });
        } else {
          if (batch.stage !== 'Ready for Harvest') {
            db.prepare("UPDATE batches SET stage = 'Ready for Harvest', ready_at = COALESCE(ready_at, ?) WHERE id = ?").run(
              nowIso,
              batch.id
            );
          }
          const created = ensureOpenAlert(db, {
            unitId,
            slotNumber: null,
            batchId: batch.id,
            severity: 'info',
            code: 'DRAWER_READY_INSPECTION',
            title: `Drawer ${drw.drawer_code} Ready for Inspection`,
            reason: `Batch ${batch.id} is ${drw.fill_pct.toFixed(0)}% full, ${batch.age_days}d old, and ${maturity.scorePct}% estimated maturity.`,
            recommendation: 'Human operator must inspect compost and sign approval to unlock drawer.',
            supportingData: { drawerCode: drw.drawer_code, fillPct: drw.fill_pct, ageDays: batch.age_days, maturityPct: maturity.scorePct },
            nowIso,
          });
          if (created) {
            recordAutopilotRun(db, {
              unitId,
              slotNumber: null,
              ruleId: 'curing_drawer',
              mode: config.mode,
              dryRun: false,
              status: 'INFO',
              inputs: { drawerCode: drw.drawer_code, fillPct: drw.fill_pct, ageDays: batch.age_days, maturityPct: maturity.scorePct },
              action: { type: 'READY_FOR_INSPECTION_ALERT', batchId: batch.id },
              result: { humanInspectionAndApprovalRequired: true },
              nowIso,
            });
          }
        }
      }
    }
  }

  // Rule 8: Marketplace automation (auto-draft un-listed harvested lots + optional order progression)
  if (rules.marketplace_automation.enabled && !dryRun) {
    if (rules.marketplace_automation.autoDraftOnHarvest) {
      const harvestedBatches = db
        .prepare("SELECT id FROM batches WHERE unit_id = ? AND stage = 'Harvested' AND inspection_status = 'PASSED' AND operator_approved = 1")
        .all(unitId) as Array<{ id: string }>;
      for (const hb of harvestedBatches) {
        const drafted = autoDraftListingForBatch(db, hb.id, nowIso);
        if (drafted) {
          recordAutopilotRun(db, {
            unitId,
            slotNumber: null,
            ruleId: 'marketplace_automation',
            mode: config.mode,
            dryRun: false,
            status: 'EXECUTED',
            inputs: { batchId: hb.id },
            action: { type: 'AUTO_DRAFT_LISTING', listingId: drafted.listingId },
            result: drafted,
            nowIso,
          });
        }
      }
    }

    if (rules.marketplace_automation.autoProgressOrders && config.mode === 'AUTO') {
      const nextMap: Record<string, string> = {
        PLACED: 'CONFIRMED',
        CONFIRMED: 'DISPATCHED',
        DISPATCHED: 'DELIVERED',
      };
      const openOrders = db
        .prepare("SELECT id, batch_id, status, updated_at FROM orders WHERE society_id = ? AND status != 'DELIVERED'")
        .all(unit.society_id) as Array<{ id: string; batch_id: string; status: string; updated_at: string }>;
      for (const ord of openOrders) {
        const ageMin = (nowMs - Date.parse(ord.updated_at)) / 60_000;
        const nextStatus = nextMap[ord.status];
        if (nextStatus && ageMin >= 15) {
          db.prepare('UPDATE orders SET status = ?, updated_at = ? WHERE id = ?').run(nextStatus, nowIso, ord.id);
          db.prepare(`
            INSERT INTO processing_events (unit_id, slot_number, batch_id, event_type, actor_name, actor_role, status, details_json, source, created_at)
            VALUES (?, NULL, ?, 'ORDER_STATUS_ADVANCED', 'Autopilot (marketplace_automation)', 'autopilot', 'EXECUTED', ?, 'simulated', ?)
          `).run(
            unitId,
            ord.batch_id,
            JSON.stringify({ automated: true, ruleId: 'marketplace_automation', orderId: ord.id, from: ord.status, to: nextStatus }),
            nowIso
          );
          recordAutopilotRun(db, {
            unitId,
            slotNumber: null,
            ruleId: 'marketplace_automation',
            mode: config.mode,
            dryRun: false,
            status: 'EXECUTED',
            inputs: { orderId: ord.id, previousStatus: ord.status },
            action: { type: 'ADVANCE_ORDER', nextStatus },
            result: { notificationSent: true, orderId: ord.id, status: nextStatus },
            nowIso,
          });
        }
      }
    }
  }

  return { unitId, mode: config.mode, platformEnabled, dryRun, items };
}

export function confirmAutopilotRun(db: DatabaseSync, runId: number, actorName: string) {
  const run = db.prepare('SELECT * FROM autopilot_runs WHERE id = ?').get(runId) as AutopilotRunRow | undefined;
  if (!run) return { error: 'Autopilot run not found', httpStatus: 404 };
  if (run.status !== 'RECOMMENDED') {
    return { error: `Run #${runId} is already ${run.status}`, httpStatus: 400 };
  }

  const nowIso = new Date().toISOString();
  const action = JSON.parse(run.action_json) as {
    type: string;
    slotNumber?: number;
    durationSec?: number;
    amount?: number;
  };

  if (action.type === 'DAILY_24H_SHIFT') {
    const res = performDailyShift(db, run.unit_id, `${actorName} (Autopilot Assist)`);
    db.prepare("UPDATE autopilot_runs SET status = 'EXECUTED', result_json = ?, resolved_at = ? WHERE id = ?").run(
      JSON.stringify({ confirmedBy: actorName, ...res }),
      nowIso,
      runId
    );
    return { httpStatus: 200, status: 'EXECUTED', result: res };
  }

  if (
    action.type === 'STIR' ||
    action.type === 'WATER_SPRAY' ||
    action.type === 'DRY_LEAF_DOSE' ||
    action.type === 'NEEM_MIST'
  ) {
    const outcome = executeActuatorAction(db, {
      unitId: run.unit_id,
      slotNumber: action.slotNumber ?? run.slot_number ?? 1,
      type: action.type,
      durationSec: action.durationSec ?? 20,
      amount: action.amount,
      actorName: `${actorName} (Autopilot Assist)`,
      actorRole: 'autopilot',
      automated: true,
      ruleId: run.rule_id,
    });
    const nextStatus = outcome.allowed
      ? outcome.moistureImproved === false
        ? 'ESCALATED'
        : 'EXECUTED'
      : 'BLOCKED';
    db.prepare('UPDATE autopilot_runs SET status = ?, result_json = ?, resolved_at = ? WHERE id = ?').run(
      nextStatus,
      JSON.stringify({ confirmedBy: actorName, ...outcome }),
      nowIso,
      runId
    );
    return { httpStatus: outcome.httpStatus, status: nextStatus, result: outcome };
  }

  db.prepare("UPDATE autopilot_runs SET status = 'EXECUTED', resolved_at = ? WHERE id = ?").run(nowIso, runId);
  return { httpStatus: 200, status: 'EXECUTED', result: {} };
}

export function dismissAutopilotRun(db: DatabaseSync, runId: number, actorName: string) {
  const run = db.prepare('SELECT * FROM autopilot_runs WHERE id = ?').get(runId) as AutopilotRunRow | undefined;
  if (!run) return { error: 'Autopilot run not found', httpStatus: 404 };
  const nowIso = new Date().toISOString();
  db.prepare("UPDATE autopilot_runs SET status = 'DISMISSED', result_json = ?, resolved_at = ? WHERE id = ?").run(
    JSON.stringify({ dismissedBy: actorName }),
    nowIso,
    runId
  );
  return { httpStatus: 200, status: 'DISMISSED' };
}

export function generateDailyHealthDigest(db: DatabaseSync, nowMs = Date.now()) {
  const nowIso = new Date(nowMs).toISOString();
  const units = db.prepare('SELECT * FROM units').all() as unknown as UnitRow[];
  const societies = db.prepare('SELECT * FROM societies').all() as unknown as SocietyRow[];
  const staleUnits: string[] = [];

  for (const u of units) {
    const hbAgeMin = (nowMs - Date.parse(u.last_heartbeat_at)) / 60_000;
    if (hbAgeMin > 20) {
      staleUnits.push(u.id);
      ensureOpenAlert(db, {
        unitId: u.id,
        slotNumber: null,
        batchId: null,
        severity: 'warning',
        code: 'STALE_UNIT_HEARTBEAT',
        title: `Unit ${u.id} Heartbeat Stale (${Math.round(hbAgeMin)}m)`,
        reason: `No unit heartbeat received for ${Math.round(hbAgeMin)} minutes.`,
        recommendation: 'Verify ESP32-S3 power and Wi-Fi uplink.',
        supportingData: { unitId: u.id, heartbeatAgeMin: Math.round(hbAgeMin) },
        nowIso,
      });
    }
  }

  const openAlerts = db.prepare('SELECT COUNT(*) as cnt FROM alerts WHERE resolved = 0').get() as { cnt: number };
  const emergencyStopped = units.filter((u) => u.emergency_stop === 1).map((u) => u.id);

  const summary = {
    generatedAt: nowIso,
    societyCount: societies.length,
    unitCount: units.length,
    onlineUnits: units.length - staleUnits.length,
    staleUnits,
    emergencyStoppedUnits: emergencyStopped,
    openAlertsCount: openAlerts.cnt,
  };
  const id = `RPT-DAILY-${nowMs}`;
  db.prepare("INSERT INTO platform_reports (id, report_type, summary_json, created_at) VALUES (?, 'DAILY_DIGEST', ?, ?)").run(
    id,
    JSON.stringify(summary),
    nowIso
  );
  return { id, reportType: 'DAILY_DIGEST', summary, createdAt: nowIso };
}

export function generateWeeklyImpactReport(db: DatabaseSync, nowMs = Date.now()) {
  const nowIso = new Date(nowMs).toISOString();
  const societies = db.prepare('SELECT * FROM societies').all() as unknown as SocietyRow[];
  const perSociety = societies.map((soc) => {
    const settings = db.prepare('SELECT * FROM settings WHERE society_id = ?').get(soc.id) as unknown as SettingsRow;
    const waste = db
      .prepare('SELECT COALESCE(SUM(starting_weight_kg), 0) as kg FROM batches WHERE society_id = ?')
      .get(soc.id) as { kg: number };
    const harvested = db
      .prepare("SELECT COALESCE(SUM(measured_final_weight_kg), 0) as kg FROM batches WHERE society_id = ? AND stage = 'Harvested'")
      .get(soc.id) as { kg: number };
    const co2e = Number((waste.kg * (settings?.co2e_saved_per_kg_waste ?? 0.58)).toFixed(2));
    return {
      societyId: soc.id,
      societyName: soc.name,
      wasteProcessedKg: Number(waste.kg.toFixed(2)),
      harvestedCompostKg: Number(harvested.kg.toFixed(2)),
      estimatedCo2eSavedKg: co2e,
    };
  });

  const summary = {
    generatedAt: nowIso,
    totalWasteProcessedKg: Number(perSociety.reduce((a, b) => a + b.wasteProcessedKg, 0).toFixed(2)),
    totalHarvestedCompostKg: Number(perSociety.reduce((a, b) => a + b.harvestedCompostKg, 0).toFixed(2)),
    totalEstimatedCo2eSavedKg: Number(perSociety.reduce((a, b) => a + b.estimatedCo2eSavedKg, 0).toFixed(2)),
    societies: perSociety,
  };
  const id = `RPT-WEEKLY-${nowMs}`;
  db.prepare("INSERT INTO platform_reports (id, report_type, summary_json, created_at) VALUES (?, 'WEEKLY_IMPACT', ?, ?)").run(
    id,
    JSON.stringify(summary),
    nowIso
  );
  return { id, reportType: 'WEEKLY_IMPACT', summary, createdAt: nowIso };
}

export function runAutopilotTick(db: DatabaseSync): void {
  if (!getPlatformAutopilotEnabled(db)) return;
  const units = db.prepare('SELECT id FROM units').all() as Array<Pick<UnitRow, 'id'>>;
  for (const u of units) {
    evaluateUnitAutopilot(db, u.id);
  }
  twinEvents.emit('autopilot:tick', { at: new Date().toISOString() });
}
