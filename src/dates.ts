/**
 * Timezone-aware date-range resolution.
 *
 * This is the piece that makes "yesterday", "last week", "last month" etc.
 * actually work. The Plausible Stats API has presets like "day", "7d" and
 * "month" but has NO concept of "yesterday" or "last week" — and to query a
 * specific past day you must send explicit YYYY-MM-DD dates. LLMs routinely
 * get this wrong because they don't reliably know today's date or the site's
 * timezone.
 *
 * We resolve friendly keywords into explicit [start, end] date pairs, computed
 * in the SITE'S OWN timezone (Plausible interprets bare YYYY-MM-DD dates in the
 * site timezone). Native Plausible presets and explicit dates are passed
 * through untouched.
 */

/** A calendar date with no time component, in some timezone. */
interface CalendarDate {
  year: number;
  month: number; // 1-12
  day: number; // 1-31
}

/** The value Plausible's API accepts for `date_range`. */
export type PlausibleDateRange = string | [string, string];

/** Native Plausible presets / formats we pass straight through. */
const NATIVE_PRESET = /^(all|\d+h|\d+d|\d+w|\d+mo|day|month|year)$/;
const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;

/**
 * Get the current calendar date in a given IANA timezone.
 * Uses Intl so we don't need any timezone dependency.
 */
export function todayIn(timeZone: string): CalendarDate {
  const fmt = new Intl.DateTimeFormat("en-CA", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  });
  // en-CA formats as YYYY-MM-DD
  const parts = fmt.format(new Date()).split("-");
  return {
    year: Number(parts[0]),
    month: Number(parts[1]),
    day: Number(parts[2]),
  };
}

function pad(n: number): string {
  return String(n).padStart(2, "0");
}

function format(d: CalendarDate): string {
  return `${d.year}-${pad(d.month)}-${pad(d.day)}`;
}

/** Treat a CalendarDate as a UTC instant purely for calendar arithmetic. */
function toUTC(d: CalendarDate): Date {
  return new Date(Date.UTC(d.year, d.month - 1, d.day));
}

function fromUTC(date: Date): CalendarDate {
  return {
    year: date.getUTCFullYear(),
    month: date.getUTCMonth() + 1,
    day: date.getUTCDate(),
  };
}

function addDays(d: CalendarDate, days: number): CalendarDate {
  const u = toUTC(d);
  u.setUTCDate(u.getUTCDate() + days);
  return fromUTC(u);
}

function addMonths(d: CalendarDate, months: number): CalendarDate {
  const u = toUTC({ ...d, day: 1 });
  u.setUTCMonth(u.getUTCMonth() + months);
  return fromUTC(u);
}

/** Last calendar day of the month that `d` falls in. */
function endOfMonth(d: CalendarDate): CalendarDate {
  // Day 0 of next month = last day of this month.
  const u = new Date(Date.UTC(d.year, d.month, 0));
  return fromUTC(u);
}

/**
 * ISO day of week: Monday = 1 ... Sunday = 7.
 * Plausible weeks start on Monday.
 */
function isoDayOfWeek(d: CalendarDate): number {
  const dow = toUTC(d).getUTCDay(); // 0 = Sunday
  return dow === 0 ? 7 : dow;
}

function startOfWeek(d: CalendarDate): CalendarDate {
  return addDays(d, -(isoDayOfWeek(d) - 1));
}

/** Canonical keywords -> human description (also used for tool docs). */
export const RELATIVE_KEYWORDS = [
  "today",
  "yesterday",
  "this_week",
  "last_week",
  "this_month",
  "last_month",
  "this_year",
  "last_year",
  "last_7_days",
  "last_30_days",
  "last_90_days",
  "last_12_months",
] as const;

/**
 * Resolve a user/LLM-supplied date expression into a value Plausible accepts.
 *
 * Accepted inputs (case-insensitive, spaces or hyphens interchangeable):
 *   - Friendly relatives: "yesterday", "last week", "last-month", "last_7_days"
 *   - A single ISO date:  "2024-01-15"          -> that one day
 *   - An explicit range:  "2024-01-01,2024-01-31", "2024-01-01..2024-01-31",
 *                         "2024-01-01/2024-01-31", or "2024-01-01 to 2024-01-31"
 *   - Native presets:     "day", "7d", "30d", "month", "12mo", "year", "all"
 *
 * @param input     the expression to resolve
 * @param timeZone  IANA timezone of the site (e.g. "Europe/Berlin"); used for
 *                  all "today"-relative math. Defaults to UTC.
 */
export function resolveDateRange(
  input: string,
  timeZone: string = "UTC"
): PlausibleDateRange {
  const raw = input.trim();

  // Explicit range: "start,end" / "start..end" / "start/end" / "start to end"
  const rangeMatch = raw.split(/\s*(?:,|\.\.|\/|\s+to\s+)\s*/);
  if (
    rangeMatch.length === 2 &&
    ISO_DATE.test(rangeMatch[0]) &&
    ISO_DATE.test(rangeMatch[1])
  ) {
    return [rangeMatch[0], rangeMatch[1]];
  }

  // Single ISO date -> single day
  if (ISO_DATE.test(raw)) {
    return [raw, raw];
  }

  // Native Plausible preset -> pass through unchanged
  if (NATIVE_PRESET.test(raw)) {
    return raw;
  }

  // Normalize friendly keywords: lowercase, collapse spaces/hyphens to "_",
  // and strip a leading "the_" / "in_the_" / trailing "_period" so phrasings
  // like "the last week" or "past month period" still match.
  let key = raw
    .toLowerCase()
    .replace(/[\s-]+/g, "_")
    .replace(/^(the_|in_the_|over_the_|during_the_|for_the_)/, "")
    .replace(/_period$/, "");

  const today = todayIn(timeZone);

  // Generic numeric patterns small models love to produce.
  let m: RegExpMatchArray | null;
  if ((m = key.match(/^(?:last|past|previous|prior)_(\d+)_days?$/))) {
    const n = Math.max(1, Number(m[1]));
    return [format(addDays(today, -(n - 1))), format(today)];
  }
  if ((m = key.match(/^(\d+)_days?_ago$/))) {
    const d = addDays(today, -Number(m[1]));
    return [format(d), format(d)];
  }
  if ((m = key.match(/^(?:last|past|previous|prior)_(\d+)_(?:months|mo)$/))) {
    const n = Math.max(1, Number(m[1]));
    return [format(addMonths(today, -n)), format(today)];
  }
  if ((m = key.match(/^(?:last|past|previous|prior)_(\d+)_weeks?$/))) {
    const n = Math.max(1, Number(m[1]));
    return [format(addDays(today, -(n * 7 - 1))), format(today)];
  }

  // Map common synonyms onto the canonical keywords.
  const SYNONYMS: Record<string, string> = {
    now: "today",
    current_day: "today",
    past_week: "last_7_days",
    previous_week: "last_week",
    prior_week: "last_week",
    current_week: "this_week",
    week_to_date: "this_week",
    wtd: "this_week",
    past_month: "last_30_days",
    previous_month: "last_month",
    prior_month: "last_month",
    current_month: "this_month",
    month_to_date: "this_month",
    mtd: "this_month",
    previous_year: "last_year",
    prior_year: "last_year",
    current_year: "this_year",
    year_to_date: "this_year",
    ytd: "this_year",
    past_year: "last_12_months",
    last_24_hours: "yesterday",
    past_24_hours: "yesterday",
    day_before_yesterday: "_day_before_yesterday",
    ereyesterday: "_day_before_yesterday",
    everything: "all",
    all_time: "all",
  };
  if (key in SYNONYMS) key = SYNONYMS[key];

  switch (key) {
    case "today":
      return [format(today), format(today)];

    case "yesterday": {
      const y = addDays(today, -1);
      return [format(y), format(y)];
    }

    case "_day_before_yesterday": {
      const d = addDays(today, -2);
      return [format(d), format(d)];
    }

    case "all":
      return "all";

    case "this_week": {
      const start = startOfWeek(today);
      return [format(start), format(today)];
    }

    case "last_week": {
      const thisWeekStart = startOfWeek(today);
      const start = addDays(thisWeekStart, -7);
      const end = addDays(thisWeekStart, -1);
      return [format(start), format(end)];
    }

    case "this_month": {
      const start: CalendarDate = { ...today, day: 1 };
      return [format(start), format(today)];
    }

    case "last_month": {
      const firstOfThis: CalendarDate = { ...today, day: 1 };
      const lastMonth = addMonths(firstOfThis, -1);
      return [format(lastMonth), format(endOfMonth(lastMonth))];
    }

    case "this_year": {
      const start: CalendarDate = { year: today.year, month: 1, day: 1 };
      return [format(start), format(today)];
    }

    case "last_year": {
      const start: CalendarDate = { year: today.year - 1, month: 1, day: 1 };
      const end: CalendarDate = { year: today.year - 1, month: 12, day: 31 };
      return [format(start), format(end)];
    }

    case "last_7_days":
      return [format(addDays(today, -6)), format(today)];

    case "last_30_days":
      return [format(addDays(today, -29)), format(today)];

    case "last_90_days":
      return [format(addDays(today, -89)), format(today)];

    case "last_12_months": {
      const start = addMonths(today, -12);
      return [format(start), format(today)];
    }

    default:
      throw new Error(
        `Unrecognized date_range "${input}". Use a keyword (${RELATIVE_KEYWORDS.join(
          ", "
        )}), a Plausible preset (day, 7d, 30d, month, 12mo, year, all), a single date (YYYY-MM-DD), or a range (YYYY-MM-DD,YYYY-MM-DD).`
      );
  }
}

/** Human-readable "now" snapshot for grounding the model. */
export function describeNow(timeZone: string): {
  timezone: string;
  today: string;
  yesterday: string;
} {
  const today = todayIn(timeZone);
  return {
    timezone: timeZone,
    today: format(today),
    yesterday: format(addDays(today, -1)),
  };
}
