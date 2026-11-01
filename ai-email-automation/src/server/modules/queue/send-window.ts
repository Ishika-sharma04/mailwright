/**
 * send-window.ts — Time-zone aware sending windows.
 *
 * A campaign may only send on certain weekdays between window_start and
 * window_end in ITS time zone (e.g. Mon–Fri 09:00–17:00 Asia/Kolkata).
 * `nextAllowedTime()` returns the first instant >= `from` that is inside the
 * window. The worker calls it before sending and, if a job is due outside the
 * window, moves the job's run_at forward (in the database, so it is durable).
 *
 * Implementation: Intl.DateTimeFormat converts an instant to local weekday and
 * minutes; we scan forward in 15-minute jumps, then refine to the minute.
 * This handles daylight-saving changes without a date library.
 */
export interface SendWindow {
  timezone: string;
  sendDays: number[]; // 0 = Sunday … 6 = Saturday
  windowStart: string; // "HH:MM"
  windowEnd: string; // "HH:MM" (exclusive)
}

const formatters = new Map<string, Intl.DateTimeFormat>();
const WEEKDAYS: Record<string, number> = { Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 };

function formatter(tz: string) {
  let f = formatters.get(tz);
  if (!f) {
    f = new Intl.DateTimeFormat("en-US", { timeZone: tz, weekday: "short", hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
    formatters.set(tz, f);
  }
  return f;
}

export function localDayAndMinutes(date: Date, tz: string): { day: number; minutes: number } {
  const parts = formatter(tz).formatToParts(date);
  const get = (t: string) => parts.find((p) => p.type === t)?.value ?? "0";
  return { day: WEEKDAYS[get("weekday")] ?? 0, minutes: Number(get("hour")) * 60 + Number(get("minute")) };
}

export const toMinutes = (hhmm: string) => {
  const [h, m] = hhmm.split(":").map(Number);
  return h * 60 + m;
};

export function isWithinWindow(date: Date, w: SendWindow): boolean {
  if (w.sendDays.length === 0) return false;
  const { day, minutes } = localDayAndMinutes(date, w.timezone);
  return w.sendDays.includes(day) && minutes >= toMinutes(w.windowStart) && minutes < toMinutes(w.windowEnd);
}

export function nextAllowedTime(from: Date, w: SendWindow): Date {
  if (w.sendDays.length === 0 || toMinutes(w.windowEnd) <= toMinutes(w.windowStart)) {
    throw new Error("The sending window is empty: choose at least one day and an end time after the start time.");
  }
  if (isWithinWindow(from, w)) return from;
  // The jump must not be longer than the window itself, or a short window
  // (e.g. 12:35–12:40) could be stepped over entirely.
  const stepMinutes = Math.min(15, toMinutes(w.windowEnd) - toMinutes(w.windowStart));
  const STEP = stepMinutes * 60 * 1000;
  let t = new Date(Math.ceil(from.getTime() / 60000) * 60000);
  for (let i = 0; i < Math.ceil((8 * 24 * 60) / stepMinutes) + 4; i++) {
    const next = new Date(t.getTime() + STEP);
    if (isWithinWindow(next, w)) {
      // Refine: find the first allowed minute between t and next.
      for (let m = t.getTime(); m <= next.getTime(); m += 60000) {
        if (isWithinWindow(new Date(m), w)) return new Date(m);
      }
      return next;
    }
    t = next;
  }
  throw new Error("Could not find an allowed sending time in the next 8 days.");
}
