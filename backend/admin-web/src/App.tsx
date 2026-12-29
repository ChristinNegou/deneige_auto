import { Navigate, Route, Routes } from 'react-router-dom';
import { Layout } from './components/Layout';
import { useAuth } from './lib/auth';
import { DashboardPage } from './pages/DashboardPage';
import { DisputeDetailPage } from './pages/DisputeDetailPage';
import { DisputesPage } from './pages/DisputesPage';
import { DisputeGroupPage } from './pages/DisputeGroupPage';
import { FinancePage } from './pages/FinancePage';
import { LoginPage } from './pages/LoginPage';
import { NotificationsPage } from './pages/NotificationsPage';
import { ReservationDetailPage } from './pages/ReservationDetailPage';
import { ReservationsPage } from './pages/ReservationsPage';
import { StripeAccountsPage } from './pages/StripeAccountsPage';
import { SupportPage } from './pages/SupportPage';
import { UserDetailPage } from './pages/UserDetailPage';
import { StatsPage } from './pages/StatsPage';
import { UsersPage } from './pages/UsersPage';
import { VerificationDetailPage } from './pages/VerificationDetailPage';
import { VerificationsPage } from './pages/VerificationsPage';
import { WorkersPage } from './pages/WorkersPage';

export default function App() {
  const { user } = useAuth();
  if (!user) return <LoginPage />;

  return (
    <Routes>
      <Route element={<Layout />}>
        <Route index element={<DashboardPage />} />
        <Route path="stats" element={<StatsPage />} />
        <Route path="users" element={<UsersPage />} />
        <Route path="users/:id" element={<UserDetailPage />} />
        <Route path="reservations" element={<ReservationsPage />} />
        <Route path="reservations/:id" element={<ReservationDetailPage />} />
        <Route path="disputes" element={<DisputesPage />} />
        <Route path="disputes/reservation/:reservationId" element={<DisputeGroupPage />} />
        <Route path="disputes/:id" element={<DisputeDetailPage />} />
        <Route path="verifications" element={<VerificationsPage />} />
        <Route path="verifications/:id" element={<VerificationDetailPage />} />
        <Route path="support" element={<SupportPage />} />
        <Route path="workers" element={<WorkersPage />} />
        <Route path="finance" element={<FinancePage />} />
        <Route path="stripe" element={<StripeAccountsPage />} />
        <Route path="notifications" element={<NotificationsPage />} />
        <Route path="*" element={<Navigate to="/" replace />} />
      </Route>
    </Routes>
  );
}
