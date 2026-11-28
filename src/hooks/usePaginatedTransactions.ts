import { useState, useEffect, useCallback, useRef } from "react";
import type { DocumentSnapshot } from "firebase/firestore";
import { useAuth } from "@/contexts/AuthContext";
import { auth } from "@/lib/firebase";
import { getPaginatedTransactions } from "@/lib/db";
import type { Transaction } from "@/types/transaction";
import { getErrorMessage, logError } from "@/lib/errorHandler";

export interface UsePaginatedTransactionsOptions {
  pageSize?: number;
  typeFilter?: "all" | "income" | "expense";
  categoryFilter?: string;
  fallbackTransactions?: Transaction[];
}

export interface UsePaginatedTransactionsReturn {
  transactions: Transaction[];
  loading: boolean;
  loadingMore: boolean;
  error: string | null;
  hasMore: boolean;
  loadMore: () => Promise<void>;
  refresh: () => Promise<void>;
  removeTransaction: (id: string) => void;
  updateTransactionLocal: (id: string, updates: Partial<Transaction>) => void;
  prependTransaction: (txn: Transaction) => void;
}

/**
 * Custom hook for resilient server-side Firestore cursor pagination.
 *
 * Provides bounded transaction page retrieval using Firestore startAfter cursors,
 * stable chronological ordering, duplicate-prevention, concurrency guards,
 * and immediate session isolation on account switch/logout.
 */
export function usePaginatedTransactions(
  options: UsePaginatedTransactionsOptions = {}
): UsePaginatedTransactionsReturn {
  const { pageSize = 20, typeFilter = "all", categoryFilter, fallbackTransactions } = options;
  const { user } = useAuth();

  const fallbackTransactionsRef = useRef(fallbackTransactions);
  useEffect(() => {
    fallbackTransactionsRef.current = fallbackTransactions;
  }, [fallbackTransactions]);

  // Track known fallback IDs to detect newly arrived transactions from real-time listener
  const prevFallbackIdsRef = useRef<Set<string>>(
    new Set((fallbackTransactions || []).map((t) => t.id))
  );

  // Initialize with fallback transactions if available to prevent initial render flicker and support offline/test contexts
  const [transactions, setTransactions] = useState<Transaction[]>(() => {
    if (fallbackTransactions && fallbackTransactions.length > 0) {
      let filtered = [...fallbackTransactions];
      if (typeFilter !== "all") {
        filtered = filtered.filter((t) => t.type === typeFilter);
      }
      if (categoryFilter) {
        filtered = filtered.filter((t) => t.category === categoryFilter);
      }
      return filtered.slice(0, pageSize);
    }
    return [];
  });

  const [loading, setLoading] = useState<boolean>(() => !fallbackTransactions || fallbackTransactions.length === 0);
  const [loadingMore, setLoadingMore] = useState<boolean>(false);
  const [error, setError] = useState<string | null>(null);
  const [hasMore, setHasMore] = useState<boolean>(() => {
    if (fallbackTransactions && fallbackTransactions.length > 0) {
      let filtered = [...fallbackTransactions];
      if (typeFilter !== "all") {
        filtered = filtered.filter((t) => t.type === typeFilter);
      }
      return filtered.length > pageSize;
    }
    return false;
  });

  const lastDocRef = useRef<DocumentSnapshot | null>(null);
  const requestIdRef = useRef<number>(0);
  const isMountedRef = useRef<boolean>(true);

  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
    };
  }, []);

  // Listen for newly added transactions arriving in fallbackTransactions (from real-time listener or external sync)
  useEffect(() => {
    if (!fallbackTransactions || fallbackTransactions.length === 0) return;

    const prevIds = prevFallbackIdsRef.current;
    const newlyAdded = fallbackTransactions.filter((t) => !prevIds.has(t.id));
    prevFallbackIdsRef.current = new Set(fallbackTransactions.map((t) => t.id));

    if (newlyAdded.length > 0) {
      setTransactions((prev) => {
        const existingIds = new Set(prev.map((t) => t.id));
        const filteredNew = newlyAdded.filter((t) => {
          if (existingIds.has(t.id)) return false;
          if (typeFilter !== "all" && t.type !== typeFilter) return false;
          if (categoryFilter && t.category !== categoryFilter) return false;
          return true;
        });

        if (filteredNew.length === 0) return prev;

        const updated = [...filteredNew, ...prev];
        updated.sort((a, b) => {
          const timeA = new Date(a.date || 0).getTime();
          const timeB = new Date(b.date || 0).getTime();
          if (timeB !== timeA) return timeB - timeA;
          return b.id.localeCompare(a.id);
        });
        return updated;
      });
    }
  }, [fallbackTransactions, typeFilter, categoryFilter]);

  // Fetch initial page whenever user, pageSize, typeFilter, or categoryFilter changes
  const fetchInitialPage = useCallback(async () => {
    const currentUid = user?.uid;
    const currentRequestId = ++requestIdRef.current;

    // Immediately isolate accounts: purge previous user's data if signed out
    if (!currentUid) {
      setTransactions([]);
      lastDocRef.current = null;
      prevFallbackIdsRef.current = new Set();
      setHasMore(false);
      setLoading(false);
      setLoadingMore(false);
      setError(null);
      return;
    }

    // Populate immediate filtered fallback state to avoid white-screen or stale filter mismatch
    const currentFb = fallbackTransactionsRef.current;
    if (currentFb && currentFb.length > 0) {
      let filtered = [...currentFb];
      if (typeFilter !== "all") {
        filtered = filtered.filter((t) => t.type === typeFilter);
      }
      if (categoryFilter) {
        filtered = filtered.filter((t) => t.category === categoryFilter);
      }
      setTransactions(filtered.slice(0, pageSize));
      setHasMore(filtered.length > pageSize);
      setLoading(false);
    } else {
      setLoading(true);
    }

    // If auth is not ready or in mock test environment, keep fallback state
    if (!auth.currentUser?.uid || auth.currentUser.uid !== currentUid) {
      if (currentFb && currentFb.length > 0) {
        setLoading(false);
        return;
      }
    }

    setError(null);
    lastDocRef.current = null;

    try {
      const result = await getPaginatedTransactions(
        currentUid,
        pageSize,
        null,
        typeFilter === "all" ? undefined : typeFilter,
        categoryFilter
      );

      // Discard stale responses if request was superseded or component unmounted
      if (!isMountedRef.current || requestIdRef.current !== currentRequestId) {
        return;
      }

      // Merge any recent matching transactions from fallbackTransactions (real-time listener)
      // that may not yet be indexed by the server query
      let combined = [...result.transactions];
      const latestFb = fallbackTransactionsRef.current;
      if (latestFb && latestFb.length > 0) {
        const existingIds = new Set(result.transactions.map((t) => t.id));
        const missingFallback = latestFb.filter((t) => {
          if (existingIds.has(t.id)) return false;
          if (typeFilter !== "all" && t.type !== typeFilter) return false;
          if (categoryFilter && t.category !== categoryFilter) return false;
          return true;
        });

        if (missingFallback.length > 0) {
          combined = [...missingFallback, ...result.transactions];
          combined.sort((a, b) => {
            const timeA = new Date(a.date || 0).getTime();
            const timeB = new Date(b.date || 0).getTime();
            if (timeB !== timeA) return timeB - timeA;
            return b.id.localeCompare(a.id);
          });
        }
      }

      setTransactions(combined);
      lastDocRef.current = result.lastDoc;
      setHasMore(result.hasMore || combined.length > pageSize);
      setError(null);
    } catch (err) {
      if (!isMountedRef.current || requestIdRef.current !== currentRequestId) {
        return;
      }
      // If server query fails (e.g. offline, mock test environment), fall back gracefully to fallbackTransactions
      const latestFb = fallbackTransactionsRef.current;
      if (latestFb && latestFb.length > 0) {
        let filtered = [...latestFb];
        if (typeFilter !== "all") {
          filtered = filtered.filter((t) => t.type === typeFilter);
        }
        if (categoryFilter) {
          filtered = filtered.filter((t) => t.category === categoryFilter);
        }
        setTransactions(filtered.slice(0, pageSize));
        setHasMore(filtered.length > pageSize);
        setError(null);
      } else {
        logError(err, { operation: "usePaginatedTransactions_initial", userId: currentUid, typeFilter });
        setError(getErrorMessage(err));
        setTransactions([]);
        setHasMore(false);
      }
    } finally {
      if (isMountedRef.current && requestIdRef.current === currentRequestId) {
        setLoading(false);
      }
    }
  }, [user?.uid, pageSize, typeFilter, categoryFilter]);

  useEffect(() => {
    fetchInitialPage();
  }, [fetchInitialPage]);

  // Load next page using Firestore cursor startAfter(lastDoc)
  const loadMore = useCallback(async () => {
    const currentUid = user?.uid;
    if (!currentUid || loading || loadingMore || !hasMore) {
      return;
    }

    const currentRequestId = requestIdRef.current;
    setLoadingMore(true);
    setError(null);

    try {
      if (lastDocRef.current) {
        const result = await getPaginatedTransactions(
          currentUid,
          pageSize,
          lastDocRef.current,
          typeFilter === "all" ? undefined : typeFilter,
          categoryFilter
        );

        if (!isMountedRef.current || requestIdRef.current !== currentRequestId) {
          return;
        }

        setTransactions((prev) => {
          const existingIds = new Set(prev.map((t) => t.id));
          const uniqueFresh = result.transactions.filter((t) => !existingIds.has(t.id));
          return [...prev, ...uniqueFresh];
        });

        lastDocRef.current = result.lastDoc;
        setHasMore(result.hasMore);
      } else {
        const fb = fallbackTransactionsRef.current;
        if (fb && fb.length > 0) {
          // Fallback pagination when lastDoc is unavailable
          let filtered = [...fb];
          if (typeFilter !== "all") {
            filtered = filtered.filter((t) => t.type === typeFilter);
          }
          if (categoryFilter) {
            filtered = filtered.filter((t) => t.category === categoryFilter);
          }
          setTransactions((prev) => {
            const nextCount = prev.length + pageSize;
            setHasMore(filtered.length > nextCount);
            return filtered.slice(0, nextCount);
          });
        }
      }
    } catch (err) {
      if (!isMountedRef.current || requestIdRef.current !== currentRequestId) {
        return;
      }
      logError(err, { operation: "usePaginatedTransactions_loadMore", userId: currentUid, typeFilter });
      setError(getErrorMessage(err));
    } finally {
      if (isMountedRef.current && requestIdRef.current === currentRequestId) {
        setLoadingMore(false);
      }
    }
  }, [user?.uid, loading, loadingMore, hasMore, pageSize, typeFilter, categoryFilter]);

  const refresh = useCallback(async () => {
    await fetchInitialPage();
  }, [fetchInitialPage]);

  // Local optimistic helpers for instant UI synchronization on mutate
  const removeTransaction = useCallback((id: string) => {
    setTransactions((prev) => prev.filter((t) => t.id !== id));
  }, []);

  const updateTransactionLocal = useCallback((id: string, updates: Partial<Transaction>) => {
    setTransactions((prev) =>
      prev.map((t) => (t.id === id ? { ...t, ...updates } : t))
    );
  }, []);

  const prependTransaction = useCallback(
    (txn: Transaction) => {
      // Only prepend if matching current typeFilter or if filter is "all"
      if (typeFilter === "all" || typeFilter === txn.type) {
        setTransactions((prev) => {
          const filtered = prev.filter((t) => t.id !== txn.id);
          const updated = [txn, ...filtered];
          updated.sort((a, b) => {
            const timeA = new Date(a.date || 0).getTime();
            const timeB = new Date(b.date || 0).getTime();
            if (timeB !== timeA) return timeB - timeA;
            return b.id.localeCompare(a.id);
          });
          return updated;
        });
      }
    },
    [typeFilter]
  );

  return {
    transactions,
    loading,
    loadingMore,
    error,
    hasMore,
    loadMore,
    refresh,
    removeTransaction,
    updateTransactionLocal,
    prependTransaction,
  };
}
