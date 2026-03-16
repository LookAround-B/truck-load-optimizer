import { PriorityLevel } from "@prisma/client";
import { Order } from "@/lib/optimizer";

export function toIsoDate(date: Date): string {
  return date.toISOString().slice(0, 10);
}

export function nextDateIso(date: string, days: number): string {
  const d = new Date(`${date}T00:00:00.000Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return toIsoDate(d);
}

export function isoToDate(date: string): Date {
  return new Date(`${date}T00:00:00.000Z`);
}

export function toOptimizerOrder(order: {
  order_id: string;
  customer_name: string;
  area: string;
  plants_ordered: number;
  plants_remaining: number;
  delivery_date: Date;
  priority_level: PriorityLevel;
  do_not_split: boolean;
  split_count: number;
  max_split_override: number | null;
  status: string;
}): Order {
  return {
    order_id: order.order_id,
    customer_name: order.customer_name,
    area: order.area,
    plants_ordered: order.plants_ordered,
    plants_remaining: order.plants_remaining,
    delivery_date: toIsoDate(order.delivery_date),
    priority_level: order.priority_level,
    do_not_split: order.do_not_split,
    split_count: order.split_count,
    max_split_override: order.max_split_override,
    status: order.status as Order["status"],
  };
}
