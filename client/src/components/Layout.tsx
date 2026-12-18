import React, { useState } from 'react';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import {
  Activity,
  AlertOctagon,
  BarChart3,
  BookOpen,
  Bot,
  Building2,
  Cpu,
  KeyRound,
  Layers,
  LogOut,
  PackageCheck,
  QrCode,
  ShoppingBag,
  Wrench,
  X,
} from 'lucide-react';
import { getLandingRoute, useAuth } from '../context/AuthContext';
import type { UserRole } from '../api/client';
import { ChatWidget } from './ChatWidget';

const ROLE_META: Record<UserRole, { label: string; short: string }> = {
  society_admin: { label: 'Society Admin', short: 'Admin' },
  operator: { label: 'Operator', short: 'Operator' },
  resident: { label: 'Resident', short: 'Resident' },
  buyer: { label: 'Buyer', short: 'Buyer' },
  platform_admin: { label: 'Platform Admin', short: 'Platform' },
};

export function Layout({ children }: { children: React.ReactNode }) {
  const { user, demoMode, logout, changePassword, activeUnitId } = useAuth();
  const location = useLocation();
  const navigate = useNavigate();
  const [pwOpen, setPwOpen] = useState(false);
  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [pwMsg, setPwMsg] = useState<{ ok: boolean; text: string } | null>(null);

  const role = user?.role ?? 'resident';

  const navItems = [
    { to: '/', label: 'Live Twin', icon: Activity, roles: ['society_admin', 'operator', 'resident', 'platform_admin'] },
    { to: '/intake', label: 'Intake', icon: QrCode, roles: ['society_admin', 'operator', 'resident', 'platform_admin'] },
    { to: '/batches', label: 'Batches', icon: Layers, roles: ['society_admin', 'operator', 'resident', 'platform_admin'] },
    { to: '/marketplace', label: 'Marketplace', icon: ShoppingBag, roles: ['society_admin', 'operator', 'buyer', 'platform_admin'] },
    { to: '/impact', label: 'Impact', icon: BarChart3, roles: ['society_admin', 'operator', 'resident', 'platform_admin'] },
    { to: '/autopilot', label: 'Autopilot', icon: Bot, roles: ['society_admin', 'operator', 'platform_admin'] },
    { to: '/iot', label: 'ESP32 / IoT', icon: Cpu, roles: ['society_admin', 'operator', 'platform_admin'] },
    { to: '/bringup', label: 'Bring-up', icon: Wrench, roles: ['society_admin', 'operator', 'platform_admin'] },
    { to: '/admin', label: 'Multi-Society', icon: Building2, roles: ['platform_admin'] },
    { to: '/guide', label: 'Guide', icon: BookOpen, roles: ['society_admin', 'operator', 'resident', 'buyer', 'platform_admin'] },
  ].filter((item) => item.roles.includes(role));

  const canOperate = role === 'operator' || role === 'society_admin' || role === 'platform_admin';

  async function triggerQuickEmergencyStop() {
    const endpoint =
      role === 'platform_admin' ? '/api/platform/emergency-stop' : `/api/units/${activeUnitId}/emergency-stop`;
    await fetch(endpoint, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      credentials: 'include',
      body: JSON.stringify({ active: true, reason: 'Header Emergency Stop engaged' }),
    });
    window.dispatchEvent(new CustomEvent('ciq-estop-changed'));
  }

  async function handleLogout() {
    await logout();
    navigate('/login', { replace: true });
  }

  async function handlePasswordSubmit(e: React.FormEvent) {
    e.preventDefault();
    setPwMsg(null);
    try {
      await changePassword(currentPassword, newPassword);
      setCurrentPassword('');
      setNewPassword('');
      setPwMsg({ ok: true, text: 'Password updated successfully.' });
    } catch (err) {
      setPwMsg({ ok: false, text: err instanceof Error ? err.message : 'Unable to change password' });
    }
  }

  return (
    <div className="min-h-screen bg-[#EFEBDD] text-[#1F3D2F] flex flex-col">
      {/* Top Bar */}
      <header className="sticky top-0 z-30 border-b border-[#8FA68C] bg-[#EFEBDD]/95 backdrop-blur">
        <div className="mx-auto flex max-w-7xl flex-wrap items-center justify-between gap-3 px-4 py-3">
          <div className="flex items-center gap-3">
            <Link to={getLandingRoute(role)} className="flex items-center gap-2.5">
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

          {/* Authenticated User Pill + E-Stop + Password + Logout */}
          <div className="flex items-center gap-2">
            {canOperate && (
              <button
                type="button"
                onClick={triggerQuickEmergencyStop}
                data-testid="header-estop-btn"
                className="btn-terracotta flex items-center gap-1 px-2.5 py-1 text-xs"
                title="Emergency Stop all actuators and automation"
              >
                <AlertOctagon className="h-3.5 w-3.5" />
                <span className="hidden sm:inline">E-Stop</span>
              </button>
            )}
            {user && (
              <div className="flex items-center gap-1.5 rounded-lg border border-[#8FA68C] bg-[#A9BBA3]/30 px-2.5 py-1 text-xs">
                <span className="font-bold text-[#1F3D2F]">{user.name}</span>
                <span className="rounded bg-[#1F3D2F] px-1.5 py-0.5 text-[10px] font-semibold text-[#EFEBDD]">
                  {ROLE_META[user.role].label}
                </span>
              </div>
            )}
            <button
              type="button"
              onClick={() => {
                setPwMsg(null);
                setPwOpen(true);
              }}
              className="btn-sage flex items-center gap-1 px-2.5 py-1 text-xs"
              title="Change Password"
            >
              <KeyRound className="h-3.5 w-3.5" />
              <span className="hidden sm:inline">Password</span>
            </button>
            <button
              type="button"
              onClick={handleLogout}
              className="btn-forest flex items-center gap-1 px-2.5 py-1 text-xs"
              title="Sign Out"
            >
              <LogOut className="h-3.5 w-3.5" />
              <span className="hidden sm:inline">Logout</span>
            </button>
          </div>
        </div>
      </header>

      {/* Ephemeral-disk Demo Notice */}
      {demoMode && (
        <div
          data-testid="demo-reset-banner"
          className="border-b border-[#8FA68C] bg-[#A9BBA3]/35 px-4 py-1.5 text-center text-[11px] font-semibold text-[#1F3D2F]"
        >
          Demo Mode · Sample data resets on server restart (use Local Hardware Mode on your laptop for physical ESP32 testing).
        </div>
      )}

      {/* Main Content */}
      <main className="mx-auto w-full max-w-7xl flex-1 px-4 py-5">{children}</main>

      <ChatWidget />

      {/* Mobile Bottom Navigation */}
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

      {/* Change Password Modal */}
      {pwOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-[#1F3D2F]/50 p-4">
          <div className="surface-card w-full max-w-md p-5 shadow-xl bg-[#EFEBDD]">
            <div className="flex items-center justify-between border-b border-[#8FA68C] pb-3">
              <h2 className="font-display text-lg font-bold">Change Password</h2>
              <button
                type="button"
                onClick={() => setPwOpen(false)}
                className="rounded-lg p-1 text-[#5A4632] hover:bg-[#A9BBA3]/40"
              >
                <X className="h-5 w-5" />
              </button>
            </div>
            <form onSubmit={handlePasswordSubmit} className="mt-4 space-y-3">
              <div>
                <label className="block text-xs font-semibold text-[#5A4632]">Current Password</label>
                <input
                  type="password"
                  value={currentPassword}
                  onChange={(e) => setCurrentPassword(e.target.value)}
                  className="mt-1 w-full rounded-lg border border-[#8FA68C] bg-[#EFEBDD] px-3 py-2 text-sm text-[#1F3D2F]"
                  required
                />
              </div>
              <div>
                <label className="block text-xs font-semibold text-[#5A4632]">
                  New Password (min 8 characters)
                </label>
                <input
                  type="password"
                  minLength={8}
                  value={newPassword}
                  onChange={(e) => setNewPassword(e.target.value)}
                  className="mt-1 w-full rounded-lg border border-[#8FA68C] bg-[#EFEBDD] px-3 py-2 text-sm text-[#1F3D2F]"
                  required
                />
              </div>
              {pwMsg && (
                <p
                  className={`rounded-lg px-3 py-2 text-xs font-medium ${
                    pwMsg.ok
                      ? 'border border-[#1F3D2F] bg-[#A9BBA3]/45 text-[#1F3D2F]'
                      : 'bg-[#A4543A] text-[#EFEBDD]'
                  }`}
                >
                  {pwMsg.text}
                </p>
              )}
              <button type="submit" className="btn-forest w-full py-2 text-sm">
                Update Password
              </button>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
