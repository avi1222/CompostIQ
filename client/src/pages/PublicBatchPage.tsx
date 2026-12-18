import React, { useEffect, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { CheckCircle2, ShieldCheck, Thermometer } from 'lucide-react';
import {
  CartesianGrid,
  Line,
  LineChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import { EstimateBadge, MeasuredBadge, SourceBadge } from '../components/DataBadge';

interface PublicBatchPayload {
  batch: {
    id: string;
    stage: string;
    wasteType: string;
    sourceLabel: string;
    startingWeightKg: number;
    predictedOutputKg: number;
    measuredFinalWeightKg: number | null;
    ageDays: number;
    peakTempC: number;
    inspectionStatus: string;
    inspection: { color: string; odor: string; texture: string; notes?: string } | null;
    operatorApproved: boolean;
    approvedBy: string | null;
    dataSource: 'simulated' | 'real_device';
  };
  society: { name: string; city: string };
  maturityEstimate: { scorePct: number; stageAssessment: string; reasons: string[] };
  readings: Array<{ temp_c: number; moisture_pct: number; recorded_at: string }>;
}

export function PublicBatchPage() {
  const { batchId } = useParams<{ batchId: string }>();
  const [data, setData] = useState<PublicBatchPayload | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    fetch(`/api/public/batches/${batchId}`)
      .then(async (res) => {
        if (!res.ok) throw new Error('Batch QR record not found');
        return (await res.json()) as PublicBatchPayload;
      })
      .then(setData)
      .catch((err) => setError(err instanceof Error ? err.message : 'Unable to load batch'));
  }, [batchId]);

  if (error) {
    return (
      <div className="min-h-screen bg-[#EFEBDD] p-6 flex items-center justify-center">
        <div className="rounded-xl bg-[#A4543A] p-5 text-sm font-semibold text-[#EFEBDD]">{error}</div>
      </div>
    );
  }

  if (!data) {
    return (
      <div className="min-h-screen bg-[#EFEBDD] p-6 text-center text-sm text-[#5A4632]">
        Verifying CompostIQ Batch Passport...
      </div>
    );
  }

  const { batch, society, maturityEstimate, readings } = data;
  const chartData = readings.map((r) => ({
    date: new Date(r.recorded_at).toLocaleDateString([], { month: 'short', day: 'numeric' }),
    temp: r.temp_c,
    moisture: r.moisture_pct,
  }));

  return (
    <div className="min-h-screen bg-[#EFEBDD] text-[#1F3D2F] px-4 py-6">
      <div className="mx-auto max-w-3xl space-y-4">
        <div className="surface-card p-5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <div className="text-xs font-semibold text-[#5A4632]">
                CompostIQ Public QR Quality Passport
              </div>
              <h1 className="font-display text-2xl font-bold text-[#1F3D2F]">
                Batch {batch.id}
              </h1>
              <p className="text-xs text-[#5A4632]">
                Origin: {society.name}, {society.city} · {batch.wasteType}
              </p>
            </div>
            <div className="flex flex-col items-end gap-1.5">
              <SourceBadge source={batch.dataSource} />
              <span className="rounded-full bg-[#1F3D2F] px-3 py-0.5 text-xs font-bold text-[#EFEBDD]">
                {batch.stage}
              </span>
            </div>
          </div>

          <div className="mt-4 grid grid-cols-2 sm:grid-cols-4 gap-3 text-xs">
            <div className="rounded-xl border border-[#8FA68C] bg-[#A9BBA3]/25 p-3">
              <div className="text-[#5A4632]">Peak Heat Proof</div>
              <div className="mt-1 font-display text-lg font-bold flex items-center gap-1">
                <Thermometer className="h-4 w-4 text-[#A4543A]" />
                {batch.peakTempC.toFixed(1)}°C
              </div>
            </div>
            <div className="rounded-xl border border-[#8FA68C] bg-[#A9BBA3]/25 p-3">
              <div className="text-[#5A4632]">Curing Age</div>
              <div className="mt-1 font-display text-lg font-bold">{batch.ageDays} days</div>
            </div>
            <div className="rounded-xl border border-[#8FA68C] bg-[#A9BBA3]/25 p-3">
              <div className="flex items-center justify-between text-[#5A4632]">
                <span>Maturity</span>
                <EstimateBadge />
              </div>
              <div className="mt-1 font-display text-lg font-bold">{maturityEstimate.scorePct}%</div>
            </div>
            <div className="rounded-xl border border-[#8FA68C] bg-[#A9BBA3]/25 p-3">
              <div className="text-[#5A4632]">Final Weight</div>
              <div className="mt-1 font-display text-lg font-bold">
                {batch.measuredFinalWeightKg !== null
                  ? `${batch.measuredFinalWeightKg} kg`
                  : `~${batch.predictedOutputKg} kg`}
              </div>
              {batch.measuredFinalWeightKg !== null ? <MeasuredBadge label="Measured" /> : <EstimateBadge />}
            </div>
          </div>
        </div>

        <div className="surface-card p-5 space-y-3">
          <h2 className="font-display text-base font-bold text-[#1F3D2F] flex items-center gap-2">
            <ShieldCheck className="h-5 w-5" />
            Operator Inspection &amp; Sign-Off
          </h2>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs">
            <div className="rounded-xl border border-[#8FA68C] bg-[#A9BBA3]/20 p-3">
              <div className="font-bold text-[#1F3D2F]">
                Inspection: {batch.inspectionStatus}
              </div>
              {batch.inspection && (
                <div className="mt-1 space-y-0.5 text-[#5A4632]">
                  <div>Color: {batch.inspection.color}</div>
                  <div>Odor: {batch.inspection.odor}</div>
                  <div>Texture: {batch.inspection.texture}</div>
                </div>
              )}
            </div>
            <div className="rounded-xl border border-[#8FA68C] bg-[#A9BBA3]/20 p-3">
              <div className="font-bold text-[#1F3D2F] flex items-center gap-1">
                <CheckCircle2 className="h-4 w-4" />
                Operator Approval: {batch.operatorApproved ? 'Signed' : 'Pending'}
              </div>
              <div className="mt-1 text-[#5A4632]">
                {batch.approvedBy ? `Verified by ${batch.approvedBy}` : 'Awaiting operator verification'}
              </div>
            </div>
          </div>
        </div>

        <div className="surface-card p-5 space-y-2">
          <h2 className="font-display text-base font-bold text-[#1F3D2F]">
            Temperature &amp; Moisture History
          </h2>
          <div className="h-52 w-full">
            <ResponsiveContainer width="100%" height="100%">
              <LineChart data={chartData}>
                <CartesianGrid stroke="#A9BBA3" strokeDasharray="3 3" />
                <XAxis dataKey="date" tick={{ fontSize: 10, fill: '#5A4632' }} />
                <YAxis tick={{ fontSize: 10, fill: '#5A4632' }} domain={[20, 75]} />
                <Tooltip contentStyle={{ backgroundColor: '#EFEBDD', borderColor: '#8FA68C', fontSize: '12px' }} />
                <Line type="monotone" dataKey="temp" name="Temp (°C)" stroke="#A4543A" strokeWidth={2} isAnimationActive={false} />
                <Line type="monotone" dataKey="moisture" name="Moisture (%)" stroke="#1F3D2F" strokeWidth={2} isAnimationActive={false} />
              </LineChart>
            </ResponsiveContainer>
          </div>
        </div>

        <div className="text-center">
          <Link to="/marketplace" className="btn-forest inline-block px-4 py-2 text-xs">
            Back to CompostIQ Marketplace
          </Link>
        </div>
      </div>
    </div>
  );
}
