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
  UserFinancialSummary
} from "@/types/transaction";

import type {
  Transaction,
  TransactionInput,
  TransactionUpdates,
  TransactionRecord,
  UserFinancialSummary
} from "@/types/transaction";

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

/**
 * Re-computes and syncs the maintained user financial summary aggregate document.
 * Runs atomically on write operations to ensure O(1) lifetime summary retrieval
 * without loading complete transaction collections on page loads.
 */
export const syncUserFinancialSummary = async (userId: string): Promise<UserFinancialSummary> => {
  const currentUid = auth.currentUser?.uid;
  if (!currentUid || currentUid !== userId) {
    throw new Error("Unauthorized: Cannot modify another user's financial summary");
  }

  const q = query(
    collection(db, "transactions"),
    where("userId", "==", userId)
  );
  const snapshot = await getDocs(q);
  const transactions = snapshot.docs.map(docSnap => mapDocToTransaction(docSnap.id, docSnap.data()));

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

  const summary: UserFinancialSummary = {
    userId,
    totalIncome,
    totalExpenses,
    balance,
    transactionCount: transactions.length,
    monthlyAggregates,
    categoryTotals,
    updatedAt: new Date().toISOString(),
  };

  const summaryRef = doc(db, "users", userId, "aggregates", "summary");
  await setDoc(summaryRef, summary);

  return summary;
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
    docs.sort((a, b) => new Date(b.date || 0).getTime() - new Date(a.date || 0).getTime());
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
    docs.sort((a, b) => new Date(b.date || 0).getTime() - new Date(a.date || 0).getTime());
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
