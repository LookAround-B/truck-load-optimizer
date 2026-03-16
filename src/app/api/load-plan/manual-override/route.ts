import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { classifyLoad, canPartition, type AllocationDraft, type Order, DEFAULT_TOLERANCE, OPTIMIZER_MAX_TRUCKS } from "@/lib/optimizer";
import { requireRoles } from "@/lib/session-auth";

interface ValidationError { field: string; message: string }

export async function POST(req: NextRequest) {
  const auth = await requireRoles(["admin", "manager"]);
  if (!auth.ok) return NextResponse.json(auth.body, { status: auth.status });

  let body: { allocations?: AllocationDraft[]; plan_id?: string };
  try { body = await req.json(); } catch { return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 }); }

  const { allocations, plan_id } = body;
  if (!allocations || !Array.isArray(allocations)) return NextResponse.json({ error: "allocations[] required" }, { status: 400 });

  const errors: ValidationError[] = [];

  try {
    const orderIds = [...new Set(allocations.map((a) => a.order_id))];
    const orders = await prisma.order.findMany({ where: { order_id: { in: orderIds } } });
    const orderMap = new Map((orders ?? []).map((o) => [o.order_id, o as unknown as Order]));

    const sumByOrder = new Map<string, number>();
    for (const a of allocations) sumByOrder.set(a.order_id, (sumByOrder.get(a.order_id) ?? 0) + a.plants_allocated);

    for (const [oid, total] of sumByOrder) {
      const order = orderMap.get(oid);
      if (!order) { errors.push({ field: `order_id:${oid}`, message: "Order not found" }); continue; }
      if (total > order.plants_remaining) errors.push({ field: `order_id:${oid}`, message: `Allocated ${total} exceeds plants_remaining ${order.plants_remaining}` });
      if (total > order.plants_ordered) errors.push({ field: `order_id:${oid}`, message: `Allocated ${total} exceeds plants_ordered ${order.plants_ordered}` });
    }

    for (const a of allocations.filter((x) => x.is_borrow || x.is_deferral)) {
      const order = orderMap.get(a.order_id);
      if (!order) continue;
      if (order.priority_level === "VIP" || order.priority_level === "High") errors.push({ field: `order_id:${a.order_id}`, message: `${order.priority_level} orders cannot be split` });
      if (order.do_not_split) errors.push({ field: `order_id:${a.order_id}`, message: `Order ${order.customer_name} is do_not_split` });
    }

    for (const a of allocations) if (!Number.isInteger(a.plants_allocated) || a.plants_allocated <= 0) errors.push({ field: `order_id:${a.order_id}`, message: "plants_allocated must be a positive integer" });

    const truckTotals = new Map<number, number>();
    for (const a of allocations.filter((x) => !x.is_deferral)) truckTotals.set(a.truck_index, (truckTotals.get(a.truck_index) ?? 0) + a.plants_allocated);

    for (const [idx, total] of truckTotals) {
      const zone = classifyLoad(total, DEFAULT_TOLERANCE);
      const feasible = canPartition(total, DEFAULT_TOLERANCE, OPTIMIZER_MAX_TRUCKS);
      if (!feasible || (zone !== "TRUCK_A_OK" && zone !== "TRUCK_B_OK" && zone !== "OVERLOAD")) errors.push({ field: `truck_index:${idx}`, message: `Truck ${idx} total ${total} invalid (zone=${zone})` });
    }

    if (errors.length === 0 && plan_id) {
      await prisma.$transaction(async (tx) => {
        await tx.allocation.deleteMany({ where: { load_plan_id: plan_id } });
        await tx.allocation.createMany({
          data: allocations.map((a) => ({
            order_id: a.order_id,
            load_plan_id: plan_id,
            delivery_date: new Date(`${a.delivery_date}T00:00:00.000Z`),
            truck_type: a.truck_type,
            truck_index: a.truck_index,
            plants_allocated: a.plants_allocated,
            is_borrow: a.is_borrow,
            is_deferral: a.is_deferral,
            split_reason: a.split_reason || null,
          })),
        });
      });
    }

    return NextResponse.json({ valid: errors.length === 0, errors, allocations, role: auth.role });
  } catch (err) {
    console.error("[POST /api/load-plan/manual-override]", err);
    return NextResponse.json({ error: "Internal server error" }, { status: 500 });
  }
}
