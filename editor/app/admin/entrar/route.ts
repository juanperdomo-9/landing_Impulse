import { publicUrl } from "@/lib/paths";
import { isAdminEmail } from "@/lib/account";
import { passwordMatches, unlock } from "@/lib/adminLock";
import { recordFailure, tooManyFailures } from "@/lib/rateLimit";

/** Panel login form (plain POST + redirect, so the browser reloads /admin with the new cookie). */
export async function POST(req: Request) {
  // a few wrong passwords lock the panel login for 15 minutes for that address
  const who = (req.headers.get("cf-connecting-ip") ?? req.headers.get("x-forwarded-for")?.split(",")[0] ?? "").trim() || "?";
  if (tooManyFailures(who)) return Response.redirect(publicUrl("/admin?clave=bloqueada"), 303);
  const form = await req.formData();
  const email = String(form.get("email") ?? "").trim().toLowerCase();
  const ok = isAdminEmail(email) && passwordMatches(String(form.get("password") ?? ""));
  if (!ok) {
    recordFailure(who);
    // slow down guessing
    await new Promise((r) => setTimeout(r, 1500));
    return Response.redirect(publicUrl("/admin?clave=incorrecta"), 303);
  }
  await unlock(email);
  return Response.redirect(publicUrl("/admin"), 303);
}
