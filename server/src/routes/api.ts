import express from 'express';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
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
import {
  authenticateDeviceKey,
  provisionDeviceKey,
  revokeDeviceKey,
  rotateDeviceKey,
  sanitizeKeyMeta,
} from '../auth/deviceKeys.js';
import { isDemoMode } from '../config.js';
import { defaultAiEngine } from '../ai/engine.js';
import { checkChatRateLimit, runRoleAwareChat } from '../ai/chatbot.js';
import { getGuideSectionsForRole } from '../guide/content.js';
import { evaluateHarvestLock } from '../domain/harvestLock.js';
import { executeActuatorAction } from '../domain/actuators.js';
import {
  ackDeviceCommand,
  buildEsp32ConfigPayload,
  deliverQueuedCommands,
  getBringupChecklist,
  getUnitDeviceConfig,
  processReadingBatch,
  recordDeviceHeartbeat,
  runTelemetryRetention,
  updateBringupStep,
  updateUnitDeviceConfig,
} from '../domain/hardware.js';
import {
  DEFAULT_AUTOPILOT_RULES,
  autoDraftListingForBatch,
  confirmAutopilotRun,
  dismissAutopilotRun,
  evaluateUnitAutopilot,
  generateDailyHealthDigest,
  generateWeeklyImpactReport,
  getPlatformAutopilotEnabled,
  getUnitAutopilotConfig,
  setPlatformAutopilotEnabled,
  updateUnitAutopilotConfig,
} from '../domain/autopilot.js';
import { injectFault, performDailyShift, twinEvents } from '../domain/simulation.js';
import { seedDatabase } from '../db/seed.js';
import type {
  AutopilotRunRow,
  BatchRow,
  DeviceKeyRow,
  DrawerRow,
  SettingsRow,
  SlotRow,
  SocietyRow,
  UnitRow,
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
  const autopilotConfig = getUnitAutopilotConfig(db, unit.id);
  const platformAutopilotEnabled = getPlatformAutopilotEnabled(db);
  const nowIso = new Date().toISOString();
  const activePauses = db
    .prepare('SELECT slot_number, actuator_type, paused_until, reason FROM autopilot_pauses WHERE unit_id = ? AND paused_until > ?')
    .all(unit.id, nowIso);

  return {
    unit: {
      ...safeUnit,
      doorOpen: unit.door_open === 1,
      emergencyStop: unit.emergency_stop === 1,
      simPaused: unit.sim_paused === 1,
      connectivityStatus: lastHeartbeatAgeMin > 15 ? 'STALE' : 'ONLINE',
      lastHeartbeatAgeMin,
      autopilotMode: autopilotConfig.mode,
      autopilotEnabled: autopilotConfig.enabled && platformAutopilotEnabled,
      activeAutopilotPauses: activePauses,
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
      const outcome = executeActuatorAction(db, {
        unitId,
        slotNumber: d.slotNumber,
        type: d.type,
        durationSec: d.durationSec,
        amount: d.amount,
        simulatedMotorCurrentA: d.simulatedMotorCurrentA,
        actorName: req.user!.name,
        actorRole: req.user!.role,
        automated: false,
      });

      if (outcome.httpStatus !== 200 && outcome.httpStatus !== 202) {
        res.status(outcome.httpStatus).json(outcome);
        return;
      }
      res.status(outcome.httpStatus).json(outcome);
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
    const rawKey = req.header('X-Device-Key');
    if (!rawKey) {
      res.status(401).json({ error: 'Missing X-Device-Key header' });
      return;
    }

    const auth = authenticateDeviceKey(db, rawKey);
    if (!auth) {
      res.status(401).json({ error: 'Invalid or revoked X-Device-Key' });
      return;
    }

    const readingSchema = z.object({
      slot_number: z.number().int().min(1).max(7),
      temperature_c: z.number().min(-150).max(150),
      moisture_pct: z.number().min(-10).max(120),
      weight_kg: z.number().min(0).max(50).optional(),
      motor_current_a: z.number().min(0).max(25).optional(),
      door_open: z.boolean().optional(),
      recorded_at: z.string().datetime().optional(),
    });

    const batchSchema = z.object({
      readings: z.array(readingSchema).min(1).max(100),
    });

    let items: Array<z.infer<typeof readingSchema>> = [];
    if (req.body && Array.isArray(req.body.readings)) {
      const parsedBatch = batchSchema.safeParse(req.body);
      if (!parsedBatch.success) {
        res.status(400).json({ error: 'Invalid ESP32 batch reading payload', details: parsedBatch.error.flatten() });
        return;
      }
      items = parsedBatch.data.readings;
    } else {
      const parsedSingle = readingSchema.safeParse(req.body);
      if (!parsedSingle.success) {
        res.status(400).json({ error: 'Invalid ESP32 reading payload', details: parsedSingle.error.flatten() });
        return;
      }
      items = [parsedSingle.data];
    }

    const result = processReadingBatch(db, auth.unit, items);
    const firstSlot = items[0].slot_number;
    const updatedUnit = db.prepare('SELECT * FROM units WHERE id = ?').get(auth.unit.id) as unknown as UnitRow;
    const updatedSlot = db
      .prepare('SELECT * FROM slots WHERE unit_id = ? AND slot_number = ?')
      .get(auth.unit.id, firstSlot) as unknown as SlotRow;
    const anomalies = defaultAiEngine.detectAnomalies({ unit: updatedUnit, slot: updatedSlot });

    res.status(201).json({
      ...result,
      slotNumber: firstSlot,
      anomalies,
    });
  });

  // ---------------- DEVICE AUTHENTICATED ENDPOINTS (HEARTBEAT, COMMANDS, CONFIG) ----------------
  function requireDeviceKeyForUnit(req: express.Request, res: express.Response): { unit: UnitRow } | null {
    const rawKey = req.header('X-Device-Key');
    if (!rawKey) {
      res.status(401).json({ error: 'Missing X-Device-Key header' });
      return null;
    }
    const auth = authenticateDeviceKey(db, rawKey);
    if (!auth) {
      res.status(401).json({ error: 'Invalid or revoked X-Device-Key' });
      return null;
    }
    if (auth.unit.id !== String(req.params.unitId)) {
      res.status(403).json({ error: 'Device key does not match requested unitId' });
      return null;
    }
    return { unit: auth.unit };
  }

  router.post('/devices/:unitId/heartbeat', (req, res) => {
    const dev = requireDeviceKeyForUnit(req, res);
    if (!dev) return;

    const schema = z.object({
      firmwareVersion: z.string().max(40).optional(),
      wifiRssi: z.number().min(-120).max(0).optional(),
      freeHeap: z.number().int().min(0).optional(),
      uptimeSec: z.number().min(0).optional(),
      doorOpen: z.boolean().optional(),
      waterTankPct: z.number().min(0).max(100).optional(),
      neemTankPct: z.number().min(0).max(100).optional(),
      dryLeafHopperPct: z.number().min(0).max(100).optional(),
      ds18b20DetectedAddresses: z.array(z.string().max(32)).max(16).optional(),
    });
    const parsed = schema.safeParse(req.body ?? {});
    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid heartbeat payload' });
      return;
    }
    res.json(recordDeviceHeartbeat(db, dev.unit.id, parsed.data));
  });

  router.get('/devices/:unitId/commands', (req, res) => {
    const dev = requireDeviceKeyForUnit(req, res);
    if (!dev) return;
    const commands = deliverQueuedCommands(db, dev.unit.id);
    res.json({ unitId: dev.unit.id, commands });
  });

  router.post('/devices/:unitId/commands/:cid/ack', (req, res) => {
    const dev = requireDeviceKeyForUnit(req, res);
    if (!dev) return;
    const schema = z.object({
      status: z.enum(['acked', 'executed', 'failed']),
      result: z.record(z.string(), z.unknown()).optional(),
      error: z.string().max(300).optional(),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid command ack payload' });
      return;
    }
    const updated = ackDeviceCommand(db, dev.unit.id, String(req.params.cid), parsed.data);
    if (!updated) {
      res.status(404).json({ error: 'Command not found for unit' });
      return;
    }
    res.json({ command: updated });
  });

  router.get('/devices/:unitId/config', (req, res) => {
    const dev = requireDeviceKeyForUnit(req, res);
    if (!dev) return;
    res.json(buildEsp32ConfigPayload(db, dev.unit));
  });

  // ---------------- UI DEVICE KEYS, CONFIG, COMMAND HISTORY & BRINGUP ----------------
  router.get(
    '/devices/:unitId/keys',
    authenticate,
    requireRole('operator', 'society_admin', 'platform_admin'),
    (req, res) => {
      const unit = db.prepare('SELECT * FROM units WHERE id = ?').get(String(req.params.unitId)) as UnitRow | undefined;
      if (!unit) {
        res.status(404).json({ error: 'Unit not found' });
        return;
      }
      if (!assertSocietyScope(req, res, unit.society_id)) return;
      const rows = db
        .prepare('SELECT * FROM device_keys WHERE unit_id = ? ORDER BY created_at DESC')
        .all(unit.id) as unknown as DeviceKeyRow[];
      res.json({ keys: rows.map(sanitizeKeyMeta) });
    }
  );

  router.post(
    '/devices/:unitId/keys',
    authenticate,
    requireRole('society_admin', 'platform_admin'),
    (req, res) => {
      const unit = db.prepare('SELECT * FROM units WHERE id = ?').get(String(req.params.unitId)) as UnitRow | undefined;
      if (!unit) {
        res.status(404).json({ error: 'Unit not found' });
        return;
      }
      if (!assertSocietyScope(req, res, unit.society_id)) return;
      const schema = z.object({ label: z.string().min(2).max(80) });
      const parsed = schema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: 'Provide a descriptive key label (min 2 chars)' });
        return;
      }
      const provisioned = provisionDeviceKey(db, unit.id, parsed.data.label, req.user!.name);
      res.status(201).json(provisioned);
    }
  );

  router.post(
    '/devices/:unitId/keys/:keyId/rotate',
    authenticate,
    requireRole('society_admin', 'platform_admin'),
    (req, res) => {
      const unit = db.prepare('SELECT * FROM units WHERE id = ?').get(String(req.params.unitId)) as UnitRow | undefined;
      if (!unit) {
        res.status(404).json({ error: 'Unit not found' });
        return;
      }
      if (!assertSocietyScope(req, res, unit.society_id)) return;
      const rotated = rotateDeviceKey(db, unit.id, String(req.params.keyId), req.user!.name);
      if (!rotated) {
        res.status(404).json({ error: 'Device key not found' });
        return;
      }
      res.status(201).json(rotated);
    }
  );

  router.post(
    '/devices/:unitId/keys/:keyId/revoke',
    authenticate,
    requireRole('society_admin', 'platform_admin'),
    (req, res) => {
      const unit = db.prepare('SELECT * FROM units WHERE id = ?').get(String(req.params.unitId)) as UnitRow | undefined;
      if (!unit) {
        res.status(404).json({ error: 'Unit not found' });
        return;
      }
      if (!assertSocietyScope(req, res, unit.society_id)) return;
      const ok = revokeDeviceKey(db, unit.id, String(req.params.keyId));
      if (!ok) {
        res.status(404).json({ error: 'Active device key not found' });
        return;
      }
      res.json({ revoked: true });
    }
  );

  router.get(
    '/devices/:unitId/commands/history',
    authenticate,
    requireRole('operator', 'society_admin', 'platform_admin'),
    (req, res) => {
      const unit = db.prepare('SELECT * FROM units WHERE id = ?').get(String(req.params.unitId)) as UnitRow | undefined;
      if (!unit) {
        res.status(404).json({ error: 'Unit not found' });
        return;
      }
      if (!assertSocietyScope(req, res, unit.society_id)) return;
      const commands = db
        .prepare('SELECT * FROM device_commands WHERE unit_id = ? ORDER BY created_at DESC LIMIT 40')
        .all(unit.id);
      res.json({ commands });
    }
  );

  router.get(
    '/units/:unitId/device-config',
    authenticate,
    requireRole('operator', 'society_admin', 'platform_admin'),
    (req, res) => {
      const unit = db.prepare('SELECT * FROM units WHERE id = ?').get(String(req.params.unitId)) as UnitRow | undefined;
      if (!unit) {
        res.status(404).json({ error: 'Unit not found' });
        return;
      }
      if (!assertSocietyScope(req, res, unit.society_id)) return;
      res.json(getUnitDeviceConfig(db, unit.id));
    }
  );

  router.put(
    '/units/:unitId/device-config',
    authenticate,
    requireRole('operator', 'society_admin', 'platform_admin'),
    (req, res) => {
      const unit = db.prepare('SELECT * FROM units WHERE id = ?').get(String(req.params.unitId)) as UnitRow | undefined;
      if (!unit) {
        res.status(404).json({ error: 'Unit not found' });
        return;
      }
      if (!assertSocietyScope(req, res, unit.society_id)) return;
      const schema = z.object({
        hx711ScaleFactor: z.number().min(10).max(50000).optional(),
        hx711TareOffset: z.number().min(-1000000).max(1000000).optional(),
        moistureDryAdc: z.number().int().min(500).max(4095).optional(),
        moistureWetAdc: z.number().int().min(100).max(4000).optional(),
        postIntervalSec: z.number().int().min(10).max(300).optional(),
        commandPollSec: z.number().int().min(2).max(60).optional(),
        heartbeatSec: z.number().int().min(10).max(300).optional(),
        slotMap: z.record(z.string(), z.number().int().min(0).max(15)).optional(),
        ds18b20Addresses: z.record(z.string(), z.string().max(32)).optional(),
      });
      const parsed = schema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: 'Invalid device config payload', details: parsed.error.flatten() });
        return;
      }
      res.json(updateUnitDeviceConfig(db, unit.id, parsed.data));
    }
  );

  router.get(
    '/units/:unitId/bringup',
    authenticate,
    requireRole('operator', 'society_admin', 'platform_admin'),
    (req, res) => {
      const unit = db.prepare('SELECT * FROM units WHERE id = ?').get(String(req.params.unitId)) as UnitRow | undefined;
      if (!unit) {
        res.status(404).json({ error: 'Unit not found' });
        return;
      }
      if (!assertSocietyScope(req, res, unit.society_id)) return;
      res.json({
        steps: getBringupChecklist(db, unit.id),
        deviceMeta: unit.device_meta_json ? JSON.parse(unit.device_meta_json) : null,
      });
    }
  );

  router.put(
    '/units/:unitId/bringup/:stepId',
    authenticate,
    requireRole('operator', 'society_admin', 'platform_admin'),
    (req, res) => {
      const unit = db.prepare('SELECT * FROM units WHERE id = ?').get(String(req.params.unitId)) as UnitRow | undefined;
      if (!unit) {
        res.status(404).json({ error: 'Unit not found' });
        return;
      }
      if (!assertSocietyScope(req, res, unit.society_id)) return;
      const schema = z.object({
        status: z.enum(['PENDING', 'PASSED', 'FAILED']),
        measuredValue: z.string().max(120).optional(),
        notes: z.string().max(400).optional(),
      });
      const parsed = schema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: 'Invalid bringup update payload' });
        return;
      }
      res.json({
        steps: updateBringupStep(db, unit.id, String(req.params.stepId), parsed.data, req.user!.name),
      });
    }
  );

  router.get(
    '/iot/network-info',
    authenticate,
    requireRole('operator', 'society_admin', 'platform_admin'),
    (_req, res) => {
      const nets = os.networkInterfaces();
      const lanIps: Array<{ iface: string; address: string }> = [];
      for (const [name, addrs] of Object.entries(nets)) {
        for (const a of addrs ?? []) {
          if (a.family === 'IPv4' && !a.internal) {
            lanIps.push({ iface: name, address: a.address });
          }
        }
      }
      const port = Number(process.env.PORT || 3001);
      res.json({
        hostBinding: process.env.HOST || '0.0.0.0',
        port,
        lanIps,
        recommendedUrl: lanIps[0] ? `http://${lanIps[0].address}:${port}` : `http://<laptop-LAN-IP>:${port}`,
      });
    }
  );

  router.post(
    '/admin/telemetry/retention',
    authenticate,
    requireRole('platform_admin'),
    (_req, res) => {
      res.json(runTelemetryRetention(db));
    }
  );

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

      const autoCfg = getUnitAutopilotConfig(db, batch.unit_id);
      const autoDraft =
        autoCfg.rules.marketplace_automation.enabled && autoCfg.rules.marketplace_automation.autoDraftOnHarvest
          ? autoDraftListingForBatch(db, batch.id, nowIso)
          : null;

      twinEvents.emit(`unit:${batch.unit_id}`, { type: 'harvest', batchId: batch.id });
      res.status(201).json({ harvested: true, batchId: batch.id, measuredKg, inventoryLotId: lotId, autoDraft });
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
    (req, res) => {
      const role = req.user!.role;
      let sql = `
        SELECT m.*, s.name as society_name, s.city as society_city,
               b.age_days, b.peak_temp_c, b.inspection_status, b.operator_approved, b.data_source
        FROM marketplace_listings m
        JOIN societies s ON s.id = m.society_id
        JOIN batches b ON b.id = m.batch_id
        WHERE b.inspection_status = 'PASSED' AND b.operator_approved = 1 AND b.stage = 'Harvested'
      `;
      const params: string[] = [];
      if (role === 'buyer') {
        sql += " AND m.status IN ('ACTIVE', 'SOLD_OUT')";
      } else if (role !== 'platform_admin') {
        sql += " AND (m.status IN ('ACTIVE', 'SOLD_OUT') OR m.society_id = ?)";
        params.push(req.user!.societyId ?? '');
      }
      sql += ' ORDER BY m.created_at DESC';
      const listings = db.prepare(sql).all(...params);
      res.json({ listings });
    }
  );

  router.post(
    '/marketplace/listings/:id/publish',
    authenticate,
    requireRole('operator', 'society_admin', 'platform_admin'),
    (req, res) => {
      const schema = z.object({
        title: z.string().min(3).optional(),
        pricePerKg: z.number().min(5).max(200).optional(),
        quantityKg: z.number().min(0.5).max(100).optional(),
      });
      const parsed = schema.safeParse(req.body ?? {});
      if (!parsed.success) {
        res.status(400).json({ error: 'Invalid publish payload' });
        return;
      }
      const listing = db
        .prepare('SELECT * FROM marketplace_listings WHERE id = ?')
        .get(String(req.params.id)) as
        | { id: string; society_id: string; title: string; price_per_kg: number; available_kg: number }
        | undefined;
      if (!listing) {
        res.status(404).json({ error: 'Listing not found' });
        return;
      }
      if (!assertSocietyScope(req, res, listing.society_id)) return;

      const nextTitle = parsed.data.title ?? listing.title;
      const nextPrice = parsed.data.pricePerKg ?? listing.price_per_kg;
      const nextQty = parsed.data.quantityKg ?? listing.available_kg;
      db.prepare(
        "UPDATE marketplace_listings SET title = ?, price_per_kg = ?, available_kg = ?, status = 'ACTIVE' WHERE id = ?"
      ).run(nextTitle, nextPrice, nextQty, listing.id);
      res.json({ id: listing.id, status: 'ACTIVE', title: nextTitle, pricePerKg: nextPrice, availableKg: nextQty });
    }
  );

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
        co2e_source_note: z.string().min(3).max(300).optional(),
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
            co2e_saved_per_kg_waste = ?, co2e_source_note = ?, prelock_fill_pct = ?, min_harvest_age_days = ?, min_harvest_maturity_pct = ?
        WHERE society_id = ?
      `).run(
        merged.compost_yield_ratio,
        merged.water_evap_ratio,
        merged.co2_resp_ratio,
        merged.rejects_ratio,
        merged.co2e_saved_per_kg_waste,
        merged.co2e_source_note ?? 'IPCC / EPA organic waste landfill methane diversion assumption',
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

  // ---------------- EMERGENCY STOP & AUTOPILOT ----------------
  router.post(
    '/units/:unitId/emergency-stop',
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

      const schema = z.object({ active: z.boolean(), reason: z.string().max(240).optional() });
      const parsed = schema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: 'Invalid emergency stop payload' });
        return;
      }
      const nowIso = new Date().toISOString();
      const active = parsed.data.active;
      const reason = parsed.data.reason ?? (active ? 'Manual Emergency Stop engaged' : null);

      db.prepare(
        'UPDATE units SET emergency_stop = ?, emergency_stop_reason = ?, emergency_stop_at = ?, emergency_stop_by = ? WHERE id = ?'
      ).run(active ? 1 : 0, active ? reason : null, active ? nowIso : null, active ? req.user!.name : null, unitId);

      db.prepare(`
        INSERT INTO processing_events (unit_id, slot_number, batch_id, event_type, actor_name, actor_role, status, details_json, source, created_at)
        VALUES (?, NULL, NULL, ?, ?, ?, 'EXECUTED', ?, 'simulated', ?)
      `).run(
        unitId,
        active ? 'EMERGENCY_STOP_ENGAGED' : 'EMERGENCY_STOP_CLEARED',
        req.user!.name,
        req.user!.role,
        JSON.stringify({ active, reason }),
        nowIso
      );

      twinEvents.emit(`unit:${unitId}`, { type: 'emergency_stop', unitId, active });
      res.json({ unitId, emergencyStop: active, reason });
    }
  );

  router.post(
    '/platform/emergency-stop',
    authenticate,
    requireRole('platform_admin'),
    (req, res) => {
      const schema = z.object({ active: z.boolean(), reason: z.string().max(240).optional() });
      const parsed = schema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: 'Invalid payload' });
        return;
      }
      const nowIso = new Date().toISOString();
      const active = parsed.data.active;
      const reason = parsed.data.reason ?? (active ? 'Global Platform Emergency Stop engaged' : null);
      const units = db.prepare('SELECT id FROM units').all() as Array<{ id: string }>;

      for (const u of units) {
        db.prepare(
          'UPDATE units SET emergency_stop = ?, emergency_stop_reason = ?, emergency_stop_at = ?, emergency_stop_by = ? WHERE id = ?'
        ).run(active ? 1 : 0, active ? reason : null, active ? nowIso : null, active ? req.user!.name : null, u.id);
        db.prepare(`
          INSERT INTO processing_events (unit_id, slot_number, batch_id, event_type, actor_name, actor_role, status, details_json, source, created_at)
          VALUES (?, NULL, NULL, ?, ?, ?, 'EXECUTED', ?, 'simulated', ?)
        `).run(
          u.id,
          active ? 'EMERGENCY_STOP_ENGAGED' : 'EMERGENCY_STOP_CLEARED',
          req.user!.name,
          req.user!.role,
          JSON.stringify({ active, reason, global: true }),
          nowIso
        );
        twinEvents.emit(`unit:${u.id}`, { type: 'emergency_stop', unitId: u.id, active });
      }
      res.json({ emergencyStop: active, unitsAffected: units.length, reason });
    }
  );

  router.put(
    '/autopilot/platform',
    authenticate,
    requireRole('platform_admin'),
    (req, res) => {
      const schema = z.object({ enabled: z.boolean() });
      const parsed = schema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: 'Invalid payload' });
        return;
      }
      setPlatformAutopilotEnabled(db, parsed.data.enabled);
      res.json({ platformEnabled: parsed.data.enabled });
    }
  );

  router.get(
    '/autopilot/:unitId',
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

      const config = getUnitAutopilotConfig(db, unitId);
      const platformEnabled = getPlatformAutopilotEnabled(db);
      const nowIso = new Date().toISOString();
      const pauses = db
        .prepare('SELECT * FROM autopilot_pauses WHERE unit_id = ? AND paused_until > ? ORDER BY paused_until DESC')
        .all(unitId, nowIso);
      const recommendations = db
        .prepare("SELECT * FROM autopilot_runs WHERE unit_id = ? AND status = 'RECOMMENDED' ORDER BY id DESC LIMIT 20")
        .all(unitId);
      const history = db
        .prepare('SELECT * FROM autopilot_runs WHERE unit_id = ? ORDER BY id DESC LIMIT 50')
        .all(unitId);

      res.json({
        platformEnabled,
        emergencyStop: unit.emergency_stop === 1,
        emergencyStopReason: unit.emergency_stop_reason,
        config,
        pauses,
        recommendations,
        history,
      });
    }
  );

  router.put(
    '/autopilot/:unitId',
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
        mode: z.enum(['OFF', 'ASSIST', 'AUTO']).optional(),
        enabled: z.boolean().optional(),
        manualPauseMinutes: z.number().int().min(1).max(240).optional(),
        rules: z.record(z.string(), z.unknown()).optional(),
      });
      const parsed = schema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: 'Invalid autopilot config payload' });
        return;
      }
      const updated = updateUnitAutopilotConfig(db, unitId, parsed.data as never);
      res.json({ config: updated });
    }
  );

  router.post(
    '/autopilot/:unitId/dry-run',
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
      const result = evaluateUnitAutopilot(db, unitId, { dryRun: true });
      res.json(result);
    }
  );

  router.post(
    '/autopilot/:unitId/run-now',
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
      const result = evaluateUnitAutopilot(db, unitId, { dryRun: false });
      res.json(result);
    }
  );

  router.post(
    '/autopilot/runs/:runId/confirm',
    authenticate,
    requireRole('operator', 'society_admin', 'platform_admin'),
    (req, res) => {
      const runId = Number(req.params.runId);
      const run = db.prepare('SELECT * FROM autopilot_runs WHERE id = ?').get(runId) as AutopilotRunRow | undefined;
      if (!run) {
        res.status(404).json({ error: 'Run not found' });
        return;
      }
      const unit = db.prepare('SELECT * FROM units WHERE id = ?').get(run.unit_id) as UnitRow | undefined;
      if (unit && !assertSocietyScope(req, res, unit.society_id)) return;
      const outcome = confirmAutopilotRun(db, runId, req.user!.name);
      res.status(outcome.httpStatus).json(outcome);
    }
  );

  router.post(
    '/autopilot/runs/:runId/dismiss',
    authenticate,
    requireRole('operator', 'society_admin', 'platform_admin'),
    (req, res) => {
      const runId = Number(req.params.runId);
      const run = db.prepare('SELECT * FROM autopilot_runs WHERE id = ?').get(runId) as AutopilotRunRow | undefined;
      if (!run) {
        res.status(404).json({ error: 'Run not found' });
        return;
      }
      const unit = db.prepare('SELECT * FROM units WHERE id = ?').get(run.unit_id) as UnitRow | undefined;
      if (unit && !assertSocietyScope(req, res, unit.society_id)) return;
      const outcome = dismissAutopilotRun(db, runId, req.user!.name);
      res.status(outcome.httpStatus).json(outcome);
    }
  );

  router.post(
    '/admin/societies',
    authenticate,
    requireRole('platform_admin'),
    (req, res) => {
      const schema = z.object({
        name: z.string().min(3),
        city: z.string().min(2),
        flatCount: z.number().int().min(10).max(5000),
        wings: z.array(z.string().min(1)).min(1),
        unitName: z.string().min(3).optional(),
        adminName: z.string().min(2).optional(),
        adminEmail: z.string().email().optional(),
        adminPassword: z.string().min(8).optional(),
      });
      const parsed = schema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: 'Invalid society onboarding payload', details: parsed.error.flatten() });
        return;
      }
      const d = parsed.data;
      const slug = d.name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 18);
      const suffix = Date.now().toString().slice(-4);
      const societyId = `soc-${slug}-${suffix}`;
      const unitId = `CIQ-UNIT-${suffix}`;
      const nowIso = new Date().toISOString();

      db.prepare('INSERT INTO societies (id, name, city, flat_count, wings_json, created_at) VALUES (?, ?, ?, ?, ?, ?)').run(
        societyId,
        d.name,
        d.city,
        d.flatCount,
        JSON.stringify(d.wings),
        nowIso
      );
      db.prepare(`
        INSERT INTO settings (
          society_id, compost_yield_ratio, water_evap_ratio, co2_resp_ratio, rejects_ratio,
          co2e_saved_per_kg_waste, stir_max_sec, stir_cooldown_min, water_max_sec, water_max_ml_shot,
          water_daily_limit_ml, water_cooldown_min, dry_leaf_max_sec, dry_leaf_cooldown_min,
          neem_max_sec, neem_cooldown_min, motor_overcurrent_amps, prelock_fill_pct,
          min_harvest_age_days, min_harvest_maturity_pct
        ) VALUES (?, 0.2381, 0.6310, 0.0905, 0.0404, 0.58, 120, 30, 30, 250, 1000, 15, 15, 20, 10, 60, 4.5, 85, 21, 90)
      `).run(societyId);

      const placeholderKey = `ciq-unprovisioned-${unitId}`;
      db.prepare(`
        INSERT INTO units (id, society_id, name, device_key, door_open, last_heartbeat_at, sim_paused, sim_speed, sim_clock_iso)
        VALUES (?, ?, ?, ?, 0, ?, 0, 60, ?)
      `).run(unitId, societyId, d.unitName ?? `${d.name} Unit 01`, placeholderKey, nowIso, nowIso);

      const drawerIds: string[] = [];
      for (let i = 1; i <= 7; i++) {
        const drwId = `${unitId}-DRW-${i}`;
        drawerIds.push(drwId);
        db.prepare('INSERT INTO drawers (id, unit_id, drawer_code, capacity_kg) VALUES (?, ?, ?, 10.0)').run(
          drwId,
          unitId,
          `DRW-${i}`
        );
      }

      const ringCoords = [
        { row: 1, col: 3 },
        { row: 1, col: 2 },
        { row: 1, col: 1 },
        { row: 1, col: 0 },
        { row: 0, col: 0 },
        { row: 0, col: 1 },
        { row: 0, col: 2 },
      ];
      for (let s = 1; s <= 7; s++) {
        const coord = ringCoords[s - 1];
        db.prepare(`
          INSERT INTO slots (id, unit_id, slot_number, grid_row, grid_col, day_in_cycle, sieve_open, upper_weight_kg, lower_drawer_id, source, last_reading_at, temp_c, moisture_pct)
          VALUES (?, ?, ?, ?, ?, ?, ?, 0, ?, 'simulated', ?, 31.0, 54.0)
        `).run(`${unitId}-S${s}`, unitId, s, coord.row, coord.col, s, s >= 6 ? 1 : 0, drawerIds[s - 1], nowIso);
      }

      db.prepare(`
        INSERT INTO autopilot_config (unit_id, mode, enabled, manual_pause_minutes, rules_json, updated_at)
        VALUES (?, 'ASSIST', 1, 30, ?, ?)
      `).run(unitId, JSON.stringify(DEFAULT_AUTOPILOT_RULES), nowIso);

      let createdAdminEmail: string | null = null;
      if (d.adminEmail && d.adminPassword) {
        const existingUser = db.prepare('SELECT id FROM users WHERE LOWER(email) = ?').get(d.adminEmail.toLowerCase());
        if (!existingUser) {
          db.prepare(`
            INSERT INTO users (id, name, email, password_hash, role, society_id, location, created_at)
            VALUES (?, ?, ?, ?, 'society_admin', ?, ?, ?)
          `).run(
            `usr-admin-${suffix}`,
            d.adminName ?? `${d.name} Admin`,
            d.adminEmail.toLowerCase(),
            hashPassword(d.adminPassword),
            societyId,
            d.city,
            nowIso
          );
          createdAdminEmail = d.adminEmail.toLowerCase();
        }
      }

      res.status(201).json({ societyId, unitId, createdAdminEmail });
    }
  );

  router.get(
    '/admin/reports',
    authenticate,
    requireRole('platform_admin'),
    (_req, res) => {
      const reports = db.prepare('SELECT * FROM platform_reports ORDER BY created_at DESC LIMIT 20').all();
      res.json({ reports });
    }
  );

  router.post(
    '/admin/reports/generate',
    authenticate,
    requireRole('platform_admin'),
    (_req, res) => {
      const daily = generateDailyHealthDigest(db);
      const weekly = generateWeeklyImpactReport(db);
      res.status(201).json({ daily, weekly });
    }
  );

  router.post(
    '/chat',
    authenticate,
    async (req, res) => {
      const limit = checkChatRateLimit(req.user!.id);
      if (!limit.allowed) {
        res.setHeader('Retry-After', String(limit.retryAfterSec));
        res.status(429).json({
          error: `Chat rate limit exceeded. Please wait ${limit.retryAfterSec}s.`,
        });
        return;
      }

      const schema = z.object({
        message: z.string().trim().min(1).max(1000),
        unitId: z.string().max(60).optional(),
      });
      const parsed = schema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: 'Invalid chat message' });
        return;
      }

      const result = await runRoleAwareChat(db, req.user!, parsed.data);
      res.json(result);
    }
  );

  // ---------------- GUIDEBOOK & PDF ----------------
  router.get('/guide', authenticate, (req, res) => {
    res.json({
      role: req.user!.role,
      sections: getGuideSectionsForRole(req.user!.role),
      pdfAvailable: fs.existsSync(path.resolve(process.cwd(), 'docs', 'CompostIQ_Guidebook.pdf')),
    });
  });

  router.get('/guide/pdf', authenticate, (_req, res) => {
    const pdfPath = path.resolve(process.cwd(), 'docs', 'CompostIQ_Guidebook.pdf');
    if (!fs.existsSync(pdfPath)) {
      res.status(404).json({ error: 'Guidebook PDF has not been built yet. Run npm run build:guide.' });
      return;
    }
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', 'attachment; filename="CompostIQ_Guidebook.pdf"');
    res.sendFile(pdfPath);
  });

  return router;
}
