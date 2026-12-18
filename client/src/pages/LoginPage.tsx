import React, { useState } from 'react';
import { Navigate, useNavigate } from 'react-router-dom';
import {
  Building2,
  KeyRound,
  LogIn,
  PackageCheck,
  ShieldCheck,
  ShoppingBag,
  UserCheck,
  Users,
  Wrench,
} from 'lucide-react';
import { getLandingRoute, useAuth } from '../context/AuthContext';
import type { UserRole } from '../api/client';

const DEMO_CARDS: Array<{
  role: UserRole;
  title: string;
  name: string;
  scope: string;
  icon: React.ComponentType<{ className?: string }>;
}> = [
  {
    role: 'resident',
    title: 'Resident',
    name: 'Mrs. Sharma (Flat 302)',
    scope: 'Waste intake drop, read-only twin & society impact',
    icon: Users,
  },
  {
    role: 'operator',
    title: 'Operator',
    name: 'Ramesh Bhai',
    scope: 'Unit actuators, interlocks, inspection, approval & harvest',
    icon: Wrench,
  },
  {
    role: 'society_admin',
    title: 'Society Admin',
    name: 'Meera Kulkarni',
    scope: 'Full Shanti Niketan unit, settings, user resets & listings',
    icon: ShieldCheck,
  },
  {
    role: 'buyer',
    title: 'Buyer',
    name: 'Aarav Patel (GreenRoots)',
    scope: 'Verified compost marketplace, orders & QR passports',
    icon: ShoppingBag,
  },
  {
    role: 'platform_admin',
    title: 'Platform Admin',
    name: 'Avishkar Shinde',
    scope: 'Multi-society oversight, onboarding & device provisioning',
    icon: Building2,
  },
];

export function LoginPage() {
  const { user, demoMode, loginWithCredentials, demoLogin } = useAuth();
  const navigate = useNavigate();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  if (user) {
    return <Navigate to={getLandingRoute(user.role)} replace />;
  }

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    setBusy(true);
    try {
      const loggedIn = await loginWithCredentials(email, password);
      navigate(getLandingRoute(loggedIn.role), { replace: true });
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Login failed');
    } finally {
      setBusy(false);
    }
  }

  async function handleDemoClick(role: UserRole) {
    setError(null);
    setBusy(true);
    try {
      const loggedIn = await demoLogin(role);
      navigate(getLandingRoute(loggedIn.role), { replace: true });
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Demo login failed');
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="min-h-screen bg-[#EFEBDD] text-[#1F3D2F] flex flex-col items-center justify-center p-4">
      <div className="w-full max-w-4xl space-y-6">
        {/* Brand Header */}
        <div className="flex flex-col items-center text-center space-y-2">
          <div className="flex h-12 w-12 items-center justify-center rounded-2xl bg-[#1F3D2F] text-[#EFEBDD] shadow-sm">
            <PackageCheck className="h-6 w-6" />
          </div>
          <h1 className="font-display text-2xl sm:text-3xl font-bold text-[#1F3D2F]">
            CompostIQ Virtual Twin
          </h1>
          <p className="text-xs sm:text-sm text-[#5A4632] max-w-lg">
            AI-Powered IoT Smart Dustbin &amp; Decentralized Organic Waste-to-Compost Platform · Blueprint{' '}
            <code className="font-semibold">CIQ-BP-003 Rev 4</code>
          </p>
        </div>

        <div className={`grid gap-5 ${demoMode ? 'grid-cols-1 lg:grid-cols-12' : 'max-w-md mx-auto w-full'}`}>
          {/* Email + Password Card */}
          <form
            onSubmit={handleSubmit}
            className={`surface-card p-6 space-y-4 ${demoMode ? 'lg:col-span-5' : ''}`}
          >
            <div className="flex items-center gap-2 border-b border-[#8FA68C] pb-3">
              <KeyRound className="h-4 w-4 text-[#1F3D2F]" />
              <h2 className="font-display text-lg font-bold text-[#1F3D2F]">Sign In</h2>
            </div>

            <div className="space-y-3">
              <div>
                <label htmlFor="login-email" className="block text-xs font-semibold text-[#5A4632]">
                  Email Address
                </label>
                <input
                  id="login-email"
                  name="email"
                  type="email"
                  autoComplete="username"
                  required
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  placeholder="name@society.in"
                  className="mt-1 w-full rounded-lg border border-[#8FA68C] bg-[#EFEBDD] px-3 py-2 text-sm text-[#1F3D2F] focus:outline-none focus:ring-2 focus:ring-[#1F3D2F]"
                />
              </div>

              <div>
                <label htmlFor="login-password" className="block text-xs font-semibold text-[#5A4632]">
                  Password
                </label>
                <input
                  id="login-password"
                  name="password"
                  type="password"
                  autoComplete="current-password"
                  required
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  placeholder="Enter your password"
                  className="mt-1 w-full rounded-lg border border-[#8FA68C] bg-[#EFEBDD] px-3 py-2 text-sm text-[#1F3D2F] focus:outline-none focus:ring-2 focus:ring-[#1F3D2F]"
                />
              </div>
            </div>

            {error && (
              <div
                role="alert"
                className="rounded-lg bg-[#A4543A] px-3 py-2 text-xs font-semibold text-[#EFEBDD]"
              >
                {error}
              </div>
            )}

            <button
              type="submit"
              disabled={busy}
              className="btn-forest w-full flex items-center justify-center gap-2 py-2.5 text-sm"
            >
              <LogIn className="h-4 w-4" />
              {busy ? 'Signing in...' : 'Sign In'}
            </button>

            <p className="text-[11px] text-[#5A4632] text-center">
              Forgot your password? Contact your Society Admin or Platform Admin to reset it.
            </p>
          </form>

          {/* One-Click Demo Cards (only when DEMO_MODE=true) */}
          {demoMode && (
            <div className="lg:col-span-7 surface-card p-6 space-y-3">
              <div className="flex items-center justify-between border-b border-[#8FA68C] pb-3">
                <div className="flex items-center gap-2">
                  <UserCheck className="h-4 w-4 text-[#1F3D2F]" />
                  <h2 className="font-display text-lg font-bold text-[#1F3D2F]">
                    One-Click Demo Access
                  </h2>
                </div>
                <span className="rounded-full border border-[#8FA68C] bg-[#A9BBA3]/45 px-2.5 py-0.5 text-[11px] font-bold text-[#1F3D2F]">
                  DEMO_MODE=true
                </span>
              </div>
              <p className="text-xs text-[#5A4632]">
                Choose a persona below to sign in with an httpOnly session cookie and role-scoped permissions:
              </p>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                {DEMO_CARDS.map((card) => {
                  const Icon = card.icon;
                  return (
                    <button
                      key={card.role}
                      type="button"
                      disabled={busy}
                      onClick={() => handleDemoClick(card.role)}
                      data-testid={`demo-card-${card.role}`}
                      className="text-left rounded-xl border border-[#8FA68C] bg-[#A9BBA3]/20 hover:bg-[#A9BBA3]/45 transition-colors p-3 space-y-1 cursor-pointer disabled:opacity-50"
                    >
                      <div className="flex items-center justify-between">
                        <span className="inline-flex items-center gap-1.5 font-display text-sm font-bold text-[#1F3D2F]">
                          <Icon className="h-4 w-4" />
                          {card.title}
                        </span>
                        <span className="text-[10px] font-bold uppercase tracking-wide text-[#5A4632]">
                          Enter →
                        </span>
                      </div>
                      <div className="text-xs font-semibold text-[#1F3D2F]">{card.name}</div>
                      <div className="text-[11px] text-[#5A4632] leading-snug">{card.scope}</div>
                    </button>
                  );
                })}
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
