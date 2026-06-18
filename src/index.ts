#!/usr/bin/env node

import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { createServer } from "./server.js";

const apiKey = process.env.PLAUSIBLE_API_KEY;
const baseUrl = process.env.PLAUSIBLE_BASE_URL;
const defaultSiteId = process.env.PLAUSIBLE_DEFAULT_SITE_ID;
let timezone = process.env.PLAUSIBLE_TIMEZONE || undefined;

if (!apiKey) {
  console.error(
    "Error: PLAUSIBLE_API_KEY environment variable is required.\n" +
      "Create a Stats API key in your Plausible account settings and set it, e.g.:\n" +
      "  PLAUSIBLE_API_KEY=xxxx node dist/index.js"
  );
  process.exit(1);
}

// Validate the timezone override early so a typo doesn't break date math.
if (timezone) {
  try {
    new Intl.DateTimeFormat("en-CA", { timeZone: timezone });
  } catch {
    console.error(
      `Warning: PLAUSIBLE_TIMEZONE "${timezone}" is not a valid IANA timezone; ignoring it.`
    );
    timezone = undefined;
  }
}

async function main() {
  const server = createServer({ apiKey: apiKey!, baseUrl, defaultSiteId, timezone });
  const transport = new StdioServerTransport();
  await server.connect(transport);
  console.error("plausible-nice-mcp running on stdio");
}

main().catch((error) => {
  console.error("Fatal error:", error);
  process.exit(1);
});
