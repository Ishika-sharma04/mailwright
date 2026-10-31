/**
 * types.ts — Shapes of the JSON the API returns (mirrors server DTOs).
 */
import type { CampaignStatus } from "../../shared/campaign-status";
import type { PersonalizationConfig } from "../../shared/personalization";
import type { QualityIssue } from "../../shared/quality";

/** role "admin" unlocks /app/admin. The server checks the role on every admin request; this is only for showing the menu. */
export interface User { id: string; email: string; name: string; timezone: string; role: "user" | "admin" }

export interface Contact {
  id: string; email: string; firstName: string; lastName: string; company: string; jobTitle: string; industry: string;
  website: string; notes: string; customFields: Record<string, string>; status: "active" | "unsubscribed" | "bounced";
  source: string; isDemo: boolean; suppressed: boolean; tags: string[]; lists: { id: string; name: string }[];
  missingFields: string[]; createdAt: string; updatedAt: string;
}
export interface ContactList { id: string; name: string; description: string; count: number }
export interface Template { id: string; name: string; category: string; subject: string; body: string; description: string; isSystem: boolean; updatedAt: string }

export interface Workflow { id: string; enabled: boolean; stopOnReply: boolean; steps: { stepNumber: number; delayDays: number; subject: string; body: string }[] }
export interface Campaign {
  id: string; name: string; status: CampaignStatus; statusLabel: string; templateId: string | null;
  subjectTemplate: string; bodyTemplate: string; instructions: string; personalization: PersonalizationConfig;
  senderAccountId: string | null;
  schedule: { scheduledAt: string | null; timezone: string; sendDays: number[]; windowStart: string; windowEnd: string; delaySeconds: number; maxPerDay: number };
  lastError: string | null; generation: { progress: number; total: number };
  counts: {
    recipients: number; stoppedRecipients: number;
    drafts: { pending: number; approved: number; skipped: number; invalid: number; total: number };
    followUpDrafts: { pending: number; approved: number; total: number };
    jobs: Record<string, number>; simulatedSent: number; realSent: number; replies: number;
  };
  allowedActions: string[]; workflow: Workflow | null; createdAt: string; updatedAt: string; completedAt: string | null;
}
export interface Draft {
  id: string; recipientId: string; stepNumber: number; version: number; versionCount: number; subject: string; body: string;
  originalSubject: string; originalBody: string; summary: string; fieldsUsed: string[]; warnings: QualityIssue[];
  hasBlockingIssues: boolean; generatedBy: string; isSimulatedAi: boolean; approvalStatus: "pending" | "approved" | "skipped";
  approvedAt: string | null; createdAt: string;
  contact: { id: string; email: string; firstName: string; lastName: string; company: string; jobTitle: string };
}
export interface Sender {
  id: string; provider: string; providerLabel: string; email: string; displayName: string; status: string; capabilities: string[];
  dailyLimit: number; isDefault: boolean; isSimulated: boolean; supportsReplyDetection: boolean; lastError: string | null; verifiedAt: string | null;
}
export interface ProviderInfo { id: string; label: string; simulated: boolean; configured: boolean; supportsReplyDetection: boolean; connectMethod: string; setupHint: string }
export interface Job {
  id: string; status: string; stepNumber: number; runAt: string; attempts: number; maxAttempts: number; lastError: string | null;
  errorKind: string | null; provider: string; isSimulated: boolean; sentAt: string | null; email: string; firstName: string; lastName: string; subject: string;
}
export interface AiStatus { engine: string; label: string; simulated: boolean; problem: string | null }
