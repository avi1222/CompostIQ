import type { SettingsRow, SlotRow, UnitRow } from '../types.js';

export type ActuatorType = 'STIR' | 'WATER_SPRAY' | 'DRY_LEAF_DOSE' | 'NEEM_MIST';

export interface ActuatorCommandInput {
  type: ActuatorType;
  durationSec: number;
  amount?: number; // ml for WATER_SPRAY, grams for DRY_LEAF_DOSE
  simulatedMotorCurrentA?: number;
}

export interface InterlockEvaluationContext {
  unit: UnitRow;
  slot: SlotRow;
  settings: SettingsRow;
  lastRunAtIso: string | null;
  waterUsedLast24hMl: number;
  nowMs?: number;
}

export interface InterlockResult {
  allowed: boolean;
  status: 'EXECUTED' | 'BLOCKED' | 'AUTO_REVERSED';
  reason: string;
  interlockCode?:
    | 'EMERGENCY_STOP'
    | 'DOOR_OPEN'
    | 'SENSOR_FAULT'
    | 'MAX_RUNTIME_EXCEEDED'
    | 'COOLDOWN_ACTIVE'
    | 'WATER_SHOT_LIMIT'
    | 'WATER_DAILY_LIMIT'
    | 'TANK_LOW'
    | 'MOTOR_OVERCURRENT';
  cooldownRemainingMin?: number;
}

export function evaluateActuatorCommand(
  cmd: ActuatorCommandInput,
  ctx: InterlockEvaluationContext
): InterlockResult {
  const { unit, slot, settings, lastRunAtIso, waterUsedLast24hMl } = ctx;
  const nowMs = ctx.nowMs ?? Date.now();

  // 0. Global / Unit Emergency Stop Interlock
  if (unit.emergency_stop === 1) {
    return {
      allowed: false,
      status: 'BLOCKED',
      interlockCode: 'EMERGENCY_STOP',
      reason: `Blocked by Emergency Stop${unit.emergency_stop_reason ? `: ${unit.emergency_stop_reason}` : '. Clear Emergency Stop before operating actuators.'}`,
    };
  }

  // 1. Hardware Reed Switch Door/Lid Interlock
  if (unit.door_open === 1) {
    return {
      allowed: false,
      status: 'BLOCKED',
      interlockCode: 'DOOR_OPEN',
      reason:
        'Blocked by magnetic reed switch interlock: service door/lid is open. Close & latch door before operating paddles or sprayers.',
    };
  }

  // 2. Sensor Fault Interlock for automated/assisted moisture dosing
  if (
    (cmd.type === 'WATER_SPRAY' || cmd.type === 'DRY_LEAF_DOSE') &&
    (slot.fault_code === 'SENSOR_FAULT' ||
      slot.moisture_pct < 0 ||
      slot.moisture_pct > 100 ||
      slot.temp_c <= -50)
  ) {
    return {
      allowed: false,
      status: 'BLOCKED',
      interlockCode: 'SENSOR_FAULT',
      reason:
        'Blocked: Slot sensor fault detected. Moisture dosing is disabled until DS18B20/capacitive readings stabilize.',
    };
  }

  // 3. Max Run Time Limits
  const maxSecMap: Record<ActuatorType, number> = {
    STIR: settings.stir_max_sec,
    WATER_SPRAY: settings.water_max_sec,
    DRY_LEAF_DOSE: settings.dry_leaf_max_sec,
    NEEM_MIST: settings.neem_max_sec,
  };
  const maxSec = maxSecMap[cmd.type];
  if (cmd.durationSec <= 0 || cmd.durationSec > maxSec) {
    return {
      allowed: false,
      status: 'BLOCKED',
      interlockCode: 'MAX_RUNTIME_EXCEEDED',
      reason: `Blocked: requested ${cmd.durationSec}s exceeds ${cmd.type} max run limit (${maxSec}s).`,
    };
  }

  // 4. Cooldown Window Check
  const cooldownMap: Record<ActuatorType, number> = {
    STIR: settings.stir_cooldown_min,
    WATER_SPRAY: settings.water_cooldown_min,
    DRY_LEAF_DOSE: settings.dry_leaf_cooldown_min,
    NEEM_MIST: settings.neem_cooldown_min,
  };
  const cooldownMin = cooldownMap[cmd.type];
  if (lastRunAtIso) {
    const lastMs = Date.parse(lastRunAtIso);
    if (Number.isFinite(lastMs)) {
      const elapsedMin = (nowMs - lastMs) / 60000;
      if (elapsedMin < cooldownMin) {
        const remaining = Math.ceil(cooldownMin - elapsedMin);
        return {
          allowed: false,
          status: 'BLOCKED',
          interlockCode: 'COOLDOWN_ACTIVE',
          cooldownRemainingMin: remaining,
          reason: `Blocked by cooldown interlock: ${cmd.type} ran ${Math.floor(elapsedMin)}m ago. Wait ${remaining}m (cooldown: ${cooldownMin}m).`,
        };
      }
    }
  }

  // 5. Tank & Volume Limits
  if (cmd.type === 'WATER_SPRAY') {
    if (unit.water_tank_pct < 5) {
      return {
        allowed: false,
        status: 'BLOCKED',
        interlockCode: 'TANK_LOW',
        reason: `Blocked: water reservoir is critically low (${unit.water_tank_pct.toFixed(0)}%). Refill tank first.`,
      };
    }
    const shotMl = cmd.amount ?? 150;
    if (shotMl > settings.water_max_ml_shot) {
      return {
        allowed: false,
        status: 'BLOCKED',
        interlockCode: 'WATER_SHOT_LIMIT',
        reason: `Blocked: ${shotMl} ml exceeds single-shot spray limit (${settings.water_max_ml_shot} ml) to prevent soggy sludge.`,
      };
    }
    if (waterUsedLast24hMl + shotMl > settings.water_daily_limit_ml) {
      return {
        allowed: false,
        status: 'BLOCKED',
        interlockCode: 'WATER_DAILY_LIMIT',
        reason: `Blocked: adding ${shotMl} ml would exceed 24h water limit (${waterUsedLast24hMl}/${settings.water_daily_limit_ml} ml).`,
      };
    }
  }

  if (cmd.type === 'DRY_LEAF_DOSE' && unit.dry_leaf_hopper_pct < 5) {
    return {
      allowed: false,
      status: 'BLOCKED',
      interlockCode: 'TANK_LOW',
      reason: `Blocked: overhead dry-leaf hopper is empty (${unit.dry_leaf_hopper_pct.toFixed(0)}%).`,
    };
  }

  if (cmd.type === 'NEEM_MIST' && unit.neem_tank_pct < 5) {
    return {
      allowed: false,
      status: 'BLOCKED',
      interlockCode: 'TANK_LOW',
      reason: `Blocked: neem repellent tank is empty (${unit.neem_tank_pct.toFixed(0)}%).`,
    };
  }

  // 6. ACS712 Motor Current Overcurrent -> Auto-Reverse
  if (cmd.type === 'STIR') {
    const motorCurrent = cmd.simulatedMotorCurrentA ?? slot.motor_current_a;
    if (slot.fault_code === 'MOTOR_JAM' || motorCurrent > settings.motor_overcurrent_amps) {
      return {
        allowed: false,
        status: 'AUTO_REVERSED',
        interlockCode: 'MOTOR_OVERCURRENT',
        reason: `ACS712 detected ${motorCurrent.toFixed(1)} A (> ${settings.motor_overcurrent_amps} A threshold). Paddles auto-reversed for 2s and halted safely.`,
      };
    }
  }

  return {
    allowed: true,
    status: 'EXECUTED',
    reason: `${cmd.type} executed within all safety interlock limits.`,
  };
}
