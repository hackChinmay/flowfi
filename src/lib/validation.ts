/**
 * FlowFi Form & Financial Input Validation Engine
 * 
 * Provides unified, reusable validation for financial transactions,
 * limits, and user profiles.
 */

import { roundCurrency } from "./financial";

export const MAX_TRANSACTION_AMOUNT = 1000000000; // ₹100 Crore

export interface AmountValidationResult {
  isValid: boolean;
  error?: string;
  sanitizedAmount?: number;
}

/**
 * Validates a monetary input amount for transactions and limits.
 */
export function validateTransactionAmount(
  rawAmount: number | string | null | undefined
): AmountValidationResult {
  if (rawAmount === null || rawAmount === undefined || rawAmount === "") {
    return {
      isValid: false,
      error: "Please enter a valid positive amount",
    };
  }

  const parsed = roundCurrency(rawAmount);

  if (isNaN(parsed) || parsed <= 0) {
    return {
      isValid: false,
      error: "Please enter a valid positive amount",
    };
  }

  if (parsed > MAX_TRANSACTION_AMOUNT) {
    return {
      isValid: false,
      error: "Amount cannot exceed ₹100 Crore",
    };
  }

  return {
    isValid: true,
    sanitizedAmount: parsed,
  };
}
