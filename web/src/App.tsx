import { useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import { createBrowserRouter, Link, Navigate, Route, RouterProvider, Routes } from 'react-router';
import { ApiProvider } from './api/ApiContext';
import { createApi } from './api/client';
import { MarketProvider } from './api/MarketContext';
import { AuthProvider } from './auth/AuthContext';
import { RequireRole } from './auth/RequireRole';
import { SuspendedGate } from './auth/SuspendedScreen';
import type { AppConfig, Site } from './config';
import i18n from './i18n';
import { AccountDeletedPage } from './pages/AccountDeletedPage';
import { ConfirmEmailPage } from './pages/ConfirmEmailPage';
import { AdminBookingRedirect } from './pages/admin/AdminBookingPage';
import { AdminBookingsPage } from './pages/admin/AdminBookingsPage';
import { AdminLoginPage } from './pages/admin/AdminLoginPage';
import { AdminSignUpPage } from './pages/admin/AdminSignUpPage';
import { ApproveRequestPage } from './pages/admin/ApproveRequestPage';
import { AdminProRedirect, AdminProsPage } from './pages/admin/AdminProsPage';
import { UsersPage } from './pages/admin/UsersPage';
import { AreasPage } from './pages/admin/AreasPage';
import { CataloguePage } from './pages/admin/CataloguePage';
import { OverviewPage } from './pages/admin/OverviewPage';
import { ReportsPage } from './pages/admin/ReportsPage';
import { JoinTeamPage } from './pages/admin/JoinTeamPage';
import { ResetPasswordPage } from './pages/admin/ResetPasswordPage';
import { PlanEditorPage, PlansPage } from './pages/admin/PlansPage';
import { SettingsLayout } from './pages/admin/SettingsLayout';
import { SettingsPage } from './pages/admin/SettingsPage';
import { PromoCodesPage } from './pages/admin/PromoCodesPage';
import { SupportPage, SupportRedirect } from './pages/admin/SupportPage';
import { NotificationsPage } from './pages/admin/NotificationsPage';
import { AreaGuard } from './auth/AreaGuard';
import { TeamPage } from './pages/admin/TeamPage';
import { BookingPage } from './pages/customer/BookingPage';
import { ChatPage } from './pages/customer/ChatPage';
import { RatePage } from './pages/customer/RatePage';
import { ReschedulePage } from './pages/customer/ReschedulePage';
import { PlanChatPage } from './chat/PlanChatPage';
import { ProChatPage } from './pages/pro/ProChatPage';
import { BookingsPage } from './pages/customer/BookingsPage';
import { BookPage } from './pages/customer/BookPage';
import { CategoryPage } from './pages/customer/CategoryPage';
import { CustomerPlansPage } from './pages/customer/CustomerPlansPage';
import { PlanBuilder } from './pages/customer/PlanBuilder';
import { PlanPayment } from './pages/customer/PlanPayment';
import { PlanSchedule } from './pages/customer/PlanSchedule';
import { FavouritesPage } from './pages/customer/FavouritesPage';
import { BecomeProPage } from './pages/customer/profile/BecomeProPage';
import { HelpPage } from './pages/customer/profile/HelpPage';
import { GiftCardsPage } from './pages/customer/profile/GiftCardsPage';
import { InvoiceDetailsPage } from './pages/customer/profile/InvoiceDetailsPage';
import { InviteFriendsPage } from './pages/customer/profile/InviteFriendsPage';
import { NotificationSettingsPage } from './pages/customer/profile/NotificationSettingsPage';
import { PaymentMethodsPage } from './pages/customer/profile/PaymentMethodsPage';
import { PersonalPage } from './pages/customer/profile/PersonalPage';
import { ProfilePage } from './pages/customer/profile/ProfilePage';
import { SavedAddressesPage } from './pages/customer/profile/SavedAddressesPage';
import { SupportChatPage } from './pages/customer/profile/SupportChatPage';
import { IssueChatPage, IssueListPage, PRO_HELP_PATH } from './support/IssuePages';
import { TermsPrivacyPage } from './pages/customer/profile/TermsPrivacyPage';
import { MyPlanPage } from './pages/customer/MyPlanPage';
import { SubscribePage } from './pages/customer/SubscribePage';
import { HomePage } from './pages/customer/HomePage';
import { ApplicationPage } from './pages/pro/ApplicationPage';
import { ApplicationStatusPage } from './pages/pro/ApplicationStatusPage';
import { ProHomePage } from './pages/pro/ProHomePage';
import { ProJobPage } from './pages/pro/ProJobPage';
import { ProProfilePage } from './pages/pro/ProProfilePage';
import { BankAccountPage } from './pages/pro/profile/BankAccountPage';
import { DocumentsPage } from './pages/pro/profile/DocumentsPage';
import { PerformancePage } from './pages/pro/profile/PerformancePage';
import { ProHelpPage, ProNotificationsPage, ProTermsPage } from './pages/pro/profile/ProAppPages';
import { LanguagePage } from './pages/pro/profile/LanguagePage';
import { ProPersonalPage } from './pages/pro/profile/ProPersonalPage';
import { RatingsPage } from './pages/pro/profile/RatingsPage';
import { WorkInfoPage } from './pages/pro/profile/WorkInfoPage';
import { ProVisitPage } from './pages/pro/ProVisitPage';
import { AvailabilityPage } from './pages/pro/AvailabilityPage';
import { EarningsPage } from './pages/pro/EarningsPage';
import { ProWeekPage } from './pages/pro/ProWeekPage';
import { ForgotPasswordPage } from './pages/ForgotPasswordPage';
import { ResetPasswordPage as AppResetPasswordPage } from './pages/ResetPasswordPage';
import { ReferralLandingPage } from './pages/ReferralLandingPage';
import { SignInPage } from './pages/SignInPage';
import { SignUpPage } from './pages/SignUpPage';
import { CustomerMessagesPage, MessagesPage } from './pages/MessagesPage';
import { TermsPage } from './pages/TermsPage';
import { VerifyEmailPage } from './pages/VerifyEmailPage';
import { AdminShell, CustomerShell, ProShell } from './shells/Shells';

function NotFoundPage() {
  const { t } = useTranslation();
  return (
    <main className="app-frame center pad">
      <h1>{t('notFound.title')}</h1>
      <p>
        <Link to="/">{t('notFound.home')}</Link>
      </p>
    </main>
  );
}

function CustomerAndProRoutes() {
  return (
    <Routes>
      <Route path="/signin" element={<SignInPage />} />
      <Route path="/signup" element={<SignUpPage />} />
      <Route path="/verify-email" element={<VerifyEmailPage />} />
      <Route path="/confirm-email" element={<ConfirmEmailPage />} />
      <Route path="/account-deleted" element={<AccountDeletedPage />} />
      <Route path="/forgot-password" element={<ForgotPasswordPage />} />
      <Route path="/reset-password" element={<AppResetPasswordPage />} />
      <Route path="/terms" element={<TermsPage />} />
      {/* A friend's referral link (D140), open before signing in. */}
      <Route path="/r/:code" element={<ReferralLandingPage />} />
      <Route
        element={
          <RequireRole allow={['customer', 'pro']}>
            <CustomerShell />
          </RequireRole>
        }
      >
        <Route index element={<HomePage />} />
        <Route path="category/:slug" element={<CategoryPage />} />
        <Route path="book" element={<BookPage />} />
        <Route path="book/:serviceId" element={<BookPage />} />
        <Route path="bookings" element={<BookingsPage />} />
        <Route path="bookings/:id" element={<BookingPage />} />
        <Route path="bookings/:id/chat" element={<ChatPage />} />
        <Route path="bookings/:id/rate" element={<RatePage />} />
        <Route path="bookings/:id/reschedule" element={<ReschedulePage />} />
        <Route path="plans" element={<CustomerPlansPage />} />
        {/* The Plan builder and its payment page share the choices made so far (D120). */}
        <Route path="plans/:id" element={<SubscribePage />}>
          <Route index element={<PlanBuilder />} />
          <Route path="schedule" element={<PlanSchedule />} />
          <Route path="payment" element={<PlanPayment />} />
        </Route>
        <Route path="my-plans/:id" element={<MyPlanPage />} />
        <Route path="my-plans/:id/chat" element={<PlanChatPage side="customer" />} />
        <Route path="messages" element={<CustomerMessagesPage />} />
        <Route path="favourites" element={<FavouritesPage />} />
        {/* The customer's Profile and its pages (D92); the older /account address opens Personal information. */}
        <Route path="profile" element={<ProfilePage />} />
        <Route path="profile/personal" element={<PersonalPage />} />
        <Route path="profile/addresses" element={<SavedAddressesPage />} />
        <Route path="profile/payments" element={<PaymentMethodsPage />} />
        <Route path="profile/notifications" element={<NotificationSettingsPage />} />
        <Route path="profile/become-a-pro" element={<BecomeProPage />} />
        <Route path="profile/invite" element={<InviteFriendsPage />} />
        <Route path="profile/gift-cards" element={<GiftCardsPage />} />
        <Route path="profile/invoice-details" element={<InvoiceDetailsPage />} />
        <Route path="profile/language" element={<LanguagePage back="/profile" />} />
        <Route path="profile/help" element={<HelpPage />} />
        <Route path="profile/help/chat" element={<SupportChatPage />} />
        {/* Reported problems, each a conversation with MISK support (D126). */}
        <Route path="profile/help/issues" element={<IssueListPage />} />
        <Route path="profile/help/issues/:id" element={<IssueChatPage />} />
        <Route path="profile/terms" element={<TermsPrivacyPage />} />
        <Route path="account" element={<Navigate to="/profile/personal" replace />} />
      </Route>
      <Route
        path="pro"
        element={
          <RequireRole allow="pro">
            <ProShell />
          </RequireRole>
        }
      >
        <Route index element={<ProHomePage />} />
        <Route path="jobs/:id" element={<ProJobPage />} />
        <Route path="jobs/:id/chat" element={<ProChatPage />} />
        <Route path="plans/:id/chat" element={<PlanChatPage side="pro" />} />
        <Route path="visits/:id" element={<ProVisitPage />} />
        <Route path="week" element={<ProWeekPage />} />
        {/* The Availability and Earnings pages of the pro app (D99). */}
        <Route path="availability" element={<AvailabilityPage />} />
        <Route path="earnings" element={<EarningsPage />} />
        {/* The pro's Profile and its pages (D100); the older /pro/account address opens Personal information. */}
        <Route path="profile" element={<ProProfilePage />} />
        <Route path="profile/personal" element={<ProPersonalPage />} />
        <Route path="profile/language" element={<LanguagePage />} />
        <Route path="profile/work" element={<WorkInfoPage />} />
        <Route path="profile/documents" element={<DocumentsPage />} />
        <Route path="profile/bank" element={<BankAccountPage />} />
        <Route path="profile/ratings" element={<RatingsPage />} />
        <Route path="profile/performance" element={<PerformancePage />} />
        <Route path="profile/notifications" element={<ProNotificationsPage />} />
        <Route path="profile/help" element={<ProHelpPage />} />
        {/* "Chat with us" and reported issues in the pro app (D126). */}
        <Route path="profile/help/chat" element={<SupportChatPage base={PRO_HELP_PATH} />} />
        <Route path="profile/help/issues" element={<IssueListPage base={PRO_HELP_PATH} />} />
        <Route path="profile/help/issues/:id" element={<IssueChatPage base={PRO_HELP_PATH} />} />
        <Route path="profile/terms" element={<ProTermsPage />} />
        {/* The pro's application and where it stands (D93). */}
        <Route path="apply" element={<ApplicationPage />} />
        <Route path="application" element={<ApplicationStatusPage />} />
        <Route path="messages" element={<MessagesPage />} />
        <Route path="account" element={<Navigate to="/pro/profile/personal" replace />} />
      </Route>
      <Route path="*" element={<NotFoundPage />} />
    </Routes>
  );
}

/** The control panel, served as its own website (D20). */
function AdminRoutes() {
  return (
    <Routes>
      <Route path="/" element={<Navigate to="/admin" replace />} />
      <Route path="/admin/login" element={<AdminLoginPage />} />
      <Route path="/admin/signup" element={<AdminSignUpPage />} />
      <Route path="/admin/approve" element={<ApproveRequestPage />} />
      <Route path="/admin/reset-password" element={<ResetPasswordPage />} />
      <Route path="/admin/join" element={<JoinTeamPage />} />
      <Route
        path="admin"
        element={
          <RequireRole allow="admin">
            <AdminShell />
          </RequireRole>
        }
      >
        <Route index element={<OverviewPage />} />
        <Route
          path="reports"
          element={
            <AreaGuard area="overview">
              <ReportsPage />
            </AreaGuard>
          }
        />
        <Route
          path="bookings"
          element={
            <AreaGuard area="bookings">
              <AdminBookingsPage />
            </AreaGuard>
          }
        />
        <Route path="bookings/:id" element={<AdminBookingRedirect />} />
        <Route
          path="providers"
          element={
            <AreaGuard area="providers">
              <AdminProsPage />
            </AreaGuard>
          }
        />
        <Route path="providers/:id" element={<AdminProRedirect />} />
        <Route
          path="users"
          element={
            <AreaGuard area="users">
              <UsersPage />
            </AreaGuard>
          }
        />
        <Route
          path="plans"
          element={
            <AreaGuard area="plans">
              <PlansPage />
            </AreaGuard>
          }
        />
        <Route
          path="plans/new"
          element={
            <AreaGuard area="plans">
              <PlanEditorPage />
            </AreaGuard>
          }
        />
        <Route
          path="plans/:id"
          element={
            <AreaGuard area="plans">
              <PlanEditorPage />
            </AreaGuard>
          }
        />
        <Route
          path="catalogue"
          element={
            <AreaGuard area="catalogue">
              <CataloguePage />
            </AreaGuard>
          }
        />
        <Route path="settings" element={<SettingsLayout />}>
          <Route
            index
            element={
              <AreaGuard area="fees">
                <SettingsPage />
              </AreaGuard>
            }
          />
          <Route
            path="promo-codes"
            element={
              <AreaGuard area="fees">
                <PromoCodesPage />
              </AreaGuard>
            }
          />
          <Route
            path="area"
            element={
              <AreaGuard area="zones">
                <AreasPage />
              </AreaGuard>
            }
          />
          <Route
            path="notifications"
            element={
              <AreaGuard area="notifications">
                <NotificationsPage />
              </AreaGuard>
            }
          />
          <Route
            path="team"
            element={
              <AreaGuard area="team">
                <TeamPage />
              </AreaGuard>
            }
          />
          <Route path="areas" element={<Navigate to="/admin/settings/area" replace />} />
        </Route>
        {/* One page with or without an open conversation, so the list stays as it is (D115, D123). Reported issues are
            the second tab (D126), before the ":id" of a conversation so "issues" is never taken for one. */}
        <Route
          path="support/issues/:id?"
          element={
            <AreaGuard area="support">
              <SupportPage key="issue" kind="issue" />
            </AreaGuard>
          }
        />
        <Route
          path="support/:id?"
          element={
            <AreaGuard area="support">
              <SupportPage key="general" kind="general" />
            </AreaGuard>
          }
        />
        {/* Earlier addresses keep working, also the ones of Support inside Settings (D115). */}
        <Route path="settings/support/:id?" element={<SupportRedirect />} />
        <Route path="pros/*" element={<Navigate to="/admin/providers" replace />} />
        <Route path="areas" element={<Navigate to="/admin/settings/area" replace />} />
        <Route path="team" element={<Navigate to="/admin/settings/team" replace />} />
      </Route>
      <Route path="*" element={<NotFoundPage />} />
    </Routes>
  );
}

/** The pages of one website: the customer and pro app, or the admin control panel. */
export function AppRoutes({ site }: { site: Site }) {
  return site === 'admin' ? (
    <AdminRoutes />
  ) : (
    // A suspended customer or pro sees why, whatever page they are on (D87).
    <SuspendedGate>
      <CustomerAndProRoutes />
    </SuspendedGate>
  );
}

export function App({ config }: { config: AppConfig }) {
  // Every request says which language the app is in, so trades, services, plans and messages come in it (D131).
  const api = useMemo(() => createApi(config.apiBaseUrl, { language: () => i18n.language }), [config.apiBaseUrl]);
  const router = useMemo(() => createBrowserRouter([{ path: '*', element: <AppRoutes site={config.site} /> }]), [config.site]);
  return (
    <ApiProvider api={api} config={config}>
      <AuthProvider>
        <MarketProvider>
          <RouterProvider router={router} />
        </MarketProvider>
      </AuthProvider>
    </ApiProvider>
  );
}
