import { NextRequest, NextResponse } from "next/server";
import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { requireRoles } from "@/lib/session-auth";

type Params = { params: { id: string } };

export async function GET(_req: NextRequest, { params }: Params) {
  const auth = await requireRoles(["admin", "manager", "viewer"]);
  if (!auth.ok) return NextResponse.json(auth.body, { status: auth.status });

  try {
    const order = await prisma.order.findUnique({ where: { order_id: params.id }, include: { allocations: true } });
    if (!order) return NextResponse.json({ error: "Order not found" }, { status: 404 });
    return NextResponse.json({ order: { ...order, delivery_date: order.delivery_date.toISOString().slice(0, 10) }, role: auth.role });
  } catch (err) {
    console.error("[GET /api/orders/[id]]", err);
    return NextResponse.json({ error: "Internal server error" }, { status: 500 });
  }
}

const MUTABLE_FIELDS = ["customer_name", "area", "delivery_date", "price_per_plant", "advance_payment", "priority_level", "do_not_split", "max_split_override", "notes"] as const;

export async function PATCH(req: NextRequest, { params }: Params) {
  const auth = await requireRoles(["admin", "manager"]);
  if (!auth.ok) return NextResponse.json(auth.body, { status: auth.status });

  let body: Record<string, unknown>;
  try { body = await req.json(); } catch { return NextResponse.json({ error: "Invalid JSON" }, { status: 400 }); }

  try {
    const current = await prisma.order.findUnique({ where: { order_id: params.id } });
    if (!current) return NextResponse.json({ error: "Order not found" }, { status: 404 });
    if ((current.status === "delivered" || current.status === "cancelled") && !body.isManagerOverride) return NextResponse.json({ error: `Cannot edit a ${current.status} order without Manager override.` }, { status: 422 });
    if ("plants_ordered" in body) return NextResponse.json({ error: "plants_ordered is immutable after creation." }, { status: 422 });

    const update: Record<string, unknown> = {};
    for (const field of MUTABLE_FIELDS) if (field in body) update[field] = body[field];
    if (typeof update.delivery_date === "string") {
      if (!/^\d{4}-\d{2}-\d{2}$/.test(update.delivery_date)) return NextResponse.json({ error: "delivery_date must be YYYY-MM-DD" }, { status: 422 });
      update.delivery_date = new Date(`${update.delivery_date}T00:00:00.000Z`);
    }
    if (typeof update.price_per_plant === "number") update.price_per_plant = new Prisma.Decimal(update.price_per_plant);
    if (typeof update.advance_payment === "number") update.advance_payment = new Prisma.Decimal(update.advance_payment);
    if (Object.keys(update).length === 0) return NextResponse.json({ error: "No updatable fields provided." }, { status: 400 });

    const order = await prisma.order.update({ where: { order_id: params.id }, data: update });
    return NextResponse.json({ order: { ...order, delivery_date: order.delivery_date.toISOString().slice(0, 10) }, role: auth.role });
  } catch (err) {
    console.error("[PATCH /api/orders/[id]]", err);
    return NextResponse.json({ error: "Internal server error" }, { status: 500 });
  }
}

export async function DELETE(req: NextRequest, { params }: Params) {
  const auth = await requireRoles(["admin", "manager"]);
  if (!auth.ok) return NextResponse.json(auth.body, { status: auth.status });

  const force = req.nextUrl.searchParams.get("force") === "true";
  try {
    const current = await prisma.order.findUnique({ where: { order_id: params.id }, select: { order_id: true, status: true, plants_remaining: true, plants_ordered: true, customer_name: true } });
    if (!current) return NextResponse.json({ error: "Order not found" }, { status: 404 });
    if (current.status === "delivered") return NextResponse.json({ error: "Cannot delete a delivered order. Use Manager override to cancel." }, { status: 422 });

    const confirmedAlloc = await prisma.allocation.findFirst({ where: { order_id: params.id, confirmed_at: { not: null } }, select: { allocation_id: true } });
    if (confirmedAlloc && !force) return NextResponse.json({ error: "Order has confirmed allocations. Use force=true to cancel anyway.", hasConfirmedAllocations: true }, { status: 422 });

    if (current.status === "pending" && !confirmedAlloc) {
      await prisma.order.delete({ where: { order_id: params.id } });
      return NextResponse.json({ deleted: true, order_id: params.id, role: auth.role });
    }

    await prisma.allocation.deleteMany({ where: { order_id: params.id, confirmed_at: null } });
    const order = await prisma.order.update({ where: { order_id: params.id }, data: { status: "cancelled" } });
    return NextResponse.json({ cancelled: true, order: { ...order, delivery_date: order.delivery_date.toISOString().slice(0, 10) }, role: auth.role });
  } catch (err) {
    console.error("[DELETE /api/orders/[id]]", err);
    return NextResponse.json({ error: "Internal server error" }, { status: 500 });
  }
}
