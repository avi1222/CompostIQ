import React, { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { Building2, ArrowRight, AlertTriangle } from 'lucide-react';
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

export function PlatformAdminPage() {
  const { setActiveUnitId } = useAuth();
  const navigate = useNavigate();
  const [societies, setSocieties] = useState<SocietyOverview[]>([]);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    apiFetch<{ societies: SocietyOverview[] }>('/api/admin/societies')
      .then((res) => setSocieties(res.societies))
      .catch((err) => setError(err instanceof Error ? err.message : 'Restricted to Platform Admin'));
  }, []);

  if (error) {
    return (
      <div className="rounded-xl bg-[#A4543A] p-4 text-sm font-semibold text-[#EFEBDD]">{error}</div>
    );
  }

  return (
    <div className="space-y-4">
      <div className="surface-card p-4 sm:p-5">
        <h1 className="font-display text-xl font-bold text-[#1F3D2F]">
          Multi-Society Platform Overview (Scalable Architecture)
        </h1>
        <p className="text-xs text-[#5A4632]">
          Centralized oversight across independent housing societies — one smart dustbin unit per society, scaling horizontally.
        </p>
      </div>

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

      <UserPasswordAdminCard />
    </div>
  );
}
