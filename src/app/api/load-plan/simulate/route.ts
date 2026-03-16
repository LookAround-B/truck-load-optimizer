import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { simulateOptimizer, type OptimizerConfig, type Order } from "@/lib/optimizer";
import { isoToDate, nextDateIso, toOptimizerOrder } from "@/lib/optimizer-adapter";
import { requireRoles } from "@/lib/session-auth";

export async function POST(req: NextRequest) {
  const auth = await requireRoles(["admin", "manager"]);
  if (!auth.ok) return NextResponse.json(auth.body, { status: auth.status });

  let body: { date?: string; todayOrders?: Order[]; tomorrowOrders?: Order[]; dayAfterOrders?: Order[]; config?: Partial<OptimizerConfig>; isManagerOverride?: boolean };
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 });
  }

  const date = body.date;
  if (!date || !/^\d{4}-\d{2}-\d{2}$/.test(date)) return NextResponse.json({ error: "date (YYYY-MM-DD) required" }, { status: 400 });

  try {
    const tomorrow = nextDateIso(date, 1);
    const dayAfter = nextDateIso(date, 2);
    const [dbToday, dbTomorrow, dbDayAfter, tomorrowConfirmed, dayAfterConfirmed] = await Promise.all([
      prisma.order.findMany({ where: { delivery_date: isoToDate(date), status: { in: ["pending", "partial"] } } }),
      prisma.order.findMany({ where: { delivery_date: isoToDate(tomorrow), status: { in: ["pending", "partial"] } } }),
      prisma.order.findMany({ where: { delivery_date: isoToDate(dayAfter), status: { in: ["pending", "partial"] } } }),
      prisma.loadPlan.findFirst({ where: { plan_date: isoToDate(tomorrow), is_confirmed: true }, select: { plan_id: true } }),
      prisma.loadPlan.findFirst({ where: { plan_date: isoToDate(dayAfter), is_confirmed: true }, select: { plan_id: true } }),
    ]);

    const result = simulateOptimizer({
      date,
      todayOrders: body.todayOrders ?? dbToday.map(toOptimizerOrder),
      tomorrowOrders: body.tomorrowOrders ?? dbTomorrow.map(toOptimizerOrder),
      dayAfterOrders: body.dayAfterOrders ?? dbDayAfter.map(toOptimizerOrder),
      tomorrowConfirmed: !!tomorrowConfirmed,
      dayAfterConfirmed: !!dayAfterConfirmed,
      config: body.config,
      isManagerOverride: body.isManagerOverride,
    });

    return NextResponse.json({ simulated: true, result, role: auth.role });
  } catch (err) {
    console.error("[POST /api/load-plan/simulate]", err);
    return NextResponse.json({ error: "Internal server error" }, { status: 500 });
  }
}
