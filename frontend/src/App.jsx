import { BrowserRouter, Route, Routes } from 'react-router-dom';
import { AuthProvider } from './context/AuthContext.jsx';
import { AppModeProvider } from './context/AppModeContext.jsx';
import { ToastProvider } from './context/ToastContext.jsx';
import { ProtectedRoute } from './components/layout/ProtectedRoute.jsx';

import { LandingPage } from './pages/LandingPage.jsx';
import { LoginPage } from './pages/LoginPage.jsx';
import { RegisterPage } from './pages/RegisterPage.jsx';
import { RoleSelectionPage } from './pages/RoleSelectionPage.jsx';
import { AdminDashboard } from './pages/AdminDashboard.jsx';
import { VolunteerDashboard } from './pages/VolunteerDashboard.jsx';
import { CollectionPointDashboard } from './pages/CollectionPointDashboard.jsx';
import { ShelterDashboard } from './pages/ShelterDashboard.jsx';
import { InventoryPage } from './pages/InventoryPage.jsx';
import { DonationManagementPage } from './pages/DonationManagementPage.jsx';
import { BundleManagementPage } from './pages/BundleManagementPage.jsx';
import { ExploreOpportunitiesPage } from './pages/ExploreOpportunitiesPage.jsx';
import { BundleDetailsPage } from './pages/BundleDetailsPage.jsx';
import { MyClaimsPage } from './pages/MyClaimsPage.jsx';
import { ShelterRequirementsPage } from './pages/ShelterRequirementsPage.jsx';
import { RequirementDetailsPage } from './pages/RequirementDetailsPage.jsx';
import { DeliveryTrackingPage } from './pages/DeliveryTrackingPage.jsx';
import { NotificationsPage } from './pages/NotificationsPage.jsx';
import { UserManagementPage } from './pages/UserManagementPage.jsx';
import { CollectionPointsManagementPage } from './pages/CollectionPointsManagementPage.jsx';
import { SheltersManagementPage } from './pages/SheltersManagementPage.jsx';
import { AdminClaimsPage } from './pages/AdminClaimsPage.jsx';
import { AdminReportsPage } from './pages/AdminReportsPage.jsx';
import { ActivityHistoryPage } from './pages/ActivityHistoryPage.jsx';
import { ProfilePage } from './pages/ProfilePage.jsx';
import { NotFoundPage } from './pages/NotFoundPage.jsx';

export default function App() {
  return (
    <BrowserRouter>
      <AppModeProvider>
        <AuthProvider>
          <ToastProvider>
            <Routes>
            {/* Public routes */}
            <Route path="/" element={<LandingPage />} />
            <Route path="/login" element={<LoginPage />} />
            <Route path="/register" element={<RegisterPage />} />
            <Route path="/select-role" element={<RoleSelectionPage />} />

            {/* Role Dashboards */}
            <Route
              path="/dashboard/admin"
              element={
                <ProtectedRoute allowedRoles={['admin']}>
                  <AdminDashboard />
                </ProtectedRoute>
              }
            />
            <Route
              path="/dashboard/volunteer"
              element={
                <ProtectedRoute allowedRoles={['volunteer', 'admin']}>
                  <VolunteerDashboard />
                </ProtectedRoute>
              }
            />
            <Route
              path="/dashboard/collection-point"
              element={
                <ProtectedRoute allowedRoles={['collection_point', 'admin']}>
                  <CollectionPointDashboard />
                </ProtectedRoute>
              }
            />
            <Route
              path="/dashboard/shelter"
              element={
                <ProtectedRoute allowedRoles={['shelter', 'admin']}>
                  <ShelterDashboard />
                </ProtectedRoute>
              }
            />

            {/* Collection Point & Inventory */}
            <Route
              path="/inventory"
              element={
                <ProtectedRoute allowedRoles={['collection_point', 'admin']}>
                  <InventoryPage />
                </ProtectedRoute>
              }
            />
            <Route
              path="/donations"
              element={
                <ProtectedRoute allowedRoles={['collection_point', 'admin']}>
                  <DonationManagementPage />
                </ProtectedRoute>
              }
            />
            <Route
              path="/bundles"
              element={
                <ProtectedRoute allowedRoles={['collection_point', 'admin', 'volunteer']}>
                  <BundleManagementPage />
                </ProtectedRoute>
              }
            />
            <Route
              path="/bundles/:id"
              element={
                <ProtectedRoute>
                  <BundleDetailsPage />
                </ProtectedRoute>
              }
            />

            {/* Volunteer Marketplace & Claims */}
            <Route
              path="/explore"
              element={
                <ProtectedRoute allowedRoles={['volunteer', 'admin']}>
                  <ExploreOpportunitiesPage />
                </ProtectedRoute>
              }
            />
            <Route
              path="/my-claims"
              element={
                <ProtectedRoute allowedRoles={['volunteer']}>
                  <MyClaimsPage />
                </ProtectedRoute>
              }
            />

            {/* Shelter Requirements */}
            <Route
              path="/requirements"
              element={
                <ProtectedRoute allowedRoles={['shelter', 'admin', 'volunteer', 'collection_point']}>
                  <ShelterRequirementsPage />
                </ProtectedRoute>
              }
            />
            <Route
              path="/requirements/:id"
              element={
                <ProtectedRoute>
                  <RequirementDetailsPage />
                </ProtectedRoute>
              }
            />

            {/* Shared Operational & Account Pages */}
            <Route
              path="/deliveries"
              element={
                <ProtectedRoute>
                  <DeliveryTrackingPage />
                </ProtectedRoute>
              }
            />
            <Route
              path="/notifications"
              element={
                <ProtectedRoute>
                  <NotificationsPage />
                </ProtectedRoute>
              }
            />
            <Route
              path="/collection-points"
              element={
                <ProtectedRoute allowedRoles={['admin']}>
                  <CollectionPointsManagementPage />
                </ProtectedRoute>
              }
            />
            <Route
              path="/shelters"
              element={
                <ProtectedRoute allowedRoles={['admin']}>
                  <SheltersManagementPage />
                </ProtectedRoute>
              }
            />
            <Route
              path="/claims"
              element={
                <ProtectedRoute allowedRoles={['admin']}>
                  <AdminClaimsPage />
                </ProtectedRoute>
              }
            />
            <Route
              path="/reports"
              element={
                <ProtectedRoute allowedRoles={['admin']}>
                  <AdminReportsPage />
                </ProtectedRoute>
              }
            />
            <Route
              path="/users"
              element={
                <ProtectedRoute allowedRoles={['admin']}>
                  <UserManagementPage />
                </ProtectedRoute>
              }
            />
            <Route
              path="/activity"
              element={
                <ProtectedRoute>
                  <ActivityHistoryPage />
                </ProtectedRoute>
              }
            />
            <Route
              path="/profile"
              element={
                <ProtectedRoute>
                  <ProfilePage />
                </ProtectedRoute>
              }
            />

            <Route path="*" element={<NotFoundPage />} />
            </Routes>
          </ToastProvider>
        </AuthProvider>
      </AppModeProvider>
    </BrowserRouter>
  );
}
