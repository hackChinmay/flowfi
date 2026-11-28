/**
 * FlowFi Transaction Types & Data Contracts
 */

export interface Transaction {
  id: string;
  userId: string;
  type: "income" | "expense";
  amount: number;
  category: string;
  description: string;
  date: string;
}

export interface TransactionInput {
  id?: string;
  userId?: string;
  amount: number | string;
  type: "income" | "expense";
  category: string;
  description?: string;
  date?: string | Date;
  createdAt?: unknown;
}

export type TransactionUpdates = Partial<Omit<TransactionInput, "userId" | "createdAt">> & {
  userId?: never;
  createdAt?: never;
};

export interface TransactionRecord {
  id: string;
  userId?: string;
  amount?: number;
  type?: string;
  category?: string;
  description?: string;
  date?: string;
  createdAt?: unknown;
  [key: string]: unknown;
}

/**
 * Maintained Aggregate Summary Document Contract
 * Stored at /users/{userId}/aggregates/summary
 */
export interface UserFinancialSummary {
  userId: string;
  totalIncome: number;
  totalExpenses: number;
  balance: number;
  transactionCount: number;
  monthlyAggregates: Record<string, { income: number; expense: number }>;
  categoryTotals: Record<string, number>;
  updatedAt: string;
  version?: number;
  lastMutationId?: string;
  reconciledAt?: string;
  isPartial?: boolean;
}

export interface ReconciliationResult {
  isConsistent: boolean;
  discrepancies: string[];
  repaired: boolean;
  previousSummary: UserFinancialSummary | null;
  reconciledSummary: UserFinancialSummary;
}

export type AggregateSyncStatus = "idle" | "syncing" | "synced" | "stale" | "error";
