import type { DatabaseSync } from 'node:sqlite';
import type { SocietyRow, UnitRow, UserRow } from '../types.js';

/**
 * Storage abstraction so SQLite can be swapped for PostgreSQL later
 * without rewriting domain or route feature logic.
 */
export interface ICompostRepository {
  readonly driver: 'sqlite' | 'postgres';
  ping(): boolean;
  getUserByEmail(email: string): UserRow | undefined;
  getUserById(id: string): UserRow | undefined;
  listSocieties(): SocietyRow[];
  getUnitById(unitId: string): UnitRow | undefined;
  listUnitsBySociety(societyId: string): UnitRow[];
}

export class SqliteCompostRepository implements ICompostRepository {
  readonly driver = 'sqlite' as const;
  private readonly db: DatabaseSync;

  constructor(db: DatabaseSync) {
    this.db = db;
  }

  ping(): boolean {
    const row = this.db.prepare('SELECT 1 as ok').get() as { ok: number } | undefined;
    return row?.ok === 1;
  }

  getUserByEmail(email: string): UserRow | undefined {
    return this.db
      .prepare('SELECT * FROM users WHERE LOWER(email) = ?')
      .get(email.trim().toLowerCase()) as UserRow | undefined;
  }

  getUserById(id: string): UserRow | undefined {
    return this.db.prepare('SELECT * FROM users WHERE id = ?').get(id) as UserRow | undefined;
  }

  listSocieties(): SocietyRow[] {
    return this.db.prepare('SELECT * FROM societies ORDER BY name ASC').all() as unknown as SocietyRow[];
  }

  getUnitById(unitId: string): UnitRow | undefined {
    return this.db.prepare('SELECT * FROM units WHERE id = ?').get(unitId) as UnitRow | undefined;
  }

  listUnitsBySociety(societyId: string): UnitRow[] {
    return this.db
      .prepare('SELECT * FROM units WHERE society_id = ? ORDER BY id ASC')
      .all(societyId) as unknown as UnitRow[];
  }
}
