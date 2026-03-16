"use client";

import { useCallback, useState } from "react";
import { useSession } from "next-auth/react";
import type { OptimizerOutput, PlanStatus, TruckPlan } from "@/lib/optimizer";
import type { UserRole } from "@/lib/session-auth";

interface PlanResponse {
  source?: "confirmed" | "fresh";
  result?: OptimizerOutput;
  planId?: string | null;
  planVersion?: number;
  role?: UserRole;
  error?: string;
}

function todayISO() {
  return new Date().toISOString().slice(0, 10);
}

function statusColor(status: PlanStatus | undefined): string {
  switch (status) {
    case "OPTIMIZED": return "bg-green-700 text-green-100";
    case "PARTIALLY_OPTIMIZED": return "bg-yellow-700 text-yellow-100";
    case "INFEASIBLE": return "bg-red-700 text-red-100";
    case "EMPTY": return "bg-gray-700 text-gray-300";
    case "CONFIRMED": return "bg-blue-700 text-blue-100";
    default: return "bg-gray-700 text-gray-300";
  }
}

function TruckCard({ truck }: { truck: TruckPlan }) {
  const fillPct = Math.round((truck.total_allocated / truck.truck_capacity) * 100);
  return (
    <div className="border border-gray-700 rounded-lg p-4 bg-gray-900">
      <div className="flex items-center justify-between mb-3">
        <span className="font-bold text-base">{truck.truck_label}</span>
        <span className="text-xs px-2 py-0.5 rounded border border-gray-600">{truck.zone}</span>
      </div>
      <div className="mb-3">
        <div className="flex justify-between text-xs text-gray-400 mb-1">
          <span>{truck.total_allocated.toLocaleString()} plants</span>
          <span>{fillPct}% of {truck.truck_capacity.toLocaleString()}</span>
        </div>
        <div className="w-full bg-gray-700 rounded-full h-2">
          <div className={`h-2 rounded-full ${truck.unused_capacity <= 300 ? "bg-green-500" : "bg-red-500"}`} style={{ width: `${Math.min(fillPct, 100)}%` }} />
        </div>
      </div>
    </div>
  );
}

export default function LoadPlanningPage() {
  const { data: session } = useSession();
  const role = (session?.user?.role as UserRole | undefined) ?? "viewer";
  const viewer = role === "viewer";

  const [date, setDate] = useState(todayISO);
  const [result, setResult] = useState<OptimizerOutput | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [planId, setPlanId] = useState<string | null>(null);
  const [planVersion, setPlanVersion] = useState(1);
  const [isSimulated, setIsSimulated] = useState(false);
  const [confirmStatus, setConfirmStatus] = useState<string | null>(null);

  const fetchPlan = useCallback(async () => {
    setLoading(true);
    setError(null);
    setConfirmStatus(null);
    try {
      const res = await fetch(`/api/load-plan?date=${date}`);
      const json: PlanResponse = await res.json();
      if (!res.ok || json.error || !json.result) {
        setError(json.error ?? `Failed with ${res.status}`);
        return;
      }
      setResult(json.result);
      setPlanId(json.planId ?? null);
      setPlanVersion(json.planVersion ?? 1);
      setIsSimulated(false);
    } catch (e) {
      setError(String(e));
    } finally {
      setLoading(false);
    }
  }, [date]);

  const simulate = useCallback(async () => {
    if (viewer) {
      setError("Viewer role cannot simulate plans.");
      return;
    }
    setLoading(true);
    setError(null);
    try {
      const res = await fetch("/api/load-plan/simulate", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ date }),
      });
      const json = await res.json();
      if (!res.ok || json.error || !json.result) {
        setError(json.error ?? `Failed with ${res.status}`);
        return;
      }
      setResult(json.result as OptimizerOutput);
      setIsSimulated(true);
    } catch (e) {
      setError(String(e));
    } finally {
      setLoading(false);
    }
  }, [date, viewer]);

  const confirmPlan = useCallback(async () => {
    if (viewer) {
      setConfirmStatus("Viewer role cannot confirm plans.");
      return;
    }
    if (!planId) {
      setConfirmStatus("No draft plan to confirm. Run optimizer first.");
      return;
    }

    setLoading(true);
    setConfirmStatus(null);
    try {
      const res = await fetch("/api/load-plan/confirm", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ plan_id: planId, plan_version: planVersion, confirmed_by: role }),
      });
      const json = await res.json();
      if (!res.ok) {
        setConfirmStatus(`Error ${res.status}: ${json.error ?? "Confirm failed"}`);
        return;
      }
      setConfirmStatus("Plan confirmed successfully.");
      await fetchPlan();
    } catch (e) {
      setConfirmStatus(String(e));
    } finally {
      setLoading(false);
    }
  }, [fetchPlan, planId, planVersion, role, viewer]);

  return (
    <div className="max-w-6xl mx-auto px-4 py-6">
      <div className="flex items-center justify-between mb-6">
        <div>
          <h1 className="text-xl font-bold">Load Planning</h1>
          <p className="text-xs text-gray-500 mt-0.5">Truck Load Optimizer MVP (Prisma + PostgreSQL)</p>
        </div>
        <div className="flex items-center gap-3">
          <span className="text-xs px-2 py-1 rounded border border-gray-700 text-gray-300">role: {role}</span>
          {result && <span className={`px-3 py-1 rounded text-sm font-bold ${statusColor(result.status)}`}>{result.status}{isSimulated ? " (SIMULATED)" : ""}</span>}
        </div>
      </div>

      {viewer && <div className="bg-blue-950 border border-blue-800 rounded p-3 mb-4 text-blue-200 text-sm">Viewer mode: you can only view confirmed plans.</div>}

      <div className="flex flex-wrap gap-2 mb-6 items-center">
        <input type="date" value={date} onChange={(e) => setDate(e.target.value)} className="bg-gray-800 border border-gray-600 rounded px-3 py-1.5 text-sm" />
        <button onClick={fetchPlan} disabled={loading} className="bg-blue-600 hover:bg-blue-700 disabled:opacity-50 px-4 py-1.5 rounded text-sm font-semibold">{loading ? "Running..." : viewer ? "Load Confirmed Plan" : "Run Optimizer"}</button>
        <button onClick={simulate} disabled={loading || viewer} className="bg-gray-700 hover:bg-gray-600 disabled:opacity-50 px-4 py-1.5 rounded text-sm">Simulate</button>
        <button onClick={confirmPlan} disabled={loading || !planId || isSimulated || viewer} className="bg-green-700 hover:bg-green-600 disabled:opacity-50 px-4 py-1.5 rounded text-sm font-semibold">Confirm Plan</button>
      </div>

      {error && <div className="bg-red-900 border border-red-700 rounded p-3 mb-4 text-red-200 text-sm">{error}</div>}
      {confirmStatus && <div className="bg-gray-800 border border-gray-600 rounded p-3 mb-4 text-sm">{confirmStatus}</div>}

      {result && <div className="grid grid-cols-1 md:grid-cols-2 gap-4">{result.trucks.map((truck, i) => <TruckCard key={i} truck={truck} />)}</div>}
    </div>
  );
}
