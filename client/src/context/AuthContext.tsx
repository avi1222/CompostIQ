import React, { createContext, useCallback, useContext, useEffect, useState } from 'react';
import { apiFetch, type AuthUser, type UserRole } from '../api/client';

interface AuthContextValue {
  user: AuthUser | null;
  loading: boolean;
  demoMode: boolean;
  activeUnitId: string;
  setActiveUnitId: (unitId: string) => void;
  demoLogin: (role: UserRole, societyId?: string) => Promise<AuthUser>;
  loginWithCredentials: (email: string, password: string) => Promise<AuthUser>;
  logout: () => Promise<void>;
  changePassword: (currentPassword: string, newPassword: string) => Promise<void>;
}

const AuthContext = createContext<AuthContextValue | null>(null);

export function getLandingRoute(role: UserRole): string {
  switch (role) {
    case 'resident':
      return '/intake';
    case 'buyer':
      return '/marketplace';
    case 'platform_admin':
      return '/admin';
    case 'operator':
    case 'society_admin':
    default:
      return '/';
  }
}

export function AuthProvider({ children }: { children: React.ReactNode }) {
  const [user, setUser] = useState<AuthUser | null>(null);
  const [demoMode, setDemoMode] = useState<boolean>(false);
  const [loading, setLoading] = useState(true);
  const [activeUnitId, setActiveUnitId] = useState<string>('CIQ-UNIT-01');

  const syncDefaultUnit = useCallback((u: AuthUser | null) => {
    if (!u) return;
    if (u.societyId === 'soc-greenview') {
      setActiveUnitId('CIQ-UNIT-02');
    } else if (u.societyId === 'soc-shanti') {
      setActiveUnitId('CIQ-UNIT-01');
    }
  }, []);

  const demoLogin = useCallback(
    async (role: UserRole, societyId?: string): Promise<AuthUser> => {
      const data = await apiFetch<{ user: AuthUser }>('/api/auth/demo-login', {
        method: 'POST',
        body: JSON.stringify({ role, societyId }),
      });
      setUser(data.user);
      syncDefaultUnit(data.user);
      return data.user;
    },
    [syncDefaultUnit]
  );

  const loginWithCredentials = useCallback(
    async (email: string, password: string): Promise<AuthUser> => {
      const data = await apiFetch<{ user: AuthUser }>('/api/auth/login', {
        method: 'POST',
        body: JSON.stringify({ email, password }),
      });
      setUser(data.user);
      syncDefaultUnit(data.user);
      return data.user;
    },
    [syncDefaultUnit]
  );

  const logout = useCallback(async () => {
    try {
      await apiFetch('/api/auth/logout', { method: 'POST' });
    } catch {
      // ignore network failures during logout
    }
    setUser(null);
  }, []);

  const changePassword = useCallback(async (currentPassword: string, newPassword: string) => {
    await apiFetch('/api/auth/change-password', {
      method: 'POST',
      body: JSON.stringify({ currentPassword, newPassword }),
    });
  }, []);

  useEffect(() => {
    let mounted = true;
    async function init() {
      try {
        const cfg = await apiFetch<{ demoMode: boolean }>('/api/config/public');
        if (mounted) setDemoMode(Boolean(cfg.demoMode));
      } catch {
        // default false
      }

      try {
        const me = await apiFetch<{ user: AuthUser }>('/api/auth/me');
        if (mounted) {
          setUser(me.user);
          syncDefaultUnit(me.user);
        }
      } catch {
        if (mounted) setUser(null);
      } finally {
        if (mounted) setLoading(false);
      }
    }
    init();
    return () => {
      mounted = false;
    };
  }, [syncDefaultUnit]);

  return (
    <AuthContext.Provider
      value={{
        user,
        loading,
        demoMode,
        activeUnitId,
        setActiveUnitId,
        demoLogin,
        loginWithCredentials,
        logout,
        changePassword,
      }}
    >
      {children}
    </AuthContext.Provider>
  );
}

export function useAuth() {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error('useAuth must be used inside AuthProvider');
  return ctx;
}
