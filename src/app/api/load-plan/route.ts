import { NextRequest, NextResponse } from "next/server";
import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { runOptimizer, type OptimizerOutput, type TruckPlan } from "@/lib/optimizer";
import { isoToDate, nextDateIso, toIsoDate, toOptimizerOrder } from "@/lib/optimizer-adapter";
import { requireRoles, type UserRole } from "@/lib/session-auth";

function parseDate(date: string | null): string | null {
  if (!date || !/^\d{4}-\d{2}-\d{2}$/.test(date)) return null;
  return date;
}

function fromPersisted(plans: Array<{
  plan_id: string;
  plan_date: Date;
  truck_type: "A" | "B" | "MULTI";
  truck_index: number;
  truck_capacity: number;
  total_allocated: number;
  unused_capacity: number;
  plan_status: "OPTIMIZED" | "PARTIALLY_OPTIMIZED" | "INFEASIBLE" | "DRAFT" | "CONFIRMED" | "EMPTY";
  plan_version: number;
  reasoning_log: unknown;
  composite_score: number;
  optimizer_metrics: unknown;
  allocations: Array<{
    order_id: string;
    delivery_date: Date;
    truck_type: "A" | "B" | "MULTI";
    truck_index: number;
    plants_allocated: number;
    is_borrow: boolean;
    is_deferral: boolean;
    split_reason: string | null;
    order: { customer_name: string; area: string; priority_level: "VIP" | "High" | "Normal" | "Low" };
  }>;
}>): OptimizerOutput {
  const sorted = [...plans].sort((a, b) => a.truck_index - b.truck_index);
  const trucks: TruckPlan[] = sorted.map((p) => ({
    truck_index: p.truck_index,
    truck_label: `Truck ${p.truck_type}`,
    truck_type: p.truck_type,
    truck_capacity: p.truck_capacity,
    total_allocated: p.total_allocated,
    unused_capacity: p.unused_capacity,
    zone: p.truck_type === "A" ? "TRUCK_A_OK" : p.truck_type === "B" ? "TRUCK_B_OK" : "OVERLOAD",
    allocations: p.allocations.map((a) => ({
      order_id: a.order_id,
      customer_name: a.order.customer_name,
      area: a.order.area,
      delivery_date: toIsoDate(a.delivery_date),
      truck_type: a.truck_type,
      truck_index: a.truck_index,
      plants_allocated: a.plants_allocated,
      is_borrow: a.is_borrow,
      is_deferral: a.is_deferral,
      split_reason: a.split_reason ?? "",
      priority_level: a.order.priority_level,
    })),
  }));

  return {
    status: sorted[0]?.plan_status ?? "EMPTY",
    date: sorted[0] ? toIsoDate(sorted[0].plan_date) : "",
    trucks,
    all_allocations: trucks.flatMap((t) => t.allocations),
    reasoning_log: (sorted[0]?.reasoning_log as string[]) ?? [],
    metrics: (sorted[0]?.optimizer_metrics as OptimizerOutput["metrics"]) ?? {
      runtime_ms: 0,
      borrow_count: 0,
      deferral_count: 0,
      split_count: 0,
      candidate_evaluations: 0,
    },
    composite_score: sorted[0]?.composite_score ?? 0,
  };
}

async function persistDraft(date: string, result: OptimizerOutput) {
  const planDate = isoToDate(date);

  await prisma.$transaction(async (tx) => {
    await tx.allocation.deleteMany({ where: { load_plan: { plan_date: planDate, is_confirmed: false } } });
    await tx.loadPlan.deleteMany({ where: { plan_date: planDate, is_confirmed: false } });

    const latestVersion = await tx.loadPlan.findFirst({ where: { plan_date: planDate }, orderBy: { plan_version: "desc" }, select: { plan_version: true } });
    const version = latestVersion?.plan_version ?? 1;

    const created: Array<{ plan_id: string; truck_index: number }> = [];

    for (const truck of result.trucks) {
      const plan = await tx.loadPlan.create({
        data: {
          plan_date: planDate,
          truck_type: truck.truck_type,
          truck_index: truck.truck_index,
          truck_capacity: truck.truck_capacity,
          total_allocated: truck.total_allocated,
          unused_capacity: truck.unused_capacity,
          plan_status: "DRAFT",
          plan_version: version,
          is_confirmed: false,
          reasoning_log: result.reasoning_log as Prisma.InputJsonValue,
          optimizer_metrics: result.metrics as unknown as Prisma.InputJsonValue,
          composite_score: result.composite_score,
        },
      });
      created.push({ plan_id: plan.plan_id, truck_index: truck.truck_index });
    }

    const planByIndex = new Map(created.map((p) => [p.truck_index, p.plan_id]));
    const allocations = result.all_allocations
      .filter((a) => !a.is_deferral)
      .map((a) => ({
        order_id: a.order_id,
        load_plan_id: planByIndex.get(a.truck_index)!,
        delivery_date: isoToDate(a.delivery_date),
        truck_type: a.truck_type,
        truck_index: a.truck_index,
        plants_allocated: a.plants_allocated,
        is_borrow: a.is_borrow,
        is_deferral: a.is_deferral,
        split_reason: a.split_reason || null,
      }));

    if (allocations.length > 0) await tx.allocation.createMany({ data: allocations });
  });

  return prisma.loadPlan.findFirst({
    where: { plan_date: planDate, is_confirmed: false },
    orderBy: { truck_index: "asc" },
    select: { plan_id: true, plan_version: true },
  });
}

export async function GET(req: NextRequest) {
  const auth = await requireRoles(["admin", "manager", "viewer"]);
  if (!auth.ok) return NextResponse.json(auth.body, { status: auth.status });

  const date = parseDate(req.nextUrl.searchParams.get("date"));
  if (!date) return NextResponse.json({ error: "date param required (YYYY-MM-DD)" }, { status: 400 });

  try {
    const planDate = isoToDate(date);
    const confirmedPlans = await prisma.loadPlan.findMany({
      where: { plan_date: planDate, is_confirmed: true },
      include: { allocations: { include: { order: true } } },
      orderBy: { truck_index: "asc" },
    });

    if (confirmedPlans.length > 0) {
      return NextResponse.json({
        source: "confirmed",
        result: fromPersisted(confirmedPlans as never),
        planId: confirmedPlans[0].plan_id,
        planVersion: confirmedPlans[0].plan_version,
        role: auth.role,
      });
    }

    if (auth.role === "viewer") {
      return NextResponse.json({ error: "No confirmed plan available for this date. Viewer role cannot run optimizer." }, { status: 403 });
    }

    const tomorrow = nextDateIso(date, 1);
    const dayAfter = nextDateIso(date, 2);
    const [todayOrders, tomorrowOrders, dayAfterOrders, tomorrowConfirmed, dayAfterConfirmed] = await Promise.all([
      prisma.order.findMany({ where: { delivery_date: isoToDate(date), status: { in: ["pending", "partial"] } } }),
      prisma.order.findMany({ where: { delivery_date: isoToDate(tomorrow), status: { in: ["pending", "partial"] } } }),
      prisma.order.findMany({ where: { delivery_date: isoToDate(dayAfter), status: { in: ["pending", "partial"] } } }),
      prisma.loadPlan.findFirst({ where: { plan_date: isoToDate(tomorrow), is_confirmed: true }, select: { plan_id: true } }),
      prisma.loadPlan.findFirst({ where: { plan_date: isoToDate(dayAfter), is_confirmed: true }, select: { plan_id: true } }),
    ]);

    const result = runOptimizer({
      date,
      todayOrders: todayOrders.map(toOptimizerOrder),
      tomorrowOrders: tomorrowOrders.map(toOptimizerOrder),
      dayAfterOrders: dayAfterOrders.map(toOptimizerOrder),
      tomorrowConfirmed: !!tomorrowConfirmed,
      dayAfterConfirmed: !!dayAfterConfirmed,
    });

    const draftMeta = await persistDraft(date, result);

    return NextResponse.json({
      source: "fresh",
      result,
      planId: draftMeta?.plan_id ?? null,
      planVersion: draftMeta?.plan_version ?? 1,
      role: auth.role as UserRole,
    });
  } catch (err) {
    console.error("[GET /api/load-plan]", err);
    return NextResponse.json({ error: "Internal server error" }, { status: 500 });
  }
}
