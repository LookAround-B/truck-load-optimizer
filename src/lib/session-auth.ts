import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth-options";

export type UserRole = "admin" | "manager" | "viewer";

export async function getSessionRole(): Promise<UserRole | null> {
  const session = await getServerSession(authOptions);
  return session?.user?.role ?? null;
}

export async function requireRoles(allowed: UserRole[]) {
  const session = await getServerSession(authOptions);
  if (!session?.user) {
    return { ok: false as const, status: 401, body: { error: "UNAUTHORIZED" } };
  }
  const role = session.user.role as UserRole;
  if (!allowed.includes(role)) {
    return {
      ok: false as const,
      status: 403,
      body: { error: "FORBIDDEN", message: `Role ${role} cannot perform this action`, allowed },
    };
  }
  return { ok: true as const, session, role };
}
