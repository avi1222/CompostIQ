import React, { createContext, useCallback, useContext, useEffect, useState } from 'react';
import { apiFetch, getStoredToken, setStoredToken, type AuthUser, type UserRole } from '../api/client';

interface AuthContextValue {
  user: AuthUser | null;
  token: string | null;
  loading: boolean;
  activeUnitId: string;
  setActiveUnitId: (unitId: string) => void;
  switchRole: (role: UserRole, societyId?: string) => Promise<void>;
  loginWithCredentials: (email: string, password: string) => Promise<void>;
  logout: () => void;
}

const AuthContext = createContext<AuthContextValue | null>(null);

export function AuthProvider({ children }: { children: React.ReactNode }) {
  const [user, setUser] = useState<AuthUser | null>(null);
  const [token, setToken] = useState<string | null>(getStoredToken());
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

  const switchRole = useCallback(
    async (role: UserRole, societyId?: string) => {
      const data = await apiFetch<{ token: string; user: AuthUser }>('/api/auth/demo-login', {
        method: 'POST',
        body: JSON.stringify({ role, societyId }),
        tokenOverride: null,
      });
      setStoredToken(data.token);
      setToken(data.token);
      setUser(data.user);
      syncDefaultUnit(data.user);
    },
    [syncDefaultUnit]
  );

  const loginWithCredentials = useCallback(
    async (email: string, password: string) => {
      const data = await apiFetch<{ token: string; user: AuthUser }>('/api/auth/login', {
        method: 'POST',
        body: JSON.stringify({ email, password }),
        tokenOverride: null,
      });
      setStoredToken(data.token);
      setToken(data.token);
      setUser(data.user);
      syncDefaultUnit(data.user);
    },
    [syncDefaultUnit]
  );

  const logout = useCallback(() => {
    setStoredToken(null);
    setToken(null);
    setUser(null);
  }, []);

  useEffect(() => {
    let mounted = true;
    async function init() {
      const existing = getStoredToken();
      if (existing) {
        try {
          const me = await apiFetch<{ user: AuthUser }>('/api/auth/me', { tokenOverride: existing });
          if (mounted) {
            setUser(me.user);
            setToken(existing);
            syncDefaultUnit(me.user);
            setLoading(false);
            return;
          }
        } catch {
          setStoredToken(null);
        }
      }
      // Auto sign-in as Society Admin on initial load for seamless judge/demo experience
      try {
        await switchRole('society_admin');
      } finally {
        if (mounted) setLoading(false);
      }
    }
    init();
    return () => {
      mounted = false;
    };
  }, [switchRole, syncDefaultUnit]);

  return (
    <AuthContext.Provider
      value={{
        user,
        token,
        loading,
        activeUnitId,
        setActiveUnitId,
        switchRole,
        loginWithCredentials,
        logout,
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
