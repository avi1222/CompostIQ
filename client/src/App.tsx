import React from 'react';
import { BrowserRouter, Navigate, Route, Routes } from 'react-router-dom';
import { AuthProvider, useAuth } from './context/AuthContext';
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
      {/* Public QR Batch Passport (unauthenticated) */}
      <Route path="/public/batch/:batchId" element={<PublicBatchPage />} />

      {/* Authenticated Shell Routes */}
      <Route
        path="/*"
        element={
          <Layout>
            <Routes>
              <Route
                path="/"
                element={user?.role === 'buyer' ? <Navigate to="/marketplace" replace /> : <DashboardPage />}
              />
              <Route path="/intake" element={<IntakePage />} />
              <Route path="/batches" element={<BatchesPage />} />
              <Route path="/batches/:batchId" element={<BatchDetailPage />} />
              <Route path="/marketplace" element={<MarketplacePage />} />
              <Route path="/impact" element={<ImpactPage />} />
              <Route path="/iot" element={<IotPage />} />
              <Route path="/admin" element={<PlatformAdminPage />} />
              <Route path="*" element={<Navigate to="/" replace />} />
            </Routes>
          </Layout>
        }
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
