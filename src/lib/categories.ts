/**
 * FlowFi Category Definitions & Visual Tokens
 * 
 * Centralized, authoritative registry of expense and income categories,
 * visual color tokens, and badge styling across FlowFi.
 */

export interface CategoryItem {
  name: string;
  icon: string;
}

export const EXPENSE_CATEGORIES: CategoryItem[] = [
  { name: "Food", icon: "🍕" },
  { name: "Transport", icon: "🚗" },
  { name: "Shopping", icon: "🛍️" },
  { name: "Bills", icon: "📄" },
  { name: "Health", icon: "💊" },
  { name: "Entertainment", icon: "🎬" },
  { name: "Education", icon: "📚" },
  { name: "Other", icon: "📦" },
];

export const INCOME_CATEGORIES: CategoryItem[] = [
  { name: "Salary", icon: "💰" },
  { name: "Freelance", icon: "💻" },
  { name: "Investment", icon: "📈" },
  { name: "Gift", icon: "🎁" },
  { name: "Other", icon: "📦" },
];

export const CATEGORY_COLORS: Record<string, string> = {
  Food: "cat-food",
  Transport: "cat-transport",
  Shopping: "cat-shopping",
  Entertainment: "cat-entertainment",
  Bills: "cat-bills",
  Health: "cat-health",
  Education: "cat-education",
  Salary: "cat-salary",
  Freelance: "cat-freelance",
  Investment: "cat-investment",
  Gift: "cat-gift",
  Other: "cat-other",
};

export const CATEGORY_CSS: Record<string, string> = {
  Food: "bg-cat-food/15 text-cat-food",
  Transport: "bg-cat-transport/15 text-cat-transport",
  Shopping: "bg-cat-shopping/15 text-cat-shopping",
  Entertainment: "bg-cat-entertainment/15 text-cat-entertainment",
  Bills: "bg-cat-bills/15 text-cat-bills",
  Health: "bg-cat-health/15 text-cat-health",
  Education: "bg-cat-education/15 text-cat-education",
  Salary: "bg-cat-salary/15 text-cat-salary",
  Freelance: "bg-cat-freelance/15 text-cat-freelance",
  Investment: "bg-cat-investment/15 text-cat-investment",
  Gift: "bg-cat-gift/15 text-cat-gift",
  Other: "bg-cat-other/15 text-cat-other",
};

export const CATEGORY_BG: Record<string, string> = {
  Food: "bg-cat-food",
  Transport: "bg-cat-transport",
  Shopping: "bg-cat-shopping",
  Entertainment: "bg-cat-entertainment",
  Bills: "bg-cat-bills",
  Health: "bg-cat-health",
  Education: "bg-cat-education",
  Salary: "bg-cat-salary",
  Freelance: "bg-cat-freelance",
  Investment: "bg-cat-investment",
  Gift: "bg-cat-gift",
  Other: "bg-cat-other",
};

/**
 * Returns the CSS class string for a given category's pill/badge.
 */
export function getCategoryBadgeClass(category: string): string {
  return CATEGORY_CSS[category] || "bg-muted text-muted-foreground";
}

/**
 * Returns the emoji icon for a category.
 */
export function getCategoryIcon(category: string, type: "income" | "expense" = "expense"): string {
  const list = type === "income" ? INCOME_CATEGORIES : EXPENSE_CATEGORIES;
  const match = list.find((c) => c.name.toLowerCase() === category.toLowerCase());
  return match ? match.icon : "📦";
}
