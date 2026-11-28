# FlowFi Developer Architecture & System Design

FlowFi is a personal finance management web application built with React 18, TypeScript, Tailwind CSS, Vite, Cloud Firestore, and Firebase Authentication.

This document describes the actual codebase architecture, lifecycle flows, and development conventions.

---

## 1. Directory Structure

```
flowfi/
├── firestore.rules               # Cloud Firestore Security Rules (enforces ownership & constraints)
├── firestore.indexes.json        # Composite indexes for pagination and range filtering
├── firebase.json                 # Firebase CLI and emulator suite configuration
├── vite.config.ts                # Vite build config with vendor chunking & compression
├── src/
│   ├── main.tsx                  # React DOM entry point
│   ├── App.tsx                   # Top-level routing, suspense fallbacks, and context providers
│   ├── types/                    # Core domain data models & contracts
│   │   ├── transaction.ts        # Transaction, TransactionInput, TransactionUpdates
│   │   └── user.ts               # UserProfile, User contracts
│   ├── contexts/                 # Global React state management
│   │   ├── AuthContext.tsx       # Firebase Auth, account switching, session freshness & deletion
│   │   ├── TransactionContext.tsx# Real-time Firestore snapshot listener & transactional CRUD
│   │   └── ThemeContext.tsx      # Dark/light theme persistence
│   ├── lib/                      # Core business logic & services
│   │   ├── firebase.ts           # Centralized Firebase SDK initialization with IndexedDB cache
│   │   ├── db.ts                 # Firestore query helpers, pagination, and transactional writes
│   │   ├── financial.ts          # Centralized financial mathematics (integer paise precision)
│   │   ├── categories.ts         # Authoritative category registry & visual color tokens
│   │   ├── validation.ts         # Centralized form & financial input validation
│   │   ├── insights.ts           # Financial mood calculation & personalized saving tips
│   │   ├── errorHandler.ts       # Categorized error mapping, safe logging & bounded retry
│   │   ├── exportUtils.ts        # Transaction CSV generation & download
│   │   └── storage.ts            # Local streak calculations & secure logout/account cleanup
│   ├── components/               # Shared UI components
│   │   ├── ErrorRetryBanner.tsx  # Standardized error presentation with retry callback
│   │   ├── ErrorBoundary.tsx     # React component error boundary
│   │   ├── OfflineBanner.tsx     # Network status detection & offline banner
│   │   ├── ThemeToggle.tsx       # Theme switcher control
│   │   ├── BottomNav.tsx         # Accessible mobile navigation bar
│   │   └── ui/                   # Reusable Shadcn/Radix UI primitive components
│   ├── pages/                    # Lazy-loaded page routes
│   │   ├── Landing.tsx           # Public hero landing page
│   │   ├── Login.tsx             # Firebase email/password & Google OAuth login
│   │   ├── Signup.tsx            # New user account registration
│   │   ├── Dashboard.tsx         # Cashflow summary, balances, mood, and recent transactions
│   │   ├── Transactions.tsx      # Filterable, searchable transaction history with pagination
│   │   ├── AddExpense.tsx        # Add new income/expense form with validation
│   │   ├── Analytics.tsx         # Monthly summaries and category breakdown charts (Recharts)
│   │   ├── Profile.tsx           # User settings, spending limits, savings goals & deletion
│   │   └── NotFound.tsx          # 404 fallback page
│   └── test/                     # Automated testing suite
│       ├── setup.ts              # Testing setup, jest-dom, and ResizeObserver polyfill
│       ├── emulator-rules.test.ts# Real Firestore Emulator authorization suite (20 tests)
│       └── *.test.ts(x)          # Unit, integration, and security test suites (155+ tests)
```

---

## 2. Authentication Flow

- **Authority**: Firebase Authentication is the sole source of truth for user identity.
- **Provider**: `AuthContext.tsx` wraps the application, listening to `onAuthStateChanged()`.
- **Session Freshness**: Critical security operations (e.g. account deletion) require recent authentication. `deleteAccount()` performs a pre-flight token check (`authTime` within 5 minutes) via `getIdTokenResult(true)` before deleting any Firestore data, preventing orphaned records if re-authentication is required.
- **Account Isolation**: When switching accounts or signing out, `AuthContext` purges in-memory caches, active listeners, and localStorage keys (`flowfi_transactions`, `flowfi_session`, `flowfi_streak_{uid}`).

---

## 3. Transaction Data Flow & Firestore Architecture

- **Single Firestore Instance**: Initialized once in `src/lib/firebase.ts` with `persistentLocalCache` (IndexedDB).
- **Ownership Model**:
  - Profiles: `/users/{userId}` (document ID equals `auth.uid`).
  - Transactions: `/transactions/{transactionId}` (top-level collection with `userId` ownership field).
- **Subscription Lifecycle**: `TransactionContext.tsx` maintains a single active `onSnapshot()` listener scoped strictly by `where("userId", "==", activeUid)`.
  - When the user signs out or switches accounts, the listener is immediately detached (`unsubscribe()`), and state is cleared before attaching a new listener.
- **Idempotent Writes**: All transaction creations assign client-side UUIDs or enforce `id`, preventing duplicate submissions on transient network retries.
- **Scalable Account Deletion**: Transaction records are queried in bounded batches (`limit(400)`) and deleted iteratively using `writeBatch()`, preventing out-of-memory errors on large collections.

---

## 4. Financial Calculation Engine (`src/lib/financial.ts`)

- **Integer Paise Precision**: All currency addition, subtraction, and aggregations convert Rupees to integer minor units (Paise: $1\text{ INR} = 100\text{ paise}$) via `toPaise()` before computing, then return Rupees via `toRupees()`. This prevents IEEE-754 floating-point errors (e.g., $0.1 + 0.2 = 0.30000000000000004$).
- **Signed Deficit Accuracy**: `calculateSavingsRate()` computes true signed negative percentages when expenses exceed income (e.g., earning ₹20,000 and spending ₹30,000 reports $-50\%$, not $0\%$).
- **Indian Number Grouping**: `formatCurrency()` formats amounts according to the Indian numbering system (e.g. `₹1,50,000` and `₹1,00,00,000` for 1 Crore).

---

## 5. Error Handling Architecture (`src/lib/errorHandler.ts`)

- **Normalized Categorization**: Maps raw Firebase, network, and validation errors into user-friendly diagnostic objects (`AppErrorDetails`).
- **Safe Logging**: `logError()` runs `sanitizeContext()` to scrub passwords, tokens, API keys, and sensitive financial identifiers before logging.
- **Transient-Only Retries**: `withRetry()` uses bounded exponential backoff (2 attempts) strictly for transient network errors (`unavailable`, `deadline-exceeded`). Non-transient errors (`permission-denied`, validation errors) are never retried.
- **Standardized UI Banners**: `ErrorRetryBanner` provides accessible error feedback with an immediate retry callback across pages.

---

## 6. Testing & Emulator Workflow

### 6.1 Unit & Integration Tests (Vitest)
Executes all unit tests in jsdom environment:
```bash
npx vitest run --exclude "src/test/emulator-rules.test.ts"
```

### 6.2 Real Firestore Security Rules Verification (Firestore Emulator)
Executes authorization tests against the real Firebase Firestore Emulator Suite running locally:
```bash
npm run test:rules
```
*Note*: This command invokes `firebase emulators:exec --only firestore "vitest run src/test/emulator-rules.test.ts"`, which boots the emulator on port 8080, runs the 20 authorization test scenarios with `@firebase/rules-unit-testing`, and shuts down the emulator automatically.

### 6.3 Code Quality & Build Checks
```bash
npm run lint         # ESLint validation
npx tsc --noEmit     # TypeScript typechecking
npm run build        # Production bundle build
```

---

## 7. Important Development Conventions

1. **Never Store Credentials Client-Side**: Never store passwords, password hashes, or security tokens in `localStorage`, `sessionStorage`, or cookies.
2. **Import Categories from `src/lib/categories.ts`**: Do not declare category emojis or Tailwind CSS badge classes inside database layers.
3. **Use `validateTransactionAmount`**: Validate all user-entered monetary amounts using `src/lib/validation.ts` to enforce positive values and the ₹100 Crore ceiling.
4. **Use Integer Paise Arithmetic**: Never perform direct floating-point addition/subtraction on monetary values. Always use the helper functions in `src/lib/financial.ts`.
5. **Always Scope Firestore Queries**: Always query Firestore with `where("userId", "==", user.uid)` to comply with Firestore Security Rules.

---

## 8. Product User Journeys & End-to-End Workflows

- **Transaction Creation & Backdating**: Users can record income and expenses with explicit dates, amount validation, and category selection.
- **Transaction Editing & Lifecycle**: In-place modification of transaction amount, category, description, and date with instant reactive recalculation of balance, budget usage, and category breakdowns.
- **Data Portability & Backup**: Full transaction history export in RFC 4180 CSV format with formula injection protection (`'`, `=`, `+`, `-`, `@`), accessible from both History (`Transactions.tsx`) and Privacy Settings (`Profile.tsx`).
- **Financial Planning**: Continuous budget tracking against monthly spending limits and progress tracking towards named savings goals.
- **Analytics & Visualizations**: Reactive monthly cashflow comparison and category breakdown charts rendered via Recharts with paise-precision arithmetic.

---

## 9. Scalability, Firestore Pagination & Large-Dataset Architecture

FlowFi employs a deliberate hybrid data architecture balancing real-time financial accuracy against bounded client memory footprint and network transfer:

### 9.1 Data Retrieval Strategy
- **Global Financial Aggregations (`TransactionContext.tsx`)**:
  - `Dashboard.tsx` and `Analytics.tsx` require 100% mathematical accuracy across user lifetime cashflow, monthly trends, savings rate, and category distributions.
  - To prevent partial-page financial distortions (e.g. calculating total lifetime wealth from only the latest 20 transactions), `TransactionContext` maintains real-time synchronization for personal finance datasets (<10,000 transactions).
- **Dedicated List View (`Transactions.tsx` via `usePaginatedTransactions`)**:
  - The transaction history page uses genuine server-side Firestore cursor-based pagination (`getPaginatedTransactions`).
  - Retrieves bounded pages (`pageSize = 20`) ordered descending by transaction date (`orderBy("date", "desc")`).
  - Appending additional pages advances the query using the last document snapshot cursor (`startAfter(lastDoc)`).
  - Fetches `pageSize + 1` records behind the scenes to accurately determine `hasMore` without an unnecessary empty roundtrip.

### 9.2 Cursor Lifecycle & Query Mechanics
- **Snapshot Cursors**: Pagination utilizes Firestore `DocumentSnapshot` references rather than numerical offsets (`offset()`). In Firestore, document snapshot cursors provide $O(1)$ cursor advancement and implicitly use `__name__` (document ID) as a tie-breaker when multiple records share identical timestamps.
- **Deduplication Guard**: When subsequent pages are merged into client state, incoming records are checked against existing IDs via `Set(prev.map(t => t.id))` ensuring zero duplicate records even if transactions are inserted during active browsing.
- **Filter Reset**: Changing the type filter (`all` ↔ `income` ↔ `expense`) immediately resets the cursor (`lastDoc = null`), purges the previous page slice, and issues a fresh bounded query scoped to the new filter condition.
- **Session Purge**: On logout or user account switch, all paginated records, cursor snapshots, loading states, and active request tokens are purged synchronously, preventing data leakage across user sessions.

### 9.3 Firestore Index Dependencies (`firestore.indexes.json`)
The application defines and relies upon three composite indexes in `firestore.indexes.json`:
1. `transactions` (`userId` ASC, `date` DESC): Powers unfiltered pagination (`all`), recent transaction retrieval, and date-range queries.
2. `transactions` (`userId` ASC, `type` ASC, `date` DESC): Powers server-paginated income and expense filtered views.
3. `transactions` (`userId` ASC, `category` ASC, `date` DESC): Powers category-specific historical filtering.

### 9.4 Client vs. Server Processing Distinction
| Feature | Server-Side (Firestore) | Client-Side (React/Memory) |
|---|---|---|
| **Transaction History Paging** | Bounded query (`limit(21)`), `orderBy("date", "desc")`, `startAfter(lastDoc)` | Deduplication, date grouping (`toLocaleDateString`), local optimistic delete/edit/restore |
| **Type Filtering** | Firestore query constraint `where("type", "==", typeFilter)` | Instant filter tab UI state toggle & cursor reset |
| **Search Queries** | N/A (Firestore lacks arbitrary substring search) | Real-time substring filter on loaded transaction set |
| **Dashboard Metrics** | Scoped user document query | Paise-precision totals, savings rates, financial mood, budget usage |
| **Account Cleanup** | Iterative batch deletion loop (`where("userId", "==", uid)`, `limit(400)`) | Batch commit progress tracking and error rollback defense |

### 9.5 Large Dataset Scalability Limitations & Future Recommendations
- **Client In-Memory Aggregations**: Currently, lifetime balances and rolling monthly summaries are computed in the browser. For extreme transaction volumes (>50,000 transactions per user), downloading historical collections into browser memory increases mobile network transfer and startup latency.
- **Recommended Backend Aggregation Strategy**:
  1. *Firestore Distributed Counters or Cloud Functions*: Implement an atomic trigger (`onDocumentCreated`, `onDocumentDeleted`) updating pre-computed monthly and lifetime balances on `/users/{userId}/aggregates/summary`.
  2. *Firestore Server Aggregations*: Utilize Firestore `count()` and `sum()` aggregation queries to compute totals directly on Google Cloud infrastructure without transferring underlying document payloads.

---

## 10. Bounded Real-Time Synchronization & Maintained Aggregate Architecture (Correction 15)

### 10.1 Architecture Overview
To solve the unbounded memory and bandwidth scaling bottleneck identified in Correction 14, FlowFi decouples real-time recency from lifetime financial aggregation:

```mermaid
flowchart TD
    subgraph Client Application
        TC[TransactionContext]
        D[Dashboard.tsx]
        A[Analytics.tsx]
        T[Transactions.tsx]
        P[Profile.tsx]
    end

    subgraph Cloud Firestore
        BQuery[transactions query<br/>where userId == uid<br/>orderBy date desc, limit 50]
        CursorQuery[transactions query<br/>startAfter lastDoc, limit 20]
        AggDoc[users/uid/aggregates/summary<br/>Maintained Aggregate Document]
        FullFetch[transactions full query<br/>On-Demand CSV Export]
    end

    TC -- onSnapshot (Bounded) --> BQuery
    TC -- onSnapshot (O1 Transfer) --> AggDoc
    T -- Paginated Cursor --> CursorQuery
    P -- One-time On-Demand --> FullFetch

    TC -->|recent transactions| D
    TC -->|lifetime & monthly aggregates| D
    TC -->|lifetime & monthly aggregates| A
```

### 10.2 Bounded Real-Time Retrieval
- **50-Item Recency Limit**: `TransactionContext` replaces the previous unbounded collection listener with a bounded query:
  ```typescript
  query(
    collection(db, "transactions"),
    where("userId", "==", activeUid),
    orderBy("date", "desc"),
    limit(50)
  )
  ```
  For an account with 5,000 transactions, initial document transfer drops from 5,000 documents down to 51 (99% reduction in bandwidth and memory consumption).
- **Sub-Collection Cursor Separation**: Deep historical browsing is fully delegated to `usePaginatedTransactions` on the Transactions page, using snapshot cursors (`startAfter(lastDoc)`).
- **On-Demand Export Fetch**: Backup exports in `Profile.tsx` issue a one-time bounded request (`getTransactions(user.uid)`) only when the user explicitly triggers a CSV download, keeping the long-lived application listener strictly bounded.

### 10.3 Maintained User Aggregate Document (`/users/{userId}/aggregates/summary`)
- **Schema & Data Model**:
  ```typescript
  export interface UserFinancialSummary {
    totalIncome: number;      // Lifetime income in integer paise
    totalExpenses: number;    // Lifetime expenses in integer paise
    balance: number;          // totalIncome - totalExpenses
    transactionCount: number; // Total number of transactions
    monthlyAggregates: Record<string, { income: number; expenses: number; net: number }>; // Keyed by YYYY-MM
    categoryTotals: Record<string, number>; // Keyed by category name in integer paise
    updatedAt: string;        // ISO timestamp
  }
  ```
- **Lifecycle & Synchronization**:
  - `TransactionContext` maintains an active `onSnapshot` listener on `/users/{userId}/aggregates/summary`.
  - If the document does not exist (new user or legacy account prior to Correction 15), a lazy initialization triggers `syncUserFinancialSummary(userId)`.
  - When mutations occur (`addTransaction`, `updateTransaction`, `deleteTransaction`, `restoreTransaction`), `syncUserFinancialSummary` recalculates and updates the aggregate document.
  - On account deletion (`deleteAccount`), the aggregate document is purged along with user profile and transaction collections.
- **Financial Precision**:
  - All aggregation logic in `src/lib/db.ts` uses FlowFi's integer-paise math (`src/lib/financial.ts`) to eliminate floating-point drift.
  - Signed negative deficit rates and rolling 6-month metrics are accurately computed across the user's entire transaction history without downloading individual historical transaction documents.

### 10.4 Offline Reliability & Zero-Balance Prevention
- **IndexedDB Persistence**: Both the bounded transaction query and the aggregate document snapshot benefit from Firestore offline persistence.
- **Graceful Fallback**: If network fails before an initial aggregate document sync completes, `Dashboard.tsx` and `Analytics.tsx` fall back gracefully to deriving statistics from available recent transactions, preventing misleading zero-balance displays.

### 10.5 Security & Isolation Rules
- Stored as a subcollection under `/users/{userId}/aggregates/summary`.
- Inherits the user ownership isolation rule in `firestore.rules`:
  ```firestore
  match /{subcollection}/{docId=**} {
    allow read, write: if isOwner(userId);
  }
  ```
- Cross-account access is strictly forbidden by Firestore rules and verified via real Firebase Emulator integration tests (`Cases 21 & 22` in `emulator-rules.test.ts`).

---

## 11. Aggregate Synchronization Integrity, Concurrency & Idempotency Architecture (Correction 16)

### 11.1 Concurrency Guarantees & Coalescing Queue
To prevent race conditions when multiple transactions are created, edited, or deleted in rapid succession, FlowFi implements an in-flight coalescing synchronization queue in `src/lib/db.ts`:

- **Coalescing Synchronization Coordinator**:
  - `activeSyncPromises`: Map keyed by `userId` tracking active Firestore recomputation promises.
  - `pendingSyncScheduled`: Flag indicating whether mutations occurred while a synchronization was in-flight.
  - If three mutations fire simultaneously, they do not trigger 3 competing Firestore queries. Instead, the first query executes, subsequent callers await its completion, and exactly one coalesced follow-up sync runs to capture all interleaved mutations.
- **Monotonic Version Counter**:
  - Every update increments `summary.version` monotonically.
  - Ensures client and Firestore listeners can verify monotonic state advancement and detect stale snapshots.

### 11.2 Mutation Idempotency & Integrity
- **Deterministic Recomputation**: All financial totals, balances, category allocations, and monthly cashflows are derived deterministically from the user's transaction records with integer-paise math.
- **Cross-Month Date Transitions**: When a transaction's date is moved from one month to another (e.g. October to November), `monthlyAggregates` accurately decrements the source month and increments the destination month without mathematical drift.
- **Income/Expense Type Toggles**: Toggling a transaction between income and expense recalculates both `totalIncome` and `totalExpenses` without leaving phantom amounts in either bucket.
- **Undo / Restoration**: Restoring a deleted transaction re-inserts the original ID and triggers a deterministic sync, guaranteeing that the record contributes exactly once.

### 11.3 Offline Consistency & Incomplete Cache Protection
- **Incomplete Offline Cache Guard**:
  - In Firestore, `getDocs()` in offline mode only returns documents present in the local IndexedDB cache (e.g. 50 recent records).
  - If a user with 5,000 transactions is offline and triggers a full recomputation, blindly summing the 50 cached documents would corrupt the user's lifetime wealth.
  - FlowFi checks `snapshot.metadata.fromCache`. If `fromCache` is true and `snapshot.docs.length < existingSummary.transactionCount`, the recomputation is safely aborted, preserving the server summary and marking local state with `isPartial: true`.
- **Incremental Offline Deltas (`applyOfflineAggregateDelta`)**:
  - For offline transaction mutations, FlowFi applies mathematical deltas directly to the cached `UserFinancialSummary` in memory.
  - Balances, monthly buckets, and category totals update immediately in the UI.
- **Automatic Online Reconciliation**:
  - When the browser regains connectivity (`window.addEventListener("online")`), pending sync operations trigger automatically, re-establishing server-confirmed consistency.
  - `Dashboard` and `Analytics` display non-intrusive status pills (`Syncing...`, `Offline (Pending Sync)`) when aggregates are not yet confirmed by the server.

### 11.4 Reconciliation Engine (`reconcileUserFinancialSummary`)
- **Discrepancy Detection**: FlowFi provides an on-demand audit and repair utility that compares the stored aggregate summary against all underlying transactions in Firestore:
  1. Detects missing summary documents.
  2. Detects `transactionCount` mismatches.
  3. Detects `totalIncome`, `totalExpenses`, and `balance` drift.
  4. Detects month-by-month and category-by-category discrepancies.
- **Automatic Repair**: If any discrepancy is detected, or when forced by the user (`forceRebuild: true`), a corrected summary is written to `/users/{userId}/aggregates/summary` with `reconciledAt` timestamp.
- **User-Facing UI Integration**: Available in `Profile.tsx` under "Account Data & Privacy" as "Reconcile Financial Summary".

### 11.5 Document Size & 1 MiB Scalability Analysis
FlowFi audited the stored summary document against Cloud Firestore's 1 MiB (1,048,576 bytes) document size limit:
- **Base Fields**: `userId`, `totalIncome`, `totalExpenses`, `balance`, `transactionCount`, `updatedAt`, `version` = ~100 bytes.
- **Monthly Aggregates**: Each entry `"YYYY-MM": { "income": N, "expense": N }` consumes ~45 bytes.
  - 10 years (120 months): ~5.4 KB.
  - 50 years (600 months): ~27.0 KB.
  - 100 years (1,200 months): ~54.0 KB.
- **Category Totals**: 50 categories consume ~1.5 KB.
- **Total Projected Size**: After 100 years of daily usage, the aggregate document reaches ~60 KB, which is **<5.8% of the 1 MiB limit**.
- **Conclusion**: Splitting the summary into multiple sub-documents is unnecessary and would introduce distributed transaction overhead and consistency risks. The single-document model is optimal.

### 11.6 Enterprise Backend Recommendations
For enterprise multi-device deployments with high concurrent write throughput (>1 write/second per user):
1. **Cloud Functions Event Triggers**: Deploy a Google Cloud Function (`onDocumentWritten("transactions/{txnId}")`) to maintain the aggregate document server-side, eliminating client compute overhead.
2. **Distributed Counters**: If write rates exceed Firestore's 1 write/second per document limit, implement distributed shard counters for aggregate totals.

---

## 12. Transaction History Visibility, Query Consistency & Retrieval Lifecycle

FlowFi implements a multi-tiered transaction visibility and retrieval architecture that ensures every persisted transaction is discoverable in the transaction history while preserving bounded network transfer and memory efficiency:

### 12.1 Real-Time Creation Timestamping (`constructTransactionDate`)
- **Root Cause of Prior Inversion**: When a date input defaults to `YYYY-MM-DD` (e.g. `2026-11-28`), constructing `new Date(date).toISOString()` yields UTC midnight (`2026-11-28T00:00:00.000Z`). In Firestore queries ordered by `orderBy("date", "desc")`, transactions created during the day sorted *behind* transactions created earlier with non-midnight timestamps.
- **Accurate Timestamp Strategy**:
  - If the transaction is created for the current day, `constructTransactionDate` preserves the exact current millisecond timestamp (`new Date().toISOString()`), ensuring it immediately sorts to the top of the history list.
  - If a historical date is selected, it sets midday (12:00:00 local time) to prevent timezone shifts across international borders.

### 12.2 Multi-Tier Retrieval & Fallback Cache Merging (`usePaginatedTransactions`)
- **Initial Render Resilience**: On mount, `usePaginatedTransactions` initializes state immediately with matching records from `fallbackTransactions` (supplied by `TransactionContext`'s bounded real-time listener). This prevents white-screen flickers and ensures instantaneous UI readiness.
- **Real-Time Listener Integration**: A dedicated effect tracks known transaction IDs. When a new transaction arrives via `onSnapshot` (including local latency-compensated writes), it is immediately merged into the paginated list and sorted in descending chronological order without requiring a full page reload or network query.
- **Query Fallback Merging**: When `getPaginatedTransactions` executes, any recently added transactions from the real-time cache that have not yet been indexed by the backend server query are merged into the top of the list with ID deduplication.
- **Cursor Pagination Beyond 50 Records**: FlowFi guarantees that every transaction is discoverable:
  - Users discover subsequent pages using Firestore `startAfter(lastDoc)` cursors via `loadMore()`.
  - Transactions beyond the latest 50 records are queried on-demand in bounded 20-item pages, maintaining low memory consumption and bounded bandwidth usage.

### 12.3 Robust Date Parsing & Period Reporting (`src/lib/financial.ts`)
- **Explicit Invalid Date Detection**: `parseTransactionDate` returns `new Date(NaN)` on missing, null, or corrupted dates instead of silently substituting today's date.
- **Clean Grouping & Filtering**: Transactions with invalid dates are grouped under `"Other"` in the UI and excluded from monthly/yearly totals (`filterTransactionsByMonth`, `filterTransactionsByYear`), preventing historical corruptions from polluting current period totals.

### 12.4 Immediate Account Boundary Isolation
- **Session Purge**: On sign-out or account switch, `usePaginatedTransactions` immediately purges all transaction records, resets `lastDocRef.current` cursor to `null`, and clears all tracking sets, ensuring absolute data isolation between different authenticated sessions.

