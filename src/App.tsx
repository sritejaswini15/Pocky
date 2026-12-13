import { Route, Routes } from 'react-router'
import { GuestOnly, RequireAuth, RequireNotOnboarded, RequireOnboarded, RootRedirect } from './auth/guards'
import { AppShell, AppShellSkeleton } from './components/AppShell'
import { LoginPage } from './pages/LoginPage'
import { VerifyOtpPage } from './pages/VerifyOtpPage'
import { AuthCallbackPage } from './pages/AuthCallbackPage'
import { OnboardingPage } from './pages/OnboardingPage'
import { DashboardPage } from './pages/DashboardPage'
import { ProfilePage } from './pages/ProfilePage'
import { SettingsPage } from './pages/SettingsPage'
import { GroupInfoPage } from './pages/GroupInfoPage'
import { GroupLayout } from './pages/GroupLayout'
import { GroupLedgerPage } from './pages/GroupLedgerPage'
import { LedgersPage } from './pages/LedgersPage'
import { MemberLedgerPage } from './pages/MemberLedgerPage'
import { SettleUpPage } from './pages/SettleUpPage'
import { GroupPage } from './pages/GroupPage'
import { ExpenseEditPage, ExpensePage } from './pages/ExpensePage'
import { SharedReviewPage } from './pages/SharedReviewPage'
import { GroupsPage } from './pages/GroupsPage'
import { JoinPage } from './pages/JoinPage'
import { AddExpensePage } from './pages/AddExpensePage'
import { ExpensesPage } from './pages/ExpensesPage'
import { EditPersonalExpensePage, NewPersonalExpensePage } from './pages/PersonalExpensePage'
import { PersonalCategoriesPage } from './pages/PersonalCategoriesPage'
import { BudgetsPage } from './pages/BudgetsPage'
import { MoneySetupPage } from './pages/MoneySetupPage'
import { SettlementsPage } from './pages/SettlementsPage'
import { ReceiptsPage } from './pages/ReceiptsPage'
import { ScanReceiptPage } from './pages/ScanReceiptPage'
import { ReceiptPage } from './pages/ReceiptPage'
import { ReceiptSplitPage } from './pages/ReceiptSplitPage'
import { InsightsPage } from './pages/InsightsPage'
import { InboxPage, NewInboxTransactionPage } from './pages/InboxPage'
import { NotificationsPage } from './pages/NotificationsPage'
import { AppNotFoundPage } from './pages/SectionPages'
import { StatementImportPage } from './pages/StatementImportPage'
import { LegalPlaceholderPage, NotFoundPage } from './pages/StaticPages'

export function AppRoutes() {
  return (
    <Routes>
      <Route path="/" element={<RootRedirect />} />
      <Route
        path="/login"
        element={
          <GuestOnly>
            <LoginPage />
          </GuestOnly>
        }
      />
      <Route path="/auth/callback" element={<AuthCallbackPage />} />
      <Route path="/auth/verify" element={<VerifyOtpPage />} />
      {/* Invitation links: open to everyone; joining needs an account (the page handles sign-in). */}
      <Route path="/join" element={<JoinPage />} />
      <Route path="/review" element={<SharedReviewPage />} />
      <Route
        path="/onboarding"
        element={
          <RequireAuth>
            <RequireNotOnboarded>
              <OnboardingPage />
            </RequireNotOnboarded>
          </RequireAuth>
        }
      />

      {/* Authenticated application: one shell, nested pages, client-side navigation. */}
      <Route
        path="/app"
        element={
          <RequireAuth loading={<AppShellSkeleton />}>
            <RequireOnboarded>
              <AppShell />
            </RequireOnboarded>
          </RequireAuth>
        }
      >
        <Route index element={<DashboardPage />} />
        <Route path="groups" element={<GroupsPage />} />
        {/* A group: its workspace (feed) and its info panel share the loaded group and live updates. */}
        <Route path="groups/:groupId" element={<GroupLayout />}>
          <Route index element={<GroupPage />} />
          <Route path="info" element={<GroupInfoPage />} />
          <Route path="ledger" element={<GroupLedgerPage />} />
          <Route path="ledger/:memberId" element={<MemberLedgerPage />} />
          <Route path="settle" element={<SettleUpPage />} />
          <Route path="expenses/:expenseId" element={<ExpensePage />} />
          <Route path="expenses/:expenseId/edit" element={<ExpenseEditPage />} />
        </Route>
        <Route path="expenses" element={<ExpensesPage />} />
        {/* Add an expense to a group (?group=<id> preselects it). */}
        <Route path="expenses/new" element={<AddExpensePage />} />
        {/* Personal expenses: something you paid for yourself (?receipt=<id> starts from a receipt). */}
        <Route path="expenses/personal/new" element={<NewPersonalExpensePage />} />
        <Route path="expenses/personal/:expenseId/edit" element={<EditPersonalExpensePage />} />
        {/* Your personal categories and merchant rules. */}
        <Route path="expenses/categories" element={<PersonalCategoriesPage />} />
        {/* Budgets, savings and safe to spend; your starting figures. */}
        <Route path="budgets" element={<BudgetsPage />} />
        <Route path="budgets/setup" element={<MoneySetupPage />} />
        <Route path="receipts" element={<ReceiptsPage />} />
        <Route path="receipts/new" element={<ScanReceiptPage />} />
        <Route path="receipts/:receiptId" element={<ReceiptPage />} />
        <Route path="receipts/:receiptId/split" element={<ReceiptSplitPage />} />
        <Route path="ledgers" element={<LedgersPage />} />
        <Route path="settlements" element={<SettlementsPage />} />
        <Route path="insights" element={<InsightsPage />} />
        {/* The transaction inbox: payments typed in or imported, waiting to be classified. */}
        <Route path="inbox" element={<InboxPage />} />
        <Route path="inbox/new" element={<NewInboxTransactionPage />} />
        <Route path="inbox/import" element={<StatementImportPage />} />
        <Route path="notifications" element={<NotificationsPage />} />
        <Route path="profile" element={<ProfilePage />} />
        <Route path="settings" element={<SettingsPage />} />
        <Route path="*" element={<AppNotFoundPage />} />
      </Route>

      <Route path="/legal/terms" element={<LegalPlaceholderPage kind="terms" />} />
      <Route path="/legal/privacy" element={<LegalPlaceholderPage kind="privacy" />} />
      <Route path="*" element={<NotFoundPage />} />
    </Routes>
  )
}
