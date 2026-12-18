import express from 'express';
import type { DatabaseSync } from 'node:sqlite';
import { z } from 'zod';
import {
  clearSessionCookie,
  createAuthMiddleware,
  createLoginRateLimiter,
  setSessionCookie,
  signToken,
  toAuthUser,
} from '../auth/rbac.js';
import { hashPassword, verifyPassword } from '../auth/password.js';
import { isDemoMode } from '../config.js';
import { defaultAiEngine } from '../ai/engine.js';
import { evaluateHarvestLock } from '../domain/harvestLock.js';
import { evaluateActuatorCommand, type ActuatorType } from '../domain/interlocks.js';
import { injectFault, performDailyShift, twinEvents } from '../domain/simulation.js';
import { seedDatabase } from '../db/seed.js';
import type {
  BatchRow,
  DrawerRow,
  FaultCode,
  SettingsRow,
  SlotRow,
  SocietyRow,
  UnitRow,
  UserRole,
  UserRow,
} from '../types.js';

export function buildUnitSnapshot(db: DatabaseSync, unitId: string) {
  const unit = db.prepare('SELECT * FROM units WHERE id = ?').get(unitId) as UnitRow | undefined;
  if (!unit) return null;

  const society = db.prepare('SELECT * FROM societies WHERE id = ?').get(unit.society_id) as unknown as SocietyRow;
  const settings = db.prepare('SELECT * FROM settings WHERE society_id = ?').get(unit.society_id) as unknown as SettingsRow;
  const slots = db.prepare('SELECT * FROM slots WHERE unit_id = ? ORDER BY slot_number ASC').all(unitId) as unknown as SlotRow[];
  const drawers = db.prepare('SELECT * FROM drawers WHERE unit_id = ? ORDER BY drawer_code ASC').all(unitId) as unknown as DrawerRow[];

  const enrichedSlots = slots.map((slot) => {
    const batch = slot.active_batch_id
      ? (db.prepare('SELECT * FROM batches WHERE id = ?').get(slot.active_batch_id) as BatchRow | undefined)
      : undefined;
    const stirCountRow = slot.active_batch_id
      ? (db
          .prepare("SELECT COUNT(*) as cnt FROM processing_events WHERE batch_id = ? AND event_type = 'STIR' AND status = 'EXECUTED'")
          .get(slot.active_batch_id) as { cnt: number })
      : { cnt: 0 };

    const maturity = batch
      ? defaultAiEngine.estimateMaturity({
          batch,
          currentTempC: slot.temp_c,
          currentMoisturePct: slot.moisture_pct,
          stirEventsCount: stirCountRow.cnt,
        })
      : null;

    const anomalies = defaultAiEngine.detectAnomalies({ unit, slot });
    const recentReadings = db
      .prepare('SELECT temp_c, moisture_pct, weight_kg, source, recorded_at FROM sensor_readings WHERE unit_id = ? AND slot_number = ? ORDER BY recorded_at DESC LIMIT 16')
      .all(unitId, slot.slot_number)
      .reverse();

    const realOverrideActive =
      slot.source === 'real_device' &&
      slot.real_override_until !== null &&
      Date.parse(slot.real_override_until) > Date.now();

    return {
      ...slot,
      doorOpen: unit.door_open === 1,
      sieveOpen: slot.sieve_open === 1,
      realOverrideActive,
      batch: batch ?? null,
      maturityEstimate: maturity,
      anomalies,
      recentReadings,
    };
  });

  const enrichedDrawers = drawers.map((drw) => {
    const batch = drw.batch_id
      ? (db.prepare('SELECT * FROM batches WHERE id = ?').get(drw.batch_id) as BatchRow | undefined)
      : undefined;
    const maturity = batch
      ? defaultAiEngine.estimateMaturity({
          batch,
          currentTempC: Math.max(29.5, 42 - batch.age_days * 0.45),
          currentMoisturePct: 45,
          stirEventsCount: 4,
        })
      : null;
    const harvestLock = evaluateHarvestLock(drw, batch ?? null, maturity?.scorePct ?? 0, settings);
    return {
      ...drw,
      preLocked: drw.pre_locked === 1,
      unlocked: drw.unlocked === 1,
      batch: batch ?? null,
      maturityEstimate: maturity,
      harvestLock,
    };
  });

  const activeAlerts = db
    .prepare('SELECT * FROM alerts WHERE unit_id = ? AND resolved = 0 ORDER BY created_at DESC LIMIT 20')
    .all(unitId);

  const recentEvents = db
    .prepare('SELECT * FROM processing_events WHERE unit_id = ? ORDER BY id DESC LIMIT 30')
    .all(unitId);

  const recentIntakes = db
    .prepare('SELECT * FROM intake_logs WHERE unit_id = ? ORDER BY id DESC LIMIT 15')
    .all(unitId);

  const lastHeartbeatAgeMin = Math.max(
    0,
    Math.round((Date.now() - Date.parse(unit.last_heartbeat_at)) / 60000)
  );

  const { device_key: _redactedKey, ...safeUnit } = unit;

  return {
    unit: {
      ...safeUnit,
      doorOpen: unit.door_open === 1,
      simPaused: unit.sim_paused === 1,
      connectivityStatus: lastHeartbeatAgeMin > 15 ? 'STALE' : 'ONLINE',
      lastHeartbeatAgeMin,
    },
    society: {
      ...society,
      wings: JSON.parse(society.wings_json) as string[],
    },
    settings,
    slots: enrichedSlots,
    drawers: enrichedDrawers,
    activeAlerts,
    recentEvents,
    recentIntakes,
  };
}

export function createApiRouter(db: DatabaseSync): express.Router {
  const router = express.Router();
  const { authenticate, requireRole, assertSocietyScope } = createAuthMiddleware(db);
  const loginRateLimiter = createLoginRateLimiter();

  // Health & Public Config
  router.get('/health', (_req, res) => {
    res.json({ status: 'ok', service: 'CompostIQ Virtual Twin', timestamp: new Date().toISOString() });
  });

  router.get('/config/public', (_req, res) => {
    res.json({ demoMode: isDemoMode() });
  });

  // ---------------- AUTH ----------------
  router.post('/auth/login', loginRateLimiter, (req, res) => {
    const schema = z.object({
      email: z.string().trim().email(),
      password: z.string().min(1).max(200),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid credentials payload' });
      return;
    }
    const email = parsed.data.email.toLowerCase();
    const row = db.prepare('SELECT * FROM users WHERE LOWER(email) = ?').get(email) as UserRow | undefined;
    if (!row || !verifyPassword(parsed.data.password, row.password_hash)) {
      res.status(401).json({ error: 'Invalid email or password' });
      return;
    }
    const user = toAuthUser(row);
    const token = signToken(user);
    setSessionCookie(res, req, token);
    res.json({ token, user });
  });

  router.post('/auth/demo-login', loginRateLimiter, (req, res) => {
    if (!isDemoMode()) {
      res.status(403).json({ error: 'Demo login is disabled when DEMO_MODE=false' });
      return;
    }
    const schema = z.object({
      role: z.enum(['society_admin', 'operator', 'resident', 'buyer', 'platform_admin']),
      societyId: z.string().optional(),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid role' });
      return;
    }

    let row: UserRow | undefined;
    if (parsed.data.societyId && parsed.data.role === 'society_admin') {
      row = db
        .prepare('SELECT * FROM users WHERE role = ? AND society_id = ? LIMIT 1')
        .get(parsed.data.role, parsed.data.societyId) as UserRow | undefined;
    }
    if (!row) {
      row = db
        .prepare('SELECT * FROM users WHERE role = ? LIMIT 1')
        .get(parsed.data.role) as UserRow | undefined;
    }
    if (!row) {
      res.status(404).json({ error: 'Demo user not found' });
      return;
    }
    const user = toAuthUser(row);
    const token = signToken(user);
    setSessionCookie(res, req, token);
    res.json({ token, user });
  });

  router.post('/auth/logout', (req, res) => {
    clearSessionCookie(res, req);
    res.json({ ok: true });
  });

  router.get('/auth/me', authenticate, (req, res) => {
    res.json({ user: req.user });
  });

  router.post('/auth/change-password', authenticate, (req, res) => {
    const schema = z.object({
      currentPassword: z.string().min(1).max(200),
      newPassword: z.string().min(8, 'New password must be at least 8 characters').max(200),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid password payload' });
      return;
    }
    const row = db.prepare('SELECT * FROM users WHERE id = ?').get(req.user!.id) as UserRow | undefined;
    if (!row || !verifyPassword(parsed.data.currentPassword, row.password_hash)) {
      res.status(401).json({ error: 'Current password is incorrect' });
      return;
    }
    const newHash = hashPassword(parsed.data.newPassword);
    db.prepare('UPDATE users SET password_hash = ? WHERE id = ?').run(newHash, row.id);
    res.json({ ok: true, message: 'Password updated successfully.' });
  });

  router.get(
    '/admin/users',
    authenticate,
    requireRole('society_admin', 'platform_admin'),
    (req, res) => {
      const sql = `
        SELECT id, name, email, role, society_id, flat_number, wing, rfid_tag, location, created_at
        FROM users
      `;
      const users =
        req.user!.role === 'platform_admin'
          ? db.prepare(`${sql} ORDER BY role, name`).all()
          : db.prepare(`${sql} WHERE society_id = ? ORDER BY role, name`).all(req.user!.societyId ?? '');
      res.json({ users });
    }
  );

  router.post(
    '/admin/users/:userId/reset-password',
    authenticate,
    requireRole('society_admin', 'platform_admin'),
    (req, res) => {
      const schema = z.object({
        newPassword: z.string().min(8, 'Password must be at least 8 characters').max(200),
      });
      const parsed = schema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid password payload' });
        return;
      }
      const target = db.prepare('SELECT * FROM users WHERE id = ?').get(String(req.params.userId)) as
        | UserRow
        | undefined;
      if (!target) {
        res.status(404).json({ error: 'User not found' });
        return;
      }
      if (req.user!.role !== 'platform_admin') {
        if (!target.society_id || target.society_id !== req.user!.societyId || target.role === 'platform_admin') {
          res.status(403).json({
            error: 'Society admins can only reset passwords for users within their own society.',
          });
          return;
        }
      }
      const newHash = hashPassword(parsed.data.newPassword);
      db.prepare('UPDATE users SET password_hash = ? WHERE id = ?').run(newHash, target.id);
      res.json({ ok: true, userId: target.id, email: target.email });
    }
  );

  // ---------------- UNIT & LIVE TWIN ----------------
  router.get(
    '/units',
    authenticate,
    requireRole('resident', 'operator', 'society_admin', 'platform_admin'),
    (req, res) => {
      const role = req.user!.role;
      const cols = `u.id, u.society_id, u.name, u.door_open, u.water_tank_pct, u.neem_tank_pct,
        u.dry_leaf_hopper_pct, u.dry_bay_weight_kg, u.metal_caught_count, u.metal_caught_kg,
        u.carbon_filter_health_pct, u.last_heartbeat_at, u.sim_paused, u.sim_speed, u.sim_clock_iso,
        s.name as society_name, s.city`;
      const rows =
        role === 'platform_admin'
          ? db.prepare(`SELECT ${cols} FROM units u JOIN societies s ON s.id = u.society_id`).all()
          : db
              .prepare(`SELECT ${cols} FROM units u JOIN societies s ON s.id = u.society_id WHERE u.society_id = ?`)
              .all(req.user!.societyId ?? '');
      res.json({ units: rows });
    }
  );

  router.get(
    '/units/:unitId/state',
    authenticate,
    requireRole('resident', 'operator', 'society_admin', 'platform_admin'),
    (req, res) => {
      const unit = db.prepare('SELECT * FROM units WHERE id = ?').get(String(req.params.unitId)) as UnitRow | undefined;
      if (!unit) {
        res.status(404).json({ error: 'Unit not found' });
        return;
      }
      if (!assertSocietyScope(req, res, unit.society_id)) return;
      res.json(buildUnitSnapshot(db, unit.id));
    }
  );

  // SSE stream
  router.get(
    '/units/:unitId/stream',
    authenticate,
    requireRole('resident', 'operator', 'society_admin', 'platform_admin'),
    (req, res) => {
      const unit = db.prepare('SELECT * FROM units WHERE id = ?').get(String(req.params.unitId)) as UnitRow | undefined;
      if (!unit) {
        res.status(404).json({ error: 'Unit not found' });
        return;
      }
      if (!assertSocietyScope(req, res, unit.society_id)) return;

    res.setHeader('Content-Type', 'text/event-stream');
    res.setHeader('Cache-Control', 'no-cache');
    res.setHeader('Connection', 'keep-alive');
    res.flushHeaders?.();

    const sendSnapshot = (eventType: string) => {
      const snap = buildUnitSnapshot(db, unit.id);
      if (snap) {
        res.write(`event: ${eventType}\ndata: ${JSON.stringify(snap)}\n\n`);
      }
    };

    sendSnapshot('state');

    const listener = (payload: { type?: string }) => {
      sendSnapshot(payload?.type ?? 'tick');
    };
    twinEvents.on(`unit:${unit.id}`, listener);

    const keepAlive = setInterval(() => {
      res.write(': ping\n\n');
    }, 20000);

    req.on('close', () => {
      clearInterval(keepAlive);
      twinEvents.off(`unit:${unit.id}`, listener);
    });
  });

  // ---------------- INTAKE SIMULATOR ----------------
  router.post(
    '/units/:unitId/intake',
    authenticate,
    requireRole('resident', 'operator', 'society_admin', 'platform_admin'),
    (req, res) => {
      const unitId = String(req.params.unitId);
      const unit = db.prepare('SELECT * FROM units WHERE id = ?').get(unitId) as UnitRow | undefined;
      if (!unit) {
        res.status(404).json({ error: 'Unit not found' });
        return;
      }
      if (!assertSocietyScope(req, res, unit.society_id)) return;

      const schema = z.object({
        residentName: z.string().min(1),
        flatNumber: z.string().min(1),
        wing: z.string().min(1),
        authMethod: z.enum(['RFID', 'QR']),
        wasteStream: z.enum(['wet', 'dry']),
        wasteType: z.string().min(1),
        weightKg: z.number().min(0.1).max(20),
        accidentalMetal: z.boolean().optional().default(false),
        metalItem: z.string().optional(),
        accidentalPlastic: z.boolean().optional().default(false),
      });

      const parsed = schema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: 'Invalid intake payload', details: parsed.error.flatten() });
        return;
      }
      const d = parsed.data;
      const nowIso = new Date().toISOString();

      if (d.wasteStream === 'dry') {
        db.prepare('UPDATE units SET dry_bay_weight_kg = ROUND(dry_bay_weight_kg + ?, 2) WHERE id = ?').run(
          d.weightKg,
          unitId
        );
        db.prepare(`
          INSERT INTO intake_logs (unit_id, batch_id, resident_name, flat_number, wing, auth_method, waste_stream, waste_type, weight_kg, metal_detected, metal_item, plastic_present, recorded_at)
          VALUES (?, NULL, ?, ?, ?, ?, 'dry', ?, ?, 0, NULL, 0, ?)
        `).run(unitId, d.residentName, d.flatNumber, d.wing, d.authMethod, d.wasteType, d.weightKg, nowIso);

        db.prepare(`
          INSERT INTO processing_events (unit_id, slot_number, batch_id, event_type, actor_name, actor_role, status, details_json, source, created_at)
          VALUES (?, NULL, NULL, 'DRY_BAY_DEPOSIT', ?, ?, 'EXECUTED', ?, 'simulated', ?)
        `).run(
          unitId,
          d.residentName,
          req.user!.role,
          JSON.stringify({ flat: d.flatNumber, weightKg: d.weightKg, wasteType: d.wasteType }),
          nowIso
        );

        twinEvents.emit(`unit:${unitId}`, { type: 'intake', unitId });
        res.status(201).json({
          status: 'ROUTED_TO_DRY_BAY',
          message: `${d.weightKg} kg dry recyclables routed directly into Unified Front Dry Waste Bay.`,
          batchId: null,
        });
        return;
      }

      // Wet organic waste lands in Slot 1 (Day 1 compartment under Fixed Intake)
      const slot1 = db
        .prepare('SELECT * FROM slots WHERE unit_id = ? AND day_in_cycle = 1')
        .get(unitId) as SlotRow | undefined;
      if (!slot1) {
        res.status(500).json({ error: 'Slot 1 intake compartment missing' });
        return;
      }

      const metalWeight = d.accidentalMetal ? 0.06 : 0;
      const organicNetKg = Number(Math.max(0.1, d.weightKg - metalWeight).toFixed(2));
      const rejectsAddedKg = d.accidentalPlastic ? 0.04 : 0;

      if (d.accidentalMetal) {
        db.prepare(
          'UPDATE units SET dry_bay_weight_kg = ROUND(dry_bay_weight_kg + ?, 2), metal_caught_count = metal_caught_count + 1, metal_caught_kg = ROUND(metal_caught_kg + ?, 2) WHERE id = ?'
        ).run(metalWeight, metalWeight, unitId);
      }

      const settings = db.prepare('SELECT * FROM settings WHERE society_id = ?').get(unit.society_id) as unknown as SettingsRow;

      db.prepare(`
        UPDATE slots
        SET upper_weight_kg = ROUND(upper_weight_kg + ?, 2),
            trapped_rejects_kg = ROUND(trapped_rejects_kg + ?, 2),
            trapped_rejects_desc = CASE WHEN ? > 0 THEN COALESCE(trapped_rejects_desc || '; ', '') || 'Plastic wrapper detected (awaiting Day 6-7 8mm sieve trap)' ELSE trapped_rejects_desc END,
            last_reading_at = ?
        WHERE id = ?
      `).run(organicNetKg, rejectsAddedKg, rejectsAddedKg, nowIso, slot1.id);

      if (slot1.active_batch_id) {
        db.prepare(`
          UPDATE batches
          SET starting_weight_kg = ROUND(starting_weight_kg + ?, 2),
              predicted_output_kg = ROUND((starting_weight_kg + ?) * ?, 2)
          WHERE id = ?
        `).run(organicNetKg, organicNetKg, settings.compost_yield_ratio, slot1.active_batch_id);
      }

      const metalDesc = d.accidentalMetal
        ? `${d.metalItem || 'Ferrous steel spoon'} -> Front Dry/Metal Bay`
        : null;

      db.prepare(`
        INSERT INTO intake_logs (unit_id, batch_id, resident_name, flat_number, wing, auth_method, waste_stream, waste_type, weight_kg, metal_detected, metal_item, plastic_present, recorded_at)
        VALUES (?, ?, ?, ?, ?, ?, 'wet', ?, ?, ?, ?, ?, ?)
      `).run(
        unitId,
        slot1.active_batch_id,
        d.residentName,
        d.flatNumber,
        d.wing,
        d.authMethod,
        d.wasteType,
        organicNetKg,
        d.accidentalMetal ? 1 : 0,
        metalDesc,
        d.accidentalPlastic ? 1 : 0,
        nowIso
      );

      db.prepare(`
        INSERT INTO processing_events (unit_id, slot_number, batch_id, event_type, actor_name, actor_role, status, details_json, source, created_at)
        VALUES (?, ?, ?, 'INTAKE_DEPOSIT', ?, ?, 'EXECUTED', ?, 'simulated', ?)
      `).run(
        unitId,
        slot1.slot_number,
        slot1.active_batch_id,
        `${d.residentName} (${d.flatNumber})`,
        req.user!.role,
        JSON.stringify({
          authMethod: d.authMethod,
          hx711WeightKg: organicNetKg,
          metalExtracted: metalDesc,
          plasticWillTrapOnDay6: d.accidentalPlastic,
        }),
        nowIso
      );

      twinEvents.emit(`unit:${unitId}`, { type: 'intake', unitId, slotNumber: slot1.slot_number });
      res.status(201).json({
        status: 'DEPOSITED_TO_SLOT_1',
        batchId: slot1.active_batch_id,
        slotNumber: slot1.slot_number,
        hx711NetWeightKg: organicNetKg,
        metalExtracted: d.accidentalMetal,
        metalItem: metalDesc,
        plasticNote: d.accidentalPlastic
          ? 'Non-magnetic plastic wrapper enters Slot 1 and will stay trapped above the 8mm SS304 sieve on Days 6–7.'
          : null,
        recordedAt: nowIso,
      });
    }
  );

  // ---------------- ACTUATORS & INTERLOCKS ----------------
  router.post(
    '/units/:unitId/actuators',
    authenticate,
    requireRole('operator', 'society_admin', 'platform_admin'),
    (req, res) => {
      const unitId = String(req.params.unitId);
      const unit = db.prepare('SELECT * FROM units WHERE id = ?').get(unitId) as UnitRow | undefined;
      if (!unit) {
        res.status(404).json({ error: 'Unit not found' });
        return;
      }
      if (!assertSocietyScope(req, res, unit.society_id)) return;

      const schema = z.object({
        slotNumber: z.number().int().min(1).max(7),
        type: z.enum(['STIR', 'WATER_SPRAY', 'DRY_LEAF_DOSE', 'NEEM_MIST', 'SWEEP_REJECTS']),
        durationSec: z.number().min(1).max(600).optional().default(20),
        amount: z.number().min(1).max(2000).optional(),
        simulatedMotorCurrentA: z.number().min(0).max(20).optional(),
      });

      const parsed = schema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: 'Invalid actuator command', details: parsed.error.flatten() });
        return;
      }
      const d = parsed.data;
      const slot = db
        .prepare('SELECT * FROM slots WHERE unit_id = ? AND slot_number = ?')
        .get(unitId, d.slotNumber) as SlotRow | undefined;
      if (!slot) {
        res.status(404).json({ error: 'Slot not found' });
        return;
      }

      const nowIso = new Date().toISOString();

      // Special operator sweep of Day 6-7 sieve rejects into Front Dry Bay
      if (d.type === 'SWEEP_REJECTS') {
        if (unit.door_open === 0) {
          // Operator opens top hatch or sweeps trapped plastic into Dry Bay
        }
        const sweptKg = slot.trapped_rejects_kg;
        db.prepare('UPDATE units SET dry_bay_weight_kg = ROUND(dry_bay_weight_kg + ?, 2) WHERE id = ?').run(
          sweptKg,
          unitId
        );
        db.prepare("UPDATE slots SET trapped_rejects_kg = 0, trapped_rejects_desc = NULL WHERE id = ?").run(slot.id);
        db.prepare("UPDATE alerts SET resolved = 1 WHERE unit_id = ? AND slot_number = ? AND code = 'SIEVE_SWEEP_DUE'").run(
          unitId,
          d.slotNumber
        );
        db.prepare(`
          INSERT INTO processing_events (unit_id, slot_number, batch_id, event_type, actor_name, actor_role, status, details_json, source, created_at)
          VALUES (?, ?, ?, 'SIEVE_REJECTS_SWEPT', ?, ?, 'EXECUTED', ?, 'simulated', ?)
        `).run(unitId, d.slotNumber, slot.active_batch_id, req.user!.name, req.user!.role, JSON.stringify({ sweptKg }), nowIso);
        twinEvents.emit(`unit:${unitId}`, { type: 'actuator', unitId });
        res.json({ status: 'EXECUTED', reason: `Swept ${sweptKg.toFixed(2)} kg trapped rejects into Front Dry Waste Bay.` });
        return;
      }

      const settings = db.prepare('SELECT * FROM settings WHERE society_id = ?').get(unit.society_id) as unknown as SettingsRow;

      const lastRunRow = db
        .prepare(
          "SELECT created_at FROM processing_events WHERE unit_id = ? AND slot_number = ? AND event_type = ? AND status = 'EXECUTED' ORDER BY id DESC LIMIT 1"
        )
        .get(unitId, d.slotNumber, d.type) as { created_at: string } | undefined;

      const since24hIso = new Date(Date.now() - 24 * 3600 * 1000).toISOString();
      const waterEvents = db
        .prepare(
          "SELECT details_json FROM processing_events WHERE unit_id = ? AND event_type = 'WATER_SPRAY' AND status = 'EXECUTED' AND created_at >= ?"
        )
        .all(unitId, since24hIso) as Array<{ details_json: string }>;

      const waterUsedLast24hMl = waterEvents.reduce((acc, ev) => {
        try {
          const parsedDetails = JSON.parse(ev.details_json) as { amountMl?: number };
          return acc + (parsedDetails.amountMl ?? 0);
        } catch {
          return acc;
        }
      }, 0);

      const evaluation = evaluateActuatorCommand(
        {
          type: d.type as ActuatorType,
          durationSec: d.durationSec,
          amount: d.amount,
          simulatedMotorCurrentA: d.simulatedMotorCurrentA,
        },
        {
          unit,
          slot,
          settings,
          lastRunAtIso: lastRunRow?.created_at ?? null,
          waterUsedLast24hMl,
        }
      );

      if (!evaluation.allowed) {
        db.prepare(`
          INSERT INTO processing_events (unit_id, slot_number, batch_id, event_type, actor_name, actor_role, status, details_json, source, created_at)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        `).run(
          unitId,
          d.slotNumber,
          slot.active_batch_id,
          d.type,
          req.user!.name,
          req.user!.role,
          evaluation.status,
          JSON.stringify({ interlockCode: evaluation.interlockCode, reason: evaluation.reason }),
          slot.source,
          nowIso
        );

        if (evaluation.status === 'AUTO_REVERSED') {
          db.prepare(`
            INSERT INTO alerts (unit_id, slot_number, batch_id, severity, code, title, reason, recommendation, supporting_data_json, resolved, created_at)
            VALUES (?, ?, ?, 'critical', 'MOTOR_OVERCURRENT', ?, ?, ?, ?, 0, ?)
          `).run(
            unitId,
            d.slotNumber,
            slot.active_batch_id,
            `Motor Auto-Reversed on Slot ${d.slotNumber}`,
            evaluation.reason,
            'Open service door, inspect paddles for hard shell/obstruction, then clear fault.',
            JSON.stringify({ thresholdA: settings.motor_overcurrent_amps }),
            nowIso
          );
        }

        twinEvents.emit(`unit:${unitId}`, { type: 'interlock', unitId });
        res.status(409).json(evaluation);
        return;
      }

      // Execute safe actuator + automatic moisture recheck
      const beforeMoisture = slot.moisture_pct;
      let afterMoisture = beforeMoisture;
      let afterTemp = slot.temp_c;
      const details: Record<string, unknown> = { durationSec: d.durationSec };

      if (d.type === 'WATER_SPRAY') {
        const ml = d.amount ?? 150;
        afterMoisture = Number(Math.min(72, beforeMoisture + ml * 0.065).toFixed(1));
        details.amountMl = ml;
        db.prepare('UPDATE units SET water_tank_pct = MAX(0, ROUND(water_tank_pct - ?, 1)) WHERE id = ?').run(
          ml * 0.015,
          unitId
        );
        db.prepare("UPDATE slots SET moisture_pct = ?, fault_code = CASE WHEN ? >= 40 THEN 'NONE' ELSE fault_code END WHERE id = ?").run(
          afterMoisture,
          afterMoisture,
          slot.id
        );
        if (afterMoisture >= 40) {
          db.prepare("UPDATE alerts SET resolved = 1 WHERE unit_id = ? AND slot_number = ? AND code = 'TOO_DRY'").run(
            unitId,
            d.slotNumber
          );
        }
      } else if (d.type === 'DRY_LEAF_DOSE') {
        const grams = d.amount ?? 250;
        afterMoisture = Number(Math.max(42, beforeMoisture - grams * 0.045).toFixed(1));
        details.amountGrams = grams;
        db.prepare('UPDATE units SET dry_leaf_hopper_pct = MAX(0, ROUND(dry_leaf_hopper_pct - ?, 1)) WHERE id = ?').run(
          grams * 0.012,
          unitId
        );
        db.prepare("UPDATE slots SET moisture_pct = ?, fault_code = CASE WHEN ? <= 65 THEN 'NONE' ELSE fault_code END WHERE id = ?").run(
          afterMoisture,
          afterMoisture,
          slot.id
        );
        if (afterMoisture <= 65) {
          db.prepare("UPDATE alerts SET resolved = 1 WHERE unit_id = ? AND slot_number = ? AND code = 'TOO_WET'").run(
            unitId,
            d.slotNumber
          );
        }
      } else if (d.type === 'STIR') {
        afterTemp = Number((slot.temp_c > 68 ? slot.temp_c - 3.5 : slot.temp_c + 0.6).toFixed(1));
        afterMoisture = Number((beforeMoisture - 0.8).toFixed(1));
        db.prepare("UPDATE slots SET temp_c = ?, moisture_pct = ?, fault_code = CASE WHEN ? <= 68 AND fault_code = 'OVERHEATING' THEN 'NONE' ELSE fault_code END WHERE id = ?").run(
          afterTemp,
          afterMoisture,
          afterTemp,
          slot.id
        );
        if (afterTemp <= 68) {
          db.prepare("UPDATE alerts SET resolved = 1 WHERE unit_id = ? AND slot_number = ? AND code = 'OVERHEATING'").run(
            unitId,
            d.slotNumber
          );
        }
      } else if (d.type === 'NEEM_MIST') {
        db.prepare('UPDATE units SET neem_tank_pct = MAX(0, ROUND(neem_tank_pct - 1.5, 1)) WHERE id = ?').run(unitId);
        details.repellent = 'Natural Neem & Citronella Mist';
      }

      db.prepare(`
        INSERT INTO processing_events (unit_id, slot_number, batch_id, event_type, actor_name, actor_role, status, details_json, source, created_at)
        VALUES (?, ?, ?, ?, ?, ?, 'EXECUTED', ?, ?, ?)
      `).run(
        unitId,
        d.slotNumber,
        slot.active_batch_id,
        d.type,
        req.user!.name,
        req.user!.role,
        JSON.stringify(details),
        slot.source,
        nowIso
      );

      // Mandatory moisture recheck after correction
      if (d.type === 'WATER_SPRAY' || d.type === 'DRY_LEAF_DOSE' || d.type === 'STIR') {
        const recheckIso = new Date(Date.now() + 500).toISOString();
        db.prepare(`
          INSERT INTO processing_events (unit_id, slot_number, batch_id, event_type, actor_name, actor_role, status, details_json, source, created_at)
          VALUES (?, ?, ?, 'MOISTURE_RECHECK', 'Sensor Loop', 'system', 'EXECUTED', ?, ?, ?)
        `).run(
          unitId,
          d.slotNumber,
          slot.active_batch_id,
          JSON.stringify({
            triggerAction: d.type,
            beforeMoisturePct: beforeMoisture,
            afterMoisturePct: afterMoisture,
            status: afterMoisture >= 42 && afterMoisture <= 65 ? 'Optimal 42-65%' : 'Follow-up monitoring',
          }),
          slot.source,
          recheckIso
        );
      }

      twinEvents.emit(`unit:${unitId}`, { type: 'actuator', unitId, slotNumber: d.slotNumber });
      res.json({
        ...evaluation,
        beforeMoisturePct: beforeMoisture,
        afterMoisturePct: afterMoisture,
        afterTempC: afterTemp,
      });
    }
  );

  router.post(
    '/units/:unitId/door',
    authenticate,
    requireRole('operator', 'society_admin', 'platform_admin'),
    (req, res) => {
      const unitId = String(req.params.unitId);
      const unit = db.prepare('SELECT * FROM units WHERE id = ?').get(unitId) as UnitRow | undefined;
      if (!unit) {
        res.status(404).json({ error: 'Unit not found' });
        return;
      }
      if (!assertSocietyScope(req, res, unit.society_id)) return;
      const result = injectFault(db, unitId, 1, 'DOOR_OPEN', req.user!.name);
      res.json(result);
    }
  );

  router.post(
    '/units/:unitId/shift',
    authenticate,
    requireRole('operator', 'society_admin', 'platform_admin'),
    (req, res) => {
      const unitId = String(req.params.unitId);
      const unit = db.prepare('SELECT * FROM units WHERE id = ?').get(unitId) as UnitRow | undefined;
      if (!unit) {
        res.status(404).json({ error: 'Unit not found' });
        return;
      }
      if (!assertSocietyScope(req, res, unit.society_id)) return;
      const result = performDailyShift(db, unitId, req.user!.name);
      res.json(result);
    }
  );

  // ---------------- REAL DEVICE INGESTION (ESP32) ----------------
  router.post('/readings', (req, res) => {
    const deviceKey = req.header('X-Device-Key');
    if (!deviceKey) {
      res.status(401).json({ error: 'Missing X-Device-Key header' });
      return;
    }

    const unit = db.prepare('SELECT * FROM units WHERE device_key = ?').get(deviceKey) as UnitRow | undefined;
    if (!unit) {
      res.status(401).json({ error: 'Invalid X-Device-Key' });
      return;
    }

    const schema = z.object({
      slot_number: z.number().int().min(1).max(7),
      temperature_c: z.number().min(-150).max(150),
      moisture_pct: z.number().min(-10).max(120),
      weight_kg: z.number().min(0).max(50).optional(),
      motor_current_a: z.number().min(0).max(25).optional(),
      door_open: z.boolean().optional(),
      recorded_at: z.string().datetime().optional(),
    });

    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid ESP32 reading payload', details: parsed.error.flatten() });
      return;
    }

    const d = parsed.data;
    const recordedAt = d.recorded_at ?? new Date().toISOString();
    const overrideUntil = new Date(Date.now() + 10 * 60 * 1000).toISOString();

    const slot = db
      .prepare('SELECT * FROM slots WHERE unit_id = ? AND slot_number = ?')
      .get(unit.id, d.slot_number) as SlotRow | undefined;
    if (!slot) {
      res.status(404).json({ error: 'Slot not found on unit' });
      return;
    }

    const faultCode: FaultCode =
      d.temperature_c <= -50 || d.temperature_c > 110 || d.moisture_pct < 0 || d.moisture_pct > 100
        ? 'SENSOR_FAULT'
        : d.motor_current_a && d.motor_current_a > 4.5
        ? 'MOTOR_JAM'
        : 'NONE';

    const newWeight = d.weight_kg ?? slot.upper_weight_kg;
    const newCurrent = d.motor_current_a ?? slot.motor_current_a;

    if (typeof d.door_open === 'boolean') {
      db.prepare('UPDATE units SET door_open = ?, last_heartbeat_at = ? WHERE id = ?').run(
        d.door_open ? 1 : 0,
        recordedAt,
        unit.id
      );
    } else {
      db.prepare('UPDATE units SET last_heartbeat_at = ? WHERE id = ?').run(recordedAt, unit.id);
    }

    db.prepare(`
      UPDATE slots
      SET temp_c = ?, moisture_pct = ?, upper_weight_kg = ?, motor_current_a = ?,
          source = 'real_device', real_override_until = ?, last_reading_at = ?, fault_code = ?
      WHERE id = ?
    `).run(d.temperature_c, d.moisture_pct, newWeight, newCurrent, overrideUntil, recordedAt, faultCode, slot.id);

    db.prepare(`
      INSERT INTO sensor_readings (unit_id, slot_number, batch_id, temp_c, moisture_pct, weight_kg, motor_current_a, source, recorded_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, 'real_device', ?)
    `).run(unit.id, d.slot_number, slot.active_batch_id, d.temperature_c, d.moisture_pct, newWeight, newCurrent, recordedAt);

    if (slot.active_batch_id && faultCode !== 'SENSOR_FAULT') {
      db.prepare("UPDATE batches SET peak_temp_c = MAX(peak_temp_c, ?), data_source = 'real_device' WHERE id = ?").run(
        d.temperature_c,
        slot.active_batch_id
      );
    }

    db.prepare(`
      INSERT INTO processing_events (unit_id, slot_number, batch_id, event_type, actor_name, actor_role, status, details_json, source, created_at)
      VALUES (?, ?, ?, 'REAL_DEVICE_TELEMETRY', 'ESP32-S3 Edge Node', 'device', 'EXECUTED', ?, 'real_device', ?)
    `).run(
      unit.id,
      d.slot_number,
      slot.active_batch_id,
      JSON.stringify({
        temperatureC: d.temperature_c,
        moisturePct: d.moisture_pct,
        weightKg: newWeight,
        simulatorPausedUntil: overrideUntil,
      }),
      recordedAt
    );

    const updatedUnit = db.prepare('SELECT * FROM units WHERE id = ?').get(unit.id) as unknown as UnitRow;
    const updatedSlot = db.prepare('SELECT * FROM slots WHERE id = ?').get(slot.id) as unknown as SlotRow;
    const anomalies = defaultAiEngine.detectAnomalies({ unit: updatedUnit, slot: updatedSlot });

    for (const a of anomalies) {
      db.prepare(`
        INSERT INTO alerts (unit_id, slot_number, batch_id, severity, code, title, reason, recommendation, supporting_data_json, resolved, created_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?)
      `).run(
        unit.id,
        d.slot_number,
        slot.active_batch_id,
        a.severity,
        a.code,
        a.title,
        a.reason,
        a.recommendation,
        JSON.stringify(a.supportingData),
        recordedAt
      );
    }

    twinEvents.emit(`unit:${unit.id}`, { type: 'real_reading', unitId: unit.id, slotNumber: d.slot_number });

    res.status(201).json({
      accepted: true,
      unitId: unit.id,
      slotNumber: d.slot_number,
      source: 'real_device',
      simulatorPausedForSlotUntil: overrideUntil,
      anomalies,
    });
  });

  router.get(
    '/readings',
    authenticate,
    requireRole('operator', 'society_admin', 'platform_admin'),
    (req, res) => {
      const unitId = typeof req.query.unitId === 'string' ? req.query.unitId : undefined;
    const slotNumber = typeof req.query.slotNumber === 'string' ? Number(req.query.slotNumber) : undefined;
    const batchId = typeof req.query.batchId === 'string' ? req.query.batchId : undefined;

    let sql = 'SELECT r.*, u.society_id FROM sensor_readings r JOIN units u ON u.id = r.unit_id WHERE 1=1';
    const params: Array<string | number> = [];

    if (req.user!.role !== 'platform_admin') {
      sql += ' AND u.society_id = ?';
      params.push(req.user!.societyId ?? '');
    }
    if (unitId) {
      sql += ' AND r.unit_id = ?';
      params.push(unitId);
    }
    if (slotNumber) {
      sql += ' AND r.slot_number = ?';
      params.push(slotNumber);
    }
    if (batchId) {
      sql += ' AND r.batch_id = ?';
      params.push(batchId);
    }
    sql += ' ORDER BY r.recorded_at DESC LIMIT 100';

    const readings = db.prepare(sql).all(...params);
    res.json({ readings });
  });

  // ---------------- BATCHES & HARVEST LOCK ----------------
  router.get(
    '/batches',
    authenticate,
    requireRole('resident', 'operator', 'society_admin', 'platform_admin'),
    (req, res) => {
    const societyFilter =
      req.user!.role === 'platform_admin'
        ? (typeof req.query.societyId === 'string' ? req.query.societyId : null)
        : req.user!.societyId;

    const batches = societyFilter
      ? (db.prepare('SELECT * FROM batches WHERE society_id = ? ORDER BY created_at DESC').all(societyFilter) as unknown as BatchRow[])
      : (db.prepare('SELECT * FROM batches ORDER BY created_at DESC').all() as unknown as BatchRow[]);

    const enriched = batches.map((b) => {
      const settings = db.prepare('SELECT * FROM settings WHERE society_id = ?').get(b.society_id) as unknown as SettingsRow;
      const drawer = b.drawer_id
        ? (db.prepare('SELECT * FROM drawers WHERE id = ?').get(b.drawer_id) as DrawerRow | undefined)
        : undefined;
      const slot = b.slot_number
        ? (db.prepare('SELECT * FROM slots WHERE unit_id = ? AND slot_number = ?').get(b.unit_id, b.slot_number) as SlotRow | undefined)
        : undefined;

      const curTemp = slot?.temp_c ?? Math.max(29.5, 42 - b.age_days * 0.45);
      const curMoist = slot?.moisture_pct ?? 45;
      const maturityEstimate = defaultAiEngine.estimateMaturity({
        batch: b,
        currentTempC: curTemp,
        currentMoisturePct: curMoist,
        stirEventsCount: 4,
      });

      const harvestLock = drawer ? evaluateHarvestLock(drawer, b, maturityEstimate.scorePct, settings) : null;

      return {
        ...b,
        operatorApproved: b.operator_approved === 1,
        maturityEstimate,
        harvestLock,
        drawer: drawer ?? null,
      };
    });

    res.json({ batches: enriched });
  });

  router.get(
    '/batches/:batchId',
    authenticate,
    requireRole('resident', 'operator', 'society_admin', 'platform_admin'),
    (req, res) => {
    const batch = db.prepare('SELECT * FROM batches WHERE id = ?').get(String(req.params.batchId)) as BatchRow | undefined;
    if (!batch) {
      res.status(404).json({ error: 'Batch not found' });
      return;
    }
    if (!assertSocietyScope(req, res, batch.society_id)) return;

    const settings = db.prepare('SELECT * FROM settings WHERE society_id = ?').get(batch.society_id) as unknown as SettingsRow;
    const society = db.prepare('SELECT * FROM societies WHERE id = ?').get(batch.society_id) as unknown as SocietyRow;
    const drawer = batch.drawer_id
      ? (db.prepare('SELECT * FROM drawers WHERE id = ?').get(batch.drawer_id) as DrawerRow | undefined)
      : undefined;
    const slot = batch.slot_number
      ? (db.prepare('SELECT * FROM slots WHERE unit_id = ? AND slot_number = ?').get(batch.unit_id, batch.slot_number) as SlotRow | undefined)
      : undefined;

    const readings = db
      .prepare('SELECT * FROM sensor_readings WHERE batch_id = ? ORDER BY recorded_at ASC')
      .all(batch.id);
    const events = db
      .prepare('SELECT * FROM processing_events WHERE batch_id = ? ORDER BY id DESC')
      .all(batch.id);
    const intakes = db
      .prepare('SELECT * FROM intake_logs WHERE batch_id = ? ORDER BY id DESC')
      .all(batch.id);

    const curTemp = slot?.temp_c ?? Math.max(29.5, 42 - batch.age_days * 0.45);
    const curMoist = slot?.moisture_pct ?? 45;
    const maturityEstimate = defaultAiEngine.estimateMaturity({
      batch,
      currentTempC: curTemp,
      currentMoisturePct: curMoist,
      stirEventsCount: 4,
    });
    const outputPrediction = defaultAiEngine.predictCompostOutput(batch.starting_weight_kg, settings);
    const harvestLock = drawer ? evaluateHarvestLock(drawer, batch, maturityEstimate.scorePct, settings) : null;

    res.json({
      batch: {
        ...batch,
        operatorApproved: batch.operator_approved === 1,
        inspection: batch.inspection_json ? JSON.parse(batch.inspection_json) : null,
      },
      society,
      drawer: drawer ?? null,
      maturityEstimate,
      outputPrediction,
      harvestLock,
      readings,
      events,
      intakes,
    });
  });

  // Public QR Batch Page endpoint (no auth required)
  router.get('/public/batches/:batchId', (req, res) => {
    const batch = db.prepare('SELECT * FROM batches WHERE id = ?').get(String(req.params.batchId)) as BatchRow | undefined;
    if (!batch) {
      res.status(404).json({ error: 'Batch not found' });
      return;
    }
    const society = db.prepare('SELECT id, name, city FROM societies WHERE id = ?').get(batch.society_id);
    const readings = db
      .prepare('SELECT temp_c, moisture_pct, weight_kg, source, recorded_at FROM sensor_readings WHERE batch_id = ? ORDER BY recorded_at ASC')
      .all(batch.id);
    const events = db
      .prepare('SELECT event_type, actor_name, status, details_json, source, created_at FROM processing_events WHERE batch_id = ? ORDER BY id DESC LIMIT 20')
      .all(batch.id);

    const maturityEstimate = defaultAiEngine.estimateMaturity({
      batch,
      currentTempC: 31,
      currentMoisturePct: 45,
      stirEventsCount: 4,
    });

    res.json({
      batch: {
        id: batch.id,
        stage: batch.stage,
        wasteType: batch.waste_type,
        sourceLabel: batch.source_label,
        startingWeightKg: batch.starting_weight_kg,
        predictedOutputKg: batch.predicted_output_kg,
        measuredFinalWeightKg: batch.measured_final_weight_kg,
        ageDays: batch.age_days,
        peakTempC: batch.peak_temp_c,
        createdAt: batch.created_at,
        curingStartedAt: batch.curing_started_at,
        readyAt: batch.ready_at,
        harvestedAt: batch.harvested_at,
        inspectionStatus: batch.inspection_status,
        inspection: batch.inspection_json ? JSON.parse(batch.inspection_json) : null,
        operatorApproved: batch.operator_approved === 1,
        approvedBy: batch.approved_by,
        approvedAt: batch.approved_at,
        dataSource: batch.data_source,
      },
      society,
      maturityEstimate,
      readings,
      events,
    });
  });

  router.post(
    '/batches/:batchId/inspect',
    authenticate,
    requireRole('operator', 'society_admin', 'platform_admin'),
    (req, res) => {
      const batch = db.prepare('SELECT * FROM batches WHERE id = ?').get(String(req.params.batchId)) as BatchRow | undefined;
      if (!batch) {
        res.status(404).json({ error: 'Batch not found' });
        return;
      }
      if (!assertSocietyScope(req, res, batch.society_id)) return;

      const schema = z.object({
        passed: z.boolean(),
        color: z.string().min(1),
        odor: z.string().min(1),
        texture: z.string().min(1),
        moistureFeel: z.string().min(1),
        notes: z.string().optional().default(''),
      });
      const parsed = schema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: 'Invalid inspection form', details: parsed.error.flatten() });
        return;
      }
      const nowIso = new Date().toISOString();
      const status = parsed.data.passed ? 'PASSED' : 'FAILED';
      const inspectionRecord = {
        ...parsed.data,
        inspectedBy: req.user!.name,
        inspectedAt: nowIso,
      };

      db.prepare('UPDATE batches SET inspection_status = ?, inspection_json = ? WHERE id = ?').run(
        status,
        JSON.stringify(inspectionRecord),
        batch.id
      );

      db.prepare(`
        INSERT INTO processing_events (unit_id, slot_number, batch_id, event_type, actor_name, actor_role, status, details_json, source, created_at)
        VALUES (?, NULL, ?, 'QUALITY_INSPECTION', ?, ?, 'EXECUTED', ?, ?, ?)
      `).run(batch.unit_id, batch.id, req.user!.name, req.user!.role, JSON.stringify({ status, ...parsed.data }), batch.data_source, nowIso);

      twinEvents.emit(`unit:${batch.unit_id}`, { type: 'batch_update', batchId: batch.id });
      res.json({ batchId: batch.id, inspectionStatus: status, inspection: inspectionRecord });
    }
  );

  router.post(
    '/batches/:batchId/approve-harvest',
    authenticate,
    requireRole('operator', 'society_admin', 'platform_admin'),
    (req, res) => {
      const batch = db.prepare('SELECT * FROM batches WHERE id = ?').get(String(req.params.batchId)) as BatchRow | undefined;
      if (!batch) {
        res.status(404).json({ error: 'Batch not found' });
        return;
      }
      if (!assertSocietyScope(req, res, batch.society_id)) return;

      if (batch.inspection_status !== 'PASSED') {
        res.status(400).json({ error: 'Cannot approve harvest before physical quality inspection passes.' });
        return;
      }

      const settings = db.prepare('SELECT * FROM settings WHERE society_id = ?').get(batch.society_id) as unknown as SettingsRow;
      const drawer = batch.drawer_id
        ? (db.prepare('SELECT * FROM drawers WHERE id = ?').get(batch.drawer_id) as DrawerRow | undefined)
        : undefined;
      const maturity = defaultAiEngine.estimateMaturity({
        batch,
        currentTempC: 31,
        currentMoisturePct: 45,
        stirEventsCount: 4,
      });

      if (batch.age_days < settings.min_harvest_age_days || maturity.scorePct < settings.min_harvest_maturity_pct) {
        res.status(400).json({
          error: `Age-gated harvest lock: batch is ${batch.age_days}d old and ${maturity.scorePct}% maturity estimate (requires >=${settings.min_harvest_age_days}d and >=${settings.min_harvest_maturity_pct}%).`,
        });
        return;
      }
      if (drawer && drawer.fill_pct < settings.prelock_fill_pct) {
        res.status(400).json({
          error: `Age-gated harvest lock: drawer is ${drawer.fill_pct}% full (requires >=${settings.prelock_fill_pct}% fullness).`,
        });
        return;
      }

      const nowIso = new Date().toISOString();
      db.prepare('UPDATE batches SET operator_approved = 1, approved_by = ?, approved_at = ? WHERE id = ?').run(
        req.user!.name,
        nowIso,
        batch.id
      );
      if (drawer) {
        db.prepare('UPDATE drawers SET unlocked = 1 WHERE id = ?').run(drawer.id);
      }

      db.prepare(`
        INSERT INTO processing_events (unit_id, slot_number, batch_id, event_type, actor_name, actor_role, status, details_json, source, created_at)
        VALUES (?, NULL, ?, 'OPERATOR_HARVEST_APPROVAL', ?, ?, 'EXECUTED', ?, ?, ?)
      `).run(batch.unit_id, batch.id, req.user!.name, req.user!.role, JSON.stringify({ drawerUnlocked: drawer?.drawer_code ?? null }), batch.data_source, nowIso);

      twinEvents.emit(`unit:${batch.unit_id}`, { type: 'batch_update', batchId: batch.id });
      res.json({ approved: true, approvedBy: req.user!.name, approvedAt: nowIso, drawerUnlocked: true });
    }
  );

  router.post(
    '/batches/:batchId/harvest',
    authenticate,
    requireRole('operator', 'society_admin', 'platform_admin'),
    (req, res) => {
      const batch = db.prepare('SELECT * FROM batches WHERE id = ?').get(String(req.params.batchId)) as BatchRow | undefined;
      if (!batch) {
        res.status(404).json({ error: 'Batch not found' });
        return;
      }
      if (!assertSocietyScope(req, res, batch.society_id)) return;
      if (batch.stage === 'Harvested') {
        res.status(400).json({ error: 'Batch already harvested.' });
        return;
      }

      const schema = z.object({ measuredWeightKg: z.number().min(0.5).max(100) });
      const parsed = schema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: 'Provide measured HX711 harvest weight (kg).' });
        return;
      }

      const settings = db.prepare('SELECT * FROM settings WHERE society_id = ?').get(batch.society_id) as unknown as SettingsRow;
      const drawer = batch.drawer_id
        ? (db.prepare('SELECT * FROM drawers WHERE id = ?').get(batch.drawer_id) as DrawerRow | undefined)
        : undefined;
      const maturity = defaultAiEngine.estimateMaturity({
        batch,
        currentTempC: 31,
        currentMoisturePct: 45,
        stirEventsCount: 4,
      });

      if (!drawer) {
        res.status(400).json({ error: 'Batch is still in Upper Active Tray; must cure in Lower Drawer before harvest.' });
        return;
      }

      const lock = evaluateHarvestLock(drawer, batch, maturity.scorePct, settings);
      if (!lock.unlocked) {
        res.status(403).json({
          error: 'Harvest blocked by Age-Gated Fullness Lock.',
          blockingReasons: lock.blockingReasons,
          harvestLock: lock,
        });
        return;
      }

      const nowIso = new Date().toISOString();
      const measuredKg = Number(parsed.data.measuredWeightKg.toFixed(2));
      db.prepare("UPDATE batches SET stage = 'Harvested', measured_final_weight_kg = ?, harvested_at = ? WHERE id = ?").run(
        measuredKg,
        nowIso,
        batch.id
      );

      // Reset curing drawer after harvest
      db.prepare('UPDATE drawers SET current_weight_kg = 0, fill_pct = 0, pre_locked = 0, post_drop_curing_days = 0, batch_id = NULL, unlocked = 0 WHERE id = ?').run(
        drawer.id
      );

      // Create Inventory Lot
      const lotId = `LOT-${batch.id.slice(-6)}`;
      db.prepare(`
        INSERT INTO inventory_lots (id, society_id, batch_id, total_kg, available_kg, reused_kg, sold_kg, package_size_kg, quality_grade, created_at)
        VALUES (?, ?, ?, ?, ?, 0, 0, 1.0, ?, ?)
      `).run(
        lotId,
        batch.society_id,
        batch.id,
        measuredKg,
        measuredKg,
        `Grade A — Thermophilic ${batch.peak_temp_c.toFixed(1)}°C, ${batch.age_days}d Cured`,
        nowIso
      );

      db.prepare("UPDATE alerts SET resolved = 1 WHERE batch_id = ?").run(batch.id);
      db.prepare(`
        INSERT INTO processing_events (unit_id, slot_number, batch_id, event_type, actor_name, actor_role, status, details_json, source, created_at)
        VALUES (?, NULL, ?, 'HARVEST_COMPLETED', ?, ?, 'EXECUTED', ?, ?, ?)
      `).run(
        batch.unit_id,
        batch.id,
        req.user!.name,
        req.user!.role,
        JSON.stringify({ hx711MeasuredKg: measuredKg, inventoryLotId: lotId }),
        batch.data_source,
        nowIso
      );

      twinEvents.emit(`unit:${batch.unit_id}`, { type: 'harvest', batchId: batch.id });
      res.status(201).json({ harvested: true, batchId: batch.id, measuredKg, inventoryLotId: lotId });
    }
  );

  // ---------------- INVENTORY, REUSE & MARKETPLACE ----------------
  router.get(
    '/inventory',
    authenticate,
    requireRole('operator', 'society_admin', 'platform_admin'),
    (req, res) => {
      const societyFilter = req.user!.role === 'platform_admin' ? null : req.user!.societyId;
    const lots = societyFilter
      ? db
          .prepare(
            'SELECT l.*, b.age_days, b.peak_temp_c, b.inspection_status, b.operator_approved FROM inventory_lots l JOIN batches b ON b.id = l.batch_id WHERE l.society_id = ? ORDER BY l.created_at DESC'
          )
          .all(societyFilter)
      : db
          .prepare(
            'SELECT l.*, b.age_days, b.peak_temp_c, b.inspection_status, b.operator_approved FROM inventory_lots l JOIN batches b ON b.id = l.batch_id ORDER BY l.created_at DESC'
          )
          .all();

    const reuseLogs = societyFilter
      ? db.prepare('SELECT * FROM reuse_logs WHERE society_id = ? ORDER BY id DESC LIMIT 20').all(societyFilter)
      : db.prepare('SELECT * FROM reuse_logs ORDER BY id DESC LIMIT 20').all();

    res.json({ lots, reuseLogs });
  });

  router.post(
    '/inventory/reuse',
    authenticate,
    requireRole('operator', 'society_admin', 'platform_admin'),
    (req, res) => {
      const schema = z.object({
        inventoryLotId: z.string().min(1),
        quantityKg: z.number().min(0.5).max(50),
        purpose: z.string().min(2),
      });
      const parsed = schema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: 'Invalid reuse payload' });
        return;
      }

      const lot = db.prepare('SELECT * FROM inventory_lots WHERE id = ?').get(parsed.data.inventoryLotId) as
        | { id: string; society_id: string; batch_id: string; available_kg: number }
        | undefined;
      if (!lot) {
        res.status(404).json({ error: 'Inventory lot not found' });
        return;
      }
      if (!assertSocietyScope(req, res, lot.society_id)) return;
      if (parsed.data.quantityKg > lot.available_kg) {
        res.status(400).json({ error: `Only ${lot.available_kg} kg available in this lot.` });
        return;
      }

      const nowIso = new Date().toISOString();
      db.prepare('UPDATE inventory_lots SET available_kg = ROUND(available_kg - ?, 2), reused_kg = ROUND(reused_kg + ?, 2) WHERE id = ?').run(
        parsed.data.quantityKg,
        parsed.data.quantityKg,
        lot.id
      );
      db.prepare(
        'INSERT INTO reuse_logs (society_id, inventory_lot_id, batch_id, quantity_kg, purpose, recorded_by, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)'
      ).run(lot.society_id, lot.id, lot.batch_id, parsed.data.quantityKg, parsed.data.purpose, req.user!.name, nowIso);

      res.status(201).json({ recorded: true, batchId: lot.batch_id, quantityKg: parsed.data.quantityKg });
    }
  );

  router.get(
    '/marketplace/listings',
    authenticate,
    requireRole('buyer', 'operator', 'society_admin', 'platform_admin'),
    (_req, res) => {
    const listings = db
      .prepare(`
        SELECT m.*, s.name as society_name, s.city as society_city,
               b.age_days, b.peak_temp_c, b.inspection_status, b.operator_approved, b.data_source
        FROM marketplace_listings m
        JOIN societies s ON s.id = m.society_id
        JOIN batches b ON b.id = m.batch_id
        WHERE b.inspection_status = 'PASSED' AND b.operator_approved = 1 AND b.stage = 'Harvested'
        ORDER BY m.created_at DESC
      `)
      .all();
    res.json({ listings });
  });

  router.post(
    '/marketplace/listings',
    authenticate,
    requireRole('society_admin', 'operator', 'platform_admin'),
    (req, res) => {
      const schema = z.object({
        inventoryLotId: z.string().min(1),
        title: z.string().min(3),
        quantityKg: z.number().min(0.5).max(100),
        pricePerKg: z.number().min(5).max(200),
      });
      const parsed = schema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: 'Invalid listing payload' });
        return;
      }

      const lot = db.prepare('SELECT * FROM inventory_lots WHERE id = ?').get(parsed.data.inventoryLotId) as
        | { id: string; society_id: string; batch_id: string; available_kg: number }
        | undefined;
      if (!lot) {
        res.status(404).json({ error: 'Inventory lot not found' });
        return;
      }
      if (!assertSocietyScope(req, res, lot.society_id)) return;

      const batch = db.prepare('SELECT * FROM batches WHERE id = ?').get(lot.batch_id) as BatchRow | undefined;
      if (!batch || batch.stage !== 'Harvested' || batch.inspection_status !== 'PASSED' || batch.operator_approved !== 1) {
        res.status(403).json({
          error: 'Only Harvested, Quality-Inspected, and Operator-Approved batches can be listed on the marketplace.',
        });
        return;
      }
      if (parsed.data.quantityKg > lot.available_kg) {
        res.status(400).json({ error: `Requested ${parsed.data.quantityKg} kg exceeds available lot (${lot.available_kg} kg).` });
        return;
      }

      const buyers = db.prepare("SELECT id, name, location FROM users WHERE role = 'buyer'").all() as Array<{
        id: string;
        name: string;
        location: string | null;
      }>;
      const rec = defaultAiEngine.recommendBuyersAndPrice({
        availableKg: parsed.data.quantityKg,
        maturityEstimatePct: 95,
        peakTempC: batch.peak_temp_c,
        buyers,
      });

      const id = `LST-${Date.now().toString().slice(-6)}`;
      const nowIso = new Date().toISOString();
      db.prepare(`
        INSERT INTO marketplace_listings (id, society_id, inventory_lot_id, batch_id, title, available_kg, price_per_kg, indicative_price_per_kg, status, created_by, created_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'ACTIVE', ?, ?)
      `).run(
        id,
        lot.society_id,
        lot.id,
        lot.batch_id,
        parsed.data.title,
        parsed.data.quantityKg,
        parsed.data.pricePerKg,
        rec.indicativePricePerKg,
        req.user!.name,
        nowIso
      );

      res.status(201).json({ id, indicativePricePerKg: rec.indicativePricePerKg, priceRationale: rec.priceRationale });
    }
  );

  router.get(
    '/marketplace/recommendations',
    authenticate,
    requireRole('society_admin', 'operator', 'platform_admin'),
    (req, res) => {
      const lotId = typeof req.query.lotId === 'string' ? req.query.lotId : '';
      const lot = db.prepare('SELECT * FROM inventory_lots WHERE id = ?').get(lotId) as
        | { id: string; society_id: string; batch_id: string; available_kg: number }
        | undefined;
      if (lot && !assertSocietyScope(req, res, lot.society_id)) return;
      const batch = lot
        ? (db.prepare('SELECT * FROM batches WHERE id = ?').get(lot.batch_id) as BatchRow | undefined)
        : undefined;
      const buyers = db.prepare("SELECT id, name, location FROM users WHERE role = 'buyer'").all() as Array<{
        id: string;
        name: string;
        location: string | null;
      }>;
      const rec = defaultAiEngine.recommendBuyersAndPrice({
        availableKg: lot?.available_kg ?? 5,
        maturityEstimatePct: 95,
        peakTempC: batch?.peak_temp_c ?? 61,
        buyers,
      });
      res.json(rec);
    }
  );

  router.get(
    '/orders',
    authenticate,
    requireRole('buyer', 'operator', 'society_admin', 'platform_admin'),
    (req, res) => {
      const role = req.user!.role;
    let orders;
    if (role === 'buyer') {
      orders = db.prepare('SELECT * FROM orders WHERE buyer_id = ? ORDER BY created_at DESC').all(req.user!.id);
    } else if (role === 'platform_admin') {
      orders = db.prepare('SELECT * FROM orders ORDER BY created_at DESC').all();
    } else {
      orders = db.prepare('SELECT * FROM orders WHERE society_id = ? ORDER BY created_at DESC').all(req.user!.societyId ?? '');
    }
    res.json({ orders });
  });

  router.post(
    '/orders',
    authenticate,
    requireRole('buyer', 'society_admin', 'platform_admin'),
    (req, res) => {
      const schema = z.object({
        listingId: z.string().min(1),
        quantityKg: z.number().min(0.5).max(100),
        deliveryAddress: z.string().min(3),
      });
      const parsed = schema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: 'Invalid order payload' });
        return;
      }

      const listing = db.prepare('SELECT * FROM marketplace_listings WHERE id = ?').get(parsed.data.listingId) as
        | {
            id: string;
            society_id: string;
            inventory_lot_id: string;
            batch_id: string;
            available_kg: number;
            price_per_kg: number;
            status: string;
          }
        | undefined;
      if (!listing || listing.status !== 'ACTIVE') {
        res.status(404).json({ error: 'Active listing not found' });
        return;
      }
      if (parsed.data.quantityKg > listing.available_kg) {
        res.status(400).json({ error: `Only ${listing.available_kg} kg available in this listing.` });
        return;
      }

      const nowIso = new Date().toISOString();
      const orderId = `ORD-${Date.now().toString().slice(-6)}`;
      const totalPrice = Number((parsed.data.quantityKg * listing.price_per_kg).toFixed(2));
      const newAvail = Number((listing.available_kg - parsed.data.quantityKg).toFixed(2));

      db.prepare('UPDATE marketplace_listings SET available_kg = ?, status = ? WHERE id = ?').run(
        newAvail,
        newAvail <= 0 ? 'SOLD_OUT' : 'ACTIVE',
        listing.id
      );
      db.prepare('UPDATE inventory_lots SET available_kg = MAX(0, ROUND(available_kg - ?, 2)), sold_kg = ROUND(sold_kg + ?, 2) WHERE id = ?').run(
        parsed.data.quantityKg,
        parsed.data.quantityKg,
        listing.inventory_lot_id
      );
      db.prepare(`
        INSERT INTO orders (id, listing_id, batch_id, society_id, buyer_id, buyer_name, quantity_kg, unit_price, total_price, status, delivery_address, created_at, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'PLACED', ?, ?, ?)
      `).run(
        orderId,
        listing.id,
        listing.batch_id,
        listing.society_id,
        req.user!.id,
        req.user!.name,
        parsed.data.quantityKg,
        listing.price_per_kg,
        totalPrice,
        parsed.data.deliveryAddress,
        nowIso,
        nowIso
      );

      res.status(201).json({ id: orderId, status: 'PLACED', totalPrice });
    }
  );

  router.patch(
    '/orders/:id/status',
    authenticate,
    requireRole('operator', 'society_admin', 'platform_admin'),
    (req, res) => {
      const schema = z.object({ status: z.enum(['PLACED', 'CONFIRMED', 'DISPATCHED', 'DELIVERED']) });
      const parsed = schema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: 'Invalid order status' });
        return;
      }
      const order = db.prepare('SELECT * FROM orders WHERE id = ?').get(String(req.params.id)) as
        | { id: string; society_id: string }
        | undefined;
      if (!order) {
        res.status(404).json({ error: 'Order not found' });
        return;
      }
      if (!assertSocietyScope(req, res, order.society_id)) return;
      db.prepare('UPDATE orders SET status = ?, updated_at = ? WHERE id = ?').run(
        parsed.data.status,
        new Date().toISOString(),
        order.id
      );
      res.json({ id: order.id, status: parsed.data.status });
    }
  );

  // ---------------- IMPACT & SETTINGS ----------------
  router.get(
    '/impact',
    authenticate,
    requireRole('resident', 'operator', 'society_admin', 'platform_admin'),
    (req, res) => {
      const societyId =
        req.user!.role === 'platform_admin'
          ? (typeof req.query.societyId === 'string' ? req.query.societyId : 'soc-shanti')
          : req.user!.societyId ?? 'soc-shanti';
      if (!assertSocietyScope(req, res, societyId)) return;

    const settings = db.prepare('SELECT * FROM settings WHERE society_id = ?').get(societyId) as SettingsRow | undefined;
    if (!settings) {
      res.status(404).json({ error: 'Society settings not found' });
      return;
    }

    const wasteRow = db
      .prepare('SELECT COALESCE(SUM(starting_weight_kg), 0) as total_waste FROM batches WHERE society_id = ?')
      .get(societyId) as { total_waste: number };
    const harvestedRow = db
      .prepare("SELECT COALESCE(SUM(measured_final_weight_kg), 0) as measured_compost FROM batches WHERE society_id = ? AND stage = 'Harvested'")
      .get(societyId) as { measured_compost: number };
    const invRow = db
      .prepare('SELECT COALESCE(SUM(reused_kg), 0) as reused, COALESCE(SUM(sold_kg), 0) as sold FROM inventory_lots WHERE society_id = ?')
      .get(societyId) as { reused: number; sold: number };

    const totalWasteKg = Number(wasteRow.total_waste.toFixed(2));
    const measuredCompostKg = Number(harvestedRow.measured_compost.toFixed(2));
    const massBalance = defaultAiEngine.predictCompostOutput(totalWasteKg, settings);
    const estimatedCo2eSavedKg = Number((totalWasteKg * settings.co2e_saved_per_kg_waste).toFixed(2));

    const wingLeaderboard = db
      .prepare(`
        SELECT wing, COUNT(*) as deposits, ROUND(SUM(weight_kg), 2) as total_kg
        FROM intake_logs l
        JOIN units u ON u.id = l.unit_id
        WHERE u.society_id = ?
        GROUP BY wing
        ORDER BY total_kg DESC
      `)
      .all(societyId);

    res.json({
      societyId,
      totalWasteProcessedKg: totalWasteKg,
      measuredCompostProducedKg: measuredCompostKg,
      compostReusedKg: Number(invRow.reused.toFixed(2)),
      compostSoldKg: Number(invRow.sold.toFixed(2)),
      estimatedCo2eSavedKg,
      massBalanceEstimate: massBalance,
      settings,
      wingLeaderboard,
    });
  });

  router.get(
    '/settings',
    authenticate,
    requireRole('operator', 'society_admin', 'platform_admin'),
    (req, res) => {
      const societyId =
        req.user!.role === 'platform_admin' && typeof req.query.societyId === 'string'
          ? req.query.societyId
          : req.user!.societyId ?? 'soc-shanti';
      if (!assertSocietyScope(req, res, societyId)) return;
      const settings = db.prepare('SELECT * FROM settings WHERE society_id = ?').get(societyId);
      res.json({ settings });
    }
  );

  router.put(
    '/settings',
    authenticate,
    requireRole('society_admin', 'platform_admin'),
    (req, res) => {
      const societyId =
        req.user!.role === 'platform_admin' && typeof req.body.societyId === 'string'
          ? req.body.societyId
          : req.user!.societyId;
      if (!societyId) {
        res.status(400).json({ error: 'societyId required' });
        return;
      }
      if (!assertSocietyScope(req, res, societyId)) return;

      const schema = z.object({
        compost_yield_ratio: z.number().min(0.05).max(0.8).optional(),
        water_evap_ratio: z.number().min(0.1).max(0.9).optional(),
        co2_resp_ratio: z.number().min(0.01).max(0.5).optional(),
        rejects_ratio: z.number().min(0).max(0.3).optional(),
        co2e_saved_per_kg_waste: z.number().min(0.1).max(5).optional(),
        prelock_fill_pct: z.number().min(50).max(100).optional(),
        min_harvest_age_days: z.number().int().min(7).max(60).optional(),
        min_harvest_maturity_pct: z.number().int().min(50).max(100).optional(),
      });
      const parsed = schema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: 'Invalid settings update', details: parsed.error.flatten() });
        return;
      }

      const current = db.prepare('SELECT * FROM settings WHERE society_id = ?').get(societyId) as unknown as SettingsRow;
      const merged = { ...current, ...parsed.data };
      db.prepare(`
        UPDATE settings
        SET compost_yield_ratio = ?, water_evap_ratio = ?, co2_resp_ratio = ?, rejects_ratio = ?,
            co2e_saved_per_kg_waste = ?, prelock_fill_pct = ?, min_harvest_age_days = ?, min_harvest_maturity_pct = ?
        WHERE society_id = ?
      `).run(
        merged.compost_yield_ratio,
        merged.water_evap_ratio,
        merged.co2_resp_ratio,
        merged.rejects_ratio,
        merged.co2e_saved_per_kg_waste,
        merged.prelock_fill_pct,
        merged.min_harvest_age_days,
        merged.min_harvest_maturity_pct,
        societyId
      );

      res.json({ settings: merged });
    }
  );

  // ---------------- SIMULATION CONTROLS ----------------
  router.post(
    '/simulation/control',
    authenticate,
    requireRole('operator', 'society_admin', 'platform_admin'),
    (req, res) => {
      const schema = z.object({
        unitId: z.string().min(1),
        action: z.enum(['PAUSE', 'RESUME', 'SET_SPEED', 'RESET']),
        speed: z.number().int().min(1).max(1440).optional(),
      });
      const parsed = schema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: 'Invalid simulation control payload' });
        return;
      }

      const unit = db.prepare('SELECT * FROM units WHERE id = ?').get(parsed.data.unitId) as UnitRow | undefined;
      if (!unit) {
        res.status(404).json({ error: 'Unit not found' });
        return;
      }
      if (!assertSocietyScope(req, res, unit.society_id)) return;

      if (parsed.data.action === 'PAUSE') {
        db.prepare('UPDATE units SET sim_paused = 1 WHERE id = ?').run(unit.id);
      } else if (parsed.data.action === 'RESUME') {
        db.prepare('UPDATE units SET sim_paused = 0 WHERE id = ?').run(unit.id);
      } else if (parsed.data.action === 'SET_SPEED' && parsed.data.speed) {
        db.prepare('UPDATE units SET sim_speed = ? WHERE id = ?').run(parsed.data.speed, unit.id);
      } else if (parsed.data.action === 'RESET') {
        if (!isDemoMode()) {
          res.status(403).json({ error: 'Demo reset is disabled when DEMO_MODE=false' });
          return;
        }
        seedDatabase(db, { force: true });
      }

      twinEvents.emit(`unit:${unit.id}`, { type: 'sim_control', unitId: unit.id });
      res.json(buildUnitSnapshot(db, unit.id));
    }
  );

  router.post(
    '/simulation/inject-fault',
    authenticate,
    requireRole('operator', 'society_admin', 'platform_admin'),
    (req, res) => {
      if (!isDemoMode()) {
        res.status(403).json({ error: 'Fault injection is disabled when DEMO_MODE=false' });
        return;
      }
      const schema = z.object({
        unitId: z.string().min(1),
        slotNumber: z.number().int().min(1).max(7).default(3),
        faultType: z.enum(['DRY_BATCH', 'WET_BATCH', 'OVERHEATING', 'SENSOR_FAULT', 'MOTOR_JAM', 'DOOR_OPEN', 'CLEAR_FAULTS']),
      });
      const parsed = schema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: 'Invalid fault injection payload' });
        return;
      }
      const unit = db.prepare('SELECT * FROM units WHERE id = ?').get(parsed.data.unitId) as UnitRow | undefined;
      if (!unit) {
        res.status(404).json({ error: 'Unit not found' });
        return;
      }
      if (!assertSocietyScope(req, res, unit.society_id)) return;

      const result = injectFault(db, unit.id, parsed.data.slotNumber, parsed.data.faultType, req.user!.name);
      res.json(result);
    }
  );

  // ---------------- PLATFORM ADMIN MULTI-SOCIETY ----------------
  router.get(
    '/admin/societies',
    authenticate,
    requireRole('platform_admin'),
    (_req, res) => {
      const societies = db.prepare('SELECT * FROM societies ORDER BY name ASC').all() as unknown as SocietyRow[];
      const overview = societies.map((soc) => {
        const units = db.prepare('SELECT * FROM units WHERE society_id = ?').all(soc.id) as unknown as UnitRow[];
        const batchStats = db
          .prepare(`
            SELECT COUNT(*) as total_batches,
                   COALESCE(SUM(starting_weight_kg), 0) as total_waste_kg,
                   COALESCE(SUM(CASE WHEN stage = 'Harvested' THEN measured_final_weight_kg ELSE 0 END), 0) as harvested_kg
            FROM batches WHERE society_id = ?
          `)
          .get(soc.id) as { total_batches: number; total_waste_kg: number; harvested_kg: number };
        const openAlerts = db
          .prepare('SELECT COUNT(*) as cnt FROM alerts a JOIN units u ON u.id = a.unit_id WHERE u.society_id = ? AND a.resolved = 0')
          .get(soc.id) as { cnt: number };

        return {
          ...soc,
          wings: JSON.parse(soc.wings_json) as string[],
          units: units.map((u) => ({
            id: u.id,
            name: u.name,
            doorOpen: u.door_open === 1,
            dryBayWeightKg: u.dry_bay_weight_kg,
            metalCaughtCount: u.metal_caught_count,
          })),
          totalBatches: batchStats.total_batches,
          totalWasteKg: Number(batchStats.total_waste_kg.toFixed(2)),
          harvestedCompostKg: Number(batchStats.harvested_kg.toFixed(2)),
          openAlerts: openAlerts.cnt,
        };
      });

      res.json({ societies: overview });
    }
  );

  return router;
}
