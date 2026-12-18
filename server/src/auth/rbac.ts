import crypto from 'node:crypto';
import type { NextFunction, Request, Response } from 'express';
import type { DatabaseSync } from 'node:sqlite';
import type { UserRole, UserRow } from '../types.js';

export interface AuthUser {
  id: string;
  name: string;
  email: string;
  role: UserRole;
  societyId: string | null;
  flatNumber: string | null;
  wing: string | null;
  rfidTag: string | null;
  location: string | null;
}

declare global {
  namespace Express {
    interface Request {
      user?: AuthUser;
    }
  }
}

const SESSION_SECRET =
  process.env.SESSION_SECRET || 'compostiq-dev-ephemeral-secret-not-for-prod';

export function signToken(payload: AuthUser): string {
  const data = Buffer.from(
    JSON.stringify({
      sub: payload.id,
      role: payload.role,
      societyId: payload.societyId,
      exp: Date.now() + 7 * 24 * 3600 * 1000,
    })
  ).toString('base64url');
  const sig = crypto.createHmac('sha256', SESSION_SECRET).update(data).digest('base64url');
  return `${data}.${sig}`;
}

export function verifyToken(token: string): { sub: string; exp: number } | null {
  const [data, sig] = token.split('.');
  if (!data || !sig) return null;
  const expected = crypto.createHmac('sha256', SESSION_SECRET).update(data).digest('base64url');
  const sigBuf = Buffer.from(sig);
  const expBuf = Buffer.from(expected);
  if (sigBuf.length !== expBuf.length || !crypto.timingSafeEqual(sigBuf, expBuf)) {
    return null;
  }
  try {
    const parsed = JSON.parse(Buffer.from(data, 'base64url').toString('utf8')) as {
      sub: string;
      exp: number;
    };
    if (Date.now() > parsed.exp) return null;
    return parsed;
  } catch {
    return null;
  }
}

export function toAuthUser(row: UserRow): AuthUser {
  return {
    id: row.id,
    name: row.name,
    email: row.email,
    role: row.role,
    societyId: row.society_id,
    flatNumber: row.flat_number,
    wing: row.wing,
    rfidTag: row.rfid_tag,
    location: row.location,
  };
}

export function createAuthMiddleware(db: DatabaseSync) {
  function extractToken(req: Request): string | null {
    const authHeader = req.headers.authorization;
    if (authHeader?.startsWith('Bearer ')) {
      return authHeader.slice(7).trim();
    }
    if (typeof req.query.token === 'string' && req.query.token.length > 0) {
      return req.query.token;
    }
    return null;
  }

  function authenticate(req: Request, res: Response, next: NextFunction): void {
    const token = extractToken(req);
    if (!token) {
      res.status(401).json({ error: 'Authentication required' });
      return;
    }
    const decoded = verifyToken(token);
    if (!decoded) {
      res.status(401).json({ error: 'Invalid or expired session token' });
      return;
    }
    const row = db.prepare('SELECT * FROM users WHERE id = ?').get(decoded.sub) as UserRow | undefined;
    if (!row) {
      res.status(401).json({ error: 'User not found' });
      return;
    }
    req.user = toAuthUser(row);
    next();
  }

  function requireRole(...allowedRoles: UserRole[]) {
    return (req: Request, res: Response, next: NextFunction): void => {
      if (!req.user) {
        res.status(401).json({ error: 'Authentication required' });
        return;
      }
      if (!allowedRoles.includes(req.user.role)) {
        res.status(403).json({
          error: `Role '${req.user.role}' is not authorized for this operation.`,
          requiredRoles: allowedRoles,
        });
        return;
      }
      next();
    };
  }

  function assertSocietyScope(req: Request, res: Response, targetSocietyId: string): boolean {
    if (!req.user) {
      res.status(401).json({ error: 'Authentication required' });
      return false;
    }
    if (req.user.role === 'platform_admin') return true;
    if (req.user.societyId !== targetSocietyId) {
      res.status(403).json({
        error: 'Access denied: cross-society resource access is restricted to Platform Admin.',
      });
      return false;
    }
    return true;
  }

  return { authenticate, requireRole, assertSocietyScope };
}
