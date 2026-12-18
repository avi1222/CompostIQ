import React, { useCallback, useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { AlertOctagon, AlertTriangle, ArrowRight, Building2, FileText, PlusCircle, RefreshCw } from 'lucide-react';
import { apiFetch } from '../api/client';
import { useAuth } from '../context/AuthContext';
import { EstimateBadge } from '../components/DataBadge';
import { UserPasswordAdminCard } from '../components/UserPasswordAdminCard';

interface SocietyOverview {
  id: string;
  name: string;
  city: string;
  flat_count: number;
  wings: string[];
  units: Array<{
    id: string;
    name: string;
    doorOpen: boolean;
    dryBayWeightKg: number;
    metalCaughtCount: number;
  }>;
  totalBatches: number;
  totalWasteKg: number;
  harvestedCompostKg: number;
  openAlerts: number;
}

interface PlatformReport {
  id: string;
  report_type: 'DAILY_DIGEST' | 'WEEKLY_IMPACT';
  summary_json: string;
  created_at: string;
}

export function PlatformAdminPage() {
  const { setActiveUnitId } = useAuth();
  const navigate = useNavigate();
  const [societies, setSocieties] = useState<SocietyOverview[]>([]);
  const [reports, setReports] = useState<PlatformReport[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [msg, setMsg] = useState<string | null>(null);

  // Onboarding wizard form
  const [socName, setSocName] = useState('');
  const [city, setCity] = useState('');
  const [flatCount, setFlatCount] = useState(120);
  const [wingsCsv, setWingsCsv] = useState('Wing A, Wing B');
  const [adminEmail, setAdminEmail] = useState('');
  const [adminPassword, setAdminPassword] = useState('');

  const load = useCallback(async () => {
    try {
      const [socRes, repRes] = await Promise.all([
        apiFetch<{ societies: SocietyOverview[] }>('/api/admin/societies'),
        apiFetch<{ reports: PlatformReport[] }>('/api/admin/reports'),
      ]);
      setSocieties(socRes.societies);
      setReports(repRes.reports);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Restricted to Platform Admin');
    }
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  async function handleOnboard(e: React.FormEvent) {
    e.preventDefault();
    setMsg(null);
    const wings = wingsCsv
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);
    const res = await apiFetch<{ societyId: string; unitId: string }>('/api/admin/societies', {
      method: 'POST',
      body: JSON.stringify({
        name: socName,
        city,
        flatCount: Number(flatCount),
        wings,
        adminEmail: adminEmail || undefined,
        adminPassword: adminPassword || undefined,
      }),
    });
    setSocName('');
    setCity('');
    setAdminEmail('');
    setAdminPassword('');
    setMsg(`Onboarded ${res.societyId} with unit ${res.unitId} (7 slots, 4 drawers, Autopilot initialized).`);
    await load();
  }

  async function generateReports() {
    await apiFetch('/api/admin/reports/generate', { method: 'POST' });
    setMsg('Generated fresh Daily Health Digest and Weekly Impact Report.');
    await load();
  }

  async function toggleGlobalEstop(active: boolean) {
    await apiFetch('/api/platform/emergency-stop', {
      method: 'POST',
      body: JSON.stringify({ active, reason: active ? 'Global Platform Emergency Stop' : undefined }),
    });
    setMsg(active ? 'Global Emergency Stop engaged across all societies.' : 'Global Emergency Stop cleared.');
  }

  if (error) {
    return (
      <div className="rounded-xl bg-[#A4543A] p-4 text-sm font-semibold text-[#EFEBDD]">{error}</div>
    );
  }

  return (
    <div className="space-y-4">
      <div className="surface-card p-4 sm:p-5 flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="font-display text-xl font-bold text-[#1F3D2F]">
            Multi-Society Platform Overview (Scalable Architecture)
          </h1>
          <p className="text-xs text-[#5A4632]">
            Centralized oversight, society &amp; unit onboarding wizard, automated health digests, and global safety controls.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <button type="button" onClick={() => toggleGlobalEstop(true)} className="btn-terracotta flex items-center gap-1 px-3 py-1.5 text-xs">
            <AlertOctagon className="h-3.5 w-3.5" /> Global E-Stop
          </button>
          <button type="button" onClick={() => toggleGlobalEstop(false)} className="btn-sage px-3 py-1.5 text-xs">
            Clear Global E-Stop
          </button>
        </div>
      </div>

      {msg && (
        <div className="rounded-xl border border-[#1F3D2F] bg-[#A9BBA3]/45 px-4 py-2.5 text-xs font-semibold text-[#1F3D2F]">
          {msg}
        </div>
      )}

      <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
        {societies.map((s) => (
          <div key={s.id} className="surface-card p-5 space-y-3">
            <div className="flex items-start justify-between gap-2">
              <div>
                <div className="flex items-center gap-2 font-display text-lg font-bold text-[#1F3D2F]">
                  <Building2 className="h-5 w-5" />
                  {s.name}
                </div>
                <div className="text-xs text-[#5A4632]">
                  {s.city} · {s.flat_count} flats ({s.wings.join(', ')})
                </div>
              </div>
              {s.openAlerts > 0 && (
                <span className="inline-flex items-center gap-1 rounded-full bg-[#A4543A] px-2.5 py-0.5 text-xs font-bold text-[#EFEBDD]">
                  <AlertTriangle className="h-3.5 w-3.5" /> {s.openAlerts} Alert(s)
                </span>
              )}
            </div>

            <div className="grid grid-cols-3 gap-2 rounded-xl border border-[#8FA68C] bg-[#A9BBA3]/20 p-3 text-xs">
              <div>
                <div className="text-[11px] text-[#5A4632]">Waste Logged</div>
                <div className="font-display text-base font-bold text-[#1F3D2F]">{s.totalWasteKg} kg</div>
              </div>
              <div>
                <div className="text-[11px] text-[#5A4632]">Harvested</div>
                <div className="font-display text-base font-bold text-[#1F3D2F]">{s.harvestedCompostKg} kg</div>
              </div>
              <div>
                <div className="flex items-center gap-1 text-[11px] text-[#5A4632]">
                  CO₂e <EstimateBadge />
                </div>
                <div className="font-display text-base font-bold text-[#1F3D2F]">
                  {(s.totalWasteKg * 0.58).toFixed(1)} kg
                </div>
              </div>
            </div>

            {s.units.map((u) => (
              <div
                key={u.id}
                className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-[#8FA68C] bg-[#EFEBDD] p-3 text-xs"
              >
                <div>
                  <div className="font-bold text-[#1F3D2F]">{u.name}</div>
                  <div className="text-[11px] text-[#5A4632]">
                    {u.id} · Dry/Metal Bay: {u.dryBayWeightKg} kg ({u.metalCaughtCount} metals caught)
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => {
                    setActiveUnitId(u.id);
                    navigate('/');
                  }}
                  className="btn-forest inline-flex items-center gap-1 px-3 py-1.5 text-xs"
                >
                  Inspect Twin <ArrowRight className="h-3.5 w-3.5" />
                </button>
              </div>
            ))}
          </div>
        ))}
      </div>

      {/* Onboarding Wizard + Automated Reports */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
        <form onSubmit={handleOnboard} className="lg:col-span-6 surface-card p-4 space-y-3">
          <h2 className="font-display text-base font-bold text-[#1F3D2F] flex items-center gap-2">
            <PlusCircle className="h-4 w-4" />
            Society &amp; Unit Onboarding Wizard
          </h2>
          <div className="grid grid-cols-2 gap-2.5 text-xs">
            <label className="font-semibold text-[#5A4632]">
              Society Name
              <input
                type="text"
                required
                value={socName}
                onChange={(e) => setSocName(e.target.value)}
                placeholder="Lotus Enclave"
                className="mt-1 w-full rounded-lg border border-[#8FA68C] bg-[#EFEBDD] px-2.5 py-1.5 text-[#1F3D2F]"
              />
            </label>
            <label className="font-semibold text-[#5A4632]">
              City
              <input
                type="text"
                required
                value={city}
                onChange={(e) => setCity(e.target.value)}
                placeholder="Thane"
                className="mt-1 w-full rounded-lg border border-[#8FA68C] bg-[#EFEBDD] px-2.5 py-1.5 text-[#1F3D2F]"
              />
            </label>
            <label className="font-semibold text-[#5A4632]">
              Flat Count
              <input
                type="number"
                min={10}
                required
                value={flatCount}
                onChange={(e) => setFlatCount(Number(e.target.value))}
                className="mt-1 w-full rounded-lg border border-[#8FA68C] bg-[#EFEBDD] px-2.5 py-1.5 text-[#1F3D2F]"
              />
            </label>
            <label className="font-semibold text-[#5A4632]">
              Wings (comma separated)
              <input
                type="text"
                required
                value={wingsCsv}
                onChange={(e) => setWingsCsv(e.target.value)}
                className="mt-1 w-full rounded-lg border border-[#8FA68C] bg-[#EFEBDD] px-2.5 py-1.5 text-[#1F3D2F]"
              />
            </label>
            <label className="font-semibold text-[#5A4632]">
              Initial Society Admin Email (optional)
              <input
                type="email"
                value={adminEmail}
                onChange={(e) => setAdminEmail(e.target.value)}
                placeholder="admin@lotus.in"
                className="mt-1 w-full rounded-lg border border-[#8FA68C] bg-[#EFEBDD] px-2.5 py-1.5 text-[#1F3D2F]"
              />
            </label>
            <label className="font-semibold text-[#5A4632]">
              Initial Admin Password (min 8)
              <input
                type="password"
                minLength={8}
                value={adminPassword}
                onChange={(e) => setAdminPassword(e.target.value)}
                className="mt-1 w-full rounded-lg border border-[#8FA68C] bg-[#EFEBDD] px-2.5 py-1.5 text-[#1F3D2F]"
              />
            </label>
          </div>
          <button type="submit" className="btn-forest w-full py-2 text-xs">
            Provision Society + Unit + 7 Slots + 4 Drawers
          </button>
        </form>

        <div className="lg:col-span-6 surface-card p-4 space-y-3">
          <div className="flex items-center justify-between">
            <h2 className="font-display text-base font-bold text-[#1F3D2F] flex items-center gap-2">
              <FileText className="h-4 w-4" />
              Automated Health Digests &amp; Weekly Impact Reports
            </h2>
            <button type="button" onClick={generateReports} className="btn-sage flex items-center gap-1 px-2.5 py-1 text-xs">
              <RefreshCw className="h-3.5 w-3.5" /> Generate Now
            </button>
          </div>
          <div className="space-y-2 max-h-64 overflow-auto pr-1">
            {reports.slice(0, 6).map((r) => {
              let summary: Record<string, unknown> = {};
              try {
                summary = JSON.parse(r.summary_json) as Record<string, unknown>;
              } catch {
                summary = {};
              }
              return (
                <div key={r.id} className="rounded-xl border border-[#8FA68C] bg-[#A9BBA3]/15 p-3 text-xs space-y-1">
                  <div className="flex items-center justify-between">
                    <span className="font-bold text-[#1F3D2F]">
                      {r.report_type === 'DAILY_DIGEST' ? 'Daily Health Digest' : 'Weekly Impact Report'}
                    </span>
                    <span className="text-[10px] text-[#5A4632]">{new Date(r.created_at).toLocaleString()}</span>
                  </div>
                  {r.report_type === 'DAILY_DIGEST' ? (
                    <div className="text-[11px] text-[#5A4632]">
                      Societies: <strong>{String(summary.societyCount ?? 0)}</strong> · Units Online:{' '}
                      <strong>{String(summary.onlineUnits ?? 0)}/{String(summary.unitCount ?? 0)}</strong> · Open Alerts:{' '}
                      <strong>{String(summary.openAlertsCount ?? 0)}</strong>
                    </div>
                  ) : (
                    <div className="text-[11px] text-[#5A4632]">
                      Total Waste: <strong>{String(summary.totalWasteProcessedKg ?? 0)} kg</strong> · Harvested:{' '}
                      <strong>{String(summary.totalHarvestedCompostKg ?? 0)} kg</strong> · Est. CO₂e Avoided:{' '}
                      <strong>{String(summary.totalEstimatedCo2eSavedKg ?? 0)} kg</strong>
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        </div>
      </div>

      <UserPasswordAdminCard />
    </div>
  );
}
