import React, { useCallback, useEffect, useState } from 'react';
import {
  AlertOctagon,
  Bot,
  Check,
  Play,
  RefreshCw,
  ShieldAlert,
  Sliders,
  Sparkles,
  X,
} from 'lucide-react';
import { apiFetch } from '../api/client';
import { useAuth } from '../context/AuthContext';

interface AutopilotConfigResponse {
  platformEnabled: boolean;
  emergencyStop: boolean;
  emergencyStopReason: string | null;
  config: {
    unitId: string;
    mode: 'OFF' | 'ASSIST' | 'AUTO';
    enabled: boolean;
    manualPauseMinutes: number;
    rules: {
      midnight_shift: { enabled: boolean; requireDoorClosed: boolean };
      stir_schedule: { enabled: boolean; youngIntervalHours: number; midIntervalHours: number; lateIntervalHours: number; durationSec: number };
      moisture_control: { enabled: boolean; dryThresholdPct: number; wetThresholdPct: number; defaultWaterMl: number; defaultDryLeafG: number };
      neem_mist: { enabled: boolean; youngIntervalHours: number; lateIntervalHours: number; lowTankAlertPct: number };
      sieve_control: { enabled: boolean; sweepReminderDay: number };
      curing_drawer: { enabled: boolean };
      anomaly_handling: { enabled: boolean; overheatC: number; staleMinutes: number };
      marketplace_automation: { enabled: boolean; autoDraftOnHarvest: boolean; autoProgressOrders: boolean };
      platform_admin_automation: { enabled: boolean; staleDeviceAlertMinutes: number };
    };
  };
  pauses: Array<{ id: number; slot_number: number | null; actuator_type: string | null; paused_until: string; reason: string }>;
  recommendations: Array<{
    id: number;
    slot_number: number | null;
    rule_id: string;
    status: string;
    inputs_json: string;
    action_json: string;
    result_json: string;
    created_at: string;
  }>;
  history: Array<{
    id: number;
    slot_number: number | null;
    rule_id: string;
    mode: string;
    status: string;
    inputs_json: string;
    action_json: string;
    result_json: string;
    created_at: string;
  }>;
}

const RULE_DESCRIPTIONS: Array<{ id: keyof AutopilotConfigResponse['config']['rules']; title: string; desc: string }> = [
  { id: 'midnight_shift', title: '1. Midnight 24h Slot Shift', desc: 'Shifts 2x4 ring via NULL space after door & sensor precondition checks.' },
  { id: 'stir_schedule', title: '2. Age-Tuned Stirring Schedule', desc: 'Triggers aeration stir on schedule tuned to batch day-in-cycle.' },
  { id: 'moisture_control', title: '3. Moisture Control + Mandatory Recheck', desc: 'Sprays water when dry (<40%), doses dry leaves when wet (>65%), rechecks & escalates if unchanged.' },
  { id: 'neem_mist', title: '4. Neem Mist & Low-Tank Alerts', desc: 'Age-tuned neem misting (more for fresh batches) plus water/neem/hopper low-tank alerts.' },
  { id: 'sieve_control', title: '5. Day 6–7 Sieve & Reject-Sweep Reminder', desc: 'Opens 8mm SS304 sieve Days 6–7 and alerts operator to sweep trapped rejects.' },
  { id: 'curing_drawer', title: '6. Curing Drawer Pre-Lock & Inspection Alerts', desc: 'Enforces 85% pre-lock and raises Ready for Inspection alerts (human approval always required).' },
  { id: 'anomaly_handling', title: '7. Anomaly Handling & Auto-Alerts', desc: 'Handles overheating, sensor faults, stale devices, and motor jams within safety limits.' },
  { id: 'marketplace_automation', title: '8. Marketplace Auto-Draft & Order Tracking', desc: 'Auto-drafts listing on approved harvest (human publishes); optional order progression.' },
  { id: 'platform_admin_automation', title: '9. Platform Admin Reports & Stale Alerts', desc: 'Daily health digest, weekly impact report, and cross-society stale device monitoring.' },
];

export function AutopilotPage() {
  const { user, activeUnitId } = useAuth();
  const [data, setData] = useState<AutopilotConfigResponse | null>(null);
  const [dryRunItems, setDryRunItems] = useState<Array<{ ruleId: string; slotNumber: number | null; status: string; summary: string }> | null>(null);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    const res = await apiFetch<AutopilotConfigResponse>(`/api/autopilot/${activeUnitId}`);
    setData(res);
  }, [activeUnitId]);

  useEffect(() => {
    load();
  }, [load]);

  async function savePatch(patch: Record<string, unknown>, notice = 'Autopilot settings updated.') {
    setBusy(true);
    setMsg(null);
    try {
      await apiFetch(`/api/autopilot/${activeUnitId}`, {
        method: 'PUT',
        body: JSON.stringify(patch),
      });
      setMsg({ ok: true, text: notice });
      await load();
    } catch (err) {
      setMsg({ ok: false, text: err instanceof Error ? err.message : 'Update failed' });
    } finally {
      setBusy(false);
    }
  }

  async function togglePlatform(enabled: boolean) {
    setBusy(true);
    try {
      await apiFetch('/api/autopilot/platform', {
        method: 'PUT',
        body: JSON.stringify({ enabled }),
      });
      setMsg({ ok: true, text: `Platform Autopilot ${enabled ? 'enabled' : 'disabled'} globally.` });
      await load();
    } catch (err) {
      setMsg({ ok: false, text: err instanceof Error ? err.message : 'Failed to update platform toggle' });
    } finally {
      setBusy(false);
    }
  }

  async function toggleEmergencyStop(active: boolean) {
    setBusy(true);
    try {
      await apiFetch(`/api/units/${activeUnitId}/emergency-stop`, {
        method: 'POST',
        body: JSON.stringify({ active, reason: active ? 'Engaged from Autopilot Console' : undefined }),
      });
      setMsg({ ok: !active, text: active ? 'Emergency Stop ENGAGED — all actuators & automation halted.' : 'Emergency Stop cleared.' });
      await load();
    } catch (err) {
      setMsg({ ok: false, text: err instanceof Error ? err.message : 'Emergency stop request failed' });
    } finally {
      setBusy(false);
    }
  }

  async function runDryRun() {
    setBusy(true);
    setMsg(null);
    try {
      const res = await apiFetch<{ items: Array<{ ruleId: string; slotNumber: number | null; status: string; summary: string }> }>(
        `/api/autopilot/${activeUnitId}/dry-run`,
        { method: 'POST' }
      );
      setDryRunItems(res.items);
      setMsg({ ok: true, text: `Dry run evaluated ${res.items.length} prospective action(s) without changing hardware state.` });
    } catch (err) {
      setMsg({ ok: false, text: err instanceof Error ? err.message : 'Dry run failed' });
    } finally {
      setBusy(false);
    }
  }

  async function runNow() {
    setBusy(true);
    setMsg(null);
    try {
      const res = await apiFetch<{ items: Array<{ ruleId: string }> }>(`/api/autopilot/${activeUnitId}/run-now`, {
        method: 'POST',
      });
      setMsg({ ok: true, text: `Autopilot cycle completed (${res.items.length} item(s) processed).` });
      await load();
    } catch (err) {
      setMsg({ ok: false, text: err instanceof Error ? err.message : 'Run failed' });
    } finally {
      setBusy(false);
    }
  }

  async function handleRunDecision(runId: number, decision: 'confirm' | 'dismiss') {
    setBusy(true);
    try {
      await apiFetch(`/api/autopilot/runs/${runId}/${decision}`, { method: 'POST' });
      setMsg({ ok: true, text: `Recommendation #${runId} ${decision === 'confirm' ? 'executed' : 'dismissed'}.` });
      await load();
    } catch (err) {
      setMsg({ ok: false, text: err instanceof Error ? err.message : 'Action failed' });
    } finally {
      setBusy(false);
    }
  }

  if (!data) {
    return <div className="surface-card p-6 text-center text-sm text-[#5A4632]">Loading Autopilot engine...</div>;
  }

  const { config } = data;

  return (
    <div className="space-y-4">
      {/* Header + Mode Switcher + Emergency Stop */}
      <div className="surface-card p-4 sm:p-5 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <div className="flex items-center gap-2">
              <Bot className="h-5 w-5 text-[#1F3D2F]" />
              <h1 className="font-display text-xl font-bold text-[#1F3D2F]">
                CompostIQ Autopilot · {activeUnitId}
              </h1>
              <span className="rounded-full bg-[#1F3D2F] px-2.5 py-0.5 text-[11px] font-bold text-[#EFEBDD]">
                Automated Safety Guarded
              </span>
            </div>
            <p className="text-xs text-[#5A4632] mt-0.5">
              Automates shifting, stirring, moisture &amp; neem dosing, sieve control, anomaly alerts, and marketplace drafts.{' '}
              <strong>Never</strong> approves harvests or bypasses safety interlocks.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {user?.role === 'platform_admin' && (
              <button
                type="button"
                disabled={busy}
                onClick={() => togglePlatform(!data.platformEnabled)}
                className={data.platformEnabled ? 'btn-forest px-3 py-1.5 text-xs' : 'btn-sage px-3 py-1.5 text-xs'}
              >
                Platform Autopilot: {data.platformEnabled ? 'ON' : 'OFF'}
              </button>
            )}
            <button
              type="button"
              disabled={busy}
              data-testid="autopilot-estop-btn"
              onClick={() => toggleEmergencyStop(!data.emergencyStop)}
              className={`flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-bold ${
                data.emergencyStop
                  ? 'bg-[#A4543A] text-[#EFEBDD] ring-2 ring-[#A4543A]'
                  : 'border border-[#A4543A] bg-[#EFEBDD] text-[#A4543A] hover:bg-[#A4543A] hover:text-[#EFEBDD]'
              }`}
            >
              <AlertOctagon className="h-4 w-4" />
              {data.emergencyStop ? 'CLEAR EMERGENCY STOP' : 'EMERGENCY STOP'}
            </button>
          </div>
        </div>

        {data.emergencyStop && (
          <div className="rounded-xl bg-[#A4543A] p-3 text-xs font-bold text-[#EFEBDD] flex items-center gap-2">
            <ShieldAlert className="h-4 w-4 shrink-0" />
            EMERGENCY STOP ACTIVE: {data.emergencyStopReason || 'All automation and actuators are disabled.'}
          </div>
        )}

        {/* Mode & Controls Row */}
        <div className="flex flex-wrap items-center justify-between gap-3 border-t border-[#8FA68C] pt-3 text-xs">
          <div className="flex flex-wrap items-center gap-2">
            <span className="font-bold text-[#5A4632]">Unit Mode:</span>
            {(['OFF', 'ASSIST', 'AUTO'] as const).map((m) => (
              <button
                key={m}
                type="button"
                disabled={busy}
                data-testid={`autopilot-mode-${m}`}
                onClick={() => savePatch({ mode: m }, `Unit mode switched to ${m}.`)}
                className={`rounded-lg px-3 py-1.5 font-bold transition-colors ${
                  config.mode === m
                    ? 'bg-[#1F3D2F] text-[#EFEBDD]'
                    : 'border border-[#8FA68C] bg-[#EFEBDD] text-[#1F3D2F] hover:bg-[#A9BBA3]/35'
                }`}
              >
                {m === 'OFF' ? 'Off' : m === 'ASSIST' ? 'Assist (1-Click Confirm)' : 'Auto (Within Safety Limits)'}
              </button>
            ))}

            <label className="ml-2 flex items-center gap-1.5 font-semibold text-[#5A4632]">
              Manual Pause (min):
              <input
                type="number"
                min={1}
                max={240}
                value={config.manualPauseMinutes}
                onChange={(e) => savePatch({ manualPauseMinutes: Number(e.target.value) })}
                className="w-16 rounded-lg border border-[#8FA68C] bg-[#EFEBDD] px-2 py-1 text-[#1F3D2F]"
              />
            </label>
          </div>

          <div className="flex items-center gap-2">
            <button type="button" disabled={busy} onClick={runDryRun} className="btn-sage flex items-center gap-1 px-3 py-1.5 text-xs">
              <Sliders className="h-3.5 w-3.5" /> Dry Run
            </button>
            <button type="button" disabled={busy} onClick={runNow} className="btn-forest flex items-center gap-1 px-3 py-1.5 text-xs">
              <Play className="h-3.5 w-3.5" /> Run Cycle Now
            </button>
            <button type="button" onClick={load} className="btn-sage p-1.5" title="Refresh">
              <RefreshCw className="h-3.5 w-3.5" />
            </button>
          </div>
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

      {/* Active Manual Pauses */}
      {data.pauses.length > 0 && (
        <div className="surface-sage p-3 text-xs flex flex-wrap items-center gap-2">
          <span className="font-bold text-[#1F3D2F]">Manual Override Pauses Active:</span>
          {data.pauses.map((p) => (
            <span key={p.id} className="rounded-full border border-[#8FA68C] bg-[#EFEBDD] px-2.5 py-0.5 font-medium">
              Slot {p.slot_number} · {p.actuator_type} until {new Date(p.paused_until).toLocaleTimeString()}
            </span>
          ))}
        </div>
      )}

      {/* Dry Run Output */}
      {dryRunItems && (
        <div className="surface-card p-4 space-y-2">
          <div className="flex items-center justify-between">
            <h2 className="font-display text-sm font-bold text-[#1F3D2F]">Dry-Run Simulation Preview (No Hardware Changes)</h2>
            <button type="button" onClick={() => setDryRunItems(null)} className="text-xs text-[#5A4632] underline">
              Close
            </button>
          </div>
          {dryRunItems.length === 0 ? (
            <p className="text-xs text-[#5A4632]">All rules satisfied — no actions queued in this cycle.</p>
          ) : (
            <div className="space-y-1.5">
              {dryRunItems.map((it, idx) => (
                <div key={idx} className="rounded-lg border border-[#8FA68C] bg-[#A9BBA3]/20 px-3 py-2 text-xs">
                  <span className="font-bold text-[#1F3D2F]">{it.ruleId}</span> · {it.summary}
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {/* Assist Mode Pending Recommendations */}
      {data.recommendations.length > 0 && (
        <div className="surface-card p-4 space-y-2.5">
          <h2 className="font-display text-base font-bold text-[#1F3D2F] flex items-center gap-1.5">
            <Sparkles className="h-4 w-4 text-[#B07A3E]" />
            Assist Mode Recommendations (One-Click Confirm)
          </h2>
          <div className="space-y-2">
            {data.recommendations.map((r) => {
              const resObj = JSON.parse(r.result_json) as { summary?: string };
              return (
                <div
                  key={r.id}
                  className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-[#B07A3E] bg-[#B07A3E]/15 p-3 text-xs"
                >
                  <div>
                    <div className="font-bold text-[#1F3D2F]">
                      {r.rule_id} {r.slot_number ? `· Slot ${r.slot_number}` : ''}
                    </div>
                    <div className="text-[#5A4632]">{resObj.summary || r.action_json}</div>
                  </div>
                  <div className="flex items-center gap-1.5">
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => handleRunDecision(r.id, 'confirm')}
                      className="btn-forest flex items-center gap-1 px-2.5 py-1 text-xs"
                    >
                      <Check className="h-3.5 w-3.5" /> Confirm
                    </button>
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => handleRunDecision(r.id, 'dismiss')}
                      className="btn-sage flex items-center gap-1 px-2.5 py-1 text-xs"
                    >
                      <X className="h-3.5 w-3.5" /> Dismiss
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      )}

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
        {/* Rule List & Thresholds */}
        <div className="lg:col-span-6 surface-card p-4 space-y-3">
          <h2 className="font-display text-base font-bold text-[#1F3D2F]">
            Automation Rules &amp; Thresholds
          </h2>
          <div className="space-y-2.5">
            {RULE_DESCRIPTIONS.map((rule) => {
              const ruleCfg = config.rules[rule.id];
              return (
                <div key={rule.id} className="rounded-xl border border-[#8FA68C] bg-[#A9BBA3]/15 p-3 text-xs space-y-2">
                  <div className="flex items-start justify-between gap-2">
                    <div>
                      <div className="font-bold text-[#1F3D2F]">{rule.title}</div>
                      <div className="text-[11px] text-[#5A4632]">{rule.desc}</div>
                    </div>
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() =>
                        savePatch({
                          rules: { [rule.id]: { ...ruleCfg, enabled: !ruleCfg.enabled } },
                        })
                      }
                      className={`shrink-0 rounded-full px-2.5 py-0.5 text-[11px] font-bold ${
                        ruleCfg.enabled ? 'bg-[#1F3D2F] text-[#EFEBDD]' : 'border border-[#8FA68C] bg-[#EFEBDD] text-[#5A4632]'
                      }`}
                    >
                      {ruleCfg.enabled ? 'Enabled' : 'Disabled'}
                    </button>
                  </div>

                  {rule.id === 'moisture_control' && (
                    <div className="grid grid-cols-2 gap-2 pt-1">
                      <label className="text-[11px] font-semibold text-[#5A4632]">
                        Dry Threshold (%)
                        <input
                          type="number"
                          value={config.rules.moisture_control.dryThresholdPct}
                          onChange={(e) =>
                            savePatch({
                              rules: {
                                moisture_control: {
                                  ...config.rules.moisture_control,
                                  dryThresholdPct: Number(e.target.value),
                                },
                              },
                            })
                          }
                          className="mt-0.5 w-full rounded border border-[#8FA68C] bg-[#EFEBDD] px-2 py-1 text-xs text-[#1F3D2F]"
                        />
                      </label>
                      <label className="text-[11px] font-semibold text-[#5A4632]">
                        Wet Threshold (%)
                        <input
                          type="number"
                          value={config.rules.moisture_control.wetThresholdPct}
                          onChange={(e) =>
                            savePatch({
                              rules: {
                                moisture_control: {
                                  ...config.rules.moisture_control,
                                  wetThresholdPct: Number(e.target.value),
                                },
                              },
                            })
                          }
                          className="mt-0.5 w-full rounded border border-[#8FA68C] bg-[#EFEBDD] px-2 py-1 text-xs text-[#1F3D2F]"
                        />
                      </label>
                    </div>
                  )}

                  {rule.id === 'anomaly_handling' && (
                    <div className="grid grid-cols-2 gap-2 pt-1">
                      <label className="text-[11px] font-semibold text-[#5A4632]">
                        Overheat Limit (°C)
                        <input
                          type="number"
                          value={config.rules.anomaly_handling.overheatC}
                          onChange={(e) =>
                            savePatch({
                              rules: {
                                anomaly_handling: {
                                  ...config.rules.anomaly_handling,
                                  overheatC: Number(e.target.value),
                                },
                              },
                            })
                          }
                          className="mt-0.5 w-full rounded border border-[#8FA68C] bg-[#EFEBDD] px-2 py-1 text-xs text-[#1F3D2F]"
                        />
                      </label>
                      <label className="text-[11px] font-semibold text-[#5A4632]">
                        Stale Timeout (min)
                        <input
                          type="number"
                          value={config.rules.anomaly_handling.staleMinutes}
                          onChange={(e) =>
                            savePatch({
                              rules: {
                                anomaly_handling: {
                                  ...config.rules.anomaly_handling,
                                  staleMinutes: Number(e.target.value),
                                },
                              },
                            })
                          }
                          className="mt-0.5 w-full rounded border border-[#8FA68C] bg-[#EFEBDD] px-2 py-1 text-xs text-[#1F3D2F]"
                        />
                      </label>
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        </div>

        {/* Run History */}
        <div className="lg:col-span-6 surface-card p-4 space-y-3">
          <h2 className="font-display text-base font-bold text-[#1F3D2F]">
            Autopilot Run History
          </h2>
          {data.history.length === 0 ? (
            <p className="text-xs text-[#5A4632]">No autopilot runs logged yet. Click &ldquo;Run Cycle Now&rdquo; to evaluate.</p>
          ) : (
            <div className="space-y-2 max-h-[680px] overflow-auto pr-1">
              {data.history.map((h) => (
                <div key={h.id} className="rounded-xl border border-[#8FA68C] bg-[#EFEBDD] p-3 text-xs space-y-1">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-1.5">
                      <span className="rounded-full bg-[#1F3D2F] px-2 py-0.5 text-[10px] font-bold text-[#EFEBDD]">
                        Automated
                      </span>
                      <span className="font-bold text-[#1F3D2F]">{h.rule_id}</span>
                      {h.slot_number && <span className="text-[#5A4632]">· Slot {h.slot_number}</span>}
                    </div>
                    <span
                      className={`rounded px-1.5 py-0.5 text-[10px] font-bold ${
                        h.status === 'BLOCKED' || h.status === 'ESCALATED'
                          ? 'bg-[#A4543A] text-[#EFEBDD]'
                          : h.status === 'RECOMMENDED'
                          ? 'bg-[#B07A3E] text-[#EFEBDD]'
                          : 'bg-[#A9BBA3]/65 text-[#1F3D2F]'
                      }`}
                    >
                      {h.status}
                    </span>
                  </div>
                  <div className="text-[11px] text-[#5A4632] break-all">
                    <strong>Inputs:</strong> {h.inputs_json}
                  </div>
                  <div className="text-[11px] text-[#5A4632] break-all">
                    <strong>Result:</strong> {h.result_json}
                  </div>
                  <div className="text-[10px] text-[#5A4632]">{new Date(h.created_at).toLocaleString()}</div>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
