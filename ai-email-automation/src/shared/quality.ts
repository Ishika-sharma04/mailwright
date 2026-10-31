/**
 * quality.ts — Shared types for the email quality checker.
 * "error" issues block approval; "warning" issues are shown but do not block.
 */
export type IssueSeverity = "error" | "warning" | "info";

export interface QualityIssue {
  code: string;
  severity: IssueSeverity;
  message: string;
}

export const hasBlocking = (issues: QualityIssue[]) => issues.some((i) => i.severity === "error");
