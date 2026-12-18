import type { DatabaseSync } from 'node:sqlite';
import type { AuthUser } from '../auth/rbac.js';
import { getGuideSectionsForRole, searchGuideSections } from '../guide/content.js';
import type { BatchRow, SlotRow, UnitRow } from '../types.js';

export interface ProposedChatAction {
  type: 'STIR' | 'WATER_SPRAY' | 'DRY_LEAF_DOSE' | 'NEEM_MIST';
  unitId: string;
  slotNumber: number;
  durationSec: number;
  amount?: number;
  label: string;
  endpoint: string;
  requiresConfirmation: true;
}

export interface ChatResponsePayload {
  reply: string;
  label: 'AI-generated';
  mode: 'gemini' | 'fallback';
  fallbackReason?: string;
  proposedAction?: ProposedChatAction | null;
  citations: Array<{ id: string; title: string }>;
}

const chatBuckets = new Map<string, { count: number; resetAt: number }>();

export function resetChatRateLimits(): void {
  chatBuckets.clear();
}

export function checkChatRateLimit(userId: string, maxRequests = 20, windowMs = 10 * 60_000): {
  allowed: boolean;
  retryAfterSec: number;
} {
  const now = Date.now();
  const entry = chatBuckets.get(userId);
  if (!entry || now > entry.resetAt) {
    chatBuckets.set(userId, { count: 1, resetAt: now + windowMs });
    return { allowed: true, retryAfterSec: 0 };
  }
  entry.count += 1;
  if (entry.count > maxRequests) {
    return { allowed: false, retryAfterSec: Math.max(1, Math.ceil((entry.resetAt - now) / 1000)) };
  }
  return { allowed: true, retryAfterSec: 0 };
}

function resolveScopedUnit(db: DatabaseSync, user: AuthUser, requestedUnitId?: string): UnitRow | null {
  if (user.role === 'buyer') return null;
  if (requestedUnitId) {
    const unit = db.prepare('SELECT * FROM units WHERE id = ?').get(requestedUnitId) as UnitRow | undefined;
    if (unit && (user.role === 'platform_admin' || unit.society_id === user.societyId)) {
      return unit;
    }
  }
  if (user.role === 'platform_admin') {
    return (db.prepare('SELECT * FROM units ORDER BY id ASC LIMIT 1').get() as UnitRow | undefined) ?? null;
  }
  return (
    (db.prepare('SELECT * FROM units WHERE society_id = ? LIMIT 1').get(user.societyId ?? '') as UnitRow | undefined) ??
    null
  );
}

export function buildLiveChatContext(db: DatabaseSync, user: AuthUser, requestedUnitId?: string) {
  const unit = resolveScopedUnit(db, user, requestedUnitId);
  const role = user.role;

  if (role === 'buyer') {
    const listings = db
      .prepare(
        `SELECT m.id, m.title, m.available_kg, m.price_per_kg, m.batch_id, s.name as society_name
         FROM marketplace_listings m
         JOIN societies s ON s.id = m.society_id
         JOIN batches b ON b.id = m.batch_id
         WHERE m.status = 'ACTIVE' AND b.inspection_status = 'PASSED' AND b.operator_approved = 1`
      )
      .all();
    const orders = db
      .prepare('SELECT id, batch_id, quantity_kg, total_price, status FROM orders WHERE buyer_id = ? ORDER BY created_at DESC LIMIT 10')
      .all(user.id);
    return { role, listings, orders, unit: null, slots: [], alerts: [], batches: [] };
  }

  const societyId = unit?.society_id ?? user.societyId ?? '';
  const batches = db
    .prepare(
      'SELECT id, stage, age_days, peak_temp_c, inspection_status, operator_approved, data_source FROM batches WHERE society_id = ? ORDER BY created_at DESC LIMIT 10'
    )
    .all(societyId) as Array<Pick<BatchRow, 'id' | 'stage' | 'age_days' | 'peak_temp_c' | 'inspection_status' | 'operator_approved' | 'data_source'>>;

  if (role === 'resident') {
    const impact = db
      .prepare('SELECT COALESCE(SUM(starting_weight_kg), 0) as waste_kg FROM batches WHERE society_id = ?')
      .get(societyId) as { waste_kg: number };
    return {
      role,
      unitId: unit?.id ?? null,
      societyWasteProcessedKg: Number(impact.waste_kg.toFixed(1)),
      batches: batches.map((b) => ({
        id: b.id,
        stage: b.stage,
        ageDays: b.age_days,
        source: b.data_source,
      })),
      slots: [],
      alerts: [],
    };
  }

  // operator, society_admin, platform_admin
  const slots = unit
    ? (db
        .prepare('SELECT slot_number, day_in_cycle, temp_c, moisture_pct, upper_weight_kg, fault_code, source FROM slots WHERE unit_id = ? ORDER BY slot_number ASC')
        .all(unit.id) as Array<Pick<SlotRow, 'slot_number' | 'day_in_cycle' | 'temp_c' | 'moisture_pct' | 'upper_weight_kg' | 'fault_code' | 'source'>>)
    : [];
  const alerts = unit
    ? (db
        .prepare('SELECT id, slot_number, severity, code, title, recommendation FROM alerts WHERE unit_id = ? AND resolved = 0 ORDER BY id DESC LIMIT 10')
        .all(unit.id) as Array<{
        id: number;
        slot_number: number | null;
        severity: string;
        code: string;
        title: string;
        recommendation: string;
      }>)
    : [];

  return {
    role,
    unit: unit
      ? {
          id: unit.id,
          name: unit.name,
          doorOpen: unit.door_open === 1,
          emergencyStop: unit.emergency_stop === 1,
          waterTankPct: unit.water_tank_pct,
          neemTankPct: unit.neem_tank_pct,
          dryLeafHopperPct: unit.dry_leaf_hopper_pct,
        }
      : null,
    slots: slots.map((s) => ({
      slotNumber: s.slot_number,
      dayInCycle: s.day_in_cycle,
      tempC: s.temp_c,
      moisturePct: s.moisture_pct,
      weightKg: s.upper_weight_kg,
      faultCode: s.fault_code,
      dataSourceLabel: s.source === 'real_device' ? 'Real device' : 'Simulated',
    })),
    alerts,
    batches,
  };
}

export function detectProposedAction(
  message: string,
  user: AuthUser,
  unitId: string | null
): ProposedChatAction | null {
  if (!unitId) return null;
  if (user.role !== 'operator' && user.role !== 'society_admin' && user.role !== 'platform_admin') {
    return null;
  }

  const lower = message.toLowerCase();
  // Never propose harvest approval or inspection override
  if (lower.includes('approve') || lower.includes('harvest') || lower.includes('unlock')) {
    return null;
  }

  const slotMatch = lower.match(/slot\s*#?(\d)/);
  const slotNumber = slotMatch ? Math.min(7, Math.max(1, Number(slotMatch[1]))) : 3;

  if (/\bstir\b|\baerate\b/.test(lower)) {
    return {
      type: 'STIR',
      unitId,
      slotNumber,
      durationSec: 30,
      label: `Stir Slot ${slotNumber} for 30s`,
      endpoint: `/api/units/${unitId}/actuators`,
      requiresConfirmation: true,
    };
  }
  if (/\bspray\b|\bwater\b|\bmoisten\b/.test(lower)) {
    return {
      type: 'WATER_SPRAY',
      unitId,
      slotNumber,
      durationSec: 15,
      amount: 150,
      label: `Spray 150 ml water on Slot ${slotNumber}`,
      endpoint: `/api/units/${unitId}/actuators`,
      requiresConfirmation: true,
    };
  }
  if (/\bdry[- ]?leaf\b|\bdry leaves\b|\bcarbon\b/.test(lower)) {
    return {
      type: 'DRY_LEAF_DOSE',
      unitId,
      slotNumber,
      durationSec: 10,
      amount: 250,
      label: `Dose 250 g dry leaves on Slot ${slotNumber}`,
      endpoint: `/api/units/${unitId}/actuators`,
      requiresConfirmation: true,
    };
  }
  if (/\bneem\b|\bmist\b/.test(lower)) {
    return {
      type: 'NEEM_MIST',
      unitId,
      slotNumber,
      durationSec: 6,
      label: `Run Neem Mist on Slot ${slotNumber}`,
      endpoint: `/api/units/${unitId}/actuators`,
      requiresConfirmation: true,
    };
  }

  return null;
}

function buildRuleBasedReply(
  message: string,
  user: AuthUser,
  liveCtx: ReturnType<typeof buildLiveChatContext>,
  guideHits: ReturnType<typeof searchGuideSections>,
  proposedAction: ProposedChatAction | null,
  fallbackReason: string
): string {
  const lower = message.toLowerCase();
  const lines: string[] = [];
  lines.push(`**Fallback mode (rule-based helper)** — ${fallbackReason}.`);

  if (user.role === 'buyer') {
    const listings = (liveCtx as { listings?: Array<{ title: string; available_kg: number; price_per_kg: number }> }).listings ?? [];
    const orders = (liveCtx as { orders?: Array<{ id: string; status: string; quantity_kg: number }> }).orders ?? [];
    if (lower.includes('order')) {
      lines.push(`You currently have ${orders.length} order(s): ${orders.map((o) => `${o.id} (${o.quantity_kg} kg · ${o.status})`).join('; ') || 'none'}.`);
    } else {
      lines.push(`Active verified marketplace listings (${listings.length}): ${listings.map((l) => `${l.title} (${l.available_kg} kg @ ₹${l.price_per_kg}/kg)`).join('; ') || 'none right now'}.`);
    }
  } else if (user.role === 'resident') {
    const resCtx = liveCtx as { societyWasteProcessedKg?: number; batches?: Array<{ id: string; stage: string; source: string }> };
    lines.push(
      `Your society has logged ${resCtx.societyWasteProcessedKg ?? 0} kg of organic waste across ${resCtx.batches?.length ?? 0} recent batches (labelled Simulated unless driven by real ESP32 telemetry).`
    );
    if (/\bstir\b|\bspray\b|\bactuator\b|\biot\b/.test(lower)) {
      lines.push('Note: Actuator controls and IoT device management are restricted to Operator, Society Admin, and Platform Admin roles.');
    }
  } else {
    const opCtx = liveCtx as {
      unit?: { id: string; doorOpen: boolean; emergencyStop: boolean; waterTankPct: number } | null;
      slots?: Array<{ slotNumber: number; tempC: number; moisturePct: number; faultCode: string; dataSourceLabel: string }>;
      alerts?: Array<{ title: string; severity: string }>;
    };
    if (lower.includes('alert') || lower.includes('fault') || lower.includes('issue')) {
      lines.push(
        opCtx.alerts && opCtx.alerts.length > 0
          ? `Open alerts (${opCtx.alerts.length}): ${opCtx.alerts.map((a) => `[${a.severity}] ${a.title}`).join('; ')}.`
          : `No open alerts on ${opCtx.unit?.id ?? 'unit'}.`
      );
    } else if (opCtx.slots && opCtx.slots.length > 0) {
      const slotMatch = lower.match(/slot\s*#?(\d)/);
      if (slotMatch) {
        const s = opCtx.slots.find((x) => x.slotNumber === Number(slotMatch[1]));
        if (s) {
          lines.push(
            `Slot ${s.slotNumber} [${s.dataSourceLabel}]: ${s.tempC.toFixed(1)}°C, ${s.moisturePct.toFixed(1)}% moisture, fault=${s.faultCode}.`
          );
        }
      } else {
        lines.push(
          `Unit ${opCtx.unit?.id}: Door ${opCtx.unit?.doorOpen ? 'OPEN' : 'Latched'}, E-Stop ${opCtx.unit?.emergencyStop ? 'ENGAGED' : 'Clear'}, Water ${opCtx.unit?.waterTankPct?.toFixed(0)}%, ${opCtx.alerts?.length ?? 0} open alert(s).`
        );
      }
    }
  }

  if (proposedAction) {
    lines.push(`Proposed action ready for your confirmation: **${proposedAction.label}**.`);
  }

  if (guideHits.length > 0) {
    lines.push(`From **${guideHits[0].title}**: ${guideHits[0].summary}`);
  }

  return lines.join('\n\n');
}

export async function runRoleAwareChat(
  db: DatabaseSync,
  user: AuthUser,
  input: { message: string; unitId?: string }
): Promise<ChatResponsePayload> {
  const liveCtx = buildLiveChatContext(db, user, input.unitId);
  const guideHits = searchGuideSections(input.message, user.role, 3);
  const unitIdForAction =
    (liveCtx as { unit?: { id: string } | null }).unit?.id ?? null;
  const proposedAction = detectProposedAction(input.message, user, unitIdForAction);
  const citations = guideHits.map((g) => ({ id: g.id, title: g.title }));

  const apiKey = process.env.GEMINI_API_KEY?.trim();
  const model = process.env.GEMINI_MODEL?.trim() || 'gemini-2.5-flash';

  if (!apiKey) {
    return {
      reply: buildRuleBasedReply(
        input.message,
        user,
        liveCtx,
        guideHits,
        proposedAction,
        'GEMINI_API_KEY is not configured'
      ),
      label: 'AI-generated',
      mode: 'fallback',
      fallbackReason: 'GEMINI_API_KEY missing',
      proposedAction,
      citations,
    };
  }

  const allowedGuideTitles = getGuideSectionsForRole(user.role)
    .map((g) => g.title)
    .join(', ');

  const systemPrompt = [
    'You are CompostIQ Assistant, an embedded + waste-operations helper.',
    `User role: ${user.role}. Only discuss data and features allowed for this role (${allowedGuideTitles}).`,
    'RULES:',
    '1. Never present Simulated telemetry as measured physical hardware data; always preserve Simulated vs Real device vs Estimate honesty.',
    '2. Never make medical or legal claims.',
    '3. Never claim you approved a harvest or bypassed a safety interlock; harvest always requires human inspection + approval.',
    '4. If a proposed actuator action is attached, instruct the user to click Confirm to execute it via permissioned controls.',
    '5. Keep replies concise (under 140 words).',
  ].join('\n');

  const userPrompt = [
    `LIVE APP CONTEXT (scoped to user role):\n${JSON.stringify(liveCtx)}`,
    `RELEVANT GUIDEBOOK EXCERPTS:\n${guideHits.map((g) => `## ${g.title}\n${g.bodyMarkdown}`).join('\n\n')}`,
    `USER QUESTION: ${input.message}`,
  ].join('\n\n');

  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 8000);
    const res = await fetch(
      `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-goog-api-key': apiKey,
        },
        signal: controller.signal,
        body: JSON.stringify({
          systemInstruction: { parts: [{ text: systemPrompt }] },
          contents: [{ role: 'user', parts: [{ text: userPrompt }] }],
          generationConfig: { temperature: 0.3, maxOutputTokens: 350 },
        }),
      }
    );
    clearTimeout(timer);

    if (!res.ok) {
      const reason = res.status === 429 ? 'Gemini quota limit reached (429)' : `Gemini HTTP ${res.status}`;
      return {
        reply: buildRuleBasedReply(input.message, user, liveCtx, guideHits, proposedAction, reason),
        label: 'AI-generated',
        mode: 'fallback',
        fallbackReason: reason,
        proposedAction,
        citations,
      };
    }

    const json = (await res.json()) as {
      candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }>;
    };
    const text = json.candidates?.[0]?.content?.parts?.map((p) => p.text ?? '').join('').trim();
    if (!text) {
      return {
        reply: buildRuleBasedReply(input.message, user, liveCtx, guideHits, proposedAction, 'Empty Gemini response'),
        label: 'AI-generated',
        mode: 'fallback',
        fallbackReason: 'Empty Gemini response',
        proposedAction,
        citations,
      };
    }

    return {
      reply: text,
      label: 'AI-generated',
      mode: 'gemini',
      proposedAction,
      citations,
    };
  } catch {
    return {
      reply: buildRuleBasedReply(
        input.message,
        user,
        liveCtx,
        guideHits,
        proposedAction,
        'Gemini service unavailable'
      ),
      label: 'AI-generated',
      mode: 'fallback',
      fallbackReason: 'Network or timeout error',
      proposedAction,
      citations,
    };
  }
}
