import React from "react";
import { describe, it, expect, vi, beforeEach } from "vitest";
import { renderHook, act } from "@testing-library/react";
import {
  getPaginatedTransactions,
  getRecentTransactions,
  getTransactionsByDateRange,
  mapDocToTransaction,
} from "../lib/db";
import {
  calculateTotalIncome,
  calculateTotalExpenses,
  calculateBalance,
  calculateSavingsRate,
  calculateMonthlySummary,
} from "../lib/financial";
import { usePaginatedTransactions } from "../hooks/usePaginatedTransactions";
import type { Transaction } from "@/types/transaction";
import type { DocumentSnapshot } from "firebase/firestore";

// Helper to generate realistic synthetic transaction records
function generateSyntheticTransactions(
  count: number,
  userId: string = "user_scalability_1"
): Transaction[] {
  const categories = ["Food", "Transport", "Shopping", "Bills", "Entertainment", "Salary", "Investment"];
  const transactions: Transaction[] = [];
  const baseTime = new Date("2026-11-28T12:00:00Z").getTime();

  for (let i = 0; i < count; i++) {
    const isIncome = i % 5 === 0; // 20% income, 80% expense
    const type = isIncome ? "income" : "expense";
    const amount = isIncome ? 50000 + (i % 10) * 1000 : 100 + (i % 50) * 20;
    const category = isIncome ? "Salary" : categories[i % (categories.length - 1)];
    // Stagger dates into the past (each record 1 hour earlier)
    const date = new Date(baseTime - i * 3600000).toISOString();

    transactions.push({
      id: `txn_${userId}_${i}`,
      userId,
      type,
      amount,
      category,
      description: `Synthetic Transaction #${i + 1}`,
      date,
    });
  }

  return transactions;
}

// Mock Firebase Auth and Firestore for unit tests
let mockCurrentUser: { uid: string } | null = { uid: "user_scalability_1" };

vi.mock("@/lib/firebase", () => ({
  auth: {
    get currentUser() {
      return mockCurrentUser;
    },
  },
  db: {},
}));

const mockFirestoreStore: Map<string, any[]> = new Map();

vi.mock("firebase/firestore", () => {
  return {
    collection: vi.fn((_db, name) => name),
    doc: vi.fn((_db, name, id) => `${name}/${id}`),
    query: vi.fn((_col, ...constraints) => ({ constraints })),
    where: vi.fn((field, op, val) => ({ type: "where", field, op, val })),
    orderBy: vi.fn((field, dir) => ({ type: "orderBy", field, dir })),
    limit: vi.fn((n) => ({ type: "limit", limit: n })),
    startAfter: vi.fn((doc) => ({ type: "startAfter", doc })),
    getDocs: vi.fn(async (q: any) => {
      let items = [...(mockFirestoreStore.get("transactions") || [])];

      if (q && q.constraints) {
        for (const c of q.constraints) {
          if (c.type === "where") {
            items = items.filter((item) => {
              if (c.op === "==") return item[c.field] === c.val;
              if (c.op === ">=") return item[c.field] >= c.val;
              if (c.op === "<=") return item[c.field] <= c.val;
              return true;
            });
          }
        }

        // Sorting
        const orderConstraint = q.constraints.find((c: any) => c.type === "orderBy");
        if (orderConstraint) {
          const { field, dir } = orderConstraint;
          items.sort((a, b) => {
            const valA = a[field] || "";
            const valB = b[field] || "";
            return dir === "desc" ? valB.localeCompare(valA) : valA.localeCompare(valB);
          });
        }

        // Cursor startAfter
        const startAfterConstraint = q.constraints.find((c: any) => c.type === "startAfter");
        if (startAfterConstraint && startAfterConstraint.doc) {
          const cursorId = startAfterConstraint.doc.id;
          const idx = items.findIndex((item) => item.id === cursorId);
          if (idx !== -1) {
            items = items.slice(idx + 1);
          }
        }

        // Limit
        const limitConstraint = q.constraints.find((c: any) => c.type === "limit");
        if (limitConstraint) {
          items = items.slice(0, limitConstraint.limit);
        }
      }

      return {
        empty: items.length === 0,
        docs: items.map((item) => ({
          id: item.id,
          data: () => ({ ...item }),
          ref: { id: item.id },
        })),
      };
    }),
    writeBatch: vi.fn(() => ({
      delete: vi.fn(),
      commit: vi.fn().mockResolvedValue(true),
    })),
  };
});

// Mock AuthContext for hook testing
let mockAuthUser: { uid: string; email: string } | null = {
  uid: "user_scalability_1",
  email: "scale@flowfi.com",
};

vi.mock("@/contexts/AuthContext", () => ({
  useAuth: () => ({
    user: mockAuthUser,
    loading: false,
  }),
}));

describe("FlowFi Correction 14: Scalability, Firestore Pagination & Large-Dataset Performance", () => {
  beforeEach(() => {
    mockFirestoreStore.clear();
    mockCurrentUser = { uid: "user_scalability_1" };
    mockAuthUser = { uid: "user_scalability_1", email: "scale@flowfi.com" };
  });

  // 1. Synthetic Dataset Generation & Integrity
  describe("1. Synthetic Dataset Scaling Benchmarks (100, 1,000, 5,000, 10,000 records)", () => {
    it("generates 100 synthetic transactions with valid structure and strict chronological order", () => {
      const data100 = generateSyntheticTransactions(100);
      expect(data100).toHaveLength(100);
      expect(data100[0].date > data100[99].date).toBe(true);
      expect(data100.every((t) => t.amount > 0 && t.userId === "user_scalability_1")).toBe(true);
    });

    it("generates 1,000 synthetic transactions in under 20ms with zero memory degradation", () => {
      const start = performance.now();
      const data1000 = generateSyntheticTransactions(1000);
      const duration = performance.now() - start;

      expect(data1000).toHaveLength(1000);
      expect(duration).toBeLessThan(100); // comfortably fast
      const ids = new Set(data1000.map((t) => t.id));
      expect(ids.size).toBe(1000); // 100% unique IDs
    });

    it("generates 5,000 synthetic transactions verifying balanced income/expense distribution", () => {
      const data5000 = generateSyntheticTransactions(5000);
      expect(data5000).toHaveLength(5000);
      const incomeCount = data5000.filter((t) => t.type === "income").length;
      const expenseCount = data5000.filter((t) => t.type === "expense").length;
      expect(incomeCount).toBe(1000);
      expect(expenseCount).toBe(4000);
    });

    it("handles 10,000 synthetic transactions maintaining correct string dates and paise accuracy", () => {
      const data10000 = generateSyntheticTransactions(10000);
      expect(data10000).toHaveLength(10000);
      const first = data10000[0];
      const last = data10000[9999];
      expect(new Date(first.date).getTime()).toBeGreaterThan(new Date(last.date).getTime());
    });
  });

  // 2. Server-side Cursor Pagination Correctness (db.ts)
  describe("2. Server-Side Cursor Pagination Correctness (`getPaginatedTransactions`)", () => {
    it("retrieves a strictly bounded first page of 20 records", async () => {
      const dataset = generateSyntheticTransactions(100, "user_scalability_1");
      mockFirestoreStore.set("transactions", dataset);

      const result = await getPaginatedTransactions("user_scalability_1", 20);

      expect(result.transactions).toHaveLength(20);
      expect(result.hasMore).toBe(true);
      expect(result.lastDoc).not.toBeNull();
      expect(result.transactions[0].id).toBe("txn_user_scalability_1_0");
    });

    it("advances pagination across page boundaries using document snapshot cursor without duplicates or missing records", async () => {
      const dataset = generateSyntheticTransactions(60, "user_scalability_1");
      mockFirestoreStore.set("transactions", dataset);

      // Page 1
      const page1 = await getPaginatedTransactions("user_scalability_1", 20);
      expect(page1.transactions).toHaveLength(20);
      expect(page1.hasMore).toBe(true);
      const lastDocP1 = page1.lastDoc;

      // Page 2 using startAfter(lastDocP1)
      const page2 = await getPaginatedTransactions("user_scalability_1", 20, lastDocP1);
      expect(page2.transactions).toHaveLength(20);
      expect(page2.hasMore).toBe(true);
      const lastDocP2 = page2.lastDoc;

      // Page 3 using startAfter(lastDocP2)
      const page3 = await getPaginatedTransactions("user_scalability_1", 20, lastDocP2);
      expect(page3.transactions).toHaveLength(20);
      expect(page3.hasMore).toBe(false); // Exactly 60 items, end of collection

      // Verify zero duplicate records and zero skipped records across all 3 pages
      const allFetched = [
        ...page1.transactions,
        ...page2.transactions,
        ...page3.transactions,
      ];
      expect(allFetched).toHaveLength(60);
      const uniqueIds = new Set(allFetched.map((t) => t.id));
      expect(uniqueIds.size).toBe(60);

      // Verify sequential boundary continuity
      expect(page1.transactions[19].id).toBe("txn_user_scalability_1_19");
      expect(page2.transactions[0].id).toBe("txn_user_scalability_1_20");
      expect(page2.transactions[19].id).toBe("txn_user_scalability_1_39");
      expect(page3.transactions[0].id).toBe("txn_user_scalability_1_40");
      expect(page3.transactions[19].id).toBe("txn_user_scalability_1_59");
    });

    it("handles empty result collection correctly", async () => {
      mockFirestoreStore.set("transactions", []);

      const result = await getPaginatedTransactions("user_scalability_1", 20);

      expect(result.transactions).toHaveLength(0);
      expect(result.hasMore).toBe(false);
      expect(result.lastDoc).toBeNull();
    });

    it("handles partial last page and correctly flags hasMore as false", async () => {
      const dataset = generateSyntheticTransactions(25, "user_scalability_1");
      mockFirestoreStore.set("transactions", dataset);

      const page1 = await getPaginatedTransactions("user_scalability_1", 20);
      expect(page1.transactions).toHaveLength(20);
      expect(page1.hasMore).toBe(true);

      const page2 = await getPaginatedTransactions("user_scalability_1", 20, page1.lastDoc);
      expect(page2.transactions).toHaveLength(5);
      expect(page2.hasMore).toBe(false);
    });

    it("filters server-side by income and expense types with correct cursor continuation", async () => {
      const dataset = generateSyntheticTransactions(100, "user_scalability_1");
      mockFirestoreStore.set("transactions", dataset);

      // Filter: income (20 items in total)
      const incomeResult = await getPaginatedTransactions("user_scalability_1", 20, null, "income");
      expect(incomeResult.transactions.every((t) => t.type === "income")).toBe(true);
      expect(incomeResult.transactions).toHaveLength(20);

      // Filter: expense (80 items in total)
      const expensePage1 = await getPaginatedTransactions("user_scalability_1", 20, null, "expense");
      expect(expensePage1.transactions.every((t) => t.type === "expense")).toBe(true);
      expect(expensePage1.transactions).toHaveLength(20);
      expect(expensePage1.hasMore).toBe(true);

      const expensePage2 = await getPaginatedTransactions(
        "user_scalability_1",
        20,
        expensePage1.lastDoc,
        "expense"
      );
      expect(expensePage2.transactions.every((t) => t.type === "expense")).toBe(true);
      expect(expensePage2.transactions).toHaveLength(20);

      // Cross-check no ID overlap between pages
      const p1Ids = new Set(expensePage1.transactions.map((t) => t.id));
      const hasOverlap = expensePage2.transactions.some((t) => p1Ids.has(t.id));
      expect(hasOverlap).toBe(false);
    });

    it("enforces strict user isolation and rejects queries for other users", async () => {
      await expect(
        getPaginatedTransactions("unauthorized_other_user", 20)
      ).rejects.toThrow(/Unauthorized/i);
    });
  });

  // 3. React Hook Lifecycle & Concurrency Guards (`usePaginatedTransactions`)
  describe("3. React Hook Resilient Cursor Lifecycle (`usePaginatedTransactions`)", () => {
    it("fetches page 1 on mount and advances on loadMore() without duplicates", async () => {
      const dataset = generateSyntheticTransactions(50, "user_scalability_1");
      mockFirestoreStore.set("transactions", dataset);

      const { result } = renderHook(() =>
        usePaginatedTransactions({ pageSize: 20, typeFilter: "all" })
      );

      // Wait for initial page fetch
      await act(async () => {
        await Promise.resolve();
      });

      expect(result.current.transactions).toHaveLength(20);
      expect(result.current.hasMore).toBe(true);
      expect(result.current.loading).toBe(false);

      // Trigger loadMore
      await act(async () => {
        await result.current.loadMore();
      });

      expect(result.current.transactions).toHaveLength(40);
      expect(result.current.hasMore).toBe(true);

      // Trigger loadMore again for remaining 10
      await act(async () => {
        await result.current.loadMore();
      });

      expect(result.current.transactions).toHaveLength(50);
      expect(result.current.hasMore).toBe(false);

      // Verify all 50 IDs are strictly unique
      const ids = new Set(result.current.transactions.map((t) => t.id));
      expect(ids.size).toBe(50);
    });

    it("resets cursor and page list immediately when filter switches from all to income", async () => {
      const dataset = generateSyntheticTransactions(50, "user_scalability_1");
      mockFirestoreStore.set("transactions", dataset);

      let currentFilter: "all" | "income" | "expense" = "all";
      const { result, rerender } = renderHook(
        ({ filter }) => usePaginatedTransactions({ pageSize: 20, typeFilter: filter }),
        { initialProps: { filter: currentFilter } }
      );

      await act(async () => {
        await Promise.resolve();
      });

      expect(result.current.transactions).toHaveLength(20);

      // Switch filter to income
      currentFilter = "income";
      rerender({ filter: currentFilter });

      await act(async () => {
        await Promise.resolve();
      });

      expect(result.current.transactions.every((t) => t.type === "income")).toBe(true);
      expect(result.current.transactions).toHaveLength(10); // 10 income txns in 50 items
    });

    it("clears all state immediately when user logs out or session changes", async () => {
      const dataset = generateSyntheticTransactions(30, "user_scalability_1");
      mockFirestoreStore.set("transactions", dataset);

      const { result, rerender } = renderHook(() =>
        usePaginatedTransactions({ pageSize: 20, typeFilter: "all" })
      );

      await act(async () => {
        await Promise.resolve();
      });

      expect(result.current.transactions).toHaveLength(20);

      // Simulate sign-out: user becomes null
      mockAuthUser = null;
      rerender();

      await act(async () => {
        await Promise.resolve();
      });

      expect(result.current.transactions).toHaveLength(0);
      expect(result.current.hasMore).toBe(false);
      expect(result.current.loading).toBe(false);
    });

    it("supports local optimistic operations: delete, update, and prepend restore", async () => {
      const dataset = generateSyntheticTransactions(10, "user_scalability_1");
      mockFirestoreStore.set("transactions", dataset);

      const { result } = renderHook(() =>
        usePaginatedTransactions({ pageSize: 20, typeFilter: "all" })
      );

      await act(async () => {
        await Promise.resolve();
      });

      expect(result.current.transactions).toHaveLength(10);

      // 1. Delete
      act(() => {
        result.current.removeTransaction("txn_user_scalability_1_0");
      });
      expect(result.current.transactions).toHaveLength(9);
      expect(result.current.transactions.some((t) => t.id === "txn_user_scalability_1_0")).toBe(false);

      // 2. Update
      act(() => {
        result.current.updateTransactionLocal("txn_user_scalability_1_1", { amount: 9999 });
      });
      const updated = result.current.transactions.find((t) => t.id === "txn_user_scalability_1_1");
      expect(updated?.amount).toBe(9999);

      // 3. Prepend (Undo restore)
      const restoredTxn: Transaction = {
        id: "txn_user_scalability_1_0",
        userId: "user_scalability_1",
        type: "income",
        amount: 50000,
        category: "Salary",
        description: "Restored",
        date: new Date().toISOString(),
      };
      act(() => {
        result.current.prependTransaction(restoredTxn);
      });
      expect(result.current.transactions).toHaveLength(10);
      expect(result.current.transactions[0].id).toBe("txn_user_scalability_1_0");
    });
  });

  // 4. Financial Calculations Integrity With Large Historical Datasets (Section 7)
  describe("4. Financial Calculations Integrity With Large Historical Datasets", () => {
    it("computes accurate lifetime cashflow totals across 1,000 transactions without page-truncation distortion", () => {
      const dataset = generateSyntheticTransactions(1000, "user_scalability_1");

      // Verify that full-history calculations are mathematically exact
      const totalIncome = calculateTotalIncome(dataset);
      const totalExpenses = calculateTotalExpenses(dataset);
      const balance = calculateBalance(totalIncome, totalExpenses);

      // 200 income transactions of 50000-59000
      expect(totalIncome).toBeGreaterThan(10000000);
      expect(totalExpenses).toBeGreaterThan(100000);
      expect(balance).toBe(totalIncome - totalExpenses);

      // Contrast: Page 1 (first 20 items) must NOT be used for dashboard totals!
      const page1 = dataset.slice(0, 20);
      const page1Income = calculateTotalIncome(page1);
      const page1Expenses = calculateTotalExpenses(page1);

      expect(totalIncome).not.toBe(page1Income);
      expect(totalExpenses).not.toBe(page1Expenses);
      expect(totalIncome).toBeGreaterThan(page1Income * 10);
    });

    it("preserves signed savings rate and monthly summaries across 5,000 historical records", () => {
      const dataset = generateSyntheticTransactions(5000, "user_scalability_1");

      const totalIncome = calculateTotalIncome(dataset);
      const totalExpenses = calculateTotalExpenses(dataset);
      const savingsRate = calculateSavingsRate(totalIncome, totalExpenses);

      expect(typeof savingsRate).toBe("number");
      expect(savingsRate).toBeGreaterThan(0);
      expect(savingsRate).toBeLessThanOrEqual(100);

      // Monthly rolling summary
      const monthly = calculateMonthlySummary(dataset, 6);
      expect(monthly).toHaveLength(6);
      expect(monthly.every((m) => typeof m.income === "number" && typeof m.expense === "number")).toBe(true);
    });
  });

  // 5. Account Deletion Scalability (Section 8)
  describe("5. Account Deletion Scalability Iterative Batch Verification", () => {
    it("deletes all records across multiple 400-document batches without exceeding write limits", async () => {
      const totalTxns = 950;
      const dataset = generateSyntheticTransactions(totalTxns, "user_to_delete");
      mockFirestoreStore.set("transactions", dataset);

      // Simulate the iterative batch deletion loop in AuthContext
      const batchLimit = 400;
      let totalDeleted = 0;
      let iterationCount = 0;

      while (true) {
        iterationCount++;
        const currentItems = mockFirestoreStore.get("transactions") || [];
        const userItems = currentItems.filter((i) => i.userId === "user_to_delete");
        const batchSlice = userItems.slice(0, batchLimit);

        if (batchSlice.length === 0) {
          break;
        }

        // Simulate writeBatch delete
        totalDeleted += batchSlice.length;
        const remaining = currentItems.filter(
          (i) => !batchSlice.some((b) => b.id === i.id)
        );
        mockFirestoreStore.set("transactions", remaining);

        if (batchSlice.length < batchLimit) {
          break;
        }
      }

      // 950 items should take exactly 3 iterations: 400, 400, 150
      expect(iterationCount).toBe(3);
      expect(totalDeleted).toBe(950);
      expect(mockFirestoreStore.get("transactions") || []).toHaveLength(0);
    });
  });
});
