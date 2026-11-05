/**
 * default-templates.ts — Built-in templates (one or more per category).
 * They are inserted with fixed ids at startup (idempotent) as read-only
 * "system" templates. Users duplicate them to customise.
 * Note the {{first_name|there}} fallback so a missing name never yields "Hi ,".
 */
export interface DefaultTemplate {
  id: string;
  name: string;
  category: string;
  description: string;
  subject: string;
  body: string;
}

export const DEFAULT_TEMPLATES: DefaultTemplate[] = [
  // Sent exactly as written (no AI rewriting): it states terms and amounts.
  // {{brand}}, {{deliverables}} and {{product}} are entered once in the campaign wizard;
  // {{commercial}} is entered for each influencer (see shared/merge-fields.ts → CAMPAIGN_FIELDS).
  {
    id: "sys-influencer-onboarding",
    name: "Influencer onboarding confirmation",
    category: "Influencer marketing",
    description: "Confirms an influencer's onboarding with deliverables, commercial, payment and delay terms.",
    subject: "Onboarding confirmation: {{brand}} campaign with FameBit Media",
    body: `Hi {{first_name|there}},

We're excited to have you onboarded for our campaign with {{brand}}, managed by FameBit Media.

Below are the final details.

Deliverables: {{deliverables}}
Product: {{product}}

Commercial: {{commercial}} INR

Payment Terms: 100% within 30 days after posting and upon completion of all the deliverables.

Product reimbursement will be done upon receiving the invoice after completing the deliverables (if applicable).

Commitment & Cancellation Policy
Once you confirm participation, you are expected to fulfil all deliverables.
If you choose to back out after confirmation without a valid reason, a penalty will be applicable, and future collaborations may be impacted.

Delay Clauses (applicable to the first and re-edited video drafts, as agreed):
- A delay of 5 days after the agreed go-live date will result in a 20% deduction from the locking amount.
- A delay of 10 days after the agreed go-live date will result in a 40% deduction from the locking amount.
- A delay of 15 days after the agreed go-live date will result in a 50% deduction from the locking amount, and we reserve the right to discontinue the collaboration.

Campaign Guidelines & Terms
• All Reels, Captions & Stories must be submitted for approval before posting.
• All approvals will be given directly by FameBit Media.
• FameBit Media's decision on approvals is final.
• If content does not meet the expected quality or brand guidelines, 1 reshoot or 2 re-edits will be required.

Rights
• Final, approved content must be submitted in HD format / G Drive.

Payment
• 1–2% TDS will be deducted for transactions based on the given PAN.

Penalty / Deductions
If deliverables are not completed as per the agreement, FameBit Media / Brand will not be liable to process pending payments.

Confidentiality
• This collaboration is strictly confidential. No project-related details may be shared outside the parties directly involved.

Invoice to be raised to:
Company Name: FameBit Private Limited
PAN No.: AAGCF7717E
GST No.: 20AAGCF7717E1ZZ
Address: Pundag, Jharkhand 834004
Contact No.: 7607500973
Email Id: accounts@famebitmedia.com

Kindly acknowledge this email to confirm the association.
If we do not receive acknowledgement within 2 working days, the terms will be considered accepted.

Looking forward to a great collaboration!

Best,
{{sender_name}}
FameBit Pvt. Ltd.`,
  },
  {
    id: "sys-sales-intro",
    name: "Value-first sales outreach",
    category: "Sales outreach",
    description: "Short cold email that leads with a relevant benefit.",
    subject: "A quick idea for {{company|your team}}",
    body: `Hi {{first_name|there}},

I work with teams like {{company|yours}} to make day-to-day work simpler and save time on repetitive tasks.

If that is a priority for you this quarter, I would be glad to share a short overview of how it could work for your team.

Would a 15-minute call next week be useful?

Best regards,
{{sender_name}}`,
  },
  {
    id: "sys-business-intro",
    name: "Business introduction",
    category: "Business introduction",
    description: "A polite introduction of you and your services.",
    subject: "Introduction from {{sender_name}}",
    body: `Hi {{first_name|there}},

I wanted to briefly introduce myself and our services, and explore whether we could help {{company|your business}}.

We help organisations with practical, well-supported solutions, and I would value the chance to learn about your current priorities.

If it makes sense, I would be happy to set up a short conversation.

Kind regards,
{{sender_name}}`,
  },
  {
    id: "sys-partnership",
    name: "Partnership proposal",
    category: "Partnership proposal",
    description: "Propose a mutually beneficial collaboration.",
    subject: "Partnership idea: {{company|your team}} + us",
    body: `Hi {{first_name|there}},

I have been thinking about ways our two organisations could work together, and I believe there may be a good fit between what we do and what {{company|your team}} offers.

I would love to explore a partnership that creates value for both of our customers. Would you be open to a short call to compare notes?

Best,
{{sender_name}}`,
  },
  {
    id: "sys-job-inquiry",
    name: "Job inquiry",
    category: "Job inquiry",
    description: "Ask about open roles respectfully.",
    subject: "Interest in opportunities at {{company|your company}}",
    body: `Dear {{first_name|Hiring Manager}},

I am writing to express my interest in opportunities at {{company|your company}}. My background aligns well with the kind of work your team does, and I would welcome the chance to contribute.

I have attached my CV for your reference. Would you be open to a brief conversation about current or upcoming roles?

Thank you for your time,
{{sender_name}}`,
  },
  {
    id: "sys-networking",
    name: "Networking hello",
    category: "Networking",
    description: "Light-touch message to connect with a peer.",
    subject: "Connecting with a fellow {{industry|industry}} professional",
    body: `Hi {{first_name|there}},

I am reaching out to connect with others working in {{industry|our field}}. I enjoy exchanging ideas with people in similar roles and would be glad to hear what you are focused on at the moment.

If you are open to it, a short virtual coffee would be great.

Cheers,
{{sender_name}}`,
  },
  {
    id: "sys-freelance",
    name: "Freelance proposal",
    category: "Freelance proposal",
    description: "Offer freelance help with a clear next step.",
    subject: "Freelance support for {{company|your projects}}",
    body: `Hi {{first_name|there}},

I am a freelancer who helps teams deliver projects on time without adding permanent headcount. If {{company|your team}} has work that needs an extra pair of hands, I would be happy to help.

I can share examples of previous work and a simple proposal. Would that be useful?

Best regards,
{{sender_name}}`,
  },
  {
    id: "sys-meeting",
    name: "Meeting request",
    category: "Meeting request",
    description: "Request a short meeting with a specific purpose.",
    subject: "15 minutes next week?",
    body: `Hi {{first_name|there}},

Would you have 15 minutes next week for a quick conversation? I would like to understand your current priorities and share a few ideas that may be relevant to {{company|your team}}.

Let me know a time that suits you, or feel free to suggest an alternative.

Thanks,
{{sender_name}}`,
  },
  {
    id: "sys-followup-1",
    name: "Gentle follow-up",
    category: "Follow-up",
    description: "First follow-up a few days after the initial email.",
    subject: "Re: following up",
    body: `Hi {{first_name|there}},

I wanted to follow up on my previous email in case it got buried. Is this something that would be useful for {{company|your team}} right now?

Happy to send more details if helpful.

Best,
{{sender_name}}`,
  },
  {
    id: "sys-followup-final",
    name: "Final follow-up",
    category: "Follow-up",
    description: "Polite last message that closes the loop.",
    subject: "Closing the loop",
    body: `Hi {{first_name|there}},

I have not heard back, so I will assume the timing is not right. I will not follow up again, but if anything changes, just reply to this email.

Wishing you and {{company|your team}} all the best,
{{sender_name}}`,
  },
  {
    id: "sys-onboarding",
    name: "Customer welcome",
    category: "Customer onboarding",
    description: "Welcome a new customer and offer help.",
    subject: "Welcome aboard, {{first_name|friend}}!",
    body: `Hi {{first_name|there}},

Welcome! We are glad to have {{company|you}} with us.

To get started, reply to this email with any questions — I am your point of contact and happy to help you get set up.

Best,
{{sender_name}}`,
  },
  {
    id: "sys-feedback",
    name: "Feedback request",
    category: "Feedback request",
    description: "Ask customers for honest feedback.",
    subject: "Could I ask for your feedback?",
    body: `Hi {{first_name|there}},

We are always working to improve, and your perspective would be really valuable. Could you share what is working well and what we could do better?

A few sentences in reply to this email would be perfect.

Thank you,
{{sender_name}}`,
  },
  {
    id: "sys-general",
    name: "General update",
    category: "General",
    description: "Simple, friendly general-purpose message.",
    subject: "A quick update",
    body: `Hi {{first_name|there}},

I wanted to share a quick update with you.

[Write your update here.]

Best regards,
{{sender_name}}`,
  },
];
