import "server-only";
import { supabaseAdmin } from "@/lib/supabase/server";

/** True when the user already stored `max` rows in `table` during the last hour (keeps the tables from being flooded). */
export async function overHourlyLimit(table: "client_errors" | "ai_feedback", userId: string, max: number): Promise<boolean> {
  const since = new Date(Date.now() - 3600_000).toISOString();
  const { count, error } = await supabaseAdmin()
    .from(table)
    .select("id", { count: "exact", head: true })
    .eq("user_id", userId)
    .gte("created_at", since);
  return !error && (count ?? 0) >= max;
}

/** Failed attempts per key (e.g. the visitor's address) in a time window, kept in memory. */
const failures = new Map<string, { n: number; until: number }>();

export function tooManyFailures(key: string, max = 8, windowMs = 15 * 60_000): boolean {
  const f = failures.get(key);
  return !!f && f.until > Date.now() && f.n >= max;
}

export function recordFailure(key: string, windowMs = 15 * 60_000) {
  const now = Date.now();
  const f = failures.get(key);
  if (!f || f.until < now) failures.set(key, { n: 1, until: now + windowMs });
  else f.n++;
  if (failures.size > 5000) for (const [k, v] of failures) if (v.until < now) failures.delete(k);
}
