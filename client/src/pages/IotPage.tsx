import React, { useCallback, useEffect, useState } from 'react';
import { CheckCircle2, Cpu, Send, Terminal } from 'lucide-react';
import { apiFetch } from '../api/client';
import { useAuth } from '../context/AuthContext';
import { SourceBadge } from '../components/DataBadge';

interface UnitIotState {
  unit: {
    id: string;
    name: string;
    device_key: string;
    connectivityStatus: string;
  };
  slots: Array<{
    slot_number: number;
    day_in_cycle: number;
    temp_c: number;
    moisture_pct: number;
    upper_weight_kg: number;
    source: 'simulated' | 'real_device';
    realOverrideActive: boolean;
    last_reading_at: string;
  }>;
}

export function IotPage() {
  const { activeUnitId } = useAuth();
  const [state, setState] = useState<UnitIotState | null>(null);
  const [slotNumber, setSlotNumber] = useState(2);
  const [tempC, setTempC] = useState(58.4);
  const [moisturePct, setMoisturePct] = useState(52.0);
  const [weightKg, setWeightKg] = useState(5.9);
  const [deviceKey, setDeviceKey] = useState('ciq-dev-shanti-01');
  const [responseLog, setResponseLog] = useState<string | null>(null);

  const load = useCallback(async () => {
    const data = await apiFetch<UnitIotState>(`/api/units/${activeUnitId}/state`);
    setState(data);
    setDeviceKey(data.unit.device_key);
  }, [activeUnitId]);

  useEffect(() => {
    load();
  }, [load]);

  async function sendRealReading(e: React.FormEvent) {
    e.preventDefault();
    setResponseLog(null);
    const res = await fetch('/api/readings', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Device-Key': deviceKey,
      },
      body: JSON.stringify({
        slot_number: Number(slotNumber),
        temperature_c: Number(tempC),
        moisture_pct: Number(moisturePct),
        weight_kg: Number(weightKg),
        motor_current_a: 1.7,
        door_open: false,
      }),
    });
    const text = await res.text();
    setResponseLog(`HTTP ${res.status}: ${text}`);
    await load();
  }

  return (
    <div className="space-y-4">
      <div className="surface-card p-4 sm:p-5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h1 className="font-display text-xl font-bold text-[#1F3D2F]">
              ESP32-S3 Real Device Ingestion &amp; Per-Slot Simulator Pause
            </h1>
            <p className="text-xs text-[#5A4632]">
              When a physical ESP32 posts to <code className="font-semibold">POST /api/readings</code>, that slot flips to{' '}
              <strong>Real device</strong> and synthetic simulation pauses automatically for that slot.
            </p>
          </div>
          {state && (
            <span className="rounded-full bg-[#1F3D2F] px-3 py-1 text-xs font-bold text-[#EFEBDD]">
              {state.unit.id} · {state.unit.connectivityStatus}
            </span>
          )}
        </div>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
        {/* Per-Slot Live Source Status */}
        <div className="lg:col-span-6 surface-card p-4 space-y-3">
          <h2 className="font-display text-base font-bold text-[#1F3D2F] flex items-center gap-2">
            <Cpu className="h-4 w-4" />
            Slot Telemetry Sources ({state?.unit.id})
          </h2>
          <div className="space-y-2">
            {(state?.slots ?? []).map((s) => (
              <div
                key={s.slot_number}
                className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-[#8FA68C] bg-[#A9BBA3]/15 px-3 py-2.5 text-xs"
              >
                <div>
                  <span className="font-bold text-[#1F3D2F]">Slot {s.slot_number}</span>{' '}
                  <span className="text-[#5A4632]">(Day {s.day_in_cycle})</span>
                  <div className="text-[11px] text-[#5A4632]">
                    {s.temp_c.toFixed(1)}°C · {s.moisture_pct.toFixed(1)}% · {s.upper_weight_kg.toFixed(1)} kg
                  </div>
                </div>
                <div className="flex items-center gap-2">
                  {s.realOverrideActive && (
                    <span className="text-[11px] font-semibold text-[#1F3D2F]">Simulator Paused</span>
                  )}
                  <SourceBadge source={s.source} />
                </div>
              </div>
            ))}
          </div>
        </div>

        {/* Interactive POST /api/readings Tester */}
        <div className="lg:col-span-6 space-y-4">
          <form onSubmit={sendRealReading} className="surface-card p-4 space-y-3">
            <h2 className="font-display text-base font-bold text-[#1F3D2F] flex items-center gap-2">
              <Send className="h-4 w-4" />
              Test Live ESP32 <code className="text-sm">POST /api/readings</code>
            </h2>
            <div className="grid grid-cols-2 gap-2.5 text-xs">
              <label className="font-semibold text-[#5A4632]">
                X-Device-Key
                <input
                  type="text"
                  value={deviceKey}
                  onChange={(e) => setDeviceKey(e.target.value)}
                  className="mt-1 w-full rounded-lg border border-[#8FA68C] bg-[#EFEBDD] px-2.5 py-1.5 font-mono text-[#1F3D2F]"
                />
              </label>
              <label className="font-semibold text-[#5A4632]">
                Slot Number (1–7)
                <input
                  type="number"
                  min={1}
                  max={7}
                  value={slotNumber}
                  onChange={(e) => setSlotNumber(Number(e.target.value))}
                  className="mt-1 w-full rounded-lg border border-[#8FA68C] bg-[#EFEBDD] px-2.5 py-1.5 text-[#1F3D2F]"
                />
              </label>
              <label className="font-semibold text-[#5A4632]">
                DS18B20 Temp (°C)
                <input
                  type="number"
                  step={0.1}
                  value={tempC}
                  onChange={(e) => setTempC(Number(e.target.value))}
                  className="mt-1 w-full rounded-lg border border-[#8FA68C] bg-[#EFEBDD] px-2.5 py-1.5 text-[#1F3D2F]"
                />
              </label>
              <label className="font-semibold text-[#5A4632]">
                Capacitive Moisture (%)
                <input
                  type="number"
                  step={0.1}
                  value={moisturePct}
                  onChange={(e) => setMoisturePct(Number(e.target.value))}
                  className="mt-1 w-full rounded-lg border border-[#8FA68C] bg-[#EFEBDD] px-2.5 py-1.5 text-[#1F3D2F]"
                />
              </label>
              <label className="col-span-2 font-semibold text-[#5A4632]">
                HX711 Load Cell Weight (kg)
                <input
                  type="number"
                  step={0.1}
                  value={weightKg}
                  onChange={(e) => setWeightKg(Number(e.target.value))}
                  className="mt-1 w-full rounded-lg border border-[#8FA68C] bg-[#EFEBDD] px-2.5 py-1.5 text-[#1F3D2F]"
                />
              </label>
            </div>
            <button type="submit" className="btn-forest w-full py-2 text-xs">
              Send Real Device Payload to Slot {slotNumber}
            </button>
            {responseLog && (
              <div className="rounded-lg border border-[#1F3D2F] bg-[#A9BBA3]/30 p-2.5 text-[11px] font-mono break-all text-[#1F3D2F]">
                <CheckCircle2 className="inline h-3.5 w-3.5 mr-1" />
                {responseLog}
              </div>
            )}
          </form>

          <div className="surface-card p-4 space-y-2">
            <div className="flex items-center gap-1.5 text-xs font-bold text-[#1F3D2F]">
              <Terminal className="h-4 w-4" />
              Example curl &amp; Firmware Path
            </div>
            <pre className="overflow-x-auto rounded-lg border border-[#8FA68C] bg-[#1F3D2F] p-3 text-[11px] text-[#EFEBDD]">
{`curl -X POST http://localhost:3001/api/readings \\
  -H "Content-Type: application/json" \\
  -H "X-Device-Key: ${deviceKey}" \\
  -d '{"slot_number":2,"temperature_c":58.4,"moisture_pct":52.0,"weight_kg":5.9}'`}
            </pre>
            <p className="text-[11px] text-[#5A4632]">
              Full ESP32-S3 Arduino sketch (CD74HC4067 mux, DS18B20, HX711, reed interlock, ACS712 auto-reverse) is in{' '}
              <code>firmware/esp32_compostiq/esp32_compostiq.ino</code>.
            </p>
          </div>
        </div>
      </div>
    </div>
  );
}
