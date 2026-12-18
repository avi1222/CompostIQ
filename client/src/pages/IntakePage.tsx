import React, { useCallback, useEffect, useState } from 'react';
import { CheckCircle2, Magnet, QrCode, Scale, ShieldCheck, Sparkles, Wifi } from 'lucide-react';
import { apiFetch } from '../api/client';
import { useAuth } from '../context/AuthContext';
import { SourceBadge } from '../components/DataBadge';

interface IntakeLog {
  id: number;
  batch_id: string | null;
  resident_name: string;
  flat_number: string;
  wing: string;
  auth_method: 'RFID' | 'QR';
  waste_stream: 'wet' | 'dry';
  waste_type: string;
  weight_kg: number;
  metal_detected: number;
  metal_item: string | null;
  plastic_present: number;
  recorded_at: string;
}

interface UnitIntakeSnapshot {
  unit: {
    id: string;
    name: string;
    dry_bay_weight_kg: number;
    metal_caught_count: number;
    metal_caught_kg: number;
  };
  society: { name: string; wings: string[] };
  slots: Array<{
    slot_number: number;
    day_in_cycle: number;
    active_batch_id: string | null;
    upper_weight_kg: number;
    source?: 'simulated' | 'real_device';
  }>;
  recentIntakes: IntakeLog[];
}

const RESIDENTS_PRESETS = [
  { name: 'Mrs. Sharma', flat: 'Flat 302', wing: 'Wing B' },
  { name: 'Mr. Deshmukh', flat: 'Flat 104', wing: 'Wing A' },
  { name: 'Mrs. Iyer', flat: 'Flat 405', wing: 'Wing C' },
  { name: 'Kulkarni Family', flat: 'Flat 201', wing: 'Wing A' },
];

export function IntakePage() {
  const { activeUnitId, user, demoMode } = useAuth();
  const [snap, setSnap] = useState<UnitIntakeSnapshot | null>(null);
  const [residentIdx, setResidentIdx] = useState(0);
  const [authMethod, setAuthMethod] = useState<'RFID' | 'QR'>('RFID');
  const [wasteStream, setWasteStream] = useState<'wet' | 'dry'>('wet');
  const [wasteType, setWasteType] = useState('Vegetable peels & tea leaves');
  const [weightKg, setWeightKg] = useState(1.5);
  const [accidentalMetal, setAccidentalMetal] = useState(true);
  const [metalItem, setMetalItem] = useState('Stainless steel spoon');
  const [accidentalPlastic, setAccidentalPlastic] = useState(true);
  const [submitting, setSubmitting] = useState(false);
  const [stageAnim, setStageAnim] = useState<string | null>(null);
  const [result, setResult] = useState<{
    status: string;
    message?: string;
    batchId: string | null;
    hx711NetWeightKg?: number;
    metalExtracted?: boolean;
    metalItem?: string | null;
    plasticNote?: string | null;
  } | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const data = await apiFetch<UnitIntakeSnapshot>(`/api/units/${activeUnitId}/state`);
      setSnap(data);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load unit');
    }
  }, [activeUnitId]);

  useEffect(() => {
    load();
  }, [load]);

  async function handleIntakeSubmit(e: React.FormEvent) {
    e.preventDefault();
    setSubmitting(true);
    setError(null);
    setResult(null);

    const chosen = RESIDENTS_PRESETS[residentIdx];
    const residentName = user?.role === 'resident' ? user.name : chosen.name;
    const flatNumber = user?.role === 'resident' && user.flatNumber ? user.flatNumber : chosen.flat;
    const wing = user?.role === 'resident' && user.wing ? user.wing : chosen.wing;

    try {
      setStageAnim(`1/4 ${authMethod} tap authenticated (${flatNumber}) → Motorized guillotine shutter opening...`);
      await new Promise((r) => setTimeout(r, 320));
      setStageAnim('2/4 IR break-beam clear → HX711 Load Cell weighing waste...');
      await new Promise((r) => setTimeout(r, 320));
      setStageAnim(
        wasteStream === 'wet' && accidentalMetal
          ? '3/4 Rotating 180° Neodymium Magnet grabbing ferrous metal → Front Dry/Metal Bay!'
          : '3/4 Routing waste stream to target chamber...'
      );
      await new Promise((r) => setTimeout(r, 320));

      const res = await apiFetch<{
        status: string;
        message?: string;
        batchId: string | null;
        hx711NetWeightKg?: number;
        metalExtracted?: boolean;
        metalItem?: string | null;
        plasticNote?: string | null;
      }>(`/api/units/${activeUnitId}/intake`, {
        method: 'POST',
        body: JSON.stringify({
          residentName,
          flatNumber,
          wing,
          authMethod,
          wasteStream,
          wasteType,
          weightKg: Number(weightKg),
          accidentalMetal: wasteStream === 'wet' ? accidentalMetal : false,
          metalItem,
          accidentalPlastic: wasteStream === 'wet' ? accidentalPlastic : false,
        }),
      });
      setStageAnim('4/4 Deposit verified & timestamped.');
      setResult(res);
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Intake failed');
      setStageAnim(null);
    } finally {
      setSubmitting(false);
    }
  }

  const slot1 = snap?.slots.find((s) => s.day_in_cycle === 1);

  return (
    <div className="space-y-4">
      <div className="surface-card p-4 sm:p-5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h1 className="font-display text-xl font-bold text-[#1F3D2F]">
              Overhead Slot-1 Intake &amp; Magnetic Drum Simulator
            </h1>
            <p className="text-xs text-[#5A4632]">
              Monsoon-sealed RFID/QR shutter · HX711 weighing · Self-cleaning 180° Neodymium Magnetic Drum → Front Dry/Metal Bay
            </p>
          </div>
          <SourceBadge source="simulated" />
        </div>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
        {/* Left: Interactive Intake Form */}
        <form onSubmit={handleIntakeSubmit} className="lg:col-span-6 surface-card p-4 sm:p-5 space-y-4">
          <div className="flex items-center justify-between border-b border-[#8FA68C] pb-2">
            <h2 className="font-display text-base font-bold text-[#1F3D2F]">Simulate Resident Drop</h2>
            {slot1?.active_batch_id && (
              <span className="rounded-lg bg-[#A9BBA3]/45 px-2.5 py-1 text-xs font-semibold text-[#1F3D2F]">
                Active Slot 1 Batch: {slot1.active_batch_id}
              </span>
            )}
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label className="block text-xs font-semibold text-[#5A4632]">Resident / Flat</label>
              <select
                value={residentIdx}
                onChange={(e) => setResidentIdx(Number(e.target.value))}
                disabled={user?.role === 'resident'}
                className="mt-1 w-full rounded-lg border border-[#8FA68C] bg-[#EFEBDD] px-3 py-2 text-sm font-medium text-[#1F3D2F]"
              >
                {RESIDENTS_PRESETS.map((r, i) => (
                  <option key={r.flat} value={i}>
                    {r.name} ({r.flat} · {r.wing})
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label className="block text-xs font-semibold text-[#5A4632]">Shutter Unlock Method</label>
              <div className="mt-1 grid grid-cols-2 gap-2">
                {(['RFID', 'QR'] as const).map((m) => (
                  <button
                    key={m}
                    type="button"
                    onClick={() => setAuthMethod(m)}
                    className={`flex items-center justify-center gap-1.5 rounded-lg border px-3 py-2 text-xs font-semibold ${
                      authMethod === m
                        ? 'border-[#1F3D2F] bg-[#1F3D2F] text-[#EFEBDD]'
                        : 'border-[#8FA68C] bg-[#EFEBDD] text-[#1F3D2F]'
                    }`}
                  >
                    {m === 'RFID' ? <Wifi className="h-3.5 w-3.5" /> : <QrCode className="h-3.5 w-3.5" />}
                    {m === 'RFID' ? 'RFID Tap' : '1-Tap QR'}
                  </button>
                ))}
              </div>
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label className="block text-xs font-semibold text-[#5A4632]">Waste Stream</label>
              <div className="mt-1 grid grid-cols-2 gap-2">
                <button
                  type="button"
                  onClick={() => {
                    setWasteStream('wet');
                    setWasteType('Vegetable peels & tea leaves');
                  }}
                  className={`rounded-lg border px-3 py-2 text-xs font-semibold ${
                    wasteStream === 'wet'
                      ? 'border-[#1F3D2F] bg-[#1F3D2F] text-[#EFEBDD]'
                      : 'border-[#8FA68C] bg-[#EFEBDD] text-[#1F3D2F]'
                  }`}
                >
                  Wet Organic (Slot 1)
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setWasteStream('dry');
                    setWasteType('Plastic bottles & cardboard');
                  }}
                  className={`rounded-lg border px-3 py-2 text-xs font-semibold ${
                    wasteStream === 'dry'
                      ? 'border-[#5A4632] bg-[#5A4632] text-[#EFEBDD]'
                      : 'border-[#8FA68C] bg-[#EFEBDD] text-[#1F3D2F]'
                  }`}
                >
                  Dry Recyclables (Front Bay)
                </button>
              </div>
            </div>

            <div>
              <label className="block text-xs font-semibold text-[#5A4632]">
                HX711 Scale Weight: {weightKg.toFixed(1)} kg
              </label>
              <input
                type="range"
                min={0.5}
                max={5.0}
                step={0.1}
                value={weightKg}
                onChange={(e) => setWeightKg(Number(e.target.value))}
                className="mt-2.5 w-full accent-[#1F3D2F]"
              />
            </div>
          </div>

          <div>
            <label className="block text-xs font-semibold text-[#5A4632]">Waste Description</label>
            <input
              type="text"
              value={wasteType}
              onChange={(e) => setWasteType(e.target.value)}
              className="mt-1 w-full rounded-lg border border-[#8FA68C] bg-[#EFEBDD] px-3 py-2 text-sm text-[#1F3D2F]"
              required
            />
          </div>

          {wasteStream === 'wet' && demoMode && slot1?.source !== 'real_device' && (
            <div className="rounded-xl border border-[#8FA68C] bg-[#A9BBA3]/25 p-3 space-y-2.5">
              <div className="text-xs font-bold text-[#1F3D2F]">
                Real-World Contamination Test (Working Model Story)
              </div>
              <label className="flex items-start gap-2 text-xs text-[#1F3D2F] cursor-pointer">
                <input
                  type="checkbox"
                  checked={accidentalMetal}
                  onChange={(e) => setAccidentalMetal(e.target.checked)}
                  className="mt-0.5 accent-[#1F3D2F]"
                />
                <span>
                  Include accidental ferrous metal ({metalItem}) → extracted by Rotating Magnetic Drum into Front Dry/Metal Bay
                </span>
              </label>
              {accidentalMetal && (
                <input
                  type="text"
                  value={metalItem}
                  onChange={(e) => setMetalItem(e.target.value)}
                  className="w-full rounded-lg border border-[#8FA68C] bg-[#EFEBDD] px-2.5 py-1.5 text-xs"
                  placeholder="Metal item name"
                />
              )}
              <label className="flex items-start gap-2 text-xs text-[#1F3D2F] cursor-pointer">
                <input
                  type="checkbox"
                  checked={accidentalPlastic}
                  onChange={(e) => setAccidentalPlastic(e.target.checked)}
                  className="mt-0.5 accent-[#1F3D2F]"
                />
                <span>
                  Include accidental plastic biscuit wrapper → passes to Slot 1 and gets trapped above 8mm SS304 sieve on Days 6–7
                </span>
              </label>
            </div>
          )}

          <button type="submit" disabled={submitting} className="btn-forest w-full py-2.5 text-sm">
            {submitting ? 'Processing Intake Sequence...' : 'Tap Card & Deposit Waste'}
          </button>

          {stageAnim && (
            <div className="rounded-xl border border-[#8FA68C] bg-[#A9BBA3]/30 p-3 text-xs font-semibold text-[#1F3D2F]">
              <Sparkles className="inline h-3.5 w-3.5 mr-1.5 text-[#B07A3E]" />
              {stageAnim}
            </div>
          )}

          {error && (
            <div className="rounded-xl bg-[#A4543A] p-3 text-xs font-semibold text-[#EFEBDD]">{error}</div>
          )}

          {result && (
            <div className="rounded-xl border-2 border-[#1F3D2F] bg-[#A9BBA3]/35 p-3.5 text-xs space-y-1.5">
              <div className="flex items-center gap-1.5 font-bold text-[#1F3D2F]">
                <CheckCircle2 className="h-4 w-4" />
                <span>{result.status.replace(/_/g, ' ')}</span>
              </div>
              {result.message && <p className="text-[#1F3D2F]">{result.message}</p>}
              {result.batchId && (
                <p className="text-[#1F3D2F]">
                  HX711 Net Organic Weight: <strong>{result.hx711NetWeightKg} kg</strong> logged to Batch{' '}
                  <strong>{result.batchId}</strong> (Slot {1}).
                </p>
              )}
              {result.metalExtracted && (
                <p className="font-semibold text-[#5A4632]">
                  <Magnet className="inline h-3.5 w-3.5 mr-1" />
                  Magnetic Drum Catch: {result.metalItem}
                </p>
              )}
              {result.plasticNote && <p className="text-[#5A4632]">{result.plasticNote}</p>}
            </div>
          )}
        </form>

        {/* Right: Bay Status & Recent Intake Log */}
        <div className="lg:col-span-6 space-y-4">
          {snap && (
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
              <div className="surface-card p-3.5">
                <div className="flex items-center gap-1.5 text-xs font-semibold text-[#5A4632]">
                  <Scale className="h-4 w-4 text-[#1F3D2F]" />
                  Slot 1 Wet Load
                </div>
                <div className="mt-1 font-display text-xl font-bold text-[#1F3D2F]">
                  {slot1?.upper_weight_kg.toFixed(1) ?? '0.0'} kg
                </div>
                <div className="text-[11px] text-[#5A4632]">{slot1?.active_batch_id}</div>
              </div>
              <div className="surface-card p-3.5">
                <div className="flex items-center gap-1.5 text-xs font-semibold text-[#5A4632]">
                  <Magnet className="h-4 w-4 text-[#B07A3E]" />
                  Metals Separated
                </div>
                <div className="mt-1 font-display text-xl font-bold text-[#1F3D2F]">
                  {snap.unit.metal_caught_count} items
                </div>
                <div className="text-[11px] text-[#5A4632]">{snap.unit.metal_caught_kg.toFixed(2)} kg extracted</div>
              </div>
              <div className="surface-card p-3.5">
                <div className="flex items-center gap-1.5 text-xs font-semibold text-[#5A4632]">
                  <ShieldCheck className="h-4 w-4 text-[#1F3D2F]" />
                  Front Dry/Metal Bay
                </div>
                <div className="mt-1 font-display text-xl font-bold text-[#1F3D2F]">
                  {snap.unit.dry_bay_weight_kg.toFixed(1)} kg
                </div>
                <div className="text-[11px] text-[#5A4632]">100% isolated from wet trays</div>
              </div>
            </div>
          )}

          <div className="surface-card p-4">
            <h2 className="font-display text-base font-bold text-[#1F3D2F] border-b border-[#8FA68C] pb-2">
              Recent Authenticated Deposits
            </h2>
            <div className="mt-3 space-y-2 max-h-[420px] overflow-auto pr-1">
              {(snap?.recentIntakes ?? []).map((log) => (
                <div
                  key={log.id}
                  className="rounded-xl border border-[#8FA68C]/70 bg-[#A9BBA3]/15 p-3 text-xs"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="font-bold text-[#1F3D2F]">
                      {log.resident_name} ({log.flat_number}, {log.wing})
                    </span>
                    <span className="rounded-full bg-[#1F3D2F] px-2 py-0.5 text-[10px] font-bold text-[#EFEBDD]">
                      {log.auth_method} · {log.weight_kg.toFixed(2)} kg ({log.waste_stream.toUpperCase()})
                    </span>
                  </div>
                  <div className="mt-1 text-[#5A4632]">
                    {log.waste_type} {log.batch_id ? `· Batch ${log.batch_id}` : '· Front Dry Bay'}
                  </div>
                  {log.metal_detected === 1 && (
                    <div className="mt-1 font-semibold text-[#A4543A]">
                      Magnetic Drum Catch: {log.metal_item}
                    </div>
                  )}
                </div>
              ))}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
