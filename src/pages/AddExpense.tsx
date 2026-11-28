import { useState } from "react";
import { useLocation } from "react-router-dom";
import { useAuth } from "@/contexts/AuthContext";
import { useTransactions } from "@/contexts/TransactionContext";
import { addTransaction as dbAddTransaction, EXPENSE_CATEGORIES, INCOME_CATEGORIES, CATEGORY_CSS } from "@/lib/db";
import { useToast } from "@/hooks/use-toast";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import { Check, Sparkles } from "lucide-react";
import ThemeToggle from "@/components/ThemeToggle";
import { serverTimestamp } from "firebase/firestore";
import { updateStreak } from "@/lib/storage";
import { roundCurrency, constructTransactionDate } from "@/lib/financial";
import { getErrorMessage } from "@/lib/errorHandler";
import { validateTransactionAmount } from "@/lib/validation";

export default function AddExpense() {
  const { user } = useAuth();
  const { toast } = useToast();
  const location = useLocation();

  // Safely consume TransactionContext if mounted inside TransactionProvider
  let transactionContext: ReturnType<typeof useTransactions> | null = null;
  try {
    // eslint-disable-next-line react-hooks/rules-of-hooks
    transactionContext = useTransactions();
  } catch {
    transactionContext = null;
  }

  // Support pre-selecting type from navigation state or URL query
  const navState = location.state as { type?: "expense" | "income" } | null;
  const queryType = new URLSearchParams(location.search).get("type");
  const initialType: "expense" | "income" =
    navState?.type ||
    (queryType === "income" || queryType === "expense" ? queryType : "expense");

  const [type, setType] = useState<"expense" | "income">(initialType);
  const [amount, setAmount] = useState("");
  const [category, setCategory] = useState(() => (initialType === "expense" ? "Food" : "Salary"));
  const [description, setDescription] = useState("");
  const [date, setDate] = useState(() => {
    const now = new Date();
    const y = now.getFullYear();
    const m = String(now.getMonth() + 1).padStart(2, "0");
    const d = String(now.getDate()).padStart(2, "0");
    return `${y}-${m}-${d}`;
  });
  const [loading, setLoading] = useState(false);
  const [added, setAdded] = useState(false);

  const categories =
    type === "expense" ? EXPENSE_CATEGORIES : INCOME_CATEGORIES;

  // 🔥 SAVE TO FIREBASE WITH FINANCIAL INTEGRITY & DUPLICATE PROTECTION
  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();

    // Prevent duplicate concurrent submissions
    if (loading) return;

    if (!user) {
      toast({
        title: "Error",
        description: "User not logged in",
        variant: "destructive",
      });
      return;
    }

    const validation = validateTransactionAmount(amount);
    if (!validation.isValid || !validation.sanitizedAmount) {
      toast({
        title: validation.error === "Amount cannot exceed ₹100 Crore" ? "Amount Too High" : "Invalid Amount",
        description: validation.error,
        variant: "destructive",
      });
      return;
    }
    const parsedAmount = validation.sanitizedAmount;

    try {
      setLoading(true);

      const txnDate = constructTransactionDate(date);

      const txnPayload = {
        type,
        amount: parsedAmount,
        category,
        description: (description || "").trim(),
        createdAt: serverTimestamp(),
        date: txnDate,
      };

      if (transactionContext?.addTransaction) {
        await transactionContext.addTransaction(txnPayload);
      } else {
        await dbAddTransaction(txnPayload, user.uid);
      }

      updateStreak(user.uid);

      // UI feedback
      setAdded(true);
      setTimeout(() => setAdded(false), 1500);

      toast({
        title: "Success 🎉",
        description: `${type === "income" ? "Income" : "Expense"} added successfully`,
      });

      // Reset form
      setAmount("");
      setDescription("");
      const now = new Date();
      const y = now.getFullYear();
      const m = String(now.getMonth() + 1).padStart(2, "0");
      const d = String(now.getDate()).padStart(2, "0");
      setDate(`${y}-${m}-${d}`);
      setCategory(type === "expense" ? "Food" : "Salary");

    } catch (error) {
      console.error("Error adding transaction:", error);
      toast({
        title: "Transaction Failed",
        description: getErrorMessage(error),
        variant: "destructive",
      });
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="pb-24 px-4 pt-6 max-w-md mx-auto space-y-5">
      
      {/* Header */}
      <div className="flex items-center justify-between">
        <h1 className="text-xl font-bold">Add Transaction</h1>
        <ThemeToggle />
      </div>

      {/* Type Toggle */}
      <div className="flex bg-muted rounded-xl p-1" role="tablist" aria-label="Transaction Type">
        {(["expense", "income"] as const).map((t) => (
          <button
            key={t}
            role="tab"
            aria-selected={type === t}
            onClick={() => {
              setType(t);
              setCategory(t === "expense" ? "Food" : "Salary");
            }}
            className={`flex-1 py-2.5 rounded-lg text-sm font-semibold transition-all focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary ${
              type === t
                ? t === "expense"
                  ? "gradient-warm text-primary-foreground shadow"
                  : "gradient-primary text-primary-foreground shadow"
                : "text-muted-foreground hover:text-foreground"
            }`}
          >
            {t === "expense" ? "💸 Expense" : "💰 Income"}
          </button>
        ))}
      </div>

      {/* Form */}
      <form onSubmit={handleSubmit} className="space-y-4">
        
        {/* Amount */}
        <div className={`glass-card rounded-2xl p-6 text-center ${added ? "animate-pulse-glow" : ""}`}>
          <label htmlFor="amount-input" className="text-xs font-medium text-muted-foreground mb-2 block">Amount (₹)</label>

          <div className="flex items-center justify-center gap-1">
            <span className="text-3xl font-bold text-muted-foreground" aria-hidden="true">₹</span>
            <input
              id="amount-input"
              aria-label="Amount in rupees"
              type="number"
              step="0.01"
              min="0.01"
              max="1000000000"
              value={amount}
              onChange={(e) => setAmount(e.target.value)}
              placeholder="0"
              className="text-5xl font-bold bg-transparent border-none outline-none text-center w-48 text-foreground focus-visible:ring-2 focus-visible:ring-primary rounded-xl"
            />
          </div>
        </div>

        {/* Category */}
        <div className="space-y-2">
          <label id="category-label" className="text-sm font-medium">Category</label>

          <div role="radiogroup" aria-labelledby="category-label" className="grid grid-cols-4 gap-2">
            {categories.map((c) => {
              const isActive = category === c.name;

              return (
                <button
                  key={c.name}
                  type="button"
                  role="radio"
                  aria-checked={isActive}
                  aria-label={c.name}
                  onClick={() => setCategory(c.name)}
                  className={`flex flex-col items-center justify-center min-h-[52px] gap-1.5 p-3 rounded-xl text-xs transition-all focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary ${
                    isActive
                      ? `${CATEGORY_CSS[c.name] || "bg-primary/15 text-primary"} ring-2 ring-current/30 shadow-md font-bold`
                      : "bg-muted text-muted-foreground hover:bg-muted/80"
                  }`}
                >
                  <span className="text-xl" aria-hidden="true">{c.icon}</span>
                  <span>{c.name}</span>
                </button>
              );
            })}
          </div>
        </div>

        {/* Date Selector */}
        <div className="space-y-1">
          <label htmlFor="date-input" className="text-xs font-medium text-muted-foreground">Transaction Date</label>
          <Input
            id="date-input"
            aria-label="Transaction Date"
            type="date"
            value={date}
            onChange={(e) => setDate(e.target.value)}
            className="h-10 rounded-xl bg-card border-border text-sm"
          />
        </div>

        {/* Description */}
        <div className="space-y-1">
          <label htmlFor="description-input" className="sr-only">Add a note (optional)</label>
          <Input
            id="description-input"
            aria-label="Add a note (optional)"
            placeholder="Add a note (optional)"
            value={description}
            onChange={(e) => setDescription(e.target.value)}
            className="h-12 rounded-xl focus-visible:ring-2 focus-visible:ring-primary"
          />
        </div>

        {/* Submit Button */}
        <Button
          type="submit"
          disabled={loading}
          className={`w-full h-12 rounded-xl font-semibold text-base transition-all focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary focus-visible:ring-offset-2 ${
            type === "expense" ? "gradient-warm" : "gradient-primary"
          } text-primary-foreground`}
        >
          {loading ? (
            "Saving..."
          ) : added ? (
            <>
              <Sparkles className="mr-2 animate-spin" size={18} aria-hidden="true" />
              Added!
            </>
          ) : (
            <>
              <Check className="mr-2" size={18} aria-hidden="true" />
              Add {type === "income" ? "Income" : "Expense"}
            </>
          )}
        </Button>
      </form>
    </div>
  );
}