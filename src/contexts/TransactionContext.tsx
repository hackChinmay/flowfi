import React, { createContext, useContext, useState, useEffect, ReactNode, useCallback, useMemo } from "react";
import { collection, onSnapshot, query, where, orderBy, limit, doc } from "firebase/firestore";
import { db } from "@/lib/firebase";
import { useAuth } from "./AuthContext";
import {
  addTransaction as dbAddTransaction,
  updateTransaction as dbUpdateTransaction,
  deleteTransaction as dbDeleteTransaction,
  syncUserFinancialSummary,
  mapDocToTransaction,
  TransactionInput,
  TransactionUpdates,
  UserFinancialSummary,
} from "@/lib/db";
import { getErrorMessage, logError, withRetry } from "@/lib/errorHandler";
import type { Transaction } from "@/lib/storage";

const RECENT_TRANSACTIONS_LIMIT = 50;

interface TransactionContextType {
  transactions: Transaction[];
  summary: UserFinancialSummary | null;
  loading: boolean;
  error: string | null;
  addTransaction: (data: TransactionInput) => Promise<string>;
  updateTransaction: (id: string, updates: TransactionUpdates) => Promise<void>;
  deleteTransaction: (id: string) => Promise<void>;
  refresh: () => void;
}

const TransactionContext = createContext<TransactionContextType | null>(null);

export function TransactionProvider({ children }: { children: ReactNode }) {
  const { user } = useAuth();
  const [transactions, setTransactions] = useState<Transaction[]>([]);
  const [summary, setSummary] = useState<UserFinancialSummary | null>(null);
  const [loading, setLoading] = useState<boolean>(true);
  const [error, setError] = useState<string | null>(null);
  const [retryTrigger, setRetryTrigger] = useState<number>(0);

  const refresh = useCallback(() => {
    setLoading(true);
    setError(null);
    setRetryTrigger((prev) => prev + 1);
  }, []);

  useEffect(() => {
    // Clean up and clear data immediately on logout or if user is unauthenticated
    if (!user?.uid) {
      setTransactions([]);
      setSummary(null);
      setLoading(false);
      setError(null);
      return;
    }

    // Immediately isolate accounts: purge previous user's transactions before attaching new listeners
    setTransactions([]);
    setSummary(null);
    setLoading(true);
    setError(null);

    const activeUid = user.uid;
    let isSubscribed = true;

    // 1. Bounded real-time listener for recent transactions (limited to 50 records)
    const q = query(
      collection(db, "transactions"),
      where("userId", "==", activeUid),
      orderBy("date", "desc"),
      limit(RECENT_TRANSACTIONS_LIMIT)
    );

    const unsubscribeTxns = onSnapshot(
      q,
      (snapshot) => {
        // Discard late-arriving snapshots if component unmounted or active user switched
        if (!isSubscribed || user?.uid !== activeUid) {
          return;
        }

        const rawDocs = snapshot.docs.map((docSnap) =>
          mapDocToTransaction(docSnap.id, docSnap.data())
        );

        if (isSubscribed && user?.uid === activeUid) {
          setTransactions(rawDocs);
          setError(null);
          setLoading(false);
        }
      },
      (err) => {
        if (!isSubscribed || user?.uid !== activeUid) {
          return;
        }
        logError(err, { operation: "onSnapshot_transactions_bounded", userId: activeUid });
        setError(getErrorMessage(err));
        setLoading(false);
      }
    );

    // 2. Real-time listener for maintained user financial summary aggregate document
    const summaryRef = doc(db, "users", activeUid, "aggregates", "summary");
    const unsubscribeSummary = onSnapshot(
      summaryRef,
      async (snap) => {
        if (!isSubscribed || user?.uid !== activeUid) {
          return;
        }
        if (snap.exists()) {
          setSummary(snap.data() as UserFinancialSummary);
        } else {
          // Lazy initialization if summary doc does not exist yet
          try {
            const synced = await syncUserFinancialSummary(activeUid);
            if (isSubscribed && user?.uid === activeUid) {
              setSummary(synced);
            }
          } catch {
            // Ignored in offline or mock test environment
          }
        }
      },
      (err) => {
        if (!isSubscribed || user?.uid !== activeUid) {
          return;
        }
        // Non-blocking error logging for summary
        logError(err, { operation: "onSnapshot_summary", userId: activeUid });
      }
    );

    return () => {
      isSubscribed = false;
      unsubscribeTxns();
      unsubscribeSummary();
    };
  }, [user?.uid, retryTrigger]);

  const addTransaction = useCallback(async (data: TransactionInput): Promise<string> => {
    const activeUid = user?.uid;
    if (!activeUid) {
      throw new Error("Unauthorized: Cannot add transaction without an active session");
    }
    try {
      const docId = await withRetry(() => dbAddTransaction(data, activeUid), { maxRetries: 2 });
      try {
        const synced = await syncUserFinancialSummary(activeUid);
        setSummary(synced);
      } catch {
        // Non-blocking aggregate sync
      }
      return docId;
    } catch (err) {
      logError(err, { operation: "addTransaction", amount: data?.amount });
      throw err;
    }
  }, [user?.uid]);

  const updateTransaction = useCallback(async (id: string, updates: TransactionUpdates) => {
    const activeUid = user?.uid;
    if (!activeUid) {
      throw new Error("Unauthorized: Cannot update transaction without an active session");
    }
    try {
      await withRetry(() => dbUpdateTransaction(id, updates, activeUid), { maxRetries: 2 });
      try {
        const synced = await syncUserFinancialSummary(activeUid);
        setSummary(synced);
      } catch {
        // Non-blocking aggregate sync
      }
    } catch (err) {
      logError(err, { operation: "updateTransaction", id });
      throw err;
    }
  }, [user?.uid]);

  const deleteTransaction = useCallback(async (id: string) => {
    const activeUid = user?.uid;
    if (!activeUid) {
      throw new Error("Unauthorized: Cannot delete transaction without an active session");
    }
    try {
      await withRetry(() => dbDeleteTransaction(id, activeUid), { maxRetries: 2 });
      try {
        const synced = await syncUserFinancialSummary(activeUid);
        setSummary(synced);
      } catch {
        // Non-blocking aggregate sync
      }
    } catch (err) {
      logError(err, { operation: "deleteTransaction", id });
      throw err;
    }
  }, [user?.uid]);

  // Memoize context value to prevent downstream consumers from re-rendering unless data changes
  const contextValue = useMemo(
    () => ({
      transactions,
      summary,
      loading,
      error,
      addTransaction,
      updateTransaction,
      deleteTransaction,
      refresh,
    }),
    [transactions, summary, loading, error, addTransaction, updateTransaction, deleteTransaction, refresh]
  );

  return (
    <TransactionContext.Provider value={contextValue}>
      {children}
    </TransactionContext.Provider>
  );
}

export function useTransactions() {
  const ctx = useContext(TransactionContext);
  if (!ctx) {
    throw new Error("useTransactions must be used within TransactionProvider");
  }
  return ctx;
}
