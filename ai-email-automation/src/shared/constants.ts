/** constants.ts — Values shared by client and server. */
export const TEMPLATE_CATEGORIES = [
  "Sales outreach",
  "Business introduction",
  "Partnership proposal",
  "Job inquiry",
  "Networking",
  "Freelance proposal",
  "Meeting request",
  "Follow-up",
  "Customer onboarding",
  "Feedback request",
  "General",
] as const;
export type TemplateCategory = (typeof TEMPLATE_CATEGORIES)[number];

// Standard contact columns a CSV column can be mapped to.
export const CONTACT_FIELDS = [
  "email",
  "first_name",
  "last_name",
  "company",
  "job_title",
  "industry",
  "website",
  "notes",
] as const;
export type ContactField = (typeof CONTACT_FIELDS)[number];

// Index matches JavaScript's Date.getDay(): 0 = Sunday … 6 = Saturday.
export const DAY_NAMES = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
