"use client";

import { signIn, useSession } from "next-auth/react";
import { useRouter } from "next/navigation";
import { useState } from "react";

export default function LoginPage() {
  const router = useRouter();
  const { status } = useSession();
  const [username, setUsername] = useState("admin");
  const [password, setPassword] = useState("Pass@123");
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  if (status === "authenticated") {
    router.replace("/admin/load-planning");
  }

  async function onSubmit(e: React.FormEvent) {
    e.preventDefault();
    setLoading(true);
    setError(null);

    const result = await signIn("credentials", {
      username,
      password,
      redirect: false,
    });

    setLoading(false);

    if (result?.error) {
      setError("Invalid username or password");
      return;
    }

    router.push("/admin/load-planning");
    router.refresh();
  }

  return (
    <main className="min-h-screen bg-gray-950 text-gray-100 flex items-center justify-center px-4">
      <form onSubmit={onSubmit} className="w-full max-w-sm bg-gray-900 border border-gray-700 rounded-xl p-6">
        <h1 className="text-xl font-bold mb-1">Sign In</h1>
        <p className="text-xs text-gray-400 mb-4">Use seeded users: admin / manager / viewer (password: Pass@123)</p>

        <label className="text-xs text-gray-400">Username</label>
        <input value={username} onChange={(e) => setUsername(e.target.value)} className="mt-1 mb-3 w-full bg-gray-800 border border-gray-600 rounded px-3 py-2 text-sm" />

        <label className="text-xs text-gray-400">Password</label>
        <input type="password" value={password} onChange={(e) => setPassword(e.target.value)} className="mt-1 mb-4 w-full bg-gray-800 border border-gray-600 rounded px-3 py-2 text-sm" />

        {error && <div className="bg-red-900 border border-red-700 rounded p-2 mb-3 text-red-200 text-sm">{error}</div>}

        <button disabled={loading} className="w-full bg-blue-600 hover:bg-blue-700 disabled:opacity-50 rounded px-3 py-2 text-sm font-semibold">
          {loading ? "Signing in..." : "Sign In"}
        </button>
      </form>
    </main>
  );
}
