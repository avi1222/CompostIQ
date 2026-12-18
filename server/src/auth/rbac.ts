import crypto from 'node:crypto';
import type { NextFunction, Request, Response } from 'express';
import type { DatabaseSync } from 'node:sqlite';
import { getSessionSecret } from '../config.js';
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

export const SESSION_COOKIE_NAME = 'ciq_session';
const SESSION_TTL_MS = 7 * 24 * 3600 * 1000;

export function signToken(payload: AuthUser): string {
  const data = Buffer.from(
    JSON.stringify({
      sub: payload.id,
      role: payload.role,
      societyId: payload.societyId,
      exp: Date.now() + SESSION_TTL_MS,
    })
  ).toString('base64url');
  const sig = crypto.createHmac('sha256', getSessionSecret()).update(data).digest('base64url');
  return `${data}.${sig}`;
}

export function verifyToken(token: string): { sub: string; exp: number } | null {
  const [data, sig] = token.split('.');
  if (!data || !sig) return null;
  const expected = crypto.createHmac('sha256', getSessionSecret()).update(data).digest('base64url');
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

export function parseCookies(cookieHeader: string | undefined): Record<string, string> {
  const result: Record<string, string> = {};
  if (!cookieHeader) return result;
  for (const part of cookieHeader.split(';')) {
    const idx = part.indexOf('=');
    if (idx <= 0) continue;
    const key = part.slice(0, idx).trim();
    const val = part.slice(idx + 1).trim();
    try {
      result[key] = decodeURIComponent(val);
    } catch {
      result[key] = val;
    }
  }
  return result;
}

export function isSecureRequest(req: Request): boolean {
  if (process.env.COOKIE_SECURE === 'true') return true;
  if (process.env.COOKIE_SECURE === 'false') return false;
  return (
    process.env.NODE_ENV === 'production' ||
    req.secure ||
    req.headers['x-forwarded-proto'] === 'https'
  );
}

export function setSessionCookie(res: Response, req: Request, token: string): void {
  res.cookie(SESSION_COOKIE_NAME, token, {
    httpOnly: true,
    sameSite: 'lax',
    secure: isSecureRequest(req),
    path: '/',
    maxAge: SESSION_TTL_MS,
  });
}

export function clearSessionCookie(res: Response, req?: Request): void {
  res.clearCookie(SESSION_COOKIE_NAME, {
    httpOnly: true,
    sameSite: 'lax',
    secure: req ? isSecureRequest(req) : process.env.NODE_ENV === 'production',
    path: '/',
  });
}

// In-memory sliding-window rate limiter for auth endpoints
const rateBuckets = new Map<string, { count: number; resetAt: number }>();

export function resetRateLimits(): void {
  rateBuckets.clear();
}

export function createLoginRateLimiter(options?: { windowMs?: number; maxAttempts?: number }) {
  const windowMs = options?.windowMs ?? 15 * 60 * 1000;
  const maxAttempts = options?.maxAttempts ?? 15;

  return (req: Request, res: Response, next: NextFunction): void => {
    const ip = req.ip || req.socket?.remoteAddress || 'unknown';
    const key = `login:${ip}`;
    const now = Date.now();
    const entry = rateBuckets.get(key);
    if (!entry || now > entry.resetAt) {
      rateBuckets.set(key, { count: 1, resetAt: now + windowMs });
      next();
      return;
    }
    entry.count += 1;
    if (entry.count > maxAttempts) {
      const retryAfterSec = Math.max(1, Math.ceil((entry.resetAt - now) / 1000));
      res.setHeader('Retry-After', String(retryAfterSec));
      res.status(429).json({
        error: `Too many login attempts. Please wait ${retryAfterSec}s before trying again.`,
      });
      return;
    }
    next();
  };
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
    const cookies = parseCookies(req.headers.cookie);
    if (cookies[SESSION_COOKIE_NAME]) {
      return cookies[SESSION_COOKIE_NAME];
    }
    const authHeader = req.headers.authorization;
    if (authHeader?.startsWith('Bearer ')) {
      return authHeader.slice(7).trim();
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
