import { test } from "node:test";
import assert from "node:assert/strict";
import { resolveDateRange } from "./dates.js";

// We anchor "now" via a fixed timezone where we can reason about the date.
// These tests assert structural correctness rather than a hardcoded "today",
// since the real date moves. We use a far-future explicit reference by
// checking shape and the deterministic relationships between keywords.

test("passes through native Plausible presets unchanged", () => {
  for (const p of ["day", "7d", "30d", "month", "6mo", "12mo", "year", "all", "24h"]) {
    assert.equal(resolveDateRange(p, "UTC"), p);
  }
});

test("single ISO date becomes a one-day range", () => {
  assert.deepEqual(resolveDateRange("2024-03-15", "UTC"), ["2024-03-15", "2024-03-15"]);
});

test("explicit range with comma", () => {
  assert.deepEqual(resolveDateRange("2024-01-01,2024-01-31", "UTC"), [
    "2024-01-01",
    "2024-01-31",
  ]);
});

test("explicit range with .. separator", () => {
  assert.deepEqual(resolveDateRange("2024-01-01..2024-01-31", "UTC"), [
    "2024-01-01",
    "2024-01-31",
  ]);
});

test("explicit range with / separator (the format the LLM reached for)", () => {
  assert.deepEqual(resolveDateRange("2026-05-18/2026-06-17", "UTC"), [
    "2026-05-18",
    "2026-06-17",
  ]);
});

test("explicit range with 'to' separator", () => {
  assert.deepEqual(resolveDateRange("2024-01-01 to 2024-01-31", "UTC"), [
    "2024-01-01",
    "2024-01-31",
  ]);
});

test("yesterday is a single day immediately before today", () => {
  const today = resolveDateRange("today", "UTC") as [string, string];
  const yesterday = resolveDateRange("yesterday", "UTC") as [string, string];
  assert.equal(yesterday[0], yesterday[1]); // single day
  const t = new Date(today[0] + "T00:00:00Z").getTime();
  const y = new Date(yesterday[0] + "T00:00:00Z").getTime();
  assert.equal(t - y, 24 * 60 * 60 * 1000);
});

test("keyword normalization: 'last week', 'last-week', 'LAST_WEEK' are equivalent", () => {
  const a = resolveDateRange("last week", "UTC");
  const b = resolveDateRange("last-week", "UTC");
  const c = resolveDateRange("LAST_WEEK", "UTC");
  assert.deepEqual(a, b);
  assert.deepEqual(b, c);
});

test("last_week is a 7-day Monday..Sunday range", () => {
  const [start, end] = resolveDateRange("last_week", "UTC") as [string, string];
  const s = new Date(start + "T00:00:00Z");
  const e = new Date(end + "T00:00:00Z");
  assert.equal(s.getUTCDay(), 1); // Monday
  assert.equal(e.getUTCDay(), 0); // Sunday
  assert.equal((e.getTime() - s.getTime()) / (24 * 3600 * 1000), 6);
});

test("last_month covers a full calendar month ending on its last day", () => {
  const [start, end] = resolveDateRange("last_month", "UTC") as [string, string];
  assert.match(start, /^\d{4}-\d{2}-01$/); // starts on the 1st
  const e = new Date(end + "T00:00:00Z");
  const dayAfter = new Date(e.getTime() + 24 * 3600 * 1000);
  assert.equal(dayAfter.getUTCDate(), 1); // end is the last day of the month
});

test("last_7_days spans exactly 7 days including today", () => {
  const [start, end] = resolveDateRange("last_7_days", "UTC") as [string, string];
  const days =
    (new Date(end + "T00:00:00Z").getTime() - new Date(start + "T00:00:00Z").getTime()) /
      (24 * 3600 * 1000) +
    1;
  assert.equal(days, 7);
});

test("'N days ago' resolves to a single day N days back", () => {
  const [s, e] = resolveDateRange("3 days ago", "UTC") as [string, string];
  assert.equal(s, e);
  const today = (resolveDateRange("today", "UTC") as [string, string])[0];
  const diff =
    (new Date(today + "T00:00:00Z").getTime() - new Date(s + "T00:00:00Z").getTime()) /
    (24 * 3600 * 1000);
  assert.equal(diff, 3);
});

test("'last 14 days' resolves to a rolling 14-day window", () => {
  const [s, e] = resolveDateRange("last 14 days", "UTC") as [string, string];
  const days =
    (new Date(e + "T00:00:00Z").getTime() - new Date(s + "T00:00:00Z").getTime()) /
      (24 * 3600 * 1000) +
    1;
  assert.equal(days, 14);
});

test("synonyms map to canonical keywords", () => {
  assert.deepEqual(resolveDateRange("previous month", "UTC"), resolveDateRange("last_month", "UTC"));
  assert.deepEqual(resolveDateRange("ytd", "UTC"), resolveDateRange("this_year", "UTC"));
  assert.deepEqual(resolveDateRange("the last week", "UTC"), resolveDateRange("last_week", "UTC"));
  assert.equal(resolveDateRange("all time", "UTC"), "all");
});

test("'day before yesterday' is two days back", () => {
  const [s, e] = resolveDateRange("day before yesterday", "UTC") as [string, string];
  assert.equal(s, e);
  const y = (resolveDateRange("yesterday", "UTC") as [string, string])[0];
  const diff =
    (new Date(y + "T00:00:00Z").getTime() - new Date(s + "T00:00:00Z").getTime()) /
    (24 * 3600 * 1000);
  assert.equal(diff, 1);
});

test("unrecognized input throws a helpful error", () => {
  assert.throws(() => resolveDateRange("sometime last spring", "UTC"), /Unrecognized date_range/);
});
