import React, { useState } from 'react';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import {
  Activity,
  BarChart3,
  Building2,
  Cpu,
  Layers,
  LogIn,
  PackageCheck,
  QrCode,
  ShoppingBag,
  X,
} from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import type { UserRole } from '../api/client';

const ROLE_META: Record<UserRole, { label: string; short: string; defaultRoute: string }> = {
  society_admin: { label: 'Society Admin', short: 'Admin', defaultRoute: '/' },
  operator: { label: 'Operator', short: 'Operator', defaultRoute: '/' },
  resident: { label: 'Resident', short: 'Resident', defaultRoute: '/intake' },
  buyer: { label: 'Buyer', short: 'Buyer', defaultRoute: '/marketplace' },
  platform_admin: { label: 'Platform Admin', short: 'Platform', defaultRoute: '/admin' },
};

export function Layout({ children }: { children: React.ReactNode }) {
  const { user, switchRole, loginWithCredentials, activeUnitId } = useAuth();
  const location = useLocation();
  const navigate = useNavigate();
  const [loginOpen, setLoginOpen] = useState(false);
  const [email, setEmail] = useState('ramesh@shantiniketan.in');
  const [password, setPassword] = useState('compostiq2026');
  const [loginError, setLoginError] = useState('');

  const role = user?.role ?? 'society_admin';

  const navItems = [
    { to: '/', label: 'Live Twin', icon: Activity, roles: ['society_admin', 'operator', 'resident', 'platform_admin'] },
    { to: '/intake', label: 'Intake', icon: QrCode, roles: ['society_admin', 'operator', 'resident', 'platform_admin'] },
    { to: '/batches', label: 'Batches', icon: Layers, roles: ['society_admin', 'operator', 'resident', 'platform_admin'] },
    { to: '/marketplace', label: 'Marketplace', icon: ShoppingBag, roles: ['society_admin', 'operator', 'buyer', 'platform_admin'] },
    { to: '/impact', label: 'Impact', icon: BarChart3, roles: ['society_admin', 'operator', 'resident', 'platform_admin'] },
    { to: '/iot', label: 'ESP32 / IoT', icon: Cpu, roles: ['society_admin', 'operator', 'platform_admin'] },
    { to: '/admin', label: 'Multi-Society', icon: Building2, roles: ['platform_admin'] },
  ].filter((item) => item.roles.includes(role));

  async function handleRoleChange(nextRole: UserRole) {
    await switchRole(nextRole);
    const targetRoute = ROLE_META[nextRole].defaultRoute;
    const allowedRoutes = navItems.map((n) => n.to);
    if (nextRole === 'buyer') {
      navigate('/marketplace');
    } else if (nextRole === 'platform_admin') {
      navigate('/admin');
    } else if (!allowedRoutes.includes(location.pathname)) {
      navigate(targetRoute);
    }
  }

  async function handleCredentialSubmit(e: React.FormEvent) {
    e.preventDefault();
    setLoginError('');
    try {
      await loginWithCredentials(email, password);
      setLoginOpen(false);
    } catch (err) {
      setLoginError(err instanceof Error ? err.message : 'Login failed');
    }
  }

  return (
    <div className="min-h-screen bg-[#EFEBDD] text-[#1F3D2F] flex flex-col">
      {/* Top Bar */}
      <header className="sticky top-0 z-30 border-b border-[#8FA68C] bg-[#EFEBDD]/95 backdrop-blur">
        <div className="mx-auto flex max-w-7xl flex-wrap items-center justify-between gap-3 px-4 py-3">
          <div className="flex items-center gap-3">
            <Link to={role === 'buyer' ? '/marketplace' : '/'} className="flex items-center gap-2.5">
              <div className="flex h-9 w-9 items-center justify-center rounded-xl bg-[#1F3D2F] text-[#EFEBDD]">
                <PackageCheck className="h-5 w-5" />
              </div>
              <div>
                <div className="font-display text-lg font-bold leading-tight text-[#1F3D2F]">
                  CompostIQ
                </div>
                <div className="text-[11px] font-medium text-[#5A4632]">
                  Virtual Twin · {activeUnitId === 'CIQ-UNIT-02' ? 'Greenview, Pune' : 'Shanti Niketan, Mumbai'}
                </div>
              </div>
            </Link>
          </div>

          {/* Desktop Navigation */}
          <nav className="hidden md:flex items-center gap-1" aria-label="Primary">
            {navItems.map((item) => {
              const Icon = item.icon;
              const active =
                item.to === '/'
                  ? location.pathname === '/'
                  : location.pathname.startsWith(item.to);
              return (
                <Link
                  key={item.to}
                  to={item.to}
                  className={`flex items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-[13px] font-medium whitespace-nowrap transition-colors ${
                    active
                      ? 'bg-[#1F3D2F] text-[#EFEBDD]'
                      : 'text-[#1F3D2F] hover:bg-[#A9BBA3]/45'
                  }`}
                >
                  <Icon className="h-4 w-4" />
                  <span>{item.label}</span>
                </Link>
              );
            })}
          </nav>

          {/* Role Switcher & Auth */}
          <div className="flex items-center gap-2">
            <div className="flex items-center gap-1.5 rounded-lg border border-[#8FA68C] bg-[#A9BBA3]/30 px-2.5 py-1">
              <label htmlFor="role-select" className="text-xs font-semibold text-[#5A4632]">
                Role:
              </label>
              <select
                id="role-select"
                value={role}
                onChange={(e) => handleRoleChange(e.target.value as UserRole)}
                className="bg-transparent text-xs font-semibold text-[#1F3D2F] focus:outline-none cursor-pointer"
              >
                {Object.entries(ROLE_META).map(([key, meta]) => (
                  <option key={key} value={key}>
                    {meta.label}
                  </option>
                ))}
              </select>
            </div>
            <button
              type="button"
              onClick={() => setLoginOpen(true)}
              className="btn-sage flex items-center gap-1 px-2.5 py-1 text-xs"
              title="Sign in with email & password"
            >
              <LogIn className="h-3.5 w-3.5" />
              <span className="hidden sm:inline">{user ? user.name.split(' ')[0] : 'Sign in'}</span>
            </button>
          </div>
        </div>
      </header>

      {/* Main Content */}
      <main className="mx-auto w-full max-w-7xl flex-1 px-4 py-5">{children}</main>

      {/* Mobile Bottom Navigation (Operator phone-friendly) */}
      <nav
        className="sticky bottom-0 z-30 flex md:hidden items-center justify-around border-t border-[#8FA68C] bg-[#EFEBDD] px-1 py-1.5"
        aria-label="Mobile navigation"
      >
        {navItems.slice(0, 5).map((item) => {
          const Icon = item.icon;
          const active =
            item.to === '/'
              ? location.pathname === '/'
              : location.pathname.startsWith(item.to);
          return (
            <Link
              key={item.to}
              to={item.to}
              className={`flex flex-col items-center gap-0.5 rounded-lg px-2.5 py-1 text-[11px] font-semibold ${
                active ? 'bg-[#1F3D2F] text-[#EFEBDD]' : 'text-[#1F3D2F]'
              }`}
            >
              <Icon className="h-4 w-4" />
              <span>{item.label}</span>
            </Link>
          );
        })}
      </nav>

      {/* Sign-In Modal */}
      {loginOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-[#1F3D2F]/50 p-4">
          <div className="surface-card w-full max-w-md p-5 shadow-xl bg-[#EFEBDD]">
            <div className="flex items-center justify-between border-b border-[#8FA68C] pb-3">
              <h2 className="font-display text-lg font-bold">Sign In to CompostIQ</h2>
              <button
                type="button"
                onClick={() => setLoginOpen(false)}
                className="rounded-lg p-1 text-[#5A4632] hover:bg-[#A9BBA3]/40"
              >
                <X className="h-5 w-5" />
              </button>
            </div>
            <form onSubmit={handleCredentialSubmit} className="mt-4 space-y-3">
              <div>
                <label className="block text-xs font-semibold text-[#5A4632]">Email</label>
                <input
                  type="email"
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  className="mt-1 w-full rounded-lg border border-[#8FA68C] bg-[#EFEBDD] px-3 py-2 text-sm text-[#1F3D2F]"
                  required
                />
              </div>
              <div>
                <label className="block text-xs font-semibold text-[#5A4632]">Password</label>
                <input
                  type="password"
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  className="mt-1 w-full rounded-lg border border-[#8FA68C] bg-[#EFEBDD] px-3 py-2 text-sm text-[#1F3D2F]"
                  required
                />
              </div>
              {loginError && (
                <p className="rounded-lg bg-[#A4543A] px-3 py-2 text-xs font-medium text-[#EFEBDD]">
                  {loginError}
                </p>
              )}
              <div className="rounded-lg border border-[#8FA68C] bg-[#A9BBA3]/25 p-2.5 text-xs text-[#5A4632]">
                Demo password for all seeded accounts: <code className="font-semibold text-[#1F3D2F]">compostiq2026</code>
                <div className="mt-1">
                  admin@shantiniketan.in · ramesh@shantiniketan.in · sharma302@shantiniketan.in · aarav@greenroots.in · platform@compostiq.io
                </div>
              </div>
              <button type="submit" className="btn-forest w-full py-2 text-sm">
                Sign In
              </button>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
