import React from "react";
import { describe, it, expect, vi, beforeEach } from "vitest";
import { renderHook, act, render, screen, fireEvent, waitFor } from "@testing-library/react";
import { MemoryRouter, Routes, Route } from "react-router-dom";
import {
  parseTransactionDate,
  filterTransactionsByMonth,
  filterTransactionsByYear,
  constructTransactionDate,
} from "@/lib/financial";
import AddExpense from "@/pages/AddExpense";
import Transactions from "@/pages/Transactions";
import { usePaginatedTransactions } from "@/hooks/usePaginatedTransactions";
import type { Transaction } from "@/types/transaction";

// Synthetic transactions helper
function generateTestTransactions(count: number, userId: string = "user_hist_1"): Transaction[] {
  const categories = ["Food", "Transport", "Shopping", "Bills", "Salary"];
  const list: Transaction[] = [];
  const baseTime = new Date("2026-11-28T15:00:00.000Z").getTime();

  for (let i = 0; i < count; i++) {
    const isIncome = i % 4 === 0;
    list.push({
      id: `txn_${userId}_${i}`,
      userId,
      type: isIncome ? "income" : "expense",
      amount: isIncome ? 40000 : 500 + i * 50,
      category: isIncome ? "Salary" : categories[i % (categories.length - 1)],
      description: `Transaction #${i + 1}`,
      date: new Date(baseTime - i * 60000).toISOString(),
    });
  }
  return list;
}

// Mock auth state
let mockCurrentUser: { uid: string } | null = { uid: "user_hist_1" };
vi.mock("@/contexts/AuthContext", () => ({
  useAuth: () => ({
    user: mockCurrentUser,
    loading: false,
  }),
}));

vi.mock("@/lib/firebase", () => ({
  auth: {
    get currentUser() {
      return mockCurrentUser;
    },
  },
  db: {},
}));

// Mock db queries
const mockDbTransactions: Transaction[] = generateTestTransactions(75, "user_hist_1");
let mockFailQueries = false;

vi.mock("@/lib/db", () => {
  return {
    getPaginatedTransactions: vi.fn(
      async (
        userId: string,
        pageSize: number = 20,
        lastDoc?: unknown,
        typeFilter?: "income" | "expense",
        categoryFilter?: string
      ) => {
        if (mockFailQueries) {
          throw new Error("Simulated Firestore network failure");
        }
        let userDocs = mockDbTransactions.filter((t) => t.userId === userId);
        if (typeFilter) {
          userDocs = userDocs.filter((t) => t.type === typeFilter);
        }
        if (categoryFilter) {
          userDocs = userDocs.filter((t) => t.category === categoryFilter);
        }
        // Strict date desc sorting
        userDocs.sort((a, b) => {
          const tA = new Date(a.date).getTime();
          const tB = new Date(b.date).getTime();
          if (tB !== tA) return tB - tA;
          return b.id.localeCompare(a.id);
        });

        let startIndex = 0;
        if (lastDoc && typeof lastDoc === "object" && "id" in (lastDoc as { id: string })) {
          const lastId = (lastDoc as { id: string }).id;
          const found = userDocs.findIndex((d) => d.id === lastId);
          if (found !== -1) {
            startIndex = found + 1;
          }
        }

        const pageItems = userDocs.slice(startIndex, startIndex + pageSize);
        const hasMore = startIndex + pageSize < userDocs.length;
        const lastItem = pageItems[pageItems.length - 1];

        return {
          transactions: pageItems,
          lastDoc: lastItem ? { id: lastItem.id } : null,
          hasMore,
        };
      }
    ),
    addTransaction: vi.fn(async (input, expectedUid) => {
      const id = `new_txn_${Date.now()}`;
      const created: Transaction = {
        id,
        userId: expectedUid || "user_hist_1",
        amount: Number(input.amount),
        type: input.type,
        category: input.category,
        description: input.description || "",
        date: input.date || new Date().toISOString(),
      };
      mockDbTransactions.unshift(created);
      return id;
    }),
    EXPENSE_CATEGORIES: [
      { name: "Food", icon: "🍕" },
      { name: "Transport", icon: "🚗" },
      { name: "Shopping", icon: "🛍️" },
      { name: "Bills", icon: "📄" },
      { name: "Other", icon: "📦" },
    ],
    INCOME_CATEGORIES: [
      { name: "Salary", icon: "💰" },
      { name: "Freelance", icon: "💻" },
      { name: "Investment", icon: "📈" },
      { name: "Other", icon: "📦" },
    ],
    CATEGORY_CSS: {},
  };
});

describe("FlowFi Correction 17: Transaction History Visibility & Query Consistency", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockCurrentUser = { uid: "user_hist_1" };
    mockFailQueries = false;
  });

  describe("1. Transaction Date Construction & Ordering Preservation", () => {
    it("preserves exact current ISO timestamp when date is today", () => {
      const now = new Date();
      const todayStr = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`;

      const constructed = constructTransactionDate(todayStr);
      const diffMs = Math.abs(new Date(constructed).getTime() - now.getTime());

      // Should match the current time within 1000ms, not midnight UTC (00:00:00)
      expect(diffMs).toBeLessThan(1000);
      expect(new Date(constructed).getHours()).toBe(now.getHours());
      expect(new Date(constructed).getMinutes()).toBe(now.getMinutes());
    });

    it("assigns non-midnight daytime timestamp for custom historical dates", () => {
      const historicalDate = "2026-05-15";
      const constructed = constructTransactionDate(historicalDate);
      const parsed = new Date(constructed);

      expect(parsed.getFullYear()).toBe(2026);
      expect(parsed.getMonth()).toBe(4); // 0-indexed May
      expect(parsed.getDate()).toBe(15);
      // Non-zero hour ensures it does not invert or collapse across timezones
      expect(parsed.getHours()).toBeGreaterThan(0);
    });

    it("falls back to current timestamp if date input is empty or undefined", () => {
      const constructed = constructTransactionDate(undefined);
      expect(Math.abs(new Date(constructed).getTime() - Date.now())).toBeLessThan(1000);
    });
  });

  describe("2. Robust Date Parsing & Financial Aggregation Safety", () => {
    it("returns invalid Date (isNaN) when transaction or date is null/invalid", () => {
      const nullDate = parseTransactionDate(null);
      expect(nullDate).toBeInstanceOf(Date);
      expect(isNaN(nullDate.getTime())).toBe(true);

      const invalidDate = parseTransactionDate({ date: "not-a-valid-date" });
      expect(invalidDate).toBeInstanceOf(Date);
      expect(isNaN(invalidDate.getTime())).toBe(true);

      const emptyDate = parseTransactionDate({});
      expect(emptyDate).toBeInstanceOf(Date);
      expect(isNaN(emptyDate.getTime())).toBe(true);
    });

    it("parses valid ISO string, Timestamp, and Date correctly", () => {
      const iso = "2026-11-28T14:30:00.000Z";
      expect(parseTransactionDate({ date: iso }).toISOString()).toBe(iso);

      const ts = { seconds: 1764340200, nanoseconds: 0 };
      expect(parseTransactionDate({ date: ts }).getTime()).toBe(1764340200000);

      const d = new Date("2026-11-28T10:00:00.000Z");
      expect(parseTransactionDate({ date: d })).toEqual(d);
    });

    it("filterTransactionsByMonth and filterTransactionsByYear safely ignore invalid dates", () => {
      const txns = [
        { amount: 1000, type: "expense", date: "2026-11-05T10:00:00.000Z" },
        { amount: 2000, type: "expense", date: "invalid-date-string" },
        { amount: 3000, type: "expense", date: "" },
      ];

      const nov = filterTransactionsByMonth(txns as any, 2026, 10);
      expect(nov).toHaveLength(1);
      expect(nov[0].amount).toBe(1000);

      const y2026 = filterTransactionsByYear(txns as any, 2026);
      expect(y2026).toHaveLength(1);
      expect(y2026[0].amount).toBe(1000);
    });
  });

  describe("3. usePaginatedTransactions Hook Resilience & Fallback Synchronization", () => {
    it("initializes with fallback transactions immediately to eliminate render flicker", () => {
      const fallback = mockDbTransactions.slice(0, 10);
      const { result } = renderHook(() =>
        usePaginatedTransactions({
          pageSize: 20,
          fallbackTransactions: fallback,
        })
      );

      expect(result.current.transactions).toHaveLength(10);
      expect(result.current.loading).toBe(false);
    });

    it("automatically merges newly arrived transactions from real-time listener into first page", async () => {
      const initialFallback = mockDbTransactions.slice(0, 5);
      let fallbackState = [...initialFallback];

      const { result, rerender } = renderHook(
        ({ fb }) =>
          usePaginatedTransactions({
            pageSize: 20,
            fallbackTransactions: fb,
          }),
        { initialProps: { fb: fallbackState } }
      );

      expect(result.current.transactions.some((t) => t.id === "new_live_txn")).toBe(false);

      // Simulate a transaction added through Home page arriving in real-time listener
      const newLiveTxn: Transaction = {
        id: "new_live_txn",
        userId: "user_hist_1",
        amount: 2500,
        type: "expense",
        category: "Food",
        description: "Dinner at Bistro",
        date: new Date(Date.now() + 1000).toISOString(),
      };

      await act(async () => {
        fallbackState = [newLiveTxn, ...initialFallback];
        rerender({ fb: fallbackState });
      });

      // Newly added transaction must appear at the top of the transactions list
      expect(result.current.transactions.some((t) => t.id === "new_live_txn")).toBe(true);
      expect(result.current.transactions[0].id).toBe("new_live_txn");
    });

    it("discovers transactions beyond the latest 50 using server cursor loadMore", async () => {
      // 75 transactions exist in mock database
      const initialFallback = mockDbTransactions.slice(0, 20);
      const { result } = renderHook(() =>
        usePaginatedTransactions({
          pageSize: 20,
          fallbackTransactions: initialFallback,
        })
      );

      // Wait for initial query
      await waitFor(() => {
        expect(result.current.transactions.length).toBeGreaterThanOrEqual(20);
        expect(result.current.hasMore).toBe(true);
      });

      // Page 2: records 21-40
      await act(async () => {
        await result.current.loadMore();
      });
      expect(result.current.transactions.length).toBe(40);

      // Page 3: records 41-60 (beyond 50 records!)
      await act(async () => {
        await result.current.loadMore();
      });
      expect(result.current.transactions.length).toBe(60);

      // Page 4: records 61-75
      await act(async () => {
        await result.current.loadMore();
      });
      expect(result.current.transactions.length).toBe(75);
      expect(result.current.hasMore).toBe(false);

      // Verify no duplicate IDs across all loaded pages
      const ids = result.current.transactions.map((t) => t.id);
      const uniqueIds = new Set(ids);
      expect(uniqueIds.size).toBe(ids.length);
    });

    it("purges all cached transactions immediately on account logout or switch", async () => {
      const fallback = mockDbTransactions.slice(0, 10);
      const { result, rerender } = renderHook(() =>
        usePaginatedTransactions({
          pageSize: 20,
          fallbackTransactions: fallback,
        })
      );

      expect(result.current.transactions.length).toBeGreaterThan(0);

      // Simulate sign out
      act(() => {
        mockCurrentUser = null;
      });

      rerender();

      await waitFor(() => {
        expect(result.current.transactions).toHaveLength(0);
        expect(result.current.hasMore).toBe(false);
      });
    });

    it("filters accurately by type (income vs expense) while maintaining chronological order", async () => {
      const fallback = mockDbTransactions.slice(0, 25);
      const { result, rerender } = renderHook(
        ({ typeFilter }) =>
          usePaginatedTransactions({
            pageSize: 20,
            typeFilter,
            fallbackTransactions: fallback,
          }),
        { initialProps: { typeFilter: "income" as "all" | "income" | "expense" } }
      );

      await waitFor(() => {
        expect(result.current.transactions.length).toBeGreaterThan(0);
        expect(result.current.transactions.every((t) => t.type === "income")).toBe(true);
      });

      // Switch filter to expense
      rerender({ typeFilter: "expense" });

      await waitFor(() => {
        expect(result.current.transactions.length).toBeGreaterThan(0);
        expect(result.current.transactions.every((t) => t.type === "expense")).toBe(true);
      });
    });

    it("refresh explicitly re-queries first page and merges latest state cleanly", async () => {
      const fallback = mockDbTransactions.slice(0, 10);
      const { result } = renderHook(() =>
        usePaginatedTransactions({
          pageSize: 20,
          fallbackTransactions: fallback,
        })
      );

      await act(async () => {
        await result.current.refresh();
      });

      expect(result.current.transactions.length).toBeGreaterThan(0);
      expect(result.current.error).toBeNull();
    });
  });

  describe("4. AddExpense Navigation State & Pre-selection", () => {
    it("respects pre-selected income type from navigation state", () => {
      render(
        <MemoryRouter initialEntries={[{ pathname: "/add", state: { type: "income" } }]}>
          <AddExpense />
        </MemoryRouter>
      );

      // Income tab should be selected
      const incomeTab = screen.getByRole("tab", { name: /💰 Income/i });
      expect(incomeTab).toHaveAttribute("aria-selected", "true");
    });

    it("respects pre-selected expense type from navigation state", () => {
      render(
        <MemoryRouter initialEntries={[{ pathname: "/add", state: { type: "expense" } }]}>
          <AddExpense />
        </MemoryRouter>
      );

      const expenseTab = screen.getByRole("tab", { name: /💸 Expense/i });
      expect(expenseTab).toHaveAttribute("aria-selected", "true");
    });
  });
});
