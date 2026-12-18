import React, { useCallback, useEffect, useState } from 'react';
import {
  CheckCircle2,
  Copy,
  Cpu,
  KeyRound,
  RefreshCw,
  RotateCw,
  Save,
  Send,
  Sliders,
  Terminal,
  Trash2,
  Wifi,
} from 'lucide-react';
import { apiFetch } from '../api/client';
import { useAuth } from '../context/AuthContext';
import { SourceBadge } from '../components/DataBadge';

interface UnitIotState {
  unit: {
    id: string;
    name: string;
    connectivityStatus: string;
    lastHeartbeatAgeMin: number;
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

interface DeviceKeyMeta {
  id: string;
  unitId: string;
  label: string;
  keyPrefix: string;
  status: 'ACTIVE' | 'REVOKED';
  createdBy: string;
  createdAt: string;
  revokedAt: string | null;
  lastUsedAt: string | null;
}

interface DeviceConfigShape {
  hx711ScaleFactor: number;
  hx711TareOffset: number;
  moistureDryAdc: number;
  moistureWetAdc: number;
  postIntervalSec: number;
  commandPollSec: number;
  heartbeatSec: number;
  slotMap: Record<string, number>;
  ds18b20Addresses: Record<string, string>;
}

interface CommandHistoryRow {
  id: string;
  slot_number: number | null;
  command_type: string;
  payload_json: string;
  status: string;
  requested_by: string;
  created_at: string;
  delivered_at: string | null;
  acked_at: string | null;
  completed_at: string | null;
}

interface NetworkInfo {
  hostBinding: string;
  port: number;
  lanIps: Array<{ iface: string; address: string }>;
  recommendedUrl: string;
}

export function IotPage() {
  const { user, activeUnitId } = useAuth();
  const [state, setState] = useState<UnitIotState | null>(null);
  const [keys, setKeys] = useState<DeviceKeyMeta[]>([]);
  const [newKeyLabel, setNewKeyLabel] = useState('ESP32-S3 Edge Node');
  const [revealedKeyOnce, setRevealedKeyOnce] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);

  const [devConfig, setDevConfig] = useState<DeviceConfigShape | null>(null);
  const [commands, setCommands] = useState<CommandHistoryRow[]>([]);
  const [netInfo, setNetInfo] = useState<NetworkInfo | null>(null);

  const [slotNumber, setSlotNumber] = useState(2);
  const [tempC, setTempC] = useState(58.4);
  const [moisturePct, setMoisturePct] = useState(52.0);
  const [weightKg, setWeightKg] = useState(5.9);
  const [deviceKeyInput, setDeviceKeyInput] = useState('');
  const [responseLog, setResponseLog] = useState<string | null>(null);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);

  const canManageKeys = user?.role === 'society_admin' || user?.role === 'platform_admin';

  const load = useCallback(async () => {
    const [unitRes, keysRes, cfgRes, cmdRes, netRes] = await Promise.all([
      apiFetch<UnitIotState>(`/api/units/${activeUnitId}/state`),
      apiFetch<{ keys: DeviceKeyMeta[] }>(`/api/devices/${activeUnitId}/keys`),
      apiFetch<{ config: DeviceConfigShape }>(`/api/units/${activeUnitId}/device-config`),
      apiFetch<{ commands: CommandHistoryRow[] }>(`/api/devices/${activeUnitId}/commands/history`),
      apiFetch<NetworkInfo>('/api/iot/network-info'),
    ]);
    setState(unitRes);
    setKeys(keysRes.keys);
    setDevConfig(cfgRes.config);
    setCommands(cmdRes.commands);
    setNetInfo(netRes);
  }, [activeUnitId]);

  useEffect(() => {
    load();
  }, [load]);

  async function provisionKey(e: React.FormEvent) {
    e.preventDefault();
    setMsg(null);
    try {
      const res = await apiFetch<{ key: DeviceKeyMeta; plaintextKey: string }>(`/api/devices/${activeUnitId}/keys`, {
        method: 'POST',
        body: JSON.stringify({ label: newKeyLabel }),
      });
      setRevealedKeyOnce(res.plaintextKey);
      setCopied(false);
      setMsg({ ok: true, text: 'Device API key provisioned! Copy it now — it will never be shown again.' });
      await load();
    } catch (err) {
      setMsg({ ok: false, text: err instanceof Error ? err.message : 'Provisioning failed' });
    }
  }

  async function rotateKey(keyId: string) {
    setMsg(null);
    try {
      const res = await apiFetch<{ key: DeviceKeyMeta; plaintextKey: string }>(
        `/api/devices/${activeUnitId}/keys/${keyId}/rotate`,
        { method: 'POST' }
      );
      setRevealedKeyOnce(res.plaintextKey);
      setCopied(false);
      setMsg({ ok: true, text: 'Old key revoked and new key provisioned. Copy it now!' });
      await load();
    } catch (err) {
      setMsg({ ok: false, text: err instanceof Error ? err.message : 'Rotation failed' });
    }
  }

  async function revokeKey(keyId: string) {
    setMsg(null);
    try {
      await apiFetch(`/api/devices/${activeUnitId}/keys/${keyId}/revoke`, { method: 'POST' });
      setMsg({ ok: true, text: 'Device key revoked immediately.' });
      await load();
    } catch (err) {
      setMsg({ ok: false, text: err instanceof Error ? err.message : 'Revocation failed' });
    }
  }

  async function saveDeviceConfig(e: React.FormEvent) {
    e.preventDefault();
    if (!devConfig) return;
    setMsg(null);
    try {
      await apiFetch(`/api/units/${activeUnitId}/device-config`, {
        method: 'PUT',
        body: JSON.stringify(devConfig),
      });
      setMsg({ ok: true, text: 'Remote device configuration saved — ESP32 will pull on next sync.' });
      await load();
    } catch (err) {
      setMsg({ ok: false, text: err instanceof Error ? err.message : 'Config update failed' });
    }
  }

  async function sendRealReading(e: React.FormEvent) {
    e.preventDefault();
    setResponseLog(null);
    const res = await fetch('/api/readings', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Device-Key': deviceKeyInput,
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
      <div className="surface-card p-4 sm:p-5 flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="font-display text-xl font-bold text-[#1F3D2F]">
            ESP32-S3 Hardware Provisioning, Telemetry &amp; Command Channel
          </h1>
          <p className="text-xs text-[#5A4632]">
            Per-device hashed API keys, remote calibration &amp; DS18B20 1-Wire ROM mapping, HTTP command polling, and Local Hardware Mode.
          </p>
        </div>
        <div className="flex items-center gap-2">
          {state && (
            <span className="rounded-full bg-[#1F3D2F] px-3 py-1 text-xs font-bold text-[#EFEBDD]">
              {state.unit.id} · {state.unit.connectivityStatus}
            </span>
          )}
          <button type="button" onClick={load} className="btn-sage p-1.5" title="Refresh">
            <RefreshCw className="h-4 w-4" />
          </button>
        </div>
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

      {/* One-time Revealed Key Banner */}
      {revealedKeyOnce && (
        <div
          data-testid="one-time-device-key"
          className="rounded-xl border-2 border-[#1F3D2F] bg-[#1F3D2F] p-4 text-xs text-[#EFEBDD] space-y-2"
        >
          <div className="font-display text-sm font-bold flex items-center justify-between">
            <span>Provisioned X-Device-Key (Shown ONCE — Save Immediately)</span>
            <button
              type="button"
              onClick={() => {
                navigator.clipboard?.writeText(revealedKeyOnce);
                setCopied(true);
              }}
              className="rounded bg-[#EFEBDD] px-2.5 py-1 text-[11px] font-bold text-[#1F3D2F] flex items-center gap-1"
            >
              <Copy className="h-3.5 w-3.5" /> {copied ? 'Copied' : 'Copy Key'}
            </button>
          </div>
          <code className="block rounded bg-black/30 p-2 font-mono text-xs break-all">{revealedKeyOnce}</code>
          <button
            type="button"
            onClick={() => setRevealedKeyOnce(null)}
            className="text-[11px] underline text-[#A9BBA3]"
          >
            I have saved this key safely — dismiss
          </button>
        </div>
      )}

      {/* Local Hardware Mode LAN IP Banner */}
      {netInfo && (
        <div className="surface-sage p-4 space-y-2 text-xs">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="font-display text-sm font-bold text-[#1F3D2F] flex items-center gap-1.5">
              <Wifi className="h-4 w-4" />
              Local Hardware Mode (Connect ESP32-S3 Directly to Laptop)
            </div>
            <code className="rounded bg-[#1F3D2F] px-2.5 py-1 font-mono text-[11px] text-[#EFEBDD]">
              {netInfo.recommendedUrl}
            </code>
          </div>
          <p className="text-[#5A4632]">
            Server binds to <code>{netInfo.hostBinding}:{netInfo.port}</code>. In the ESP32 captive portal (<code>CompostIQ-Setup</code>),
            set <strong>Server Base URL</strong> to <code>{netInfo.recommendedUrl}</code>.
            {netInfo.lanIps.length > 0 && (
              <> Detected LAN interfaces: {netInfo.lanIps.map((i) => `${i.iface}: ${i.address}`).join(' · ')}.</>
            )}{' '}
            If the ESP32 cannot connect, allow Node / port {netInfo.port} through macOS/Windows firewall on your local Wi-Fi network.
          </p>
        </div>
      )}

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
        {/* Device Key Provisioning Wizard */}
        <div className="lg:col-span-6 surface-card p-4 space-y-3">
          <h2 className="font-display text-base font-bold text-[#1F3D2F] flex items-center gap-2">
            <KeyRound className="h-4 w-4" />
            Device Key Provisioning Wizard (Hashed at Rest)
          </h2>

          {canManageKeys ? (
            <form onSubmit={provisionKey} className="flex gap-2 text-xs">
              <input
                type="text"
                required
                value={newKeyLabel}
                onChange={(e) => setNewKeyLabel(e.target.value)}
                placeholder="Key label (e.g. Shanti ESP32-S3 Prod)"
                className="flex-1 rounded-lg border border-[#8FA68C] bg-[#EFEBDD] px-2.5 py-1.5 text-[#1F3D2F]"
              />
              <button type="submit" data-testid="provision-key-btn" className="btn-forest px-3 py-1.5 text-xs whitespace-nowrap">
                Generate Key
              </button>
            </form>
          ) : (
            <p className="text-[11px] text-[#5A4632]">Only Society Admin or Platform Admin can provision/rotate device keys.</p>
          )}

          <div className="space-y-2 max-h-60 overflow-auto pr-1">
            {keys.map((k) => (
              <div
                key={k.id}
                className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-[#8FA68C] bg-[#A9BBA3]/15 p-2.5 text-xs"
              >
                <div>
                  <div className="font-bold text-[#1F3D2F]">
                    {k.label}{' '}
                    <span
                      className={`ml-1 rounded px-1.5 py-0.5 text-[10px] ${
                        k.status === 'ACTIVE' ? 'bg-[#1F3D2F] text-[#EFEBDD]' : 'bg-[#A4543A] text-[#EFEBDD]'
                      }`}
                    >
                      {k.status}
                    </span>
                  </div>
                  <div className="text-[11px] font-mono text-[#5A4632]">
                    Prefix: {k.keyPrefix} · Last used: {k.lastUsedAt ? new Date(k.lastUsedAt).toLocaleString() : 'Never'}
                  </div>
                </div>
                {canManageKeys && k.status === 'ACTIVE' && (
                  <div className="flex items-center gap-1.5">
                    <button type="button" onClick={() => rotateKey(k.id)} className="btn-sage flex items-center gap-1 px-2 py-1 text-[11px]">
                      <RotateCw className="h-3 w-3" /> Rotate
                    </button>
                    <button type="button" onClick={() => revokeKey(k.id)} className="btn-terracotta flex items-center gap-1 px-2 py-1 text-[11px]">
                      <Trash2 className="h-3 w-3" /> Revoke
                    </button>
                  </div>
                )}
              </div>
            ))}
          </div>
        </div>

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
                className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-[#8FA68C] bg-[#A9BBA3]/15 px-3 py-2 text-xs"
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
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
        {/* Remote Device Config Editor */}
        {devConfig && (
          <form onSubmit={saveDeviceConfig} className="lg:col-span-6 surface-card p-4 space-y-3">
            <h2 className="font-display text-base font-bold text-[#1F3D2F] flex items-center gap-2">
              <Sliders className="h-4 w-4" />
              Remote Device Config (<code className="text-xs">GET /api/devices/:id/config</code>)
            </h2>
            <div className="grid grid-cols-2 sm:grid-cols-3 gap-2 text-xs">
              <label className="font-semibold text-[#5A4632]">
                HX711 Scale Factor
                <input
                  type="number"
                  step={1}
                  value={devConfig.hx711ScaleFactor}
                  onChange={(e) => setDevConfig({ ...devConfig, hx711ScaleFactor: Number(e.target.value) })}
                  className="mt-1 w-full rounded border border-[#8FA68C] bg-[#EFEBDD] px-2 py-1 text-[#1F3D2F]"
                />
              </label>
              <label className="font-semibold text-[#5A4632]">
                Moisture Dry ADC
                <input
                  type="number"
                  value={devConfig.moistureDryAdc}
                  onChange={(e) => setDevConfig({ ...devConfig, moistureDryAdc: Number(e.target.value) })}
                  className="mt-1 w-full rounded border border-[#8FA68C] bg-[#EFEBDD] px-2 py-1 text-[#1F3D2F]"
                />
              </label>
              <label className="font-semibold text-[#5A4632]">
                Moisture Wet ADC
                <input
                  type="number"
                  value={devConfig.moistureWetAdc}
                  onChange={(e) => setDevConfig({ ...devConfig, moistureWetAdc: Number(e.target.value) })}
                  className="mt-1 w-full rounded border border-[#8FA68C] bg-[#EFEBDD] px-2 py-1 text-[#1F3D2F]"
                />
              </label>
              <label className="font-semibold text-[#5A4632]">
                Post Interval (s)
                <input
                  type="number"
                  min={10}
                  max={300}
                  value={devConfig.postIntervalSec}
                  onChange={(e) => setDevConfig({ ...devConfig, postIntervalSec: Number(e.target.value) })}
                  className="mt-1 w-full rounded border border-[#8FA68C] bg-[#EFEBDD] px-2 py-1 text-[#1F3D2F]"
                />
              </label>
              <label className="font-semibold text-[#5A4632]">
                Command Poll (s)
                <input
                  type="number"
                  min={2}
                  max={60}
                  value={devConfig.commandPollSec}
                  onChange={(e) => setDevConfig({ ...devConfig, commandPollSec: Number(e.target.value) })}
                  className="mt-1 w-full rounded border border-[#8FA68C] bg-[#EFEBDD] px-2 py-1 text-[#1F3D2F]"
                />
              </label>
              <label className="font-semibold text-[#5A4632]">
                Heartbeat (s)
                <input
                  type="number"
                  min={10}
                  max={300}
                  value={devConfig.heartbeatSec}
                  onChange={(e) => setDevConfig({ ...devConfig, heartbeatSec: Number(e.target.value) })}
                  className="mt-1 w-full rounded border border-[#8FA68C] bg-[#EFEBDD] px-2 py-1 text-[#1F3D2F]"
                />
              </label>
            </div>

            <div className="border-t border-[#8FA68C] pt-2">
              <div className="text-[11px] font-bold text-[#5A4632] mb-1.5">
                DS18B20 1-Wire ROM Addresses (16-hex chars per slot; blank = index fallback)
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-1.5 text-[11px]">
                {[1, 2, 3, 4, 5, 6, 7].map((s) => (
                  <label key={s} className="flex items-center gap-1.5 font-semibold text-[#5A4632]">
                    <span className="w-11">Slot {s}:</span>
                    <input
                      type="text"
                      value={devConfig.ds18b20Addresses[String(s)] ?? ''}
                      placeholder="e.g. 28FF641E8216047A"
                      onChange={(e) =>
                        setDevConfig({
                          ...devConfig,
                          ds18b20Addresses: { ...devConfig.ds18b20Addresses, [String(s)]: e.target.value.trim() },
                        })
                      }
                      className="flex-1 rounded border border-[#8FA68C] bg-[#EFEBDD] px-2 py-1 font-mono text-[#1F3D2F]"
                    />
                  </label>
                ))}
              </div>
            </div>

            <button type="submit" className="btn-forest w-full flex items-center justify-center gap-1.5 py-2 text-xs">
              <Save className="h-3.5 w-3.5" /> Save Remote Device Config
            </button>
          </form>
        )}

        {/* Command Channel Monitor & Manual Ingestion Tester */}
        <div className="lg:col-span-6 space-y-4">
          <div className="surface-card p-4 space-y-2.5">
            <h2 className="font-display text-base font-bold text-[#1F3D2F] flex items-center gap-2">
              <Terminal className="h-4 w-4" />
              Command Channel Lifecycle Monitor
            </h2>
            {commands.length === 0 ? (
              <p className="text-xs text-[#5A4632]">No device commands queued yet.</p>
            ) : (
              <div className="space-y-1.5 max-h-48 overflow-auto pr-1">
                {commands.slice(0, 12).map((c) => (
                  <div key={c.id} className="flex items-center justify-between gap-2 rounded-lg border border-[#8FA68C] bg-[#EFEBDD] px-2.5 py-1.5 text-[11px]">
                    <div>
                      <span className="font-bold text-[#1F3D2F]">{c.command_type}</span>{' '}
                      {c.slot_number && <span className="text-[#5A4632]">· Slot {c.slot_number}</span>}
                      <span className="ml-1 font-mono text-[#5A4632]">({c.id})</span>
                    </div>
                    <span
                      className={`rounded px-1.5 py-0.5 text-[10px] font-bold uppercase ${
                        c.status === 'executed'
                          ? 'bg-[#1F3D2F] text-[#EFEBDD]'
                          : c.status === 'failed' || c.status === 'timed_out'
                          ? 'bg-[#A4543A] text-[#EFEBDD]'
                          : 'bg-[#B07A3E] text-[#EFEBDD]'
                      }`}
                    >
                      {c.status}
                    </span>
                  </div>
                ))}
              </div>
            )}
          </div>

          <form onSubmit={sendRealReading} className="surface-card p-4 space-y-3">
            <h2 className="font-display text-base font-bold text-[#1F3D2F] flex items-center gap-2">
              <Send className="h-4 w-4" />
              Test Live ESP32 <code className="text-sm">POST /api/readings</code>
            </h2>
            <div className="grid grid-cols-2 gap-2.5 text-xs">
              <label className="font-semibold text-[#5A4632]">
                X-Device-Key
                <input
                  type="password"
                  required
                  value={deviceKeyInput}
                  placeholder="Paste provisioned key"
                  onChange={(e) => setDeviceKeyInput(e.target.value)}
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
        </div>
      </div>
    </div>
  );
}
