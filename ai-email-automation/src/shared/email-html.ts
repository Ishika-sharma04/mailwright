/**
 * email-html.ts — Turn the plain-text email body into SAFE HTML.
 *
 * DESIGN DECISION: Users and the AI always author emails as plain text. The HTML
 * version is generated from it here by escaping every character that has meaning
 * in HTML and only then adding paragraphs and links. Because nothing user- or
 * AI-supplied is ever inserted as raw HTML, script injection is impossible by
 * construction. The browser preview additionally runs DOMPurify (defence in depth).
 */
export function escapeHtml(s: string): string {
  return s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

const URL_RE = /\bhttps?:\/\/[^\s<>"')]+[^\s<>"').,;:!?]/g;

export function textToSafeHtml(text: string): string {
  const paragraphs = text.replace(/\r\n/g, "\n").split(/\n{2,}/);
  return paragraphs
    .map((p) => {
      const escaped = escapeHtml(p);
      const linked = escaped.replace(URL_RE, (url) => `<a href="${url}" rel="noopener noreferrer">${url}</a>`);
      return `<p>${linked.replace(/\n/g, "<br>")}</p>`;
    })
    .join("\n");
}

/** Strip HTML tags from imported templates, keeping paragraph breaks readable. */
export function htmlToText(html: string): string {
  return html
    .replace(/<\s*br\s*\/?>/gi, "\n")
    .replace(/<\/\s*(p|div|h[1-6]|li)\s*>/gi, "\n\n")
    .replace(/<li[^>]*>/gi, "• ")
    .replace(/<[^>]+>/g, "")
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

export const wordCount = (text: string) => (text.trim() ? text.trim().split(/\s+/).length : 0);
