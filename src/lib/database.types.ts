export type PriorityLevel = "VIP" | "High" | "Normal" | "Low";
export type OrderStatus = "pending" | "partial" | "delivered" | "cancelled";
export type TruckType = "A" | "B" | "MULTI";
export type PlanStatus = "OPTIMIZED" | "PARTIALLY_OPTIMIZED" | "INFEASIBLE" | "DRAFT" | "CONFIRMED" | "EMPTY";
export type Json = string | number | boolean | null | { [key: string]: Json } | Json[];
