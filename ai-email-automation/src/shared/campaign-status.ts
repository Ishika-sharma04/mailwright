/**
 * campaign-status.ts — The campaign lifecycle as an explicit state machine.
 *
 * The SERVER is the only place that changes a campaign's status, and it only
 * does so through `assertTransition()`. A browser cannot "skip" approval by
 * sending { status: "queued" } — there is no endpoint that accepts a raw status.
 *
 *   draft ──generate──▶ generating ──▶ awaiting_review ──approve──▶ approved
 *     ▲                     │                ▲   │                     │
 *     │                  failed              │ (edit/regenerate)   send/schedule
 *     │                                      │                         ▼
 *     │                                      └──────────── scheduled / queued ──▶ sending ──▶ completed
 *     │                                                         │  ▲                  │
 *     └─────────── (failed → draft to retry)                    ▼  │ resume           ▼
 *                                                              paused ◀────────────────┘
 *   Most non-terminal states can also move to "cancelled".
 */
export const CAMPAIGN_STATUSES = [
  "draft",
  "generating",
  "awaiting_review",
  "approved",
  "scheduled",
  "queued",
  "sending",
  "completed",
  "paused",
  "cancelled",
  "failed",
] as const;
export type CampaignStatus = (typeof CAMPAIGN_STATUSES)[number];

export const ALLOWED_TRANSITIONS: Record<CampaignStatus, CampaignStatus[]> = {
  draft: ["generating", "cancelled"],
  generating: ["awaiting_review", "failed", "cancelled"],
  awaiting_review: ["approved", "draft", "generating", "cancelled"],
  approved: ["awaiting_review", "scheduled", "queued", "cancelled"],
  scheduled: ["queued", "sending", "paused", "cancelled"],
  queued: ["sending", "paused", "cancelled", "completed"],
  sending: ["completed", "paused", "cancelled", "failed"],
  paused: ["scheduled", "queued", "sending", "cancelled"],
  completed: [],
  cancelled: [],
  failed: ["draft", "cancelled"],
};

export function canTransition(from: CampaignStatus, to: CampaignStatus): boolean {
  return ALLOWED_TRANSITIONS[from]?.includes(to) ?? false;
}

export const STATUS_LABELS: Record<CampaignStatus, string> = {
  draft: "Draft",
  generating: "Generating",
  awaiting_review: "Awaiting review",
  approved: "Approved",
  scheduled: "Scheduled",
  queued: "Queued",
  sending: "Sending",
  completed: "Completed",
  paused: "Paused",
  cancelled: "Cancelled",
  failed: "Failed",
};

/** States in which the message content may still be edited. */
export const EDITABLE_STATUSES: CampaignStatus[] = ["draft", "awaiting_review", "approved", "failed"];
/** States with live sending activity. */
export const ACTIVE_SENDING_STATUSES: CampaignStatus[] = ["scheduled", "queued", "sending"];
