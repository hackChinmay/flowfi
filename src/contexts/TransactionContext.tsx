import React, { createContext, useContext, useState, useEffect, ReactNode, useCallback, useMemo } from "react";
import { collection, onSnapshot, query, where, orderBy, limit, doc } from "firebase/firestore";
import { db } from "@/lib/firebase";
import { useAuth } from "./AuthContext";
import {
  addTransaction as dbAddTransaction,
  updateTransaction as dbUpdateTransaction,
  deleteTransaction as dbDeleteTransaction,
  syncUserFinancialSummary,
  reconcileUserFinancialSummary,
  applyOfflineAggregateDelta,
  mapDocToTransaction,
  TransactionInput,
  TransactionUpdates,
  UserFinancialSummary,
  ReconciliationResult,
  AggregateSyncStatus
} from "@/lib/db";
import { getErrorMessage, logError, withRetry } from "@/lib/errorHandler";
import type { Transaction } from "@/lib/storage";

const RECENT_TRANSACTIONS_LIMIT = 50;

interface TransactionContextType {
  transactions: Transaction[];
  summary: UserFinancialSummary | null;
  loading: boolean;
  error: string | null;
  syncStatus: AggregateSyncStatus;
  addTransaction: (data: TransactionInput) => Promise<string>;
  updateTransaction: (id: string, updates: TransactionUpdates) => Promise<void>;
  deleteTransaction: (id: string) => Promise<void>;
  reconcileAggregates: (options?: { forceRebuild?: boolean }) => Promise<ReconciliationResult>;
  refresh: () => void;
}

const TransactionContext = createContext<TransactionContextType | null>(null);

export function TransactionProvider({ children }: { children: ReactNode }) {
  const { user } = useAuth();
  const [transactions, setTransactions] = useState<Transaction[]>([]);
  const [summary, setSummary] = useState<UserFinancialSummary | null>(null);
  const [loading, setLoading] = useState<boolean>(true);
  const [error, setError] = useState<string | null>(null);
  const [syncStatus, setSyncStatus] = useState<AggregateSyncStatus>("idle");
  const [pendingSync, setPendingSync] = useState<boolean>(false);
  const [retryTrigger, setRetryTrigger] = useState<number>(0);

  const refresh = useCallback(() => {
    setLoading(true);
    setError(null);
    setRetryTrigger((prev) => prev + 1);
  }, []);

  // Online network recovery listener: automatically re-sync pending/stale aggregates
  useEffect(() => {
    const handleOnline = async () => {
      if (user?.uid && (syncStatus === "error" || syncStatus === "stale" || pendingSync)) {
        try {
          setSyncStatus("syncing");
          const synced = await syncUserFinancialSummary(user.uid);
          setSummary(synced);
          setSyncStatus("synced");
          setPendingSync(false);
        } catch (err) {
          logError(err, { operation: "handleOnline_sync", userId: user.uid });
          setSyncStatus("error");
        }
      }
    };

    window.addEventListener("online", handleOnline);
    return () => window.removeEventListener("online", handleOnline);
  }, [user?.uid, syncStatus, pendingSync]);

  useEffect(() => {
    // Clean up and clear data immediately on logout or if user is unauthenticated
    if (!user?.uid) {
      setTransactions([]);
      setSummary(null);
      setLoading(false);
      setError(null);
      setSyncStatus("idle");
      setPendingSync(false);
      return;
    }

    // Immediately isolate accounts: purge previous user's transactions before attaching new listeners
    setTransactions([]);
    setSummary(null);
    setLoading(true);
    setError(null);
    setSyncStatus("syncing");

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
          setSyncStatus("synced");
        } else {
          // Lazy initialization if summary doc does not exist yet
          try {
            setSyncStatus("syncing");
            const synced = await syncUserFinancialSummary(activeUid);
            if (isSubscribed && user?.uid === activeUid) {
              setSummary(synced);
              setSyncStatus("synced");
            }
          } catch {
            // Ignored in offline or mock test environment
            if (isSubscribed && user?.uid === activeUid) {
              setSyncStatus("idle");
            }
          }
        }
      },
      (err) => {
        if (!isSubscribed || user?.uid !== activeUid) {
          return;
        }
        // Non-blocking error logging for summary
        logError(err, { operation: "onSnapshot_summary", userId: activeUid });
        setSyncStatus("error");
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
        setSyncStatus("syncing");
        const synced = await syncUserFinancialSummary(activeUid);
        if (user?.uid === activeUid) {
          setSummary(synced);
          setSyncStatus("synced");
          setPendingSync(false);
        }
      } catch (syncErr) {
        logError(syncErr, { operation: "addTransaction_sync", userId: activeUid });
        if (user?.uid === activeUid) {
          setSyncStatus("stale");
          setPendingSync(true);
          setSummary((prev) => {
            if (!prev) return null;
            return applyOfflineAggregateDelta(prev, "add", {
              id: docId,
              userId: activeUid,
              amount: Number(data.amount),
              type: data.type,
              category: data.category,
              description: data.description || "",
              date: typeof data.date === "string" ? data.date : new Date().toISOString(),
            });
          });
        }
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
        setSyncStatus("syncing");
        const synced = await syncUserFinancialSummary(activeUid);
        if (user?.uid === activeUid) {
          setSummary(synced);
          setSyncStatus("synced");
          setPendingSync(false);
        }
      } catch (syncErr) {
        logError(syncErr, { operation: "updateTransaction_sync", id });
        if (user?.uid === activeUid) {
          setSyncStatus("stale");
          setPendingSync(true);
        }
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
      // Find deleted record for potential offline delta subtraction
      const deletedRecord = transactions.find((t) => t.id === id);
      await withRetry(() => dbDeleteTransaction(id, activeUid), { maxRetries: 2 });
      try {
        setSyncStatus("syncing");
        const synced = await syncUserFinancialSummary(activeUid);
        if (user?.uid === activeUid) {
          setSummary(synced);
          setSyncStatus("synced");
          setPendingSync(false);
        }
      } catch (syncErr) {
        logError(syncErr, { operation: "deleteTransaction_sync", id });
        if (user?.uid === activeUid) {
          setSyncStatus("stale");
          setPendingSync(true);
          if (deletedRecord) {
            setSummary((prev) => {
              if (!prev) return null;
              return applyOfflineAggregateDelta(prev, "delete", deletedRecord);
            });
          }
        }
      }
    } catch (err) {
      logError(err, { operation: "deleteTransaction", id });
      throw err;
    }
  }, [user?.uid, transactions]);

  const reconcileAggregates = useCallback(async (options?: { forceRebuild?: boolean }): Promise<ReconciliationResult> => {
    const activeUid = user?.uid;
    if (!activeUid) {
      throw new Error("Unauthorized: Cannot reconcile aggregates without an active session");
    }
    setSyncStatus("syncing");
    try {
      const result = await reconcileUserFinancialSummary(activeUid, options);
      if (user?.uid === activeUid) {
        setSummary(result.reconciledSummary);
        setSyncStatus("synced");
        setPendingSync(false);
      }
      return result;
    } catch (err) {
      logError(err, { operation: "reconcileAggregates", userId: activeUid });
      if (user?.uid === activeUid) {
        setSyncStatus("error");
      }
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
      syncStatus,
      addTransaction,
      updateTransaction,
      deleteTransaction,
      reconcileAggregates,
      refresh,
    }),
    [transactions, summary, loading, error, syncStatus, addTransaction, updateTransaction, deleteTransaction, reconcileAggregates, refresh]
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
