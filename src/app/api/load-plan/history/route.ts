import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { requireRoles } from "@/lib/session-auth";

export async function GET(req: NextRequest) {
  const auth = await requireRoles(["manager"]);
  if (!auth.ok) return NextResponse.json(auth.body, { status: auth.status });

  const date = req.nextUrl.searchParams.get("date");
  if (!date || !/^\d{4}-\d{2}-\d{2}$/.test(date)) return NextResponse.json({ error: "date param required (YYYY-MM-DD)" }, { status: 400 });

  try {
    const plans = await prisma.loadPlan.findMany({ where: { plan_date: new Date(`${date}T00:00:00.000Z`) }, include: { allocations: true }, orderBy: [{ plan_version: "desc" }, { truck_index: "asc" }] });
    return NextResponse.json({ date, plans, role: auth.role });
  } catch (err) {
    console.error("[GET /api/load-plan/history]", err);
    return NextResponse.json({ error: "Internal server error" }, { status: 500 });
  }
}
