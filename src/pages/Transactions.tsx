import { useAuth } from "@/contexts/AuthContext";
import { useTransactions } from "@/contexts/TransactionContext";
import { usePaginatedTransactions } from "@/hooks/usePaginatedTransactions";
import type { Transaction } from "@/lib/storage";
import { formatCurrency, CATEGORY_CSS } from "@/lib/storage";
import {
  calculateBalance,
  calculateTotalIncome,
  calculateTotalExpenses,
  roundCurrency,
  parseTransactionDate
} from "@/lib/financial";
import { addTransaction } from "@/lib/db";
import { downloadTransactionsCSV } from "@/lib/exportUtils";
import { getErrorMessage } from "@/lib/errorHandler";
import { useMemo, useState, useEffect, useCallback } from "react";
import { useNavigate } from "react-router-dom";
import { Search, Trash2, Calendar, Download, Pencil, Check, X, AlertTriangle } from "lucide-react";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import { useToast } from "@/hooks/use-toast";
import { ToastAction } from "@/components/ui/toast";
import ThemeToggle from "@/components/ThemeToggle";
import ErrorRetryBanner from "@/components/ErrorRetryBanner";
import { validateTransactionAmount } from "@/lib/validation";
import { getCategoryIcon, EXPENSE_CATEGORIES, INCOME_CATEGORIES } from "@/lib/categories";

export default function Transactions() {
  const { user } = useAuth();
  const navigate = useNavigate();
  const { transactions: txns, error: txnsError, refresh, updateTransaction, deleteTransaction } = useTransactions();
  const { toast } = useToast();

  const [filter, setFilter] = useState<"all" | "income" | "expense">("all");
  const [search, setSearch] = useState("");
  const PAGE_SIZE = 20;

  // Genuine Firestore server-side cursor pagination
  const {
    transactions: paginatedTxns,
    loading: paginatedLoading,
    loadingMore,
    error: paginatedError,
    hasMore,
    loadMore,
    refresh: refreshPaginated,
    removeTransaction,
    updateTransactionLocal,
    prependTransaction,
  } = usePaginatedTransactions({
    pageSize: PAGE_SIZE,
    typeFilter: filter,
    fallbackTransactions: txns,
  });

  const [deletingId, setDeletingId] = useState<string | null>(null);
  const [confirmDeleteTxn, setConfirmDeleteTxn] = useState<Transaction | null>(null);

  // Close modals on Escape key
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setEditingTxn(null);
        setConfirmDeleteTxn(null);
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, []);

  // Editing state
  const [editingTxn, setEditingTxn] = useState<Transaction | null>(null);
  const [editAmount, setEditAmount] = useState("");
  const [editCategory, setEditCategory] = useState("Food");
  const [editType, setEditType] = useState<"income" | "expense">("expense");
  const [editDescription, setEditDescription] = useState("");
  const [editDate, setEditDate] = useState("");
  const [editLoading, setEditLoading] = useState(false);

  // ✅ FILTER + SEARCH + GROUP WITH SERVER CURSOR-PAGINATED RECORDS
  const displayedTxns = useMemo(() => {
    if (!search) return paginatedTxns;
    const q = search.toLowerCase();
    return paginatedTxns.filter(
      (t) =>
        t.category.toLowerCase().includes(q) ||
        t.description?.toLowerCase().includes(q)
    );
  }, [paginatedTxns, search]);

  const grouped = useMemo(() => {
    const groupedMap: Record<string, Transaction[]> = {};
    displayedTxns.forEach((t) => {
      const d = parseTransactionDate(t);
      const key = isNaN(d.getTime())
        ? "Other"
        : d.toLocaleDateString("en-IN", {
            day: "numeric",
            month: "short",
            year: "numeric",
          });

      if (!groupedMap[key]) groupedMap[key] = [];
      groupedMap[key].push(t);
    });
    return groupedMap;
  }, [displayedTxns]);

  // ✅ DELETE CONFIRMED WITH GUARD & UNDO RECOVERY ACTION
  const handleDeleteConfirmed = useCallback(async () => {
    if (!confirmDeleteTxn || deletingId) return;
    const deletedRecord = { ...confirmDeleteTxn };
    try {
      setDeletingId(confirmDeleteTxn.id);
      await deleteTransaction(confirmDeleteTxn.id);
      removeTransaction(confirmDeleteTxn.id);
      setConfirmDeleteTxn(null);

      toast({
        title: "Transaction Deleted",
        description: `${deletedRecord.description || deletedRecord.category} (${formatCurrency(deletedRecord.amount)}) was removed.`,
        action: (
          <ToastAction
            altText="Undo deletion"
            onClick={async () => {
              try {
                await addTransaction(deletedRecord, user?.uid);
                prependTransaction(deletedRecord);
                toast({ title: "Restored", description: "Transaction restored successfully" });
              } catch (err) {
                toast({ title: "Restore Failed", description: getErrorMessage(err), variant: "destructive" });
              }
            }}
          >
            Undo
          </ToastAction>
        ),
      });
    } catch (err) {
      toast({ title: "Delete Failed", description: getErrorMessage(err), variant: "destructive" });
    } finally {
      setDeletingId(null);
    }
  }, [confirmDeleteTxn, deletingId, deleteTransaction, removeTransaction, prependTransaction, toast, user?.uid]);

  // ✅ EDIT TRANSACTION IN FIRESTORE WITH RESILIENT ERROR HANDLING
  const handleStartEdit = useCallback((txn: Transaction) => {
    setEditingTxn(txn);
    setEditAmount(String(txn.amount || ""));
    setEditCategory(txn.category || "Food");
    setEditType((txn.type as "income" | "expense") || "expense");
    setEditDescription(txn.description || "");
    const d = parseTransactionDate(txn);
    setEditDate(!isNaN(d.getTime()) ? d.toISOString().split("T")[0] : new Date().toISOString().split("T")[0]);
  }, []);

  const handleSaveEdit = useCallback(async () => {
    if (!editingTxn || editLoading) return;
    const validation = validateTransactionAmount(editAmount);
    if (!validation.isValid || !validation.sanitizedAmount) {
      toast({ title: validation.error === "Amount cannot exceed ₹100 Crore" ? "Amount Too High" : "Invalid Amount", description: validation.error, variant: "destructive" });
      return;
    }
    const safeAmount = validation.sanitizedAmount;

    let isoDate = editingTxn.date;
    if (editDate) {
      const origDate = parseTransactionDate(editingTxn);
      const origDateStr = !isNaN(origDate.getTime()) ? origDate.toISOString().split("T")[0] : "";
      if (editDate !== origDateStr) {
        const parts = editDate.split("-").map(Number);
        if (parts.length === 3 && !isNaN(parts[0]) && !isNaN(parts[1]) && !isNaN(parts[2])) {
          const hours = !isNaN(origDate.getTime()) ? origDate.getHours() : 12;
          const minutes = !isNaN(origDate.getTime()) ? origDate.getMinutes() : 0;
          const seconds = !isNaN(origDate.getTime()) ? origDate.getSeconds() : 0;
          const d = new Date(parts[0], parts[1] - 1, parts[2], hours, minutes, seconds);
          isoDate = !isNaN(d.getTime()) ? d.toISOString() : new Date(editDate).toISOString();
        } else {
          isoDate = new Date(editDate).toISOString();
        }
      }
    }

    const updates = {
      amount: safeAmount,
      type: editType,
      category: editCategory,
      description: editDescription.trim(),
      date: isoDate,
    };

    try {
      setEditLoading(true);
      await updateTransaction(editingTxn.id, updates);
      updateTransactionLocal(editingTxn.id, updates);
      setEditingTxn(null);
      toast({ title: "Updated 🎉", description: "Transaction updated successfully" });
    } catch (err) {
      console.error("Failed to update transaction:", err);
      toast({ title: "Update Failed", description: getErrorMessage(err), variant: "destructive" });
    } finally {
      setEditLoading(false);
    }
  }, [editingTxn, editLoading, editAmount, editType, editCategory, editDescription, editDate, updateTransaction, updateTransactionLocal, toast]);

  // ✅ EXPORT CSV WITH RFC 4180 COMPLIANCE AND FORMULA DEFENSE
  const handleExportCSV = useCallback(() => {
    // Export full dataset if unfiltered and available from context, otherwise exported displayed items
    const exportList = txns.length > 0 && filter === "all" && !search ? txns : displayedTxns;
    if (exportList.length === 0) {
      toast({
        title: "Nothing to export",
        description: "No transactions match your current filter.",
      });
      return;
    }

    const isAll = filter === "all" && !search;
    const filenamePrefix = isAll ? "flowfi-transactions-all" : "flowfi-transactions-filtered";
    const ok = downloadTransactionsCSV(exportList, filenamePrefix);

    if (ok) {
      toast({
        title: "Exported!",
        description: `${exportList.length} transactions saved as RFC 4180 CSV`,
      });
    }
  }, [txns, displayedTxns, filter, search, toast]);

  return (
    <div className="pb-24 px-4 pt-6 max-w-md mx-auto space-y-4">
      <div className="flex items-center justify-between">
        <h1 className="text-xl font-bold">Transactions</h1>
        <div className="flex items-center gap-2">
          <span className="text-xs text-muted-foreground bg-muted px-2 py-1 rounded-full font-medium" aria-live="polite">
            {displayedTxns.length} items{hasMore ? "+" : ""}
          </span>
          <Button
            variant="outline"
            size="sm"
            onClick={handleExportCSV}
            aria-label="Export transactions as CSV"
            className="h-7 px-2.5 rounded-lg text-xs gap-1.5 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
          >
            <Download size={13} aria-hidden="true" /> CSV
          </Button>
          <ThemeToggle />
        </div>
      </div>

      {/* Database Error Banner with Retry */}
      <ErrorRetryBanner error={paginatedError || txnsError} onRetry={refreshPaginated} />

      {/* Search Bar */}
      <div className="relative">
        <Search size={16} className="absolute left-3 top-3 text-muted-foreground pointer-events-none" aria-hidden="true" />
        <Input
          id="search-transactions"
          aria-label="Search transactions by category or description"
          placeholder="Search transactions..."
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          className="h-10 rounded-xl pl-9 focus-visible:ring-2 focus-visible:ring-primary"
        />
      </div>

      {/* Filter Tabs */}
      <div className="flex bg-muted rounded-xl p-1" role="tablist" aria-label="Filter transactions by type">
        {(["all", "income", "expense"] as const).map((f) => (
          <button
            key={f}
            role="tab"
            aria-selected={filter === f}
            onClick={() => setFilter(f)}
            className={`flex-1 py-2 rounded-lg text-sm font-medium capitalize transition-all focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary ${
              filter === f
                ? f === "income"
                  ? "gradient-primary text-primary-foreground shadow"
                  : f === "expense"
                  ? "bg-destructive text-destructive-foreground shadow"
                  : "bg-card shadow text-foreground"
                : "text-muted-foreground hover:text-foreground"
            }`}
          >
            {f}
          </button>
        ))}
      </div>

      {/* Loading Skeleton */}
      {paginatedLoading && paginatedTxns.length === 0 ? (
        <div role="status" aria-label="Loading transactions" className="space-y-3">
          {[1, 2, 3].map((i) => (
            <div key={i} className="glass-card rounded-xl p-3 flex items-center justify-between animate-pulse">
              <div className="flex items-center gap-3">
                <div className="w-10 h-10 rounded-xl bg-muted" />
                <div className="space-y-1.5">
                  <div className="h-4 w-24 bg-muted rounded" />
                  <div className="h-3 w-16 bg-muted rounded" />
                </div>
              </div>
              <div className="h-4 w-16 bg-muted rounded" />
            </div>
          ))}
        </div>
      ) : displayedTxns.length === 0 ? (
        <div className="glass-card rounded-2xl p-8 text-center space-y-3">
          <p className="text-3xl" aria-hidden="true">{paginatedTxns.length === 0 && !search && filter === "all" ? "💸" : "🔍"}</p>
          <h2 className="text-sm font-semibold">
            {paginatedTxns.length === 0 && !search && filter === "all" ? "No transactions recorded yet" : "No matching transactions found"}
          </h2>
          <p className="text-xs text-muted-foreground">
            {paginatedTxns.length === 0 && !search && filter === "all"
              ? "Start tracking your expenses and income to see your transaction history."
              : "Try adjusting your search terms or filters."}
          </p>
          {paginatedTxns.length === 0 && !search && filter === "all" ? (
            <Button
              onClick={() => navigate("/add")}
              className="rounded-xl gradient-primary text-primary-foreground text-xs mt-2"
            >
              Add First Transaction
            </Button>
          ) : (
            <Button
              variant="outline"
              onClick={() => {
                setSearch("");
                setFilter("all");
              }}
              className="rounded-xl text-xs mt-2"
            >
              Clear Filters
            </Button>
          )}
        </div>
      ) : (
        <div className="space-y-4">
          {Object.entries(grouped).map(([date, items]) => (
            <section key={date} aria-label={`Transactions on ${date}`} className="space-y-2">
              <div className="flex items-center gap-2 px-1">
                <Calendar size={12} className="text-muted-foreground" aria-hidden="true" />
                <p className="text-xs font-medium text-muted-foreground">
                  {date}
                </p>
              </div>

              {items.map((txn) => (
                <div
                  key={txn.id}
                  className="glass-card rounded-xl p-3 flex items-center justify-between group hover:shadow-md transition-shadow"
                >
                  <div className="flex items-center gap-3">
                    <div
                      className={`w-10 h-10 rounded-xl flex items-center justify-center text-lg ${
                        CATEGORY_CSS[txn.category] ||
                        "bg-muted text-muted-foreground"
                      }`}
                      role="img"
                      aria-label={txn.category}
                    >
                      {getCategoryIcon(txn.category, txn.type)}
                    </div>

                    <div>
                      <p className="text-sm font-medium">{txn.category}</p>
                      <p className="text-xs text-muted-foreground">
                        {txn.description ||
                          (!isNaN(new Date(txn.date).getTime())
                            ? new Date(txn.date).toLocaleTimeString("en-IN", {
                                hour: "2-digit",
                                minute: "2-digit",
                              })
                            : "")}
                      </p>
                    </div>
                  </div>

                  <div className="flex items-center gap-2">
                    <p
                      className={`text-sm font-bold ${
                        txn.type === "income"
                          ? "text-primary"
                          : "text-destructive"
                      }`}
                    >
                      <span className="sr-only">{txn.type === "income" ? "Income: +" : "Expense: -"}</span>
                      <span aria-hidden="true">{txn.type === "income" ? "+" : "-"}</span>
                      {formatCurrency(txn.amount)}
                    </p>

                    <button
                      onClick={() => handleStartEdit(txn)}
                      aria-label={`Edit ${txn.category} of ${formatCurrency(txn.amount)}`}
                      className="opacity-100 sm:opacity-0 sm:group-hover:opacity-100 focus-visible:opacity-100 w-8 h-8 rounded-lg bg-primary/10 text-primary flex items-center justify-center transition-all focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
                    >
                      <Pencil size={14} aria-hidden="true" />
                    </button>

                    <button
                      onClick={() => setConfirmDeleteTxn(txn)}
                      aria-label={`Delete ${txn.category} of ${formatCurrency(txn.amount)}`}
                      className="opacity-100 sm:opacity-0 sm:group-hover:opacity-100 focus-visible:opacity-100 w-8 h-8 rounded-lg bg-destructive/10 text-destructive flex items-center justify-center transition-all focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-destructive"
                    >
                      <Trash2 size={14} aria-hidden="true" />
                    </button>
                  </div>
                </div>
              ))}
            </section>
          ))}

          {/* Genuine Firestore Server-Side Cursor Pagination Load More */}
          {hasMore && (
            <div className="pt-2 text-center">
              <Button
                variant="outline"
                size="sm"
                disabled={loadingMore}
                onClick={loadMore}
                className="w-full rounded-xl py-2 text-xs font-semibold text-muted-foreground hover:text-foreground focus-visible:ring-2 focus-visible:ring-primary"
              >
                {loadingMore ? "Loading More Transactions..." : "Load More Transactions"}
              </Button>
            </div>
          )}
        </div>
      )}

      {/* Delete Confirmation Modal */}
      {confirmDeleteTxn && (
        <div
          role="alertdialog"
          aria-modal="true"
          aria-labelledby="delete-confirm-title"
          aria-describedby="delete-confirm-desc"
          className="fixed inset-0 z-50 bg-background/80 backdrop-blur-sm flex items-center justify-center p-4"
        >
          <div className="glass-card rounded-2xl p-5 max-w-sm w-full space-y-4 border border-destructive/20 shadow-2xl animate-fade-in-up">
            <div className="flex items-center gap-3">
              <div className="w-10 h-10 rounded-full bg-destructive/15 text-destructive flex items-center justify-center shrink-0" aria-hidden="true">
                <AlertTriangle size={20} />
              </div>
              <div>
                <h3 id="delete-confirm-title" className="text-base font-bold text-foreground">Delete Transaction?</h3>
                <p id="delete-confirm-desc" className="text-xs text-muted-foreground mt-0.5">
                  Are you sure you want to delete this {confirmDeleteTxn.category} transaction of {formatCurrency(confirmDeleteTxn.amount)}? This action cannot be undone.
                </p>
              </div>
            </div>
            <div className="flex gap-2 pt-2">
              <Button
                variant="outline"
                onClick={() => setConfirmDeleteTxn(null)}
                disabled={Boolean(deletingId)}
                className="flex-1 rounded-xl h-10"
              >
                Cancel
              </Button>
              <Button
                onClick={handleDeleteConfirmed}
                disabled={Boolean(deletingId)}
                className="flex-1 rounded-xl h-10 bg-destructive hover:bg-destructive/90 text-destructive-foreground font-semibold"
              >
                {deletingId ? "Deleting..." : "Delete"}
              </Button>
            </div>
          </div>
        </div>
      )}

      {/* Edit Transaction Modal */}
      {editingTxn && (
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="edit-transaction-title"
          className="fixed inset-0 z-50 bg-background/80 backdrop-blur-sm flex items-center justify-center p-4"
        >
          <div className="glass-card rounded-2xl p-5 max-w-sm w-full space-y-4 border border-border shadow-2xl animate-fade-in-up">
            <div className="flex items-center justify-between">
              <h3 id="edit-transaction-title" className="text-base font-bold">Edit Transaction</h3>
              <button
                onClick={() => setEditingTxn(null)}
                aria-label="Close edit transaction dialog"
                className="w-7 h-7 rounded-full bg-muted flex items-center justify-center text-muted-foreground hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
              >
                <X size={15} aria-hidden="true" />
              </button>
            </div>

            {/* Type selector */}
            <div className="flex bg-muted rounded-xl p-1" role="tablist" aria-label="Transaction type">
              {(["expense", "income"] as const).map((t) => (
                <button
                  key={t}
                  type="button"
                  role="tab"
                  aria-selected={editType === t}
                  onClick={() => {
                    setEditType(t);
                    const targetCats = t === "income" ? INCOME_CATEGORIES : EXPENSE_CATEGORIES;
                    if (!targetCats.some((c) => c.name === editCategory)) {
                      setEditCategory(t === "expense" ? "Food" : "Salary");
                    }
                  }}
                  className={`flex-1 py-1.5 rounded-lg text-xs font-semibold capitalize transition-all focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary ${
                    editType === t
                      ? t === "expense"
                        ? "bg-destructive text-destructive-foreground shadow"
                        : "gradient-primary text-primary-foreground shadow"
                      : "text-muted-foreground"
                  }`}
                >
                  {t}
                </button>
              ))}
            </div>

            {/* Date */}
            <div className="space-y-1">
              <label htmlFor="edit-date-input" className="text-xs font-semibold text-muted-foreground">Date</label>
              <Input
                id="edit-date-input"
                aria-label="Transaction Date"
                type="date"
                value={editDate}
                onChange={(e) => setEditDate(e.target.value)}
                className="h-10 rounded-xl"
              />
            </div>

            {/* Amount */}
            <div className="space-y-1">
              <label htmlFor="edit-amount-input" className="text-xs font-semibold text-muted-foreground">Amount (₹)</label>
              <Input
                id="edit-amount-input"
                type="number"
                step="0.01"
                min="0.01"
                value={editAmount}
                onChange={(e) => setEditAmount(e.target.value)}
                className="h-10 rounded-xl font-bold"
              />
            </div>

            {/* Category */}
            <div className="space-y-1">
              <label htmlFor="edit-category-select" className="text-xs font-semibold text-muted-foreground">Category</label>
              <select
                id="edit-category-select"
                value={editCategory}
                onChange={(e) => setEditCategory(e.target.value)}
                className="w-full h-10 rounded-xl bg-background border border-border px-3 text-sm text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
              >
                {(editType === "income" ? INCOME_CATEGORIES : EXPENSE_CATEGORIES).map((cat) => (
                  <option key={cat.name} value={cat.name}>
                    {cat.icon} {cat.name}
                  </option>
                ))}
              </select>
            </div>

            {/* Description */}
            <div className="space-y-1">
              <label htmlFor="edit-description-input" className="text-xs font-semibold text-muted-foreground">Description (optional)</label>
              <Input
                id="edit-description-input"
                value={editDescription}
                onChange={(e) => setEditDescription(e.target.value)}
                placeholder="Notes"
                className="h-10 rounded-xl"
              />
            </div>

            {/* Actions */}
            <div className="flex gap-2 pt-2">
              <Button
                variant="outline"
                onClick={() => setEditingTxn(null)}
                className="flex-1 rounded-xl h-10"
              >
                Cancel
              </Button>
              <Button
                disabled={editLoading}
                onClick={handleSaveEdit}
                className="flex-1 rounded-xl h-10 gradient-primary text-primary-foreground font-semibold"
              >
                {editLoading ? "Saving..." : "Save Changes"}
              </Button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}