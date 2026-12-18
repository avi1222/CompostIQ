import React, { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { CheckCircle2, Lock, QrCode } from 'lucide-react';
import { apiFetch } from '../api/client';
import { EstimateBadge, MeasuredBadge, SourceBadge } from '../components/DataBadge';

interface BatchSummary {
  id: string;
  stage: 'Active' | 'Curing' | 'Ready for Harvest' | 'Harvested';
  waste_type: string;
  starting_weight_kg: number;
  predicted_output_kg: number;
  measured_final_weight_kg: number | null;
  age_days: number;
  peak_temp_c: number;
  inspection_status: 'PENDING' | 'PASSED' | 'FAILED';
  operatorApproved: boolean;
  data_source: 'simulated' | 'real_device';
  maturityEstimate: { scorePct: number };
  harvestLock: { unlocked: boolean; preLocked: boolean } | null;
  drawer: { drawer_code: string; fill_pct: number } | null;
}

export function BatchesPage() {
  const [batches, setBatches] = useState<BatchSummary[]>([]);
  const [stageFilter, setStageFilter] = useState<string>('ALL');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    apiFetch<{ batches: BatchSummary[] }>('/api/batches')
      .then((res) => setBatches(res.batches))
      .catch((err) => setError(err instanceof Error ? err.message : 'Failed to load batches'))
      .finally(() => setLoading(false));
  }, []);

  const filtered =
    stageFilter === 'ALL' ? batches : batches.filter((b) => b.stage === stageFilter);

  return (
    <div className="space-y-4">
      <div className="surface-card p-4 sm:p-5 flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="font-display text-xl font-bold text-[#1F3D2F]">
            Batch Traceability &amp; Harvest Lock
          </h1>
          <p className="text-xs text-[#5A4632]">
            Every compartment batch carries a unique ID from intake through Active, Curing, Ready for Harvest, and Verified Harvest.
          </p>
        </div>

        <div className="flex flex-wrap gap-1.5">
          {['ALL', 'Active', 'Curing', 'Ready for Harvest', 'Harvested'].map((st) => (
            <button
              key={st}
              type="button"
              onClick={() => setStageFilter(st)}
              className={`rounded-lg px-3 py-1.5 text-xs font-semibold ${
                stageFilter === st
                  ? 'bg-[#1F3D2F] text-[#EFEBDD]'
                  : 'border border-[#8FA68C] bg-[#A9BBA3]/30 text-[#1F3D2F]'
              }`}
            >
              {st}
            </button>
          ))}
        </div>
      </div>

      {error && (
        <div className="rounded-xl bg-[#A4543A] p-4 text-xs font-semibold text-[#EFEBDD]">{error}</div>
      )}

      {loading ? (
        <div className="surface-card p-6 text-center text-sm text-[#5A4632]">Loading batches...</div>
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
          {filtered.map((b) => (
            <div key={b.id} className="surface-card p-4 flex flex-col justify-between gap-3">
              <div className="flex items-start justify-between gap-2">
                <div>
                  <div className="flex items-center gap-2">
                    <Link
                      to={`/batches/${b.id}`}
                      className="font-display text-base font-bold text-[#1F3D2F] underline"
                    >
                      {b.id}
                    </Link>
                    <SourceBadge source={b.data_source} compact />
                  </div>
                  <div className="mt-0.5 text-xs text-[#5A4632]">{b.waste_type}</div>
                </div>
                <span
                  className={`rounded-full px-2.5 py-0.5 text-[11px] font-bold ${
                    b.stage === 'Ready for Harvest'
                      ? 'bg-[#B07A3E] text-[#EFEBDD]'
                      : b.stage === 'Harvested'
                      ? 'bg-[#1F3D2F] text-[#EFEBDD]'
                      : 'bg-[#A9BBA3]/55 text-[#1F3D2F]'
                  }`}
                >
                  {b.stage}
                </span>
              </div>

              <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 rounded-xl border border-[#8FA68C]/70 bg-[#A9BBA3]/15 p-2.5 text-xs">
                <div>
                  <div className="text-[11px] text-[#5A4632]">Age / Peak</div>
                  <div className="font-bold text-[#1F3D2F]">
                    {b.age_days}d · {b.peak_temp_c.toFixed(1)}°C
                  </div>
                </div>
                <div>
                  <div className="text-[11px] text-[#5A4632]">Input Waste</div>
                  <div className="font-bold text-[#1F3D2F]">{b.starting_weight_kg.toFixed(1)} kg</div>
                </div>
                <div>
                  <div className="flex items-center gap-1 text-[11px] text-[#5A4632]">
                    Output {b.measured_final_weight_kg === null ? <EstimateBadge /> : <MeasuredBadge label="Measured" />}
                  </div>
                  <div className="font-bold text-[#1F3D2F]">
                    {b.measured_final_weight_kg !== null
                      ? `${b.measured_final_weight_kg.toFixed(1)} kg`
                      : `~${b.predicted_output_kg.toFixed(1)} kg`}
                  </div>
                </div>
                <div>
                  <div className="flex items-center gap-1 text-[11px] text-[#5A4632]">
                    Maturity <EstimateBadge />
                  </div>
                  <div className="font-bold text-[#1F3D2F]">{b.maturityEstimate.scorePct}%</div>
                </div>
              </div>

              <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                <div className="flex items-center gap-2 text-[#5A4632]">
                  {b.harvestLock && (
                    <span className="inline-flex items-center gap-1 font-semibold text-[#1F3D2F]">
                      {b.harvestLock.unlocked ? (
                        <CheckCircle2 className="h-3.5 w-3.5" />
                      ) : (
                        <Lock className="h-3.5 w-3.5" />
                      )}
                      {b.drawer?.drawer_code}:{' '}
                      {b.harvestLock.unlocked ? 'Unlocked' : b.harvestLock.preLocked ? '85% Pre-Locked' : 'Locked'}
                    </span>
                  )}
                  <span>Inspection: {b.inspection_status}</span>
                </div>

                <div className="flex items-center gap-2">
                  <Link
                    to={`/public/batch/${b.id}`}
                    className="btn-sage inline-flex items-center gap-1 px-2.5 py-1 text-[11px]"
                  >
                    <QrCode className="h-3 w-3" />
                    Public QR
                  </Link>
                  <Link to={`/batches/${b.id}`} className="btn-forest px-3 py-1 text-[11px]">
                    Open Audit &amp; Lock
                  </Link>
                </div>
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
