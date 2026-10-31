/** Legal.tsx — Privacy policy and terms (plain-language templates for a self-hosted app). */
import { PublicLayout } from "../../components/layout/PublicLayout";

export function Privacy() {
  return (
    <PublicLayout>
      <div className="public-wrap"><article className="prose">
        <h1>Privacy policy</h1>
        <p className="muted">This template describes how this self-hosted copy of Mailwright handles data. Adapt it before offering the app to others.</p>
        <h2>What is stored</h2>
        <p>Your account (name, email, a scrypt hash of your password), the contacts you import, your templates, campaigns, generated drafts, sending history, and an audit log of significant actions. Everything is stored in a local database file on the machine running the app.</p>
        <h2>AI processing</h2>
        <p>In demo mode, no data leaves your computer. If you configure an AI provider, only the recipient fields you select for personalisation (never email addresses) and your message are sent to that provider to generate drafts.</p>
        <h2>Email providers</h2>
        <p>If you connect Gmail, Microsoft 365 or Resend, approved emails are sent through that provider. OAuth tokens are encrypted at rest. Your mailbox password is never requested or stored.</p>
        <h2>Tracking</h2>
        <p>Mailwright does not insert tracking pixels or rewrite links. Recipients can unsubscribe using the link in every email, and their address is then suppressed permanently.</p>
        <h2>Your control</h2>
        <p>You can export your contacts at any time, delete contacts and campaigns, and disconnect sender accounts, which erases their stored tokens.</p>
      </article></div>
    </PublicLayout>
  );
}

export function Terms() {
  return (
    <PublicLayout>
      <div className="public-wrap"><article className="prose">
        <h1>Terms of service</h1>
        <p className="muted">A plain-language template for this self-hosted application.</p>
        <h2>Acceptable use</h2>
        <p>Only email people who have a reasonable expectation of hearing from you, comply with anti-spam laws such as CAN-SPAM, GDPR and CASL, include accurate sender information and a postal address where required, and honour unsubscribe requests. Do not use the app to evade provider limits or spam filters.</p>
        <h2>Your responsibility for content</h2>
        <p>AI-generated drafts can contain mistakes. You review and approve every email before it is sent and are responsible for what you approve.</p>
        <h2>No guarantees</h2>
        <p>Quality checks help catch problems but do not guarantee delivery or inbox placement. The software is provided as is.</p>
      </article></div>
    </PublicLayout>
  );
}
