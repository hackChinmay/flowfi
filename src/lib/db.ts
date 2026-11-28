import {
  collection,
  setDoc,
  getDocs,
  getDoc,
  query,
  where,
  updateDoc,
  deleteDoc,
  doc,
  orderBy,
  limit,
  startAfter,
  QueryConstraint,
  DocumentSnapshot
} from "firebase/firestore";
import { auth, db } from "./firebase";
import {
  roundCurrency,
  calculateTotalIncome,
  calculateTotalExpenses,
  calculateBalance
} from "./financial";

export type {
  Transaction,
  TransactionInput,
  TransactionUpdates,
  TransactionRecord,
  UserFinancialSummary,
  ReconciliationResult,
  AggregateSyncStatus
} from "@/types/transaction";

import type {
  Transaction,
  TransactionInput,
  TransactionUpdates,
  TransactionRecord,
  UserFinancialSummary,
  ReconciliationResult
} from "@/types/transaction";
import { logError } from "./errorHandler";

export {
  EXPENSE_CATEGORIES,
  INCOME_CATEGORIES,
  CATEGORY_CSS,
  CATEGORY_COLORS,
  CATEGORY_BG
} from "./categories";

/**
 * Standardized mapper from raw Firestore transaction document data to typed Transaction.
 * Normalizes dates, timestamps, amounts, categories, and descriptions consistently.
 */
export function mapDocToTransaction(id: string, data: Record<string, unknown>): Transaction {
  const rawDate = data.date || data.createdAt;
  let dateStr = new Date().toISOString();

  if (rawDate && typeof rawDate === "object" && "seconds" in (rawDate as Record<string, unknown>)) {
    dateStr = new Date((rawDate as { seconds: number }).seconds * 1000).toISOString();
  } else if (typeof rawDate === "string") {
    dateStr = rawDate;
  }

  return {
    id,
    userId: String(data.userId || ""),
    type: (data.type === "income" ? "income" : "expense") as "income" | "expense",
    amount: Number(data.amount || 0),
    category: String(data.category || "Other"),
    description: String(data.description || ""),
    date: dateStr,
  };
}

export interface PaginatedTransactionsResult {
  transactions: Transaction[];
  lastDoc: DocumentSnapshot | null;
  hasMore: boolean;
}

// Add transaction with enforced authenticated user ownership, monetary rounding, and idempotent creation
export const addTransaction = async (data: TransactionInput, expectedUid?: string): Promise<string> => {
  const currentUid = auth.currentUser?.uid;
  if (!currentUid) {
    throw new Error("Unauthorized: User must be signed in to add transactions");
  }
  if (expectedUid && currentUid !== expectedUid) {
    throw new Error("Account switched: Transaction aborted because authenticated session changed");
  }
  const safeAmount = roundCurrency(data.amount);
  if (safeAmount <= 0) {
    throw new Error("Invalid amount: Transaction amount must be greater than zero");
  }
  if (safeAmount > 1000000000) {
    throw new Error("Invalid amount: Transaction amount cannot exceed ₹100 Crore");
  }

  // Idempotency: use provided docId or generate a client-side UUID so retries never create duplicate documents
  const docId = data.id || crypto.randomUUID();
  const docRef = doc(db, "transactions", docId);

  await setDoc(docRef, {
    ...data,
    id: docId,
    amount: safeAmount,
    userId: currentUid,
  });

  return docId;
};

// Update transaction with authenticated owner enforcement and immutable field protection
export const updateTransaction = async (id: string, updates: TransactionUpdates, expectedUid?: string) => {
  const currentUid = auth.currentUser?.uid;
  if (!currentUid) {
    throw new Error("Unauthorized: User must be signed in to update transactions");
  }
  if (expectedUid && currentUid !== expectedUid) {
    throw new Error("Account switched: Update aborted because authenticated session changed");
  }
  if (!id || typeof id !== "string") {
    throw new Error("Invalid transaction ID");
  }
  const safeUpdates: Record<string, unknown> = { ...updates };
  // Guard immutable fields
  delete safeUpdates.userId;
  delete safeUpdates.createdAt;
  if (safeUpdates.amount !== undefined) {
    safeUpdates.amount = roundCurrency(safeUpdates.amount as number | string);
    if ((safeUpdates.amount as number) <= 0) {
      throw new Error("Invalid amount: Transaction amount must be greater than zero");
    }
  }
  await updateDoc(doc(db, "transactions", id), safeUpdates);
};

// Delete transaction
export const deleteTransaction = async (id: string, expectedUid?: string) => {
  const currentUid = auth.currentUser?.uid;
  if (!currentUid) {
    throw new Error("Unauthorized: User must be signed in to delete transactions");
  }
  if (expectedUid && currentUid !== expectedUid) {
    throw new Error("Account switched: Delete aborted because authenticated session changed");
  }
  if (!id || typeof id !== "string") {
    throw new Error("Invalid transaction ID");
  }
  await deleteDoc(doc(db, "transactions", id));
};

/**
 * Retrieves the maintained aggregate financial summary for a user.
 * Document path: /users/{userId}/aggregates/summary
 */
export const getUserFinancialSummary = async (userId: string): Promise<UserFinancialSummary | null> => {
  const currentUid = auth.currentUser?.uid;
  if (!currentUid || currentUid !== userId) {
    throw new Error("Unauthorized: Cannot access another user's financial summary");
  }
  const summaryRef = doc(db, "users", userId, "aggregates", "summary");
  const snap = await getDoc(summaryRef);
  if (!snap.exists()) {
    return null;
  }
  return snap.data() as UserFinancialSummary;
};

// Map of active synchronization promises per userId to guarantee sequential execution
const activeSyncPromises = new Map<string, Promise<UserFinancialSummary>>();
const pendingSyncScheduled = new Map<string, boolean>();

/**
 * Calculates raw aggregates from a transaction array with integer-paise math.
 */
export const calculateAggregatesFromTransactions = (
  userId: string,
  transactions: Transaction[],
  existingVersion: number = 0
): UserFinancialSummary => {
  const totalIncome = calculateTotalIncome(transactions);
  const totalExpenses = calculateTotalExpenses(transactions);
  const balance = calculateBalance(totalIncome, totalExpenses);

  const monthlyAggregates: Record<string, { income: number; expense: number }> = {};
  const categoryTotals: Record<string, number> = {};

  for (const txn of transactions) {
    const monthKey = txn.date.slice(0, 7); // e.g. "2026-11"
    if (!monthlyAggregates[monthKey]) {
      monthlyAggregates[monthKey] = { income: 0, expense: 0 };
    }
    if (txn.type === "income") {
      monthlyAggregates[monthKey].income = roundCurrency(monthlyAggregates[monthKey].income + txn.amount);
    } else {
      monthlyAggregates[monthKey].expense = roundCurrency(monthlyAggregates[monthKey].expense + txn.amount);
      categoryTotals[txn.category] = roundCurrency((categoryTotals[txn.category] || 0) + txn.amount);
    }
  }

  return {
    userId,
    totalIncome,
    totalExpenses,
    balance,
    transactionCount: transactions.length,
    monthlyAggregates,
    categoryTotals,
    version: existingVersion + 1,
    updatedAt: new Date().toISOString(),
  };
};

/**
 * Applies an incremental delta to an existing aggregate summary when offline or for optimistic updates.
 * Prevents corrupted totals when offline cache only has partial transactions.
 */
export const applyOfflineAggregateDelta = (
  current: UserFinancialSummary,
  action: "add" | "delete" | "update",
  transaction: Transaction,
  previousTransaction?: Transaction
): UserFinancialSummary => {
  let incomeDelta = 0;
  let expenseDelta = 0;
  let countDelta = 0;

  const monthKey = transaction.date.slice(0, 7);
  const prevMonthKey = previousTransaction ? previousTransaction.date.slice(0, 7) : monthKey;

  const monthlyAggregates: Record<string, { income: number; expense: number }> = {
    ...current.monthlyAggregates,
  };
  if (!monthlyAggregates[monthKey]) {
    monthlyAggregates[monthKey] = { income: 0, expense: 0 };
  }
  if (prevMonthKey && !monthlyAggregates[prevMonthKey]) {
    monthlyAggregates[prevMonthKey] = { income: 0, expense: 0 };
  }

  const categoryTotals: Record<string, number> = { ...current.categoryTotals };

  if (action === "add") {
    countDelta = 1;
    if (transaction.type === "income") {
      incomeDelta = transaction.amount;
      monthlyAggregates[monthKey].income = roundCurrency(
        (monthlyAggregates[monthKey].income || 0) + transaction.amount
      );
    } else {
      expenseDelta = transaction.amount;
      monthlyAggregates[monthKey].expense = roundCurrency(
        (monthlyAggregates[monthKey].expense || 0) + transaction.amount
      );
      categoryTotals[transaction.category] = roundCurrency(
        (categoryTotals[transaction.category] || 0) + transaction.amount
      );
    }
  } else if (action === "delete") {
    countDelta = -1;
    if (transaction.type === "income") {
      incomeDelta = -transaction.amount;
      monthlyAggregates[monthKey].income = roundCurrency(
        Math.max(0, (monthlyAggregates[monthKey].income || 0) - transaction.amount)
      );
    } else {
      expenseDelta = -transaction.amount;
      monthlyAggregates[monthKey].expense = roundCurrency(
        Math.max(0, (monthlyAggregates[monthKey].expense || 0) - transaction.amount)
      );
      categoryTotals[transaction.category] = roundCurrency(
        Math.max(0, (categoryTotals[transaction.category] || 0) - transaction.amount)
      );
    }
  } else if (action === "update" && previousTransaction) {
    countDelta = 0;
    // Revert previous transaction
    if (previousTransaction.type === "income") {
      incomeDelta -= previousTransaction.amount;
      monthlyAggregates[prevMonthKey].income = roundCurrency(
        Math.max(0, (monthlyAggregates[prevMonthKey].income || 0) - previousTransaction.amount)
      );
    } else {
      expenseDelta -= previousTransaction.amount;
      monthlyAggregates[prevMonthKey].expense = roundCurrency(
        Math.max(0, (monthlyAggregates[prevMonthKey].expense || 0) - previousTransaction.amount)
      );
      categoryTotals[previousTransaction.category] = roundCurrency(
        Math.max(0, (categoryTotals[previousTransaction.category] || 0) - previousTransaction.amount)
      );
    }
    // Apply new transaction
    if (transaction.type === "income") {
      incomeDelta += transaction.amount;
      monthlyAggregates[monthKey].income = roundCurrency(
        (monthlyAggregates[monthKey].income || 0) + transaction.amount
      );
    } else {
      expenseDelta += transaction.amount;
      monthlyAggregates[monthKey].expense = roundCurrency(
        (monthlyAggregates[monthKey].expense || 0) + transaction.amount
      );
      categoryTotals[transaction.category] = roundCurrency(
        (categoryTotals[transaction.category] || 0) + transaction.amount
      );
    }
  }

  const totalIncome = roundCurrency(Math.max(0, current.totalIncome + incomeDelta));
  const totalExpenses = roundCurrency(Math.max(0, current.totalExpenses + expenseDelta));
  const balance = calculateBalance(totalIncome, totalExpenses);

  return {
    ...current,
    totalIncome,
    totalExpenses,
    balance,
    transactionCount: Math.max(0, current.transactionCount + countDelta),
    monthlyAggregates,
    categoryTotals,
    version: (current.version || 0) + 1,
    updatedAt: new Date().toISOString(),
  };
};

/**
 * Re-computes and syncs the maintained user financial summary aggregate document.
 * Concurrency Protection:
 * - Employs a coalescing queue so simultaneous calls are serialized and never race.
 * - Protects against offline partial cache clobbering.
 * - Increments monotonic document version for optimistic verification.
 */
export const syncUserFinancialSummary = async (
  userId: string,
  options?: { lastMutationId?: string; allowPartial?: boolean }
): Promise<UserFinancialSummary> => {
  const currentUid = auth.currentUser?.uid;
  if (!currentUid || currentUid !== userId) {
    throw new Error("Unauthorized: Cannot modify another user's financial summary");
  }

  // If a sync is already actively executing for this user, mark a pending sync and await the current one
  if (activeSyncPromises.has(userId)) {
    pendingSyncScheduled.set(userId, true);
    await activeSyncPromises.get(userId);
    // If pending sync was scheduled, run exactly one coalesced follow-up
    if (pendingSyncScheduled.get(userId)) {
      pendingSyncScheduled.delete(userId);
      return syncUserFinancialSummary(userId, options);
    }
    const currentSummary = await getUserFinancialSummary(userId);
    if (currentSummary) return currentSummary;
  }

  const syncExecution = (async (): Promise<UserFinancialSummary> => {
    try {
      const summaryRef = doc(db, "users", userId, "aggregates", "summary");
      const existingSnap = await getDoc(summaryRef);
      const existingSummary = existingSnap.exists()
        ? (existingSnap.data() as UserFinancialSummary)
        : null;

      const q = query(
        collection(db, "transactions"),
        where("userId", "==", userId)
      );
      const snapshot = await getDocs(q);

      // Check if results were returned from offline cache
      const isFromCache = (snapshot as { metadata?: { fromCache?: boolean } }).metadata?.fromCache ?? false;

      // Offline Partial Cache Guard:
      // If served from cache and the number of returned docs is strictly less than existing transactionCount,
      // the local cache is incomplete (e.g. only 50 recent records cached out of 1000).
      // Overwriting with incomplete transactions would corrupt lifetime financial totals.
      if (
        isFromCache &&
        existingSummary &&
        existingSummary.transactionCount > snapshot.docs.length &&
        !options?.allowPartial
      ) {
        logError(
          new Error("Aborting full aggregate sync from incomplete offline cache to prevent data corruption"),
          { userId, cachedDocs: snapshot.docs.length, existingCount: existingSummary.transactionCount }
        );
        return {
          ...existingSummary,
          isPartial: true,
        };
      }

      const transactions = snapshot.docs.map(docSnap =>
        mapDocToTransaction(docSnap.id, docSnap.data())
      );

      const summary = calculateAggregatesFromTransactions(
        userId,
        transactions,
        existingSummary?.version ?? 0
      );

      if (options?.lastMutationId) {
        summary.lastMutationId = options.lastMutationId;
      }

      await setDoc(summaryRef, summary);
      return summary;
    } finally {
      activeSyncPromises.delete(userId);
    }
  })();

  activeSyncPromises.set(userId, syncExecution);
  return syncExecution;
};

/**
 * Reconciles the stored financial aggregate against raw transactions in Firestore.
 * Detects missing, stale, or malformed aggregates and safely rebuilds them on-demand.
 */
export const reconcileUserFinancialSummary = async (
  userId: string,
  options?: { forceRebuild?: boolean }
): Promise<ReconciliationResult> => {
  const currentUid = auth.currentUser?.uid;
  if (!currentUid || currentUid !== userId) {
    throw new Error("Unauthorized: Cannot reconcile another user's financial summary");
  }

  const summaryRef = doc(db, "users", userId, "aggregates", "summary");
  const existingSnap = await getDoc(summaryRef);
  const previousSummary = existingSnap.exists()
    ? (existingSnap.data() as UserFinancialSummary)
    : null;

  // Query all raw transactions for complete re-computation
  const q = query(
    collection(db, "transactions"),
    where("userId", "==", userId)
  );
  const snapshot = await getDocs(q);
  const transactions = snapshot.docs.map(docSnap =>
    mapDocToTransaction(docSnap.id, docSnap.data())
  );

  const expectedSummary = calculateAggregatesFromTransactions(
    userId,
    transactions,
    previousSummary?.version ?? 0
  );

  const discrepancies: string[] = [];

  if (!previousSummary) {
    discrepancies.push("Summary aggregate document does not exist");
  } else {
    if (previousSummary.transactionCount !== expectedSummary.transactionCount) {
      discrepancies.push(
        `Transaction count mismatch: stored ${previousSummary.transactionCount} vs actual ${expectedSummary.transactionCount}`
      );
    }
    if (Math.abs(previousSummary.totalIncome - expectedSummary.totalIncome) > 0.001) {
      discrepancies.push(
        `Total income mismatch: stored ${previousSummary.totalIncome} vs actual ${expectedSummary.totalIncome}`
      );
    }
    if (Math.abs(previousSummary.totalExpenses - expectedSummary.totalExpenses) > 0.001) {
      discrepancies.push(
        `Total expenses mismatch: stored ${previousSummary.totalExpenses} vs actual ${expectedSummary.totalExpenses}`
      );
    }
    if (Math.abs(previousSummary.balance - expectedSummary.balance) > 0.001) {
      discrepancies.push(
        `Balance mismatch: stored ${previousSummary.balance} vs actual ${expectedSummary.balance}`
      );
    }

    // Check monthly breakdown discrepancies
    const allMonths = new Set([
      ...Object.keys(previousSummary.monthlyAggregates || {}),
      ...Object.keys(expectedSummary.monthlyAggregates || {}),
    ]);
    for (const m of allMonths) {
      const prevM = previousSummary.monthlyAggregates?.[m] || { income: 0, expense: 0 };
      const expM = expectedSummary.monthlyAggregates?.[m] || { income: 0, expense: 0 };
      if (Math.abs(prevM.income - expM.income) > 0.001 || Math.abs(prevM.expense - expM.expense) > 0.001) {
        discrepancies.push(`Monthly cashflow mismatch for month ${m}`);
      }
    }

    // Check category totals discrepancies
    const allCategories = new Set([
      ...Object.keys(previousSummary.categoryTotals || {}),
      ...Object.keys(expectedSummary.categoryTotals || {}),
    ]);
    for (const cat of allCategories) {
      const prevCat = previousSummary.categoryTotals?.[cat] || 0;
      const expCat = expectedSummary.categoryTotals?.[cat] || 0;
      if (Math.abs(prevCat - expCat) > 0.001) {
        discrepancies.push(`Category total mismatch for category ${cat}`);
      }
    }
  }

  const isConsistent = discrepancies.length === 0;
  let repaired = false;

  if (!isConsistent || options?.forceRebuild) {
    expectedSummary.reconciledAt = new Date().toISOString();
    await setDoc(summaryRef, expectedSummary);
    repaired = true;
  }

  return {
    isConsistent,
    discrepancies,
    repaired,
    previousSummary,
    reconciledSummary: repaired ? expectedSummary : (previousSummary || expectedSummary),
  };
};

// Get transactions for a user scoped to authenticated user
export const getTransactions = async (userId: string) => {
  const currentUid = auth.currentUser?.uid;
  if (!currentUid || currentUid !== userId) {
    throw new Error("Unauthorized: Cannot access another user's transactions");
  }
  const q = query(
    collection(db, "transactions"),
    where("userId", "==", userId)
  );

  const snapshot = await getDocs(q);
  return snapshot.docs.map(doc => ({
    id: doc.id,
    ...doc.data()
  }));
};

// Optimized query: Fetch recent transactions scoped to user with limit
export const getRecentTransactions = async (userId: string, count: number = 5): Promise<Transaction[]> => {
  const currentUid = auth.currentUser?.uid;
  if (!currentUid || currentUid !== userId) {
    throw new Error("Unauthorized: Cannot access another user's transactions");
  }
  try {
    const q = query(
      collection(db, "transactions"),
      where("userId", "==", userId),
      orderBy("date", "desc"),
      limit(count)
    );
    const snapshot = await getDocs(q);
    return snapshot.docs.map(doc => mapDocToTransaction(doc.id, doc.data()));
  } catch (err: unknown) {
    // Graceful fallback if composite index is still building
    const errMsg = (err as Error)?.message || String(err);
    console.warn("Falling back to client-filtered recent transactions:", errMsg);
    const q = query(collection(db, "transactions"), where("userId", "==", userId));
    const snapshot = await getDocs(q);
    const docs = snapshot.docs.map(doc => mapDocToTransaction(doc.id, doc.data()));
    docs.sort((a, b) => {
      const timeA = new Date(a.date || 0).getTime();
      const timeB = new Date(b.date || 0).getTime();
      if (timeB !== timeA) return timeB - timeA;
      return b.id.localeCompare(a.id);
    });
    return docs.slice(0, count);
  }
};

// Optimized query: Server-side pagination with limit and startAfter cursor
export const getPaginatedTransactions = async (
  userId: string,
  pageSize: number = 20,
  lastDoc?: DocumentSnapshot | null,
  typeFilter?: "income" | "expense",
  categoryFilter?: string
): Promise<PaginatedTransactionsResult> => {
  const currentUid = auth.currentUser?.uid;
  if (!currentUid || currentUid !== userId) {
    throw new Error("Unauthorized: Cannot access another user's transactions");
  }
  try {
    const constraints: QueryConstraint[] = [
      where("userId", "==", userId),
    ];
    if (typeFilter) {
      constraints.push(where("type", "==", typeFilter));
    }
    if (categoryFilter) {
      constraints.push(where("category", "==", categoryFilter));
    }
    constraints.push(orderBy("date", "desc"));
    if (lastDoc) {
      constraints.push(startAfter(lastDoc));
    }
    // Fetch pageSize + 1 to reliably determine hasMore without an extra empty roundtrip
    constraints.push(limit(pageSize + 1));

    const q = query(collection(db, "transactions"), ...constraints);
    const snapshot = await getDocs(q);
    const hasMore = snapshot.docs.length > pageSize;
    const pageDocs = hasMore ? snapshot.docs.slice(0, pageSize) : snapshot.docs;
    const mapped = pageDocs.map(doc => mapDocToTransaction(doc.id, doc.data()));

    return {
      transactions: mapped,
      lastDoc: pageDocs.length > 0 ? pageDocs[pageDocs.length - 1] : null,
      hasMore,
    };
  } catch (err: unknown) {
    const errMsg = (err as Error)?.message || String(err);
    console.warn("Falling back to client-filtered paginated transactions:", errMsg);
    const q = query(collection(db, "transactions"), where("userId", "==", userId));
    const snapshot = await getDocs(q);
    let docs = snapshot.docs.map(doc => mapDocToTransaction(doc.id, doc.data()));
    if (typeFilter) {
      docs = docs.filter((d) => d.type === typeFilter);
    }
    if (categoryFilter) {
      docs = docs.filter((d) => d.category === categoryFilter);
    }
    docs.sort((a, b) => {
      const timeA = new Date(a.date || 0).getTime();
      const timeB = new Date(b.date || 0).getTime();
      if (timeB !== timeA) return timeB - timeA;
      return b.id.localeCompare(a.id);
    });
    let startIndex = 0;
    if (lastDoc) {
      const idx = docs.findIndex(d => d.id === lastDoc.id);
      if (idx !== -1) {
        startIndex = idx + 1;
      }
    }
    const pageItems = docs.slice(startIndex, startIndex + pageSize);
    const lastItem = pageItems[pageItems.length - 1];
    const newLastDoc = lastItem ? snapshot.docs.find(d => d.id === lastItem.id) || null : null;
    return {
      transactions: pageItems,
      lastDoc: newLastDoc,
      hasMore: startIndex + pageSize < docs.length
    };
  }
};

// Optimized query: Date range filtering (for monthly and yearly reports)
export const getTransactionsByDateRange = async (
  userId: string,
  startDate: string,
  endDate: string
): Promise<Transaction[]> => {
  const currentUid = auth.currentUser?.uid;
  if (!currentUid || currentUid !== userId) {
    throw new Error("Unauthorized: Cannot access another user's transactions");
  }
  try {
    const q = query(
      collection(db, "transactions"),
      where("userId", "==", userId),
      where("date", ">=", startDate),
      where("date", "<=", endDate),
      orderBy("date", "desc")
    );
    const snapshot = await getDocs(q);
    return snapshot.docs.map(doc => mapDocToTransaction(doc.id, doc.data()));
  } catch (err: unknown) {
    const errMsg = (err as Error)?.message || String(err);
    console.warn("Falling back to client-filtered date range:", errMsg);
    const q = query(collection(db, "transactions"), where("userId", "==", userId));
    const snapshot = await getDocs(q);
    const docs = snapshot.docs.map(doc => mapDocToTransaction(doc.id, doc.data()));
    const startMs = new Date(startDate).getTime();
    const endMs = new Date(endDate).getTime();
    return docs.filter((d) => {
      const t = new Date(d.date || 0).getTime();
      return t >= startMs && t <= endMs;
    });
  }
};

// Optimized query: Monthly transactions helper
export const getMonthlyTransactions = async (userId: string, year: number, month: number) => {
  const startDate = new Date(year, month, 1, 0, 0, 0, 0).toISOString();
  const endDate = new Date(year, month + 1, 0, 23, 59, 59, 999).toISOString();
  return getTransactionsByDateRange(userId, startDate, endDate);
};
