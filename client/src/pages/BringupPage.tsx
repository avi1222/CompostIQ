import React, { useCallback, useEffect, useState } from 'react';
import { CheckCircle2, Cpu, Play, RefreshCw, ShieldCheck, Wrench, XCircle } from 'lucide-react';
import { apiFetch } from '../api/client';
import { useAuth } from '../context/AuthContext';

interface BringupStep {
  id: string;
  title: string;
  category: string;
  instructions: string;
  status: 'PENDING' | 'PASSED' | 'FAILED';
  measuredValue: string;
  notes: string;
  updatedBy: string | null;
  updatedAt: string | null;
}

const PIN_MAP_ROWS = [
  { signal: 'CD74HC4067 Moisture Mux SIG', gpio: 'GPIO1 (ADC1_CH0)', notes: 'Analog input; ADC1 safe with Wi-Fi' },
  { signal: 'ACS712 Motor Current OUT', gpio: 'GPIO2 (ADC1_CH1)', notes: '3.3V divider; >4.5A triggers 2s auto-reverse' },
  { signal: 'CD74HC4067 S0..S3 Select', gpio: 'GPIO4, 5, 6, 7', notes: 'Channels C0..C6 -> Slots 1..7' },
  { signal: 'Hardware E-Stop Button', gpio: 'GPIO8 (INPUT_PULLUP)', notes: 'Active LOW; drops all relays' },
  { signal: 'Captive Portal Setup Button', gpio: 'GPIO9 (INPUT_PULLUP)', notes: 'Hold LOW at boot for CompostIQ-Setup AP' },
  { signal: 'DS18B20 1-Wire Bus DQ', gpio: 'GPIO15', notes: '4.7kΩ pull-up to 3.3V; 64-bit ROM addressed' },
  { signal: 'HX711 Load Cell DOUT / SCK', gpio: 'GPIO16 / GPIO17', notes: '50 kg load cell amplifier' },
  { signal: 'Door Magnetic Reed Switch', gpio: 'GPIO18 (INPUT_PULLUP)', notes: 'HIGH = Open (interlock active)' },
  { signal: 'Status LED', gpio: 'GPIO21', notes: 'Solid=Online, Slow=Portal, Fast=Offline, Rapid=Fault' },
  { signal: 'Relays (Stir / Rev / Water / Leaf / Neem)', gpio: 'GPIO38, 39, 40, 41, 42', notes: 'Opto-isolated 24V/5V relays' },
];

export function BringupPage() {
  const { activeUnitId } = useAuth();
  const [steps, setSteps] = useState<BringupStep[]>([]);
  const [deviceMeta, setDeviceMeta] = useState<Record<string, unknown> | null>(null);
  const [lanUrl, setLanUrl] = useState<string>('');
  const [msg, setMsg] = useState<string | null>(null);

  const load = useCallback(async () => {
    const [bRes, netRes] = await Promise.all([
      apiFetch<{ steps: BringupStep[]; deviceMeta: Record<string, unknown> | null }>(`/api/units/${activeUnitId}/bringup`),
      apiFetch<{ recommendedUrl: string }>('/api/iot/network-info'),
    ]);
    setSteps(bRes.steps);
    setDeviceMeta(bRes.deviceMeta);
    setLanUrl(netRes.recommendedUrl);
  }, [activeUnitId]);

  useEffect(() => {
    load();
  }, [load]);

  async function saveStep(step: BringupStep, status: 'PENDING' | 'PASSED' | 'FAILED') {
    const res = await apiFetch<{ steps: BringupStep[] }>(`/api/units/${activeUnitId}/bringup/${step.id}`, {
      method: 'PUT',
      body: JSON.stringify({
        status,
        measuredValue: step.measuredValue,
        notes: step.notes,
      }),
    });
    setSteps(res.steps);
    setMsg(`Saved "${step.title}" -> ${status}`);
  }

  async function runPulseTest(type: 'STIR' | 'WATER_SPRAY' | 'DRY_LEAF_DOSE' | 'NEEM_MIST') {
    try {
      const res = await apiFetch<{ reason: string }>(`/api/units/${activeUnitId}/actuators`, {
        method: 'POST',
        body: JSON.stringify({ slotNumber: 1, type, durationSec: 3, amount: 50 }),
      });
      setMsg(`Pulse ${type}: ${res.reason}`);
    } catch (err) {
      setMsg(`Pulse ${type} blocked: ${err instanceof Error ? err.message : 'Interlock active'}`);
    }
  }

  const passedCount = steps.filter((s) => s.status === 'PASSED').length;

  return (
    <div className="space-y-4">
      <div className="surface-card p-4 sm:p-5 flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="font-display text-xl font-bold text-[#1F3D2F] flex items-center gap-2">
            <Wrench className="h-5 w-5" />
            Hardware Bring-up Checklist · {activeUnitId}
          </h1>
          <p className="text-xs text-[#5A4632]">
            Step-by-step commissioning: power rails, Wi-Fi captive portal, DS18B20 1-Wire discovery, moisture &amp; HX711 calibration, relays, and safety interlocks.
          </p>
        </div>
        <div className="flex items-center gap-2">
          <span className="rounded-full bg-[#1F3D2F] px-3 py-1 text-xs font-bold text-[#EFEBDD]">
            {passedCount} / {steps.length} Passed
          </span>
          <button type="button" onClick={load} className="btn-sage p-1.5" title="Refresh">
            <RefreshCw className="h-4 w-4" />
          </button>
        </div>
      </div>

      {msg && (
        <div className="rounded-xl border border-[#1F3D2F] bg-[#A9BBA3]/45 px-4 py-2.5 text-xs font-semibold text-[#1F3D2F]">
          {msg}
        </div>
      )}

      {/* Live ESP32 Heartbeat Telemetry Summary */}
      <div className="surface-sage p-4 flex flex-wrap items-center justify-between gap-3 text-xs">
        <div className="flex items-center gap-2">
          <Cpu className="h-4 w-4 text-[#1F3D2F]" />
          <span className="font-bold text-[#1F3D2F]">Live Edge Node Status:</span>
          <span>
            {deviceMeta
              ? `FW ${deviceMeta.firmwareVersion ?? 'unknown'} · Wi-Fi ${deviceMeta.wifiRssi ?? '?'} dBm · Uptime ${deviceMeta.uptimeSec ?? 0}s`
              : 'Awaiting first ESP32 heartbeat'}
          </span>
        </div>
        {lanUrl && (
          <span className="font-mono text-[11px] bg-[#EFEBDD] border border-[#8FA68C] px-2.5 py-1 rounded">
            Local Hardware Mode URL: {lanUrl}
          </span>
        )}
      </div>

      {/* Checklist Cards */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
        <div className="lg:col-span-7 space-y-3">
          {steps.map((s) => (
            <div key={s.id} className="surface-card p-4 space-y-2.5 text-xs">
              <div className="flex flex-wrap items-start justify-between gap-2">
                <div>
                  <div className="font-display text-sm font-bold text-[#1F3D2F]">{s.title}</div>
                  <div className="text-[11px] text-[#5A4632]">{s.instructions}</div>
                </div>
                <span
                  className={`rounded-full px-2.5 py-0.5 text-[10px] font-bold ${
                    s.status === 'PASSED'
                      ? 'bg-[#1F3D2F] text-[#EFEBDD]'
                      : s.status === 'FAILED'
                      ? 'bg-[#A4543A] text-[#EFEBDD]'
                      : 'border border-[#8FA68C] bg-[#EFEBDD] text-[#5A4632]'
                  }`}
                >
                  {s.status}
                </span>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                <input
                  type="text"
                  value={s.measuredValue}
                  placeholder="Measured value (e.g. 3.31V / 2.00kg)"
                  onChange={(e) =>
                    setSteps((prev) =>
                      prev.map((p) => (p.id === s.id ? { ...p, measuredValue: e.target.value } : p))
                    )
                  }
                  className="rounded-lg border border-[#8FA68C] bg-[#EFEBDD] px-2.5 py-1.5 text-xs text-[#1F3D2F]"
                />
                <input
                  type="text"
                  value={s.notes}
                  placeholder="Commissioning notes"
                  onChange={(e) =>
                    setSteps((prev) => prev.map((p) => (p.id === s.id ? { ...p, notes: e.target.value } : p)))
                  }
                  className="rounded-lg border border-[#8FA68C] bg-[#EFEBDD] px-2.5 py-1.5 text-xs text-[#1F3D2F]"
                />
              </div>

              <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() => saveStep(s, 'PASSED')}
                    className="btn-forest flex items-center gap-1 px-2.5 py-1 text-[11px]"
                  >
                    <CheckCircle2 className="h-3.5 w-3.5" /> Mark Passed
                  </button>
                  <button
                    type="button"
                    onClick={() => saveStep(s, 'FAILED')}
                    className="btn-terracotta flex items-center gap-1 px-2.5 py-1 text-[11px]"
                  >
                    <XCircle className="h-3.5 w-3.5" /> Mark Failed
                  </button>
                </div>
                {s.id === 'actuator_pulses' && (
                  <div className="flex flex-wrap items-center gap-1">
                    {(['STIR', 'WATER_SPRAY', 'DRY_LEAF_DOSE', 'NEEM_MIST'] as const).map((act) => (
                      <button
                        key={act}
                        type="button"
                        onClick={() => runPulseTest(act)}
                        className="btn-sage flex items-center gap-1 px-2 py-1 text-[10px]"
                      >
                        <Play className="h-3 w-3" /> {act.replace('_', ' ')}
                      </button>
                    ))}
                  </div>
                )}
              </div>
            </div>
          ))}
        </div>

        {/* ESP32-S3 Pin Map & Wiring Table */}
        <div className="lg:col-span-5 surface-card p-4 space-y-3 h-fit">
          <h2 className="font-display text-base font-bold text-[#1F3D2F] flex items-center gap-2">
            <ShieldCheck className="h-4 w-4" />
            ESP32-S3 Pin Map &amp; Wiring Reference
          </h2>
          <p className="text-[11px] text-[#5A4632]">
            DS18B20 probes use a shared digital 1-Wire bus on <code>GPIO15</code> (4.7kΩ pull-up). CD74HC4067 muxes analog capacitive moisture sensors onto ADC1 <code>GPIO1</code>. Strapping pins (0, 3, 45, 46), octal flash (26–37), and ADC2 are avoided.
          </p>
          <div className="overflow-x-auto">
            <table className="w-full text-left text-[11px] border-collapse">
              <thead>
                <tr className="border-b border-[#8FA68C] text-[#5A4632]">
                  <th className="py-1.5 pr-2">Peripheral</th>
                  <th className="py-1.5 pr-2">Pin</th>
                  <th className="py-1.5">Notes</th>
                </tr>
              </thead>
              <tbody>
                {PIN_MAP_ROWS.map((r) => (
                  <tr key={r.signal} className="border-b border-[#8FA68C]/40">
                    <td className="py-1.5 pr-2 font-semibold text-[#1F3D2F]">{r.signal}</td>
                    <td className="py-1.5 pr-2 font-mono text-[#1F3D2F] whitespace-nowrap">{r.gpio}</td>
                    <td className="py-1.5 text-[#5A4632]">{r.notes}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      </div>
    </div>
  );
}
