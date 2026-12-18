export type UserRole =
  | 'society_admin'
  | 'operator'
  | 'resident'
  | 'buyer'
  | 'platform_admin';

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

const TOKEN_KEY = 'compostiq_token';

export function getStoredToken(): string | null {
  return localStorage.getItem(TOKEN_KEY);
}

export function setStoredToken(token: string | null): void {
  if (token) {
    localStorage.setItem(TOKEN_KEY, token);
  } else {
    localStorage.removeItem(TOKEN_KEY);
  }
}

export class ApiError extends Error {
  status: number;
  data: Record<string, unknown>;
  constructor(status: number, message: string, data: Record<string, unknown> = {}) {
    super(message);
    this.status = status;
    this.data = data;
  }
}

export async function apiFetch<T>(
  url: string,
  options: RequestInit & { tokenOverride?: string | null } = {}
): Promise<T> {
  const token = options.tokenOverride !== undefined ? options.tokenOverride : getStoredToken();
  const headers = new Headers(options.headers);
  if (token && !headers.has('Authorization')) {
    headers.set('Authorization', `Bearer ${token}`);
  }
  if (options.body && !headers.has('Content-Type')) {
    headers.set('Content-Type', 'application/json');
  }

  const res = await fetch(url, { ...options, headers });
  const text = await res.text();
  let json: Record<string, unknown> = {};
  try {
    json = text ? (JSON.parse(text) as Record<string, unknown>) : {};
  } catch {
    json = { error: text };
  }

  if (!res.ok) {
    const msg =
      (typeof json.error === 'string' && json.error) ||
      (typeof json.reason === 'string' && json.reason) ||
      `Request failed (${res.status})`;
    throw new ApiError(res.status, msg, json);
  }

  return json as T;
}
