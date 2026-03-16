import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { requireRoles } from "@/lib/session-auth";

export async function POST(req: NextRequest) {
  const auth = await requireRoles(["admin", "manager"]);
  if (!auth.ok) return NextResponse.json(auth.body, { status: auth.status });

  let body: { plan_id?: string; plan_version?: number; confirmed_by?: string };
  try { body = await req.json(); } catch { return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 }); }

  const { plan_id, plan_version, confirmed_by = auth.role } = body;
  if (!plan_id || typeof plan_version !== "number") return NextResponse.json({ error: "plan_id (string) and plan_version (number) are required" }, { status: 400 });

  try {
    const response = await prisma.$transaction(async (tx) => {
      const seedPlan = await tx.loadPlan.findUnique({ where: { plan_id } });
      if (!seedPlan) return { ok: false, code: "NOT_FOUND", message: "Draft plan not found" } as const;
      if (seedPlan.is_confirmed) return { ok: true, plan_id: seedPlan.plan_id } as const;

      const existingConfirmed = await tx.loadPlan.findFirst({ where: { plan_date: seedPlan.plan_date, is_confirmed: true } });
      const currentVersion = existingConfirmed?.plan_version ?? seedPlan.plan_version;
      if (plan_version !== currentVersion) return { ok: false, code: "VERSION_CONFLICT", message: "Plan version conflict", currentVersion } as const;

      const draftPlans = await tx.loadPlan.findMany({ where: { plan_date: seedPlan.plan_date, plan_version: seedPlan.plan_version, is_confirmed: false }, include: { allocations: true } });
      if (draftPlans.length === 0) return { ok: false, code: "NOT_FOUND", message: "No draft plans to confirm" } as const;

      const allocations = draftPlans.flatMap((p) => p.allocations);
      const orderIds = [...new Set(allocations.map((a) => a.order_id))];
      const orders = await tx.order.findMany({ where: { order_id: { in: orderIds } } });
      const orderMap = new Map(orders.map((o) => [o.order_id, o]));

      for (const alloc of allocations) {
        const order = orderMap.get(alloc.order_id);
        if (!order) return { ok: false, code: "VALIDATION_FAILED", message: `Order not found: ${alloc.order_id}` } as const;
        if (alloc.plants_allocated > order.plants_remaining) return { ok: false, code: "VALIDATION_FAILED", message: `Allocation exceeds plants_remaining for ${order.customer_name}` } as const;
      }

      for (const alloc of allocations) {
        const order = orderMap.get(alloc.order_id)!;
        const remaining = Math.max(order.plants_remaining - alloc.plants_allocated, 0);
        await tx.order.update({ where: { order_id: alloc.order_id }, data: { plants_remaining: remaining, split_count: { increment: alloc.is_borrow || alloc.is_deferral ? 1 : 0 }, status: remaining === 0 ? "delivered" : "partial" } });
        orderMap.set(alloc.order_id, { ...order, plants_remaining: remaining });
      }

      await tx.loadPlan.updateMany({ where: { plan_date: seedPlan.plan_date, plan_version: seedPlan.plan_version, is_confirmed: false }, data: { is_confirmed: true, confirmed_by, confirmed_at: new Date(), plan_status: "CONFIRMED" } });
      await tx.allocation.updateMany({ where: { load_plan: { plan_date: seedPlan.plan_date, plan_version: seedPlan.plan_version } }, data: { confirmed_by, confirmed_at: new Date() } });
      await tx.loadPlan.deleteMany({ where: { plan_date: seedPlan.plan_date, is_confirmed: false, NOT: { plan_version: seedPlan.plan_version } } });

      return { ok: true, plan_id } as const;
    });

    if (!response.ok) {
      const status = response.code === "VERSION_CONFLICT" ? 409 : response.code === "NOT_FOUND" ? 404 : 422;
      return NextResponse.json({ error: response.message, code: response.code, currentVersion: (response as { currentVersion?: number }).currentVersion }, { status });
    }

    const plan = await prisma.loadPlan.findUnique({ where: { plan_id }, include: { allocations: true } });
    return NextResponse.json({ ok: true, plan, role: auth.role });
  } catch (err) {
    console.error("[POST /api/load-plan/confirm]", err);
    return NextResponse.json({ error: "Internal server error" }, { status: 500 });
  }
}
