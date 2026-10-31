/**
 * Friendly.tsx — Show text that contains {{codes}} the way people think about it:
 * "Hi {{first_name|there}}," is displayed as "Hi [First name]," with the code as
 * a soft highlighted label. Only for DISPLAY (template cards and previews); the
 * real text still contains the codes, which are filled in per recipient.
 */
import { FIELD_LABELS } from "../../shared/merge-fields";

const CODE = /\{\{\s*([a-z0-9_]+)\s*(?:\|[^}]*)?\}\}/gi;

export function Friendly({ text }: { text: string }) {
  const parts: (string | { field: string })[] = [];
  let last = 0;
  for (const m of text.matchAll(CODE)) {
    if (m.index! > last) parts.push(text.slice(last, m.index));
    parts.push({ field: m[1].toLowerCase() });
    last = m.index! + m[0].length;
  }
  if (last < text.length) parts.push(text.slice(last));
  return (
    <>
      {parts.map((p, i) =>
        typeof p === "string" ? p : <span key={i} className="ph" title={`Filled in with each person's ${(FIELD_LABELS[p.field] ?? p.field).toLowerCase()}`}>{FIELD_LABELS[p.field] ?? p.field.replace(/_/g, " ")}</span>,
      )}
    </>
  );
}

/** Plain-text version for places that only take a string: "{{first_name|there}}" → "[First name]". */
export const friendlyPlain = (text: string) => text.replace(CODE, (_m, f: string) => `[${FIELD_LABELS[f.toLowerCase()] ?? f.replace(/_/g, " ")}]`);
