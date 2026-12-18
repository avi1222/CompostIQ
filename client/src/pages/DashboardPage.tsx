import React, { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import {
  AlertTriangle,
  CheckCircle2,
  DoorClosed,
  DoorOpen,
  Droplets,
  FastForward,
  Leaf,
  Lock,
  Pause,
  Play,
  RefreshCw,
  RotateCcw,
  ShieldAlert,
  Sparkles,
  SprayCan,
  Wind,
  Wifi,
  Wrench,
} from 'lucide-react';
import {
  CartesianGrid,
  Line,
  LineChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import { apiFetch, ApiError } from '../api/client';
import { useAuth } from '../context/AuthContext';
import { EstimateBadge, SourceBadge } from '../components/DataBadge';
import { SlidingGrid, type TwinDrawer, type TwinSlot } from '../components/SlidingGrid';

interface UnitSnapshot {
  unit: {
    id: string;
    name: string;
    doorOpen: boolean;
    emergencyStop?: boolean;
    emergency_stop_reason?: string | null;
    autopilotMode?: string;
    activeAutopilotPauses?: Array<{ slot_number: number | null; actuator_type: string | null; paused_until: string }>;
    water_tank_pct: number;
    neem_tank_pct: number;
    dry_leaf_hopper_pct: number;
    dry_bay_weight_kg: number;
    metal_caught_count: number;
    metal_caught_kg: number;
    carbon_filter_health_pct: number;
    simPaused: boolean;
    sim_speed: number;
    sim_clock_iso: string;
    connectivityStatus: string;
    lastHeartbeatAgeMin: number;
  };
  society: { id: string; name: string; city: string; flat_count: number };
  slots: Array<
    TwinSlot & {
      maturityEstimate: {
        scorePct: number;
        label: 'Estimate';
        stageAssessment: string;
        reasons: string[];
        supportingData: Record<string, string | number | boolean>;
      } | null;
      recentReadings: Array<{
        temp_c: number;
        moisture_pct: number;
        weight_kg: number;
        source: string;
        recorded_at: string;
      }>;
    }
  >;
  drawers: Array<
    TwinDrawer & {
      batch: { id: string; stage: string; age_days: number; peak_temp_c: number } | null;
      maturityEstimate: { scorePct: number } | null;
      harvestLock: {
        unlocked: boolean;
        preLocked: boolean;
        blockingReasons: string[];
      };
    }
  >;
  activeAlerts: Array<{
    id: number;
    slot_number: number | null;
    batch_id: string | null;
    severity: string;
    code: string;
    title: string;
    reason: string;
    recommendation: string;
    created_at: string;
  }>;
  recentEvents: Array<{
    id: number;
    slot_number: number | null;
    batch_id: string | null;
    event_type: string;
    actor_name: string;
    actor_role?: string;
    status: string;
    details_json: string;
    source: string;
    created_at: string;
  }>;
}

const FIVE_STEPS = [
  { num: '1', name: 'Sense', desc: 'ESP32 + DS18B20 + Capacitive + HX711' },
  { num: '2', name: 'Act', desc: 'Stir, Spray, Dry Leaves, Neem w/ Interlocks' },
  { num: '3', name: 'Analyze', desc: 'AI Maturity Estimate & Anomalies' },
  { num: '4', name: 'Track', desc: 'Batch ID + 85% / ≥21d Harvest Lock' },
  { num: '5', name: 'Circulate', desc: 'Society Reuse & QR Marketplace' },
];

export function DashboardPage() {
  const { user, activeUnitId, demoMode } = useAuth();
  const [snapshot, setSnapshot] = useState<UnitSnapshot | null>(null);
  const [selectedSlotNum, setSelectedSlotNum] = useState<number>(3);
  const [loading, setLoading] = useState(true);
  const [feedback, setFeedback] = useState<{ ok: boolean; msg: string } | null>(null);
  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [waterMl, setWaterMl] = useState<number>(180);
  const [leafGrams, setLeafGrams] = useState<number>(250);

  const canOperate =
    user?.role === 'operator' || user?.role === 'society_admin' || user?.role === 'platform_admin';

  const loadSnapshot = useCallback(async () => {
    try {
      const data = await apiFetch<UnitSnapshot>(`/api/units/${activeUnitId}/state`);
      setSnapshot(data);
    } catch (err) {
      setFeedback({ ok: false, msg: err instanceof Error ? err.message : 'Failed to load unit state' });
    } finally {
      setLoading(false);
    }
  }, [activeUnitId]);

  useEffect(() => {
    loadSnapshot();
    const es = new EventSource(`/api/units/${activeUnitId}/stream`);
    const handleEvent = (ev: MessageEvent) => {
      try {
        const next = JSON.parse(ev.data) as UnitSnapshot;
        setSnapshot(next);
      } catch {
        // ignore malformed ping
      }
    };
    es.addEventListener('state', handleEvent);
    es.addEventListener('tick', handleEvent);
    es.addEventListener('shift', handleEvent);
    es.addEventListener('intake', handleEvent);
    es.addEventListener('actuator', handleEvent);
    es.addEventListener('interlock', handleEvent);
    es.addEventListener('fault', handleEvent);
    es.addEventListener('fault_cleared', handleEvent);
    es.addEventListener('real_reading', handleEvent);
    es.addEventListener('sim_control', handleEvent);
    es.addEventListener('batch_update', handleEvent);
    es.addEventListener('harvest', handleEvent);
    es.addEventListener('emergency_stop', handleEvent);

    const onEstop = () => loadSnapshot();
    window.addEventListener('ciq-estop-changed', onEstop);

    return () => {
      window.removeEventListener('ciq-estop-changed', onEstop);
      es.close();
    };
  }, [activeUnitId, loadSnapshot]);

  async function toggleEmergencyStop(active: boolean) {
    setBusyAction('ESTOP');
    try {
      await apiFetch(`/api/units/${activeUnitId}/emergency-stop`, {
        method: 'POST',
        body: JSON.stringify({ active, reason: active ? 'Engaged from Live Twin' : undefined }),
      });
      await loadSnapshot();
    } catch (err) {
      setFeedback({ ok: false, msg: err instanceof Error ? err.message : 'Emergency stop failed' });
    } finally {
      setBusyAction(null);
    }
  }

  async function runActuator(
    type: 'STIR' | 'WATER_SPRAY' | 'DRY_LEAF_DOSE' | 'NEEM_MIST' | 'SWEEP_REJECTS',
    extra?: { durationSec?: number; amount?: number }
  ) {
    setBusyAction(type);
    setFeedback(null);
    try {
      const res = await apiFetch<{
        reason: string;
        beforeMoisturePct?: number;
        afterMoisturePct?: number;
      }>(`/api/units/${activeUnitId}/actuators`, {
        method: 'POST',
        body: JSON.stringify({
          slotNumber: selectedSlotNum,
          type,
          durationSec: extra?.durationSec ?? 20,
          amount: extra?.amount,
        }),
      });
      const recheckNote =
        res.beforeMoisturePct !== undefined && res.afterMoisturePct !== undefined
          ? ` Moisture rechecked: ${res.beforeMoisturePct.toFixed(1)}% → ${res.afterMoisturePct.toFixed(1)}%.`
          : '';
      setFeedback({ ok: true, msg: `${res.reason}${recheckNote}` });
      await loadSnapshot();
    } catch (err) {
      if (err instanceof ApiError) {
        setFeedback({ ok: false, msg: err.message });
      } else {
        setFeedback({ ok: false, msg: 'Actuator command failed' });
      }
      await loadSnapshot();
    } finally {
      setBusyAction(null);
    }
  }

  async function runSimControl(action: 'PAUSE' | 'RESUME' | 'SET_SPEED' | 'RESET', speed?: number) {
    setBusyAction(action);
    try {
      const data = await apiFetch<UnitSnapshot>('/api/simulation/control', {
        method: 'POST',
        body: JSON.stringify({ unitId: activeUnitId, action, speed }),
      });
      setSnapshot(data);
      setFeedback({ ok: true, msg: `Simulation ${action.toLowerCase()} applied.` });
    } catch (err) {
      setFeedback({ ok: false, msg: err instanceof Error ? err.message : 'Simulation control failed' });
    } finally {
      setBusyAction(null);
    }
  }

  async function triggerShift() {
    setBusyAction('SHIFT');
    try {
      await apiFetch(`/api/units/${activeUnitId}/shift`, { method: 'POST' });
      setFeedback({ ok: true, msg: '24h Sliding-Puzzle Shift completed via NULL indexing space.' });
      await loadSnapshot();
    } catch (err) {
      setFeedback({ ok: false, msg: err instanceof Error ? err.message : 'Shift failed' });
    } finally {
      setBusyAction(null);
    }
  }

  async function triggerFault(faultType: string) {
    setBusyAction(faultType);
    try {
      await apiFetch('/api/simulation/inject-fault', {
        method: 'POST',
        body: JSON.stringify({ unitId: activeUnitId, slotNumber: selectedSlotNum, faultType }),
      });
      setFeedback({
        ok: faultType === 'CLEAR_FAULTS',
        msg:
          faultType === 'CLEAR_FAULTS'
            ? 'All injected faults & door interlock cleared.'
            : `Injected ${faultType.replace('_', ' ')} on Slot ${selectedSlotNum}.`,
      });
      await loadSnapshot();
    } catch (err) {
      setFeedback({ ok: false, msg: err instanceof Error ? err.message : 'Fault injection failed' });
    } finally {
      setBusyAction(null);
    }
  }

  if (loading || !snapshot) {
    return (
      <div className="surface-card p-8 text-center text-sm text-[#5A4632]">
        Loading CompostIQ Virtual Twin telemetry...
      </div>
    );
  }

  const { unit, society, slots, drawers, activeAlerts, recentEvents } = snapshot;
  const selectedSlot = slots.find((s) => s.slot_number === selectedSlotNum) ?? slots[0];
  const chartData = (selectedSlot?.recentReadings ?? []).map((r) => ({
    time: new Date(r.recorded_at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }),
    temp: r.temp_c,
    moisture: r.moisture_pct,
  }));

  return (
    <div className="space-y-4">
      {/* Emergency Stop Active Banner */}
      {unit.emergencyStop && (
        <div className="rounded-xl bg-[#A4543A] p-3.5 text-xs font-bold text-[#EFEBDD] flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <ShieldAlert className="h-4 w-4 shrink-0" />
            <span>
              EMERGENCY STOP ENGAGED: {unit.emergency_stop_reason || 'All actuators and Autopilot are disabled.'}
            </span>
          </div>
          {canOperate && (
            <button
              type="button"
              onClick={() => toggleEmergencyStop(false)}
              className="rounded-lg bg-[#EFEBDD] px-3 py-1 text-xs font-bold text-[#A4543A]"
            >
              Clear Emergency Stop
            </button>
          )}
        </div>
      )}

      {/* Header & 5-Step Story Bar */}
      <div className="surface-card p-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <div className="flex flex-wrap items-center gap-2">
              <h1 className="font-display text-xl sm:text-2xl font-bold text-[#1F3D2F]">
                {unit.name}
              </h1>
              <span className="inline-flex items-center gap-1 rounded-full bg-[#1F3D2F] px-2.5 py-0.5 text-xs font-semibold text-[#EFEBDD]">
                <Wifi className="h-3 w-3" />
                {unit.connectivityStatus}
              </span>
              <span
                className={`inline-flex items-center gap-1 rounded-full px-2.5 py-0.5 text-xs font-semibold ${
                  unit.doorOpen
                    ? 'bg-[#A4543A] text-[#EFEBDD]'
                    : 'bg-[#A9BBA3]/65 text-[#1F3D2F]'
                }`}
              >
                {unit.doorOpen ? <DoorOpen className="h-3 w-3" /> : <DoorClosed className="h-3 w-3" />}
                {unit.doorOpen ? 'Door Open (Interlock Active)' : 'Service Door Latched'}
              </span>
            </div>
            <p className="mt-0.5 text-xs text-[#5A4632]">
              {society.name}, {society.city} ({society.flat_count} flats) · Twin Clock:{' '}
              <span className="font-semibold text-[#1F3D2F]">
                {new Date(unit.sim_clock_iso).toLocaleString()}
              </span>
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2 text-xs font-semibold">
            <span className="rounded-lg border border-[#8FA68C] bg-[#A9BBA3]/30 px-2.5 py-1">
              Water Tank: {unit.water_tank_pct.toFixed(0)}%
            </span>
            <span className="rounded-lg border border-[#8FA68C] bg-[#A9BBA3]/30 px-2.5 py-1">
              Dry Leaves Hopper: {unit.dry_leaf_hopper_pct.toFixed(0)}%
            </span>
            <span className="rounded-lg border border-[#8FA68C] bg-[#A9BBA3]/30 px-2.5 py-1">
              Neem Tank: {unit.neem_tank_pct.toFixed(0)}%
            </span>
          </div>
        </div>

        {/* 5-Step Story Strip */}
        <div className="mt-3 grid grid-cols-2 sm:grid-cols-5 gap-2">
          {FIVE_STEPS.map((st) => (
            <div
              key={st.num}
              className="rounded-lg border border-[#8FA68C]/70 bg-[#A9BBA3]/20 px-2.5 py-1.5"
            >
              <div className="text-xs font-bold text-[#1F3D2F]">
                {st.num}. {st.name}
              </div>
              <div className="text-[11px] text-[#5A4632] truncate">{st.desc}</div>
            </div>
          ))}
        </div>
      </div>

      {/* Simulation Controls & Demo Fault Injector */}
      {canOperate && (
        <div className="surface-sage p-3.5">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-xs font-bold text-[#1F3D2F]">Simulation Controls:</span>
              <button
                type="button"
                onClick={() => runSimControl(unit.simPaused ? 'RESUME' : 'PAUSE')}
                className="btn-forest flex items-center gap-1 px-2.5 py-1 text-xs"
              >
                {unit.simPaused ? <Play className="h-3.5 w-3.5" /> : <Pause className="h-3.5 w-3.5" />}
                {unit.simPaused ? 'Resume' : 'Pause'}
              </button>
              <select
                aria-label="Simulation speed"
                value={unit.sim_speed}
                onChange={(e) => runSimControl('SET_SPEED', Number(e.target.value))}
                className="rounded-lg border border-[#8FA68C] bg-[#EFEBDD] px-2 py-1 text-xs font-semibold text-[#1F3D2F]"
              >
                <option value={1}>1× Real-time</option>
                <option value={60}>60× (1 hr / min)</option>
                <option value={1440}>1440× (1 day = 1 min)</option>
              </select>
              <button
                type="button"
                onClick={triggerShift}
                disabled={busyAction === 'SHIFT'}
                className="btn-sage flex items-center gap-1 px-2.5 py-1 text-xs"
              >
                <FastForward className="h-3.5 w-3.5" />
                24h Shift
              </button>
              {demoMode && (
                <button
                  type="button"
                  onClick={() => runSimControl('RESET')}
                  className="btn-sage flex items-center gap-1 px-2.5 py-1 text-xs"
                >
                  <RotateCcw className="h-3.5 w-3.5" />
                  Reset Demo
                </button>
              )}
            </div>

            {demoMode && selectedSlot?.source !== 'real_device' && (
              <div className="flex flex-wrap items-center gap-1.5">
              <span className="text-xs font-bold text-[#5A4632]">Inject Fault (Slot {selectedSlotNum}):</span>
              <button
                type="button"
                onClick={() => triggerFault('DRY_BATCH')}
                className="rounded-lg border border-[#B07A3E] bg-[#EFEBDD] px-2 py-1 text-[11px] font-semibold text-[#5A4632] hover:bg-[#B07A3E]/20"
              >
                Dry Batch
              </button>
              <button
                type="button"
                onClick={() => triggerFault('WET_BATCH')}
                className="rounded-lg border border-[#B07A3E] bg-[#EFEBDD] px-2 py-1 text-[11px] font-semibold text-[#5A4632] hover:bg-[#B07A3E]/20"
              >
                Wet Batch (&gt;65%)
              </button>
              <button
                type="button"
                onClick={() => triggerFault('OVERHEATING')}
                className="rounded-lg border border-[#A4543A] bg-[#EFEBDD] px-2 py-1 text-[11px] font-semibold text-[#A4543A] hover:bg-[#A4543A]/15"
              >
                Overheating
              </button>
              <button
                type="button"
                onClick={() => triggerFault('SENSOR_FAULT')}
                className="rounded-lg border border-[#A4543A] bg-[#EFEBDD] px-2 py-1 text-[11px] font-semibold text-[#A4543A] hover:bg-[#A4543A]/15"
              >
                Sensor Fault
              </button>
              <button
                type="button"
                onClick={() => triggerFault('MOTOR_JAM')}
                className="rounded-lg border border-[#A4543A] bg-[#EFEBDD] px-2 py-1 text-[11px] font-semibold text-[#A4543A] hover:bg-[#A4543A]/15"
              >
                Motor Jam
              </button>
              <button
                type="button"
                onClick={() => triggerFault('DOOR_OPEN')}
                className="rounded-lg border border-[#A4543A] bg-[#EFEBDD] px-2 py-1 text-[11px] font-semibold text-[#A4543A] hover:bg-[#A4543A]/15"
              >
                {unit.doorOpen ? 'Close Door' : 'Open Door'}
              </button>
              <button
                type="button"
                onClick={() => triggerFault('CLEAR_FAULTS')}
                className="btn-forest px-2 py-1 text-[11px]"
              >
                Clear Faults
              </button>
            </div>
            )}
          </div>
        </div>
      )}

      {feedback && (
        <div
          role="status"
          className={`flex items-center justify-between gap-2 rounded-xl px-4 py-2.5 text-xs font-semibold ${
            feedback.ok
              ? 'border border-[#1F3D2F] bg-[#A9BBA3]/45 text-[#1F3D2F]'
              : 'bg-[#A4543A] text-[#EFEBDD]'
          }`}
        >
          <span>{feedback.msg}</span>
          <button type="button" onClick={() => setFeedback(null)} className="underline">
            Dismiss
          </button>
        </div>
      )}

      {/* Main Grid + Selected Slot Inspector */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
        {/* Left 7 cols: 2x4 Sliding Puzzle + Lower Curing Drawers */}
        <div className="lg:col-span-7 space-y-4">
          <SlidingGrid
            slots={slots}
            drawers={drawers}
            selectedSlot={selectedSlotNum}
            onSelectSlot={setSelectedSlotNum}
            dryBayWeightKg={unit.dry_bay_weight_kg}
            metalCaughtCount={unit.metal_caught_count}
            metalCaughtKg={unit.metal_caught_kg}
            dryLeafHopperPct={unit.dry_leaf_hopper_pct}
            doorOpen={unit.doorOpen}
          />

          {/* Lower Curing Drawers & Age-Gated Harvest Lock Summary */}
          <div className="surface-card p-4">
            <div className="flex items-center justify-between border-b border-[#8FA68C] pb-2.5">
              <div>
                <h2 className="font-display text-base font-bold text-[#1F3D2F]">
                  Lower Passive Curing Drawers (Days 8–28)
                </h2>
                <p className="text-xs text-[#5A4632]">
                  Age-Gated Fullness Lock: 85% pre-lock halts sifted drops · Unlocks only when full + ≥21d + ≥90% Estimate + Inspected + Approved
                </p>
              </div>
              <Link to="/batches" className="text-xs font-semibold text-[#1F3D2F] underline">
                All Batches
              </Link>
            </div>

            <div className="mt-3 grid grid-cols-1 sm:grid-cols-3 gap-3">
              {drawers.map((d) => (
                <div key={d.id} className="rounded-xl border border-[#8FA68C] bg-[#A9BBA3]/20 p-3">
                  <div className="flex items-center justify-between">
                    <span className="font-display text-sm font-bold text-[#1F3D2F]">{d.drawer_code}</span>
                    <span
                      className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[10px] font-bold ${
                        d.harvestLock.unlocked
                          ? 'bg-[#1F3D2F] text-[#EFEBDD]'
                          : d.preLocked
                          ? 'bg-[#B07A3E]/25 text-[#5A4632] border border-[#B07A3E]'
                          : 'bg-[#A9BBA3]/60 text-[#1F3D2F]'
                      }`}
                    >
                      <Lock className="h-2.5 w-2.5" />
                      {d.harvestLock.unlocked
                        ? 'Unlocked'
                        : d.preLocked
                        ? '85% Pre-Locked'
                        : 'Locked (Curing)'}
                    </span>
                  </div>

                  <div className="mt-2 h-2.5 w-full overflow-hidden rounded-full bg-[#EFEBDD] border border-[#8FA68C]">
                    <div
                      className={`h-full ${d.preLocked ? 'bg-[#B07A3E]' : 'bg-[#1F3D2F]'}`}
                      style={{ width: `${Math.min(100, d.fill_pct)}%` }}
                    />
                  </div>
                  <div className="mt-1.5 flex items-center justify-between text-xs text-[#5A4632]">
                    <span className="font-semibold text-[#1F3D2F]">
                      {d.current_weight_kg.toFixed(1)}/{d.capacity_kg} kg ({d.fill_pct.toFixed(0)}%)
                    </span>
                    <span>{d.batch ? `${d.batch.age_days}d old` : 'Empty'}</span>
                  </div>

                  {d.batch && (
                    <div className="mt-2 flex items-center justify-between border-t border-[#8FA68C]/50 pt-2 text-[11px]">
                      <span className="font-semibold text-[#1F3D2F]">{d.batch.id}</span>
                      <Link
                        to={`/batches/${d.batch.id}`}
                        className="font-bold text-[#1F3D2F] underline"
                      >
                        {d.batch.stage === 'Ready for Harvest' ? 'Inspect & Unlock' : 'View Batch'}
                      </Link>
                    </div>
                  )}
                </div>
              ))}
            </div>
          </div>
        </div>

        {/* Right 5 cols: Selected Slot Inspector, AI Insights, Safe Actuators */}
        <div className="lg:col-span-5 space-y-4">
          {selectedSlot && (
            <div className="surface-card p-4 space-y-4">
              <div className="flex flex-wrap items-start justify-between gap-2 border-b border-[#8FA68C] pb-3">
                <div>
                  <div className="flex items-center gap-2">
                    <h2 className="font-display text-lg font-bold text-[#1F3D2F]">
                      Slot {selectedSlot.slot_number} Inspector
                    </h2>
                    <SourceBadge source={selectedSlot.source} />
                  </div>
                  <p className="text-xs text-[#5A4632]">
                    Day {selectedSlot.day_in_cycle} of 7 ·{' '}
                    {selectedSlot.sieveOpen ? '8mm SS304 Sieve Open' : 'Active Tray (Sieve Closed)'} ·{' '}
                    {selectedSlot.active_batch_id ? (
                      <Link to={`/batches/${selectedSlot.active_batch_id}`} className="font-semibold text-[#1F3D2F] underline">
                        {selectedSlot.active_batch_id}
                      </Link>
                    ) : (
                      'Empty'
                    )}
                  </p>
                  {selectedSlot.realOverrideActive && (
                    <p className="mt-1 text-[11px] font-semibold text-[#1F3D2F]">
                      Simulator paused for Slot {selectedSlot.slot_number} while live ESP32 readings arrive.
                    </p>
                  )}
                </div>
              </div>

              {/* Live Sensor Readouts */}
              <div className="grid grid-cols-3 gap-2">
                <div className="rounded-xl border border-[#8FA68C] bg-[#A9BBA3]/25 p-2.5">
                  <div className="flex items-center justify-between text-[11px] text-[#5A4632]">
                    <span>DS18B20</span>
                    <SourceBadge source={selectedSlot.source} compact />
                  </div>
                  <div className="mt-1 font-display text-lg font-bold text-[#1F3D2F]">
                    {selectedSlot.temp_c <= -50 ? 'FAULT' : `${selectedSlot.temp_c.toFixed(1)}°C`}
                  </div>
                </div>
                <div className="rounded-xl border border-[#8FA68C] bg-[#A9BBA3]/25 p-2.5">
                  <div className="flex items-center justify-between text-[11px] text-[#5A4632]">
                    <span>Moisture</span>
                    <SourceBadge source={selectedSlot.source} compact />
                  </div>
                  <div className="mt-1 font-display text-lg font-bold text-[#1F3D2F]">
                    {selectedSlot.moisture_pct.toFixed(1)}%
                  </div>
                </div>
                <div className="rounded-xl border border-[#8FA68C] bg-[#A9BBA3]/25 p-2.5">
                  <div className="flex items-center justify-between text-[11px] text-[#5A4632]">
                    <span>HX711 Wt</span>
                    <SourceBadge source={selectedSlot.source} compact />
                  </div>
                  <div className="mt-1 font-display text-lg font-bold text-[#1F3D2F]">
                    {selectedSlot.upper_weight_kg.toFixed(1)} kg
                  </div>
                </div>
              </div>

              {/* Trend Chart */}
              <div className="h-36 w-full rounded-xl border border-[#8FA68C] bg-[#EFEBDD] p-2">
                <ResponsiveContainer width="100%" height="100%">
                  <LineChart data={chartData}>
                    <CartesianGrid stroke="#A9BBA3" strokeDasharray="3 3" />
                    <XAxis dataKey="time" tick={{ fontSize: 10, fill: '#5A4632' }} />
                    <YAxis tick={{ fontSize: 10, fill: '#5A4632' }} domain={[20, 80]} />
                    <Tooltip
                      contentStyle={{
                        backgroundColor: '#EFEBDD',
                        borderColor: '#8FA68C',
                        fontSize: '12px',
                        color: '#1F3D2F',
                      }}
                    />
                    <Line type="monotone" dataKey="temp" name="Temp (°C)" stroke="#A4543A" strokeWidth={2} dot={false} isAnimationActive={false} />
                    <Line type="monotone" dataKey="moisture" name="Moisture (%)" stroke="#1F3D2F" strokeWidth={2} dot={false} isAnimationActive={false} />
                  </LineChart>
                </ResponsiveContainer>
              </div>

              {/* Rule-Based AI Maturity & Anomaly Reasoning */}
              {selectedSlot.maturityEstimate && (
                <div className="rounded-xl border border-[#8FA68C] bg-[#A9BBA3]/20 p-3 space-y-2">
                  <div className="flex items-center justify-between">
                    <div className="flex items-center gap-1.5 text-xs font-bold text-[#1F3D2F]">
                      <Sparkles className="h-4 w-4 text-[#B07A3E]" />
                      <span>AI Maturity Score: {selectedSlot.maturityEstimate.scorePct}%</span>
                    </div>
                    <EstimateBadge />
                  </div>
                  <p className="text-xs font-medium text-[#1F3D2F]">
                    {selectedSlot.maturityEstimate.stageAssessment}
                  </p>
                  <ul className="space-y-1 text-[11px] text-[#5A4632]">
                    {selectedSlot.maturityEstimate.reasons.map((r, idx) => (
                      <li key={idx}>• {r}</li>
                    ))}
                  </ul>
                </div>
              )}

              {/* Active Anomalies on this slot */}
              {selectedSlot.anomalies.length > 0 && (
                <div className="space-y-2">
                  {selectedSlot.anomalies.map((a) => (
                    <div
                      key={a.code}
                      className={`rounded-xl p-3 text-xs ${
                        a.severity === 'critical'
                          ? 'bg-[#A4543A] text-[#EFEBDD]'
                          : 'border border-[#B07A3E] bg-[#B07A3E]/20 text-[#1F3D2F]'
                      }`}
                    >
                      <div className="flex items-center gap-1.5 font-bold">
                        <AlertTriangle className="h-4 w-4 shrink-0" />
                        <span>{a.title}</span>
                      </div>
                      <p className="mt-1 opacity-95">{a.reason}</p>
                      <p className="mt-1 font-semibold">Action: {a.recommendation}</p>
                    </div>
                  ))}
                </div>
              )}

              {/* Safe Actuator Controls with Interlocks */}
              {canOperate && (
                <div className="space-y-2.5 border-t border-[#8FA68C] pt-3">
                  <div className="flex items-center justify-between text-xs font-bold text-[#1F3D2F]">
                    <span>Actuator Controls (Safety Interlocked)</span>
                    <span className="text-[11px] font-medium text-[#5A4632]">
                      ACS712: {selectedSlot.motor_current_a.toFixed(1)} A
                    </span>
                  </div>

                  <div className="grid grid-cols-2 gap-2">
                    <button
                      type="button"
                      disabled={busyAction !== null}
                      onClick={() => runActuator('STIR', { durationSec: 45 })}
                      className="btn-forest flex items-center justify-center gap-1.5 px-3 py-2 text-xs"
                    >
                      <RefreshCw className="h-3.5 w-3.5" />
                      Stir Now (45s)
                    </button>
                    <button
                      type="button"
                      disabled={busyAction !== null}
                      onClick={() => runActuator('NEEM_MIST', { durationSec: 6 })}
                      className="btn-sage flex items-center justify-center gap-1.5 px-3 py-2 text-xs"
                    >
                      <SprayCan className="h-3.5 w-3.5" />
                      Neem Mist (6s)
                    </button>
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                    <div className="flex items-center gap-1.5">
                      <input
                        type="number"
                        min={50}
                        max={250}
                        value={waterMl}
                        onChange={(e) => setWaterMl(Number(e.target.value))}
                        aria-label="Water spray milliliters"
                        className="w-20 rounded-lg border border-[#8FA68C] bg-[#EFEBDD] px-2 py-1.5 text-xs font-semibold"
                      />
                      <button
                        type="button"
                        disabled={busyAction !== null}
                        onClick={() => runActuator('WATER_SPRAY', { durationSec: 12, amount: waterMl })}
                        className="btn-sage flex-1 flex items-center justify-center gap-1 px-2.5 py-2 text-xs whitespace-nowrap"
                      >
                        <Droplets className="h-3.5 w-3.5 shrink-0" />
                        Spray Water
                      </button>
                    </div>

                    <div className="flex items-center gap-1.5">
                      <input
                        type="number"
                        min={50}
                        max={600}
                        value={leafGrams}
                        onChange={(e) => setLeafGrams(Number(e.target.value))}
                        aria-label="Dry leaves grams"
                        className="w-20 rounded-lg border border-[#8FA68C] bg-[#EFEBDD] px-2 py-1.5 text-xs font-semibold"
                      />
                      <button
                        type="button"
                        disabled={busyAction !== null}
                        onClick={() => runActuator('DRY_LEAF_DOSE', { durationSec: 8, amount: leafGrams })}
                        className="btn-sage flex-1 flex items-center justify-center gap-1 px-2.5 py-2 text-xs whitespace-nowrap"
                      >
                        <Leaf className="h-3.5 w-3.5 shrink-0" />
                        Dry Leaves
                      </button>
                    </div>
                  </div>

                  {selectedSlot.trapped_rejects_kg > 0 && (
                    <button
                      type="button"
                      disabled={busyAction !== null}
                      onClick={() => runActuator('SWEEP_REJECTS')}
                      className="btn-forest w-full flex items-center justify-center gap-1.5 py-2 text-xs"
                    >
                      <Wind className="h-3.5 w-3.5" />
                      Sweep {selectedSlot.trapped_rejects_kg.toFixed(2)} kg Sieve Rejects → Front Dry Bay
                    </button>
                  )}
                </div>
              )}
            </div>
          )}

          {/* Active Alerts & Moisture Recheck Event Log */}
          <div className="surface-card p-4 space-y-3">
            <h3 className="font-display text-sm font-bold text-[#1F3D2F]">
              Unit Alerts &amp; Interlock / Recheck Log
            </h3>
            {activeAlerts.length === 0 ? (
              <div className="flex items-center gap-2 rounded-lg bg-[#A9BBA3]/25 p-2.5 text-xs font-medium text-[#1F3D2F]">
                <CheckCircle2 className="h-4 w-4" />
                All compartments operating inside safe thermophilic &amp; moisture bands.
              </div>
            ) : (
              <div className="space-y-2 max-h-44 overflow-auto pr-1">
                {activeAlerts.slice(0, 4).map((al) => (
                  <div
                    key={al.id}
                    className={`rounded-lg p-2.5 text-xs ${
                      al.severity === 'critical'
                        ? 'bg-[#A4543A] text-[#EFEBDD]'
                        : 'border border-[#B07A3E] bg-[#B07A3E]/15 text-[#1F3D2F]'
                    }`}
                  >
                    <div className="font-bold flex items-center gap-1">
                      <ShieldAlert className="h-3.5 w-3.5 shrink-0" />
                      {al.title}
                    </div>
                    <div className="mt-0.5 opacity-95">{al.recommendation}</div>
                  </div>
                ))}
              </div>
            )}

            <div className="border-t border-[#8FA68C] pt-2.5">
              <div className="text-[11px] font-bold text-[#5A4632] mb-1.5">
                Recent Events &amp; Moisture Rechecks
              </div>
              <div className="space-y-1.5 max-h-48 overflow-auto pr-1">
                {recentEvents.slice(0, 8).map((ev) => {
                  const isAutomated =
                    ev.actor_role === 'autopilot' || ev.details_json.includes('"automated":true');
                  return (
                    <div
                      key={ev.id}
                      className="flex items-start justify-between gap-2 rounded-lg border border-[#8FA68C]/50 bg-[#A9BBA3]/15 px-2.5 py-1.5 text-[11px]"
                    >
                      <div>
                        <div className="flex flex-wrap items-center gap-1">
                          <span className="font-bold text-[#1F3D2F]">{ev.event_type}</span>
                          {isAutomated && (
                            <span className="rounded-full bg-[#1F3D2F] px-1.5 py-0.5 text-[9px] font-bold text-[#EFEBDD]">
                              Automated
                            </span>
                          )}
                          {ev.slot_number && <span className="text-[#5A4632]">· Slot {ev.slot_number}</span>}
                        </div>
                        <div className="text-[#5A4632] truncate max-w-[230px]">
                          {ev.actor_name} · {ev.details_json}
                        </div>
                      </div>
                      <span
                        className={`shrink-0 rounded px-1.5 py-0.5 text-[10px] font-bold ${
                          ev.status === 'BLOCKED' || ev.status === 'AUTO_REVERSED'
                            ? 'bg-[#A4543A] text-[#EFEBDD]'
                            : 'bg-[#1F3D2F] text-[#EFEBDD]'
                        }`}
                      >
                        {ev.status}
                      </span>
                    </div>
                  );
                })}
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
