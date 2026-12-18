import React, { useState } from 'react';
import {
  AlertTriangle,
  ArrowRight,
  Compass,
  Droplets,
  Eye,
  Filter,
  Layers,
  Lock,
  Magnet,
  Thermometer,
  Wifi,
  X,
} from 'lucide-react';
import { SourceBadge } from './DataBadge';

export interface TwinSlot {
  id: string;
  slot_number: number;
  grid_row: number;
  grid_col: number;
  day_in_cycle: number;
  sieveOpen: boolean;
  trapped_rejects_kg: number;
  trapped_rejects_desc: string | null;
  upper_weight_kg: number;
  active_batch_id: string | null;
  lower_drawer_id: string;
  source: 'simulated' | 'real_device';
  realOverrideActive: boolean;
  temp_c: number;
  moisture_pct: number;
  motor_current_a: number;
  fault_code: string;
  anomalies: Array<{
    code: string;
    severity: 'info' | 'warning' | 'critical';
    title: string;
    reason: string;
    recommendation: string;
    supportingData: Record<string, string | number | boolean>;
  }>;
  batch: {
    id: string;
    stage: string;
    age_days: number;
    peak_temp_c: number;
  } | null;
}

export interface TwinDrawer {
  id: string;
  drawer_code: string;
  capacity_kg: number;
  current_weight_kg: number;
  fill_pct: number;
  preLocked: boolean;
  unlocked: boolean;
  post_drop_curing_days: number;
  batch_id: string | null;
  harvestLock: {
    unlocked: boolean;
    preLocked: boolean;
  };
}

export function SlidingGrid({
  slots,
  drawers,
  selectedSlot,
  onSelectSlot,
  dryBayWeightKg,
  metalCaughtCount,
  metalCaughtKg,
  dryLeafHopperPct,
  doorOpen,
}: {
  slots: TwinSlot[];
  drawers: TwinDrawer[];
  selectedSlot: number;
  onSelectSlot: (slotNumber: number) => void;
  dryBayWeightKg: number;
  metalCaughtCount: number;
  metalCaughtKg: number;
  dryLeafHopperPct: number;
  doorOpen: boolean;
}) {
  const [viewMode, setViewMode] = useState<'top' | 'cross'>('top');
  const [blueprintOpen, setBlueprintOpen] = useState(false);

  // Blueprint CIQ-BP-003 Rev 4 exact layout:
  // Back row (row 0): cols 0,1,2,3 -> Slots 5,6,7, NULL
  // Front row (row 1): cols 0,1,2,3 -> Slots 4,3,2,1 (1 under Fixed Intake)
  return (
    <div className="surface-card p-4 sm:p-5">
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[#8FA68C] pb-3">
        <div>
          <h2 className="font-display text-base sm:text-lg font-bold text-[#1F3D2F]">
            2×4 Sliding-Puzzle Cabinet Twin
          </h2>
          <p className="text-xs text-[#5A4632]">
            Blueprint CIQ-BP-003 Rev 4 · 7 isolated compartments + NULL space · Overhead intake stacked above Slot 1
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <div className="inline-flex rounded-lg border border-[#8FA68C] bg-[#A9BBA3]/30 p-0.5">
            <button
              type="button"
              onClick={() => setViewMode('top')}
              className={`flex items-center gap-1 rounded-md px-2.5 py-1 text-xs font-semibold ${
                viewMode === 'top' ? 'bg-[#1F3D2F] text-[#EFEBDD]' : 'text-[#1F3D2F]'
              }`}
            >
              <Compass className="h-3.5 w-3.5" />
              Top View (2×4)
            </button>
            <button
              type="button"
              onClick={() => setViewMode('cross')}
              className={`flex items-center gap-1 rounded-md px-2.5 py-1 text-xs font-semibold ${
                viewMode === 'cross' ? 'bg-[#1F3D2F] text-[#EFEBDD]' : 'text-[#1F3D2F]'
              }`}
            >
              <Layers className="h-3.5 w-3.5" />
              Dual-Tray Cross Section
            </button>
          </div>
          <button
            type="button"
            onClick={() => setBlueprintOpen(true)}
            className="btn-sage flex items-center gap-1 px-2.5 py-1 text-xs"
          >
            <Eye className="h-3.5 w-3.5" />
            Blueprint
          </button>
        </div>
      </div>

      {viewMode === 'top' ? (
        <div className="mt-4 space-y-3">
          {/* Row labels */}
          <div className="flex flex-wrap items-center justify-between gap-1 text-[11px] font-semibold text-[#5A4632]">
            <span>Back Row (Days 5 → 7 + NULL Indexing Space)</span>
            <span>Front Row (Days 4 ← 1 Fixed Overhead Intake)</span>
          </div>
          <div className="text-[11px] font-medium text-[#5A4632] sm:hidden">
            Swipe across grid to inspect all 4 columns
          </div>

          {/* 2x4 Animated Positioning Container */}
          <div className="overflow-x-auto pb-1">
            <div className="relative h-[290px] min-w-[560px] w-full rounded-xl border border-[#8FA68C] bg-[#A9BBA3]/25 p-2">
            {/* Fixed NULL (Ø) Space indicator at Row 0, Col 3 */}
            <div
              className="absolute flex flex-col items-center justify-center rounded-xl border-2 border-dashed border-[#8FA68C] bg-[#EFEBDD]/65 p-2 text-center"
              style={{
                left: 'calc(75% + 4px)',
                top: '8px',
                width: 'calc(25% - 10px)',
                height: 'calc(50% - 12px)',
              }}
            >
              <span className="font-display text-sm font-bold text-[#5A4632]">NULL (Ø)</span>
              <span className="mt-0.5 text-[11px] text-[#5A4632]">Empty Indexing Space</span>
              <span className="mt-1 inline-flex items-center gap-1 text-[10px] font-semibold text-[#1F3D2F]">
                24h X-Y Shift <ArrowRight className="h-3 w-3" />
              </span>
            </div>

            {/* Fixed Overhead Intake Badge anchored above Row 1, Col 3 */}
            <div
              className="pointer-events-none absolute z-20 flex justify-end pr-2"
              style={{
                left: 'calc(75% + 4px)',
                top: 'calc(50% - 6px)',
                width: 'calc(25% - 10px)',
              }}
            >
              <span className="inline-flex items-center gap-1 rounded-full bg-[#1F3D2F] px-2 py-0.5 text-[10px] font-semibold text-[#EFEBDD] shadow">
                <Magnet className="h-3 w-3" /> Fixed Intake (IN)
              </span>
            </div>

            {/* 7 Moving Active Slots */}
            {slots.map((slot) => {
              const isSelected = slot.slot_number === selectedSlot;
              const hasAlert = slot.anomalies.length > 0 || slot.fault_code !== 'NONE';
              const isCrit = slot.anomalies.some((a) => a.severity === 'critical') || slot.fault_code === 'SENSOR_FAULT';
              const isIntakeDock = slot.grid_row === 1 && slot.grid_col === 3;

              return (
                <button
                  key={slot.id}
                  type="button"
                  onClick={() => onSelectSlot(slot.slot_number)}
                  className={`puzzle-tile absolute z-10 flex flex-col justify-between rounded-xl border p-2 text-left cursor-pointer ${
                    isSelected
                      ? 'border-2 border-[#1F3D2F] bg-[#EFEBDD] shadow-md'
                      : hasAlert
                      ? 'border-[#A4543A] bg-[#EFEBDD]'
                      : 'border-[#8FA68C] bg-[#EFEBDD]/95 hover:border-[#1F3D2F]'
                  }`}
                  style={{
                    left: `calc(${slot.grid_col * 25}% + 6px)`,
                    top: `calc(${slot.grid_row * 50}% + 8px)`,
                    width: 'calc(25% - 12px)',
                    height: 'calc(50% - 14px)',
                  }}
                >
                  <div className="flex items-start justify-between gap-1">
                    <div>
                      <div className="flex items-center gap-1">
                        <span className="font-display text-xs sm:text-sm font-bold text-[#1F3D2F]">
                          Slot {slot.slot_number}
                        </span>
                        {isIntakeDock && (
                          <span className="rounded bg-[#B07A3E]/25 px-1 text-[10px] font-bold text-[#5A4632]">
                            IN
                          </span>
                        )}
                      </div>
                      <div className="text-[11px] font-semibold text-[#5A4632]">
                        Day {slot.day_in_cycle} · {slot.sieveOpen ? 'Sieving' : 'Active'}
                      </div>
                    </div>
                    <SourceBadge source={slot.source} compact />
                  </div>

                  <div className="grid grid-cols-2 gap-1 text-[11px]">
                    <div className="flex items-center gap-1 font-semibold text-[#1F3D2F]">
                      <Thermometer className="h-3 w-3 text-[#B07A3E]" />
                      {slot.temp_c <= -50 ? 'FAULT' : `${slot.temp_c.toFixed(1)}°C`}
                    </div>
                    <div className="flex items-center gap-1 font-semibold text-[#1F3D2F]">
                      <Droplets className="h-3 w-3 text-[#5A4632]" />
                      {slot.moisture_pct.toFixed(0)}%
                    </div>
                  </div>

                  <div className="flex items-center justify-between gap-1 border-t border-[#8FA68C]/50 pt-1 text-[10px] text-[#5A4632]">
                    <span className="truncate font-medium">
                      {slot.upper_weight_kg.toFixed(1)} kg
                    </span>
                    {slot.sieveOpen && (
                      <span className="inline-flex items-center gap-0.5 font-semibold text-[#1F3D2F]">
                        <Filter className="h-2.5 w-2.5" /> 8mm
                      </span>
                    )}
                    {hasAlert && (
                      <span
                        className={`inline-flex items-center gap-0.5 rounded px-1 font-bold ${
                          isCrit
                            ? 'bg-[#A4543A] text-[#EFEBDD]'
                            : 'bg-[#B07A3E]/25 text-[#5A4632]'
                        }`}
                      >
                        <AlertTriangle className="h-2.5 w-2.5" />
                        {slot.anomalies.length || 1}
                      </span>
                    )}
                  </div>
                </button>
              );
            })}
            </div>
          </div>

          {/* Unified Front Dry Waste & Separated Metals Bay */}
          <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-[#8FA68C] bg-[#A9BBA3]/35 px-4 py-2.5">
            <div className="flex items-center gap-2.5">
              <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-[#5A4632] text-[#EFEBDD]">
                <Magnet className="h-4 w-4" />
              </div>
              <div>
                <div className="text-xs font-bold text-[#1F3D2F]">
                  Unified Front Dry Waste &amp; Separated Metals Bay
                </div>
                <div className="text-[11px] text-[#5A4632]">
                  100% isolated from wet chambers · Direct drop chute from Slot 1 rotating neodymium magnet
                </div>
              </div>
            </div>
            <div className="flex items-center gap-4 text-xs font-semibold text-[#1F3D2F]">
              <span>Dry + Metal: {dryBayWeightKg.toFixed(1)} kg</span>
              <span>Metals Extracted: {metalCaughtCount} items ({metalCaughtKg.toFixed(2)} kg)</span>
              <span
                className={`rounded-full px-2 py-0.5 text-[11px] ${
                  doorOpen ? 'bg-[#A4543A] text-[#EFEBDD]' : 'bg-[#1F3D2F] text-[#EFEBDD]'
                }`}
              >
                {doorOpen ? 'Reed Door OPEN' : 'Door Latched'}
              </span>
            </div>
          </div>
        </div>
      ) : (
        /* Dual-Tray Vertical Separation Cross-Section View */
        <div className="mt-4 space-y-3">
          {/* Layer 1: Overhead Hoppers & Slot 1 Intake */}
          <div className="grid grid-cols-1 sm:grid-cols-4 gap-2">
            <div className="sm:col-span-3 rounded-xl border border-[#8FA68C] bg-[#A9BBA3]/25 p-3">
              <div className="flex items-center justify-between text-xs font-bold text-[#1F3D2F]">
                <span>Overhead Dry Leaves (“Brown Carbon”) Hopper</span>
                <span>{dryLeafHopperPct.toFixed(0)}% Full</span>
              </div>
              <p className="mt-1 text-[11px] text-[#5A4632]">
                Spans Cols 4/5, 3/6, 2/7 · Automated dosing flaps release dry carbon whenever slot moisture exceeds 65% (25:1–30:1 C:N).
              </p>
            </div>
            <div className="rounded-xl border-2 border-[#1F3D2F] bg-[#EFEBDD] p-3">
              <div className="text-xs font-bold text-[#1F3D2F]">Fixed Intake (Col 1/Ø)</div>
              <p className="mt-1 text-[11px] text-[#5A4632]">
                30° rain hood · RFID/QR shutter · HX711 scale · 180° Neodymium Magnet Drum → Front Metal Chute
              </p>
            </div>
          </div>

          {/* Layer 2: Upper Active Tray + 8mm Sieve */}
          <div className="rounded-xl border border-[#8FA68C] bg-[#EFEBDD] p-3">
            <div className="flex items-center justify-between">
              <span className="text-xs font-bold text-[#1F3D2F]">
                Upper Active Decomposition Trays (Days 1–5 Stir &amp; Heat · Days 6–7 8mm SS304 Sieve Open)
              </span>
              <span className="text-[11px] font-semibold text-[#5A4632]">
                Wire-free Pogo-pin + 24V Hex Drive
              </span>
            </div>
            <div className="mt-2 grid grid-cols-2 sm:grid-cols-7 gap-2">
              {slots
                .slice()
                .sort((a, b) => a.day_in_cycle - b.day_in_cycle)
                .map((s) => (
                  <button
                    key={s.id}
                    type="button"
                    onClick={() => onSelectSlot(s.slot_number)}
                    className={`rounded-lg border p-2 text-left text-xs ${
                      s.slot_number === selectedSlot
                        ? 'border-2 border-[#1F3D2F] bg-[#A9BBA3]/35'
                        : 'border-[#8FA68C] bg-[#EFEBDD]'
                    }`}
                  >
                    <div className="font-bold">Day {s.day_in_cycle} (S{s.slot_number})</div>
                    <div className="text-[11px] text-[#5A4632]">{s.temp_c.toFixed(1)}°C · {s.moisture_pct.toFixed(0)}%</div>
                    <div className="mt-1 text-[10px] font-semibold text-[#1F3D2F]">
                      {s.sieveOpen ? 'Sieve OPEN ↓' : 'Sieve Closed'}
                    </div>
                  </button>
                ))}
            </div>
          </div>

          {/* Layer 3: Lower Passive Curing Drawers */}
          <div className="rounded-xl border border-[#5A4632]/50 bg-[#5A4632]/10 p-3">
            <div className="flex items-center justify-between">
              <span className="text-xs font-bold text-[#1F3D2F]">
                Lower Passive Curing Drawers (Days 8–28 · Gasket-Sealed · Micro-Mesh Vents · Zero Stirrer)
              </span>
              <span className="text-[11px] font-semibold text-[#5A4632]">
                Age-Gated Harvest Lock (85% Pre-Lock + ≥21d + Inspected)
              </span>
            </div>
            <div className="mt-2 grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-2">
              {drawers.map((d) => (
                <div key={d.id} className="rounded-lg border border-[#8FA68C] bg-[#EFEBDD] p-2.5 text-xs">
                  <div className="flex items-center justify-between font-bold text-[#1F3D2F]">
                    <span>{d.drawer_code}</span>
                    <span className="inline-flex items-center gap-1">
                      <Lock className="h-3 w-3" />
                      {d.harvestLock.unlocked ? 'UNLOCKED' : d.preLocked ? 'PRE-LOCKED (≥85%)' : 'Curing'}
                    </span>
                  </div>
                  <div className="mt-1.5 h-2 w-full overflow-hidden rounded-full bg-[#A9BBA3]/45">
                    <div
                      className={`h-full ${d.preLocked ? 'bg-[#B07A3E]' : 'bg-[#1F3D2F]'}`}
                      style={{ width: `${Math.min(100, d.fill_pct)}%` }}
                    />
                  </div>
                  <div className="mt-1 flex justify-between text-[11px] text-[#5A4632]">
                    <span>{d.current_weight_kg.toFixed(1)} / {d.capacity_kg} kg ({d.fill_pct.toFixed(0)}%)</span>
                    <span>{d.batch_id ?? 'Empty'}</span>
                  </div>
                </div>
              ))}
            </div>
          </div>
        </div>
      )}

      {/* Blueprint Modal */}
      {blueprintOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-[#1F3D2F]/60 p-4">
          <div className="surface-card max-h-[90vh] w-full max-w-5xl overflow-auto bg-[#EFEBDD] p-4">
            <div className="flex items-center justify-between border-b border-[#8FA68C] pb-2">
              <div>
                <h3 className="font-display text-base font-bold text-[#1F3D2F]">
                  CompostIQ Structural &amp; Mechanical Blueprint (CIQ-BP-003 Rev 4)
                </h3>
                <p className="text-xs text-[#5A4632]">
                  Source-of-truth engineering drawing used for the Virtual Twin layout
                </p>
              </div>
              <button
                type="button"
                onClick={() => setBlueprintOpen(false)}
                className="rounded-lg p-1.5 text-[#1F3D2F] hover:bg-[#A9BBA3]/40"
              >
                <X className="h-5 w-5" />
              </button>
            </div>
            <img
              src="/blueprint.jpg"
              alt="CompostIQ 3-View Engineering Blueprint"
              className="mt-3 w-full rounded-lg border border-[#8FA68C]"
            />
          </div>
        </div>
      )}
    </div>
  );
}
