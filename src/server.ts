import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { PlausibleApiError, PlausibleClient } from "./client.js";
import {
  describeNow,
  RELATIVE_KEYWORDS,
  resolveDateRange,
  type PlausibleDateRange,
} from "./dates.js";

export interface ServerConfig {
  apiKey: string;
  baseUrl?: string;
  defaultSiteId?: string;
  /**
   * IANA timezone (e.g. "Europe/Berlin") used for relative-date math.
   * Set this on self-hosted instances where the Sites API (used for
   * auto-detecting a site's timezone) isn't available. Overrides auto-detect.
   */
  timezone?: string;
}

// --- Shared vocabulary ---------------------------------------------------

const METRICS = [
  "visitors",
  "visits",
  "pageviews",
  "views_per_visit",
  "bounce_rate",
  "visit_duration",
  "events",
  "scroll_depth",
  "percentage",
  "conversion_rate",
  "group_conversion_rate",
  "average_revenue",
  "total_revenue",
  "time_on_page",
] as const;

const DIMENSIONS = [
  "event:page",
  "event:hostname",
  "event:goal",
  "visit:source",
  "visit:channel",
  "visit:referrer",
  "visit:utm_source",
  "visit:utm_medium",
  "visit:utm_campaign",
  "visit:utm_content",
  "visit:utm_term",
  "visit:device",
  "visit:browser",
  "visit:browser_version",
  "visit:os",
  "visit:os_version",
  "visit:country",
  "visit:country_name",
  "visit:region",
  "visit:city",
  "visit:entry_page",
  "visit:exit_page",
] as const;

const DEFAULT_METRICS = ["visitors", "pageviews", "bounce_rate", "visit_duration"];

const DATE_RANGE_DESCRIPTION =
  `Time period. Friendly keywords (resolved in the site's own timezone): ` +
  `${RELATIVE_KEYWORDS.join(", ")}. ` +
  `Also accepts Plausible presets (day, 7d, 30d, month, 6mo, 12mo, year, all), ` +
  `a single date "YYYY-MM-DD", or an explicit range "YYYY-MM-DD,YYYY-MM-DD". ` +
  `For "yesterday"/"last week" etc., prefer the keyword — the server computes ` +
  `the exact dates so you don't have to know today's date.`;

// --- Helpers -------------------------------------------------------------

function text(value: unknown) {
  return {
    content: [
      {
        type: "text" as const,
        text: typeof value === "string" ? value : JSON.stringify(value, null, 2),
      },
    ],
  };
}

function toError(error: unknown) {
  const message =
    error instanceof PlausibleApiError
      ? error.message
      : error instanceof Error
        ? error.message
        : "An unexpected error occurred";
  return {
    content: [{ type: "text" as const, text: `Error: ${message}` }],
    isError: true,
  };
}

/** Map a results array into labeled objects of { ...dimensions, ...metrics }. */
function shapeRows(
  results: Array<{ dimensions: unknown[]; metrics: unknown[] }>,
  dimensions: string[],
  metrics: string[]
): Record<string, unknown>[] {
  return results.map((r) => {
    const row: Record<string, unknown> = {};
    dimensions.forEach((d, i) => (row[d] = r.dimensions[i]));
    metrics.forEach((m, i) => (row[m] = r.metrics[i]));
    return row;
  });
}

export function createServer(config: ServerConfig): McpServer {
  const client = new PlausibleClient(config.apiKey, config.baseUrl);
  const server = new McpServer({ name: "plausible-whenever-mcp", version: "1.0.0" });

  const siteIdSchema = z
    .string()
    .describe(
      config.defaultSiteId
        ? `Site domain (e.g. example.com). Defaults to "${config.defaultSiteId}" if omitted.`
        : "Site domain (e.g. example.com)."
    )
    .optional();

  function resolveSiteId(siteId?: string): string {
    const id = siteId ?? config.defaultSiteId;
    if (!id) {
      throw new Error(
        "No site_id provided and no PLAUSIBLE_DEFAULT_SITE_ID configured. Pass site_id or use list_sites to see available sites."
      );
    }
    return id;
  }

  /** Resolve a date_range string into Plausible's format, using the site's tz. */
  async function resolveDates(
    siteId: string,
    dateRange: string
  ): Promise<PlausibleDateRange> {
    const tz = config.timezone ?? (await client.getSiteTimezone(siteId));
    return resolveDateRange(dateRange, tz);
  }

  /**
   * Resolve a date_range that may be a keyword string OR an already-explicit
   * [start, end] tuple. Tuples pass through untouched.
   */
  async function resolveDatesFlexible(
    siteId: string,
    value: string | [string, string]
  ): Promise<PlausibleDateRange> {
    return typeof value === "string" ? resolveDates(siteId, value) : value;
  }

  // --- list_sites --------------------------------------------------------
  server.tool(
    "list_sites",
    "List all Plausible sites your API key can access, with their timezones. Note: the Sites API is often disabled on self-hosted Plausible — if so, this returns a note telling you to use the configured default site instead. It does NOT affect stats queries.",
    {},
    async () => {
      try {
        return text(await client.listSites());
      } catch (e) {
        // Self-hosted / Community Edition usually has the Sites API disabled,
        // which surfaces as a 404 (an HTML page). Translate that into a short,
        // actionable note instead of dumping HTML into the model's context.
        if (e instanceof PlausibleApiError && e.status === 404) {
          return text({
            sites_api_available: false,
            note:
              "The Sites API is not enabled on this Plausible instance (normal for self-hosted / Community Edition). This does NOT affect analytics — just query stats with an explicit site_id.",
            default_site_id: config.defaultSiteId ?? null,
            next_step: config.defaultSiteId
              ? `Use site_id "${config.defaultSiteId}" (the configured default) for stats queries.`
              : "Ask the user for the exact site domain (as shown in their Plausible dashboard) and pass it as site_id.",
          });
        }
        return toError(e);
      }
    }
  );

  // --- get_current_time --------------------------------------------------
  server.tool(
    "get_current_time",
    "Get the current date in a site's timezone (today + yesterday as concrete dates). Useful for grounding before analyzing recent data, or to double-check what 'yesterday' resolves to.",
    { site_id: siteIdSchema },
    async ({ site_id }) => {
      try {
        const id = resolveSiteId(site_id);
        const tz = config.timezone ?? (await client.getSiteTimezone(id));
        return text({ site_id: id, ...describeNow(tz) });
      } catch (e) {
        return toError(e);
      }
    }
  );

  // --- get_realtime_visitors ---------------------------------------------
  server.tool(
    "get_realtime_visitors",
    "Get the number of people currently on the site (last 5 minutes, real-time).",
    { site_id: siteIdSchema },
    async ({ site_id }) => {
      try {
        const id = resolveSiteId(site_id);
        const visitors = await client.getCurrentVisitors(id);
        return text({ site_id: id, current_visitors: visitors });
      } catch (e) {
        return toError(e);
      }
    }
  );

  // --- get_stats (aggregate) ---------------------------------------------
  server.tool(
    "get_stats",
    "Get aggregate stats (single totals) for a site over a period — visitors, pageviews, bounce rate, visit duration, etc. Use for overview/summary questions like 'how did we do yesterday?'.",
    {
      site_id: siteIdSchema,
      date_range: z.string().describe(DATE_RANGE_DESCRIPTION).default("30d"),
      metrics: z
        .array(z.enum(METRICS))
        .describe("Metrics to retrieve.")
        .default(DEFAULT_METRICS as (typeof METRICS)[number][]),
      filters: z
        .array(z.any())
        .optional()
        .describe(
          'Plausible v2 filters, e.g. [["is", "event:page", ["/pricing"]]] or [["contains", "event:page", ["/blog"]]].'
        ),
    },
    async ({ site_id, date_range, metrics, filters }) => {
      try {
        const id = resolveSiteId(site_id);
        const range = await resolveDates(id, date_range);
        const result = await client.query({
          site_id: id,
          metrics,
          date_range: range,
          filters: filters ?? undefined,
        });
        const row = result.results[0];
        const formatted: Record<string, unknown> = {};
        metrics.forEach((m, i) => (formatted[m] = row?.metrics[i] ?? null));
        return text({
          site_id: id,
          date_range: range,
          requested: date_range,
          metrics: formatted,
        });
      } catch (e) {
        return toError(e);
      }
    }
  );

  // --- get_timeseries ----------------------------------------------------
  server.tool(
    "get_timeseries",
    "Get traffic over time as a series of points (per hour, day, week or month). Use for trends, charts, and 'how did traffic change over the last N days'.",
    {
      site_id: siteIdSchema,
      date_range: z.string().describe(DATE_RANGE_DESCRIPTION).default("30d"),
      interval: z
        .enum(["hour", "date", "week", "month"])
        .describe("Granularity of each point. 'date' = daily.")
        .default("date"),
      metrics: z
        .array(z.enum(METRICS))
        .describe("Metrics to retrieve.")
        .default(["visitors", "pageviews"]),
      filters: z.array(z.any()).optional().describe("Plausible v2 filters."),
    },
    async ({ site_id, date_range, interval, metrics, filters }) => {
      try {
        const id = resolveSiteId(site_id);
        const range = await resolveDates(id, date_range);
        const dim =
          interval === "hour"
            ? "time:hour"
            : interval === "week"
              ? "time:week"
              : interval === "month"
                ? "time:month"
                : "time:day";
        const result = await client.query({
          site_id: id,
          metrics,
          date_range: range,
          dimensions: [dim],
          filters: filters ?? undefined,
        });
        const data = result.results.map((r) => {
          const row: Record<string, unknown> = { date: r.dimensions[0] };
          metrics.forEach((m, i) => (row[m] = r.metrics[i]));
          return row;
        });
        return text({
          site_id: id,
          date_range: range,
          requested: date_range,
          interval,
          data,
        });
      } catch (e) {
        return toError(e);
      }
    }
  );

  // --- get_breakdown -----------------------------------------------------
  server.tool(
    "get_breakdown",
    "Break stats down by one or more dimensions — top pages, traffic sources, countries, devices, browsers, UTM tags, etc. Returns ranked rows. Use for 'top pages yesterday', 'where did traffic come from last week', and similar.",
    {
      site_id: siteIdSchema,
      dimensions: z
        .array(z.enum(DIMENSIONS))
        .describe(
          "What to group by. Common: 'event:page' (top pages), 'visit:source' (sources), 'visit:country_name' (countries), 'visit:device', 'visit:browser'."
        ),
      date_range: z.string().describe(DATE_RANGE_DESCRIPTION).default("30d"),
      metrics: z
        .array(z.enum(METRICS))
        .describe("Metrics to retrieve.")
        .default(["visitors", "pageviews", "bounce_rate"]),
      filters: z.array(z.any()).optional().describe("Plausible v2 filters."),
      order_by: z
        .array(z.any())
        .optional()
        .describe('Sort order, e.g. [["visitors", "desc"]]. Defaults to first metric desc.'),
      limit: z.number().int().positive().max(1000).default(20).describe("Max rows to return."),
    },
    async ({ site_id, dimensions, date_range, metrics, filters, order_by, limit }) => {
      try {
        const id = resolveSiteId(site_id);
        const range = await resolveDates(id, date_range);
        const result = await client.query({
          site_id: id,
          metrics,
          date_range: range,
          dimensions,
          filters: filters ?? undefined,
          order_by: order_by ?? [[metrics[0], "desc"]],
          pagination: { limit },
        });
        return text({
          site_id: id,
          date_range: range,
          requested: date_range,
          dimensions,
          rows: shapeRows(result.results, dimensions, metrics),
          total_rows: result.meta.total_rows,
        });
      } catch (e) {
        return toError(e);
      }
    }
  );

  // --- compare_periods ---------------------------------------------------
  server.tool(
    "compare_periods",
    "Compare aggregate metrics between two periods side by side, with absolute and % deltas. Great for 'yesterday vs the day before', 'this week vs last week', or before/after a deploy. Both periods accept the same friendly keywords as date_range.",
    {
      site_id: siteIdSchema,
      period_a: z
        .string()
        .describe(`Baseline period (the 'before'). ${DATE_RANGE_DESCRIPTION}`),
      period_b: z
        .string()
        .describe(`Comparison period (the 'after'). ${DATE_RANGE_DESCRIPTION}`),
      metrics: z
        .array(z.enum(METRICS))
        .describe("Metrics to compare.")
        .default(DEFAULT_METRICS as (typeof METRICS)[number][]),
      filters: z.array(z.any()).optional().describe("Plausible v2 filters (applied to both)."),
    },
    async ({ site_id, period_a, period_b, metrics, filters }) => {
      try {
        const id = resolveSiteId(site_id);
        const [rangeA, rangeB] = await Promise.all([
          resolveDates(id, period_a),
          resolveDates(id, period_b),
        ]);
        const base = { site_id: id, metrics, filters: filters ?? undefined };
        const [resA, resB] = await Promise.all([
          client.query({ ...base, date_range: rangeA }),
          client.query({ ...base, date_range: rangeB }),
        ]);

        const pick = (res: typeof resA) => {
          const out: Record<string, number | null> = {};
          const row = res.results[0];
          metrics.forEach((m, i) => (out[m] = (row?.metrics[i] as number) ?? null));
          return out;
        };
        const a = pick(resA);
        const b = pick(resB);
        const deltas: Record<string, { absolute: number | null; percent: number | null }> = {};
        for (const m of metrics) {
          const va = a[m];
          const vb = b[m];
          if (va == null || vb == null) {
            deltas[m] = { absolute: null, percent: null };
          } else {
            const abs = vb - va;
            deltas[m] = {
              absolute: Math.round(abs * 100) / 100,
              percent: va !== 0 ? Math.round((abs / va) * 10000) / 100 : null,
            };
          }
        }

        return text({
          site_id: id,
          period_a: { requested: period_a, range: rangeA, metrics: a },
          period_b: { requested: period_b, range: rangeB, metrics: b },
          deltas,
        });
      } catch (e) {
        return toError(e);
      }
    }
  );

  // --- query (raw escape hatch) ------------------------------------------
  server.tool(
    "query",
    "Run a raw Plausible Stats API v2 query for anything the other tools don't cover (custom property breakdowns, multi-dimension + time series, comparisons, imports, behavioral filters). Friendly date keywords like 'yesterday' and 'last_week' ARE resolved here too (in the site's timezone), so you never need to know the date format.",
    {
      site_id: siteIdSchema,
      metrics: z.array(z.string()).describe("Metrics to retrieve."),
      date_range: z
        .union([z.string(), z.tuple([z.string(), z.string()])])
        .describe(DATE_RANGE_DESCRIPTION),
      dimensions: z.array(z.string()).optional().describe("Dimensions to group by."),
      filters: z.array(z.any()).optional().describe("Plausible v2 filters."),
      order_by: z.array(z.any()).optional().describe('e.g. [["visitors", "desc"]].'),
      pagination: z
        .object({ limit: z.number().optional(), offset: z.number().optional() })
        .optional(),
      include: z
        .object({
          imports: z.boolean().optional(),
          time_labels: z.boolean().optional(),
          total_rows: z.boolean().optional(),
          comparisons: z
            .object({
              mode: z.string(),
              date_range: z
                .union([z.string(), z.tuple([z.string(), z.string()])])
                .optional(),
            })
            .optional(),
        })
        .optional(),
    },
    async (args) => {
      try {
        const id = resolveSiteId(args.site_id);
        const date_range = await resolveDatesFlexible(id, args.date_range);

        // Resolve a comparison date_range keyword too, if present.
        let include = args.include;
        if (include?.comparisons?.date_range !== undefined) {
          include = {
            ...include,
            comparisons: {
              ...include.comparisons,
              date_range: await resolveDatesFlexible(
                id,
                include.comparisons.date_range
              ),
            },
          };
        }

        const result = await client.query({
          site_id: id,
          metrics: args.metrics,
          date_range,
          dimensions: args.dimensions,
          filters: args.filters,
          order_by: args.order_by,
          pagination: args.pagination,
          include,
        });
        return text(result);
      } catch (e) {
        return toError(e);
      }
    }
  );

  return server;
}
