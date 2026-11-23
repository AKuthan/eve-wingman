/**
 * Unit tests for the local-time helper (src/time.ts): offsets, DST, fractional
 * offsets, EVE_WINGMAN_TIMEZONE override and invalid-zone fallback.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { DEFAULT_TIMEZONE, localTimeZone, toLocal } from "../time.js";

const withZone = (zone: string | undefined, fn: () => void) => {
  const prev = process.env.EVE_WINGMAN_TIMEZONE;
  if (zone === undefined) delete process.env.EVE_WINGMAN_TIMEZONE;
  else process.env.EVE_WINGMAN_TIMEZONE = zone;
  try {
    fn();
  } finally {
    if (prev === undefined) delete process.env.EVE_WINGMAN_TIMEZONE;
    else process.env.EVE_WINGMAN_TIMEZONE = prev;
  }
};

test("default zone is Europe/Istanbul (UTC+3 all year)", () => {
  withZone(undefined, () => {
    assert.equal(DEFAULT_TIMEZONE, "Europe/Istanbul");
    assert.equal(localTimeZone(), "Europe/Istanbul");
    assert.equal(toLocal("2026-01-15T10:00:00Z"), "2026-01-15T13:00:00+03:00");
    assert.equal(toLocal("2026-07-15T10:00:00Z"), "2026-07-15T13:00:00+03:00");
    assert.equal(toLocal("2026-11-23T22:30:00Z"), "2026-11-24T01:30:00+03:00", "date rolls over");
  });
});

test("explicit zones: DST, fractional and negative offsets, UTC", () => {
  assert.equal(toLocal("2026-01-15T12:00:00Z", "America/New_York"), "2026-01-15T07:00:00-05:00");
  assert.equal(toLocal("2026-07-15T12:00:00Z", "America/New_York"), "2026-07-15T08:00:00-04:00");
  assert.equal(toLocal("2026-01-15T12:00:00Z", "Asia/Kolkata"), "2026-01-15T17:30:00+05:30");
  assert.equal(toLocal("2026-01-15T12:00:00Z", "America/St_Johns"), "2026-01-15T08:30:00-03:30");
  assert.equal(toLocal("2026-01-15T12:00:00Z", "UTC"), "2026-01-15T12:00:00+00:00");
  assert.equal(toLocal("2026-01-15T00:30:00Z", "Europe/London"), "2026-01-15T00:30:00+00:00", "midnight hour is 00, not 24");
});

test("result is the same instant as the UTC input", () => {
  for (const zone of ["Europe/Istanbul", "America/New_York", "Asia/Kolkata", "Pacific/Chatham"]) {
    const iso = "2026-03-29T01:15:42Z";
    assert.equal(Date.parse(toLocal(iso, zone)!), Date.parse(iso), zone);
  }
});

test("null, undefined and garbage map to null", () => {
  assert.equal(toLocal(null), null);
  assert.equal(toLocal(undefined), null);
  assert.equal(toLocal(""), null);
  assert.equal(toLocal("not a date"), null);
});

test("EVE_WINGMAN_TIMEZONE overrides the zone; invalid values fall back to the default", () => {
  withZone("Asia/Tokyo", () => {
    assert.equal(localTimeZone(), "Asia/Tokyo");
    assert.equal(toLocal("2026-01-15T12:00:00Z"), "2026-01-15T21:00:00+09:00");
  });
  withZone("  ", () => assert.equal(localTimeZone(), DEFAULT_TIMEZONE));
  withZone("Mars/Olympus_Mons", () => {
    const origError = console.error;
    const logged: string[] = [];
    console.error = (...a: unknown[]) => void logged.push(a.join(" "));
    try {
      assert.equal(localTimeZone(), DEFAULT_TIMEZONE);
      assert.equal(toLocal("2026-01-15T12:00:00Z"), "2026-01-15T15:00:00+03:00");
      localTimeZone();
    } finally {
      console.error = origError;
    }
    assert.equal(logged.length, 1, "warned once on stderr");
    assert.match(logged[0], /Mars\/Olympus_Mons/);
  });
});
