# Pocky

Intelligent group expense manager and personal finance tracker.

**Built so far:**
1. Authentication, sign-in and user accounts.
2. The main application shell and dashboard.
3. Groups (Phase 3A): create, list, search, edit, archive, leave and delete reusable groups.
4. Group members and invitations (Phase 3B): add people by phone, from people you know or from
   your phone's contacts; invite people who aren't on Pocky yet with a link; roles; removal.
5. Group workspace and activity feed (Phase 3C): each group's page with its members, your money
   in it and a live feed of messages, expenses, payments and changes; a separate group info panel;
   a shareable group invite link; live updates between members (Supabase Realtime).
6. Group chat (Phase 3D): members message each other in real time inside each group, alongside
   the group's events and money cards; messages show while they're sending, and failed ones can
   be retried.
7. Group expenses (Phase 4A): add an expense to a group, split equally (Split) or item by item
   (Dutch), with a live breakdown of every share; stored in integer paise, exact to the paisa.
8. Expense splitting engine (Phase 4B): one TypeScript module, shared by the app and the server,
   that splits an expense equally, by exact amounts, by percentage or by shares (and item by item),
   with largest-remainder rounding in integer paise and a live preview of what's left to assign.
9. Group financial ledger (Phase 5A): double-entry books for every group (accounts, journal
   entries, postings that add up to zero). Every balance is the sum of postings, corrections are
   reversal entries, and each member's ledger shows exactly how their balance was worked out.
10. Personal financial ledger (Phase 5B): every money event that affects you in one place, with
    personal expenses, payments to settle up (confirmed by whoever was paid) and refunds.
11. Debt calculation and who owes whom (Phase 6A): each group's balances (who owes, who is owed,
    pending payments), each member's breakdown, and a settlement plan simplified from the balances
    (largest debtor pays largest creditor, in integer paise, every balance preserved).
12. Finalizing group expenses and settling up (Phase 6B): an admin finalizes a group's expenses
    into a settlement round (a snapshot of every balance and the plan to settle it, worked out on
    the server); people pay by the plan by UPI, cash, bank transfer or another way, all at once or
    in parts, each payment counting once whoever was paid confirms it; rounds are settled or
    carried forward, and every round stays in the history.
13. Receipt scanning and reading (Phase 7A): scan a bill, read on the device (no AI service),
    then check, correct and confirm it.
14. Splitting a receipt item by item (Phase 7B): a confirmed receipt divided between the people
    who were there, item by item with its taxes and fees, saved as a group expense.
15. Expense approvals and disputes (Phase 8): a shared expense counts only once everyone in it
    agrees. Anyone in it can accept it, dispute it or ask for a correction. Whoever added it
    corrects it with a new version, which is answered afresh; earlier versions are kept for good.
    Invited people answer through a secure, expiring share link, or are confirmed for, with a
    record of who did it.
16. Personal expense management (Phase 9A): personal expenses with a merchant, a payment method,
    a category (eleven built in, or your own) and an optional receipt; the category suggested from
    your merchant rules, then common merchants, then words, learning from your corrections; every
    change kept as a version; a history filtered by date, category, merchant, amount and payment
    method; personal spending kept apart from group money.
17. Budgets, savings and safe to spend (Phase 9B): your balance, income and savings plan; budgets
    overall or by category, monthly, weekly or for dates you choose, with alerts at 80% and 100%;
    money set aside, used or moved out; bills until they're paid; and safe to spend, worked out
    from Pocky's books with every group expense counted once.
18. Financial insights (Phase 10): spending reports by day, week, month or dates you choose,
    against the period before; by category (with budget use), by merchant and by group (your
    share, what you paid, each group's trend); this month against last month, week by week, by
    day of the week, and what's changed; savings by month against your target, budgets kept, and
    your available balance day by day. All from what you recorded, in charts with tooltips and a
    table of every number.
19. Transaction inbox and imports (Phase 11): payments you type in, or import from a bank
    statement (CSV, read on your device, saved only with your consent), wait in your inbox until
    you classify them: a personal expense, part of a group expense (amount and date filled in), or
    ignored. Duplicates are caught by reference, amount, date, merchant and source: a certain one
    is left out and named, an uncertain one is flagged for you to review, never dropped. A payment
    you'd already recorded is linked instead of counted twice.
20. Notifications and application hardening (Phase 12): notifications for invitations, new
    members, expenses added, waiting for you, disputed and approved, settlement plans, payments to
    confirm and confirmed, budgets near or over their limit, and reminders to settle; a bell with
    the unread count, a list with read and unread, mark all as read, each one opening its screen;
    live (Supabase Realtime) and as push notifications (Firebase Cloud Messaging, optional and
    free) where the browser supports them, as each person chooses. Then a security review of the
    whole app, a copy of your data, deleting your account, and complete user journeys tested end
    to end.

PDF statements, Android payment notifications and Account Aggregator imports are
later phases. They are intentionally not built yet: the app shows labelled "coming soon" or empty
states for them, never sample data.

- Frontend: React 19, TypeScript, Vite, Tailwind CSS v4, React Router, Zod
- Backend: Supabase (Auth, Postgres with Row Level Security, Realtime)
- Tests: Vitest (unit + integration), pgTAP (database), Playwright (end-to-end)

The original static prototype lives unchanged in [`prototype/index.html`](prototype/index.html).
It is the visual reference (colours, Nunito, cards, buttons, emoji avatars). It runs on its own
browser-local demo data and is **not** part of the app or the production build.

---

## Project layout

```
index.html                     Vite entry
src/
  main.tsx                     Boot: validates env → setup screen or app
  App.tsx                      Routes
  index.css                    Design tokens (ported from the prototype) → Tailwind theme
  auth/                        AuthProvider (session + profile), route guards, provider availability
  pages/                       Auth pages, Dashboard, Groups, Group (layout, workspace, info, ledger, member ledger, settle up), Your ledger (personal ledger + group ledgers), Expenses, Add expense, Expense (review, answers, versions; correct it), Shared review (share links), Personal expense (add / edit, its versions), Categories and rules, Receipts (scan, check, split by item), Settlements, Insights, Inbox (the list, typing one in), Import a statement, Profile, Settings, section pages, static pages
  components/                  AppShell (sidebar / top bar / bottom nav / drawer), Modal, ConfirmDialog,
                               dashboard/ sections, groups/ (form, card, create dialog, members, add
                               people, invitation sharing, header, overview, feed, group invite link),
                               expenses/ (Add expense fields, per-person amounts / percentages / shares,
                               Dutch item editor, live breakdown; personal expenses: category and
                               payment pickers, the category dialog, a row, versions), ledger/ (expense breakdown, journal
                               entry, debts, payments and their actions, the payment and refund dialogs,
                               personal ledger transactions and breakdowns), settle/ (settlement cards,
                               the pay dialog with UPI), receipts/ (photo, bill editor, item-by-item
                               split and its preview), approvals/ (your part, the answer form, a
                               version's lines), inbox/ (a transaction at a glance, its status),
                               states, OtpInput, PhoneNumberForm, AccountCard,
                               PaymentDetailsCard (your UPI ID), icons
  data/                        Sources (`notYet` / `remote`), useSource hook, dashboard + groups + ledger + personal (rules, versions) sources, group feed,
                               live group channel (Realtime), feature list
  lib/                         env (Zod), supabase client, phone, otp, profile, groups, expenses (form → splitting engine, saving), ledger (books → positions, balances and the settlement plan, person-to-person debts, statements, share and refund explanations), debtSimplification (re-exports the shared one), settlementRounds (finalizing, paying by the plan, progress, UPI links), personalLedger (your books → transactions, running balance, filters, totals), personalExpenses (the form, payment methods, from a receipt, versions, history filters), personalCategories (categories, suggestions, merchant rules), settlements (payments), refunds, invites, receipts (reading on the device, checking, saving), receiptSplit (a receipt split item by item → the bill splitter, saving), approvals (versions and answers, your part, answering, correcting, share links), inbox (transactions, classifying, the forms they start), statements/ (bank statements read on the device: CSV, dates and amounts, narrations, the formats and matching columns by hand), money (paise), theme, auth errors
scripts/
  sms-inbox.mjs                Local-only SMS inbox for the local stack (npm run sms:inbox)
supabase/
  config.jsonc                 Local stack config (auth, SMS, Google, rate limits)
  migrations/                  Database migrations (profiles; groups, memberships, activity; members and invitations;
                               group workspace: messages, group links, live updates; group chat; group expenses;
                               expense splitting engine; split methods; group ledger; personal ledger: settlements,
                               refunds, personal expenses; debt calculation: every balance in your groups;
                               settlement rounds: finalizing, paying by the plan, UPI IDs; receipts;
                               receipt splits: a receipt split item by item as a group expense;
                               expense approvals: versions, answers, share links; personal expense
                               management: categories, merchant rules, versions, receipts; budgets
                               and savings; insights; the transaction inbox and statement imports)
  tests/                       pgTAP database tests
  functions/                   Edge Functions (Deno)
    _shared/expense-engine.ts  The expense splitting engine: the one implementation of every split method (app + server)
    _shared/create-expense.ts  Creating an expense on the server: request checks, engine, save (I/O passed in)
    _shared/record-refund.ts   Recording a refund on the server: request checks, planRefund (engine), save (I/O passed in)
    _shared/debt-simplification.ts  Balances → who pays whom (app + server)
    _shared/finalize-round.ts  Finalizing a group's expenses on the server: checks, the plan, save (I/O passed in)
    _shared/bill-split.ts      The bill splitter: a receipt divided item by item with its charges (app + server)
    _shared/split-receipt.ts   Splitting a receipt on the server: request checks, the stored receipt, bill splitter, save (I/O passed in)
    create-group-expense/      The Edge Function the app saves expenses through
    record-expense-refund/     The Edge Function the app records refunds through
    finalize-settlement-round/ The Edge Function the app finalizes group expenses through
    split-receipt/             The Edge Function the app saves a receipt split item by item through
tests/
  support/                     Test-only helpers: fake client and fake Realtime (unit), SMS sink, local stack reader
  integration/                 Real GoTrue + Postgres + Realtime tests (phone OTP, sessions, RLS, live updates, expenses, ledgers)
  e2e/                         Playwright browser tests
```

## Routes

| Route            | Who                                  | Behaviour |
| ---------------- | ------------------------------------ | --------- |
| `/login`         | signed-out only                      | Google or phone sign-in. Signed-in users are redirected. |
| `/auth/callback` | anyone                               | Google OAuth return (PKCE). Handles cancel / errors / linking. |
| `/auth/verify`   | after a code is sent                 | 6-digit OTP, resend cooldown, expiry, change number. |
| `/onboarding`    | signed-in, onboarding not completed  | Name + emoji avatar. |
| `/app`           | signed-in, onboarded                 | Dashboard |
| `/app/groups`    | signed-in                            | Your groups: search, filter (active / archived / all), sort, create |
| `/app/groups/:id`| signed-in member of that group       | The group's workspace: header (members, invite, settings), your money in the group, live activity feed and messages |
| `/app/groups/:id/info` | signed-in member of that group | Group info: description, members, admins, invite link, settings; edit, archive / restore, leave, delete; add people, invitations, roles, removal |
| `/join#<token>`  | anyone with an invitation or group link | What the invitation is for; sign in or sign up, then join. The token stays in the URL fragment, which is never sent to a server. |
| `/app/expenses/new?group=<id>` | signed-in | Add an expense to one of your active groups (the group is preselected from the link, or chosen on the page; `?transaction=<id>` starts from a payment in your inbox and marks it Group once saved) |
| `/app/groups/:id/ledger` | signed-in member of that group | The group's ledger: overview, balances (who owes, who is owed, pending payments, the group balancing to ₹0), every member's breakdown, who owes whom as a simplified settlement plan (record a payment), payments (confirm, decline, cancel), pending expenses, and every approved expense with its breakdown, journal entry and refunds (record a refund) |
| `/app/groups/:id/settle` | signed-in member of that group | Settle up: finalize the group's expenses (admins; the proposed settlements first), the open round's settlement cards (pay all or part by UPI, cash, bank transfer or another way; confirm or decline what you were paid), carry a round forward (admins), and every past round with its payments |
| `/app/groups/:id/ledger/:memberId` | signed-in member of that group | One member's ledger: what they paid, their shares, what they owe or are owed and their part in the settlement plan, person to person before simplifying, payments, refunds, and a statement of every posting with the running balance |
| `/app/ledgers`   | signed-in                            | Your ledger: every money event that affects you, personal and shared, with filters (`?from=&to=&scope=&category=&group=&type=&status=`), pending items apart, each transaction opening to its breakdown; then every group's ledger |
| `/app/expenses`  | signed-in                            | Group expenses waiting for your answer or for you to correct, the history of your personal expenses (newest or oldest first, filtered by `?from=&to=&category=&merchant=&min=&max=&method=&sort=`; each opens to edit or delete), and buttons to add a personal or a group expense |
| `/app/expenses/personal/new`, `/app/expenses/personal/:id/edit` | signed-in | Add (`?receipt=<id>` starts from one of your confirmed receipts; `?transaction=<id>` from a payment in your inbox, marked Personal once saved), change or delete a personal expense; the edit page shows every version |
| `/app/expenses/categories` | signed-in                  | Your categories (add, rename, delete), the built-in ones, and your merchant rules (add, change, delete) |
| `/app/budgets`   | signed-in                            | Budgets and savings: safe to spend and how it's worked out (Expected in apart), the balances you gave, budgets with their progress and alerts (add, change, delete), savings (set aside, use, move out, undo, history) and bills (add, change, mark paid, delete) |
| `/app/budgets/setup` | signed-in                        | Your starting point: your balance (the first time), monthly income, savings target and plan, the day your month starts, the alert |
| `/app/receipts`, `/app/receipts/new`, `/app/receipts/:id` | signed-in | Your receipts; scan one (read on the device); check, correct and confirm one; record a confirmed one as a personal expense |
| `/app/receipts/:id/split?group=<id>` | signed-in, the receipt's owner | Split a confirmed receipt item by item into one of your groups: who was there, who had each item, how fees are divided, a live preview of everyone's part |
| `/app/groups/:id/expenses/:expenseId` | signed-in member of that group | One group expense: where it is in its review, your part of it (your items, your part of taxes and fees, what you owe whom), your answer (accept, dispute, ask for a correction), the bill or how it's split, who has answered (confirm for someone invited, share link), and every version with its answers |
| `/app/groups/:id/expenses/:expenseId/edit` | signed-in, whoever added that expense | Correct it: the expense form (or, for a receipt split, the bill splitter) filled with the latest version; sending it makes a new version |
| `/review#<token>` | anyone with a share link | One expense, for one invited person: their part of it and their answer, without signing in. The token stays in the URL fragment and leaves the address bar at once. |
| `/app/settlements` | signed-in                          | Settling up across your groups: payments waiting for you to confirm, your payments in open settlement rounds, who you owe and who owes you (your part in each group's settlement plan; record a payment), payment history |
| `/app/inbox`     | signed-in                            | Your transaction inbox (`?show=open\|duplicates\|done\|ignored`): each payment's amount, who it was with, date, direction, source, reference and status; Personal, Group or Ignore; possible duplicates to review; payments you'd already recorded, to link |
| `/app/inbox/new` | signed-in                            | Type in a transaction (money out or in, amount, date, who it was with, reference, note) |
| `/app/inbox/import` | signed-in                         | Import a bank statement: choose a CSV, check what Pocky read (match the columns by hand if needed), choose the rows, consent, import; your imports (remove one); every way to bring transactions in |
| `/app/insights`  | signed-in                            | Insights: this month against last, week by week, what's changed, budgets and savings; then reports for the period you pick (`?view=daily\|weekly\|monthly`, `&end=`; or `?view=custom&from=&to=`): spending, categories, days of the week, groups, merchants, available balance |
| `/app/profile`   | signed-in                            | Account: edit name/avatar, add Google or phone, your UPI ID (payment details), sign out |
| `/app/notifications` | signed-in                        | Your notifications (`?show=unread` for unread only): newest first, each marked read or unread, opening the screen it's about; mark all as read; older ones on request |
| `/app/settings`  | signed-in                            | Appearance (system/light/dark); notifications (`#notifications`: which kinds you get in Pocky and as push notifications, push on this device, your devices); sign out of this device / everywhere; download your data; delete your account |
| `/legal/terms`, `/legal/privacy` | anyone               | Clearly labelled placeholders. |

Unauthenticated → `/login`. New user → `/onboarding`. Existing / onboarded user → `/app`, or
back to `/join` if they opened an invitation link before signing in.

Any `/app/…` screen opened from a push notification carries `?notification=<id>`: that
notification is marked read and the parameter leaves the address bar.

### App shell (Phase 2)

- **Desktop (≥ 1024 px):** left sidebar with the brand, the Inbox button (how many transactions wait to be classified; Phase 11), the notifications bell (how many are unread; Phase 12), an **Add expense** button,
  navigation (Dashboard, Groups, Expenses, Budgets, Ledgers, Settlements, Insights, Inbox), Settings and a
  profile chip.
- **Phones:** a top bar (menu → drawer with the full navigation, the Inbox button, the notifications bell) and a bottom bar (Dashboard,
  Groups, central **+**, Insights, Profile).
- All `/app/*` pages are nested routes, so navigation is client-side and never touches the session.
  While the session and profile load, a skeleton of the shell is shown.
- Each screen is wrapped in an error boundary (Phase 12): if one fails to render, it says so with
  **Try again** and **Go to the dashboard**, the rest of the shell keeps working, and moving to
  another screen clears it.

### How dashboard data works

Every dashboard figure, list and chart reads from a **source** (`src/data/dashboard.ts`):

```ts
groups: dashboardGroupsSource, // remote('groups:dashboard', …) since Phase 3A; notYet('groups') before
```

Before its module exists, a source is `notYet(feature)`, which renders an honest "— · Arrives
with …" state without a request. When the module lands, the source becomes a real query, as
groups did (`src/data/groups.ts`):

```ts
remote('groups:dashboard', async ({ client, userId, signal }) => /* list_my_groups() → cards */)
```

The components already handle the loading (skeleton), error (retry) and data states. Those states are
covered by unit tests using test-only fixtures. Amounts are integer paise, formatted by
`formatPaise`. The real data today is the user's profile (name, avatar, verified contact details)
and their groups, with each group's total spending and what you paid (Phase 4A). Since Phase 5A,
group balances, and the dashboard's "You owe" and "You are owed", are the sums of your postings in
each group's ledger (see [Group financial ledger](#group-financial-ledger-phase-5a)). Since Phase 5B,
"Total personal spending" and "Recent activity" come from your personal ledger (see
[Personal financial ledger](#personal-financial-ledger-phase-5b)). Since Phase 9B, "Available
balance", "Savings reserved", "Budget progress" and the Safe to spend card come from your money
overview (see [Budgets, savings and safe to spend](#budgets-savings-and-safe-to-spend-phase-9b)).
Since Phase 10, the Spending overview's panels (this month by category, this week and this month
against the same days before) come from your insights (see
[Financial insights](#financial-insights-phase-10)). Every dashboard figure is real now. Since
Phase 11, the header's Inbox button shows how many transactions wait to be classified (see
[Transaction inbox and imports](#transaction-inbox-and-imports-phase-11)). Since Phase 12, the
bell beside it shows how many notifications are unread, and the money figures refresh when a
notification about money arrives (see
[Notifications and application hardening](#notifications-and-application-hardening-phase-12)).

---

## Local development

Prerequisites: **Node ≥ 22.12**, **Docker Desktop** (running).

```bash
npm install

# 1. Local Supabase config (git-ignored). Generate the test-sink secret as shown in the file.
cp supabase/.env.example supabase/.env

# 2. Start the local Supabase stack (first run pulls Docker images) — applies migrations.
npm run db:start

# 3. App env (git-ignored). Use API_URL and PUBLISHABLE_KEY from `npx supabase status`.
cp .env.example .env.local

npm run dev            # http://localhost:5173
```

### Phone sign-in locally (no SMS provider, no SMS credits)

The local stack has no SMS provider, so it never texts anyone. Codes are still real: Supabase
Auth generates, expires and checks them exactly as in production. Two ways to receive one:

**1. Local SMS inbox: any number, including your own.** In a second terminal:

```bash
npm run sms:inbox      # then open http://127.0.0.1:54330
```

Sign in with any mobile number (India +91 is the default). The code appears on the inbox page
within a second. Nothing is sent to the phone. The inbox keeps codes in memory for 10 minutes,
never prints them and never writes them to disk. Stop it (Ctrl+C) before running
`npm run test:integration` or `npm run test:e2e`, because their SMS sink uses the same port.

**2. Local test credentials: fixed codes, no inbox needed.**

| Country (pick in the selector) | Number | Code |
| --- | --- | --- |
| United States (+1) | `201 555 0100` | `123456` |
| United States (+1) | `201 555 0101` | `123456` |

These are reserved fictional numbers that nobody owns, configured in `supabase/config.jsonc` →
`auth.sms.test_otp` for the local stack only. `0100` is for trying things by hand. The e2e
tests use `0101`, and delete that account afterwards if the test created it. Never configure test
numbers on a hosted project.

With neither running, other numbers fail after a few seconds with "We couldn't send a code". In
`npm run dev` the message also says how to get a code locally.

To register the same number again as a brand-new user, delete it in Studio
(http://127.0.0.1:54323 → Authentication → Users) or reset the local database with
`npm run db:reset`. The profile is removed with the user.

> Local SMS codes stay valid for longer than 5 minutes: the Supabase CLI hardcodes the local
> expiry to 6000 s. The app still counts down 5 minutes (`VITE_OTP_EXPIRY_SECONDS`), as it does
> against a hosted project.

### Google sign-in locally

Google sign-in is disabled until you add your own OAuth client (see
[Google OAuth setup](#google-oauth-setup)). Until then the app says "Google sign-in isn't set up
on this Pocky server yet" instead of pretending.

If `.env.local` is missing or invalid, the app shows a "Pocky isn't connected yet" screen. It
never falls back to sample data, and it refuses to start with a secret/service-role key.

### Tests

```bash
npm test                  # unit tests (jsdom, fake client — test-only), incl. the expense splitting engine, the bill splitter, refunds, the personal ledger, personal expenses and categories, budgets, savings and safe to spend, insights and their charts, bank statements read on the device, the transaction inbox, and debt simplification, with fast-check property tests
npm run typecheck
npm run test:db           # pgTAP: triggers, constraints, privileges, group + member RLS and guards, messages, group links, who may join a group's live channel, who may read and send messages, expenses (save_group_expense: server-only, validation, RLS, commit-time checks), the ledger (balanced entries, reversals, append-only, pending expenses, balance guards, who may read it), payments, refunds, personal expenses and the personal ledger, every balance in your groups, settlement rounds (finalizing, partial payments, carrying forward, UPI IDs), receipts (the private bucket's policies, photos only at their receipt's path, bills saved as given, confirming), receipt splits (save_receipt_split: server-only, the bill copied from the receipt, every line once, commit-time checks, split once, locked, who may read it), expense approvals (versions kept for good, answers append-only, approving and disputing, corrections, share links, confirming for someone, only approved versions in the books), personal expense management (categories of your own, suggestions and learning, merchant rules, versions, a receipt used once, group books untouched), budgets, savings and safe to spend (each figure's definition, bills due, savings limits, every group expense counted once), insights (spending netted by day, merchants, groups, the balance day by day, agreeing with the money overview; yours alone), the transaction inbox (duplicates by reference, imports with consent, classifying, links to expenses, yours alone), notifications (who is told what, never the actor, preferences, budget alerts, reminders, live channels, push queue), your data (export, deletion with the books intact), a security audit of the whole schema (needs db:start)
npm run test:integration  # real GoTrue + Postgres + Realtime: OTP, expiry, rate limits, sessions, profile + group RLS, members and invitations, live group updates and chat, expenses through the create-group-expense Edge Function (preview = what the server saves; client shares ignored), the ledger (books, corrections, who can read them, live "ledger" signals), the personal ledger (personal expenses, refunds through the record-expense-refund Edge Function, payments confirmed and declined, transactions read back), who owes whom (the same settlement plan from both ways of reading balances, followed to zero), settlement rounds through the finalize-settlement-round Edge Function (paid in parts, settled, carried forward), receipts saved as read on the device, with or without their photo, receipts split item by item through the split-receipt Edge Function (preview = what the server saves, adding up to the bill; a batch of generated bills), expense approvals (disputed, corrected, answered through a share link signed out, confirmed for someone, corrections of approved expenses withdrawn; balances only from approved versions), personal expense management (categories, suggestions, a correction learned, versions, a receipt attached once, group balances untouched), safe to spend followed through group and personal spending, a payment, a bill and savings, insights agreeing with the Budgets page, a bank statement imported and classified, notifications live on your own channel, push through the send-push Edge Function, double taps and concurrent answers counted once, export and deletion through the delete-account Edge Function (needs db:start)
npm run test:google       # Google OAuth configuration of the local stack (also part of test:integration)
npm run test:ocr          # the real Tesseract (WebAssembly, in Node) reading the receipt photos in tests/fixtures/receipts: no network, no AI
npx playwright install chromium   # once
npm run test:e2e          # browser journeys against the local stack, including two members in two browsers and the complete user journeys (journeys.spec.ts) (needs db:start)
```

Google checks depend on whether Google is configured in `supabase/.env`. When it isn't, the
tests check that the Auth server refuses Google and the app says so; the configured-Google
tests are reported as skipped. When it is, they check the hand-off to Google (client ID, callback
URL, PKCE), and that Google itself accepts the client ID and redirect URI. No automated test can
sign in to a real Google account, so the last step is manual (see below).

Integration and e2e tests receive real OTPs from GoTrue through a local send-SMS hook that
points at an in-memory sink (`tests/support/sms-sink.ts`, signature-verified, never printed or
stored). Test users, the groups they created and their receipt photos are deleted afterwards.
Receipts are read in the browser by the real reader (Tesseract), from the app's own files: no
test calls any AI or paid service.

> **Windows: `listen EACCES: permission denied 127.0.0.1:54330`.** Windows sometimes reserves a
> range of ports that includes 54330 (check with `netsh interface ipv4 show excludedportrange
> protocol=tcp`), often after Docker/WSL starts. Free it from an administrator terminal with
> `net stop winnat` then `net start winnat` (or reboot), then run the tests again.

---

## Environment variables

### Frontend (`.env.local`, browser-visible — public values only)

| Variable | Required | Purpose |
| --- | --- | --- |
| `VITE_SUPABASE_URL` | yes | Supabase project URL |
| `VITE_SUPABASE_PUBLISHABLE_KEY` | yes | Publishable key (`sb_publishable_…`) or legacy anon key. **Never** a secret/service-role key — the app refuses those. |
| `VITE_OTP_EXPIRY_SECONDS` | no (300) | Must match the project's SMS OTP expiry |
| `VITE_OTP_RESEND_SECONDS` | no (60) | Must match the project's minimum SMS interval |
| `VITE_FIREBASE_API_KEY`, `VITE_FIREBASE_PROJECT_ID`, `VITE_FIREBASE_MESSAGING_SENDER_ID`, `VITE_FIREBASE_APP_ID`, `VITE_FIREBASE_VAPID_KEY` | no | Push notifications (Phase 12): the Firebase web app's config and its Web Push key. All five, or push is off ("not set up"). Public by design. |

### Local Supabase stack (`supabase/.env`, read by the Supabase CLI only)

| Variable | Purpose |
| --- | --- |
| `SUPABASE_AUTH_EXTERNAL_GOOGLE_ENABLED` / `_CLIENT_ID` / `_SECRET` | Google OAuth for the local stack |
| `SUPABASE_AUTH_SMS_TWILIO_ACCOUNT_SID` / `_MESSAGE_SERVICE_SID` / `_AUTH_TOKEN` | Placeholders locally (see note in config.jsonc) |
| `POCKY_LOCAL_SMS_SINK_ENABLED` / `POCKY_LOCAL_SMS_SINK_SECRET` | Local send-SMS hook: delivers codes to the local SMS inbox (`npm run sms:inbox`) or the automated tests' sink |

Push notifications (optional) also need, on the server only: the Edge Function secret
`FIREBASE_SERVICE_ACCOUNT` and two Vault secrets in the database. See
[Push notifications](#push-notifications).

### Where each kind of setting lives

| Kind | Examples | Where |
| --- | --- | --- |
| Public frontend config | Supabase URL, publishable key, OTP timings | `.env.local` (local) / hosting provider env (prod). Visible to anyone using the app. |
| Backend-only secrets | Supabase secret / service-role key, database password, Firebase service account | Never in this app. Only the Supabase CLI and tests use the local service key, read at runtime from `supabase status`. Push: `FIREBASE_SERVICE_ACCOUNT` (Edge Function secret) and the Vault secrets `pocky_functions_url` / `pocky_service_role_key`. |
| Supabase-managed provider config | Google Client ID + **Client Secret**, SMS provider credentials, OTP expiry, rate limits | Local: `supabase/.env` + `supabase/config.jsonc`. Hosted: Supabase Dashboard → Authentication. |

No secrets are needed in the frontend. The Google client secret and SMS provider credentials live
only in Supabase. All `.env` files are git-ignored. Only the `*.env.example` files are meant to
be committed.

---

## Hosted Supabase setup

1. **Create a project** at supabase.com. Note the project ref, URL and publishable key.
2. **Apply the migrations** (do not create tables by hand):
   ```bash
   npx supabase login
   npx supabase link --project-ref <your-project-ref>
   npx supabase db push
   ```
   > Do **not** run `supabase config push` without reviewing it: `config.jsonc` contains
   > local-only settings (fictional test OTP numbers, placeholder Twilio values, and the local
   > SMS-sink hook) that must never reach production. Configure hosted Auth in the dashboard.
   Then **deploy the Edge Functions** (expenses are saved through one since Phase 4B, refunds
   recorded through another since Phase 5B, group expenses finalized through a third since Phase 6B,
   receipts split item by item through a fourth since Phase 7B; receipts are read in the browser
   and need no function):
   ```bash
   npx supabase functions deploy create-group-expense --no-verify-jwt
   npx supabase functions deploy record-expense-refund --no-verify-jwt
   npx supabase functions deploy finalize-settlement-round --no-verify-jwt
   npx supabase functions deploy split-receipt --no-verify-jwt
   ```
   Each function checks the caller's session itself with the Auth server, so the gateway's JWT
   check is off (`--no-verify-jwt`, as in `config.jsonc`). They use the `SUPABASE_URL` and
   `SUPABASE_SERVICE_ROLE_KEY` secrets every hosted project provides; nothing else to set. Deploy
   the migrations and the functions together: the app can't add expenses, record refunds,
   finalize group expenses or split receipts until both are live.
3. **Authentication → URL Configuration**
   - Site URL: your production URL, e.g. `https://pocky.example.com`
   - Redirect URLs: `https://pocky.example.com/auth/callback` (add any preview/staging URLs too)
4. **Authentication → Providers**
   - **Email: disable.** Pocky does not offer email sign-in; leaving it on opens an extra sign-up path.
   - **Phone: enable**, and keep **"Enable phone confirmations" ON**. With it off, Supabase marks a
     number as confirmed when a code is merely *requested*; Pocky relies on confirmation meaning
     "the OTP was verified". (This was caught by the integration tests.)
   - SMS OTP expiry: `300` seconds · OTP length: `6` (match `VITE_OTP_EXPIRY_SECONDS`).
   - Google: see below.
5. **Authentication → Sign In / Providers → Allow manual linking: ON** (lets a signed-in user add
   Google to their account; linking always requires signing in to both identities).
6. **Authentication → Rate Limits**: keep the defaults or tighten them (SMS sent per hour, sign-ins
   and verifications per 5 minutes per IP). Consider enabling CAPTCHA (hCaptcha/Turnstile) before
   launch to limit SMS pumping.
7. **Realtime → Settings → Allow public access: OFF.** Pocky only uses private channels, so this
   makes the server refuse any channel without an authorisation policy (see Phase 3C). No
   publication changes are needed: the database sends its signals with `realtime.send`.
8. Set `VITE_SUPABASE_URL` / `VITE_SUPABASE_PUBLISHABLE_KEY` in your hosting provider's env.

## Google OAuth setup

Pocky uses Supabase Auth's Google provider with PKCE:
Google → Supabase (`/auth/v1/callback`) → Pocky (`/auth/callback?code=…`). The code is exchanged
in the same browser that started sign-in. The Google **client secret is only ever stored in
Supabase**, never in the app or `.env.local`.

### 1. Google Cloud (one-time)

1. Open https://console.cloud.google.com/ and create a project (e.g. "Pocky"), or pick one.
2. Open **Google Auth Platform** (https://console.cloud.google.com/auth/overview). If it says
   "not configured yet", click **Get started**:
   - App information: App name `Pocky`, User support email: your address.
   - Audience: **External**.
   - Contact information: your address. Agree to the policy, then **Create**.
3. **Data Access** (https://console.cloud.google.com/auth/scopes) → **Add or remove scopes**:
   tick `.../auth/userinfo.email`, `.../auth/userinfo.profile` and `openid` → **Update** →
   **Save**. These are non-sensitive scopes, so Google needs no app review for them.
4. **Audience** (https://console.cloud.google.com/auth/audience) → **Test users** → **Add users**:
   add every Google account that should be able to sign in while the app is in **Testing**.
   Accounts not on this list are refused by Google.
5. **Clients** (https://console.cloud.google.com/auth/clients) → **Create client**:
   - Application type: **Web application**. Name: `Pocky`.
   - Authorized JavaScript origins: `http://localhost:5173` (and your production URL later).
   - Authorized redirect URIs: this is **Supabase's** callback, not Pocky's:
     - Local stack: `http://127.0.0.1:54321/auth/v1/callback`
     - Hosted: `https://<project-ref>.supabase.co/auth/v1/callback` (shown on the Supabase
       Dashboard's Google provider page; use your custom auth domain instead if you have one)
   - **Create**, then copy the **Client ID** and **Client secret**. Google shows the secret in
     full only now, so keep it (or download the JSON) somewhere safe.

### 2a. Local stack

Edit `supabase/.env` (git-ignored) yourself; never paste the secret into the app or a chat:

```bash
SUPABASE_AUTH_EXTERNAL_GOOGLE_ENABLED=true
SUPABASE_AUTH_EXTERNAL_GOOGLE_CLIENT_ID=<Client ID>.apps.googleusercontent.com
SUPABASE_AUTH_EXTERNAL_GOOGLE_SECRET=<Client secret>
```

Then restart the stack and check the configuration:

```bash
npm run db:stop
npm run db:start
npm run test:google    # Supabase → Google hand-off, client ID and redirect URI accepted by Google
npm run dev            # then: http://localhost:5173 → Continue with Google
```

`test:google` cannot check the client secret: Google only checks it after someone signs in. A
wrong secret shows up after you choose your account, as "Google sign-in isn't set up correctly
on this Pocky server".

### 2b. Hosted project (production)

1. Google client: add `https://<project-ref>.supabase.co/auth/v1/callback` to Authorized redirect
   URIs and your production origin (e.g. `https://pocky.example.com`) to JavaScript origins.
   Remove `localhost` entries from a production-only client, or use separate clients for local
   and production.
2. Supabase Dashboard → **Authentication → Sign In / Providers → Google**: enable, paste the
   Client ID and Client Secret, **Save**.
3. Supabase Dashboard → **Authentication → URL Configuration**: Site URL
   `https://pocky.example.com`; Redirect URLs `https://pocky.example.com/auth/callback`.
4. Google Auth Platform → **Audience** → **Publish app** when you're ready for everyone (in
   Testing only listed test users can sign in). Basic scopes don't need a security review, but
   Google may ask for brand verification (app name, logo, homepage, privacy policy link) before
   showing your branding. That can take a few business days.

### What the user sees when something is wrong

| Problem | What happens |
| --- | --- |
| Google not enabled on the server | Pocky says "Google sign-in isn't set up on this Pocky server yet" and doesn't redirect |
| Wrong client ID / missing redirect URI | Google shows its own error page (`invalid_client` / `redirect_uri_mismatch`). `npm run test:google` reports which one |
| Wrong client secret | Back in Pocky: "Google sign-in isn't set up correctly on this Pocky server". Nobody is signed in |
| User cancels / presses Back | "Google sign-in was cancelled", or the login page resets. Nothing is created |
| Account not on the Test users list | Google refuses ("Access blocked") while the app is in Testing |
| Callback opened in another browser / reused | "That sign-in link expired or was opened in a different browser" |

## SMS provider setup (production)

Locally no provider is needed (see [Phone sign-in locally](#phone-sign-in-locally-no-sms-provider-no-sms-credits)).
**Real SMS delivery has not been configured or tested for Pocky yet.** It needs a paid provider
account. Supabase Auth supports **Twilio**, **Twilio Verify**, **MessageBird**, **Vonage** and
**Textlocal** directly, or any gateway (e.g. an Indian one such as MSG91) through a
**Send SMS Hook**.

**Twilio (Programmable Messaging):**
1. Create a Twilio account, buy/enable a sender, and create a **Messaging Service** with it.
2. Supabase Dashboard → **Authentication → Sign In / Providers → Phone**: enable Phone, keep
   **Enable phone confirmations** on, SMS provider **Twilio**, then enter the **Account SID**,
   **Auth Token** and **Messaging Service SID**.
3. SMS message template: `Your Pocky code is {{ .Code }}. It expires in 5 minutes. Never share it with anyone.`
4. **SMS OTP expiry `300`** s and **OTP length `6`** (match `VITE_OTP_EXPIRY_SECONDS`).

**Twilio Verify** instead: enter the Account SID, Auth Token and **Verify Service SID**. Twilio
then generates and texts the code with its own template and expiry, so Supabase's template is
not used. Set `VITE_OTP_EXPIRY_SECONDS` to the Verify service's code lifetime.

**India (TRAI DLT):** commercial SMS to Indian numbers must be registered on a DLT platform
(e.g. Jio, Airtel, Vi or BSNL portals) under TRAI's TCCCPR rules:
- register your business as a **Principal Entity** (PE ID),
- register a **header / sender ID** (6 characters for transactional/service SMS),
- register the **content template** in the *Service Implicit* (OTP) category, with the code as a
  variable, e.g. `Your Pocky code is {#var#}. It expires in 5 minutes. Never share it with anyone.`
  The text sent must match the registered template exactly, or operators block it,
- make sure your provider sends with your PE ID, header and template ID. Some providers'
  OTP/verify products send to India with their own pre-registered templates, so check your
  provider's India documentation.

International providers often cost more and deliver less reliably to India without DLT
registration. An Indian gateway connected through a Send SMS Hook (an Edge Function that receives
the same signed payload the local SMS inbox does) is a common choice. Not implemented yet.

**Rate limits and abuse** (Dashboard → Authentication → Rate Limits): keep the defaults or
tighten them. The minimum interval between SMS to one number is 60 s (matches
`VITE_OTP_RESEND_SECONDS`). There is also a project-wide cap on SMS sent per hour (the hosted
default is low; raise it deliberately). Enable CAPTCHA (hCaptcha/Turnstile) before launch to
limit SMS pumping, and consider restricting the countries you send to.

Pocky never sees, stores or logs OTP values: codes are generated, sent and checked by Supabase
Auth. The local SMS inbox only shows them on a local page, from memory.

---

## Data model and security (Phase 1)

`public.profiles` (1:1 with `auth.users`): `id`, `full_name`, `email`, `phone_number`,
`avatar_url`, `avatar_emoji`, `auth_provider`, `onboarding_completed`, `created_at`, `updated_at`.

- **Created by the database, exactly once, only after verification.** A trigger on `auth.users`
  inserts the profile when an email (Google) or phone (OTP) becomes confirmed; `ON CONFLICT DO
  NOTHING` + primary key guarantee one row. Requesting an OTP alone never creates a profile.
- **Identity fields mirror verified Auth state.** `email` / `phone_number` only ever hold
  verified values; a pending phone change appears only after its OTP is verified.
- **RLS:** users can read and update only their own row; no client inserts or deletes; `anon`
  has no access. **Column grants** limit client updates to `full_name`, `avatar_emoji` and
  `onboarding_completed`; check constraints validate them server-side; onboarding can't be undone.
- **Google profile data** (name, avatar) is taken only from Google's claims and never
  overwrites what the user chose. Client-supplied metadata on phone sign-ups is ignored.
- **No automatic merging.** Adding Google or a phone requires being signed in *and* verifying
  the new identity. A Google account or number that belongs to another user is refused.
- **Sessions** are managed by supabase-js (persisted in `localStorage`, auto-refreshed, PKCE for
  OAuth). Restored sessions are re-validated with the Auth server; revoked/expired sessions end
  with a "Your session has ended" message. Sign-out clears the device first, then revokes the
  session's refresh token on the server.

---

## Groups (Phase 3A)

Reusable groups for each crew you share costs with: College Friends, Roommates, Goa Trip, Family,
Office Colleagues. Migration: `supabase/migrations/20261206120000_create_groups.sql`.

**Tables**
- `public.groups`: `name` (1–50 chars, trimmed), `emoji`, `theme` (cover colour: `peach`, `mint`,
  `lavender`, `sky`, `blush`, `butter`), optional `description` (≤ 300, line breaks allowed),
  `status` (`active` | `archived`, with `archived_at`), `created_by`, timestamps.
- `public.group_members`: `(group_id, user_id)`, `role` (`admin` | `member`), `joined_at`,
  `left_at`. Leaving keeps the row with `left_at` set, so history keeps its people. Phase 3B adds
  an `id`, a `status` (`active`, `pending`, `left`, `removed`) and pending, phone-only rows.
- `public.group_activity`: append-only history (created, renamed, icon / colour / description
  changed, archived, restored, member left, admin assigned). It drives each card's "last
  activity" and the group page's Activity list. Only the database writes to it.

**Security**
- **Membership-based RLS.** Users read a group, its memberships and its activity only while they
  are an active member. Non-members get no rows and can't tell whether a group exists.
  `anon` has no access.
- **No direct inserts or deletes.** Everything except editing goes through `security definer`
  functions that check the caller and change things in one transaction: `create_group`,
  `set_group_archived`, `leave_group`, `delete_group`. Reads that need other members' names
  (`list_my_groups`, `get_group_members`, `get_group_activity`) return names and avatars, never
  emails. Which phone digits members see is described in Phase 3B below.
- **Editing** is a plain `UPDATE` of `name`, `emoji`, `theme` or `description` (column grants),
  allowed for admins only (RLS). Archived groups are read-only until an admin restores them.
- **The creator becomes the group's admin.** If the last admin leaves, the longest-standing
  member becomes admin. The only member can't leave: they archive or delete the group instead.
- **No duplicate groups from repeated submissions.** The create form sends a request id
  (`creation_request_id`, unique per creator). A double click, or a retry after a lost
  response, returns the group that already exists. The submit button is also locked while saving.
- **Money guard.** A group with outstanding balances can never be deleted: `delete_group`
  refuses it, and a `before delete` trigger refuses it on every path, Studio included. A member
  with an outstanding balance can't leave.
  Balances come from `private.member_balance_paise()`, which since Phase 5A adds up the member's
  postings in the group's ledger. So a member who owes (or is owed) can't leave or be removed, and
  a group where anyone owes anyone can't be deleted, until it's settled (settlements are a later
  phase).

Errors the app maps to messages: `42501` not allowed, `23514` invalid value, `PKY01`
outstanding balance, `PKY02` last member can't leave, `PKY03` group is archived.

**Hosted project:** apply the migration with `npx supabase db push`, as described in
[Hosted Supabase setup](#hosted-supabase-setup).

## Group members and invitations (Phase 3B)

Migration: `supabase/migrations/20261207120000_group_members_and_invitations.sql`.

**Adding people.** From the group's Invite button, or the Members card in group info, "Add people" adds someone by mobile number (with
country code), from **People you know on Pocky** (users you already share a group with), or, where
the browser has a contact picker (Chrome on Android), from the phone's contacts. The picker is the
browser's own: it asks first, and Pocky only sees the one contact chosen. Admins decide whether
every member can add people or only admins (Group info → Settings → "Members can add people").

**Someone who isn't on Pocky yet** becomes a *pending* membership: a real `group_members` row
holding their number (and the name the inviter typed), with no account attached. Two ways in:
- **They sign up (or add a phone) and verify that number.** A trigger on `profiles.phone_number`
  attaches their account to the pending row itself. That column only ever holds a number whose OTP
  was verified, which is the proof of ownership.
- **They open their invitation link** (shared by WhatsApp, SMS, the system share sheet or copy).
  This works even if they sign up with a different number or with Google.

**Invitation links** look like `/join#<token>`:
- 32 random bytes from `pgcrypto`. Only a SHA-256 hash is stored, so the token is shown to the
  inviter once.
- Valid for **7 days** and **single use**: once accepted, nobody else can use it.
- **Invite again** issues a new link and the previous one stops working. Cancelling an invitation
  stops it too.
- `get_group_invite` (also callable signed out) shows the group, the inviter, the invited name and
  the member count, never phone numbers. Joining (`accept_group_invite`) needs an account with a
  finished profile. A signed-out visitor's link waits in that browser tab (session storage) while
  they sign in or sign up, then Pocky brings them back to it.
- Anyone holding a valid link can join, so the app asks people to send it only to the invitee.

**Member profiles.** Members are listed with their name, avatar, role (admin / member) and status:
- **Current:** tap someone for their profile.
- **Invited:** with the link's expiry and who sent it.
- **Past members:** people who left or were removed.

Phone numbers are shown where appropriate:
- **Your own number:** in full.
- **A pending invitee's number:** in full, to admins and to whoever invited them.
- **Everyone else:** the last four digits only (`•••• 3210`).

The table's `phone` and `invite_token_hash` columns can't be read directly. Clients may select
only `id, group_id, user_id, role, status, joined_at, left_at`.

**Managing members** (all through `security definer` functions; clients can't write
`group_members`):

| Action | Who |
| --- | --- |
| Add by phone or by user | admins, or every member if the group allows it |
| Invite again | admins, members if the group allows adding, the original inviter |
| Cancel an invitation | admins, the original inviter |
| Make admin / remove as admin | admins. A group always keeps at least one admin |
| Remove a member | admins (not themselves: they leave instead) |
| Leave | any member (Phase 3A rules) |

Limits: up to **100 members and invitations** per group, and **50 additions per person per hour**,
which also limits using "add by phone" to probe which numbers are on Pocky.

**History is never deleted.** Leaving or being removed sets the row's `status` (`left` or
`removed`) and keeps it. Someone who comes back gets their original row again. Balances are now
keyed by membership (`private.member_balance_paise(member_id)`), so a pending member can have a
balance once expenses exist, and it follows them when they join. A member with an unsettled
balance can't leave or be removed.

New error codes: `PKY04` group full, `PKY05` too many additions in an hour, `PKY06` already a
member or already invited, `PKY07` remove yourself (leave instead), `PKY08` last admin,
`PKY09` invitation not valid or cancelled, `PKY10` invitation expired, `PKY11` invitation already
used.

**Hosted project:** apply with `npx supabase db push`. Invitation links use the site's own origin,
so they work on whichever domain serves the app. Make sure `/join` is served by the SPA fallback
like every other route.

## Group workspace and activity feed (Phase 3C)

Migration: `supabase/migrations/20261208120000_group_workspace.sql`.

**The group page** (`/app/groups/:id`) is the group's workspace:
- **Header:** name, icon and colour, status and your role; member avatars and count (linking to
  group info); **Invite** (for people who may add members); **Info & settings**.
- **Your money here:** total group spending, what you paid, what you owe, what you're owed,
  pending expenses and outstanding settlements. Since Phase 5A all of them come from the group's
  ledger: spending and what you paid from the approved expenses' postings, what you owe or are
  owed from your balance (the sum of your postings), pending expenses and what's still to settle
  from the books. A **Ledger** link (also in the header) opens the group's ledger.
- **Activity:** a chat-style feed, oldest at the top. It holds messages, money cards and changes
  to the group (joined, left, renamed and so on).
  - It loads 30 items at a time, with "Show earlier activity" for more.
  - Items are grouped by day. If you've scrolled up, new items show as "N new updates".
  - Messages are bubbles, with yours on the right. Expenses, payments and settlements are cards
    with a coloured header, a title and the amount. Changes are small centred notes.
  - The message box sits at the bottom: Enter sends, Shift+Enter starts a new line.

**Group info** (`/app/groups/:id/info`) is a separate panel. It has the description and who
created the group, the members, the admins, the invite link and the settings ("Members can add
people"). It also has leave, archive, restore and delete. Editing the group, adding people and
member profiles (Phases 3A and 3B) are here too.

**Messages** are `group_activity` rows with `kind = 'message'` and the text in `body`. Members
post them through `post_group_message(group, body, request_id)`:
- Only active members of active groups can post. An archived group is read-only (`PKY03`).
- The app and the database tidy messages the same way: line endings normalised, control
  characters removed, at most one blank line in a row, trimmed. A message must be 1–1000
  characters (`22023` otherwise).
- The request id makes retries safe. Sending the same message again after a lost response
  returns the original instead of posting it twice.
- Each person can post at most 20 messages a minute (`PKY12`).
- Members who join later can read earlier messages, like the rest of the group's history.
  Messages can't be edited or deleted yet.

**Money events.** The feed displays `expense_created`, `expense_approved`,
`expense_disputed`, `payment_recorded` and `settlement_completed`. `create_group_expense` writes
`expense_created` (Phase 4A); approvals (Phase 8) write `expense_approved`, `expense_disputed`
and `expense_revised` (a correction), and settling up writes the rest. The contract, enforced by a constraint:
`details.amount_paise` must be a whole number of paise from 1 to 10^13. The details may also hold
a `title`, an `expense_id`, a `user_id` (the other person, such as who was paid) and a `reason`
(for disputes).

**Group invite link** (`/join#<token>`): one link to share in a group chat. It's in group info,
and in Add people → "Invite with a link instead".
- Anyone who opens it can join until it expires after 7 days. It works any number of times, up to
  the group's 100-member limit (`PKY04`).
- People who may add members can create and share it. Only admins can reset it (the old link
  stops working at once) or turn it off.
- If an admin switches off "Members can add people", a link created by a non-admin is turned off
  too.
- Someone who was removed can't use it to come back (`PKY13`); someone who left can. It doesn't
  work for an archived group (`PKY09`) or after it expires (`PKY10`).
- Unlike personal invitations, the token is stored as-is, because it has to be shown again to
  every member who shares it. It lives in `private.group_invite_links`, which clients can't read.
  `get_group_invite_link` returns it only to people who may share it.
- Every create, reset and turn-off appears in the feed.

**Live updates (Supabase Realtime).** Each group has a private channel, `group:<id>`:
- Triggers on `group_activity`, `group_members` and `groups` call `realtime.send` once per
  statement. Each sends a content-free signal: `activity` (with the newest activity id),
  `members`, `group` or `deleted`. Signals carry ids only, never names, messages or amounts.
- The page then reloads what changed through the functions above, so every permission rule
  applies to live data too.
- **Who can listen:** an RLS policy on `realtime.messages` lets a signed-in user join
  `group:<id>` only while they're an active member (`private.can_receive_group_topic`). Removed
  members, people who left, invitees and outsiders are refused. There's no insert policy, so no
  client can send on the channel; only the database does.
- **Catching up:** when the channel connects, and whenever it reconnects after a drop, the page
  reloads the group and the feed once. The feed's header shows Live, Connecting… or
  Reconnecting….
- If a member is removed, or the group is deleted, while someone has it open, their page says so.
- The Realtime server starts streaming a project's database signals when the first private
  channel joins, a moment after it reports the channel as connected. A change made in that moment
  shows up with the next signal or on reload. The integration tests wait for the stream before
  they start.

New error codes: `PKY12` too many messages; `PKY13` removed members can't rejoin with the group
link.

**Hosted project:** apply the migration with `npx supabase db push`, and switch off Realtime's
public access ([Hosted Supabase setup](#hosted-supabase-setup), step 7).

## Group chat (Phase 3D)

Members message each other inside each group, in real time. Migration:
`supabase/migrations/20261209120000_group_chat.sql`.

**Where messages live.** A message is a `group_activity` row with `kind = 'message'` and its text
in `body` (added in Phase 3C). The chat and the group's events (joins, expenses, approvals,
settlements…) share one ordered timeline, so a conversation reads in the order things happened.
There's no separate messages table to keep in step.

**Who can read and send** (`supabase/tests/group_chat.test.sql`):
- Only **active members** of the group, at both doors: the table's RLS policy ("Members can read
  their groups' activity") and the functions the app calls (`get_group_activity`,
  `post_group_message`).
- Outsiders, members who left, removed members and signed-out visitors read nothing and can't
  post (`42501`). A removed member can't read even their own messages, which stay in the
  conversation with their name.
- Someone who rejoins reads the whole conversation again, like any member.
- Clients can't insert, edit or delete rows; messages go through `post_group_message`.
- This phase narrows what clients can read from the table to the columns the app shows. The
  sender's retry key (`request_id`) isn't readable.

**In the app** (the Activity card on the group page):
- **Sending:** your message appears at once, marked "Sending…", and the box is free for the next
  one. Messages go out one at a time, in the order you wrote them.
- **If one fails:** it stays in the chat as "Not sent", with the reason (rate limit, no longer a
  member, group archived…), **Retry** and **Remove**. A retry reuses the message's request id, so
  even if the first attempt reached the server after all, the message is stored only once.
- **Senders:** other people's messages show their name and avatar. Several messages from one
  person within 5 minutes form a run, with the name shown once at the top and the avatar once at
  the bottom (screen readers still hear the name on each). Yours are on the right. Every message
  shows its time, with the full date on hover, and days are separated.
- **History:** oldest at the top, 30 at a time, with "Show earlier activity". There's a loading
  state, and a Try again if loading fails.
- **Empty conversation:** "No messages yet. Say hello to everyone in …" until someone writes.
- **Live:** other members' messages arrive without reloading (Phase 3C's private Realtime
  channel). Expense, payment and settlement events show as cards, separate from messages, and
  joins and other changes as small notes.

**Not included yet:** attachments, voice messages, reactions, replies, editing or deleting
messages, typing indicators, read receipts and unread counts. A message that hasn't been sent is
lost if you leave the page before retrying.

**Hosted project:** apply the migration with `npx supabase db push` (and, since Phase 4B, deploy
the Edge Function: see Hosted Supabase setup).

---

## Group expenses (Phase 4A)

Members add expenses to their groups and choose how each one is split. Migration:
`supabase/migrations/20261210120000_group_expenses.sql`. Balances, settlements, payments and
debt simplification are later phases: an expense is recorded with everyone's exact share, but it
doesn't change anyone's balance yet.

**In the app.** **Add expense** on a group's page, in the + sheet (phones) or the sidebar's Add
expense sheet (desktop), and in the dashboard's quick actions. From inside a group it opens with
that group chosen. The page (`/app/expenses/new?group=<id>`) has:
- **Details:** the group, what it was for (title), the total amount, the date (today by default,
  never in the future), a category (food, groceries, travel, stay, fun, shopping, bills, other),
  who paid and an optional note.
- **Who paid** is anyone in the group, including someone invited by phone who hasn't joined yet.
  It's independent of who added the expense and of who's in the split: you can record what
  someone else paid, and the payer doesn't have to be in the split.
- **Split between:** everyone in the group is in by default. Tap someone to leave them out, or
  use Select all / Clear all. People who left or were removed can't be chosen.
- **Two methods, as tabs** (since Phase 4B the Split tab can also split by exact amounts, by
  percentage or by shares: see **Expense splitting engine** below):
  - **Split:** the total divided equally between the people in the split.
  - **Dutch:** item by item. Each item has a name, a price and a quantity, and only the people
    who had it share it. An item with a quantity above one can be **shared equally** (the whole
    amount divided between them) or split **by quantity** (each person says how many they had,
    and pays unit price × units; all units must be given out). Since Phase 4B the total is typed
    in for Dutch too, and the items must add up to it exactly. Everyone in the split must have
    had at least one item.
- **Breakdown** (beside the form on desktop, below it on phones): the total, who paid, each
  person's share as it will be saved, and whether the shares add up (more since Phase 4B, see
  below). Saving checks everything first, lists what's missing and puts the cursor on the first
  problem. Nothing is saved until the whole expense is valid.
- After saving, the group page opens with the expense in its feed ("Paid by …, split equally · 3
  people") and the new totals in "Your money here". Other members see it arrive live.

**Exact to the paisa.** Amounts are typed in rupees and converted to integer paise digit by digit
(`parseRupees`), never through floating point, and shares always add up exactly to the total.
How shares are calculated, and where, changed in Phase 4B: see **Expense splitting engine** below.
(In 4A the app and the database each had their own copy of the rules, and leftover paise went to
the first people in group order.)

**Data model.** All money columns are `bigint` paise.
- `expenses`: group, who added it (`created_by`), who paid (`paid_by`, a group membership), title,
  note (`description`), `total_amount_paise` (₹0.01 to ₹10 crore), category, `expense_date`,
  `split_type` (`SPLIT` or `DUTCH`; since Phase 4B also `UNEQUAL`, `PERCENTAGE` and `SHARES`),
  timestamps, and the creator's retry key.
- `expense_participants`: who is in the split, in order, with each person's `share_paise`.
- `expense_items` (Dutch): name, `unit_price_paise`, `quantity` (1–999), `amount_paise`
  (generated: price × quantity) and `split_method` (`equal` or `units`).
- `expense_item_consumers` (Dutch): who had each item, their `units` (by quantity only) and
  their `share_paise`.
- `expense_versions`: version 1 is written with the expense, holding a full JSON snapshot
  (expense, participants, items and who had them), ready for editing in a later phase.
- People are group **memberships** (`group_members.id`), not accounts, so invited people can pay
  and take part. When an invited person joins, it's the same membership. If they verify the
  invited number while already in the group under another number, their expense rows move to
  their membership and shares on the same item are combined.

**Integrity**, enforced by the database whoever writes (Studio included):
- Foreign keys tie the payer, the participants and the people on items to memberships of the
  expense's own group, and the people on items to the expense's participants.
- Deferred checks at commit: participants' shares add up to the total; a Split has no items; a
  Dutch expense's items add up to the total, each item's shares add up to its amount, by-quantity
  units add up to its quantity, and each participant's share is the sum of their item shares.
  Otherwise the transaction fails with `PKY15`.
- Deleting a group deletes its expenses.

**Saving** writes the expense, its participants, items, who had them, version 1 and the feed card
in one transaction, all or nothing. Phase 4A did this with `create_group_expense(...)`, which also
divided the expense in SQL; Phase 4B replaced it with the `create-group-expense` Edge Function and
the server-only `save_group_expense(...)` (see below). What's checked is unchanged:
- Only active members of active groups (`42501`; archived groups `PKY03`).
- Every field (`22023`): title 1–60 characters, note up to 500, amount, category, a date from
  2000 up to today (a day's grace for time zones), method, 1–100 participants with no repeats,
  and for Dutch 1–100 items with a name, a whole-paise price above zero, a quantity of 1–999, at
  least one person who had it, units that add up, and everyone in the split on an item.
- The payer and participants must be current or invited members of the group (`PKY14`). The
  items must add up to the total (`PKY15`).
- A request id makes retries safe: saving the same request again returns the same expense.
- The group's private live channel gets `group` (spending changed) and `activity` (new card).

**Who can see what** (`supabase/tests/group_expenses.test.sql`): active members read their
groups' expenses, participants, items, who had them and versions (RLS). Outsiders, people who
left, removed members and signed-out visitors see none. Nobody writes these tables directly; the
creator's retry key isn't readable.

Errors the app maps to messages: `42501` not allowed, `PKY03` group is archived, `PKY14` someone
isn't in the group any more (the page reloads the members), `PKY15` amounts don't add up,
`22023` / `23514` details not accepted.

**Not included yet:** editing or deleting expenses, viewing an expense's details, balances
(who owes whom), settlements, payments, UPI, debt simplification, personal (non-group) expenses,
receipts and bill scanning. Until balances exist, "You owe" / "Owed to you" stay ₹0 and the leave
and delete guards don't consider expenses. A user who is part of an expense can't be deleted from
the database (Studio or the Admin API) while the expense exists; delete the group first.

**Hosted project:** apply the migration with `npx supabase db push` (and, since Phase 4B, deploy
the Edge Function: see Hosted Supabase setup).


## Expense splitting engine (Phase 4B)

How an expense is divided lives in **one** strongly typed TypeScript module with no imports and no
I/O: `supabase/functions/_shared/expense-engine.ts`. It knows nothing about the UI. The Add
Expense page runs it for the live preview, and the `create-group-expense` Edge Function runs the
same file again on the server before anything is saved. There is no other copy of the money
rules: Phase 4A's SQL calculation is gone. Migrations:
`supabase/migrations/20261211120000_expense_engine.sql` (the engine and the Edge Function) and
`supabase/migrations/20261212120000_split_methods.sql` (exact amounts, percentages and shares).

```
Add Expense page ── draft ──▶ evaluateDraft ──▶ calculateExpense (engine) ──▶ live preview
       │
       └── request (the expense as entered, never shares) ──▶ create-group-expense Edge Function
             1. verifies the session with the Auth server            (401 unauthenticated)
             2. caller is an active member, group is active          (403 42501 · 409 PKY03)
             3. payer is in the group, checked on its own            (422 PKY14)
             4. calculateExpense (engine) with the group's members   (422 PKY14 / PKY15 / 22023 + issues)
             5. save_group_expense (service role only, one transaction) ──▶ 200 { id }
```

### The methods

Four split the whole amount between the selected people. On the page they are under the **Split**
tab, as **How?** Equally / Exact amounts / Percentages / Shares:

| Method (`split_type`) | What's entered | How each amount is worked out |
| --- | --- | --- |
| **Equally** (`SPLIT`) | who's in | the total ÷ the number of people. ₹1,000 between three is ₹333.34, ₹333.33 and ₹333.33. |
| **Exact amounts** (`UNEQUAL`) | what each person owes, in rupees | exactly what was entered. Together the amounts must come to the total, to the paisa; nothing is adjusted to fit. |
| **Percentages** (`PERCENTAGE`) | each person's percentage, up to two decimals (33.33%) | the total × their percentage. The percentages must make exactly 100%. |
| **Shares** (`SHARES`) | each person's number of shares, 1–999 (1 each to start) | the total × their shares ÷ all the shares: 2, 1 and 1 pay a half, a quarter and a quarter. |

**Dutch** (`DUTCH`, its own tab) is item by item and unchanged: each item (name, unit price,
quantity, who had it) is divided between only the people who had it, **equally** or **by
quantity** (unit price × units). A person's amount is the sum of their item amounts; the items must
add up to the expense amount.

All of them work for one person, up to 100 people, and up to ₹10 crore.

**Integers only.** Money is integer paise; percentages are integer **basis points** (hundredths of
a percent: 25% is 2500, 33.33% is 3333, 100% is 10,000); shares are whole numbers. Rupees and
percentages are read from what's typed digit by digit (`parseRupees`, `parsePercentage`), never
through a floating-point number, and no calculation uses floating point.

**Rounding: largest remainder, nothing else.** Equal shares, percentages, shares and each Dutch
item all divide the same way, by weight (1 each for equal shares, basis points, shares, or units):
1. each person gets `floor(amount × weight ÷ total weight)`;
2. the paise left over go one at a time to the largest remainders;
3. ties go to whoever has received the **fewest leftover paise so far in this expense**, then to the
   **lowest participant id** (membership id).

So:
- every valid split adds up exactly to the total; rounding never creates or loses a paisa, and
  nothing is negative;
- each person is within a paisa of their exact share (₹1,000.01 at 33.33% / 33.33% / 33.34% is
  ₹333.30, ₹333.30 and ₹333.41: the leftover paisa goes to the largest remainder);
- the same input always gives the same result, whatever order people were picked or listed in;
- nobody is charged for an item they didn't have, and across several items leftover paise spread
  out instead of landing on one person.

*Changed from 4A:* leftover paise used to go to the first people in group order. They now go by
membership id, so the result can't depend on display order. Expenses already saved keep their
stored shares; nothing is recalculated.

### Validation

The engine returns every issue at once, each with a code, a plain-English message and where it is
(`total`, `participants`, `values`, `items`, `item`); allocations are returned only when there are
none. Frontend and backend run the same checks.
- **The amount:** whole paise, above zero, at most ₹10 crore, and big enough that nobody would owe
  nothing (`total_too_small`: at least a paisa each for an equal split; for percentages and shares
  it names who would get ₹0, e.g. 0.01% of ₹1).
- **Participants:** at least one, at most 100, no repeats, all in the group (current or invited).
- **Exact amounts, percentages and shares:** everyone in the split has exactly one value
  (`value_missing`, `value_duplicate`), and nobody outside it does (`value_not_participant`). Each
  value is valid (`value_invalid`): amounts are whole paise above zero; percentages are whole basis
  points from 1 (0.01%) to 10,000 (100%); shares are whole numbers from 1 to 999.
- **They add up:** exact amounts must come to the total (`amounts_total_mismatch`, with
  `differencePaise`: −1 is a paisa short), and percentages must make exactly 100%
  (`percentages_total_mismatch`, with `differenceBasisPoints`). Checked once everyone's value is
  valid.
- **Dutch:** items (1–100, unique ids), each item's name, price, quantity, amount, who had it and
  units, items that add up to the expense amount (`items_total_mismatch`), and everyone in the
  split on an item.
- A method it doesn't know (`method_invalid`).

### Live preview

The page recalculates on every change: the amount, who's in the split, the method, and each
person's value.
- **Per-person editor** (exact amounts, percentages and shares), under "Split between": one line
  for each person in the split, with a ₹ field, a % field or a −/+ stepper. Its heading shows
  what's left: "₹200 left to assign", "₹0.01 over the total", "All ₹1,000 assigned"; "5% left to
  assign", "0.5% over 100%", "100% assigned"; "4 shares in all". Under each name: their part of
  the total as they type (exact amounts), or their amount once it all adds up.
- **Breakdown:** the total, who paid, the method ("Split by percentage · 3 people"), and rows for
  what's allocated and what remains: for exact amounts (and Dutch) the **remaining unallocated
  amount** ("Remaining", or "Over the total"); for percentages the percentages entered and what's
  **unassigned** ("Over 100%" when they're more); for shares the shares in all. Then each person's
  **name, share percentage and amount owed** (for percentages, exactly as entered; otherwise their
  amount as a percentage of the total, display only, to a tenth of a percent; for shares, also
  their number of shares; for Dutch, also what they had). A status line says whether it adds up
  ("Shares add up to ₹1,000", "₹200 left to assign", "5% left to assign", "Items are ₹50 over the
  total").
- **No amounts while anything about the money is invalid.** People are listed with "—" until the
  whole expense calculates, so nothing misleading is ever on screen, and what's shown is exactly
  what's saved.
- What's typed is kept per method: switching between methods, or leaving someone out and back in,
  loses nothing (only the people in the split count). Choosing another group clears it.
- Saving checks everything first, lists what's missing ("Rahul: Give them at least one share…")
  and puts the cursor on the first problem.

### On the server: never trusting the client

The app sends the expense as entered (`CreateExpenseRequest` in
`supabase/functions/_shared/create-expense.ts`): group, request id, title, note, category, date,
payer, method, total, participants, and either each person's value (exact amounts in paise,
percentages in basis points, shares) or (Dutch) the items with who had them. These are **inputs,
never shares**: there is no field for shares, and anything extra in the body is ignored. The
function recomputes everything with the engine, validates membership (participants against the
group's current and invited members; the payer separately, since they needn't be in the split) and
then calls `public.save_group_expense(...)`. That database function:
- can be executed by the **service role only** (signed-in users and visitors get `42501`), so
  allocations can only come from the engine on the server;
- re-checks, under locks, that the caller is an active member of an active group and that the
  payer and participants belong to it, plus every field and structure, as 4A did: the method is
  one of the five; for a percentage split everyone has a percentage from 0.01% to 100%, for a split
  by shares everyone has 1–999 shares, and other methods have neither;
- stores each participant's share in paise and, with it, what it was worked out from:
  `expense_participants.percentage_basis_points` (percentages) or `share_count` (shares). For exact
  amounts the amount entered is the share itself;
- runs the consistency check at once (`PKY15` if anything doesn't add up) and again at commit
  (deferred, whoever writes, Studio included): shares add up to the total; a percentage split's
  percentages make exactly 100%; only percentage splits have percentages and only splits by shares
  have shares; only Dutch has items, and its items add up. It doesn't recalculate shares: the
  rounding rules live in the engine only;
- keeps 4A's conventions: idempotent per (user, request id), version 1 snapshot (now with each
  person's percentage or shares), feed card ("Paid by you · Split by shares · 3 people"), live
  `group` and `activity` signals. When an invited person turns out to be in the group already under
  another number, their percentages or shares are added together like their shares.

The function's errors are `{ error: { code, message, issues? } }`, with the codes the app already
maps: `42501`, `PKY03`, `PKY14`, `PKY15` (amounts, percentages or items that don't add up, with the
difference in `issues`), `22023` (anything else invalid, with `issues`), plus `unauthenticated` (401)
and `internal` (500, details never passed on). `createGroupExpense` (`src/lib/expenses.ts`) calls it
with `supabase.functions.invoke`.

### Tests

- Engine (`supabase/functions/_shared/expense-engine.test.ts`, run by `npm test`), every method
  with examples: ₹1,000 ÷ 3, one person, 100 people, ₹10 crore; exact amounts a paisa short or over
  (with the difference); 33.33% + 33.33% + 33.34%; 99.99%, 100.01% and 150%; 0%, negative, over
  100% and fractional basis points; 2:1:1 shares; uneven amounts and one-paisa leftovers by
  largest remainder and ties by id; people with no value, two values, or values outside the split;
  amounts too small for everyone to owe something; Dutch as before. And **fast-check properties**:
  for every method, amounts add up to the total, are never negative and are within a paisa of the
  exact share; percentages other than exactly 100% and amounts that don't add up are refused with
  the exact difference; multiplying everyone's shares changes nothing; equal shares and equal
  percentages match an equal split; results are deterministic and independent of the order people
  and their values are listed in; and no allocation is ever returned for invalid input.
- Server handler (`create-expense.test.ts`): sessions, membership, archived groups, the payer
  checked on its own, outsiders, values parsed and checked, mismatches mapped to `PKY15`,
  client-sent shares ignored, percentages and shares passed to the database.
- App (`src/lib/expenses.test.ts`, `AddExpensePage.test.tsx`): reading percentages, the form's
  messages, what's left to assign, the live preview for every method, switching methods and
  people, and that the server saves exactly what the preview shows. The unit tests' fake backend
  runs the real server handler.
- Database (`group_expenses.test.sql`, `expense_split_methods.test.sql`): `save_group_expense` is
  service-role only, stores what it's given (with percentages and shares), refuses inconsistent
  shares and percentages that don't make 100% (`PKY15`), invalid values (`22023`), and the 4A
  rules still hold; merging an invited person's percentages and shares.
- Integration and e2e: through the real Edge Function on the local stack, for all five methods,
  including generated bills where the database must hold exactly what the form showed, and
  percentages and amounts that don't add up being refused.

**Running locally:** `npm run db:start` also starts the Edge Functions runtime, which serves
`supabase/functions` (config in `supabase/config.jsonc` under `edge_runtime` and `functions`).
After changing a function, restart the stack (`npx supabase stop && npm run db:start`) if the
change doesn't show up.

**Hosted project:** `npx supabase db push` applies the new migration; redeploy the Edge Function
(`npx supabase functions deploy create-group-expense --no-verify-jwt`) so the server knows the new
methods. Deploy both together: an older function, or an older database, refuses the new methods.

**Not included:** item-wise splitting beyond Dutch (receipts and bill scanning), settlements,
debt simplification, UPI, balance transfers and settlement history (later phases), and editing
expenses.

## Group financial ledger (Phase 5A)

Every group keeps **double-entry books**. Balances are never stored: a member's balance is the sum
of the postings on their account, and every posting belongs to a journal entry that names the
expense it came from. Migration: `supabase/migrations/20261213120000_group_ledger.sql`.

| Table | What it holds |
| --- | --- |
| `accounts` | One per membership of the group (`group_members.id`), opened the first time it's posted to. Positive balance: the group owes them; negative: they owe. |
| `journal_entries` | One per transaction posted: an approved expense (`expense`) or the undoing of an earlier entry (`reversal`, naming the entry it undoes). |
| `postings` | The lines of an entry: integer paise (never zero) on one account, and what it's for (`paid` or `share`). An entry's postings always add up to zero. |

**Posting an expense.** An approved expense is one entry: the payer's account is credited the total
(`paid`), and everyone in the expense is debited their share (`share`). Hari pays ₹900 for Hari,
Rahul and Priya:

| Account | Posting | Amount |
| --- | --- | --- |
| Hari | paid the bill (credit) | +₹900 |
| Hari | his share (debit) | −₹300 |
| Rahul | his share (debit) | −₹300 |
| Priya | her share (debit) | −₹300 |
| | **adds up to** | **₹0** |

Hari's balance is +₹600 (he gets money back); Rahul's and Priya's are −₹300.

**The rules, enforced by the database whoever writes (Studio included):**
- **Every entry balances.** Checked as it is written and again at commit: its postings add up to
  zero and credit exactly one payer (`PKY15` otherwise).
- **Balances come only from postings.** `private.member_balance_paise()` adds up a membership's
  postings; the leave, remove and delete guards, `list_my_groups` (your balance, the group's
  spending and what you paid) and the dashboard all use it. There is no balance column to edit.
- **Append-only.** Nothing in the books is ever updated or deleted (`PKY16`), except all of a
  group's books when the group itself is deleted.
- **Corrections are reversals.** When an expense changes after it was posted (its amounts, people,
  payer or date), its entry is reversed (a `reversal` entry negating every posting) and, if it is
  still approved, posted again as it now stands. `private.sync_expense_journal` does this when an
  expense is saved, when an invited person's expenses move to the membership they already had,
  and, as a safety net, at commit after any other change to an expense or its participants. A
  reversal must undo exactly the entry it names; an entry can be reversed only once.
- **Pending expenses don't count.** Expenses now have a `status`: `approved` or `pending`. Only
  approved ones are posted. At commit, every approved expense has exactly one entry in force
  (posted and not reversed) matching it, and every pending one has none. Until Phase 8 every
  expense was approved as it was saved, and this migration approved and posted the ones that
  existed. Since Phase 8 an expense is approved once everyone in it agrees.
- **Traceable.** Every entry names its expense; every posting its entry and account.

**Reading the books:** `get_group_ledger(group)` (active members only; null for anyone else) returns
the group's members (current, invited, and past ones who are in the books), every expense
(approved and pending) with its participants, shares, percentages, numbers of shares and items,
and the journal in the order it was posted, each entry with its postings. Members can also read
`accounts`, `journal_entries` and `postings` directly (RLS); nobody can write them through the
API. Posting sends a `ledger` signal on the group's live channel, so open pages reload the books.

**In the app** (`src/lib/ledger.ts` works out every figure from the postings; nothing is stored):
- **Group ledger** (`/app/groups/:id/ledger`, from the group's **Ledger** link):
  - *Group overview:* approved spending, pending expenses (separately), outstanding settlements
    and your balance.
  - *Members:* what each person paid, their share and their balance (paid − share); the balances
    add up to ₹0. Each opens that member's ledger.
  - *Outstanding settlements:* who owes whom. Everyone in an expense owes its payer their share,
    and what two people owe each other is netted; debts aren't simplified or passed on, so each
    one opens to the expenses it comes from. (Since Phase 6A, who owes whom is the settlement plan
    worked out from the balances; these person-to-person debts explain each member's ledger.)
  - *Transaction history:* every approved expense with its title, total, who paid, the people in
    it, each share, the date and its status. Opened, it shows how each share was worked out (equal
    share, percentage, number of shares, exact amount or item by item, and who got the paise left
    over from rounding), the journal entry it posted (adding up to ₹0, with each person's net
    effect), and any corrections.
  - *Pending expenses:* listed apart, marked as not counting towards anyone's balance.
- **Member ledger** (`/app/groups/:id/ledger/:memberId`): what they paid, their shares, how much
  others owe them and how much they owe (per person, with the expenses behind it), settlements
  (a later phase), and a **statement** of every posting on their account in order, from an opening
  balance of ₹0, with the running balance (reversals and re-posted entries included) ending at
  their current balance: "₹900 paid − ₹300 in shares = +₹600".
- **Ledgers** (`/app/ledgers`): every group's ledger with your balance in each.
- The group workspace's money figures and the dashboard's "You owe" / "You are owed" come from the
  same books.

**Tests:**
- Unit (`src/lib/ledger.test.ts`): the ₹900 dinner; pending expenses; corrections and running
  balances; netting debts; **fast-check properties** over random expenses, corrections and
  approvals: every entry adds up to zero, so do all balances, each balance is paid − shares and
  owed − owing, and each statement ends at the balance; how each share is explained. Pages
  (`GroupLedgerPage.test.tsx`): overview, members, debts, the expense breakdown and journal entry,
  corrections, a member's ledger and statement, live updates, empty and error states.
- Database (`group_ledger.test.sql`): privileges; the ₹900 dinner; payers outside the split, invited
  people, one-paisa differences, ₹10 crore; pending expenses never posted; approving and
  un-approving; corrections as reversals; nothing can be updated or deleted and unbalanced or
  mismatched entries are refused at commit; an invited person's entries moving to the membership
  they already had; the balance guards; who may read the books; the live signal.
- Integration (`group-ledger.test.ts`) and e2e (`ledger.spec.ts`, on a phone and on desktop): the
  same rules through the real API and app, including a correction arriving live in two members'
  open ledgers and a pending expense that changes no balance.

**Hosted project:** apply the migration with `npx supabase db push`. No Edge Function changes.

**Not included:** expense approvals, editing or deleting group expenses in the app, and debt
simplification. (Recording settlements and refunds arrived with Phase 5B, debt simplification with
Phase 6A, approvals and corrections with Phase 8.)

## Personal financial ledger (Phase 5B)

Your ledger (`/app/ledgers`) puts every money event that affects you in one place: your own
expenses, your shares of group expenses, what you paid on behalf of others, payments to settle up
(made and received), refunds and corrections, with pending items kept apart. Like the group
ledgers, it is **read from journal postings**: nothing is stored as a balance. Migration:
`supabase/migrations/20261214120000_personal_ledger.sql`.

Three things that didn't exist yet are built in this phase, because the ledger needs them.

**Personal expenses** (`personal_expenses`, readable by their owner only). Something you paid for
yourself, posted to **your own books** (`personal_journal_entries`, `personal_postings`): your
spending is debited and the money you paid with credited, so every entry adds up to zero
(Books ₹450: spending +₹450, wallet −₹450). Changing the amount or date reverses the entry and posts
it again; deleting reverses it and keeps the expense, marked deleted. The personal books are
append-only, checked at commit like the group books. Add one from **Expenses**, the **+** sheet
("Personal expense") or your ledger. `save_personal_expense` / `delete_personal_expense`. Phase 9A
adds merchants, payment methods, categories of your own, versions and receipts: see
[Personal expense management](#personal-expense-management-phase-9a).

**Payments to settle up** (`settlements`). Either person can record one, from a debt in the group's
ledger ("Record paying Hari"), the group's **Record a payment** button, or **Settlements**.
Recorded by whoever received the money, it counts at once. Recorded by whoever paid, it is
**pending** until whoever received it confirms it ("Confirm I got it") or declines it ("it never
arrived"). Whoever recorded a pending payment can cancel it. Only a confirmed payment is posted:
the payer's account is credited (`payment_sent`), the receiver's debited (`payment_received`).
Rahul pays Hari ₹200: Rahul +₹200, Hari −₹200. `record_settlement`, `confirm_settlement`,
`decline_settlement`, `cancel_settlement`.

**Refunds** (`expense_refunds`, `expense_refund_shares`). Money back on an approved group expense:
how much, who got it, and who it is for (everyone in the expense, or some of them). Each person's
part is in proportion to what is still refundable to them (their share less earlier refunds),
worked out by the expense splitting engine (`splitRefund`) in the **record-expense-refund** Edge
Function: the app runs the same calculation (`planRefund`) for the live preview, and sends only
what was entered, never the parts. Posted as one entry: whoever got it debited
(`refund_received`), each person credited their part (`refund_share`). ₹300 back on the ₹900
dinner, to Hari, for everyone: Hari −₹300 +₹100, Rahul +₹100, Priya +₹100. Nobody gets back more
than their share and an expense never more than it cost (`PKY17`); a refund counts only while its
expense is approved (unapproving the expense reverses it too). Record one from the expense's
breakdown in the group ledger (**Record a refund**).

### The group books, extended

Journal entries now come in four kinds: `expense`, `settlement`, `refund` and `reversal`. Every
entry names what it came from (an expense, a payment, or a refund and its expense); a reversal
names the entry it undoes and the same source. Phase 5A's rules hold for all of them, whoever
writes (Studio included): every entry adds up to zero and has the shape of its kind (an expense
credits exactly one payer; a payment moves money from one member to another; a refund gives one
amount back to the people it is for; amounts the right way round), nothing is changed or
deleted, corrections are reversals, and each source has exactly one entry in force when it should
count and none otherwise. When an invited person turns out to have a membership already, their
refunds and payments move with everything else (a payment between the two memberships is void:
cancelled, and undone if it had been confirmed).

In the group ledger: **Paid** and **Share** are net of refunds, a **Settled** column appears once
payments exist (balance = paid − share + settled), debts take payments and refunds into account
(each person owes whoever got a refund their part of it), and a **Payments** section lists every
payment with its status, who recorded it, who confirmed it, its journal entry, and the actions you
can take. A member's ledger lists their payments and refunds, and its statement covers every kind
of entry. Group spending on cards (`list_my_groups`) is net of refunds. The group feed gets cards
for payments ("Rahul paid you ₹200, waiting to be confirmed"), confirmations and refunds.

### Your ledger

`get_personal_ledger()` returns your postings in every group you are or were in (with the entries,
expenses, payments and refunds behind them, and the names of everyone involved) and your personal
books. `src/lib/personalLedger.ts` turns each journal entry into one **transaction** from your side:

| Type | When | Payment direction |
| --- | --- | --- |
| Personal expense | your own expense | You paid |
| Your share | your share of an expense someone else paid | You owe |
| Paid for others | an expense you paid (with your share, if you were in it, as a second part) | You paid |
| Settlement paid / received | a confirmed payment you made / received | You paid / You received |
| Refund | money back you got, or your part of money back someone else got | You received / Owed to you |
| Adjustment | a reversal: an expense changed or unapproved, a payment changed, a personal expense edited or deleted | Correction |

Each transaction shows its description, date, type, amount, category, group (or Personal), payment
direction and, when the list is unbroken, the **running balance**: your balance with others after
it, in date order. It is shown when everything is listed or only dates are filtered (with the
balance before the first day); any other filter leaves gaps, so the balance is hidden and the page
says why. The newest running balance is where you stand: the sum of your postings, the same figure
as on your group cards. Each transaction opens to its **breakdown**: its effect on what you spent
and on your balance with others, how your part was worked out (your share's basis, or each refund
part), the payment's details, and the journal entry it came from (every posting, adding up to zero),
or your own books' entry for a personal expense, with a link to edit it.

From your side every transaction balances too: cash (money that left or came into your pocket) +
spending + your balance with others = 0. Hari pays ₹900, his share ₹300: −₹900 + ₹300 + ₹600.

- **Where you stand:** balance with others, what you owe and are owed (by group), and pending.
- **Filters** (kept in the address): date range, personal or group, category, group, type, payment
  status (confirmed / pending).
- **In this view:** what you spent (personal expenses and your shares, less refunds), each type's
  total, and the effect on your balance, for what's shown.
- **Pending:** expenses waiting for approval and payments waiting to be confirmed, worked out as
  they would count but in no balance, labelled "Not counted yet". A payment waiting for you can be
  confirmed or declined right there.

**Elsewhere:** **Expenses** lists your personal expenses; **Settlements** shows payments waiting
for you, who you owe and who owes you in each group (person to person), and payment history; the
dashboard's "Total personal spending" and "Recent activity" come from your ledger.

**Error codes added:** `PKY17` a refund is more than is left to refund; `PKY18` it can't be done
now (a payment already confirmed, declined or cancelled; an expense that isn't approved; a
personal expense that was deleted).

**Tests:**
- Unit: `src/lib/personalLedger.test.ts` (Hari's month as transactions, pending, corrections,
  ordering, standing, filters, totals; **fast-check properties** over random histories of
  expenses, payments, refunds, personal expenses and reversals: every transaction balances from
  your side, the running balance ends at your balance, debts net to every member's balance),
  `moneyForms.test.ts` (the three forms), `ledger.test.ts`, `record-refund.test.ts` (planRefund
  and the server handler), `expense-engine.test.ts` (`splitRefund`, including a property test).
  Pages (`PersonalLedgerPage.test.tsx`): your ledger, breakdowns, filters (and from the address),
  confirming from the ledger, empty and error states, the dashboard, personal expenses (add, edit
  as a correction, delete), recording payments from a debt, a pending payment cancelled, a refund
  with its live preview.
- Database (`personal_ledger.test.sql`): privileges; personal expenses posted, corrected and
  deleted by reversal, private to their owner, append-only and checked at commit; refunds (parts,
  limits, pending expenses, receivers, dates, following their expense's approval, net spending);
  payments (pending until confirmed, who may confirm, decline or cancel, idempotency, shape and
  posting checked at commit, corrected by reversal, archived groups); an invited person's refunds
  and payments moving with them; `get_personal_ledger` (your postings and books only) and
  `get_group_ledger` with payments and refunds; the live signal.
- Integration (`personal-ledger.test.ts`) and e2e (`personal-ledger.spec.ts`, on a phone and on
  desktop): the same through the real API, Edge Function and app, with two members in two
  browsers.

**Hosted project:** apply the migration with `npx supabase db push`, and deploy the new Edge
Function with `npx supabase functions deploy record-expense-refund --no-verify-jwt` (like
create-group-expense, it verifies the session itself).

**Not included:** expense approvals (pending expenses are supported throughout; Phase 8 creates
them), editing or deleting group expenses (correcting arrived with Phase 8), refunds of personal expenses (edit the
expense instead), debt simplification (arrived with Phase 6A), and receipts (attaching one arrived with Phase 9A).

## Debt calculation and who owes whom (Phase 6A)

Who owes whom is **worked out, never stored**. Each member's balance is the sum of the postings on
their account (approved expenses, confirmed payments and refunds: the same books as Phase 5A and
5B), and the balances are turned into a **settlement plan**: a short list of payments that brings
everyone to ₹0. Migration: `supabase/migrations/20261215120000_debt_calculation.sql`.

### Debt simplification

`src/lib/debtSimplification.ts` is one small, reusable function with no imports and no I/O (since
Phase 6B it lives in `supabase/functions/_shared/debt-simplification.ts`, re-exported by
`src/lib/debtSimplification.ts`, so the server uses it too):
`simplifyDebts(balances)` takes anyone's net balances in integer paise (positive: owed; negative:
owes) and returns the payments. Greedy, **largest debtor to largest creditor**:

1. whoever owes the most pays whoever is owed the most the smaller of the two amounts, which
   settles at least one of them;
2. repeat with what's left until nobody owes anything.

A owes ₹500, B owes ₹300, C is owed ₹800 → A pays C ₹500, B pays C ₹300.

- **Every balance is preserved:** after the payments everyone is at exactly zero, so no money is
  created or lost. Balances that don't add up to zero, aren't whole paise, or name someone twice
  are refused (`DebtSimplificationError`) rather than settled wrongly.
- Payments go only from people who owe to people who are owed, never twice between the same two
  people, and add up to what's owed in all; at most (debtors + creditors − 1) of them.
- Ties go to the lower id, so the plan depends only on the balances, not on their order. Two heaps
  make it n log n (the tests settle a group of 100,000).
- It isn't guaranteed to find the very fewest payments (that problem is NP-hard), but it is close
  and each step is easy to explain.

### In the app

- **Group ledger** (`/app/groups/:id/ledger`):
  - *Balances:* who owes money ("Rahul owes ₹500") and who is owed ("Hari is owed ₹800"), the most
    first; who is settled up; owing in all, owed in all and the group balance (always ₹0); and
    **pending settlements**: payments recorded but waiting to be confirmed, which aren't in any
    balance yet.
  - *Members:* each person's breakdown: paid, share, settled, **owes** (to others), **is owed**
    (by others) and net balance.
  - *Who owes whom:* the settlement plan, as statements ("Rahul owes Hari ₹500"). Each opens to
    where it fits (what the payer owes in all and whom they pay; what the receiver is owed in all and
    who pays them), any payment between them still waiting to be confirmed, and links to both
    members' ledgers, where every entry behind their balances is listed. Record the payment from
    there. The overview's *Outstanding settlements* is what the plan moves.
- **Member ledger:** what they owe or are owed comes from the plan; *Settling up* lists their
  payments in it. *Person to person* keeps Phase 5A's netted debts between each pair, with the
  entries behind them, labelled as before simplifying: once people pay by the plan (Priya pays
  Hari what she owed Rahul and Rahul owed Hari), pairs can stay uneven while every balance is zero,
  so pairs explain balances but the plan says who pays whom.
- **Settlements** (`/app/settlements`): your part in each group's plan, across groups (archived ones
  included), with any of your payments waiting to be confirmed, and a button to record each.
- The group workspace's *Outstanding settlements* tile shows what the plan moves and how many
  payments it takes.

**Reading balances across groups:** a group's ledger page already adds up every posting itself
(`get_group_ledger`). The Settlements page needs every member's balance in each of your groups,
including people you never shared an expense with (the plan can ask you to pay them), so
`list_my_group_balances()` returns, for each group you're an active member of, every member with a
non-zero balance: their name (invited people as they were invited), avatar, status and
`private.member_balance_paise`, the same figure the leave, remove and delete guards use. Each
group's rows add up to zero. The app works out the plan from them with the same function, so both
pages agree.

**Tests:**
- Unit: `src/lib/debtSimplification.test.ts` (the spec example; several debtors and creditors; one
  owing everyone and everyone owing one; chains; zero balances; ties and order; 10,000 and 100,000
  members; ₹10 crore and the largest exact amounts; refusing balances that would create or lose
  money; **fast-check properties**: every balance ends at zero, payments only from debtors to
  creditors, total moved, the payment-count bound, each step largest-to-largest, largest first,
  order-independent and equal to a plain sort-every-step version). `ledger.test.ts`
  (`groupBalances`: the dinner, the spec example, a chain simplified to one payment, settled after
  paying by the plan though pairs stay uneven, partial payments, each member's part; a property
  over random books), `personalLedger.test.ts` (`mySettlementPlan`). Pages
  (`GroupLedgerPage.test.tsx`, `PersonalLedgerPage.test.tsx`): balances, each member's breakdown,
  the plan and recording a payment from it, pending payments, a chain simplified, settling up, the
  member ledger's plan and person-to-person sections, and the Settlements page across groups.
- Database (`debt_calculation.test.sql`): privileges; only non-zero balances, only your active
  groups, archived groups kept, groups you've left dropped, invited people named, each balance
  equal to `member_balance_paise`, each group adding up to zero, pending payments not counted.
- Integration (`debts.test.ts`) and e2e (`debts.spec.ts`, on a phone and on desktop): the spec
  example and a chain through the real Edge Function and API, the same plan from both ways of
  reading balances, then following the plan to zero, with the other member's open ledger updating
  live.

**Hosted project:** apply the migration with `npx supabase db push`. No Edge Function changes.

**Not included:** settling up with UPI or any other payment provider (payments are recorded, not
made; Phase 6B adds UPI links and settlement rounds), reminders, and a setting to show
person-to-person debts instead of the plan.

## Finalizing group expenses and settlements (Phase 6B)

When a group is ready to settle up, an admin **finalizes its expenses**: Pocky saves a
**settlement round**, a snapshot of every member's balance and the plan that settles them, and the
group pays by it. Balances are still never stored: they stay the sum of the postings, and a
payment moves them only once it is confirmed. A round is a decision about the balances at a
point in time, kept as history. Migration: `supabase/migrations/20261216120000_settlement_rounds.sql`.

### Finalizing

1. *Settle up* (`/app/groups/:id/settle`, from the group's *Your money here* card or the ledger's
   *Who owes whom*) shows the balances as they stand and the **proposed settlements**: the plan
   worked out by the same debt simplification as Phase 6A.
2. An admin presses *Finalize group expenses*, sees the plan again, and confirms (*Finalize and
   settle up*), or keeps the balances for later (*Carry forward instead*, say for the next trip).
3. The app calls the **`finalize-settlement-round` Edge Function** with only the group, a request
   id and the snapshot it showed: the group's latest journal entry (`asOfEntryId`). The function
   (`supabase/functions/_shared/finalize-round.ts`) checks the session with the Auth server, that
   the caller is an active admin and the group active, reads the snapshot
   (`get_settlement_snapshot`, server only), and refuses if the books have moved on since
   (anything posted since the plan was shown), if a payment is waiting to be confirmed (it would
   change the balances under the plan), or if a round is still open. It works out the plan itself
   (the request never carries one) and saves it with `save_settlement_round` (server only), which
   checks everything again under a lock on the group, including that the plan goes only from
   people who owe to people who are owed and leaves every balance at exactly zero.
4. The round is saved: its number, the entry it is "as of", who finalized it and when, every
   non-zero balance (`settlement_round_balances`) and the plan in order
   (`settlement_round_transfers`). The feed says so.

**No duplicate rounds:** one open round per group; and the same snapshot can't be finalized twice
(a unique index on the group and its as-of entry, for rounds not carried forward). Balances that
were carried forward can be finalized once more to settle them, but not carried forward again.
Retrying a request (a double click, a lost response) returns the round it already saved.

### Paying by the plan

Each payment in the open round is a **settlement card**: payer, receiver, amount, how much is paid
(confirmed), waiting to be confirmed and left, a status (*Not paid*, *Partly paid*, *Waiting for
confirmation*, *Paid*, *Carried forward*), and every payment towards it.

- **Pay** (the payer) or **record their payment** (the receiver), all of what is left or a part:
  ₹1,000 due, ₹400 paid now, ₹600 left. Each part is a payment of its own
  (`record_round_payment`), linked to its card, and never more than what is left (confirmed and
  waiting payments both count against it). A payment recorded the usual way (*Record a payment*)
  between two people who pay each other in the open round goes towards their card too.
- **How it was paid:** UPI, cash, bank transfer, or *Other* (recorded manually). Every payment
  now says how (`settlements.method`), on the ledger and in the feed.
- **UPI:** add your UPI ID on your profile (*Payment details*). Whoever pays you in an open round
  sees it on their card and gets an *Open UPI app* link (`upi://pay?pa=…&pn=…&am=…&cu=INR&tn=…`)
  that opens their UPI app with your UPI ID, the amount and a note filled in. Pocky can't check a
  UPI ID with your bank: the UPI app shows the name registered to it, so the payer is told to
  check it's you. Nobody else can read your UPI ID (it is on your own profile row, which only you
  can read). **Pocky never asks for a UPI PIN:** there is no field for one anywhere; it is only ever
  entered in the UPI app.
- **Confirmation:** opening a UPI app proves nothing. The payer marks the payment paid; it waits for
  the receiver, who confirms (*Confirm I got it*: it is posted to the group's books) or declines
  it ("it never arrived"). A payment recorded by whoever received it counts at once.
- When every payment in the round is confirmed in full, the round is **settled** by itself (and
  the feed says so).

### Carrying forward

An admin can **carry forward** an open round instead of waiting for it to be settled. What was
still due on each payment (less what was confirmed) is kept on the round; the balances stay as
they are (carrying forward moves no money), so it is all in the next round: the *Finalize* section
says so. Payments already confirmed stay; one still waiting counts if it is confirmed later.

### History

*Past rounds* lists every settled or carried-forward round, the latest first: who finalized it and
when, who closed it, the balances then, the plan, each payment's progress and what was carried
forward, and every payment towards it (how, when, its status). Rounds are never rewritten or
deleted: the snapshot and the plan can't change, a closed round stays closed, and only who
finalized or closed it is forgotten if they delete their account. If the books move on while a
round is open (a new expense, a refund, a payment outside the plan), the round says so: it still
settles the balances as they were, and the group finalizes again afterwards for the rest.

**Across groups:** the Settlements page lists your payments in open rounds
(`list_my_round_transfers`), with a link to pay.

**An invitation that turns out to be someone already in the group:** Pocky moves everything of the
invited membership to their existing one (Phase 5B), payments included. A round finalized before
that still names the invited membership in its plan, and payments towards it keep counting; for a
plan that names them once, an admin carries the round forward and finalizes again.

**Tests:**
- Unit: `supabase/functions/_shared/finalize-round.test.ts` (the plan, request checks, only
  admins, every refusal, retries, the database's refusals passed on, the snapshot read);
  `src/lib/settlementRounds.test.ts` (rounds read, each part tracked on its own, statuses,
  round progress, the books moving on, what finalizing would save and what blocks it, paying all
  or part and never more, UPI IDs, amounts and links); `SettleUpPage.test.tsx` (finalizing after
  the proposed settlements, retries saving one round, pending payments blocking it, members
  unable to finalize, paying part by UPI, no UPI ID, confirming and recording cash until the round
  is settled, carrying forward, the books moving on, the Settlements page);
  `ProfilePage.test.tsx` (adding, checking, tidying and removing a UPI ID; no PIN);
  `groups.test.ts` (feed text for methods and rounds).
- Database (`settlement_rounds.test.sql`): privileges (finalizing is server only); nothing to
  finalize; only admins; stale snapshots and balances refused; plans that would lose money, pay
  someone owed, or pass money through someone who owes refused; pending payments blocking;
  retries; the snapshot and plan saved; one round per snapshot, even written directly; UPI IDs
  shown only to the payer; partial payments capped; methods; payments linked the usual way; the
  round settled by the last confirmation; carrying forward; finalizing carried-forward balances
  once; rounds never rewritten or deleted.
- Integration (`settlement-rounds.test.ts`): the plan saved is the plan the app showed, through
  the real Edge Function; refusals; retries; UPI IDs; paying in parts by UPI and cash; the usual
  payment linked; the round settled; carried forward and finalized again; the history.
- E2E (`settle-up.spec.ts`, on a phone and on desktop): Hari adds his UPI ID and finalizes; Rahul,
  in his own browser, pays part by UPI and the rest by bank transfer; Hari confirms each and
  records Priya's cash, both pages updating live until the round is settled; round 2 is carried
  forward, and the history keeps both.

**Hosted project:** apply the migration with `npx supabase db push`, and deploy the new Edge
Function with `npx supabase functions deploy finalize-settlement-round --no-verify-jwt` (it
verifies the session itself, like the other two).

**Not included:** payment providers or checking payments with a bank (payments are recorded and
confirmed by people), reminders, and QR codes.

## Receipt scanning and reading (Phase 7A)

Take or choose a photo of a restaurant bill, a shopping receipt or an invoice, and Pocky reads it
**on your device**: the merchant, date, bill number and how it was paid, every item (name,
quantity, price each, amount), the subtotal, GST and other taxes, service charges, delivery and
packing fees, discounts, the round-off and the total. You check what was read against the photo,
correct anything, and confirm the bill. **No AI service, API key or paid service is involved:**
reading is open-source OCR in the browser plus Pocky's own rules, and costs nothing per receipt.
Migration: `supabase/migrations/20261217120000_receipts.sql`.

### Scanning

*Scan bill* (the add sheet, the dashboard's quick actions, and Expenses) opens *Scan a receipt*
(`/app/receipts/new`):

- **Take a photo** (phones and tablets: opens the camera) or **Choose an image** (or drop one on
  the page). The photo is shown and can be **turned** a quarter at a time, **replaced** or
  **removed**. A photo is decoded once (`createImageBitmap`, upright from its EXIF orientation);
  files that aren't JPEG, PNG or WebP photos the browser can open are refused with a reason.
- **Keep the photo with the receipt** (off by default, remembered on the device): kept, the photo
  is uploaded to your private storage after the receipt is saved; not kept, it **never leaves the
  device** and is shown only while you check the receipt in this tab.
- **Read receipt** reads it on the device with a progress bar (*Getting the reader ready…* the
  first time, then *Reading the receipt… 42%*) and a **Cancel** button, saves the receipt
  (`create_receipt`) and opens it to check. If the photo reads as if it were sideways or upside
  down, it is read turned (*It looked sideways…*) and kept the way up it read best.
- When the reader can't help, it says so and offers **Try again**, **Rotate** and **Type it in**:
  the reader couldn't start (offline on the first scan), the photo couldn't be read, or no bill
  was found in it. **Type a receipt in** works without a photo at all. Retrying a save that failed
  saves the same receipt, never two (the request id is kept).

### Reading, on the device

**OCR:** [Tesseract.js](https://github.com/naptha/tesseract.js) 7 (WebAssembly, in a web worker),
the English LSTM model (`@tesseract.js-data/eng`, `4.0.0_best_int`), page segmentation for a
block of text (`psm 6`), spaces between words kept (`src/lib/ocr/`).

- **Loaded only when needed.** The OCR code is a separate chunk loaded when you choose a photo
  (`src/lib/ocr/scan.ts`); no other page downloads any of it. The worker, its WebAssembly core and
  the model are **Pocky's own files**, served from the app's origin at versioned paths
  (`/ocr/tesseract-<v>/`, `/ocr/tesseract-core-<v>/`, `/ocr/eng-<v>-4.0.0_best_int/`), copied from
  `node_modules` by `scripts/ocr-assets-plugin.ts` (the dev server serves them; the build emits
  them into `dist/ocr/`). Nothing comes from a CDN. The first scan downloads about **4.5 MB**
  (the 2.9 MB model, and the 3.9 MB core, 1.5 MB compressed: host it with gzip or Brotli for
  JavaScript); the model is then kept in the browser (IndexedDB), and the core in its HTTP cache.
- **One worker, reused.** It starts when a photo is chosen (so reading begins sooner), reads one
  photo at a time, and is ended when a reading is cancelled or fails (Tesseract can't stop
  mid-page), after 90 seconds unused, and when you leave the page, so it never holds on to
  memory; the next photo starts a fresh one. All the work happens off the main thread: the page
  stays responsive.
- **Images:** read at a size that suits OCR, not the camera's: scaled down to at most 2560 px on
  the long edge and 5 megapixels, small photos scaled up toward 1600 px (at most 2×), turned as
  shown, on a white background, as a high-quality JPEG (`src/lib/receiptImage.ts`). A kept photo
  is at most 2000 px and under 5 MB.
- **Turning:** a reading that comes out badly (under 70% confidence, or fewer than 6 clearly read
  words) is retried a quarter turn each way, then upside down, and the best is kept
  (`src/lib/ocr/orient.ts`). A blank photo stops at once.

**Finding the bill** (`src/lib/receiptParser.ts`): deterministic rules, no AI. They know Indian
bills: GSTIN, CGST/SGST/IGST/UTGST/cess lines, "incl. of all taxes" totals and inclusive GST
summaries, Indian digit grouping (`1,77,000.00`), `Rs.`/`₹`/`INR`, `120/-`, HSN codes, MRP
columns, `Qty`/`Rate`/`Amount` tables, weights (`0.535 kg`), items over two lines, coupons and
savings, packing and delivery charges, service charges, round-off with or without its sign, and
dates written many ways. They also fix the OCR mistakes that are safe to fix (`O` read for `0`, and `l`, `I`
or `|` for `1`, inside a number; a decimal comma). **Nothing is guessed silently:** every value read with low confidence
(under 80%), that needed one of those fixes, or that was assumed (the currency, an unlabelled
total, an ambiguous date, a date in the future, a round-off sign) is marked **Check this**. A line
that doesn't add up is kept as printed: the checks below point it out.

The receipt keeps **what was read** (`receipts.extraction`: the engine and its version, the rules'
version, the confidence, the turn, how long it took, and the text, up to 20,000 characters),
shown under *What Pocky read* on the receipt.

**Privacy:** the photo isn't sent anywhere to be read. A kept photo is uploaded only after the
receipt is saved, to **its own path** (`<your user id>/<receipt id>.jpg`) in the **private bucket**
`receipts` (JPEG, PNG or WebP, up to 5 MB). The bucket's policies let you upload only the photo of
a receipt of yours that keeps one, never over another; you can read and delete only your own
photos. The app shows a photo through a link that works for ten minutes. Nobody else, other
members of your groups included, can see your receipts or their photos. If the upload fails, the
receipt is saved without it (and says so). **Delete photo** removes a kept photo and keeps the
receipt; a photo is always deleted from storage before the receipt forgets it
(`remove_receipt_photo`, `delete_receipt` refuse while it is still stored). At most 60 new
receipts a day per person, against abuse.

### Checking, correcting and confirming

The receipt (`/app/receipts/:id`) shows the photo beside the bill (above it on a phone), every
value in a box to edit:

- the merchant, date, bill number, how it was paid and currency; each **item** (name, quantity,
  price each, amount), to add or remove; **taxes, charges and discounts** (tax, service charge,
  delivery fee, packing fee, other fee, discount, each with its label as printed and its amount; a
  tax can be marked as already included in the prices); the **subtotal**, **round-off** and
  **total**.
- **Uncertain values** are highlighted, *Check this*, until you edit them or press *Looks right*.
- **Arithmetic checks**, worked out exactly in paise as you type (`checkBill`):
  quantity × price each = amount, for each item (a missing quantity counts as 1, and a line may be
  under a paisa off: receipts round); the items add up to the subtotal; and subtotal + taxes and
  charges (not those already in the prices) − discounts ± round-off = total (the items stand in
  for a subtotal that isn't printed). Where they don't, a warning says so in words ("2 ×
  ₹260.00 is ₹520.00, but the line says ₹540.00.") with a fix, *Use ₹520.00*.
- **Pocky never changes a value by itself:** a fix changes one value, only when pressed, and the
  values are saved exactly as typed.
- **Save draft** keeps it as it is (half done is fine). **Confirm bill** needs a complete bill:
  at least one item, every item named and with an amount, every charge with an amount, a
  currency, a date (not in the future) and a total. If the numbers still don't add up, or values
  are still marked *Check this*, it asks first (*Confirm anyway*): the receipt is yours to judge.
  `save_receipt` checks all of this again on the server.
- A confirmed receipt reads as the bill, can be edited again (it goes back to *To check*) or
  **deleted**, photo and all.

*Receipts* (`/app/receipts`, from Expenses) lists yours, the newest first, with what each needs.

**Splitting a bill by item** arrived with Phase 7B (below). Deleting your account deletes your
receipts but not their photos: delete receipts first (an account-deletion clean-up is for a later
phase).

**Limits of reading on the device:** English only (Hindi or other scripts are not read); how well
a receipt reads depends on the photo (flat, whole, in focus and in good light reads best; faded
thermal paper, creases and handwriting read badly), so always check it; the first scan needs the
download above; and very old or low-memory phones may be slow (a photo usually takes a few
seconds on a phone, longer when it has to be turned).

**Content-Security-Policy:** Pocky sets none yet. One added later must allow the reader:
`worker-src 'self'` (the worker is its own file, not a `blob:` URL), `script-src 'self'
'wasm-unsafe-eval'` (to compile the WebAssembly core) and `connect-src 'self'` plus the Supabase
URL (the model is fetched from the app's origin).

**Tests** (all local: fixtures in `tests/fixtures/receipts/`, made by
`scripts/make-receipt-fixtures.mjs`; nothing calls any AI or paid service):
- OCR (`npm run test:ocr`, `tests/ocr/receipts.test.ts`): the real Tesseract, with the app's
  settings and model, reading the fixture photos: a clear restaurant GST invoice read whole, the
  same photo taken sideways turned until it reads, a poor JPEG, a supermarket receipt with
  inclusive GST, and a blank photo given up on quickly.
- Unit: `src/lib/receiptParser.test.ts` (Indian GST formats: restaurant CGST/SGST, IGST and HSN
  pharmacy bills, inclusive GST supermarkets, food delivery, sweets shops, a mess bill with OCR
  confusions, hotels with service charges; items, quantities and weights; discounts and charges;
  round-off; dates; what is marked to check; addresses and GSTINs not taken for items; non-receipts);
  `src/lib/ocr/engine.test.ts` (loaded lazily, one worker reused, one reading at a time, progress,
  cancelling, failures, a model that can't be downloaded, idle and page-leave clean-up, files from
  Pocky's own origin); `orient.test.ts`; `src/lib/receiptImage.test.ts` (sizes for reading and
  keeping, turning, files it can't use); `src/lib/receipts.test.ts` (amounts and quantities as
  typed, the draft and what confirming needs, every check and how it reads);
  `ReceiptPages.test.tsx` (reading on the device with progress, keeping the photo or not, a failed
  upload, cancelling, the reader not starting, no bill found, turning, retries saving the same
  receipt, typing a receipt in, *Check this*, checks and fixes never applied by themselves,
  confirming anyway, editing, the confirmed bill, deleting the photo or the receipt, the list, the
  camera on a phone).
- Database (`receipts.test.sql`): privileges, nothing left of server-side reading, the private
  bucket and its policies, creating receipts (with or without a photo, idempotent, what was read
  validated), photos only at the path of one's own receipt, privacy, removing photos only once
  deleted from storage, bills saved as given and validated, confirming only complete bills,
  deleting, the daily limit.
- Integration (`receipts.test.ts`): a receipt read on the device (the parser on the fixture's OCR)
  saved exactly as read with no photo uploaded, a kept photo uploaded to its own path once,
  privacy and storage policies, typing in and confirming, deleting the photo or the receipt.
- E2E (`receipts.spec.ts`, on a phone and on desktop, with the real reader in Chromium): scan,
  check and confirm with no photo uploaded; a photo taken sideways turned, kept, then its photo and
  the receipt deleted; a photo with no bill typed in instead; the reader unable to start (the model
  blocked) and the receipt typed in. Every request the browser makes is checked to go only to the
  app or the local Supabase stack.

**Hosted project:** apply the migration with `npx supabase db push` (it creates the private
bucket and its policies too). There is nothing to deploy for reading and no secret to set: the
reader ships with the app's build (`dist/ocr/`).

## Splitting a receipt item by item (Phase 7B)

A confirmed receipt can be split between the people who were there, **item by item**, and saved as
an expense in one of your groups. It is posted to the group's books like any expense, so it counts
in balances, who owes whom and settling up. Everyone's parts add up **exactly** to the bill's
total. Migration: `supabase/migrations/20261218120000_receipt_splits.sql`.

### Splitting

On a confirmed receipt, *Split by item* opens `/app/receipts/:id/split`:

- **The expense:** the group (chosen for you when you have one; `?group=` in the link), a title
  (the merchant's name), the date (the bill's), who paid (you), the category (Food) and a note.
- **Who was there?** Everyone in the group to start, invited people too. Only the people picked
  share the bill; anyone left out owes nothing for it, and taking someone out takes them off every
  item.
- **Who had what?** Every item of the bill, with its quantity and amount. Tap who had it: one
  person, several, or *Everyone*. Several people share an item:
  - **equally**;
  - **by quantity**: for a whole quantity of 2 or more, at least one each ("3 of 6 naan"), and
    the units must add up to the quantity;
  - **by weight**: any numbers from 1 to 999, so 2 pays twice what 1 does.

  You can change who had an item, and how it's shared, at any time. *Share the rest with
  everyone* gives every item nobody has had yet to everyone there. A ₹0 line (free water) can
  stay with nobody; every other item must be given out.
- **Taxes, charges and discounts:**
  - GST (CGST, SGST…), service charges and discounts are divided in proportion to each person's
    items (their subtotal).
  - Delivery, packing and other fees are too, unless you choose *Equally* for that fee.
  - The round-off is divided in proportion.
  - Taxes already in the prices are shown but not added again, and ₹0 discounts are ignored.
  - **When the bill doesn't add up** (a tax that wasn't printed, or a line the reader missed),
    what the lines don't explain becomes a line of its own, *Not itemised on the bill*. It is
    divided in proportion, so the parts still add up to what was paid.
- **Who owes what** is the live preview, from the bill splitter. For each person it shows:
  - their items, and how much of each ("shared by 3", "2 of 6", "3 of 5 parts");
  - their subtotal, tax, service charge, fees, discount, round-off and anything not itemised;
  - what they owe.

  Once everything is given out it says *Adds up to ₹1,752, the bill's total*. Until then it shows
  each person's items so far and what is still to give out.
- **Add to (the group)** saves it. Anything missing is pointed out where it is (who had this
  item, who hasn't had anything, units that don't add up), and the first thing to fix gets the
  focus.

### The bill splitter

`splitBill` in `supabase/functions/_shared/bill-split.ts` is used by both the app (for the
preview) and the Edge Function (for saving). It does no I/O and works in whole paise only (BigInt
inside, for products of large amounts and weights).

1. Each item is divided between the people who had it: equally, or in proportion to their units
   or weights.
2. Each charge line is divided between everyone in the bill: in proportion to their item
   subtotals, or equally for a fee chosen so. The lines come in the bill's order, then the
   round-off, then anything not itemised; a discount is a negative line.
3. **Rounding is by largest remainder, line by line.**
   - Everyone gets the whole paise of their exact part.
   - The paise left over go one each to the largest remainders.
   - Ties go to whoever has had the fewest leftover paise on this bill so far (counted
     separately for amounts added and amounts taken off), then to the lowest id.
   - So each line's parts add up to the line, and leftover paise are spread out, not all given to
     one person.
4. Every item and every line is divided in full, so everyone's totals add up to the bill's total
   exactly, every time.

**The spec's dinner:** Pizza ₹400 (you), Burger ₹200 (A), Pasta ₹300 (B), Cold Coffee ₹150 (you
and A) comes to you ₹475, A ₹275, B ₹300. With 5% GST (₹52.50), a ₹105 service charge, ₹210 off,
₹30 delivery split equally, ₹21 packing and a ₹1.50 round-off (₹1,050 in all), it comes to you
₹471.43, A ₹277.14, B ₹301.43.

### On the server

The app sends only who was there, who had each item (with their units or weights) and which fees
are divided equally: never an amount. The `split-receipt` Edge Function
(`supabase/functions/_shared/split-receipt.ts`):

1. Checks the session.
2. Reads the receipt as stored. It must be yours, confirmed, in rupees and not split yet. It must
   also be unchanged since you opened it: its lines get new ids whenever it's saved, so a receipt
   changed in the meantime is refused, and you split it again.
3. Checks the group: you're an active member, it isn't archived, and the payer and everyone in the
   bill are its members (invited people included).
4. Divides the stored bill with the same splitter.
5. Saves everything in one call to `save_receipt_split` (server only):
   - a group expense (split type `RECEIPT`, for the receipt's total; since Phase 8 it waits for
     everyone in it to agree before it counts) with its
     participants and their shares;
   - the bill with it. `expense_bill_items` holds each item's name, quantity and amount, copied
     from the receipt by the database, and how it was shared; `expense_bill_item_shares` holds
     each person's part. `expense_bill_charges` holds the charges that change the bill, then the
     round-off, then anything not itemised; `expense_bill_charge_shares` holds each person's part;
   - the posting to the books (the payer credited, a share for everyone), a version, and a card
     in the feed (*Split by receipt items · 3 people*);
   - `receipts.expense_id`, so the receipt remembers the expense.

The database checks that:

- every line of the receipt is there exactly once, in the receipt's order;
- only people in the bill have items, and weights appear only where they mean something;
- every item's parts add up to it, and units add up to the quantity;
- every charge is divided between everyone in the bill;
- everyone in the bill had an item;
- each person's share is exactly their items plus their part of the charges;
- the lines add up to the total.

These are checked again at commit (constraint triggers), so not even a direct write can leave a
bill that doesn't add up. Retrying the same request returns the same expense.

**A split receipt is locked.** `save_receipt` refuses to change it, so it can never disagree with
its expense. The receipt says which expense it became, with a link to the group, and the receipts
list marks it *Split*. It can still be deleted: the expense keeps its own copy of the bill.

**Who can read it:** members of the group can read the bills of its expenses (RLS); the receipt
and its photo stay yours. The group's ledger and your ledger show how each share of a receipt
split was worked out, line by line ("Pizza: ₹400", "Cold Coffee (1 of 2): ₹75", "GST 5% (in
proportion): ₹23.75").

**An invitation that turns out to be someone already in the group:** their item and charge parts
move to that membership along with their shares (as in Phase 5B).

### Edge cases

- **Shared items:** equally, by quantity or by weight.
- **One person with several items:** their parts are added up.
- **Unassigned items:** they must be given out before saving; only ₹0 lines can stay with nobody.
- **Zero-value discounts:** ignored.
- **Missing tax information:** the *Not itemised on the bill* line keeps the parts adding up to
  the total.
- **Rounding differences:** largest remainder on each line, with leftover paise spread out.
- **Participants excluded from a bill:** anyone not picked under *Who was there?*. Someone picked
  who had nothing is named, so you can give them an item or take them out. Someone whose part
  would come to ₹0 or less (a discount bigger than their items) is refused.

### Tests

- **Unit:**
  - `supabase/functions/_shared/bill-split.test.ts`: the spec's dinner; every kind of charge;
    round-off up and down; taxes in the prices; ₹0 discounts; anything not itemised; leftover
    paise spread out; by quantity and by weight; ₹0 lines; people left out; every refusal; ₹10
    crore. fast-check properties: totals always add up exactly, every item and charge is divided
    in full, nothing goes to people who didn't have it, order doesn't matter, and each
    proportional part is within a paisa of exact.
  - `split-receipt.test.ts`: saving, round-off and the difference, amounts sent along ignored,
    whose receipt, its state, a changed receipt, groups, invited people, the database's refusals
    passed on.
  - `src/lib/receiptSplit.test.ts`: the form, the preview's figures and messages, the request
    carrying no amounts, errors.
  - `ReceiptSplitPage.test.tsx`: splitting the dinner and saving it, what's missing, *Share the
    rest with everyone*, taking someone out, by quantity, a ₹0 line, the difference, a receipt
    changed elsewhere, choosing a group, receipts that can't be split.
  - `ledger.test.ts` (explaining a receipt split, reading its bill), `expenses.test.ts` (the feed
    card) and `ReceiptPages.test.tsx` (the *Split by item* link).
- **Database** (`receipt_splits.test.sql`): privileges; whose receipt and its state; every line
  once in order; parts that don't add up refused; group membership; the saved expense, bill,
  postings, version and feed card; repeats; split once; locked; who can read it; ₹0 lines, the
  difference and invited people; commit-time checks against direct writes; constraints; an
  invited person's parts moving; deleting the receipt keeping the expense.
- **Integration** (`receipt-split.test.ts`): the spec's dinner, through the real Edge Function, is
  stored exactly as the preview showed it, in the group's books with its explanation; the receipt
  locked; repeats and a second split; deleting the receipt; amounts sent along ignored; a changed
  receipt; whose receipt and which group; outsiders; and a batch of generated bills, each stored as
  previewed and adding up exactly to its total.
- **E2E** (`receipt-split.spec.ts`, on a phone and on desktop): Asha scans a restaurant bill with
  the real reader and confirms it. She splits it in her group (a dish shared by two, naan by
  quantity 3 · 2 · 1, a dish for one, the rest shared with everyone) and checks that the preview
  adds up to ₹1,752 and that the database stored exactly what it showed. The receipt then says
  where it went and can't be edited.

**Hosted project:** apply the migration with `npx supabase db push`, and deploy the new Edge
Function with `npx supabase functions deploy split-receipt --no-verify-jwt` (it verifies the
session itself, like the others).

**Not included:**
- splitting a bill in another currency (groups keep their books in rupees);
- changing or deleting a split expense (as for every expense so far; Phase 8 adds correcting it);
- splitting a receipt again, or into several groups;
- units of a fractional quantity (0.5 kg is shared equally or by weight).

## Expense approvals and disputes (Phase 8)

A shared expense counts only once **everyone in it agrees**. Until then it waits, apart from
everyone's balances. Anyone in it can accept it, dispute it or ask for a correction, and whoever
added it corrects it with a **new version**, which everyone answers again. Nothing about an
earlier version is ever changed. Migration: `supabase/migrations/20261219120000_expense_approvals.sql`.

```
Draft → Pending → Approved
Pending → Disputed → New version → Pending → Approved
```

- **Draft:** the expense as it's being entered in the app. Nothing is saved or shared.
- **Pending:** saved as version 1 and waiting for answers. Whoever added it accepted it by adding
  it. Everyone in it, and whoever paid, is asked. An expense with nobody in it but whoever added
  it is approved at once.
- **Disputed:** someone disputed it, or asked for a correction (with a note, and optionally the
  share they think is right). It stays out of every balance.
- **Approved:** everyone in it accepted this version. Only then is it posted to the group's books.

Expenses saved before Phase 8 stay approved: each has a `legacy` version 1.

### Reviewing an expense

Each group expense has its own page, `/app/groups/:id/expenses/:expenseId`, opened from its card in
the group's feed (*Open expense*), from the group's ledger (*Answers and versions*) or from *Waiting
for you* on the Expenses page. It shows:

- where it is in its review, in words;
- **your part:** the expense total, who paid, your items, your part of every tax and fee, your share,
  and what you owe whom (or are owed);
- **your answer:** *Accept*, *Dispute* (say what's wrong) or *Ask for a correction* (say what should
  change, and optionally what your share should be). You can change your answer while the version
  waits; every answer is kept;
- **the bill**, line by line, or how the expense is split;
- **who has answered**, with their notes and suggested shares (*2 of 3 agreed*);
- the **history**: every version, who made it and why, and every answer to it.

The Expenses page lists what is waiting for you: expenses to answer, corrections to answer, and
your own disputed expenses to correct. The dashboard's *Pending approvals* counts them.

### Correcting

Only **whoever added an expense** can correct it (*Correct it*). The same form opens, filled with
the latest version: the expense form, or for a receipt split, the bill splitter, with the bill as
saved (its lines can't change; who had them, and how they're shared, can). A note says what
changed. The server works out every share again, exactly as when adding an expense: the
`create-group-expense` and `split-receipt` Edge Functions take an `expenseId` and the `baseVersion`
the correction was made from. Then:

- the correction is a **new version** (2, 3…). The version it replaces, if still waiting, is
  *Replaced by a correction*; its answers stay with it;
- answers belong to the **exact version** they were given for, so a new version needs fresh
  answers from everyone (whoever corrected it accepts it by sending it);
- a correction made from an out-of-date version is refused (`PKY31`), and so is one that changes
  nothing;
- an **approved expense can be corrected too**. The approved version stays in force, in the books
  and in every balance, until the correction is approved. Then its journal entry is reversed and
  the corrected version posted (Phase 5A). Whoever added it can withdraw a correction that is
  still waiting.

### People who aren't on Pocky

Someone invited by phone has no account yet. For them, whoever added the expense can:

- **Confirm for them.** The answer records who gave it (*confirmed for Priya by Hari Menon*).
  Only for what they've said themselves, the app reminds you.
- **Send a share link** (`/review#<token>`). It's secure and single-expense: the token is 32
  random bytes, shown once, and only its SHA-256 hash is stored. It lasts **7 days** and shows only
  this expense: their part of it, the bill, and their answer, without signing in (each new
  version of it, too). It stops working when a new link is made for them, or when they join Pocky
  (they then answer in the app). Once the expense is approved it says so, with nothing left to
  answer. Answers given through it are recorded as such. The token stays
  in the URL fragment (never sent to a server) and leaves the address bar as soon as the page
  opens.

### In the books

Only **approved versions** are posted. Pending and disputed amounts are never in a balance, who
owes whom or a settlement plan. The group's ledger lists them apart, with *Disputed* or *Pending*,
and a correction waiting on an approved expense shows its proposed total beside the one in force.
Refunds belong to the version in force: no refund can be recorded while a correction waits
(`PKY18`), and a correction must still cover what was refunded (`PKY17`).

### In the database

- `expenses.status` is `pending`, `disputed` or `approved`. `latest_version` and `approved_version`
  (the version in force) are new. An expense's own rows always match the version it shows. This is
  checked at commit whoever writes (`PKY33`), so an expense changes only through a new version.
- `expense_versions` gains `status` (pending, disputed, approved, superseded, withdrawn), `origin`
  (created, corrected, legacy, membership_merged), `change_note`, `decided_at` and `decided_by`.
  Versions are kept for good.
- `expense_approvals`: every answer, for one version. It's **append-only**: nobody can change or
  delete one, not even the database owner (only deleting the whole group removes them). `via`
  says how it was given: `member`, `proposer`, `on_behalf` (with who did it) or `link`.
- `expense_share_links`: hashed tokens, for one person and one expense, with an expiry.
- Functions:
  - `respond_to_expense`, `confirm_expense_for_member`, `withdraw_expense_correction`,
    `create_expense_share_link`, `get_expense_details`, `list_my_expense_reviews` (signed in);
  - `get_shared_expense`, `respond_to_shared_expense` (anyone with a share link's token);
  - `revise_group_expense`, `revise_receipt_split` (server only, called by the Edge Functions).
- Errors: `PKY30` (this version isn't waiting for answers), `PKY31` (there's a newer version: look
  at it again), `PKY32` (the share link doesn't work any more), `PKY33` (versions and rows must
  agree).
- Who can read what: members of the group read its expenses, versions and answers (RLS). Share
  links can't be read through the API at all (and only their hashes are stored). Answers and links
  are written only through the functions above.
- The feed gains *Expense corrected* cards. Disputes and correction requests carry their note.
  Approving a correction says so (*approved the correction of “Dinner”, now ₹960*). A version
  proposed or decided, or an answer given, refreshes open ledgers and expense pages live.

### Tests

- **Unit:**
  - `src/lib/approvals.test.ts`: your part of an expense (items, taxes and fees, what you owe),
    who has answered, how an answer was given, a version filling the expense form and the bill
    splitter so that an unchanged correction is exactly the same expense (every split method), a
    correction naming bill lines by position, share links in every state, error messages.
  - `ExpensePage.test.tsx`: accepting until it's approved and posted; disputing, correcting
    (version 2) and approving; confirming for someone and making a share link; correcting an
    approved expense and withdrawing it; only whoever added it corrects it; a missing expense;
    *Waiting for you*; answering through a share link signed out; replaced, expired and invalid
    links.
  - `ReceiptSplitPage.test.tsx`: correcting a receipt split from its saved bill.
  - `create-expense.test.ts`, `split-receipt.test.ts`: corrections on the server.
  - `groups.test.ts`, `AddExpensePage.test.tsx`, `GroupLedgerPage.test.tsx`,
    `DashboardPage.test.tsx`: the feed's wording, the new expense waiting, the ledger's pending
    section and the dashboard's count.
- **Database** (`expense_approvals.test.sql`): privileges; version 1 pending (approved at once
  when nobody else is in it); answers (notes required for disputes, suggested shares, changing an
  answer, only the latest version, only people in it); approving and posting; disputing;
  corrections (whoever added it, from the latest version, something must change, fresh answers,
  versions kept); corrections of approved expenses (the approved version in force, withdrawing);
  confirming for someone; share links (hashed, expiring, replaced, following a correction, signed
  out, no longer working once their person joins); someone who left; archived groups; append-only
  answers and versions; commit-time checks against direct writes; refunds during a correction;
  invited people merged into a membership; live signals. The earlier suites approve their
  expenses as everyone in them would.
- **Integration** (`expense-approvals.test.ts`): through the real Edge Functions and Data API, a
  dinner waits for everyone, is disputed with a note, corrected into version 2 (version 1 kept;
  an out-of-date correction refused), accepted by Rahul and, signed out, through Priya's share
  link (a replaced link refused), then posted; an approved expense's correction leaves balances
  alone and is withdrawn; Hari confirms for Priya; a receipt split corrected from its bill. The
  earlier suites approve their expenses with `approveExpense` (`tests/integration/helpers.ts`).
- **E2E** (`approvals.spec.ts`, on a phone and on desktop): Hari adds a dinner; Rahul, in his own
  browser, asks for a correction; Hari reads why and corrects it; Rahul accepts; Priya accepts
  through a share link in a signed-out browser; only then does it count. Then Hari confirms a boat
  ride for Priya, with his name on the record. `ledger.spec.ts` now corrects the dinner through
  the app, and the other specs approve with `approveWaiting` (`tests/e2e/fixtures.ts`).

**Hosted project:** apply the migration with `npx supabase db push`, and redeploy the two changed
Edge Functions: `npx supabase functions deploy create-group-expense --no-verify-jwt` and
`npx supabase functions deploy split-receipt --no-verify-jwt`.

**Not included:**
- deleting a group expense (correct it instead);
- notifications outside the app (a later phase): people see what's waiting for them
  on the Expenses page, the dashboard and the group's feed;
- sending share links for you: you copy the link and send it yourself;
- answers on behalf of members who are on Pocky (they answer themselves);
- automatic approval after a deadline: an expense waits until everyone in it has answered, or is
  corrected without whoever has left the group.

## Personal expense management (Phase 9A)

Personal expenses (Phase 5B) become a full record of what you spend on your own: where, how you
paid, in which category, with the receipt, and every change kept. They stay out of your groups'
books. Migration: `supabase/migrations/20261220120000_personal_expense_management.sql`.

### Adding an expense

**Expenses → Personal expense** (or the **+** sheet, or your ledger) opens the form:

| Field | |
| ----- | - |
| What was it for? | The title, up to 60 characters. |
| Amount | In rupees, exact to the paisa. |
| Date | Not in the future. |
| Merchant | Where you paid (optional, up to 80 characters), offered from the merchants you've used. |
| Category | One of the built-in categories or one of yours; **New category** adds one there and then. |
| How did you pay? | UPI, cash, debit card, credit card, net banking, wallet or other. It starts as the one you used last. |
| Description | Optional, up to 500 characters. |
| Receipt | Optional: one of your confirmed receipts (see [Receipts](#receipts)). |

Expenses saved before this phase have no payment method ("Not recorded"); one is asked for when
you next edit them.

### Categories

Eleven are built in: Food, Groceries, Travel, Shopping, Entertainment, Education, Healthcare,
Bills, Rent, Subscriptions and Other. You can add up to 50 of your own (a name and an emoji; not
the name of a built-in one or of another of yours), which only you can see or use, rename them,
and delete them on **Categories and rules** (`/app/expenses/categories`). A deleted category stays
on the expenses that have it, so their history doesn't change, but it can't be picked again (and
its rules go); adding one with the same name brings it back. Personal expenses saved before this
phase in "Fun" are now Entertainment, and those in "Stay" Travel. Group expenses keep their own
categories.

### Suggested categories: merchant rules

As you type the merchant (or, without one, the title), the database suggests a category
(`suggest_personal_category`), in this order:

1. **your rules**: "Starbucks → Entertainment";
2. **global rules**, everyone's: 177 common Indian merchants ("Swiggy → Food", "Swiggy Instamart
   → Groceries", "Apollo Pharmacy → Healthcare");
3. as a fallback, **words** in the merchant's name and the title (135 of them: "pharmacy" →
   Healthcare, "lunch" → Food); failing that, Other.

A rule matches when its words appear, whole and in order, in the name; the longest match wins.
Names are compared as `private.merchant_key()` writes them: lower case, punctuation dropped, "Pvt
Ltd" and the like left off ("Swiggy Pvt. Ltd." is "swiggy"). The suggestion fills the category in
until you pick one yourself, and says why ("“swiggy” is usually Food", "Your rule for
“Starbucks”"). Everything is deterministic rules in the database: no AI service, no cost.

**Learning from corrections.** Save an expense with a merchant in a category other than the one
suggested for it (when adding it, or changing its merchant or category), and that is saved as your
rule for the merchant (`learned`): the form says so before you save ("We'll remember
Entertainment for Starbucks."), and the toast after. Next time, your rule comes first. Rules are
yours alone. On **Categories and rules** you can add rules yourself, change a rule's category and
delete rules (`manual`; up to 500).

### History

**Expenses** lists your personal expenses in date order, newest or oldest first, each with its
date, category, merchant, how it was paid and whether it has a receipt, and how many match and
their total. Filters, kept in the address so they survive going back and can be linked to: date
range, category, merchant (part of the name, loosely: "raos" finds "Dr. Rao's Clinic"), amount
range (one that doesn't make sense, such as a lowest above the highest, is shown and not applied)
and payment method. Each expense opens to edit or delete.

### Versions

Every change to a personal expense is a **new version** (`personal_expense_versions`), a snapshot
of the whole expense; earlier versions are never changed. An edit is made from the version you
opened and is refused if it changed since, on another device say (`PKY31`); saving without
changing anything makes no version. Deleting is a last version, marked deleted. An expense saved
before this phase starts with version 1 "as it was before versions were kept". The edit page's
**History** lists every version and what changed ("Amount: ₹320 → ₹360", "Paid by: UPI → Credit
card"). The books work as before: a new amount or date reverses the entry and posts it again;
deleting reverses it. At commit the database checks that an expense is always exactly its latest
version, whoever writes (`PKY33`), and versions are append-only.

### Receipts

A confirmed receipt can be attached to a personal expense: from the receipt (**Paid for
yourself? → Record as a personal expense**, which fills in the merchant and title, the date, the
total of a bill in rupees and how it was paid when the receipt says so clearly), or on the form
(**Attach one of your receipts**). A receipt is **used once**: split into a group expense
(Phase 7B) or attached to one personal expense, never both, so the same bill can't count twice in
what you spent (`PKY28`, checked in the database whoever writes; the app says why on both pages).
Deleting the expense frees its receipt; deleting the receipt keeps the expense.

### Kept apart from groups

A personal expense is posted only to your own books, which have no group, member or group account
in them, so it can't reach a group's books or anyone's balance (the database and integration tests
check group positions before and after). In your ledger every transaction is personal or a
group's; **In this view** now shows your personal spending and your part of group spending
separately, as well as what you spent in all, and the category filter covers group and personal
categories. When the amount and day of a new personal expense match a group expense you paid, the
form warns that it's already in your ledger and would count twice.

### In the database

- `personal_categories` (built in: `user_id` null; yours: readable by you only), `personal_merchant_rules`
  (yours only), `merchant_category_rules` (global, read-only), `personal_expense_versions` (yours
  only, append-only), `receipts.personal_expense_id`; `personal_expenses` gains `merchant`,
  `payment_method` and `version`, and its category must be one you can use.
- Functions (signed in): `save_personal_expense` (base version, merchant, payment method, receipt;
  returns the id, the version and any rule learned), `delete_personal_expense`,
  `suggest_personal_category`, `save_personal_category`, `delete_personal_category`,
  `save_merchant_rule`, `delete_merchant_rule`; `get_personal_ledger` also returns the new fields,
  each expense's receipt and your categories. Tables are read-only to people: every change goes
  through these functions.
- Error codes: `PKY28` the receipt can't be used for it, `PKY31` changed since it was opened,
  `PKY33` an expense changes only through a new version (with `42501`, `22023`, `PKY18`).

### Tests

- **Unit:** `src/lib/personalExpenses.test.ts` (payment methods, from a receipt, a receipt used
  once, history filters and the address, versions' changes, look-alike group expenses, saving and
  its errors), `personalCategories.test.ts` (categories, names, suggestions), `personalLedger.test.ts`
  (personal categories in transactions and filters; personal and group spending, with a property
  test), `moneyForms.test.ts`. Pages (`PersonalExpensePage.test.tsx`): a suggestion, a correction
  learned and suggested next time, a category you picked left alone, a category of your own, the
  look-alike warning, the history and its filters (and from the address), versions and a stale
  edit, a receipt recorded as an expense (then not splittable), attaching and freeing one,
  **Categories and rules**; `PersonalLedgerPage.test.tsx` (the split totals).
- **Database** (`personal_expenses.test.sql`): privileges; categories (built in, yours, private,
  deleting and bringing back); adding with every field; suggestions in order; learning; manual
  rules; versions (stale and empty edits, deleting, append-only, commit-time checks against direct
  writes); a receipt used once; group books untouched; `get_personal_ledger`. The upgrade
  (`fun` → Entertainment, `stay` → Travel, legacy versions) was checked against data saved through
  the Phase 5B functions. `personal_ledger.test.sql` uses the new arguments.
- **Integration** (`personal-expenses.test.ts`): through the real Data API and the split-receipt
  Edge Function: categories, suggestions, a correction learned (and only for you), rules changed
  and deleted, versions, a receipt attached once and never split, filters, group balances
  untouched. `personal-ledger.test.ts` uses the new arguments.
- **E2E** (`personal-expenses.spec.ts`, on a phone and on desktop): Hari corrects a suggestion and
  is suggested his rule next time, adds a category of his own, records a receipt as an expense,
  edits an expense (its history kept), filters his history, sees his rules, and finds personal
  spending apart from group spending in his ledger.

**Hosted project:** apply the migration with `npx supabase db push`. No Edge Function changed.

**Not included:** budgets (arrived with Phase 9B) and spending insights (Insights is a later phase), recurring expenses,
importing bank statements, personal expenses in other currencies (they are in rupees), changing
the global rules from the app, and moving a personal expense into a group (add it as a group
expense instead).

## Budgets, savings and safe to spend (Phase 9B)

Tell Pocky what you have and what you plan, and it works out from its own books what's safe to
spend. Everything is worked out in the database (`get_money_overview`, as of your local date); the
app only shows it. Migration: `supabase/migrations/20261221120000_budgets_and_savings.sql`.

### Your starting point

**Budgets → Set up** (`/app/budgets/setup`, also linked from the dashboard):

| Field | |
| ----- | - |
| What you have now | Your balance on a day: the cash and accounts you spend from. Pocky never assumes one: until you give it, there is no available balance and no safe to spend. Give a new one any time (**Update balance**); the newest is where it starts from. |
| Monthly income | Optional. |
| Monthly savings target | What you aim to save each month (₹0 or more). |
| Each month, set aside | A fixed amount, a percentage of your income (which needs the income), or not right now. |
| Your month starts on day | 1 to 28. A budget month runs from it: with 25, 10 Dec is in 25 Nov – 24 Dec. |
| Warn me when safe to spend falls below | Optional. |

Settings are versioned: a change made from settings that changed since, on another device say,
is refused (`PKY31`).

### What each figure means

- **Available balance** = the latest balance you gave, plus the money in and out recorded in Pocky
  after it: your personal expenses; group expenses you paid (the whole bill, as it left your
  pocket); payments to settle up you sent or received (once confirmed); refunds you received;
  savings moved to another account. "After it" means dated after the balance's day, or on that
  day and recorded after you gave the balance (what you recorded before is already in it).
- **Spent** (budgets and the month): your personal expenses, plus your **share** of each approved
  group expense less your part of its refunds, by date and category. Paying someone back, or being
  paid back, isn't spending. Group categories count as yours: Stay as Travel, Fun as Entertainment,
  the rest by name.
- **Dues you owe** and **Expected in**: your balance in each group you're in (Phase 5A). What you
  owe is counted. What others owe you is shown as Expected in and never counted until it's paid to
  you, when it's in your available balance.
- **Savings reserved**: what you set aside, less what you used and what you moved out. Setting
  aside is something you do, never assumed. Money set aside stays in your balance but isn't safe to
  spend. Money **moved out** (to a savings account, say) leaves your balance and your savings
  together.
- **Upcoming bills**: every unpaid due date of your bills up to the end of the budget month,
  overdue ones included, until you mark it paid.
- **Safe to spend** = Available balance − Savings reserved − Dues you owe − Upcoming bills.

**Nothing counts twice.** A group bill you paid leaves your balance once (what you paid) and is
spending once (your share; the rest is owed to you). An expense still waiting for approval counts
nowhere. A bill marked paid and recorded as an expense leaves the bills due as it comes off your
balance, so safe to spend doesn't change. The personal expense form flags one that looks like a
group expense you paid (Phase 9A).

### Budgets

An overall budget (everything you spend) or one for a category: each month, each week (Monday to
Sunday), or for dates you choose (up to a year, optionally named: "Goa trip"). There is one
overall budget and one per category for each month and for each week (`PKY36`), and up to 50 in
all. Each budget shows what's spent of it. At 80% it warns; at 100% it's used up. A budget can keep
a category that's since been deleted, but a new budget can't be given one.

### Savings

The page shows your target, what you set aside this month (net of what you used; moving savings
out still counts) and your progress towards the target, and what's set aside now.

- **Set aside ₹X** sets aside what's left of this month's plan.
- **Set aside…** sets aside any amount, or a percentage of your income.
- **Use savings** makes some of it spending money again.
- **Moved out** records money moved out of your balance.

You can't use or move out more than is set aside (`PKY34`). Any move can be undone, except that
undoing money set aside can't leave less than nothing set aside.

### Bills

Rent, phone, subscriptions: each has a name, an amount, a category, how often it comes (once,
weekly, monthly, quarterly or yearly) and when it's next due. Due dates step on from the first: a
month on from 31 Jan is 28 Feb, then 31 Mar.

- **Mark paid** pays the next due date, and only that one (`PKY35`). By default it also records
  the bill as a personal expense, with how you paid. Untick that if you've already recorded it,
  or paid it before you gave your balance.
- Changing a bill's due date starts it again from there.
- Deleting a bill keeps the expenses recorded for it.

### Alerts and the dashboard

Alerts show on the page and on the dashboard: safe to spend below your threshold, a budget used
up, or a budget at 80% or more (only budgets counting today).

On the dashboard, these all come from the same overview:
- the **Safe to spend** card, with what it's after, Expected in and the alerts;
- **Available balance** ("—", with a link to give one, until you do);
- **Savings reserved**;
- **Budget progress** (your overall monthly budget).

Spending by category, week and month arrived with Insights (Phase 10); notifications are still to
come.

### In the database

- Tables: `money_settings`, `balance_checkins`, `budgets`, `recurring_bills`,
  `recurring_bill_payments`, `savings_moves`. Each is yours alone and read-only to you: every
  change goes through the functions.
- Functions (signed in): `save_money_settings`, `record_balance`, `save_budget`, `delete_budget`,
  `save_recurring_bill`, `delete_recurring_bill`, `pay_recurring_bill`, `save_savings_move`,
  `delete_savings_move`, `get_money_overview`. Those that add something take a request id and are
  safe to repeat.
- Workings (private): `budget_month`, `bill_due_dates`, `bill_next_due`, `money_lines` (every line
  of your money in the books, signed by its effect on you) and `savings_reserved`.
- Error codes: `PKY31` settings changed since they were opened, `PKY34` more than you have set
  aside, `PKY35` not the bill's next due date, `PKY36` a budget like that already exists (with
  `42501` and `22023`).

### Tests

- **Unit:**
  - `src/lib/moneyPlan.test.ts`: reading the overview, the order of alerts, what's still to set
    aside, budget titles and periods, and every form's validation. Percentages and amounts have
    fast-check property tests.
  - `BudgetsPage.test.tsx`: setup and a stale edit; safe to spend and its breakdown; the alert; a
    new balance; budgets with 80% and 100% alerts and the one-a-month rule; weekly and custom
    budgets; savings set aside by amount and by percentage, used, moved out and undone; bills
    added, marked paid with and without an expense, and overdue.
  - `DashboardPage.test.tsx`: the Safe to spend card and the real cards.
  - The fake backend for these is `tests/support/fake-money.ts`.
- **Database** (`budgets_and_savings.test.sql`):
  - privileges and RLS;
  - months that start on your day, and due dates (from 31 Jan, weekly, quarterly, yearly from
    29 Feb, once);
  - settings validation and versions, and balances;
  - a group expense, a payment and a refund in the available balance and in what's spent, each
    counted once; an unapproved expense not counted; something recorded on the balance's own day;
  - budgets (exactly 80% and 100%, upcoming and ended, one of each, deleted categories);
  - bills due and overdue; paying (in order, safe to repeat, with and without an expense, bills
    due once);
  - savings limits and undo; safe to spend and its alert; someone else's data out of reach.
- **Integration** (`budgets-and-savings.test.ts`, real phone sign-ups): safe to spend followed
  through a group expense (counted once approved), a payment back (once confirmed), a personal
  expense, a bill and savings; budgets and alerts; nobody else sees or changes any of it; signed
  out, nothing.
- **E2E** (`budgets.spec.ts`, on a phone and on desktop): from the dashboard to setup, a Food
  budget warned at 84%, savings set aside, rent taking safe to spend below the alert and then paid,
  and the dashboard agreeing.

**Hosted project:** apply the migration with `npx supabase db push`. No Edge Function changed.

**Not included:** linking bank accounts or reading statements (the balance is the one you give),
savings goals with deadlines, setting money aside automatically on payday, budgets carrying over
to the next period, and notifications (a later phase).

---

## Financial insights (Phase 10)

**Insights** (`/app/insights`) shows what you spend, where and when. Every figure is worked out
from what you've recorded: your own expenses and your share of approved group expenses (a pending
one isn't spending yet), your balance, savings and budgets. Nothing is estimated, and nothing is
compared with a period your records don't cover.

### As of today

- **This month:** what you've spent so far against the same days of last month, the change in
  rupees and percent, and all of last month. A chart shows both months' running totals, day by
  day.
- **Week by week:** the last 12 weeks, Monday to Sunday, split into your own spending and your
  share in groups, with this week marked "so far". It also shows a full week's average, counted
  only over weeks you've recorded.
- **What's changed:** which categories you're spending more or less on, against the same days of
  last month. Only real moves count (at least ₹100, and a fifth of what it was).
- **Budgets:** each budget's use now (as on the Budgets page). Monthly and weekly budgets also
  show how they went in past months or weeks since you made them, at today's amount ("Kept to it
  2 of the last 3 months").
- **Savings:** your target, what you've set aside this month and in all, and each month's net
  set-aside against the target.

### Reports, for the period you pick

The filter row offers **Daily** (the last 30 days), **Weekly** (12 weeks), **Monthly** (12 budget
months, from the day your month starts) and **Custom** (your own dates, up to two years). Custom
reports group by day up to 45 days, by week up to 28 weeks, and by month after that. **Earlier**
and **Later** move the window, never past today. The period is kept in the address, so a reload
or a shared link shows the same report.

- **Spending:** the total, your own and your share in groups, a day's average (over the days
  since you started recording), and the change from the same number of days just before. Below
  that is a stacked chart by day, week or month.
- **By category:** each category's total and share of the total, adding up to 100%, with the
  highest marked. A category with more refunded than spent has no share.
- **Day of the week:** your average spend on each day of the week. It's shown only once every
  weekday has come up at least twice in your records.
- **Groups:** spending across your groups (everyone's), your share, and what you paid. Each group
  has its own trend. For a group you've left, only your share and what you paid count.
- **Where you spend most:** the top 10 merchants from your expenses and from receipts of group
  expenses. Different spellings of one merchant count as one, named as you last wrote it. It also
  says how much was spent without a merchant.
- **Money available:** your available balance at the end of each day since you first gave Pocky
  one (as the Budgets page works it out), and what of it isn't set aside.

### Charts

The charts are plain SVG drawn from the data, with no chart library:

- Bars are at most 24 px wide, with 2 px lines and hairline gridlines. Axis amounts are in INR:
  in full under ₹10,000, then ₹12K, ₹1.5L, ₹2Cr.
- Date labels are thinned so they never collide.
- The two series use colours validated for colour-blind readers and contrast, in light and dark
  mode: `--viz-1` and `--viz-2`, with `--viz-muted` for context.
- A tooltip shows on hover, tap or keyboard focus. The arrow keys, Home and End move along the
  chart, and a screen reader hears each point.
- Every number is also in a table under the chart (**Show the numbers**).
- A period still in progress is drawn lighter and marked "so far". Time before your first record
  is left blank rather than drawn as ₹0.
- With too little history for a comparison or a pattern, the page says so instead of drawing it.
- While the next period loads, the last one stays on screen, dimmed.

On the dashboard, the Spending overview's panels are now real: this month's spending by
category, and this week and this month so far against the same days before, linking to Insights.

### In the database

- `get_insights(p_from, p_to, p_today)` (signed in). For the period, it returns:
  - your spending line by line, netted per expense per day, so a correction on its own day
    cancels out, a moved expense counts only on its new day, and a deleted one is gone. Each line
    has its source (personal or group), category (a group's Stay counts as Travel, Fun as
    Entertainment), group and merchant;
  - the merchants' names;
  - your groups, and each one's spending and what you paid each day;
  - your categories, budgets (with when you made them), savings target and moves (and what was
    set aside before);
  - your available balance each day up to today, and the balances you gave;
  - the day your records start.
- It refuses periods it can't work with: before 2000, ending before they start, or longer than
  four years (`22023`). Signed out, it gives nothing (`42501`).
- Workings (private): `spending_lines` (every line of your spending, the one definition that
  `money_lines`, and so the money overview, now uses too).
- December's lines add up to exactly the overview's month spent, and today's balance is the
  overview's available balance. The tests check both.

### Tests

- **Unit:**
  - `src/lib/insights.test.ts`: the dates (budget months, weeks), reading `get_insights`, the
    four report views and moving them, the address, custom-date validation, and what each fetch
    covers.
  - The same file covers buckets, categories, trends, changes, the weekday pattern, groups,
    merchants, budget performance, savings, the balance, axis amounts and ticks, and the
    dashboard panels.
  - fast-check property tests: every day is in one budget month; buckets cover a period exactly
    and add up to its total; percentages add up to 100; ticks cover every value; fetches cover
    the report and the period before for every month start day.
  - `src/components/charts/charts.test.tsx`: stacked and missing columns; tooltips on hover and
    from the keyboard; the tables; broken lines; ranked bars; axis labels kept apart and inside
    the chart.
  - `InsightsPage.test.tsx`: nothing recorded; the last 30 days and the comparison; categories,
    merchants and groups; switching views and custom dates (kept in the address); earlier and
    later; too little history; budgets and savings; a failure and retrying.
  - `DashboardPage.test.tsx`: the real spending panels.
  - The fake backend's `get_insights` is in `tests/support/fake-money.ts`.
- **Database** (`insights.test.sql`, 32 tests): privileges; validation; the lines (a correction,
  a moved and a deleted expense, a pending group expense, a refund); December agreeing with the
  money overview; merchants from expenses and receipts; groups and a group you've left; budgets,
  savings and categories; the balance before, between and after check-ins, never past today and
  agreeing with the overview; each person seeing only their own.
- **Integration** (`insights.test.ts`, real phone sign-ups): totals, categories, merchants and the
  group, all agreeing with the Budgets page (month spent, the Food budget, the balance); the
  dashboard panels; Rahul seeing only his half; validation messages; signed out, nothing.
- **E2E** (`insights.spec.ts`, on a phone and on desktop): ten weeks of records. The insights add
  up exactly for the last 30 days (against the 30 before), weekly, monthly and custom dates. The
  test also covers a refused custom range, earlier and later, a tooltip and the table, a reload
  keeping the period, and the dashboard's panels leading to Insights.

**Hosted project:** apply the migration with `npx supabase db push`. No Edge Function changed.

**Not included:** exporting reports (CSV or PDF), forecasts of future spending, comparisons with
other people, and insights on income (Pocky records spending, not earnings).

---

## Transaction inbox and imports (Phase 11)

The **Inbox** (`/app/inbox`, and the button in the header) holds payments that aren't sorted yet.
Pocky doesn't connect to your bank or your payment apps. A transaction is in your inbox only
because you typed it in or chose to import it from a statement you downloaded yourself. Nothing
in the inbox counts as spending: budgets, insights, the ledgers and safe to spend count expenses,
so a payment counts once, as the expense you classify it into, or not at all.

### Where transactions come from

| Source | Status |
| ------ | ------ |
| Typed in (`/app/inbox/new`) | Available |
| Bank statement, CSV (`/app/inbox/import`) | Available |
| Bank statement, PDF | Coming soon (labelled in the app) |
| Android payment notifications | Coming soon (labelled in the app) |
| Account Aggregator (licensed, with your consent) | Future extension (labelled in the app) |

Google Pay and other UPI apps offer no public way for another app to read your balance or payment
history, so Pocky doesn't try. The same payments are in your bank statement.

**Consent and safety.** Pocky never asks for your bank password, UPI PIN or OTPs, and asks for no
SMS or notification permission. A statement is read in the browser; the file is never uploaded.
Nothing is saved until you've checked what was read, chosen the rows and ticked the consent box
("Save the N transactions I've chosen to my Pocky inbox…"); the database refuses an import
without it and records when you consented. Only you can see your transactions and imports, and
you can remove an import at any time.

### Importing a statement

1. **Choose a CSV file** (up to 2 MB, 2,000 transactions an import). PDF and Excel files are
   refused with a note on downloading CSV instead.
2. **Pocky reads it** (`src/lib/statements/`): the delimiter (comma, semicolon, tab or pipe),
   quoted cells and line breaks, UTF-8 or Windows-1252. It finds the header under the bank's
   preamble and recognises the layout from the column names banks use (Narration, Withdrawal
   Amt., Chq./Ref.No., Dr / Cr…):
   - `split_columns`: separate money-out and money-in columns;
   - `amount_with_type`: one amount column and a Dr/Cr column;
   - `signed_amount`: one amount column, money out negative or marked Dr.

   Dates are read in any common form (01/12/2026, 1-Dec-26, Dec 1, 2026, 2026-12-01, with or
   without a time); for numeric dates the day/month order is worked out from the column. Amounts
   take ₹/Rs/INR, Indian grouping, brackets, signs and Dr/Cr. From each narration it reads who the
   payment was with (`UPI/DR/412345678901/SWIGGY/…` → Swiggy, `NEFT-…-RAHUL SHARMA-…` → Rahul
   Sharma) and a UPI, IMPS or NEFT reference when there's no reference column.
3. **What Pocky found:** the transactions, money out and in with their totals; the lines passed
   over (balances, totals, headings); and the rows that couldn't be read, each with its line and
   why (never guessed at). Choose all, money out only, or row by row.
4. **Change columns** opens the column matcher, the same one used for a statement Pocky doesn't
   recognise: which row holds the column names, which column is the date, description, merchant
   and reference, how amounts are shown, and the date order. Your matching is remembered on this
   device for statements with the same columns.
5. **Import:** an optional account name ("HDFC savings"), your consent, then the summary: how
   many were added, which lines were already there, how many may be duplicates.

**Adding a parser.** A format is an entry in `STATEMENT_FORMATS` (`src/lib/statements/formats.ts`):
an id, a label, and `detect(header)` returning the column map or null. Everything after
(reading rows, problems, preview, import) works from the column map, so a new bank layout is a new
entry. The id is saved with each import.

### Classifying

Each transaction shows its amount (− out, + in), who it was with, its date, direction, source
(typed in, or the statement's file and account), reference and status, with the statement's own
description. For money out:

- **Personal** opens the personal expense form filled in from the payment: title and merchant,
  amount, date, how it was paid (UPI, card or net banking, from the narration), with the category
  suggested as usual. Saving records the expense and marks the payment Personal in one step
  (`save_personal_expense_from_inbox`).
- **Group** opens the group expense form with the title, amount and date filled in. Once the
  expense is saved (through the create-group-expense Edge Function, unchanged), the payment is
  linked to it and marked Group. If linking fails, the form offers to link again without saving
  the expense twice.
- **Ignore** leaves it out of everything (a transfer to yourself, a refund you don't track).

Money in isn't spending, so it can only be ignored (one button ignores all money in shown).

**Already recorded.** When you've already recorded the payment (a personal expense, or a group
expense you paid, of the same amount within three days and not linked to another payment), the
transaction offers it: **It's this one** links the payment to it instead of recording it twice.
The forms offer the same link.

A classified payment can be **moved back to the inbox** (its expense stays). An ignored one can be
**brought back**. One you typed in can be deleted; an imported one is ignored instead. **Removing
an import** deletes its transactions that weren't classified; classified ones stay with their
expenses.

### Duplicates

A new transaction is compared with the ones you already have (any status) of the same direction
and amount:

- **The same transaction:** both have the same bank reference (compared without spaces,
  punctuation or leading zeros; at least six characters with a digit) and dates within three days.
  It isn't added again. An import lists its lines as already there; typing it in is refused.
- **A possible duplicate:** not two different references, and either the same date and merchant
  (spellings matched as on the Insights page), or dates a day apart from different sources (typed
  in and imported, say). It's added and flagged, shown beside the one it may repeat under
  **Possible duplicates**: **It's a duplicate** ignores it as one, **Not a duplicate** keeps it.
  Uncertain matches are never dropped.
- Two transactions with different references are never duplicates.

### In the database

Migration `20261229120000_transaction_inbox.sql`:

- `statement_imports`: each import's file name (never the file), the format that read it, the
  account name, rows sent, added, already there (with their lines), flagged, and when you
  consented. `inbox_transactions`: source, import and line, date, direction, amount, who it was
  with, description, reference (and its matching key), status (`unclassified`, `personal`,
  `group`, `ignored` as ignored or duplicate), the expense it became, and the transaction it may
  repeat. Constraints keep each status consistent with its link, and an expense linked to one
  payment only.
- Row level security: you read your own rows; nobody writes the tables directly.
- Functions (signed in): `add_inbox_transaction`, `import_statement` (consent required; every row
  checked, named by its line; idempotent), `classify_inbox_transactions` (ignore, duplicate, keep,
  restore; all or none), `link_inbox_transaction`, `unlink_inbox_transaction`,
  `save_personal_expense_from_inbox`, `delete_inbox_transaction`, `delete_statement_import`,
  `get_inbox` (a view with the counts), `get_inbox_transaction`, `get_statement_imports`.
- Errors: `42501` not signed in or not yours; `22023` a value that isn't valid (the message says
  which); `PKY37` already in your inbox; `PKY38` its status doesn't allow that (classified
  meanwhile, say); `PKY39` that expense is already linked to another payment.

### Tests

- **Unit:**
  - `src/lib/statements/statements.test.ts`: CSV (quotes, line breaks, BOM, delimiters; a
    fast-check round trip), Windows-1252 files, dates and their order, amounts (a fast-check
    property: exact paise), narrations, the three formats and column names, column maps, and
    whole statements (preamble, totals, problems by line, a future date, columns matched by hand).
  - `src/lib/inbox.test.ts`: reading `get_inbox`, how a transaction reads, the forms started from
    a payment, typing one in, import summaries.
  - `InboxPage.test.tsx`: the empty inbox; each transaction's facts; ignore and bring back;
    reviewing possible duplicates; Personal and Group from a payment, each marking it; linking a
    payment already recorded; ignoring all money in; moving back; typing one in (refused twice,
    deleted); a failure and retrying.
  - `StatementImportPage.test.tsx`: upload, preview, choose, consent and import; the same
    statement again (left out and named, flagged); matching columns by hand, remembered; refused
    files; removing an import; every source and what isn't ready.
  - `AppShell.test.tsx`: the Inbox button's count. The fake backend is
    `tests/support/fake-inbox.ts`, with the database's duplicate rules.
- **Database** (`transaction_inbox.test.sql`, 69 tests): privileges and row level security;
  typing in (cleaning, idempotency, the same reference refused, different references never
  duplicates, flagged); validation; imports (consent, a bad row by its line, the format, left out
  and flagged, idempotent, nothing counted); ignore, duplicate, keep and restore; Personal
  (atomic, idempotent, once only, not money in, all or none); already recorded and linking
  (`PKY39`), moving back; Group (a group expense you paid or added; not one someone else did; not
  outside the group); deleting; removing an import; the views and counts; yours alone.
- **Integration** (`inbox.test.ts`, real phone sign-ups): a statement read by the app's CSV
  reader and imported after a payment typed in (left out by reference, flagged without one), the
  same statement again; Personal, Group (through the Edge Function) and Ignore, with only the
  expense counted; Rahul seeing nothing of Hari's; removing the import keeping what was
  classified.
- **E2E** (`inbox.spec.ts`, on a phone and on desktop): upload a statement, check and import it
  with consent, classify each payment (Personal, a Goa Trip expense, the salary ignored), type in
  a payment again and review it as a duplicate, and the Classified view.

**Hosted project:** apply the migration with `npx supabase db push`. No Edge Function changed.

**Not included:** PDF statements, Android payment notifications and Account Aggregator imports
(later phases, labelled in the app); income tracking (money in can only be ignored); splitting
one payment into several expenses; automatic classification rules.

---

## Notifications and application hardening (Phase 12)

Pocky tells people when something needs them or changed for them, in the app, live, and as push
notifications if they want them. This phase also reviewed the whole app for security and
integrity, added a copy of your data and account deletion, and tested complete user journeys
end to end.

### What you're told, and who is told

Every notification is made by the database, in the same transaction as what it's about, so none
is lost or made for something that didn't happen. Nobody is told about what they did themselves.

| Kind | When | Who is told | Opens |
| --- | --- | --- | --- |
| New group invitation | You're added to a group, or you sign up with a number you were invited on | You | The group |
| New group member | Someone joins or is added | The group's other members | The group |
| Expense added | An expense is added that you aren't part of | The group's other members | The expense |
| Expense awaiting approval | An expense you're in is added or corrected | Everyone in it who hasn't accepted it, with their share | The expense |
| Expense disputed | Someone disputes it or asks for a correction | Whoever added it, with the reason | The expense |
| Expense approved | Everyone in it agreed | Everyone in it, and whoever added it | The expense |
| Settlement plan created | The group's expenses are finalized | Everyone in the plan who pays or receives, with how much | Settle up |
| Payment confirmation requested | Someone says they paid you | You | Settlements |
| Payment marked as paid | Your payment is confirmed, or recorded as received | Whoever paid | The group's ledger |
| Budget approaching its limit | A budget reaches 80% in its period | You | Budgets |
| Budget exceeded | A budget reaches 100% | You | Budgets |
| Upcoming settlement reminder | You still owe on an open round: 3 days after it was finalized, then weekly until paid | Whoever owes | Settle up |

Each budget level, approval, plan, payment and weekly reminder is told once (a key per
notification). A budget alert comes again only for a new period or a new amount. Reminders are
sent daily at 09:00 IST by `pg_cron` and count payments waiting for confirmation as paid.

### In the app

- **The bell** in the header (sidebar on desktop, top bar on phones) shows how many are unread,
  and opens `/app/notifications`.
- **The list:** newest first, each with its icon, what happened, the details and when. Unread ones
  are marked. Opening one marks it read and goes to its screen. Each can be marked read or unread.
  **Mark all as read**, **All / Unread**, and older ones on request (up to 200).
- **Choosing what you get:** Settings → Notifications lists every kind by topic (Groups,
  Expenses, Settling up, Budgets). Each can be on or off in Pocky, and on or off as a push
  notification. A kind turned off isn't made at all, so it's never pushed either.

### Live updates (Supabase Realtime)

Each person has a private Realtime channel, `user:<their id>`, that only they can join. The
database sends each new notification on it (`realtime.send`, private). The app listens once,
updates the bell, and refreshes what the notification is about: the dashboard's money figures,
Settlements and Expenses on money changes, the reviews waiting for you on expense changes, and
Budgets on budget alerts. Group screens keep their group channels (Phase 3C). Nobody can send on
either kind of channel from a client.

### Push notifications

Optional, and free: web push through Firebase Cloud Messaging (no paid plan, no AI). Where the
browser supports it, Settings → Notifications → **Push on this device** turns it on: the browser
asks permission, the device's token is saved (up to 10 devices each), and push can be turned off
here or for any device. Signing out forgets this device's token; signing out everywhere forgets
all of them. A push isn't shown while Pocky is open and visible (the bell already counts it).
Tapping one opens its screen.

How a push is sent: a notification for someone with push on for its kind and a device is queued
(`push_status = 'pending'`). The database calls the `send-push` Edge Function (`pg_net`), which
claims the queued ones, sends each to every device of its person through the FCM HTTP v1 API
(signed with the service account, in the function), and records the result. A device FCM says is
gone is removed. Failures are retried every 5 minutes (`pg_cron`), up to 3 attempts, for a day.
Without Firebase set up, queued notifications are marked skipped and nothing else changes.

**Setting it up** (each step is free):

1. In the [Firebase console](https://console.firebase.google.com/), create a project (or use the
   Google Cloud project you made for Google sign-in) and add a **Web app**. Its config gives
   `apiKey`, `projectId`, `messagingSenderId` and `appId`.
2. Project settings → Cloud Messaging → **Web Push certificates** → Generate key pair: the VAPID
   key.
3. Put the five values in the app's environment (`.env.local` locally; your host's env for
   production): `VITE_FIREBASE_API_KEY`, `VITE_FIREBASE_PROJECT_ID`,
   `VITE_FIREBASE_MESSAGING_SENDER_ID`, `VITE_FIREBASE_APP_ID`, `VITE_FIREBASE_VAPID_KEY`. They
   are public by design. The service worker is `public/firebase-messaging-sw.js`.
4. Project settings → Service accounts → **Generate new private key**. Give the JSON to the Edge
   Function as a secret, never to the app:
   `npx supabase secrets set FIREBASE_SERVICE_ACCOUNT="$(cat service-account.json)"`, then delete
   the file.
5. Tell the database where the function is, in the SQL editor (Vault keeps both encrypted):

   ```sql
   select vault.create_secret('https://<project-ref>.supabase.co/functions/v1', 'pocky_functions_url');
   select vault.create_secret('<the project''s service role key>', 'pocky_service_role_key');
   ```

   Until both exist, nothing is queued and Settings says push isn't set up. The function accepts
   only that key.

### Your data

Settings → **Your data** → **Download your data**: one JSON file (`pocky-data-YYYY-MM-DD.json`,
from `export_my_data()`) with your profile; your groups with your role and balance; the group
expenses you were in with your share; your payments; your messages; your personal expenses with
every version; categories, merchant rules, money settings, balances, budgets, bills and their
payments, savings; receipts with their items; statement imports and inbox; notifications and
preferences; and your devices (their names, not their tokens). Other people appear only by name:
never their numbers or anything of theirs.

### Deleting your account

Settings → **Delete account**. You must leave every group first, so nobody's books are left owing
to an account that's gone. Until then, it lists the groups you're still in, with your balance in
each and a link to leave. Then you type DELETE to confirm, and the `delete-account` Edge Function:

1. checks again on the server that you're in no group (`409 in_groups` otherwise),
2. deletes your receipt photos from Storage,
3. deletes your account. Your profile and everything that was only yours go with it (personal
   expenses, budgets, savings, bills, receipts, inbox, notifications, devices).

Groups you were in keep their history. Your past memberships stay, without you, as "Deleted
account", so every balance still adds up. The books only forget who posted each entry. Other
people's notifications stop naming you. You're signed out with a message saying the account was
deleted.

### Hardening review

| Area | What's in place | Checked by |
| --- | --- | --- |
| Authentication | Phone OTP and Google through Supabase Auth. OTP expiry, resend limits and Auth rate limits. One-hour access tokens with refresh-token rotation (reuse window 10 s). Anonymous sign-ins off. The app refuses to start with a secret key. Edge Functions check the user's token with the Auth server. | `phone-auth.test.ts`, `google-oauth.test.ts`, `auth.spec.ts` |
| Database RLS | Every table in `public` has row level security. Clients never write a table directly: every change goes through a function that checks who you are and what you may do. Every function pins its `search_path`. Signed out, only the invitation and share-link functions run. The private schema is closed to clients. | `security_audit.test.sql` (whole schema) and each feature's suite |
| API validation | Every function checks its input and says what's wrong (`22023`). The app parses every answer (Zod). Edge Functions validate their bodies. Notification links must be `/app` paths, checked in the database, the app and the service worker. | Each suite; `notifications.test.ts` |
| Financial integrity | Integer paise everywhere. Double-entry books whose postings add up to zero, append-only, with corrections as reversals. Splits, receipt splits and settlement plans are worked out on the server, never trusted from the client. Only approved expenses count. | `security_audit.test.sql` (books add up across all groups), ledger suites, `journeys.spec.ts` |
| Duplicate requests | Every retryable action carries a request id that is unique in the database, so a double tap or a retry never makes two. Every notification has a key, so it's made once. | `security_audit.test.sql` (every request id unique); `notifications.test.ts` (same expense sent twice, same payment twice) |
| Concurrent updates | Row locks in the functions that change balances. Answers name the version they answer. The push queue is claimed with `skip locked`. | `notifications.test.ts` (two answers at once: one approval, one entry) |
| Receipt storage | A private bucket, images only, up to 5 MB. Each person reads, uploads and deletes only in their own folder, uploads only at their receipt's path, and can't overwrite. Photos are deleted with the account. | `security_audit.test.sql`, `receipts.test.sql`, `delete-account.test.ts` |
| Invitation links | 256-bit random tokens, stored only as hashes (a group's reusable link only in the private schema, for its admins). Kept in the URL fragment, never sent to a server, and cleared from the address bar. Single use; share links expire. | `security_audit.test.sql`, `members.spec.ts`, approvals suites |
| Error handling | Each screen has an error boundary. Every request failure becomes a plain message with a retry. A failing notification never blocks the action it's about (logged, not raised). Push failures are retried, and devices that are gone are removed. | `ErrorBoundary.test.tsx`, page tests, `push.test.ts` |
| Session expiry | A session that ends or is revoked elsewhere returns you to sign-in with a message. Sign out everywhere ends every session. Push tokens are forgotten on sign-out. | `phone-auth.test.ts`, `routing.test.tsx`, `auth.spec.ts`, `push.test.ts` |
| Data export | `export_my_data()`: everything that's yours, nothing of anyone else's. | `account_data.test.sql`, `notifications.test.ts`, `journeys.spec.ts` |
| Account deletion | Only after leaving every group, checked on the server. The books are intact and the person is anonymised. | `account_data.test.sql`, `delete-account.test.ts`, `notifications.test.ts`, `journeys.spec.ts` |

### In the database

Migration `20261230120000_notifications.sql`:

- `notifications` (kind, group, actor, details, link, key, read, push status), `notification_preferences`
  (in Pocky and push, per kind; on unless turned off), `push_tokens` (device token and name).
  Row level security: you read your own; nobody writes them directly.
- `private.notify(...)` makes one notification (skipping the actor, kinds turned off, repeats),
  queues it for push when wanted, and sends it on your channel. An `AFTER INSERT` trigger on
  `group_activity` turns group events into notifications. Statement triggers on
  `personal_postings` and `postings` check budgets. `pg_cron` runs the reminders
  (`pocky-settlement-reminders`, daily 03:30 UTC) and the push retries (`pocky-push-sweep`,
  every 5 minutes). `pg_net` calls `send-push`.
- Functions (signed in): `get_notifications`, `set_notifications_read`,
  `mark_all_notifications_read`, `get_notification_preferences`, `save_notification_preference`,
  `register_push_token`, `unregister_push_token`, `remove_push_device`, `remove_all_push_devices`.
  Server only: `claim_push_notifications`, `finish_push_notifications`.
- Realtime: "People receive their own notifications" lets each person join `user:<their id>`.

Migration `20261231120000_account_data.sql`:

- `export_my_data()`, `account_deletion_blockers()` and, server only,
  `account_deletion_blockers_for(user)`.
- Before a profile is deleted: its memberships are ended (an admin's role passes to the longest
  standing member), kept as "Deleted account" (`group_members.account_deleted_at`), and other
  people's notifications stop naming it. The books' append-only guard allows only forgetting who
  posted an entry.

Edge Functions: `send-push` (called by the database with the service role key) and
`delete-account` (signed in). Shared code in `supabase/functions/_shared/`: `notification-text.ts`
(each notification's words, used by the app and by push), `push.ts` (FCM), `delete-account.ts`.

### Tests

- **Unit:** `notification-text.test.ts` (every kind's words), `push.test.ts` (the service
  account, its signed token, FCM messages, results, the send-push flow),
  `delete-account.test.ts`; `src/lib/notifications.test.ts` and `src/lib/push.test.ts` (reading,
  links, ages, push support, enabling and forgetting); `NotificationsPage.test.tsx` (the list,
  read and unread, mark all, filters, opening one, older ones, failures);
  `SettingsPage.test.tsx` (preferences, push on this device, your data, deleting the account,
  blocked by groups); `AppShell.test.tsx` (the bell's count); `ErrorBoundary.test.tsx`. Fake
  backend: `tests/support/fake-notifications.ts`.
- **Database:** `notifications.test.sql` (58: privileges and cron; who is told about each event,
  never the actor; reading and marking; validation; preferences; plans and reminders on their
  days; payments; budget alerts as soon as they're reached, once per level; live channels; the
  push queue, claimed and finished, devices moved and removed), `account_data.test.sql` (22:
  export, blockers, deletion with the books intact, an admin's group kept with an admin),
  `security_audit.test.sql` (16: the whole schema's rules, see the review above).
- **Integration** (`notifications.test.ts`, real phone sign-ups): told live on your own channel,
  which nobody else can join; review requests and approvals; a retry and two taps at once counted
  once; reading and preferences; a push through `pg_net` and `send-push` (skipped without
  Firebase); payments asked and confirmed; export, deletion refused while in a group, then done
  with the books intact and the session ended.
- **Complete journeys** (`journeys.spec.ts`, real browsers, on a phone and on desktop, nothing
  done through the database):
  1. **The group journey:** Hari creates an account and a group, adds Rahul (told live) and invites
     Meera, who signs up and is in it. Hari records a dinner. Rahul and Meera each open the
     notification, review it and accept it. It enters the ledger as one balanced entry. Pocky
     shows who owes whom (Rahul's overview: owes ₹300). Hari finalizes. Rahul and Meera are told
     to settle up and pay. Hari opens the request to confirm, and confirms. Rahul is told it
     counts. Everyone's overview ends at ₹0 owed and ₹300 spent, the books agree, and mark all as
     read clears the bell.
  2. **The personal journey:** Sam adds a Food budget and two expenses. Notifications warn at 84%
     and when it's reached, and lead to Budgets. The overview counts both. Sam downloads their
     data, then deletes the account and is signed out.

**Hosted project:** `npx supabase db push`, then
`npx supabase functions deploy send-push delete-account`. Push is optional (see
[Push notifications](#push-notifications)). Without it, notifications still work in the app and
live.

**Not included:** email or SMS notifications (push and in-app only); quiet hours; notifications
grouped into digests; push on iPhones outside an installed web app (Safari allows web push only
for apps added to the home screen).
