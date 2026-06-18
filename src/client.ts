/**
 * HTTP client for the Plausible Analytics API.
 *  - Stats API v2:  POST /api/v2/query        (the main data pool)
 *  - Sites API v1:  GET  /api/v1/sites         (list sites + timezones)
 *  - Realtime v1:   GET  /api/v1/stats/realtime/visitors
 *
 * Docs: https://plausible.io/docs/stats-api
 */

import type { PlausibleDateRange } from "./dates.js";

export interface PlausibleQueryParams {
  site_id: string;
  metrics: string[];
  date_range: PlausibleDateRange;
  dimensions?: string[];
  filters?: unknown[];
  order_by?: unknown[];
  pagination?: { limit?: number; offset?: number };
  include?: {
    imports?: boolean;
    time_labels?: boolean;
    total_rows?: boolean;
    comparisons?: {
      mode: string;
      date_range?: PlausibleDateRange;
    };
  };
}

export interface PlausibleQueryResult {
  results: Array<{
    dimensions: unknown[];
    metrics: unknown[];
    comparison?: { dimensions: unknown[]; metrics: unknown[]; change: unknown[] };
  }>;
  meta: {
    time_labels?: string[];
    total_rows?: number;
    metric_warnings?: Record<string, unknown>;
    imports_included?: boolean;
    [k: string]: unknown;
  };
  query: Record<string, unknown>;
}

export interface PlausibleSite {
  domain: string;
  timezone: string;
}

export class PlausibleApiError extends Error {
  constructor(public readonly status: number, public readonly body: string) {
    super(`Plausible API error (${status}): ${body}`);
    this.name = "PlausibleApiError";
  }
}

export class PlausibleClient {
  private readonly apiKey: string;
  private readonly baseUrl: string;
  private siteTimezones: Map<string, string> | null = null;

  constructor(apiKey: string, baseUrl = "https://plausible.io") {
    this.apiKey = apiKey;
    this.baseUrl = baseUrl.replace(/\/$/, "");
  }

  private headers(): Record<string, string> {
    return {
      Authorization: `Bearer ${this.apiKey}`,
      "Content-Type": "application/json",
    };
  }

  async query(params: PlausibleQueryParams): Promise<PlausibleQueryResult> {
    const body: Record<string, unknown> = {
      site_id: params.site_id,
      metrics: params.metrics,
      date_range: params.date_range,
    };
    if (params.dimensions?.length) body.dimensions = params.dimensions;
    if (params.filters?.length) body.filters = params.filters;
    if (params.order_by?.length) body.order_by = params.order_by;
    if (params.pagination) body.pagination = params.pagination;
    if (params.include) body.include = params.include;

    const res = await fetch(`${this.baseUrl}/api/v2/query`, {
      method: "POST",
      headers: this.headers(),
      body: JSON.stringify(body),
    });
    if (!res.ok) throw new PlausibleApiError(res.status, await res.text());
    return (await res.json()) as PlausibleQueryResult;
  }

  async getCurrentVisitors(siteId: string): Promise<number> {
    const res = await fetch(
      `${this.baseUrl}/api/v1/stats/realtime/visitors?site_id=${encodeURIComponent(
        siteId
      )}`,
      { headers: this.headers() }
    );
    if (!res.ok) throw new PlausibleApiError(res.status, await res.text());
    return (await res.json()) as number;
  }

  async listSites(): Promise<PlausibleSite[]> {
    const sites: PlausibleSite[] = [];
    let page = 1;
    for (;;) {
      const res = await fetch(
        `${this.baseUrl}/api/v1/sites?page=${page}&limit=100`,
        { headers: this.headers() }
      );
      if (!res.ok) throw new PlausibleApiError(res.status, await res.text());
      const data = (await res.json()) as { sites: PlausibleSite[] };
      sites.push(...data.sites);
      if (data.sites.length < 100) break;
      page++;
    }
    // Refresh the timezone cache while we're here.
    this.siteTimezones = new Map(sites.map((s) => [s.domain, s.timezone]));
    return sites;
  }

  /**
   * Best-effort lookup of a site's IANA timezone (for relative-date math).
   * Falls back to UTC if the site isn't found or the API call fails.
   */
  async getSiteTimezone(siteId: string): Promise<string> {
    if (!this.siteTimezones) {
      try {
        await this.listSites();
      } catch {
        return "UTC";
      }
    }
    return this.siteTimezones?.get(siteId) ?? "UTC";
  }
}
