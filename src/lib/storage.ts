/**
 * FlowFi Storage & Client Session Cleanup
 * 
 * Manages streak persistence and secure client-side storage cleanup.
 * All core entities (Transaction, User) are centralized in src/types/
 * and categories in src/lib/categories.ts.
 */

import type { UserProfile } from "@/types/user";
import type { Transaction } from "@/types/transaction";

export type { UserProfile, User } from "@/types/user";
export type { Transaction } from "@/types/transaction";

const SESSION_KEY = "flowfi_session";
const STREAK_KEY = "flowfi_streak";

/**
 * Scrubs all client session keys, cached tokens, and legacy local identifiers.
 */
export function signOut() {
  localStorage.removeItem(SESSION_KEY);
  localStorage.removeItem("auth_password");
  localStorage.removeItem("auth_email");
  localStorage.removeItem("flowfi_session");
  localStorage.removeItem("flowfi_users");
  localStorage.removeItem("flowfi_transactions");
}

/**
 * Clears user-scoped cached storage on account switch or logout.
 */
export function clearUserData(userId?: string) {
  if (userId) {
    localStorage.removeItem(`${STREAK_KEY}_${userId}`);
  }
}

export {
  formatCurrency,
  toPaise,
  toRupees,
  roundCurrency,
  calculateTotalIncome,
  calculateTotalExpenses,
  calculateBalance,
  calculateSavings,
  calculateRemainingBudget,
  calculateSavingsProgress,
  calculateSavingsRate,
  calculateCategoryBreakdown,
} from "./financial";

export {
  EXPENSE_CATEGORIES,
  INCOME_CATEGORIES,
  CATEGORY_COLORS,
  CATEGORY_CSS,
  CATEGORY_BG,
  getCategoryBadgeClass,
  getCategoryIcon,
} from "./categories";

// Streak tracking
export function updateStreak(userId: string) {
  const key = `${STREAK_KEY}_${userId}`;
  const data = JSON.parse(localStorage.getItem(key) || '{"count":0,"lastDate":""}');
  const today = new Date().toDateString();
  const yesterday = new Date(Date.now() - 86400000).toDateString();
  if (data.lastDate === today) return;
  if (data.lastDate === yesterday) {
    data.count += 1;
  } else {
    data.count = 1;
  }
  data.lastDate = today;
  localStorage.setItem(key, JSON.stringify(data));
}

export function getStreak(userId: string): number {
  const key = `${STREAK_KEY}_${userId}`;
  const data = JSON.parse(localStorage.getItem(key) || '{"count":0,"lastDate":""}');
  const today = new Date().toDateString();
  const yesterday = new Date(Date.now() - 86400000).toDateString();
  if (data.lastDate === today || data.lastDate === yesterday) return data.count;
  return 0;
}

export function calculateStreakFromTransactions(
  txns: {
    date?: string | number | Date | { seconds: number; nanoseconds?: number } | null;
    createdAt?: string | number | Date | { seconds: number; nanoseconds?: number } | null;
  }[]
): number {
  if (!txns || txns.length === 0) return 0;

  const dateSet = new Set<string>();

  for (const t of txns) {
    const raw = t.date || t.createdAt;
    let d: Date | null = null;
    if (raw && typeof raw === "object" && "seconds" in raw && typeof raw.seconds === "number") {
      d = new Date(raw.seconds * 1000);
    } else if (raw) {
      d = new Date(raw as string | number | Date);
    }
    if (d && !isNaN(d.getTime())) {
      const yyyy = d.getFullYear();
      const mm = String(d.getMonth() + 1).padStart(2, "0");
      const dd = String(d.getDate()).padStart(2, "0");
      dateSet.add(`${yyyy}-${mm}-${dd}`);
    }
  }

  const formatDay = (d: Date) => {
    const yyyy = d.getFullYear();
    const mm = String(d.getMonth() + 1).padStart(2, "0");
    const dd = String(d.getDate()).padStart(2, "0");
    return `${yyyy}-${mm}-${dd}`;
  };

  const today = new Date();
  const todayStr = formatDay(today);
  const yesterday = new Date(today);
  yesterday.setDate(yesterday.getDate() - 1);
  const yesterdayStr = formatDay(yesterday);

  let checkDate = new Date(today);
  if (!dateSet.has(todayStr)) {
    if (dateSet.has(yesterdayStr)) {
      checkDate = yesterday;
    } else {
      return 0;
    }
  }

  let streak = 0;
  while (true) {
    const s = formatDay(checkDate);
    if (dateSet.has(s)) {
      streak++;
      checkDate.setDate(checkDate.getDate() - 1);
    } else {
      break;
    }
  }

  return streak;
}
