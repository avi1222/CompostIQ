import React, { useCallback, useEffect, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { CheckCircle2, Lock, QrCode, ShieldCheck, Unlock, XCircle } from 'lucide-react';
import { QRCodeSVG } from 'qrcode.react';
import {
  CartesianGrid,
  Line,
  LineChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import { apiFetch } from '../api/client';
import { useAuth } from '../context/AuthContext';
import { EstimateBadge, MeasuredBadge, SourceBadge } from '../components/DataBadge';

interface BatchDetailResponse {
  batch: {
    id: string;
    stage: string;
    waste_type: string;
    source_label: string;
    starting_weight_kg: number;
    predicted_output_kg: number;
    measured_final_weight_kg: number | null;
    age_days: number;
    peak_temp_c: number;
    created_at: string;
    curing_started_at: string | null;
    ready_at: string | null;
    harvested_at: string | null;
    inspection_status: 'PENDING' | 'PASSED' | 'FAILED';
    inspection: {
      color: string;
      odor: string;
      texture: string;
      moistureFeel?: string;
      notes?: string;
      inspectedBy?: string;
    } | null;
    operatorApproved: boolean;
    approved_by: string | null;
    approved_at: string | null;
    data_source: 'simulated' | 'real_device';
  };
  society: { name: string; city: string };
  drawer: { id: string; drawer_code: string; current_weight_kg: number; fill_pct: number } | null;
  maturityEstimate: {
    scorePct: number;
    stageAssessment: string;
    reasons: string[];
  };
  outputPrediction: {
    predictedCompostKg: number;
    evaporatedWaterKg: number;
    biogenicCo2Kg: number;
    sievedRejectsKg: number;
  };
  harvestLock: {
    drawerCode: string;
    fillPct: number;
    preLocked: boolean;
    canAcceptSiftedDrops: boolean;
    unlocked: boolean;
    gates: Record<string, { passed: boolean; label: string; current?: number; required?: number; status?: string }>;
    blockingReasons: string[];
  } | null;
  readings: Array<{ temp_c: number; moisture_pct: number; weight_kg: number; recorded_at: string }>;
  events: Array<{ id: number; event_type: string; actor_name: string; status: string; details_json: string; created_at: string }>;
}

export function BatchDetailPage() {
  const { batchId } = useParams<{ batchId: string }>();
  const { user } = useAuth();
  const [data, setData] = useState<BatchDetailResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);

  // Inspection Form State
  const [color, setColor] = useState('Dark earthy brown-black');
  const [odor, setOdor] = useState('Clean forest soil, zero ammonia');
  const [texture, setTexture] = useState('Crumbly 8mm-sifted humus, zero plastic/glass');
  const [moistureFeel, setMoistureFeel] = useState('Moist wrung-sponge feel (~45%)');
  const [notes, setNotes] = useState('Verified thermophilic sanitization and curing.');
  const [harvestWeight, setHarvestWeight] = useState<number>(9.2);

  const canOperate =
    user?.role === 'operator' || user?.role === 'society_admin' || user?.role === 'platform_admin';

  const load = useCallback(async () => {
    if (!batchId) return;
    try {
      const res = await apiFetch<BatchDetailResponse>(`/api/batches/${batchId}`);
      setData(res);
      setHarvestWeight(res.drawer?.current_weight_kg || res.batch.predicted_output_kg || 9.2);
    } catch (err) {
      setMsg({ ok: false, text: err instanceof Error ? err.message : 'Failed to load batch' });
    } finally {
      setLoading(false);
    }
  }, [batchId]);

  useEffect(() => {
    load();
  }, [load]);

  async function submitInspection(passed: boolean) {
    if (!batchId) return;
    setMsg(null);
    try {
      await apiFetch(`/api/batches/${batchId}/inspect`, {
        method: 'POST',
        body: JSON.stringify({ passed, color, odor, texture, moistureFeel, notes }),
      });
      setMsg({ ok: passed, text: `Inspection recorded as ${passed ? 'PASSED' : 'FAILED'}.` });
      await load();
    } catch (err) {
      setMsg({ ok: false, text: err instanceof Error ? err.message : 'Inspection error' });
    }
  }

  async function approveHarvest() {
    if (!batchId) return;
    setMsg(null);
    try {
      await apiFetch(`/api/batches/${batchId}/approve-harvest`, { method: 'POST' });
      setMsg({ ok: true, text: 'Operator approval signed. Curing drawer UNLOCKED for physical harvest.' });
      await load();
    } catch (err) {
      setMsg({ ok: false, text: err instanceof Error ? err.message : 'Approval blocked' });
    }
  }

  async function completeHarvest() {
    if (!batchId) return;
    setMsg(null);
    try {
      const res = await apiFetch<{ measuredKg: number; inventoryLotId: string }>(
        `/api/batches/${batchId}/harvest`,
        {
          method: 'POST',
          body: JSON.stringify({ measuredWeightKg: Number(harvestWeight) }),
        }
      );
      setMsg({
        ok: true,
        text: `Harvest completed! HX711 measured ${res.measuredKg} kg → Inventory Lot ${res.inventoryLotId} created.`,
      });
      await load();
    } catch (err) {
      setMsg({ ok: false, text: err instanceof Error ? err.message : 'Harvest blocked' });
    }
  }

  if (loading) {
    return <div className="surface-card p-8 text-center text-sm text-[#5A4632]">Loading batch audit...</div>;
  }
  if (!data) {
    return (
      <div className="rounded-xl bg-[#A4543A] p-4 text-sm font-semibold text-[#EFEBDD]">
        {msg?.text ?? 'Batch not found'}
      </div>
    );
  }

  const { batch, society, maturityEstimate, outputPrediction, harvestLock, readings, events } = data;
  const publicUrl = `${window.location.origin}/public/batch/${batch.id}`;
  const chartData = readings.map((r) => ({
    date: new Date(r.recorded_at).toLocaleDateString([], { month: 'short', day: 'numeric' }),
    temp: r.temp_c,
    moisture: r.moisture_pct,
  }));

  return (
    <div className="space-y-4">
      {/* Header */}
      <div className="surface-card p-4 sm:p-5 flex flex-wrap items-start justify-between gap-4">
        <div>
          <div className="flex flex-wrap items-center gap-2">
            <h1 className="font-display text-xl sm:text-2xl font-bold text-[#1F3D2F]">
              Batch {batch.id}
            </h1>
            <SourceBadge source={batch.data_source} />
            <span className="rounded-full bg-[#1F3D2F] px-2.5 py-0.5 text-xs font-bold text-[#EFEBDD]">
              {batch.stage}
            </span>
          </div>
          <p className="mt-1 text-xs text-[#5A4632]">
            {society.name}, {society.city} · {batch.waste_type} · Age {batch.age_days} days · Peak Temp{' '}
            {batch.peak_temp_c.toFixed(1)}°C
          </p>
        </div>

        <Link
          to={`/public/batch/${batch.id}`}
          className="btn-sage inline-flex items-center gap-1.5 px-3 py-1.5 text-xs"
        >
          <QrCode className="h-4 w-4" />
          View Public QR Passport
        </Link>
      </div>

      {msg && (
        <div
          className={`rounded-xl px-4 py-2.5 text-xs font-semibold ${
            msg.ok ? 'border border-[#1F3D2F] bg-[#A9BBA3]/45 text-[#1F3D2F]' : 'bg-[#A4543A] text-[#EFEBDD]'
          }`}
        >
          {msg.text}
        </div>
      )}

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
        {/* Left 7 cols: Predicted vs Measured, Chart, Audit Events */}
        <div className="lg:col-span-7 space-y-4">
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            <div className="surface-card p-3.5">
              <div className="text-xs font-semibold text-[#5A4632]">Incoming Waste</div>
              <div className="mt-1 font-display text-xl font-bold text-[#1F3D2F]">
                {batch.starting_weight_kg.toFixed(1)} kg
              </div>
              <div className="mt-1">
                <MeasuredBadge label="HX711 Intake" />
              </div>
            </div>
            <div className="surface-card p-3.5">
              <div className="flex items-center justify-between text-xs font-semibold text-[#5A4632]">
                <span>Expected Compost</span>
                <EstimateBadge />
              </div>
              <div className="mt-1 font-display text-xl font-bold text-[#1F3D2F]">
                ~{outputPrediction.predictedCompostKg.toFixed(2)} kg
              </div>
              <div className="text-[11px] text-[#5A4632]">
                Evap: ~{outputPrediction.evaporatedWaterKg} kg · CO₂: ~{outputPrediction.biogenicCo2Kg} kg
              </div>
            </div>
            <div className="surface-card p-3.5">
              <div className="text-xs font-semibold text-[#5A4632]">Final Harvested Weight</div>
              <div className="mt-1 font-display text-xl font-bold text-[#1F3D2F]">
                {batch.measured_final_weight_kg !== null
                  ? `${batch.measured_final_weight_kg.toFixed(2)} kg`
                  : 'Pending Harvest'}
              </div>
              <div className="mt-1">
                {batch.measured_final_weight_kg !== null ? (
                  <MeasuredBadge />
                ) : (
                  <span className="text-[11px] text-[#5A4632]">Awaiting drawer unlock</span>
                )}
              </div>
            </div>
          </div>

          {/* Sensor History Chart */}
          <div className="surface-card p-4">
            <div className="flex items-center justify-between mb-2">
              <h2 className="font-display text-sm font-bold text-[#1F3D2F]">
                Thermal &amp; Moisture Traceability Curve
              </h2>
              <div className="flex items-center gap-2 text-xs">
                <span>AI Maturity: {maturityEstimate.scorePct}%</span>
                <EstimateBadge />
              </div>
            </div>
            <div className="h-52 w-full">
              <ResponsiveContainer width="100%" height="100%">
                <LineChart data={chartData}>
                  <CartesianGrid stroke="#A9BBA3" strokeDasharray="3 3" />
                  <XAxis dataKey="date" tick={{ fontSize: 10, fill: '#5A4632' }} />
                  <YAxis tick={{ fontSize: 10, fill: '#5A4632' }} domain={[20, 75]} />
                  <Tooltip
                    contentStyle={{
                      backgroundColor: '#EFEBDD',
                      borderColor: '#8FA68C',
                      fontSize: '12px',
                    }}
                  />
                  <Line type="monotone" dataKey="temp" name="Temp (°C)" stroke="#A4543A" strokeWidth={2} isAnimationActive={false} />
                  <Line type="monotone" dataKey="moisture" name="Moisture (%)" stroke="#1F3D2F" strokeWidth={2} isAnimationActive={false} />
                </LineChart>
              </ResponsiveContainer>
            </div>
            <ul className="mt-2 space-y-1 text-xs text-[#5A4632]">
              {maturityEstimate.reasons.map((r, i) => (
                <li key={i}>• {r}</li>
              ))}
            </ul>
          </div>

          {/* Processing Audit Log */}
          <div className="surface-card p-4">
            <h2 className="font-display text-sm font-bold text-[#1F3D2F] border-b border-[#8FA68C] pb-2">
              Timestamped Lifecycle &amp; Audit Events
            </h2>
            <div className="mt-2.5 space-y-2 max-h-64 overflow-auto pr-1">
              {events.map((ev) => {
                const isAuto = ev.details_json.includes('"automated":true') || ev.actor_name.startsWith('Autopilot');
                return (
                  <div
                    key={ev.id}
                    className="flex items-start justify-between gap-2 rounded-lg border border-[#8FA68C]/60 bg-[#A9BBA3]/15 p-2.5 text-xs"
                  >
                    <div>
                      <div className="flex flex-wrap items-center gap-1.5 font-bold text-[#1F3D2F]">
                        <span>{ev.event_type}</span>
                        {isAuto && (
                          <span className="rounded-full bg-[#1F3D2F] px-1.5 py-0.5 text-[10px] font-bold text-[#EFEBDD]">
                            Automated
                          </span>
                        )}
                        <span className="font-medium text-[#5A4632]">· {ev.actor_name}</span>
                      </div>
                      <div className="text-[11px] text-[#5A4632] break-all">{ev.details_json}</div>
                    </div>
                    <span className="shrink-0 text-[10px] text-[#5A4632]">
                      {new Date(ev.created_at).toLocaleString()}
                    </span>
                  </div>
                );
              })}
            </div>
          </div>
        </div>

        {/* Right 5 cols: Age-Gated Harvest Lock, Inspection Form, QR Sticker */}
        <div className="lg:col-span-5 space-y-4">
          {/* Age-Gated Harvest Lock Card */}
          {harvestLock && (
            <div className="surface-card p-4 space-y-3">
              <div className="flex items-center justify-between border-b border-[#8FA68C] pb-2">
                <div className="flex items-center gap-2">
                  {harvestLock.unlocked ? (
                    <Unlock className="h-5 w-5 text-[#1F3D2F]" />
                  ) : (
                    <Lock className="h-5 w-5 text-[#A4543A]" />
                  )}
                  <h2 className="font-display text-base font-bold text-[#1F3D2F]">
                    Age-Gated Harvest Lock ({harvestLock.drawerCode})
                  </h2>
                </div>
                <span
                  className={`rounded-full px-2.5 py-0.5 text-[11px] font-bold ${
                    harvestLock.unlocked ? 'bg-[#1F3D2F] text-[#EFEBDD]' : 'bg-[#A4543A] text-[#EFEBDD]'
                  }`}
                >
                  {harvestLock.unlocked ? 'UNLOCKED' : 'LOCKED'}
                </span>
              </div>

              <div className="text-xs text-[#5A4632]">
                85% Pre-Lock Status:{' '}
                <strong className="text-[#1F3D2F]">
                  {harvestLock.preLocked
                    ? `Active (${harvestLock.fillPct}% full — sifted drops halted)`
                    : `Collecting (${harvestLock.fillPct}% full)`}
                </strong>
              </div>

              <div className="space-y-1.5">
                {Object.entries(harvestLock.gates).map(([key, g]) => (
                  <div
                    key={key}
                    className="flex items-center justify-between rounded-lg border border-[#8FA68C]/70 bg-[#A9BBA3]/15 px-3 py-2 text-xs"
                  >
                    <span className="font-medium text-[#1F3D2F]">{g.label}</span>
                    {g.passed ? (
                      <span className="inline-flex items-center gap-1 font-bold text-[#1F3D2F]">
                        <CheckCircle2 className="h-4 w-4" /> Pass
                      </span>
                    ) : (
                      <span className="inline-flex items-center gap-1 font-bold text-[#A4543A]">
                        <XCircle className="h-4 w-4" /> Pending
                      </span>
                    )}
                  </div>
                ))}
              </div>

              {canOperate && batch.stage !== 'Harvested' && (
                <div className="space-y-2 border-t border-[#8FA68C] pt-3">
                  <button
                    type="button"
                    disabled={batch.inspection_status !== 'PASSED' || batch.operatorApproved}
                    onClick={approveHarvest}
                    className="btn-forest w-full py-2 text-xs"
                  >
                    <ShieldCheck className="inline h-4 w-4 mr-1" />
                    {batch.operatorApproved ? `Approved by ${batch.approved_by}` : '1. Sign Operator Harvest Approval'}
                  </button>

                  <div className="flex items-center gap-2">
                    <input
                      type="number"
                      step={0.1}
                      min={0.5}
                      value={harvestWeight}
                      onChange={(e) => setHarvestWeight(Number(e.target.value))}
                      aria-label="HX711 Harvested Weight kg"
                      className="w-24 rounded-lg border border-[#8FA68C] bg-[#EFEBDD] px-2.5 py-2 text-xs font-bold"
                    />
                    <button
                      type="button"
                      disabled={!harvestLock.unlocked}
                      onClick={completeHarvest}
                      className="btn-forest flex-1 py-2 text-xs"
                    >
                      2. Pull Drawer &amp; Weigh Harvest (kg)
                    </button>
                  </div>
                </div>
              )}
            </div>
          )}

          {/* Operator Physical Inspection Form */}
          {canOperate && batch.stage !== 'Harvested' && (
            <div className="surface-card p-4 space-y-2.5">
              <h2 className="font-display text-sm font-bold text-[#1F3D2F]">
                Operator Quality Inspection Form
              </h2>
              <div className="grid grid-cols-1 gap-2 text-xs">
                <label className="font-semibold text-[#5A4632]">
                  Color &amp; Humus Appearance
                  <input
                    type="text"
                    value={color}
                    onChange={(e) => setColor(e.target.value)}
                    className="mt-1 w-full rounded-lg border border-[#8FA68C] bg-[#EFEBDD] px-2.5 py-1.5 text-[#1F3D2F]"
                  />
                </label>
                <label className="font-semibold text-[#5A4632]">
                  Odor Check
                  <input
                    type="text"
                    value={odor}
                    onChange={(e) => setOdor(e.target.value)}
                    className="mt-1 w-full rounded-lg border border-[#8FA68C] bg-[#EFEBDD] px-2.5 py-1.5 text-[#1F3D2F]"
                  />
                </label>
                <label className="font-semibold text-[#5A4632]">
                  8mm Sieve Purity &amp; Texture
                  <input
                    type="text"
                    value={texture}
                    onChange={(e) => setTexture(e.target.value)}
                    className="mt-1 w-full rounded-lg border border-[#8FA68C] bg-[#EFEBDD] px-2.5 py-1.5 text-[#1F3D2F]"
                  />
                </label>
                <label className="font-semibold text-[#5A4632]">
                  Moisture Squeeze Test
                  <input
                    type="text"
                    value={moistureFeel}
                    onChange={(e) => setMoistureFeel(e.target.value)}
                    className="mt-1 w-full rounded-lg border border-[#8FA68C] bg-[#EFEBDD] px-2.5 py-1.5 text-[#1F3D2F]"
                  />
                </label>
                <label className="font-semibold text-[#5A4632]">
                  Inspector Notes
                  <input
                    type="text"
                    value={notes}
                    onChange={(e) => setNotes(e.target.value)}
                    className="mt-1 w-full rounded-lg border border-[#8FA68C] bg-[#EFEBDD] px-2.5 py-1.5 text-[#1F3D2F]"
                  />
                </label>
              </div>
              <div className="flex gap-2 pt-1">
                <button
                  type="button"
                  onClick={() => submitInspection(true)}
                  className="btn-forest flex-1 py-2 text-xs"
                >
                  Mark Inspection PASSED
                </button>
                <button
                  type="button"
                  onClick={() => submitInspection(false)}
                  className="btn-terracotta px-3 py-2 text-xs"
                >
                  Fail
                </button>
              </div>
            </div>
          )}

          {/* Printable Bag QR Sticker */}
          <div className="surface-card p-4 flex items-center gap-4">
            <div className="rounded-xl border border-[#8FA68C] bg-[#EFEBDD] p-2">
              <QRCodeSVG value={publicUrl} size={96} fgColor="#1F3D2F" bgColor="#EFEBDD" />
            </div>
            <div className="text-xs space-y-1">
              <div className="font-display text-sm font-bold text-[#1F3D2F]">
                Printable Bag QR Sticker
              </div>
              <p className="text-[#5A4632]">
                Scan to verify thermal sanitization ({batch.peak_temp_c.toFixed(1)}°C), curing age ({batch.age_days}d), and operator approval.
              </p>
              <Link to={`/public/batch/${batch.id}`} className="inline-block font-bold text-[#1F3D2F] underline">
                Open Public QR Page
              </Link>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
