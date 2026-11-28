import type { NextRequest } from "next/server";

import { updateSession } from "@/lib/supabase/proxy";

export function proxy(request: NextRequest) {
  return updateSession(request);
}

export const config = {
  // Every page, so the login and role checks in updateSession run wherever someone goes.
  // Left out: Next's own build files, its image resizing and the favicon. The public online
  // shop (/shop) is let through inside updateSession, which also keeps the rule in one place.
  matcher: ["/((?!_next/static|_next/image|favicon\\.ico).*)"],
};
