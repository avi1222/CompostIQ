import React, { useCallback, useEffect, useState } from 'react';
import { BarChart3, Leaf, Recycle, Save } from 'lucide-react';
import { Bar, BarChart, CartesianGrid, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import { apiFetch } from '../api/client';
import { useAuth } from '../context/AuthContext';
import { EstimateBadge, MeasuredBadge } from '../components/DataBadge';
import { UserPasswordAdminCard } from '../components/UserPasswordAdminCard';

interface ImpactResponse {
  societyId: string;
  totalWasteProcessedKg: number;
  measuredCompostProducedKg: number;
  compostReusedKg: number;
  compostSoldKg: number;
  estimatedCo2eSavedKg: number;
  massBalanceEstimate: {
    predictedCompostKg: number;
    evaporatedWaterKg: number;
    biogenicCo2Kg: number;
    sievedRejectsKg: number;
  };
  settings: {
    compost_yield_ratio: number;
    water_evap_ratio: number;
    co2_resp_ratio: number;
    rejects_ratio: number;
    co2e_saved_per_kg_waste: number;
    co2e_source_note?: string;
    prelock_fill_pct: number;
    min_harvest_age_days: number;
    min_harvest_maturity_pct: number;
  };
  wingLeaderboard: Array<{ wing: string; deposits: number; total_kg: number }>;
}

export function ImpactPage() {
  const { user } = useAuth();
  const [data, setData] = useState<ImpactResponse | null>(null);
  const [form, setForm] = useState<ImpactResponse['settings'] | null>(null);
  const [msg, setMsg] = useState<string | null>(null);

  const canEditSettings = user?.role === 'society_admin' || user?.role === 'platform_admin';

  const load = useCallback(async () => {
    const res = await apiFetch<ImpactResponse>('/api/impact');
    setData(res);
    setForm(res.settings);
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  async function saveSettings(e: React.FormEvent) {
    e.preventDefault();
    if (!form || !data) return;
    setMsg(null);
    await apiFetch('/api/settings', {
      method: 'PUT',
      body: JSON.stringify({ ...form, societyId: data.societyId }),
    });
    setMsg('Settings updated — mass balance and CO₂e estimates recalculated from live configuration.');
    await load();
  }

  if (!data || !form) {
    return <div className="surface-card p-6 text-center text-sm text-[#5A4632]">Loading impact metrics...</div>;
  }

  const massChart = [
    { name: 'Compost Output', kg: data.massBalanceEstimate.predictedCompostKg },
    { name: 'Water Vapor Evap', kg: data.massBalanceEstimate.evaporatedWaterKg },
    { name: 'Biogenic CO₂', kg: data.massBalanceEstimate.biogenicCo2Kg },
    { name: 'Sieved Rejects', kg: data.massBalanceEstimate.sievedRejectsKg },
  ];

  return (
    <div className="space-y-4">
      <div className="surface-card p-4 sm:p-5">
        <h1 className="font-display text-xl font-bold text-[#1F3D2F]">
          Environmental Impact &amp; Thermodynamic Mass Balance
        </h1>
        <p className="text-xs text-[#5A4632]">
          All environmental diversion and mass-balance splits are computed dynamically from society settings and labelled as Estimates.
        </p>
      </div>

      {/* KPI Strip */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
        <div className="surface-card p-4">
          <div className="text-xs font-semibold text-[#5A4632]">Wet Waste Processed</div>
          <div className="mt-1 font-display text-2xl font-bold text-[#1F3D2F]">
            {data.totalWasteProcessedKg.toFixed(1)} kg
          </div>
          <div className="mt-1">
            <MeasuredBadge label="Intake Sum" />
          </div>
        </div>
        <div className="surface-card p-4">
          <div className="text-xs font-semibold text-[#5A4632]">Finished Compost Harvested</div>
          <div className="mt-1 font-display text-2xl font-bold text-[#1F3D2F]">
            {data.measuredCompostProducedKg.toFixed(1)} kg
          </div>
          <div className="mt-1">
            <MeasuredBadge />
          </div>
        </div>
        <div className="surface-card p-4">
          <div className="text-xs font-semibold text-[#5A4632]">Reused + Sold Externally</div>
          <div className="mt-1 font-display text-2xl font-bold text-[#1F3D2F]">
            {(data.compostReusedKg + data.compostSoldKg).toFixed(1)} kg
          </div>
          <div className="text-[11px] text-[#5A4632]">
            {data.compostReusedKg} kg society garden · {data.compostSoldKg} kg marketplace
          </div>
        </div>
        <div className="surface-card p-4">
          <div className="flex items-center justify-between text-xs font-semibold text-[#5A4632]">
            <span>Landfill Methane Avoided</span>
            <span className="inline-flex items-center gap-1">
              <EstimateBadge />
              <span className="rounded-full border border-[#B07A3E] bg-[#B07A3E]/15 px-2 py-0.5 text-[10px] font-bold text-[#5A4632]">
                Assumption
              </span>
            </span>
          </div>
          <div className="mt-1 font-display text-2xl font-bold text-[#1F3D2F]">
            {data.estimatedCo2eSavedKg.toFixed(1)} kg CO₂e
          </div>
          <div className="text-[11px] text-[#5A4632]">
            Factor: {form.co2e_saved_per_kg_waste} kg CO₂e / kg · {form.co2e_source_note || 'IPCC / EPA diversion assumption'}
          </div>
        </div>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
        {/* Mass Balance Visualization */}
        <div className="lg:col-span-7 surface-card p-4 space-y-3">
          <div className="flex items-center justify-between">
            <h2 className="font-display text-base font-bold text-[#1F3D2F] flex items-center gap-2">
              <Recycle className="h-4 w-4" />
              Aerobic Mass Balance Breakdown ({data.totalWasteProcessedKg.toFixed(1)} kg input)
            </h2>
            <EstimateBadge />
          </div>
          <div className="h-56 w-full">
            <ResponsiveContainer width="100%" height="100%">
              <BarChart data={massChart}>
                <CartesianGrid stroke="#A9BBA3" strokeDasharray="3 3" />
                <XAxis dataKey="name" tick={{ fontSize: 11, fill: '#1F3D2F' }} />
                <YAxis tick={{ fontSize: 11, fill: '#5A4632' }} />
                <Tooltip
                  contentStyle={{ backgroundColor: '#EFEBDD', borderColor: '#8FA68C', fontSize: '12px' }}
                />
                <Bar dataKey="kg" fill="#1F3D2F" radius={[8, 8, 0, 0]} isAnimationActive={false} />
              </BarChart>
            </ResponsiveContainer>
          </div>

          <div className="border-t border-[#8FA68C] pt-3">
            <h3 className="text-xs font-bold text-[#1F3D2F] mb-2 flex items-center gap-1.5">
              <Leaf className="h-3.5 w-3.5" /> Society Wing Participation Leaderboard
            </h3>
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
              {data.wingLeaderboard.map((w) => (
                <div key={w.wing} className="rounded-xl border border-[#8FA68C] bg-[#A9BBA3]/20 p-2.5 text-xs">
                  <div className="font-bold text-[#1F3D2F]">{w.wing}</div>
                  <div className="text-[#5A4632]">{w.total_kg} kg ({w.deposits} drops)</div>
                </div>
              ))}
            </div>
          </div>
        </div>

        {/* Dynamic Settings Form */}
        <div className="lg:col-span-5 surface-card p-4 space-y-3">
          <div className="flex items-center justify-between border-b border-[#8FA68C] pb-2">
            <h2 className="font-display text-base font-bold text-[#1F3D2F] flex items-center gap-1.5">
              <BarChart3 className="h-4 w-4" />
              Mass Balance &amp; Lock Settings
            </h2>
          </div>

          {msg && (
            <div className="rounded-lg border border-[#1F3D2F] bg-[#A9BBA3]/45 p-2.5 text-xs font-semibold text-[#1F3D2F]">
              {msg}
            </div>
          )}

          <form onSubmit={saveSettings} className="space-y-2.5 text-xs">
            <div className="grid grid-cols-2 gap-2">
              <label className="font-semibold text-[#5A4632]">
                Compost Yield Ratio
                <input
                  type="number"
                  step={0.01}
                  disabled={!canEditSettings}
                  value={form.compost_yield_ratio}
                  onChange={(e) => setForm({ ...form, compost_yield_ratio: Number(e.target.value) })}
                  className="mt-1 w-full rounded-lg border border-[#8FA68C] bg-[#EFEBDD] px-2.5 py-1.5 text-[#1F3D2F]"
                />
              </label>
              <label className="font-semibold text-[#5A4632]">
                Water Evap Ratio
                <input
                  type="number"
                  step={0.01}
                  disabled={!canEditSettings}
                  value={form.water_evap_ratio}
                  onChange={(e) => setForm({ ...form, water_evap_ratio: Number(e.target.value) })}
                  className="mt-1 w-full rounded-lg border border-[#8FA68C] bg-[#EFEBDD] px-2.5 py-1.5 text-[#1F3D2F]"
                />
              </label>
              <label className="font-semibold text-[#5A4632]">
                CO₂e Factor (Assumption)
                <input
                  type="number"
                  step={0.05}
                  disabled={!canEditSettings}
                  value={form.co2e_saved_per_kg_waste}
                  onChange={(e) => setForm({ ...form, co2e_saved_per_kg_waste: Number(e.target.value) })}
                  className="mt-1 w-full rounded-lg border border-[#8FA68C] bg-[#EFEBDD] px-2.5 py-1.5 text-[#1F3D2F]"
                />
              </label>
              <label className="col-span-2 font-semibold text-[#5A4632]">
                CO₂e Assumption Source Note
                <input
                  type="text"
                  disabled={!canEditSettings}
                  value={form.co2e_source_note ?? 'IPCC / EPA organic waste landfill methane diversion assumption'}
                  onChange={(e) => setForm({ ...form, co2e_source_note: e.target.value })}
                  className="mt-1 w-full rounded-lg border border-[#8FA68C] bg-[#EFEBDD] px-2.5 py-1.5 text-[#1F3D2F]"
                />
              </label>
              <label className="font-semibold text-[#5A4632]">
                Pre-Lock Fullness (%)
                <input
                  type="number"
                  disabled={!canEditSettings}
                  value={form.prelock_fill_pct}
                  onChange={(e) => setForm({ ...form, prelock_fill_pct: Number(e.target.value) })}
                  className="mt-1 w-full rounded-lg border border-[#8FA68C] bg-[#EFEBDD] px-2.5 py-1.5 text-[#1F3D2F]"
                />
              </label>
              <label className="font-semibold text-[#5A4632]">
                Min Harvest Age (days)
                <input
                  type="number"
                  disabled={!canEditSettings}
                  value={form.min_harvest_age_days}
                  onChange={(e) => setForm({ ...form, min_harvest_age_days: Number(e.target.value) })}
                  className="mt-1 w-full rounded-lg border border-[#8FA68C] bg-[#EFEBDD] px-2.5 py-1.5 text-[#1F3D2F]"
                />
              </label>
              <label className="font-semibold text-[#5A4632]">
                Min AI Maturity (%)
                <input
                  type="number"
                  disabled={!canEditSettings}
                  value={form.min_harvest_maturity_pct}
                  onChange={(e) => setForm({ ...form, min_harvest_maturity_pct: Number(e.target.value) })}
                  className="mt-1 w-full rounded-lg border border-[#8FA68C] bg-[#EFEBDD] px-2.5 py-1.5 text-[#1F3D2F]"
                />
              </label>
            </div>
            {canEditSettings ? (
              <button type="submit" className="btn-forest w-full flex items-center justify-center gap-1.5 py-2 text-xs">
                <Save className="h-3.5 w-3.5" /> Save Settings &amp; Recalculate
              </button>
            ) : (
              <p className="text-[11px] text-[#5A4632]">
                Only Society Admin or Platform Admin can modify calculation ratios.
              </p>
            )}
          </form>
        </div>
      </div>

      {canEditSettings && <UserPasswordAdminCard />}
    </div>
  );
}
