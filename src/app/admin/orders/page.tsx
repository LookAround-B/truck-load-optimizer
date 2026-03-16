"use client";

import { useEffect, useMemo, useState } from "react";
import { useSession } from "next-auth/react";
import type { PriorityLevel, OrderStatus } from "@/lib/database.types";
import type { UserRole } from "@/lib/session-auth";

type Order = {
  order_id: string;
  customer_name: string;
  area: string;
  plants_ordered: number;
  plants_remaining: number;
  delivery_date: string;
  status: OrderStatus;
  split_count: number;
  do_not_split: boolean;
  priority_level: PriorityLevel;
};

type FormState = {
  customer_name: string;
  area: string;
  plants_ordered: string;
  delivery_date: string;
  priority_level: PriorityLevel;
  do_not_split: boolean;
};

const EMPTY_FORM: FormState = {
  customer_name: "",
  area: "",
  plants_ordered: "",
  delivery_date: new Date().toISOString().slice(0, 10),
  priority_level: "Normal",
  do_not_split: false,
};

export default function OrdersPage() {
  const { data: session } = useSession();
  const role = (session?.user?.role as UserRole | undefined) ?? "viewer";
  const viewer = role === "viewer";

  const [orders, setOrders] = useState<Order[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [toast, setToast] = useState<string | null>(null);

  const [dateFilter, setDateFilter] = useState("");
  const [form, setForm] = useState<FormState>(EMPTY_FORM);
  const [editing, setEditing] = useState<Order | null>(null);

  async function fetchOrders() {
    setLoading(true);
    setError(null);
    try {
      const qs = dateFilter ? `?date=${dateFilter}` : "";
      const res = await fetch(`/api/orders${qs}`, { cache: "no-store" });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error ?? `Failed ${res.status}`);
      setOrders(json.orders ?? []);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    fetchOrders();
  }, [dateFilter]);

  useEffect(() => {
    if (!toast) return;
    const t = setTimeout(() => setToast(null), 2500);
    return () => clearTimeout(t);
  }, [toast]);

  const totalPlants = useMemo(() => orders.reduce((sum, order) => sum + order.plants_remaining, 0), [orders]);

  function setField<K extends keyof FormState>(key: K, value: FormState[K]) {
    setForm((prev) => ({ ...prev, [key]: value }));
  }

  async function saveOrder() {
    if (viewer) return;
    setError(null);

    const payload = {
      customer_name: form.customer_name.trim(),
      area: form.area.trim(),
      plants_ordered: Number(form.plants_ordered),
      delivery_date: form.delivery_date,
      priority_level: form.priority_level,
      do_not_split: form.do_not_split,
    };

    if (!payload.customer_name || !payload.area || !payload.delivery_date || payload.plants_ordered <= 0) {
      setError("Fill customer, area, plants, and delivery date.");
      return;
    }

    const endpoint = editing ? `/api/orders/${editing.order_id}` : "/api/orders";
    const method = editing ? "PATCH" : "POST";
    const body = editing ? { ...payload, plants_ordered: undefined } : payload;

    try {
      const res = await fetch(endpoint, {
        method,
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error ?? `Failed ${res.status}`);
      setToast(editing ? "Order updated" : "Order created");
      setForm(EMPTY_FORM);
      setEditing(null);
      await fetchOrders();
    } catch (e) {
      setError((e as Error).message);
    }
  }

  function startEdit(order: Order) {
    setEditing(order);
    setForm({
      customer_name: order.customer_name,
      area: order.area,
      plants_ordered: String(order.plants_ordered),
      delivery_date: order.delivery_date,
      priority_level: order.priority_level,
      do_not_split: order.do_not_split,
    });
  }

  async function removeOrder(orderId: string) {
    if (viewer) return;
    try {
      const res = await fetch(`/api/orders/${orderId}`, { method: "DELETE" });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error ?? `Failed ${res.status}`);
      setToast(json.deleted ? "Order deleted" : "Order cancelled");
      await fetchOrders();
    } catch (e) {
      setError((e as Error).message);
    }
  }

  return (
    <div className="max-w-7xl mx-auto px-4 py-6">
      <div className="flex items-center justify-between mb-6">
        <div>
          <h1 className="text-xl font-bold">Orders</h1>
          <p className="text-xs text-gray-500 mt-0.5">{orders.length} orders · {totalPlants.toLocaleString()} plants remaining · role: {role}</p>
        </div>
        <div className="flex gap-2">
          <input type="date" value={dateFilter} onChange={(e) => setDateFilter(e.target.value)} className="bg-gray-800 border border-gray-600 rounded px-3 py-1.5 text-sm" />
          <button onClick={fetchOrders} className="bg-gray-700 hover:bg-gray-600 px-3 py-1.5 rounded text-sm">Refresh</button>
        </div>
      </div>

      {viewer && <div className="bg-blue-950 border border-blue-800 rounded p-3 mb-4 text-blue-200 text-sm">Viewer mode: read-only access.</div>}
      {toast && <div className="bg-green-900 border border-green-700 rounded p-3 mb-4 text-green-200 text-sm">{toast}</div>}
      {error && <div className="bg-red-900 border border-red-700 rounded p-3 mb-4 text-red-200 text-sm">{error}</div>}

      {!viewer && (
        <div className="border border-gray-700 rounded-lg p-4 bg-gray-900 mb-5">
          <h2 className="font-semibold mb-3">{editing ? "Edit Order" : "Add Order"}</h2>
          <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
            <input value={form.customer_name} onChange={(e) => setField("customer_name", e.target.value)} placeholder="Customer" className="bg-gray-800 border border-gray-600 rounded px-3 py-2 text-sm" />
            <input value={form.area} onChange={(e) => setField("area", e.target.value)} placeholder="Area" className="bg-gray-800 border border-gray-600 rounded px-3 py-2 text-sm" />
            <input value={form.plants_ordered} type="number" onChange={(e) => setField("plants_ordered", e.target.value)} placeholder="Plants" readOnly={!!editing} className="bg-gray-800 border border-gray-600 rounded px-3 py-2 text-sm" />
            <input value={form.delivery_date} type="date" onChange={(e) => setField("delivery_date", e.target.value)} className="bg-gray-800 border border-gray-600 rounded px-3 py-2 text-sm" />
            <select value={form.priority_level} onChange={(e) => setField("priority_level", e.target.value as PriorityLevel)} className="bg-gray-800 border border-gray-600 rounded px-3 py-2 text-sm">
              <option value="VIP">VIP</option><option value="High">High</option><option value="Normal">Normal</option><option value="Low">Low</option>
            </select>
            <label className="flex items-center gap-2 text-sm text-gray-300"><input type="checkbox" checked={form.do_not_split} onChange={(e) => setField("do_not_split", e.target.checked)} />do_not_split</label>
          </div>
          <div className="mt-3 flex gap-2">
            <button onClick={saveOrder} className="bg-blue-600 hover:bg-blue-700 px-4 py-2 rounded text-sm font-semibold">{editing ? "Save" : "Add"}</button>
            {editing && <button onClick={() => { setEditing(null); setForm(EMPTY_FORM); }} className="bg-gray-700 hover:bg-gray-600 px-4 py-2 rounded text-sm">Cancel</button>}
          </div>
        </div>
      )}

      <div className="overflow-x-auto border border-gray-800 rounded-lg">
        <table className="w-full text-sm">
          <thead><tr className="text-xs text-gray-500 border-b border-gray-700 text-left bg-gray-900"><th className="py-2 px-3">Customer</th><th className="py-2 px-3">Area</th><th className="py-2 px-3">Date</th><th className="py-2 px-3">Priority</th><th className="py-2 px-3 text-right">Ordered</th><th className="py-2 px-3 text-right">Remaining</th><th className="py-2 px-3">Status</th><th className="py-2 px-3">Flags</th><th className="py-2 px-3">Actions</th></tr></thead>
          <tbody>
            {loading ? <tr><td colSpan={9} className="py-8 text-center text-gray-500">Loading...</td></tr> : orders.length === 0 ? <tr><td colSpan={9} className="py-8 text-center text-gray-600">No orders found.</td></tr> : orders.map((order) => (
              <tr key={order.order_id} className="border-b border-gray-800 hover:bg-gray-900">
                <td className="py-2 px-3">{order.customer_name}</td><td className="py-2 px-3 text-gray-400">{order.area}</td><td className="py-2 px-3 text-gray-400">{order.delivery_date}</td><td className="py-2 px-3">{order.priority_level}</td><td className="py-2 px-3 text-right">{order.plants_ordered.toLocaleString()}</td><td className="py-2 px-3 text-right">{order.plants_remaining.toLocaleString()}</td><td className="py-2 px-3">{order.status}</td><td className="py-2 px-3">{order.do_not_split ? "LOCK" : "-"}{order.split_count > 0 ? ` | splits:${order.split_count}` : ""}</td>
                <td className="py-2 px-3">{!viewer && <div className="flex gap-2"><button onClick={() => startEdit(order)} className="text-blue-400 text-xs">Edit</button>{order.status !== "delivered" && <button onClick={() => removeOrder(order.order_id)} className="text-red-400 text-xs">Delete</button>}</div>}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}
