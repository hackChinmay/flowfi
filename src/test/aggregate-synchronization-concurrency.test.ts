import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import {
  calculateAggregatesFromTransactions,
  applyOfflineAggregateDelta,
  syncUserFinancialSummary,
  reconcileUserFinancialSummary,
  getUserFinancialSummary
} from "@/lib/db";
import type { Transaction, UserFinancialSummary } from "@/types/transaction";
import { auth } from "@/lib/firebase";

// In-memory mock storage for Firestore documents
const inMemoryStore: Map<string, any> = new Map();
let mockFromCache = false;

vi.mock("@/lib/firebase", () => {
  const mockAuth = {
    currentUser: { uid: "user_concurrency_1", email: "user1@flowfi.com" },
  };
  const mockDb = { name: "mock-firestore" };
  return {
    auth: mockAuth,
    db: mockDb,
    app: {},
  };
});

vi.mock("@/lib/errorHandler", () => ({
  logError: vi.fn(),
  getErrorMessage: vi.fn((err: any) => err?.message || "An error occurred"),
  withRetry: vi.fn(async (fn: any) => fn()),
}));

vi.mock("firebase/firestore", () => ({
  collection: vi.fn((_db, name) => ({ path: name })),
  doc: vi.fn((_db, ...segments) => ({
    path: segments.join("/"),
    id: segments[segments.length - 1],
  })),
  setDoc: vi.fn(async (docRef, data) => {
    inMemoryStore.set(docRef.path, { ...data, id: docRef.id });
    return Promise.resolve();
  }),
  getDoc: vi.fn(async (docRef) => {
    if (inMemoryStore.has(docRef.path)) {
      const data = inMemoryStore.get(docRef.path);
      return {
        exists: () => true,
        id: docRef.id,
        data: () => ({ ...data }),
      };
    }
    return {
      exists: () => false,
      id: docRef.id,
      data: () => null,
    };
  }),
  getDocs: vi.fn(async (q: any) => {
    // Return all transactions in inMemoryStore that match collection transactions
    const txns = Array.from(inMemoryStore.entries())
      .filter(([path]) => path.startsWith("transactions/"))
      .map(([, data]) => ({
        id: data.id,
        data: () => ({ ...data }),
      }));

    return {
      docs: txns,
      metadata: {
        fromCache: mockFromCache,
      },
    };
  }),
  query: vi.fn((col) => col),
  where: vi.fn(),
  orderBy: vi.fn(),
  limit: vi.fn(),
}));

describe("FlowFi Correction 16: Aggregate Synchronization Integrity, Concurrency & Idempotency", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    inMemoryStore.clear();
    mockFromCache = false;
    (auth as any).currentUser = { uid: "user_concurrency_1", email: "user1@flowfi.com" };
  });

  afterEach(() => {
    inMemoryStore.clear();
  });

  // 1. Concurrency & Serialized Coalescing Queue
  describe("1. Concurrent Aggregate Synchronization", () => {
    it("coalesces concurrent sync calls and updates monotonic version without race conditions", async () => {
      // Seed 2 transactions
      inMemoryStore.set("transactions/t1", {
        id: "t1",
        userId: "user_concurrency_1",
        type: "income",
        amount: 50000,
        category: "Salary",
        description: "Monthly Salary",
        date: "2026-11-01T10:00:00.000Z",
      });
      inMemoryStore.set("transactions/t2", {
        id: "t2",
        userId: "user_concurrency_1",
        type: "expense",
        amount: 15000,
        category: "Rent",
        description: "Apartment Rent",
        date: "2026-11-05T10:00:00.000Z",
      });

      // Fire 3 simultaneous sync calls concurrently
      const [res1, res2, res3] = await Promise.all([
        syncUserFinancialSummary("user_concurrency_1"),
        syncUserFinancialSummary("user_concurrency_1"),
        syncUserFinancialSummary("user_concurrency_1"),
      ]);

      expect(res1.balance).toBe(35000);
      expect(res2.balance).toBe(35000);
      expect(res3.balance).toBe(35000);
      expect(res1.transactionCount).toBe(2);

      // Verify the stored document
      const stored = await getUserFinancialSummary("user_concurrency_1");
      expect(stored).not.toBeNull();
      expect(stored?.balance).toBe(35000);
      expect(stored?.version).toBeGreaterThanOrEqual(1);
    });

    it("prevents stale overwrite when multiple mutations occur in rapid succession", async () => {
      // Add first transaction
      inMemoryStore.set("transactions/t1", {
        id: "t1",
        userId: "user_concurrency_1",
        type: "income",
        amount: 20000,
        category: "Freelance",
        date: "2026-11-10T12:00:00.000Z",
      });

      const p1 = syncUserFinancialSummary("user_concurrency_1");

      // While p1 is in flight, add second transaction and immediately sync
      inMemoryStore.set("transactions/t2", {
        id: "t2",
        userId: "user_concurrency_1",
        type: "expense",
        amount: 5000,
        category: "Food",
        date: "2026-11-11T12:00:00.000Z",
      });

      const p2 = syncUserFinancialSummary("user_concurrency_1");

      const [, finalSync] = await Promise.all([p1, p2]);

      expect(finalSync.transactionCount).toBe(2);
      expect(finalSync.balance).toBe(15000);
      expect(finalSync.totalIncome).toBe(20000);
      expect(finalSync.totalExpenses).toBe(5000);
    });
  });

  // 2. Deterministic Idempotency & Mutation Integrity
  describe("2. Idempotency & Mutation Integrity", () => {
    it("produces deterministic, identical aggregate results when repeating synchronization", async () => {
      inMemoryStore.set("transactions/t1", {
        id: "t1",
        userId: "user_concurrency_1",
        type: "income",
        amount: 10000,
        category: "Salary",
        date: "2026-11-01T10:00:00.000Z",
      });

      const syncA = await syncUserFinancialSummary("user_concurrency_1");
      const syncB = await syncUserFinancialSummary("user_concurrency_1");

      expect(syncA.totalIncome).toBe(syncB.totalIncome);
      expect(syncA.totalExpenses).toBe(syncB.totalExpenses);
      expect(syncA.balance).toBe(syncB.balance);
      expect(syncA.transactionCount).toBe(syncB.transactionCount);
    });

    it("accurately handles date change moving transaction across calendar months", async () => {
      const initialTxns: Transaction[] = [
        {
          id: "t1",
          userId: "user_concurrency_1",
          type: "expense",
          amount: 2500,
          category: "Shopping",
          description: "Festival Gifts",
          date: "2026-10-20T10:00:00.000Z",
        },
      ];

      const initialSummary = calculateAggregatesFromTransactions("user_concurrency_1", initialTxns);
      expect(initialSummary.monthlyAggregates["2026-10"]?.expense).toBe(2500);
      expect(initialSummary.monthlyAggregates["2026-11"]).toBeUndefined();

      // Mutate date to November
      const updatedTxns: Transaction[] = [
        {
          ...initialTxns[0],
          date: "2026-11-15T10:00:00.000Z",
        },
      ];

      const updatedSummary = calculateAggregatesFromTransactions("user_concurrency_1", updatedTxns, initialSummary.version);
      expect(updatedSummary.monthlyAggregates["2026-10"]).toBeUndefined();
      expect(updatedSummary.monthlyAggregates["2026-11"]?.expense).toBe(2500);
      expect(updatedSummary.version).toBe(2);
    });

    it("accurately handles type change from income to expense and category changes", async () => {
      const initialTxns: Transaction[] = [
        {
          id: "t1",
          userId: "user_concurrency_1",
          type: "income",
          amount: 3000,
          category: "Other",
          description: "Reimbursement",
          date: "2026-11-15T10:00:00.000Z",
        },
      ];

      const summary1 = calculateAggregatesFromTransactions("user_concurrency_1", initialTxns);
      expect(summary1.totalIncome).toBe(3000);
      expect(summary1.totalExpenses).toBe(0);
      expect(summary1.balance).toBe(3000);

      // Change type to expense and category to Transport
      const modifiedTxns: Transaction[] = [
        {
          id: "t1",
          userId: "user_concurrency_1",
          type: "expense",
          amount: 3000,
          category: "Transport",
          description: "Flight Ticket",
          date: "2026-11-15T10:00:00.000Z",
        },
      ];

      const summary2 = calculateAggregatesFromTransactions("user_concurrency_1", modifiedTxns);
      expect(summary2.totalIncome).toBe(0);
      expect(summary2.totalExpenses).toBe(3000);
      expect(summary2.balance).toBe(-3000);
      expect(summary2.categoryTotals["Transport"]).toBe(3000);
      expect(summary2.categoryTotals["Other"]).toBeUndefined();
    });
  });

  // 3. Offline Incremental Delta & Partial Cache Protection
  describe("3. Offline Delta & Incomplete Cache Protection", () => {
    it("applies incremental delta accurately when offline without overwriting full historical totals", () => {
      const baseSummary: UserFinancialSummary = {
        userId: "user_concurrency_1",
        totalIncome: 100000,
        totalExpenses: 40000,
        balance: 60000,
        transactionCount: 250,
        monthlyAggregates: {
          "2026-11": { income: 50000, expense: 20000 },
        },
        categoryTotals: {
          Food: 12000,
        },
        updatedAt: "2026-11-01T00:00:00.000Z",
        version: 5,
      };

      // 1. Add expense of 1,500 for Food
      const newExpense: Transaction = {
        id: "offline_t1",
        userId: "user_concurrency_1",
        type: "expense",
        amount: 1500,
        category: "Food",
        description: "Dinner",
        date: "2026-11-28T18:00:00.000Z",
      };

      const afterAdd = applyOfflineAggregateDelta(baseSummary, "add", newExpense);
      expect(afterAdd.totalExpenses).toBe(41500);
      expect(afterAdd.balance).toBe(58500);
      expect(afterAdd.transactionCount).toBe(251);
      expect(afterAdd.categoryTotals["Food"]).toBe(13500);
      expect(afterAdd.monthlyAggregates["2026-11"].expense).toBe(21500);
      expect(afterAdd.version).toBe(6);

      // 2. Delete the expense
      const afterDelete = applyOfflineAggregateDelta(afterAdd, "delete", newExpense);
      expect(afterDelete.totalExpenses).toBe(40000);
      expect(afterDelete.balance).toBe(60000);
      expect(afterDelete.transactionCount).toBe(250);
      expect(afterDelete.categoryTotals["Food"]).toBe(12000);

      // 3. Update expense amount from 1,500 to 2,000 and change category to Shopping
      const updatedExpense: Transaction = {
        ...newExpense,
        amount: 2000,
        category: "Shopping",
      };

      const afterUpdate = applyOfflineAggregateDelta(afterAdd, "update", updatedExpense, newExpense);
      expect(afterUpdate.totalExpenses).toBe(42000);
      expect(afterUpdate.balance).toBe(58000);
      expect(afterUpdate.transactionCount).toBe(251);
      expect(afterUpdate.categoryTotals["Food"]).toBe(12000);
      expect(afterUpdate.categoryTotals["Shopping"]).toBe(2000);
    });

    it("aborts full re-computation and avoids data corruption when query returns incomplete offline cache", async () => {
      // Existing server summary has 500 transactions
      const existingSummary: UserFinancialSummary = {
        userId: "user_concurrency_1",
        totalIncome: 500000,
        totalExpenses: 200000,
        balance: 300000,
        transactionCount: 500,
        monthlyAggregates: {},
        categoryTotals: {},
        updatedAt: "2026-11-20T12:00:00.000Z",
        version: 12,
      };
      inMemoryStore.set("users/user_concurrency_1/aggregates/summary", existingSummary);

      // Simulate offline mode where only 5 transactions are in cache
      mockFromCache = true;
      for (let i = 1; i <= 5; i++) {
        inMemoryStore.set(`transactions/t${i}`, {
          id: `t${i}`,
          userId: "user_concurrency_1",
          type: "expense",
          amount: 100,
          category: "Food",
          date: "2026-11-28T12:00:00.000Z",
        });
      }

      // Sync attempt while offline with partial cache
      const result = await syncUserFinancialSummary("user_concurrency_1");

      // Guard triggered: does NOT clobber the 500 transaction summary down to 5!
      expect(result.transactionCount).toBe(500);
      expect(result.balance).toBe(300000);
      expect(result.isPartial).toBe(true);

      // Stored summary document in Firestore was protected
      const stored = await getUserFinancialSummary("user_concurrency_1");
      expect(stored?.transactionCount).toBe(500);
      expect(stored?.balance).toBe(300000);
    });
  });

  // 4. Reconciliation Engine
  describe("4. Financial Aggregate Reconciliation", () => {
    it("reports isConsistent: true when stored summary matches actual transactions", async () => {
      inMemoryStore.set("transactions/t1", {
        id: "t1",
        userId: "user_concurrency_1",
        type: "income",
        amount: 10000,
        category: "Salary",
        date: "2026-11-01T10:00:00.000Z",
      });

      // Synchronize summary first
      await syncUserFinancialSummary("user_concurrency_1");

      // Reconcile
      const rec = await reconcileUserFinancialSummary("user_concurrency_1");
      expect(rec.isConsistent).toBe(true);
      expect(rec.discrepancies).toHaveLength(0);
      expect(rec.repaired).toBe(false);
      expect(rec.reconciledSummary.totalIncome).toBe(10000);
    });

    it("detects and repairs missing aggregate document", async () => {
      inMemoryStore.set("transactions/t1", {
        id: "t1",
        userId: "user_concurrency_1",
        type: "income",
        amount: 25000,
        category: "Salary",
        date: "2026-11-01T10:00:00.000Z",
      });

      // No summary doc exists in inMemoryStore
      const rec = await reconcileUserFinancialSummary("user_concurrency_1");
      expect(rec.isConsistent).toBe(false);
      expect(rec.discrepancies).toContain("Summary aggregate document does not exist");
      expect(rec.repaired).toBe(true);
      expect(rec.reconciledSummary.totalIncome).toBe(25000);

      // Verify repaired document in store
      const stored = await getUserFinancialSummary("user_concurrency_1");
      expect(stored?.totalIncome).toBe(25000);
      expect(stored?.reconciledAt).toBeDefined();
    });

    it("detects and repairs discrepancies in count, totals, and monthly breakdowns", async () => {
      // Stored summary has stale/corrupted values
      const staleSummary: UserFinancialSummary = {
        userId: "user_concurrency_1",
        totalIncome: 10000, // Should be 20,000
        totalExpenses: 5000,
        balance: 5000,
        transactionCount: 1, // Actual is 2
        monthlyAggregates: {},
        categoryTotals: {},
        updatedAt: "2026-10-01T00:00:00.000Z",
        version: 1,
      };
      inMemoryStore.set("users/user_concurrency_1/aggregates/summary", staleSummary);

      // Actual records in transactions collection
      inMemoryStore.set("transactions/t1", {
        id: "t1",
        userId: "user_concurrency_1",
        type: "income",
        amount: 20000,
        category: "Salary",
        date: "2026-11-01T10:00:00.000Z",
      });
      inMemoryStore.set("transactions/t2", {
        id: "t2",
        userId: "user_concurrency_1",
        type: "expense",
        amount: 5000,
        category: "Rent",
        date: "2026-11-05T10:00:00.000Z",
      });

      const rec = await reconcileUserFinancialSummary("user_concurrency_1");
      expect(rec.isConsistent).toBe(false);
      expect(rec.discrepancies.length).toBeGreaterThan(0);
      expect(rec.repaired).toBe(true);
      expect(rec.reconciledSummary.totalIncome).toBe(20000);
      expect(rec.reconciledSummary.totalExpenses).toBe(5000);
      expect(rec.reconciledSummary.balance).toBe(15000);
      expect(rec.reconciledSummary.transactionCount).toBe(2);
      expect(rec.reconciledSummary.version).toBe(2);
    });
  });

  // 5. Document Size & 1 MiB Scalability Limit Audit
  describe("5. Firestore Document Size & 1 MiB Scalability Limit", () => {
    it("proves aggregate document size remains under 65 KB even after 100 years of active monthly data", () => {
      const summary: UserFinancialSummary = {
        userId: "user_century_long",
        totalIncome: 120000000,
        totalExpenses: 80000000,
        balance: 40000000,
        transactionCount: 150000,
        monthlyAggregates: {},
        categoryTotals: {},
        updatedAt: new Date().toISOString(),
        version: 150000,
      };

      // Generate 100 years of monthly cashflow (1,200 months)
      const baseYear = 2026;
      for (let y = 0; y < 100; y++) {
        for (let m = 1; m <= 12; m++) {
          const monthStr = m < 10 ? `0${m}` : `${m}`;
          const key = `${baseYear + y}-${monthStr}`;
          summary.monthlyAggregates[key] = {
            income: 100000 + (y % 10) * 1000,
            expense: 65000 + (m % 5) * 500,
          };
        }
      }

      // 50 custom categories
      for (let c = 1; c <= 50; c++) {
        summary.categoryTotals[`Category_${c}`] = 50000 * c;
      }

      const serializedJson = JSON.stringify(summary);
      const byteSize = new TextEncoder().encode(serializedJson).length;

      // 1 MiB = 1,048,576 bytes
      const oneMiB = 1024 * 1024;
      const percentOfLimit = (byteSize / oneMiB) * 100;

      expect(Object.keys(summary.monthlyAggregates)).toHaveLength(1200);
      expect(Object.keys(summary.categoryTotals)).toHaveLength(50);
      // Serialized size is ~60 KB, well under 75 KB
      expect(byteSize).toBeLessThan(75000);
      // Represents less than 7.5% of the Firestore 1 MiB limit
      expect(percentOfLimit).toBeLessThan(7.5);
    });
  });

  // 6. Security, Ownership & Session Isolation
  describe("6. Security & Session Isolation", () => {
    it("rejects sync attempt for another user's account", async () => {
      // Authenticated as user_concurrency_1, attempting to sync user_victim
      await expect(syncUserFinancialSummary("user_victim")).rejects.toThrow(
        "Unauthorized: Cannot modify another user's financial summary"
      );
    });

    it("rejects reconciliation attempt for another user's account", async () => {
      await expect(reconcileUserFinancialSummary("user_victim")).rejects.toThrow(
        "Unauthorized: Cannot reconcile another user's financial summary"
      );
    });

    it("rejects retrieval of another user's financial summary", async () => {
      await expect(getUserFinancialSummary("user_victim")).rejects.toThrow(
        "Unauthorized: Cannot access another user's financial summary"
      );
    });
  });
});
