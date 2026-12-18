import crypto from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import type { DeviceKeyRow, UnitRow } from '../types.js';

export function generateDeviceKey(): string {
  return `ciq_${crypto.randomBytes(24).toString('hex')}`;
}

export function hashDeviceKey(rawKey: string): string {
  return crypto.createHash('sha256').update(rawKey).digest('hex');
}

export function sanitizeKeyMeta(row: DeviceKeyRow) {
  return {
    id: row.id,
    unitId: row.unit_id,
    label: row.label,
    keyPrefix: row.key_prefix,
    status: row.status,
    createdBy: row.created_by,
    createdAt: row.created_at,
    revokedAt: row.revoked_at,
    lastUsedAt: row.last_used_at,
  };
}

export function provisionDeviceKey(
  db: DatabaseSync,
  unitId: string,
  label: string,
  createdBy: string,
  explicitPlaintextKey?: string
) {
  const rawKey = explicitPlaintextKey ?? generateDeviceKey();
  const keyHash = hashDeviceKey(rawKey);
  const id = `DK-${crypto.randomBytes(6).toString('hex')}`;
  const prefix = `${rawKey.slice(0, 10)}...`;
  const nowIso = new Date().toISOString();

  db.prepare(`
    INSERT INTO device_keys (id, unit_id, label, key_prefix, key_hash, status, created_by, created_at)
    VALUES (?, ?, ?, ?, ?, 'ACTIVE', ?, ?)
  `).run(id, unitId, label, prefix, keyHash, createdBy, nowIso);

  const created = db.prepare('SELECT * FROM device_keys WHERE id = ?').get(id) as unknown as DeviceKeyRow;
  return {
    key: sanitizeKeyMeta(created),
    plaintextKey: rawKey,
  };
}

export function rotateDeviceKey(db: DatabaseSync, unitId: string, keyId: string, actorName: string) {
  const existing = db
    .prepare('SELECT * FROM device_keys WHERE id = ? AND unit_id = ?')
    .get(keyId, unitId) as DeviceKeyRow | undefined;
  if (!existing) return null;

  const nowIso = new Date().toISOString();
  db.prepare("UPDATE device_keys SET status = 'REVOKED', revoked_at = ? WHERE id = ?").run(nowIso, keyId);
  return provisionDeviceKey(db, unitId, `${existing.label} (Rotated)`, actorName);
}

export function revokeDeviceKey(db: DatabaseSync, unitId: string, keyId: string): boolean {
  const nowIso = new Date().toISOString();
  const res = db
    .prepare("UPDATE device_keys SET status = 'REVOKED', revoked_at = ? WHERE id = ? AND unit_id = ? AND status = 'ACTIVE'")
    .run(nowIso, keyId, unitId);
  return Number(res.changes) > 0;
}

export function authenticateDeviceKey(
  db: DatabaseSync,
  rawKey: string
): { keyRow: DeviceKeyRow; unit: UnitRow } | null {
  if (!rawKey) return null;
  const keyHash = hashDeviceKey(rawKey.trim());
  const keyRow = db
    .prepare("SELECT * FROM device_keys WHERE key_hash = ? AND status = 'ACTIVE'")
    .get(keyHash) as DeviceKeyRow | undefined;
  if (!keyRow) return null;

  const unit = db.prepare('SELECT * FROM units WHERE id = ?').get(keyRow.unit_id) as UnitRow | undefined;
  if (!unit) return null;

  db.prepare('UPDATE device_keys SET last_used_at = ? WHERE id = ?').run(new Date().toISOString(), keyRow.id);
  return { keyRow, unit };
}
