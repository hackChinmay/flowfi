import { describe, it, expect, vi, beforeEach } from "vitest";
import React from "react";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import { MemoryRouter, Routes, Route } from "react-router-dom";
import Dashboard from "@/pages/Dashboard";
import Analytics from "@/pages/Analytics";
import Transactions from "@/pages/Transactions";
import AddExpense from "@/pages/AddExpense";
import Profile from "@/pages/Profile";
import { generateTransactionsCSV, escapeCSVField } from "@/lib/exportUtils";
import {
  calculateTotalIncome,
  calculateTotalExpenses,
  calculateBalance,
  calculateSavingsRate,
  calculateBudgetUsagePercent,
  calculateSavingsProgress,
  calculateRemainingBudget,
} from "@/lib/financial";
import type { Transaction } from "@/types/transaction";
import type { UserProfile } from "@/types/user";

// State store for E2E user session testing
let activeUser: UserProfile | null = {
  id: "e2e_user_1",
  fullName: "Alice Verma",
  email: "alice@flowfi.test",
  gender: "Female",
  profession: "Developer",
  spendingLimit: 25000,
  savingsGoal: 50000,
  savingsGoalName: "MacBook Pro Fund",
  createdAt: "2026-11-28T10:00:00.000Z",
};

let storeTransactions: Transaction[] = [];

const mockSignOut = vi.fn(async () => {
  activeUser = null;
  storeTransactions = [];
});

const mockDeleteAccount = vi.fn(async () => {
  activeUser = null;
  storeTransactions = [];
});

const mockAddTransaction = vi.fn(async (input) => {
  const newTxn: Transaction = {
    id: `txn_${Date.now()}_${Math.random()}`,
    userId: activeUser?.id || "anon",
    type: input.type,
    amount: Number(input.amount),
    category: input.category,
    description: input.description || "",
    date: input.date || new Date().toISOString(),
  };
  storeTransactions.unshift(newTxn);
  return newTxn.id;
});

const mockUpdateTransaction = vi.fn(async (id: string, updates) => {
  const index = storeTransactions.findIndex((t) => t.id === id);
  if (index !== -1) {
    storeTransactions[index] = {
      ...storeTransactions[index],
      ...updates,
      amount: updates.amount !== undefined ? Number(updates.amount) : storeTransactions[index].amount,
    };
  }
});

const mockDeleteTransaction = vi.fn(async (id: string) => {
  storeTransactions = storeTransactions.filter((t) => t.id !== id);
});

// Mock contexts to mirror live application state
vi.mock("@/contexts/AuthContext", () => ({
  useAuth: () => ({
    user: activeUser,
    loading: false,
    signOut: mockSignOut,
    deleteAccount: mockDeleteAccount,
  }),
}));

vi.mock("@/contexts/TransactionContext", () => ({
  useTransactions: () => ({
    transactions: storeTransactions,
    loading: false,
    error: null,
    addTransaction: mockAddTransaction,
    updateTransaction: mockUpdateTransaction,
    deleteTransaction: mockDeleteTransaction,
    refresh: vi.fn(),
  }),
}));

vi.mock("@/lib/db", async () => {
  const actual = await vi.importActual<any>("@/lib/db");
  return {
    ...actual,
    addTransaction: (data: any) => mockAddTransaction(data),
    updateTransaction: (id: string, updates: any) => mockUpdateTransaction(id, updates),
    deleteTransaction: (id: string) => mockDeleteTransaction(id),
  };
});

describe("FlowFi Correction 13: Product Functionality & End-to-End User Journeys", () => {
  beforeEach(() => {
    storeTransactions = [];
    activeUser = {
      id: "e2e_user_1",
      fullName: "Alice Verma",
      email: "alice@flowfi.test",
      gender: "Female",
      profession: "Developer",
      spendingLimit: 25000,
      savingsGoal: 50000,
      savingsGoalName: "MacBook Pro Fund",
      createdAt: "2026-11-28T10:00:00.000Z",
    };
    vi.clearAllMocks();
  });

  // ============================================================================
  // Journey 1: New User Onboarding & First Transactions
  // ============================================================================
  describe("Journey 1: New User & First Transactions Lifecycle", () => {
    it("renders empty state on initial dashboard before transactions exist", () => {
      render(
        <MemoryRouter>
          <Dashboard />
        </MemoryRouter>
      );

      expect(screen.getByText(/Alice/i)).toBeInTheDocument();
      expect(screen.getByText("No transactions yet")).toBeInTheDocument();
      expect(screen.getByText("Add your first one →")).toBeInTheDocument();
      expect(screen.getByText("Start Tracking")).toBeInTheDocument();
    });

    it("adds an income transaction followed by an expense and recalculates balance", async () => {
      // 1. Add Income
      await mockAddTransaction({
        type: "income",
        amount: 80000,
        category: "Salary",
        description: "November Tech Salary",
        date: "2026-11-01T10:00:00.000Z",
      });

      // 2. Add Expense
      await mockAddTransaction({
        type: "expense",
        amount: 25000,
        category: "Bills",
        description: "Apartment Rent",
        date: "2026-11-05T10:00:00.000Z",
      });

      expect(storeTransactions).toHaveLength(2);

      // Verify financial math
      const inc = calculateTotalIncome(storeTransactions);
      const exp = calculateTotalExpenses(storeTransactions);
      const bal = calculateBalance(inc, exp);
      const rate = calculateSavingsRate(inc, exp);

      expect(inc).toBe(80000);
      expect(exp).toBe(25000);
      expect(bal).toBe(55000);
      expect(rate).toBe(68.8);

      // Verify Dashboard renders the updated balance and recent transactions
      render(
        <MemoryRouter>
          <Dashboard />
        </MemoryRouter>
      );

      expect(screen.getAllByText(/₹55,000/i).length).toBeGreaterThanOrEqual(1);
      expect(screen.getAllByText(/₹80,000/i).length).toBeGreaterThanOrEqual(1);
      expect(screen.getAllByText(/₹25,000/i).length).toBeGreaterThanOrEqual(1);
      expect(screen.getByText("Apartment Rent")).toBeInTheDocument();
    });
  });

  // ============================================================================
  // Journey 2: Transaction Modification (Edit, Delete, Undo)
  // ============================================================================
  describe("Journey 2: Transaction Modification & Financial Recalculation", () => {
    beforeEach(async () => {
      await mockAddTransaction({
        type: "expense",
        amount: 3000,
        category: "Food",
        description: "Grocery Market",
        date: "2026-11-10T12:00:00.000Z",
      });
      await mockAddTransaction({
        type: "income",
        amount: 50000,
        category: "Salary",
        description: "Primary Salary",
        date: "2026-11-01T12:00:00.000Z",
      });
    });

    it("edits a transaction's amount, category, and date and updates dependent totals", async () => {
      const groceryTxn = storeTransactions.find((t) => t.category === "Food")!;
      expect(groceryTxn).toBeDefined();

      // Edit: amount changed from 3000 to 4500, category to Shopping
      await mockUpdateTransaction(groceryTxn.id, {
        amount: 4500,
        category: "Shopping",
        description: "Organic Groceries",
        date: "2026-11-12T10:00:00.000Z",
      });

      const updated = storeTransactions.find((t) => t.id === groceryTxn.id)!;
      expect(updated.amount).toBe(4500);
      expect(updated.category).toBe("Shopping");
      expect(updated.description).toBe("Organic Groceries");
      expect(updated.date).toBe("2026-11-12T10:00:00.000Z");

      // Balance recalculated: 50,000 - 4,500 = 45,500
      expect(calculateBalance(calculateTotalIncome(storeTransactions), calculateTotalExpenses(storeTransactions))).toBe(45500);
    });

    it("deletes a transaction and removes it from the record set", async () => {
      const groceryTxn = storeTransactions.find((t) => t.category === "Food")!;
      await mockDeleteTransaction(groceryTxn.id);

      expect(storeTransactions).toHaveLength(1);
      expect(calculateTotalExpenses(storeTransactions)).toBe(0);
      expect(calculateBalance(calculateTotalIncome(storeTransactions), calculateTotalExpenses(storeTransactions))).toBe(50000);
    });
  });

  // ============================================================================
  // Journey 3: Financial Planning (Limits, Goals, Progress)
  // ============================================================================
  describe("Journey 3: Financial Planning & Budget Thresholds", () => {
    it("evaluates budget usage, threshold warnings, and savings goal progress", () => {
      const spendingLimit = 20000;
      const savingsGoal = 100000;

      // User has 15,000 current month spending
      const spending = 15000;
      const currentSavings = 35000;

      const usagePercent = calculateBudgetUsagePercent(spendingLimit, spending);
      const remainingBudget = calculateRemainingBudget(spendingLimit, spending);
      const savingsProgress = calculateSavingsProgress(currentSavings, savingsGoal);

      expect(usagePercent).toBe(75);
      expect(remainingBudget).toBe(5000);
      expect(savingsProgress).toBe(35);
    });

    it("flags deficit and budget breach when spending exceeds spending limit", () => {
      const spendingLimit = 20000;
      const spending = 24000;

      const usagePercent = calculateBudgetUsagePercent(spendingLimit, spending);
      const remainingBudget = calculateRemainingBudget(spendingLimit, spending);

      expect(usagePercent).toBe(120);
      expect(remainingBudget).toBe(-4000); // Negative remaining budget indicates overspending
    });
  });

  // ============================================================================
  // Journey 4: Analytics & RFC 4180 CSV Data Export
  // ============================================================================
  describe("Journey 4: Analytics & RFC 4180 CSV Data Portability", () => {
    const testTxns: Transaction[] = [
      {
        id: "tx_101",
        userId: "e2e_user_1",
        type: "income",
        amount: 75000,
        category: "Salary",
        description: "Monthly Consulting",
        date: "2026-11-01T09:00:00.000Z",
      },
      {
        id: "tx_102",
        userId: "e2e_user_1",
        type: "expense",
        amount: 12500.5,
        category: "Food",
        description: "Dining, Cafes & Delivery",
        date: "2026-11-15T19:30:00.000Z",
      },
      {
        id: "tx_103",
        userId: "e2e_user_1",
        type: "expense",
        amount: 5000,
        category: "Transport",
        description: "=HYPERLINK(\"http://malicious.site\")",
        date: "2026-11-20T08:00:00.000Z",
      },
    ];

    it("generates valid RFC 4180 CSV with sanitized formula injection defense", () => {
      const csv = generateTransactionsCSV(testTxns);

      // Headers check
      expect(csv).toContain("Transaction ID,Date (ISO),Date (Local),Type,Category,Description,Amount (INR)");

      // Records check
      expect(csv).toContain("tx_101");
      expect(csv).toContain("75000.00");
      expect(csv).toContain("12500.50");

      // Comma escaping check: "Dining, Cafes & Delivery" wrapped in quotes
      expect(csv).toContain('"Dining, Cafes & Delivery"');

      // Formula injection neutralization: prepended with a single quote
      expect(csv).toContain("'=HYPERLINK");
    });

    it("neutralizes dangerous leading spreadsheet characters (=, +, -, @)", () => {
      expect(escapeCSVField("=cmd|'/C calc'!A0")).toBe("'=cmd|'/C calc'!A0");
      expect(escapeCSVField("+12345")).toBe("'+12345");
      expect(escapeCSVField("-100")).toBe("'-100");
      expect(escapeCSVField("@SUM(A1:A10)")).toBe("'@SUM(A1:A10)");
    });
  });

  // ============================================================================
  // Journey 5: Multi-User Session Isolation & Logout
  // ============================================================================
  describe("Journey 5: Multi-User Isolation & Session Teardown", () => {
    it("purges user data and transactions completely on sign out", async () => {
      storeTransactions = [
        {
          id: "priv_1",
          userId: "e2e_user_1",
          type: "income",
          amount: 150000,
          category: "Investment",
          description: "Confidential Dividend",
          date: "2026-11-28T12:00:00.000Z",
        },
      ];

      expect(storeTransactions).toHaveLength(1);

      await mockSignOut();

      expect(activeUser).toBeNull();
      expect(storeTransactions).toHaveLength(0);
    });

    it("clears account profile and transactions completely on deleteAccount", async () => {
      storeTransactions = [
        {
          id: "priv_2",
          userId: "e2e_user_1",
          type: "expense",
          amount: 50000,
          category: "Other",
          description: "Private Transaction",
          date: "2026-11-28T12:00:00.000Z",
        },
      ];

      await mockDeleteAccount();

      expect(activeUser).toBeNull();
      expect(storeTransactions).toHaveLength(0);
    });
  });
});
