/**
 * FlowFi User Profile Types & Data Contracts
 */

export interface UserProfile {
  id: string;
  fullName: string;
  email: string;
  gender: string;
  profession: string;
  spendingLimit: number;
  createdAt: string;
  savingsGoal?: number;
  savingsGoalName?: string;
}

// User type alias for backward-compatibility with existing consumers
export type User = UserProfile;
