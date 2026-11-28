/**
 * FlowFi Financial Insights & Personalized Tips Engine
 * 
 * Centralizes user financial mood calculations, spending ratio evaluations,
 * and rotating personalized money-saving tips.
 */

export interface MoodData {
  emoji: "happy" | "neutral" | "stressed";
  label: string;
}

export interface SavingTip {
  icon: string;
  title: string;
  desc: string;
  color: string;
}

/**
 * Computes financial wellness mood from spending ratio and monthly budget limit.
 */
export function calculateFinancialMood(
  expenseRatio: number,
  currentMonthExpenses: number,
  spendingLimit: number
): MoodData {
  const limitExceeded = spendingLimit > 0 && currentMonthExpenses >= spendingLimit;

  if (limitExceeded && expenseRatio < 0.5) {
    return {
      emoji: "neutral",
      label: "Good savings, but overspending ⚠️",
    };
  }

  if (limitExceeded) {
    return {
      emoji: "stressed",
      label: "Overspending alert ⚠️",
    };
  }

  if (expenseRatio < 0.4) {
    return {
      emoji: "happy",
      label: "You're saving well! 🎉",
    };
  }

  if (expenseRatio < 0.75) {
    return {
      emoji: "neutral",
      label: "Spending is balanced",
    };
  }

  return {
    emoji: "stressed",
    label: "Watch your spending!",
  };
}

/**
 * Generates personalized financial tips based on actual user cashflow and habits.
 */
export function generatePersonalizedTips(params: {
  totalIncome: number;
  totalExpenses: number;
  expenseRatio: number;
  topCategory?: string;
  hasSavingsGoal: boolean;
  dayIndex?: number;
}): SavingTip[] {
  const {
    totalIncome: inc,
    totalExpenses: exp,
    expenseRatio: ratio,
    topCategory: topCat,
    hasSavingsGoal,
    dayIndex = new Date().getDay(),
  } = params;

  const savingTips: SavingTip[] = [];

  if (!inc && !exp) {
    savingTips.push({
      icon: "📝",
      title: "Start Tracking",
      desc: "Record your first income and expense to get personalized saving tips!",
      color: "bg-primary/10",
    });
  }

  if (ratio > 0.8) {
    savingTips.push({
      icon: "🚨",
      title: "High Expenses Alert",
      desc: `You're spending ${Math.round(ratio * 100)}% of your income. Try the 50/30/20 rule: 50% needs, 30% wants, 20% savings.`,
      color: "bg-destructive/8",
    });
  } else if (ratio > 0.5) {
    savingTips.push({
      icon: "⚠️",
      title: "Watch Your Spending",
      desc: `You're spending ${Math.round(ratio * 100)}% of income. Aim to keep expenses under 70% so you save at least 30%.`,
      color: "bg-warning/8",
    });
  } else if (inc > 0) {
    savingTips.push({
      icon: "🏆",
      title: "Great Savings Rate!",
      desc: `You're saving ${Math.round((1 - ratio) * 100)}% of your income. Consider investing the surplus to grow your wealth faster.`,
      color: "bg-primary/8",
    });
  }

  if (topCat === "Food" || topCat === "Dining") {
    savingTips.push({
      icon: "🍱",
      title: "Meal Prep Saves Money",
      desc: "Food is your biggest expense. Cooking at home and meal prepping can cut food costs by up to 60%.",
      color: "bg-yellow-500/8",
    });
  }

  if (topCat === "Shopping") {
    savingTips.push({
      icon: "🛒",
      title: "Shop Smarter",
      desc: "Try a 24-hour rule: wait a day before non-essential purchases. This reduces impulse buying by ~30%.",
      color: "bg-purple-500/8",
    });
  }

  if (topCat === "Entertainment") {
    savingTips.push({
      icon: "🎭",
      title: "Free Fun Ideas",
      desc: "Look for free or low-cost alternatives: parks, libraries, free events. You can still enjoy life while saving.",
      color: "bg-blue-500/8",
    });
  }

  if (topCat === "Transport") {
    savingTips.push({
      icon: "🚌",
      title: "Cut Transport Costs",
      desc: "Carpool, use public transit or cycle for short trips. Transport costs can be reduced by 40% with small habit changes.",
      color: "bg-green-500/8",
    });
  }

  if (!hasSavingsGoal) {
    savingTips.push({
      icon: "🎯",
      title: "Set a Savings Goal",
      desc: "People with defined savings goals save 2× more on average. Set one in your Profile to stay motivated!",
      color: "bg-accent/10",
    });
  }

  // Universal rotating tips
  const universalTips: SavingTip[] = [
    {
      icon: "💳",
      title: "Avoid Credit Card Debt",
      desc: "Pay your full balance every month. Credit card interest (24–40% p.a.) can silently drain your savings.",
      color: "bg-rose-500/8",
    },
    {
      icon: "📱",
      title: "Audit Subscriptions",
      desc: "Review all monthly subscriptions. Cancel ones unused for 30+ days — the average person wastes ₹600/month on forgotten subs.",
      color: "bg-indigo-500/8",
    },
    {
      icon: "💧",
      title: "Save Before You Spend",
      desc: "Transfer a fixed amount to savings the moment you receive income. 'Pay yourself first' is the #1 wealth habit.",
      color: "bg-teal-500/8",
    },
    {
      icon: "📊",
      title: "Review Weekly",
      desc: "Spending 5 minutes reviewing your transactions each week leads to 15% less overspending on average.",
      color: "bg-orange-500/8",
    },
  ];

  savingTips.push(universalTips[dayIndex % universalTips.length]);

  return savingTips;
}
