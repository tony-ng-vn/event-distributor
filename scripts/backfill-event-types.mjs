#!/usr/bin/env node
/**
 * List or classify untyped events via InsForge admin SDK (rules mode).
 *
 * Usage:
 *   node --env-file=.env.local scripts/backfill-event-types.mjs
 *   node --env-file=.env.local scripts/backfill-event-types.mjs --apply --limit 50
 *
 * Prefer POST /api/admin/event-types/backfill from an admin session when the
 * app is running (supports insforge mode). This script only applies keyword rules.
 */

import { createAdminClient } from "@insforge/sdk";
import { classifyEventWithRules } from "../src/lib/event-type-rules.mjs";

function argValue(flag, fallback) {
  const idx = process.argv.indexOf(flag);
  if (idx === -1) return fallback;
  return process.argv[idx + 1] ?? fallback;
}

const apply = process.argv.includes("--apply");
const limit = Number(argValue("--limit", "100"));
const baseUrl = process.env.INSFORGE_URL ?? process.env.NEXT_PUBLIC_INSFORGE_URL;
const apiKey = process.env.INSFORGE_API_KEY;

if (!baseUrl || !apiKey) {
  console.error("Missing INSFORGE_URL / INSFORGE_API_KEY");
  process.exit(1);
}

const db = createAdminClient({ baseUrl, apiKey });
const { data, error } = await db.database
  .from("events")
  .select(
    "id, title, description, location, host_name, is_online, type_source, primary_type",
  )
  .eq("type_source", "untyped")
  .limit(Number.isFinite(limit) ? limit : 100);

if (error) {
  console.error(error.message);
  process.exit(1);
}

const rows = data ?? [];
console.log(`Untyped events: ${rows.length}`);

let updated = 0;
for (const row of rows) {
  const result = classifyEventWithRules({
    title: row.title ?? "",
    description: row.description ?? "",
    location: row.location ?? "",
    hostName: row.host_name ?? null,
    isOnline: Boolean(row.is_online),
  });
  console.log(`- ${row.id}  [${result.primaryType}]  ${row.title}`);
  if (!apply) continue;

  const { error: updateError } = await db.database
    .from("events")
    .update({
      primary_type: result.primaryType,
      secondary_types: result.secondaryTypes,
      type_confidence: result.confidence,
      type_source: result.source,
      type_rationale: result.rationale,
      typed_at: new Date().toISOString(),
    })
    .eq("id", row.id)
    .eq("type_source", "untyped");

  if (updateError) {
    console.error(`  failed: ${updateError.message}`);
  } else {
    updated += 1;
  }
}

if (apply) {
  console.log(`Updated ${updated}/${rows.length}`);
} else {
  console.log("Dry run. Pass --apply to write rules classifications.");
}
