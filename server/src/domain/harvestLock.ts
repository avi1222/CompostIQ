import type { BatchRow, DrawerRow, SettingsRow } from '../types.js';

export interface HarvestLockStatus {
  drawerId: string;
  drawerCode: string;
  fillPct: number;
  preLocked: boolean;
  canAcceptSiftedDrops: boolean;
  unlocked: boolean;
  gates: {
    full: { passed: boolean; current: number; required: number; label: string };
    matureAge: { passed: boolean; current: number; required: number; label: string };
    matureAi: { passed: boolean; current: number; required: number; label: string };
    inspected: { passed: boolean; status: string; label: string };
    approved: { passed: boolean; approvedBy: string | null; label: string };
  };
  blockingReasons: string[];
}

export function evaluateHarvestLock(
  drawer: DrawerRow,
  batch: BatchRow | null,
  aiMaturityEstimatePct: number,
  settings: SettingsRow
): HarvestLockStatus {
  const preLocked = drawer.fill_pct >= settings.prelock_fill_pct;
  const fullPassed = drawer.fill_pct >= settings.prelock_fill_pct;

  const ageDays = batch?.age_days ?? 0;
  const matureAgePassed = ageDays >= settings.min_harvest_age_days;
  const matureAiPassed = aiMaturityEstimatePct >= settings.min_harvest_maturity_pct;
  const inspectedPassed = batch?.inspection_status === 'PASSED';
  const approvedPassed = Boolean(batch && batch.operator_approved === 1);

  const blockingReasons: string[] = [];
  if (!batch) {
    blockingReasons.push('No batch linked to this curing drawer.');
  } else {
    if (!fullPassed) {
      blockingReasons.push(
        `Drawer fill is ${drawer.fill_pct.toFixed(0)}% (requires ≥${settings.prelock_fill_pct}% fullness before harvest).`
      );
    }
    if (!matureAgePassed) {
      blockingReasons.push(
        `Batch age is ${ageDays} days (requires ≥${settings.min_harvest_age_days} days curing).`
      );
    }
    if (!matureAiPassed) {
      blockingReasons.push(
        `AI Maturity Estimate is ${aiMaturityEstimatePct}% (requires ≥${settings.min_harvest_maturity_pct}%).`
      );
    }
    if (!inspectedPassed) {
      blockingReasons.push(
        `Operator physical inspection status is ${batch.inspection_status} (must be PASSED).`
      );
    }
    if (!approvedPassed) {
      blockingReasons.push('Operator digital approval is required before unlocking the drawer.');
    }
  }

  const unlocked = Boolean(
    batch &&
      fullPassed &&
      matureAgePassed &&
      matureAiPassed &&
      inspectedPassed &&
      approvedPassed
  );

  return {
    drawerId: drawer.id,
    drawerCode: drawer.drawer_code,
    fillPct: drawer.fill_pct,
    preLocked,
    canAcceptSiftedDrops: !preLocked,
    unlocked,
    gates: {
      full: {
        passed: fullPassed,
        current: drawer.fill_pct,
        required: settings.prelock_fill_pct,
        label: `Drawer Fullness ≥ ${settings.prelock_fill_pct}%`,
      },
      matureAge: {
        passed: matureAgePassed,
        current: ageDays,
        required: settings.min_harvest_age_days,
        label: `Curing Age ≥ ${settings.min_harvest_age_days} days`,
      },
      matureAi: {
        passed: matureAiPassed,
        current: aiMaturityEstimatePct,
        required: settings.min_harvest_maturity_pct,
        label: `AI Maturity Estimate ≥ ${settings.min_harvest_maturity_pct}%`,
      },
      inspected: {
        passed: inspectedPassed,
        status: batch?.inspection_status ?? 'PENDING',
        label: 'Physical Inspection Passed',
      },
      approved: {
        passed: approvedPassed,
        approvedBy: batch?.approved_by ?? null,
        label: 'Operator Approval Signed',
      },
    },
    blockingReasons,
  };
}
