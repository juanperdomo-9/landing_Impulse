import { publicUrl } from "@/lib/paths";
import { lock } from "@/lib/adminLock";

export async function POST(req: Request) {
  await lock();
  return Response.redirect(publicUrl("/admin"), 303);
}
