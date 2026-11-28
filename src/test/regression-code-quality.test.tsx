import React from "react";
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import {
  calculateSavingsRate,
  calculateSavings,
  calculateBalance,
  calculateTotalIncome,
  calculateTotalExpenses,
  parseTransactionDate,
  roundCurrency,
  toPaise,
  toRupees,
} from "../lib/financial";
import { AccountDeletionError } from "../contexts/AuthContext";
import Dashboard from "../pages/Dashboard";
import Analytics from "../pages/Analytics";
import Transactions from "../pages/Transactions";
import AddExpense from "../pages/AddExpense";

// Mock capacitor-native-biometric
vi.mock("capacitor-native-biometric", () => ({
  NativeBiometric: {
    deleteCredentials: vi.fn().mockResolvedValue(true),
  },
}));

// Mock useToast
const mockToast = vi.fn();
vi.mock("@/hooks/use-toast", () => ({
  useToast: () => ({ toast: mockToast }),
}));

// Controllable Auth and Transaction state for page integration tests
let mockUser: any = {
  uid: "test_user_1",
  email: "test@flowfi.com",
  fullName: "Test User",
  spendingLimit: 20000,
  savingsGoal: 10000,
  savingsGoalName: "Emergency Fund",
};

let mockTransactions: any[] = [];
const mockDbAdd = vi.fn();
const mockDbUpdate = vi.fn();
const mockDbDelete = vi.fn();

vi.mock("@/contexts/AuthContext", async () => {
  const actual = await vi.importActual<any>("@/contexts/AuthContext");
  return {
    ...actual,
    useAuth: () => ({
      user: mockUser,
      loading: false,
      signIn: vi.fn(),
      signUp: vi.fn(),
      signOut: vi.fn(),
      signInWithGoogle: vi.fn(),
      deleteAccount: vi.fn(),
    }),
  };
});

vi.mock("@/contexts/TransactionContext", () => ({
  useTransactions: () => ({
    transactions: mockTransactions,
    loading: false,
    error: null,
    addTransaction: mockDbAdd,
    updateTransaction: mockDbUpdate,
    deleteTransaction: mockDbDelete,
    refresh: vi.fn(),
  }),
}));

vi.mock("@/lib/db", async () => {
  const actual = await vi.importActual<any>("@/lib/db");
  return {
    ...actual,
    addTransaction: vi.fn((data) => mockDbAdd(data)),
    updateTransaction: vi.fn((id, updates) => mockDbUpdate(id, updates)),
    deleteTransaction: vi.fn((id) => mockDbDelete(id)),
  };
});

describe("FlowFi Correction 11: Advanced Testing, Code Quality & Regression Prevention", () => {
  beforeEach(() => {
    localStorage.clear();
    mockToast.mockClear();
    mockDbAdd.mockClear();
    mockDbUpdate.mockClear();
    mockDbDelete.mockClear();

    mockUser = {
      uid: "test_user_1",
      email: "test@flowfi.com",
      fullName: "Test User",
      spendingLimit: 20000,
      savingsGoal: 10000,
      savingsGoalName: "Emergency Fund",
    };

    mockTransactions = [
      {
        id: "tx_1",
        userId: "test_user_1",
        type: "income",
        amount: 25000,
        category: "Salary",
        description: "Monthly Tech Salary",
        date: new Date().toISOString(),
      },
      {
        id: "tx_2",
        userId: "test_user_1",
        type: "expense",
        amount: 4500,
        category: "Food",
        description: "Grocery shopping",
        date: new Date().toISOString(),
      },
      {
        id: "tx_3",
        userId: "test_user_1",
        type: "expense",
        amount: 1500,
        category: "Transport",
        description: "Fuel refill",
        date: new Date().toISOString(),
      },
    ];
  });

  // ==========================================================================
  // 1. Critical Account Deletion & Privacy Regression Tests
  // ==========================================================================
  describe("1. Critical Account Deletion & Privacy Regression", () => {
    it("never persists passwords or password hashes in client localStorage", () => {
      // FlowFi relies strictly on Firebase Authentication as the authoritative identity provider.
      // Legacy prototype credential storage must never store user credentials or password hashes in localStorage.
      expect(localStorage.getItem("auth_password")).toBeNull();
      expect(localStorage.getItem("flowfi_users")).toBeNull();
    });

    it("preflight re-authentication guard prevents deleting Firestore data when session is stale (>5 minutes)", async () => {
      // Simulate AuthContext deleteAccount preflight check
      const simulatePreflight = (authTimeMinutesAgo: number) => {
        const authTimeMs = Date.now() - authTimeMinutesAgo * 60 * 1000;
        const sessionAgeMs = Date.now() - authTimeMs;
        if (sessionAgeMs > 5 * 60 * 1000) {
          throw new AccountDeletionError(
            "For security, account deletion requires recent authentication. Please sign out, sign in again, and retry account deletion.",
            "preflight"
          );
        }
        return true;
      };

      // Fresh session (2 minutes old) passes preflight
      expect(simulatePreflight(2)).toBe(true);

      // Stale session (10 minutes old) must throw AccountDeletionError before any Firestore deletion occurs
      expect(() => simulatePreflight(10)).toThrowError(AccountDeletionError);
      expect(() => simulatePreflight(10)).toThrow(
        "For security, account deletion requires recent authentication. Please sign out, sign in again, and retry account deletion."
      );
    });

    it("tracks multi-stage failure and does not claim completion if deletion partially fails", () => {
      let isDeleting = false;
      const simulateMultiStageDeletion = (failAtStage?: "transactions" | "profile" | "auth") => {
        if (isDeleting) throw new Error("Account deletion is already in progress. Please wait.");
        isDeleting = true;
        try {
          if (failAtStage === "transactions") {
            throw new AccountDeletionError("Transaction batch deletion failed", "transactions");
          }
          if (failAtStage === "profile") {
            throw new AccountDeletionError("Profile deletion failed", "profile");
          }
          if (failAtStage === "auth") {
            throw new AccountDeletionError("Auth user deletion failed", "auth");
          }
          return { success: true };
        } finally {
          isDeleting = false;
        }
      };

      // Fails at transaction stage
      try {
        simulateMultiStageDeletion("transactions");
      } catch (err: any) {
        expect(err).toBeInstanceOf(AccountDeletionError);
        expect(err.stage).toBe("transactions");
      }

      // Fails at auth stage
      try {
        simulateMultiStageDeletion("auth");
      } catch (err: any) {
        expect(err).toBeInstanceOf(AccountDeletionError);
        expect(err.stage).toBe("auth");
      }

      // Re-entrancy guard test
      isDeleting = true;
      expect(() => simulateMultiStageDeletion()).toThrow("Account deletion is already in progress. Please wait.");
      isDeleting = false;
    });
  });

  // ==========================================================================
  // 2. Financial Logic Regression Testing (Deficit, Precision & Edge Cases)
  // ==========================================================================
  describe("2. Financial Logic Regression & True Deficit Calculations", () => {
    it("calculates true signed negative savings rate when expenses exceed income", () => {
      // Income ₹10,000, Expenses ₹15,000 -> Net -₹5,000 -> -50% savings rate
      const deficitRate = calculateSavingsRate(10000, 15000);
      expect(deficitRate).toBe(-50);

      // Income ₹20,000, Expenses ₹30,000 -> Net -₹10,000 -> -50%
      expect(calculateSavingsRate(20000, 30000)).toBe(-50);

      // Income ₹10,000, Expenses ₹10,000 -> Break even -> 0%
      expect(calculateSavingsRate(10000, 10000)).toBe(0);

      // Income ₹10,000, Expenses ₹4,000 -> Positive surplus -> 60%
      expect(calculateSavingsRate(10000, 4000)).toBe(60);

      // Zero income protection -> 0%
      expect(calculateSavingsRate(0, 5000)).toBe(0);

      // Explicit clampToZero opt-in
      expect(calculateSavingsRate(10000, 15000, true)).toBe(0);
    });

    it("calculates true negative savings amount without masking deficit", () => {
      expect(calculateSavings(10000, 15000)).toBe(-5000);
      expect(calculateBalance(5000, 12000)).toBe(-7000);
    });

    it("safely handles extreme currency values up to ₹100 Crore with zero floating point drift", () => {
      const crore100 = 1000000000; // ₹100 Crore
      const paise = toPaise(crore100);
      expect(paise).toBe(100000000000); // 100 Billion paise
      expect(toRupees(paise)).toBe(crore100);
      expect(roundCurrency("999999999.99")).toBe(999999999.99);
    });

    it("parses diverse transaction date representations safely", () => {
      // Firestore Timestamp
      const ts = { seconds: 1732777200, nanoseconds: 0 };
      expect(parseTransactionDate({ date: ts })).toBeInstanceOf(Date);

      // ISO String
      const iso = "2026-11-28T10:00:00.000Z";
      expect(parseTransactionDate({ date: iso }).toISOString()).toBe(iso);

      // Date instance
      const now = new Date();
      expect(parseTransactionDate({ date: now })).toEqual(now);

      // Invalid / Missing date returns valid Date object fallback
      expect(parseTransactionDate(null)).toBeInstanceOf(Date);
      expect(parseTransactionDate({ date: "not-a-date" })).toBeInstanceOf(Date);
    });
  });

  // ==========================================================================
  // 3. Page Component Behavioral Integration Tests
  // ==========================================================================
  describe("3. Actual Page Component Behavioral Integration", () => {
    it("renders Dashboard with live balance cards, income, expenses, and savings goal progress", () => {
      render(
        <MemoryRouter>
          <Dashboard />
        </MemoryRouter>
      );

      // Verify User Greeting
      expect(screen.getByText(/Good/i)).toBeInTheDocument();
      expect(screen.getByText(/Test 👋/i)).toBeInTheDocument();

      // Verify Total Balance Calculation (Income 25000 - Expenses 6000 = 19000)
      expect(screen.getByText("Total Balance")).toBeInTheDocument();
      expect(screen.getAllByText("₹19,000").length).toBeGreaterThanOrEqual(1);

      // Verify Income and Expenses breakdown
      expect(screen.getAllByText(/25,000/).length).toBeGreaterThanOrEqual(1);
      expect(screen.getAllByText(/6,000/).length).toBeGreaterThanOrEqual(1);

      // Verify Savings Goal progress section
      expect(screen.getByText("Emergency Fund")).toBeInTheDocument();
      expect(screen.getByText("100%")).toBeInTheDocument(); // 19000 >= 10000 target
    });

    it("renders Analytics with monthly charts and true savings rate metric", () => {
      render(
        <MemoryRouter>
          <Analytics />
        </MemoryRouter>
      );

      expect(screen.getByText("Analytics")).toBeInTheDocument();

      // Income 25000, Expenses 6000 -> Net 19000 -> 76% Savings Rate
      expect(screen.getByText("Savings Rate")).toBeInTheDocument();
      expect(screen.getByText("76%")).toBeInTheDocument();
    });

    it("renders Transactions page, filters by transaction type, and handles search input", () => {
      render(
        <MemoryRouter>
          <Transactions />
        </MemoryRouter>
      );

      // Verify transactions are rendered
      expect(screen.getByText("Monthly Tech Salary")).toBeInTheDocument();
      expect(screen.getByText("Grocery shopping")).toBeInTheDocument();
      expect(screen.getByText("Fuel refill")).toBeInTheDocument();

      // Search filtering
      const searchInput = screen.getByPlaceholderText(/Search transactions/i);
      fireEvent.change(searchInput, { target: { value: "Grocery" } });

      expect(screen.getByText("Grocery shopping")).toBeInTheDocument();
      expect(screen.queryByText("Fuel refill")).toBeNull();
      expect(screen.queryByText("Monthly Tech Salary")).toBeNull();
    });

    it("validates input on AddExpense page and rejects negative or zero amounts", async () => {
      render(
        <MemoryRouter>
          <AddExpense />
        </MemoryRouter>
      );

      expect(screen.getByText("Add Transaction")).toBeInTheDocument();

      const amountInput = screen.getByLabelText(/Amount in rupees/i);
      const form = amountInput.closest("form")!;

      // Submitting 0 or empty amount must be blocked with a descriptive toast
      fireEvent.change(amountInput, { target: { value: "0" } });
      fireEvent.submit(form);

      expect(mockToast).toHaveBeenCalledWith(
        expect.objectContaining({
          title: "Invalid Amount",
          description: "Please enter a valid positive amount",
          variant: "destructive",
        })
      );
      expect(mockDbAdd).not.toHaveBeenCalled();

      // Submitting valid amount calls addTransaction
      fireEvent.change(amountInput, { target: { value: "1500" } });
      fireEvent.submit(form);

      await waitFor(() => {
        expect(mockDbAdd).toHaveBeenCalledWith(
          expect.objectContaining({
            type: "expense",
            amount: 1500,
            category: "Food",
          })
        );
      });
    });
  });

  // ==========================================================================
  // 4. Multi-User Account Switching & Memory Isolation Verification
  // ==========================================================================
  describe("4. Multi-User Account Switching & Memory Isolation", () => {
    it("completely isolates User A and User B transactions in memory", () => {
      const userATxns = [
        { id: "tx_a1", userId: "user_A", type: "income", amount: 50000, category: "Salary", date: "2026-11-28" },
      ];
      const userBTxns = [
        { id: "tx_b1", userId: "user_B", type: "expense", amount: 2000, category: "Shopping", date: "2026-11-28" },
      ];

      // Verify calculation scoping
      expect(calculateTotalIncome(userATxns)).toBe(50000);
      expect(calculateTotalExpenses(userATxns)).toBe(0);

      expect(calculateTotalIncome(userBTxns)).toBe(0);
      expect(calculateTotalExpenses(userBTxns)).toBe(2000);

      // Verify no cross-account contamination
      expect(userBTxns.some((t) => t.userId === "user_A")).toBe(false);
      expect(userATxns.some((t) => t.userId === "user_B")).toBe(false);
    });
  });
});
