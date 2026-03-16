import { NextRequest, NextResponse } from "next/server";
import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { requireRoles } from "@/lib/session-auth";

export async function GET(req: NextRequest) {
  const auth = await requireRoles(["admin", "manager", "viewer"]);
  if (!auth.ok) return NextResponse.json(auth.body, { status: auth.status });

  const date = req.nextUrl.searchParams.get("date");
  const where = date && /^\d{4}-\d{2}-\d{2}$/.test(date) ? { delivery_date: new Date(`${date}T00:00:00.000Z`) } : {};

  try {
    const orders = await prisma.order.findMany({ where, orderBy: [{ priority_level: "asc" }, { area: "asc" }, { customer_name: "asc" }] });
    return NextResponse.json({ orders: orders.map((o) => ({ ...o, delivery_date: o.delivery_date.toISOString().slice(0, 10) })), role: auth.role });
  } catch (err) {
    console.error("[GET /api/orders]", err);
    return NextResponse.json({ error: "Internal server error" }, { status: 500 });
  }
}

export async function POST(req: NextRequest) {
  const auth = await requireRoles(["admin", "manager"]);
  if (!auth.ok) return NextResponse.json(auth.body, { status: auth.status });

  let body: { customer_name?: string; area?: string; plants_ordered?: number; delivery_date?: string; price_per_plant?: number | null; advance_payment?: number; priority_level?: "VIP" | "High" | "Normal" | "Low"; do_not_split?: boolean; max_split_override?: number | null; notes?: string | null };
  try { body = await req.json(); } catch { return NextResponse.json({ error: "Invalid JSON" }, { status: 400 }); }

  const required = ["customer_name", "area", "plants_ordered", "delivery_date"] as const;
  for (const field of required) if (!body[field]) return NextResponse.json({ error: `${field} is required` }, { status: 400 });

  const plants = Number(body.plants_ordered);
  if (!Number.isInteger(plants) || plants <= 0) return NextResponse.json({ error: "plants_ordered must be a positive integer" }, { status: 400 });
  if (!body.delivery_date || !/^\d{4}-\d{2}-\d{2}$/.test(body.delivery_date)) return NextResponse.json({ error: "delivery_date must be YYYY-MM-DD" }, { status: 400 });

  try {
    const price = body.price_per_plant == null ? null : new Prisma.Decimal(body.price_per_plant);
    const total = price == null ? null : new Prisma.Decimal(plants).mul(price);
    const advance = new Prisma.Decimal(body.advance_payment ?? 0);

    const order = await prisma.order.create({
      data: {
        customer_name: body.customer_name!, area: body.area!, plants_ordered: plants, plants_remaining: plants,
        delivery_date: new Date(`${body.delivery_date}T00:00:00.000Z`),
        price_per_plant: price, total_amount: total, advance_payment: advance, status: "pending",
        priority_level: body.priority_level ?? "Normal", do_not_split: body.do_not_split ?? false,
        max_split_override: body.max_split_override ?? null, notes: body.notes ?? null,
      },
    });

    return NextResponse.json({ order: { ...order, delivery_date: order.delivery_date.toISOString().slice(0, 10) }, role: auth.role }, { status: 201 });
  } catch (err) {
    console.error("[POST /api/orders]", err);
    return NextResponse.json({ error: "Internal server error" }, { status: 500 });
  }
}
