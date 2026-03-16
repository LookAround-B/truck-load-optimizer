"use client";

import { signOut, useSession } from "next-auth/react";

export default function UserBadge() {
  const { data } = useSession();
  const user = data?.user;

  return (
    <div className="ml-auto flex items-center gap-3 text-xs">
      <span className="text-gray-400">{user?.username ?? user?.name ?? "user"}</span>
      <span className="px-2 py-1 rounded border border-gray-700 text-gray-300">{user?.role ?? "viewer"}</span>
      <button onClick={() => signOut({ callbackUrl: "/login" })} className="text-red-300 hover:text-red-200">
        Sign out
      </button>
    </div>
  );
}
