import React from 'react';
import { BrowserRouter, Link, Navigate, Route, Routes } from 'react-router-dom';
import { ShieldAlert } from 'lucide-react';
import { AuthProvider, getLandingRoute, useAuth } from './context/AuthContext';
import type { UserRole } from './api/client';
import { Layout } from './components/Layout';
import { DashboardPage } from './pages/DashboardPage';
import { IntakePage } from './pages/IntakePage';
import { BatchesPage } from './pages/BatchesPage';
import { BatchDetailPage } from './pages/BatchDetailPage';
import { MarketplacePage } from './pages/MarketplacePage';
import { ImpactPage } from './pages/ImpactPage';
import { IotPage } from './pages/IotPage';
import { PlatformAdminPage } from './pages/PlatformAdminPage';
import { PublicBatchPage } from './pages/PublicBatchPage';
import { LoginPage } from './pages/LoginPage';
import { AutopilotPage } from './pages/AutopilotPage';
import { BringupPage } from './pages/BringupPage';
import { GuidePage } from './pages/GuidePage';

function ProtectedRoute({
  allowedRoles,
  children,
}: {
  allowedRoles?: UserRole[];
  children: React.ReactNode;
}) {
  const { user } = useAuth();
  if (!user) {
    return <Navigate to="/login" replace />;
  }
  if (allowedRoles && !allowedRoles.includes(user.role)) {
    return (
      <Layout>
        <div
          data-testid="access-denied"
          className="mx-auto max-w-lg surface-card p-6 text-center space-y-3 my-8"
        >
          <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-full bg-[#A4543A] text-[#EFEBDD]">
            <ShieldAlert className="h-6 w-6" />
          </div>
          <h1 className="font-display text-xl font-bold text-[#1F3D2F]">
            403 · Access Restricted
          </h1>
          <p className="text-xs text-[#5A4632]">
            Your role (<strong>{user.role}</strong>) does not have permission to view this section.
          </p>
          <Link
            to={getLandingRoute(user.role)}
            className="btn-forest inline-flex items-center px-4 py-2 text-xs"
          >
            Return to My Workspace
          </Link>
        </div>
      </Layout>
    );
  }
  return <Layout>{children}</Layout>;
}

function AppRoutes() {
  const { loading, user } = useAuth();
  if (loading) {
    return (
      <div className="min-h-screen bg-[#EFEBDD] flex items-center justify-center text-sm font-medium text-[#5A4632]">
        Initializing CompostIQ Virtual Twin...
      </div>
    );
  }

  return (
    <Routes>
      {/* Public unauthenticated routes */}
      <Route path="/login" element={<LoginPage />} />
      <Route path="/public/batch/:batchId" element={<PublicBatchPage />} />

      {/* Authenticated role-guarded routes */}
      <Route
        path="/"
        element={
          <ProtectedRoute allowedRoles={['society_admin', 'operator', 'resident', 'platform_admin']}>
            <DashboardPage />
          </ProtectedRoute>
        }
      />
      <Route
        path="/intake"
        element={
          <ProtectedRoute allowedRoles={['society_admin', 'operator', 'resident', 'platform_admin']}>
            <IntakePage />
          </ProtectedRoute>
        }
      />
      <Route
        path="/batches"
        element={
          <ProtectedRoute allowedRoles={['society_admin', 'operator', 'resident', 'platform_admin']}>
            <BatchesPage />
          </ProtectedRoute>
        }
      />
      <Route
        path="/batches/:batchId"
        element={
          <ProtectedRoute allowedRoles={['society_admin', 'operator', 'resident', 'platform_admin']}>
            <BatchDetailPage />
          </ProtectedRoute>
        }
      />
      <Route
        path="/marketplace"
        element={
          <ProtectedRoute allowedRoles={['society_admin', 'operator', 'buyer', 'platform_admin']}>
            <MarketplacePage />
          </ProtectedRoute>
        }
      />
      <Route
        path="/impact"
        element={
          <ProtectedRoute allowedRoles={['society_admin', 'operator', 'resident', 'platform_admin']}>
            <ImpactPage />
          </ProtectedRoute>
        }
      />
      <Route
        path="/iot"
        element={
          <ProtectedRoute allowedRoles={['society_admin', 'operator', 'platform_admin']}>
            <IotPage />
          </ProtectedRoute>
        }
      />
      <Route
        path="/bringup"
        element={
          <ProtectedRoute allowedRoles={['society_admin', 'operator', 'platform_admin']}>
            <BringupPage />
          </ProtectedRoute>
        }
      />
      <Route
        path="/autopilot"
        element={
          <ProtectedRoute allowedRoles={['society_admin', 'operator', 'platform_admin']}>
            <AutopilotPage />
          </ProtectedRoute>
        }
      />
      <Route
        path="/admin"
        element={
          <ProtectedRoute allowedRoles={['platform_admin']}>
            <PlatformAdminPage />
          </ProtectedRoute>
        }
      />
      <Route
        path="/guide"
        element={
          <ProtectedRoute allowedRoles={['society_admin', 'operator', 'resident', 'buyer', 'platform_admin']}>
            <GuidePage />
          </ProtectedRoute>
        }
      />

      <Route
        path="*"
        element={<Navigate to={user ? getLandingRoute(user.role) : '/login'} replace />}
      />
    </Routes>
  );
}

export default function App() {
  return (
    <BrowserRouter>
      <AuthProvider>
        <AppRoutes />
      </AuthProvider>
    </BrowserRouter>
  );
}
