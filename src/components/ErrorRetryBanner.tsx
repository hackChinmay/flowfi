import React from "react";
import { AlertTriangle } from "lucide-react";

interface ErrorRetryBannerProps {
  error: string | null;
  onRetry: () => void;
  ariaLabel?: string;
  className?: string;
}

/**
 * Accessible, reusable error banner with an integrated retry action.
 * Standardizes transient error notification across FlowFi dashboard, transactions, and analytics.
 */
export function ErrorRetryBanner({
  error,
  onRetry,
  ariaLabel = "Retry loading transactions",
  className = "",
}: ErrorRetryBannerProps) {
  if (!error) return null;

  return (
    <div
      role="alert"
      className={`bg-destructive/10 border border-destructive/20 text-destructive rounded-2xl p-4 flex items-center justify-between text-xs font-semibold gap-3 animate-fade-in-up ${className}`}
    >
      <div className="flex items-center gap-2">
        <AlertTriangle size={16} className="shrink-0" aria-hidden="true" />
        <span>{error}</span>
      </div>
      <button
        onClick={onRetry}
        aria-label={ariaLabel}
        className="px-2.5 py-1 bg-destructive/15 hover:bg-destructive/25 text-destructive rounded-lg text-xs font-bold transition-colors shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-destructive"
      >
        Retry
      </button>
    </div>
  );
}

export default ErrorRetryBanner;
