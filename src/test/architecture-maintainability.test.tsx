import { describe, it, expect, vi } from "vitest";
import React from "react";
import { render, screen, fireEvent } from "@testing-library/react";
import {
  EXPENSE_CATEGORIES,
  INCOME_CATEGORIES,
  CATEGORY_CSS,
  getCategoryIcon,
  getCategoryBadgeClass,
} from "@/lib/categories";
import {
  EXPENSE_CATEGORIES as DB_EXPENSE,
  INCOME_CATEGORIES as DB_INCOME,
  CATEGORY_CSS as DB_CSS,
} from "@/lib/db";
import {
  EXPENSE_CATEGORIES as STORAGE_EXPENSE,
  INCOME_CATEGORIES as STORAGE_INCOME,
  CATEGORY_CSS as STORAGE_CSS,
} from "@/lib/storage";
import {
  validateTransactionAmount,
  MAX_TRANSACTION_AMOUNT,
} from "@/lib/validation";
import {
  calculateFinancialMood,
  generatePersonalizedTips,
} from "@/lib/insights";
import { ErrorRetryBanner } from "@/components/ErrorRetryBanner";

describe("FlowFi Correction 12: Architecture & Maintainability Verification", () => {

  describe("1. Category Registry & Presentation Separation", () => {
    it("ensures categories in categories.ts are authoritative and match re-exports", () => {
      expect(DB_EXPENSE).toBe(EXPENSE_CATEGORIES);
      expect(DB_INCOME).toBe(INCOME_CATEGORIES);
      expect(DB_CSS).toBe(CATEGORY_CSS);

      expect(STORAGE_EXPENSE).toBe(EXPENSE_CATEGORIES);
      expect(STORAGE_INCOME).toBe(INCOME_CATEGORIES);
      expect(STORAGE_CSS).toBe(CATEGORY_CSS);
    });

    it("returns correct emoji icons for standard expense and income categories", () => {
      expect(getCategoryIcon("Food", "expense")).toBe("🍕");
      expect(getCategoryIcon("Transport", "expense")).toBe("🚗");
      expect(getCategoryIcon("Salary", "income")).toBe("💰");
      expect(getCategoryIcon("Freelance", "income")).toBe("💻");
      expect(getCategoryIcon("UnknownCategory", "expense")).toBe("📦");
    });

    it("returns valid badge styling classes for categories", () => {
      expect(getCategoryBadgeClass("Food")).toContain("cat-food");
      expect(getCategoryBadgeClass("Salary")).toContain("cat-salary");
      expect(getCategoryBadgeClass("NonExistent")).toBe("bg-muted text-muted-foreground");
    });
  });

  describe("2. Centralized Input Validation Engine", () => {
    it("validates positive monetary amounts with 2-decimal precision", () => {
      const res = validateTransactionAmount("1500.50");
      expect(res.isValid).toBe(true);
      expect(res.sanitizedAmount).toBe(1500.5);
      expect(res.error).toBeUndefined();
    });

    it("rejects zero, negative amounts, and invalid inputs", () => {
      expect(validateTransactionAmount(0).isValid).toBe(false);
      expect(validateTransactionAmount(-500).isValid).toBe(false);
      expect(validateTransactionAmount("abc").isValid).toBe(false);
      expect(validateTransactionAmount("").isValid).toBe(false);
      expect(validateTransactionAmount(null).isValid).toBe(false);
      expect(validateTransactionAmount(undefined).isValid).toBe(false);
    });

    it("strictly enforces maximum transaction ceiling of ₹100 Crore", () => {
      const validMax = validateTransactionAmount(MAX_TRANSACTION_AMOUNT);
      expect(validMax.isValid).toBe(true);
      expect(validMax.sanitizedAmount).toBe(1000000000);

      const excessive = validateTransactionAmount(MAX_TRANSACTION_AMOUNT + 1);
      expect(excessive.isValid).toBe(false);
      expect(excessive.error).toBe("Amount cannot exceed ₹100 Crore");
    });
  });

  describe("3. Financial Insights & Mood Calculation", () => {
    it("computes happy mood for strong savers (expense ratio < 0.4)", () => {
      const mood = calculateFinancialMood(0.3, 3000, 10000);
      expect(mood.emoji).toBe("happy");
      expect(mood.label).toContain("saving well");
    });

    it("computes neutral mood for balanced spenders (expense ratio between 0.4 and 0.75)", () => {
      const mood = calculateFinancialMood(0.6, 6000, 10000);
      expect(mood.emoji).toBe("neutral");
      expect(mood.label).toContain("balanced");
    });

    it("computes stressed mood for high spenders (expense ratio >= 0.75)", () => {
      const mood = calculateFinancialMood(0.85, 8500, 10000);
      expect(mood.emoji).toBe("stressed");
      expect(mood.label).toContain("Watch your spending");
    });

    it("flags overspending alert when monthly budget limit is breached", () => {
      const mood = calculateFinancialMood(0.8, 12000, 10000);
      expect(mood.emoji).toBe("stressed");
      expect(mood.label).toContain("Overspending alert");
    });

    it("generates tailored saving tips for food, shopping, and high-ratio scenarios", () => {
      const tips = generatePersonalizedTips({
        totalIncome: 100000,
        totalExpenses: 85000,
        expenseRatio: 0.85,
        topCategory: "Food",
        hasSavingsGoal: false,
        dayIndex: 0,
      });

      expect(tips.some((t) => t.title.includes("High Expenses Alert"))).toBe(true);
      expect(tips.some((t) => t.title.includes("Meal Prep"))).toBe(true);
      expect(tips.some((t) => t.title.includes("Set a Savings Goal"))).toBe(true);
      expect(tips.some((t) => t.title.includes("Avoid Credit Card Debt"))).toBe(true);
    });
  });

  describe("4. ErrorRetryBanner Component", () => {
    it("renders error message and responds to retry button clicks", () => {
      const onRetry = vi.fn();
      render(<ErrorRetryBanner error="Network connection dropped" onRetry={onRetry} />);

      expect(screen.getByRole("alert")).toBeInTheDocument();
      expect(screen.getByText("Network connection dropped")).toBeInTheDocument();

      const retryBtn = screen.getByRole("button", { name: "Retry loading transactions" });
      fireEvent.click(retryBtn);
      expect(onRetry).toHaveBeenCalledTimes(1);
    });

    it("renders nothing when error is null", () => {
      const onRetry = vi.fn();
      const { container } = render(<ErrorRetryBanner error={null} onRetry={onRetry} />);
      expect(container.firstChild).toBeNull();
    });
  });
});
