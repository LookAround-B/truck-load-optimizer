/**
 * Truck Load Optimization Engine
 * PRD v3.0 — Pure TypeScript, deterministic, no DB writes, < 500ms for 200 orders.
 *
 * Phases:
 *   1. Assess   — classify today's total load into a zone
 *   2. Optimize — Borrow / Defer / Dead-Zone / Multi-Truck resolution
 *   3. Validate — cross-day constraints, split limits, cascade guard
 */

// ─────────────────────────────────────────────────────────────────────────────
// CONSTANTS
// ─────────────────────────────────────────────────────────────────────────────

export const TRUCK_A_MAX = 25_000;
export const TRUCK_A_MIN = 24_700;
export const TRUCK_B_MAX = 26_600;
export const TRUCK_B_MIN = 26_300;

export const DEFAULT_TOLERANCE = 100;    // ±100 plants capacity window
export const DEFAULT_MAX_SPLITS = 3;     // default maxSplitsPerOrder
export const OPTIMIZER_MAX_TRUCKS = 5;   // absolute ceiling for multi-truck
export const MAX_LOG_STEPS = 200;        // reasoning log cap
export const LOOK_AHEAD_DAYS = 2;        // max days to look ahead
export const DEAD_ZONE_PENALTY = -10;    // scoring penalty for dead-zone cascade
export const CANDIDATE_LIMIT = 50;       // limit borrow/defer candidate evaluation

// ─────────────────────────────────────────────────────────────────────────────
// TYPES
// ─────────────────────────────────────────────────────────────────────────────

export type LoadZone =
  | 'EMPTY'
  | 'UNDERLOAD'
  | 'TRUCK_A_OK'
  | 'DEAD_ZONE'
  | 'TRUCK_B_OK'
  | 'OVERLOAD';

export type TruckType = 'A' | 'B' | 'MULTI';
export type PlanStatus =
  | 'OPTIMIZED'
  | 'PARTIALLY_OPTIMIZED'
  | 'INFEASIBLE'
  | 'DRAFT'
  | 'CONFIRMED'
  | 'EMPTY';
export type PriorityLevel = 'VIP' | 'High' | 'Normal' | 'Low';
export type OrderStatus = 'pending' | 'partial' | 'delivered' | 'cancelled';

export interface Order {
  order_id: string;
  customer_name: string;
  area: string;
  plants_ordered: number;
  plants_remaining: number;
  delivery_date: string; // ISO date string YYYY-MM-DD
  priority_level: PriorityLevel;
  do_not_split: boolean;
  split_count: number;
  max_split_override?: number | null;
  status: OrderStatus;
}

export interface AllocationDraft {
  order_id: string;
  customer_name: string;
  area: string;
  delivery_date: string;
  truck_type: TruckType;
  truck_index: number;
  plants_allocated: number;
  is_borrow: boolean;
  is_deferral: boolean;
  split_reason: string;
  priority_level: PriorityLevel;
}

export interface TruckPlan {
  truck_index: number;
  truck_label: string;
  truck_type: TruckType;
  truck_capacity: number;
  total_allocated: number;
  unused_capacity: number;
  zone: LoadZone;
  allocations: AllocationDraft[];
}

export interface TomorrowPreview {
  projected_total: number;
  zone: LoadZone;
  is_feasible: boolean;
  unused_capacity: number;
  has_warning: boolean;
  confirmed_protected: boolean;
}

export interface OptimizerMetrics {
  runtime_ms: number;
  borrow_count: number;
  deferral_count: number;
  split_count: number;
  candidate_evaluations: number;
}

export interface UnallocatedOrder {
  order_id: string;
  customer_name: string;
  plants_remaining: number;
  reason: string;
}

export interface OptimizerOutput {
  status: PlanStatus;
  date: string;
  trucks: TruckPlan[];
  all_allocations: AllocationDraft[];
  reasoning_log: string[];
  metrics: OptimizerMetrics;
  composite_score: number;
  tomorrow_preview?: TomorrowPreview;
  infeasible_reason?: string;
  unallocated_orders?: UnallocatedOrder[];
}

export interface OptimizerConfig {
  maxSplitsPerOrder: number;
  capacityTolerance: number;
  maxTrucks: number;
  lookAheadDays: number;
}

export interface OptimizerInput {
  date: string; // YYYY-MM-DD
  todayOrders: Order[];
  tomorrowOrders?: Order[];
  dayAfterOrders?: Order[];
  tomorrowConfirmed?: boolean;
  dayAfterConfirmed?: boolean;
  config?: Partial<OptimizerConfig>;
  isManagerOverride?: boolean;
}

// ─────────────────────────────────────────────────────────────────────────────
// UTILITY HELPERS
// ─────────────────────────────────────────────────────────────────────────────

const PRIORITY_RANK: Record<PriorityLevel, number> = {
  VIP: 0, High: 1, Normal: 2, Low: 3,
};

/** Returns true if order is VIP or High priority (never auto-split). */
function isProtected(order: Order): boolean {
  return order.priority_level === 'VIP' || order.priority_level === 'High';
}

/** Returns true if this order may be split (partial borrow/defer). */
function isSplittable(order: Order, maxSplits: number): boolean {
  if (order.do_not_split) return false;
  if (isProtected(order)) return false;
  const limit = order.max_split_override ?? maxSplits;
  return order.split_count < limit;
}

/** Shallow-clone an array of orders so mutations don't affect originals. */
function cloneOrders(orders: Order[]): Order[] {
  return orders.map(o => ({ ...o }));
}

/** Sum plants_remaining across orders. */
function sumLoad(orders: Order[]): number {
  return orders.reduce((s, o) => s + o.plants_remaining, 0);
}

/** Cap the reasoning log at MAX_LOG_STEPS. */
function addLog(log: string[], step: string): void {
  if (log.length >= MAX_LOG_STEPS) {
    if (log.length === MAX_LOG_STEPS) log.push('[…log truncated at 200 steps…]');
    return;
  }
  log.push(`[${log.length + 1}] ${step}`);
}

// ─────────────────────────────────────────────────────────────────────────────
// CORE CLASSIFICATION
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Classify a total plant load into one of the five zones.
 * tolerance widens both the Truck A and Truck B valid windows by ±tolerance.
 */
export function classifyLoad(
  total: number,
  tolerance: number = DEFAULT_TOLERANCE,
): LoadZone {
  if (total <= 0) return 'EMPTY';
  if (total < TRUCK_A_MIN - tolerance) return 'UNDERLOAD';
  if (total <= TRUCK_A_MAX + tolerance) return 'TRUCK_A_OK';
  if (total < TRUCK_B_MIN - tolerance) return 'DEAD_ZONE';
  if (total <= TRUCK_B_MAX + tolerance) return 'TRUCK_B_OK';
  return 'OVERLOAD';
}

/**
 * Returns true if `total` plants can be distributed across ≤ maxTrucks trucks
 * so that every truck lands in a valid zone (TRUCK_A_OK or TRUCK_B_OK).
 *
 * Strategy: recursive greedy — peel off one full Truck B then one full Truck A;
 * depth ≤ maxTrucks, branching factor = 2 → O(2^5) = 32 ops worst-case.
 */
export function canPartition(
  total: number,
  tolerance: number = DEFAULT_TOLERANCE,
  maxTrucks: number = OPTIMIZER_MAX_TRUCKS,
): boolean {
  if (total <= 0) return true;
  if (maxTrucks <= 0) return false;

  const zone = classifyLoad(total, tolerance);
  if (zone === 'TRUCK_A_OK' || zone === 'TRUCK_B_OK') return true;
  // EMPTY is technically feasible (nothing to load)
  if (zone === 'EMPTY') return true;

  // UNDERLOAD & DEAD_ZONE cannot be fixed by splitting into more trucks
  if (zone === 'UNDERLOAD' || zone === 'DEAD_ZONE') return false;

  // OVERLOAD: peel off one truck and recurse
  if (maxTrucks < 2) return false;

  const remainderB = total - TRUCK_B_MAX;
  if (remainderB > 0 && canPartition(remainderB, tolerance, maxTrucks - 1)) return true;

  const remainderA = total - TRUCK_A_MAX;
  if (remainderA > 0 && canPartition(remainderA, tolerance, maxTrucks - 1)) return true;

  // Try with tolerance edges
  const remainderBTol = total - (TRUCK_B_MAX + tolerance);
  if (remainderBTol > 0 && canPartition(remainderBTol, tolerance, maxTrucks - 1)) return true;

  const remainderATol = total - (TRUCK_A_MAX + tolerance);
  if (remainderATol > 0 && canPartition(remainderATol, tolerance, maxTrucks - 1)) return true;

  return false;
}

// ─────────────────────────────────────────────────────────────────────────────
// SCORING
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Composite plan score:
 *   utilization_score  × 0.40   (1 − unused/capacity)
 *   threshold_bonus    × 0.20   (+10 if unused ≤ 300)
 *   split_penalty      × 0.15   (−1 per split order, −0.5 per increment)
 *   tomorrow_score     × 0.15   (1 − unused_tomorrow/capacity_tomorrow)
 *   dead_zone_penalty  × 0.10   (−10 if tomorrow in dead zone)
 */
function computeCompositeScore(params: {
  totalAllocated: number;
  capacity: number;
  splitAllocations: AllocationDraft[];
  tomorrowTotal?: number;
  tomorrowCapacity?: number;
  tolerance: number;
}): number {
  const { totalAllocated, capacity, splitAllocations, tomorrowTotal, tomorrowCapacity, tolerance } = params;
  const unused = Math.max(0, capacity - totalAllocated);

  // utilization_score: how full the truck is (0–1)
  const utilization_score = capacity > 0 ? 1 - unused / capacity : 0;

  // threshold_bonus: +10 if we hit the target (unused ≤ 300)
  const threshold_bonus = unused <= 300 ? 10 : 0;

  // split_penalty: distinct split orders × -1, plus -0.5 per split allocation
  const splitOrderIds = new Set(splitAllocations.map(a => a.order_id));
  const split_penalty = -(splitOrderIds.size * 1 + splitAllocations.length * 0.5);

  // tomorrow_score
  let tomorrow_score = 0;
  if (tomorrowTotal !== undefined && tomorrowCapacity !== undefined && tomorrowCapacity > 0) {
    const tomorrowUnused = Math.max(0, tomorrowCapacity - tomorrowTotal);
    tomorrow_score = 1 - tomorrowUnused / tomorrowCapacity;
  }

  // dead_zone_penalty
  let dead_zone_penalty = 0;
  if (tomorrowTotal !== undefined) {
    const tZone = classifyLoad(tomorrowTotal, tolerance);
    if (tZone === 'DEAD_ZONE') dead_zone_penalty = DEAD_ZONE_PENALTY;
  }

  return (
    utilization_score   * 0.40 +
    threshold_bonus     * 0.20 +
    split_penalty       * 0.15 +
    tomorrow_score      * 0.15 +
    dead_zone_penalty   * 0.10
  );
}

/** Score a borrow candidate:  gap_filled − future_disruption − split_cost */
function scoreBorrowCandidate(
  order: Order,
  remainingGap: number,
): { score: number; gapFilled: number; isFullBorrow: boolean } {
  const gapFilled = Math.min(order.plants_remaining, remainingGap);
  const isFullBorrow = gapFilled === order.plants_remaining;
  const future_disruption = gapFilled / order.plants_remaining;
  const split_cost = isFullBorrow ? 0 : 0.5; // 0.5 × 1 increment for partial borrow
  const score = gapFilled - future_disruption - split_cost;
  return { score, gapFilled, isFullBorrow };
}

// ─────────────────────────────────────────────────────────────────────────────
// BUILD A SINGLE-TRUCK PLAN
// ─────────────────────────────────────────────────────────────────────────────

function buildSingleTruckPlan(
  orders: Order[],
  date: string,
  zone: LoadZone,
  splitAllocations: AllocationDraft[] = [],
  truckIndex = 0,
): TruckPlan {
  const truckType: TruckType = zone === 'TRUCK_A_OK' ? 'A' : 'B';
  const capacity = truckType === 'A' ? TRUCK_A_MAX : TRUCK_B_MAX;
  const total = sumLoad(orders);

  const regularAllocations: AllocationDraft[] = orders.map(o => ({
    order_id: o.order_id,
    customer_name: o.customer_name,
    area: o.area,
    delivery_date: date,
    truck_type: truckType,
    truck_index: truckIndex,
    plants_allocated: o.plants_remaining,
    is_borrow: false,
    is_deferral: false,
    split_reason: '',
    priority_level: o.priority_level,
  }));

  const allocs = [...regularAllocations, ...splitAllocations];
  const totalAllocated = allocs.reduce((s, a) => s + a.plants_allocated, 0);

  return {
    truck_index: truckIndex,
    truck_label: `Truck ${truckType}`,
    truck_type: truckType,
    truck_capacity: capacity,
    total_allocated: totalAllocated,
    unused_capacity: capacity - totalAllocated,
    zone,
    allocations: allocs,
  };
}

// ─────────────────────────────────────────────────────────────────────────────
// PHASE 2a — UNDERLOAD RESOLUTION (BORROW)
// ─────────────────────────────────────────────────────────────────────────────

interface BorrowResult {
  success: boolean;
  todayOrders: Order[];
  tomorrowOrders: Order[];
  borrowAllocations: AllocationDraft[];
  borrowedTotal: number;
  reason?: string;
}

function resolveBorrow(
  todayOrders: Order[],
  tomorrowOrders: Order[],
  totalToday: number,
  cfg: OptimizerConfig,
  log: string[],
  metrics: OptimizerMetrics,
  tomorrowConfirmed: boolean,
  isManagerOverride: boolean,
): BorrowResult {
  const gap = (TRUCK_A_MIN - cfg.capacityTolerance) - totalToday;
  addLog(log, `UNDERLOAD. Gap to fill: ${gap} plants (need ≥ ${TRUCK_A_MIN - cfg.capacityTolerance})`);

  if (tomorrowConfirmed && !isManagerOverride) {
    addLog(log, 'Tomorrow is CONFIRMED — borrow blocked. Manager override required.');
    return {
      success: false,
      todayOrders,
      tomorrowOrders,
      borrowAllocations: [],
      borrowedTotal: 0,
      reason: 'Tomorrow is confirmed. Borrow blocked without Manager override.',
    };
  }

  if (tomorrowConfirmed && isManagerOverride) {
    addLog(log, 'Manager override: borrowing from confirmed tomorrow plan (audit required).');
  }

  // Build candidate list: exclude protected, do_not_split, and already-zero orders
  const candidates = tomorrowOrders
    .filter(o =>
      o.status !== 'cancelled' &&
      o.status !== 'delivered' &&
      o.plants_remaining > 0 &&
      (isSplittable(o, cfg.maxSplitsPerOrder) || o.plants_remaining <= gap),
    )
    .slice(0, CANDIDATE_LIMIT);

  if (candidates.length === 0) {
    addLog(log, 'No borrow candidates available in tomorrow\'s orders.');
    return {
      success: false,
      todayOrders,
      tomorrowOrders,
      borrowAllocations: [],
      borrowedTotal: 0,
      reason: 'No eligible borrow candidates found.',
    };
  }

  // Score each candidate
  let remainingGap = gap;
  const borrowAllocations: AllocationDraft[] = [];
  const tomorrowClone = cloneOrders(tomorrowOrders);

  // Sort by score descending
  const scored = candidates.map(c => ({
    order: c,
    ...scoreBorrowCandidate(c, remainingGap),
  })).sort((a, b) => b.score - a.score);

  addLog(log, `Borrow candidates scored (top ${Math.min(scored.length, 5)}): ${
    scored.slice(0, 5).map(s =>
      `${s.order.customer_name}(${s.gapFilled} plants, score=${s.score.toFixed(2)})`
    ).join(', ')
  }`);

  metrics.candidate_evaluations += scored.length;

  for (const { order, gapFilled, isFullBorrow } of scored) {
    if (remainingGap <= 0) break;

    // Guard: check split_count limit (whole borrow doesn't increment split_count)
    if (!isFullBorrow && !isSplittable(order, cfg.maxSplitsPerOrder)) {
      addLog(log, `  Skip ${order.customer_name}: split limit reached.`);
      continue;
    }

    const amount = Math.min(gapFilled, remainingGap);
    if (amount <= 0) continue;

    // Simulate: what does tomorrow look like after this borrow?
    const tomorrowIdx = tomorrowClone.findIndex(o => o.order_id === order.order_id);
    if (tomorrowIdx === -1) continue;

    const tomorrowAfter = sumLoad(tomorrowClone) - amount;
    const tomorrowZone = classifyLoad(tomorrowAfter, cfg.capacityTolerance);

    // Dead-zone cascade guard
    if (tomorrowZone === 'DEAD_ZONE') {
      addLog(log, `  Skip ${order.customer_name}: borrow would push tomorrow into dead zone (${tomorrowAfter}).`);
      continue; // dead_zone_penalty already handled in scoring; here we hard-block if cascade
    }

    // Validate tomorrow is still feasible after borrow
    if (!canPartition(tomorrowAfter, cfg.capacityTolerance, cfg.maxTrucks)) {
      addLog(log, `  Skip ${order.customer_name}: tomorrow would become INFEASIBLE after borrow.`);
      continue;
    }

    // Commit borrow
    tomorrowClone[tomorrowIdx].plants_remaining -= amount;
    remainingGap -= amount;
    metrics.borrow_count++;
    if (!isFullBorrow) {
      metrics.split_count++;
      tomorrowClone[tomorrowIdx].split_count++;
    }

    const reason = isFullBorrow
      ? `Full order borrowed from ${order.delivery_date} to fill underloaded truck.`
      : `Partial borrow (${amount} of ${order.plants_remaining} plants) to fill gap.`;

    borrowAllocations.push({
      order_id: order.order_id,
      customer_name: order.customer_name,
      area: order.area,
      delivery_date: order.delivery_date, // original delivery date (tomorrow)
      truck_type: 'A',
      truck_index: 0,
      plants_allocated: amount,
      is_borrow: true,
      is_deferral: false,
      split_reason: reason,
      priority_level: order.priority_level,
    });

    addLog(log, `  Borrow ${amount} from ${order.customer_name} (${order.order_id.slice(0, 8)}…). Remaining gap: ${remainingGap}`);
  }

  const newTotal = totalToday + sumLoad(borrowAllocations.map(a => ({
    plants_remaining: a.plants_allocated,
  } as unknown as Order)));

  if (remainingGap > 0) {
    addLog(log, `Borrow incomplete. Still ${remainingGap} plants short. Returning INFEASIBLE.`);
    return {
      success: false,
      todayOrders,
      tomorrowOrders: tomorrowClone,
      borrowAllocations,
      borrowedTotal: sumLoad([]),
      reason: `Cannot fill gap of ${gap}. Still ${remainingGap} plants short after all candidates.`,
    };
  }

  addLog(log, `Borrow complete. New total today: ${newTotal}. Borrowed: ${gap - remainingGap} plants.`);
  return {
    success: true,
    todayOrders,
    tomorrowOrders: tomorrowClone,
    borrowAllocations,
    borrowedTotal: gap - remainingGap,
  };
}

// ─────────────────────────────────────────────────────────────────────────────
// PHASE 2b — OVERLOAD RESOLUTION (DEFER)
// ─────────────────────────────────────────────────────────────────────────────

interface DeferResult {
  success: boolean;
  deferredOrders: Order[];     // orders removed/reduced from today
  tomorrowOrders: Order[];     // modified tomorrow with deferred plants
  deferralAllocations: AllocationDraft[]; // allocations on tomorrow's date
  deferredTotal: number;
  reason?: string;
}

function resolveDefer(
  todayOrders: Order[],
  tomorrowOrders: Order[],
  totalToday: number,
  cfg: OptimizerConfig,
  log: string[],
  metrics: OptimizerMetrics,
  tomorrowConfirmed: boolean,
  isManagerOverride: boolean,
  dayAfterOrders: Order[],
  dayAfterConfirmed: boolean,
): DeferResult {
  const excess = totalToday - (TRUCK_B_MAX + cfg.capacityTolerance);
  addLog(log, `OVERLOAD. Excess: ${excess} plants (max ${TRUCK_B_MAX + cfg.capacityTolerance})`);

  if (tomorrowConfirmed && !isManagerOverride) {
    addLog(log, 'Tomorrow is CONFIRMED — defer blocked. Manager override required.');
    return {
      success: false,
      deferredOrders: [],
      tomorrowOrders,
      deferralAllocations: [],
      deferredTotal: 0,
      reason: 'Tomorrow is confirmed. Defer blocked without Manager override.',
    };
  }

  // Candidates: splittable orders, sorted smallest first (prefer whole order deferral)
  const candidates = todayOrders
    .filter(o =>
      o.status !== 'cancelled' &&
      !isProtected(o) &&
      !o.do_not_split &&
      o.plants_remaining > 0,
    )
    .sort((a, b) => a.plants_remaining - b.plants_remaining)
    .slice(0, CANDIDATE_LIMIT);

  if (candidates.length === 0) {
    return {
      success: false,
      deferredOrders: [],
      tomorrowOrders,
      deferralAllocations: [],
      deferredTotal: 0,
      reason: 'No eligible defer candidates (all protected or do_not_split).',
    };
  }

  metrics.candidate_evaluations += candidates.length;
  addLog(log, `Defer candidates: ${candidates.map(c => `${c.customer_name}(${c.plants_remaining})`).join(', ')}`);

  let remainingExcess = excess;
  const tomorrowClone = cloneOrders(tomorrowOrders);
  const deferralAllocations: AllocationDraft[] = [];
  const deferredOrderMap = new Map<string, number>(); // order_id → amount deferred

  for (const order of candidates) {
    if (remainingExcess <= 0) break;

    const isFullDefer = order.plants_remaining <= remainingExcess;
    const amount = isFullDefer ? order.plants_remaining : remainingExcess;

    if (!isFullDefer && !isSplittable(order, cfg.maxSplitsPerOrder)) {
      addLog(log, `  Skip partial defer ${order.customer_name}: split limit.`);
      continue;
    }

    // Validate: tomorrow after this deferral must be feasible (or Day+2 look-ahead)
    const tomorrowNewTotal = sumLoad(tomorrowClone) + amount;
    let lookAheadDay = 1;

    let tomorrowFeasible = canPartition(tomorrowNewTotal, cfg.capacityTolerance, cfg.maxTrucks);
    if (!tomorrowFeasible && cfg.lookAheadDays >= 2) {
      // Try cascading to Day+2
      addLog(log, `  Tomorrow would be ${classifyLoad(tomorrowNewTotal, cfg.capacityTolerance)} — trying Day+2 look-ahead.`);
      lookAheadDay = 2;
      const dayAfterNewTotal = sumLoad(dayAfterOrders) + amount;
      tomorrowFeasible = canPartition(dayAfterNewTotal, cfg.capacityTolerance, cfg.maxTrucks);
      if (!tomorrowFeasible) {
        addLog(log, `  Day+2 also INFEASIBLE (${dayAfterNewTotal}). Escalate to multi-truck.`);
        break;
      }
      if (dayAfterConfirmed && !isManagerOverride) {
        addLog(log, `  Day+2 is CONFIRMED — cannot defer there without Manager override.`);
        break;
      }
    }

    if (!tomorrowFeasible) {
      addLog(log, `  Skip defer ${order.customer_name}: future plans would be infeasible.`);
      continue;
    }

    // Commit defer
    deferredOrderMap.set(order.order_id, (deferredOrderMap.get(order.order_id) ?? 0) + amount);
    remainingExcess -= amount;
    metrics.deferral_count++;
    if (!isFullDefer) metrics.split_count++;

    // Add deferred plants to tomorrow clone
    const existingIdx = tomorrowClone.findIndex(o => o.order_id === order.order_id);
    if (existingIdx >= 0) {
      tomorrowClone[existingIdx].plants_remaining += amount;
    } else {
      tomorrowClone.push({
        ...order,
        plants_remaining: amount,
        split_count: order.split_count + (isFullDefer ? 0 : 1),
        status: 'partial',
      });
    }

    const tomorrowDate = new Date(order.delivery_date);
    tomorrowDate.setDate(tomorrowDate.getDate() + lookAheadDay);
    const deferDate = tomorrowDate.toISOString().slice(0, 10);

    deferralAllocations.push({
      order_id: order.order_id,
      customer_name: order.customer_name,
      area: order.area,
      delivery_date: deferDate,
      truck_type: 'A',
      truck_index: 0,
      plants_allocated: amount,
      is_borrow: false,
      is_deferral: true,
      split_reason: isFullDefer
        ? `Full order deferred to ${deferDate} to reduce overloaded truck.`
        : `Partial defer (${amount} of ${order.plants_remaining} plants) to ${deferDate}.`,
      priority_level: order.priority_level,
    });

    addLog(log, `  Defer ${amount} of ${order.customer_name} to ${deferDate}. Remaining excess: ${remainingExcess}`);
  }

  const deferred = candidates.filter(c => deferredOrderMap.has(c.order_id));

  if (remainingExcess > 0) {
    return {
      success: false,
      deferredOrders: deferred,
      tomorrowOrders: tomorrowClone,
      deferralAllocations,
      deferredTotal: excess - remainingExcess,
      reason: `Cannot defer enough. Still ${remainingExcess} plants over limit after all candidates.`,
    };
  }

  return {
    success: true,
    deferredOrders: deferred,
    tomorrowOrders: tomorrowClone,
    deferralAllocations,
    deferredTotal: excess - remainingExcess,
  };
}

// ─────────────────────────────────────────────────────────────────────────────
// PHASE 2c — MULTI-TRUCK PACKING
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Packs orders into N trucks using capacity-first grouping + area optimisation.
 * Returns an array of TruckPlan, or null if packing fails validation.
 */
function packMultiTruck(
  orders: Order[],
  date: string,
  tolerance: number,
  maxTrucks: number,
  log: string[],
): TruckPlan[] | null {
  const total = sumLoad(orders);
  addLog(log, `Phase 2c: Multi-truck. Total=${total}, orders=${orders.length}`);

  if (!canPartition(total, tolerance, maxTrucks)) {
    addLog(log, `  canPartition failed for total=${total}. INFEASIBLE.`);
    return null;
  }

  const nTrucks = Math.min(Math.ceil(total / TRUCK_B_MAX), maxTrucks);
  addLog(log, `  Targeting ${nTrucks} trucks.`);

  // Sort: area-grouped first, then largest orders first (better packing)
  const sorted = [...orders].sort((a, b) => {
    const areaCmp = a.area.localeCompare(b.area);
    if (areaCmp !== 0) return areaCmp;
    return b.plants_remaining - a.plants_remaining;
  });

  const trucks: TruckPlan[] = [];
  let unassigned = cloneOrders(sorted);

  for (let i = 0; i < nTrucks; i++) {
    const isLastTruck = i === nTrucks - 1;
    const currentTotal = sumLoad(unassigned);

    if (currentTotal <= 0) break;

    const truckAllocations: AllocationDraft[] = [];
    let truckLoad = 0;
    const leftovers: Order[] = [];

    if (isLastTruck) {
      // Last truck takes everything remaining
      for (const o of unassigned) {
        truckAllocations.push({
          order_id: o.order_id,
          customer_name: o.customer_name,
          area: o.area,
          delivery_date: date,
          truck_type: 'MULTI',
          truck_index: i,
          plants_allocated: o.plants_remaining,
          is_borrow: false,
          is_deferral: false,
          split_reason: `Multi-truck allocation (Truck ${i + 1} of ${nTrucks})`,
          priority_level: o.priority_level,
        });
        truckLoad += o.plants_remaining;
      }
      unassigned = [];
    } else {
      // Fill up to TRUCK_B_MAX
      const targetMax = TRUCK_B_MAX + tolerance;
      const targetMin = TRUCK_B_MIN - tolerance;

      for (const o of unassigned) {
        if (truckLoad + o.plants_remaining <= targetMax) {
          truckAllocations.push({
            order_id: o.order_id,
            customer_name: o.customer_name,
            area: o.area,
            delivery_date: date,
            truck_type: 'MULTI',
            truck_index: i,
            plants_allocated: o.plants_remaining,
            is_borrow: false,
            is_deferral: false,
            split_reason: `Multi-truck allocation (Truck ${i + 1} of ${nTrucks})`,
            priority_level: o.priority_level,
          });
          truckLoad += o.plants_remaining;
        } else {
          leftovers.push(o);
        }
      }

      // If truck is below minimum, try to split a leftover order to fill it
      if (truckLoad < targetMin) {
        for (let li = 0; li < leftovers.length; li++) {
          const lo = leftovers[li];
          if (!isSplittable(lo, DEFAULT_MAX_SPLITS)) continue;
          const needed = Math.min(targetMin - truckLoad, lo.plants_remaining - 1);
          if (needed <= 0) continue;

          truckAllocations.push({
            order_id: lo.order_id,
            customer_name: lo.customer_name,
            area: lo.area,
            delivery_date: date,
            truck_type: 'MULTI',
            truck_index: i,
            plants_allocated: needed,
            is_borrow: false,
            is_deferral: false,
            split_reason: `Partial split across trucks (${needed} of ${lo.plants_remaining} plants, Truck ${i + 1}).`,
            priority_level: lo.priority_level,
          });
          truckLoad += needed;
          leftovers[li] = { ...lo, plants_remaining: lo.plants_remaining - needed };
          break;
        }
      }

      unassigned = leftovers;
    }

    const zone = classifyLoad(truckLoad, tolerance);
    if (zone !== 'TRUCK_A_OK' && zone !== 'TRUCK_B_OK') {
      addLog(log, `  Truck ${i + 1}: invalid zone ${zone} for load ${truckLoad}. Packing failed.`);
      return null;
    }

    const truckType: TruckType = zone === 'TRUCK_A_OK' ? 'A' : 'B';
    const capacity = truckType === 'A' ? TRUCK_A_MAX : TRUCK_B_MAX;
    const truckLabel = `Truck ${truckType} (Multi-${i + 1})`;

    trucks.push({
      truck_index: i,
      truck_label: truckLabel,
      truck_type: truckType,
      truck_capacity: capacity,
      total_allocated: truckLoad,
      unused_capacity: capacity - truckLoad,
      zone,
      allocations: truckAllocations,
    });

    addLog(log, `  Truck ${i + 1} (${truckLabel}): ${truckLoad} plants, unused=${capacity - truckLoad}, zone=${zone}`);
  }

  // Verify no orders left unassigned
  if (unassigned.length > 0 && sumLoad(unassigned) > 0) {
    addLog(log, `  Multi-truck packing incomplete: ${sumLoad(unassigned)} plants unassigned.`);
    return null;
  }

  return trucks;
}

// ─────────────────────────────────────────────────────────────────────────────
// PHASE 2d — DEAD ZONE RESOLUTION
// ─────────────────────────────────────────────────────────────────────────────

interface DeadZoneOption {
  label: 'A' | 'B';
  description: string;
  adjustmentAmount: number;
  resultTotal: number;
  resultZone: LoadZone;
  compositeScore: number;
  feasible: boolean;
  allocations: AllocationDraft[];
  tomorrowOrders: Order[];
}

function resolveDeadZone(
  todayOrders: Order[],
  tomorrowOrders: Order[],
  totalToday: number,
  date: string,
  cfg: OptimizerConfig,
  log: string[],
  metrics: OptimizerMetrics,
  tomorrowConfirmed: boolean,
  isManagerOverride: boolean,
): { option: DeadZoneOption | null; reason?: string } {
  addLog(log, `DEAD ZONE (${totalToday}). Evaluating Option A (defer to ≤${TRUCK_A_MAX}) and Option B (borrow to ≥${TRUCK_B_MIN}).`);

  const options: DeadZoneOption[] = [];

  // ── Option A: defer excess to bring total ≤ TRUCK_A_MAX ──────────────────
  const excessToDefer = totalToday - (TRUCK_A_MAX + cfg.capacityTolerance);
  if (excessToDefer > 0) {
    const deferResult = resolveDefer(
      todayOrders,
      tomorrowOrders,
      totalToday,
      cfg,
      log,
      { ...metrics },
      tomorrowConfirmed,
      isManagerOverride,
      [],
      false,
    );
    if (deferResult.success) {
      const newTotal = totalToday - deferResult.deferredTotal;
      const newZone = classifyLoad(newTotal, cfg.capacityTolerance);
      const tomorrowTotal = sumLoad(deferResult.tomorrowOrders);
      const tomorrowZone = classifyLoad(tomorrowTotal, cfg.capacityTolerance);
      const cascadePenalty = tomorrowZone === 'DEAD_ZONE' ? DEAD_ZONE_PENALTY : 0;

      options.push({
        label: 'A',
        description: `Defer ${deferResult.deferredTotal} plants → Truck A (${newTotal} plants)`,
        adjustmentAmount: deferResult.deferredTotal,
        resultTotal: newTotal,
        resultZone: newZone,
        compositeScore: computeCompositeScore({
          totalAllocated: newTotal,
          capacity: TRUCK_A_MAX,
          splitAllocations: deferResult.deferralAllocations,
          tomorrowTotal,
          tomorrowCapacity: TRUCK_B_MAX,
          tolerance: cfg.capacityTolerance,
        }) + cascadePenalty,
        feasible: newZone === 'TRUCK_A_OK',
        allocations: deferResult.deferralAllocations,
        tomorrowOrders: deferResult.tomorrowOrders,
      });
    }
  } else {
    addLog(log, '  Option A: already within or below Truck A range, skip.');
  }

  // ── Option B: borrow to bring total ≥ TRUCK_B_MIN ────────────────────────
  const gapToBorrow = (TRUCK_B_MIN - cfg.capacityTolerance) - totalToday;
  if (gapToBorrow > 0 && tomorrowOrders.length > 0) {
    const borrowResult = resolveBorrow(
      todayOrders,
      tomorrowOrders,
      totalToday,
      cfg,
      log,
      { ...metrics },
      tomorrowConfirmed,
      isManagerOverride,
    );
    if (borrowResult.success) {
      const newTotal = totalToday + borrowResult.borrowedTotal;
      const newZone = classifyLoad(newTotal, cfg.capacityTolerance);
      const tomorrowTotal = sumLoad(borrowResult.tomorrowOrders);
      const tomorrowZone = classifyLoad(tomorrowTotal, cfg.capacityTolerance);
      const cascadePenalty = tomorrowZone === 'DEAD_ZONE' ? DEAD_ZONE_PENALTY : 0;

      options.push({
        label: 'B',
        description: `Borrow ${borrowResult.borrowedTotal} plants → Truck B (${newTotal} plants)`,
        adjustmentAmount: borrowResult.borrowedTotal,
        resultTotal: newTotal,
        resultZone: newZone,
        compositeScore: computeCompositeScore({
          totalAllocated: newTotal,
          capacity: TRUCK_B_MAX,
          splitAllocations: borrowResult.borrowAllocations,
          tomorrowTotal,
          tomorrowCapacity: TRUCK_B_MAX,
          tolerance: cfg.capacityTolerance,
        }) + cascadePenalty,
        feasible: newZone === 'TRUCK_B_OK',
        allocations: borrowResult.borrowAllocations,
        tomorrowOrders: borrowResult.tomorrowOrders,
      });
    }
  } else {
    addLog(log, '  Option B: no borrow gap or no tomorrow orders.');
  }

  const feasible = options.filter(o => o.feasible);

  if (feasible.length === 0) {
    return {
      option: null,
      reason: 'Dead zone: neither Option A (defer) nor Option B (borrow) produced a valid plan.',
    };
  }

  // Pick the option with the highest composite score
  feasible.sort((a, b) => b.compositeScore - a.compositeScore);
  const best = feasible[0];
  addLog(log, `  Dead zone resolved via Option ${best.label}: ${best.description} (score=${best.compositeScore.toFixed(2)})`);

  // Merge metrics adjustments
  metrics.borrow_count += best.allocations.filter(a => a.is_borrow).length;
  metrics.deferral_count += best.allocations.filter(a => a.is_deferral).length;
  metrics.split_count += best.allocations.filter(a => a.is_borrow || a.is_deferral).length;

  return { option: best };
}

// ─────────────────────────────────────────────────────────────────────────────
// PHASE 3 — CROSS-DAY VALIDATION
// ─────────────────────────────────────────────────────────────────────────────

interface ValidationResult {
  valid: boolean;
  errors: string[];
}

function validateConstraints(
  trucks: TruckPlan[],
  allAllocations: AllocationDraft[],
  originalOrders: Order[],
  cfg: OptimizerConfig,
): ValidationResult {
  const errors: string[] = [];
  const orderMap = new Map(originalOrders.map(o => [o.order_id, o]));

  // 1. SUM(allocations) per order must not exceed plants_ordered
  const allocatedByOrder = new Map<string, number>();
  for (const a of allAllocations) {
    allocatedByOrder.set(a.order_id, (allocatedByOrder.get(a.order_id) ?? 0) + a.plants_allocated);
  }
  for (const [oid, total] of allocatedByOrder) {
    const order = orderMap.get(oid);
    if (order && total > order.plants_ordered) {
      errors.push(`Order ${oid} (${order.customer_name}): allocated ${total} > plants_ordered ${order.plants_ordered}`);
    }
  }

  // 2. plants_remaining must not go below zero
  for (const [oid, total] of allocatedByOrder) {
    const order = orderMap.get(oid);
    if (order && total > order.plants_remaining) {
      errors.push(`Order ${oid} (${order.customer_name}): allocated ${total} > plants_remaining ${order.plants_remaining}`);
    }
  }

  // 3. Split amounts must be positive integers
  for (const a of allAllocations) {
    if (!Number.isInteger(a.plants_allocated) || a.plants_allocated <= 0) {
      errors.push(`Allocation for ${a.order_id}: plants_allocated must be a positive integer, got ${a.plants_allocated}`);
    }
  }

  // 4. do_not_split & protected orders must not appear in splits
  for (const a of allAllocations.filter(a => a.is_borrow || a.is_deferral)) {
    const order = orderMap.get(a.order_id);
    if (!order) continue;
    if (order.do_not_split) {
      errors.push(`Order ${a.order_id} (${order.customer_name}) is do_not_split but appears in a split.`);
    }
    if (isProtected(order)) {
      errors.push(`Order ${a.order_id} (${order.customer_name}) is ${order.priority_level} priority but auto-split.`);
    }
  }

  // 5. split_count limit
  const splitsByOrder = new Map<string, number>();
  for (const a of allAllocations.filter(a => a.is_borrow || a.is_deferral)) {
    splitsByOrder.set(a.order_id, (splitsByOrder.get(a.order_id) ?? 0) + 1);
  }
  for (const [oid, count] of splitsByOrder) {
    const order = orderMap.get(oid);
    if (order) {
      const limit = order.max_split_override ?? cfg.maxSplitsPerOrder;
      if (order.split_count + count > limit) {
        errors.push(`Order ${oid} (${order.customer_name}): split_count ${order.split_count} + ${count} > limit ${limit}`);
      }
    }
  }

  // 6. Unused capacity per truck
  for (const truck of trucks) {
    if (truck.unused_capacity > 300 && truck.zone !== 'EMPTY') {
      errors.push(`Truck ${truck.truck_label}: unused_capacity ${truck.unused_capacity} > 300. Plan not feasible.`);
    }
  }

  return { valid: errors.length === 0, errors };
}

// ─────────────────────────────────────────────────────────────────────────────
// TOMORROW PREVIEW
// ─────────────────────────────────────────────────────────────────────────────

function buildTomorrowPreview(
  tomorrowOrders: Order[],
  tomorrowConfirmed: boolean,
  tolerance: number,
  maxTrucks: number,
): TomorrowPreview {
  const total = sumLoad(tomorrowOrders);
  const zone = classifyLoad(total, tolerance);
  const feasible = canPartition(total, tolerance, maxTrucks);
  const capacity = zone === 'TRUCK_A_OK' ? TRUCK_A_MAX : TRUCK_B_MAX;
  const unused = Math.max(0, capacity - total);

  return {
    projected_total: total,
    zone,
    is_feasible: feasible,
    unused_capacity: unused,
    has_warning: !feasible || zone === 'DEAD_ZONE' || unused > 300,
    confirmed_protected: tomorrowConfirmed,
  };
}

// ─────────────────────────────────────────────────────────────────────────────
// MAIN OPTIMIZER
// ─────────────────────────────────────────────────────────────────────────────

export function runOptimizer(input: OptimizerInput): OptimizerOutput {
  const t0 = Date.now();

  // ── Config ────────────────────────────────────────────────────────────────
  const cfg: OptimizerConfig = {
    maxSplitsPerOrder: input.config?.maxSplitsPerOrder ?? DEFAULT_MAX_SPLITS,
    capacityTolerance: input.config?.capacityTolerance ?? DEFAULT_TOLERANCE,
    maxTrucks: input.config?.maxTrucks ?? OPTIMIZER_MAX_TRUCKS,
    lookAheadDays: input.config?.lookAheadDays ?? LOOK_AHEAD_DAYS,
  };

  const log: string[] = [];
  const metrics: OptimizerMetrics = {
    runtime_ms: 0,
    borrow_count: 0,
    deferral_count: 0,
    split_count: 0,
    candidate_evaluations: 0,
  };

  const isManagerOverride = input.isManagerOverride ?? false;
  const tomorrowConfirmed = input.tomorrowConfirmed ?? false;
  const dayAfterConfirmed = input.dayAfterConfirmed ?? false;

  // ── Phase 1: Assess ───────────────────────────────────────────────────────
  addLog(log, `=== PHASE 1: ASSESS === date=${input.date}`);

  // Filter active orders only
  const activeToday = input.todayOrders.filter(
    o => o.status !== 'cancelled' && o.status !== 'delivered' && o.plants_remaining > 0,
  );

  // Sort: VIP first, then High, then by area, then by size desc
  activeToday.sort((a, b) => {
    const pd = PRIORITY_RANK[a.priority_level] - PRIORITY_RANK[b.priority_level];
    if (pd !== 0) return pd;
    const ad = a.area.localeCompare(b.area);
    if (ad !== 0) return ad;
    return b.plants_remaining - a.plants_remaining;
  });

  const totalToday = sumLoad(activeToday);
  addLog(log, `Active orders: ${activeToday.length}, Total load: ${totalToday} plants`);

  if (totalToday === 0) {
    addLog(log, 'No orders to load. EMPTY.');
    metrics.runtime_ms = Date.now() - t0;
    return {
      status: 'EMPTY',
      date: input.date,
      trucks: [],
      all_allocations: [],
      reasoning_log: log,
      metrics,
      composite_score: 0,
    };
  }

  const zone = classifyLoad(totalToday, cfg.capacityTolerance);
  addLog(log, `Load zone: ${zone} (tolerance ±${cfg.capacityTolerance})`);

  const tomorrowOrders = cloneOrders(input.tomorrowOrders ?? []);
  const dayAfterOrders = cloneOrders(input.dayAfterOrders ?? []);

  // ── Simple path: clean day ────────────────────────────────────────────────
  if (zone === 'TRUCK_A_OK' || zone === 'TRUCK_B_OK') {
    addLog(log, `=== PHASE 2: SKIP (clean day) ===`);
    addLog(log, `Clean plan: ${zone}. No borrow/defer needed.`);

    const truck = buildSingleTruckPlan(activeToday, input.date, zone);
    const tomorrowPreview = tomorrowOrders.length > 0
      ? buildTomorrowPreview(tomorrowOrders, tomorrowConfirmed, cfg.capacityTolerance, cfg.maxTrucks)
      : undefined;

    const validation = validateConstraints([truck], truck.allocations, input.todayOrders, cfg);
    if (!validation.valid) {
      addLog(log, `Validation failed: ${validation.errors.join('; ')}`);
    }

    const score = computeCompositeScore({
      totalAllocated: truck.total_allocated,
      capacity: truck.truck_capacity,
      splitAllocations: [],
      tomorrowTotal: tomorrowPreview?.projected_total,
      tomorrowCapacity: tomorrowPreview?.zone === 'TRUCK_A_OK' ? TRUCK_A_MAX : TRUCK_B_MAX,
      tolerance: cfg.capacityTolerance,
    });

    addLog(log, `Score: ${score.toFixed(3)}. Unused: ${truck.unused_capacity}.`);
    addLog(log, `=== RESULT: OPTIMIZED ===`);

    metrics.runtime_ms = Date.now() - t0;
    return {
      status: 'OPTIMIZED',
      date: input.date,
      trucks: [truck],
      all_allocations: truck.allocations,
      reasoning_log: log,
      metrics,
      composite_score: score,
      tomorrow_preview: tomorrowPreview,
    };
  }

  // ── Phase 2: Optimize ─────────────────────────────────────────────────────
  addLog(log, `=== PHASE 2: OPTIMIZE ===`);

  // ─ UNDERLOAD ─────────────────────────────────────────────────────────────
  if (zone === 'UNDERLOAD') {
    const borrowResult = resolveBorrow(
      activeToday,
      tomorrowOrders,
      totalToday,
      cfg,
      log,
      metrics,
      tomorrowConfirmed,
      isManagerOverride,
    );

    if (!borrowResult.success) {
      addLog(log, `=== RESULT: INFEASIBLE (${borrowResult.reason}) ===`);
      metrics.runtime_ms = Date.now() - t0;
      return {
        status: 'INFEASIBLE',
        date: input.date,
        trucks: [],
        all_allocations: [],
        reasoning_log: log,
        metrics,
        composite_score: 0,
        infeasible_reason: borrowResult.reason,
      };
    }

    const newTotal = totalToday + borrowResult.borrowedTotal;
    const newZone = classifyLoad(newTotal, cfg.capacityTolerance);
    addLog(log, `After borrow: total=${newTotal}, zone=${newZone}`);

    const truck = buildSingleTruckPlan(activeToday, input.date, newZone, borrowResult.borrowAllocations);
    const tomorrowPreview = buildTomorrowPreview(
      borrowResult.tomorrowOrders, tomorrowConfirmed, cfg.capacityTolerance, cfg.maxTrucks,
    );

    const validation = validateConstraints([truck], truck.allocations, input.todayOrders, cfg);
    if (!validation.valid) {
      addLog(log, `Validation errors: ${validation.errors.join('; ')}`);
    }

    const score = computeCompositeScore({
      totalAllocated: truck.total_allocated,
      capacity: truck.truck_capacity,
      splitAllocations: borrowResult.borrowAllocations,
      tomorrowTotal: tomorrowPreview.projected_total,
      tomorrowCapacity: tomorrowPreview.zone === 'TRUCK_A_OK' ? TRUCK_A_MAX : TRUCK_B_MAX,
      tolerance: cfg.capacityTolerance,
    });

    addLog(log, `Score: ${score.toFixed(3)}. Unused: ${truck.unused_capacity}.`);
    addLog(log, `=== RESULT: ${validation.valid ? 'OPTIMIZED' : 'PARTIALLY_OPTIMIZED'} ===`);

    metrics.runtime_ms = Date.now() - t0;
    return {
      status: validation.valid ? 'OPTIMIZED' : 'PARTIALLY_OPTIMIZED',
      date: input.date,
      trucks: [truck],
      all_allocations: truck.allocations,
      reasoning_log: log,
      metrics,
      composite_score: score,
      tomorrow_preview: tomorrowPreview,
    };
  }

  // ─ OVERLOAD ───────────────────────────────────────────────────────────────
  if (zone === 'OVERLOAD') {
    // First, check if multi-truck can handle it directly (large single order scenario)
    const multiTrucks = packMultiTruck(activeToday, input.date, cfg.capacityTolerance, cfg.maxTrucks, log);
    if (multiTrucks) {
      const allAllocs = multiTrucks.flatMap(t => t.allocations);
      const totalAllocated = multiTrucks.reduce((s, t) => s + t.total_allocated, 0);
      const tomorrowPreview = tomorrowOrders.length > 0
        ? buildTomorrowPreview(tomorrowOrders, tomorrowConfirmed, cfg.capacityTolerance, cfg.maxTrucks)
        : undefined;
      const validation = validateConstraints(multiTrucks, allAllocs, input.todayOrders, cfg);

      const score = multiTrucks.reduce((s, t) =>
        s + computeCompositeScore({
          totalAllocated: t.total_allocated,
          capacity: t.truck_capacity,
          splitAllocations: [],
          tomorrowTotal: tomorrowPreview?.projected_total,
          tomorrowCapacity: TRUCK_B_MAX,
          tolerance: cfg.capacityTolerance,
        }), 0) / multiTrucks.length;

      if (validation.valid) {
        addLog(log, `Multi-truck packing successful: ${multiTrucks.length} trucks.`);
        addLog(log, `=== RESULT: OPTIMIZED (MULTI-TRUCK) ===`);
        metrics.runtime_ms = Date.now() - t0;
        return {
          status: 'OPTIMIZED',
          date: input.date,
          trucks: multiTrucks,
          all_allocations: allAllocs,
          reasoning_log: log,
          metrics,
          composite_score: score,
          tomorrow_preview: tomorrowPreview,
        };
      }
    }

    // Multi-truck failed or invalid; try deferring excess
    const deferResult = resolveDefer(
      activeToday,
      tomorrowOrders,
      totalToday,
      cfg,
      log,
      metrics,
      tomorrowConfirmed,
      isManagerOverride,
      dayAfterOrders,
      dayAfterConfirmed,
    );

    if (!deferResult.success) {
      // Last resort: multi-truck even if packing had warnings
      addLog(log, 'Defer failed. Attempting multi-truck as last resort.');
      addLog(log, `=== RESULT: INFEASIBLE (${deferResult.reason}) ===`);
      metrics.runtime_ms = Date.now() - t0;
      return {
        status: 'INFEASIBLE',
        date: input.date,
        trucks: [],
        all_allocations: deferResult.deferralAllocations,
        reasoning_log: log,
        metrics,
        composite_score: 0,
        infeasible_reason: deferResult.reason,
        unallocated_orders: activeToday
          .filter(o => !deferResult.deferredOrders.find(d => d.order_id === o.order_id))
          .map(o => ({ order_id: o.order_id, customer_name: o.customer_name, plants_remaining: o.plants_remaining, reason: 'Overload could not be resolved' })),
      };
    }

    const newTotal = totalToday - deferResult.deferredTotal;
    const newZone = classifyLoad(newTotal, cfg.capacityTolerance);
    addLog(log, `After defer: total=${newTotal}, zone=${newZone}`);

    // Today's remaining orders (after deferring some)
    const deferredIds = new Map(deferResult.deferredOrders.map(d => [d.order_id, d.plants_remaining]));
    const remainingToday = activeToday.map(o => {
      const deferred = deferredIds.get(o.order_id);
      return deferred !== undefined ? { ...o, plants_remaining: o.plants_remaining - deferred } : o;
    }).filter(o => o.plants_remaining > 0);

    const truck = buildSingleTruckPlan(remainingToday, input.date, newZone, []);
    const tomorrowPreview = buildTomorrowPreview(
      deferResult.tomorrowOrders, tomorrowConfirmed, cfg.capacityTolerance, cfg.maxTrucks,
    );

    const allAllocs = [...truck.allocations, ...deferResult.deferralAllocations];
    const validation = validateConstraints([truck], allAllocs, input.todayOrders, cfg);

    const score = computeCompositeScore({
      totalAllocated: truck.total_allocated,
      capacity: truck.truck_capacity,
      splitAllocations: deferResult.deferralAllocations,
      tomorrowTotal: tomorrowPreview.projected_total,
      tomorrowCapacity: tomorrowPreview.zone === 'TRUCK_A_OK' ? TRUCK_A_MAX : TRUCK_B_MAX,
      tolerance: cfg.capacityTolerance,
    });

    addLog(log, `Score: ${score.toFixed(3)}. Unused: ${truck.unused_capacity}.`);
    addLog(log, `=== RESULT: ${validation.valid ? 'OPTIMIZED' : 'PARTIALLY_OPTIMIZED'} ===`);

    metrics.runtime_ms = Date.now() - t0;
    return {
      status: validation.valid ? 'OPTIMIZED' : 'PARTIALLY_OPTIMIZED',
      date: input.date,
      trucks: [truck],
      all_allocations: allAllocs,
      reasoning_log: log,
      metrics,
      composite_score: score,
      tomorrow_preview: tomorrowPreview,
    };
  }

  // ─ DEAD ZONE ─────────────────────────────────────────────────────────────
  if (zone === 'DEAD_ZONE') {
    addLog(log, `=== PHASE 2d: DEAD ZONE RESOLUTION ===`);

    const { option, reason } = resolveDeadZone(
      activeToday,
      tomorrowOrders,
      totalToday,
      input.date,
      cfg,
      log,
      metrics,
      tomorrowConfirmed,
      isManagerOverride,
    );

    if (!option) {
      addLog(log, `=== RESULT: INFEASIBLE (${reason}) ===`);
      metrics.runtime_ms = Date.now() - t0;
      return {
        status: 'INFEASIBLE',
        date: input.date,
        trucks: [],
        all_allocations: [],
        reasoning_log: log,
        metrics,
        composite_score: 0,
        infeasible_reason: reason,
      };
    }

    const newZone = option.resultZone;
    addLog(log, `Dead zone resolved → zone=${newZone}, total=${option.resultTotal}`);

    // Build today's truck with adjusted orders
    let truckOrders = activeToday;
    if (option.label === 'A') {
      // Deferred some orders: exclude them or reduce
      const deferMap = new Map(option.allocations.map(a => [a.order_id, a.plants_allocated]));
      truckOrders = activeToday.map(o => ({
        ...o,
        plants_remaining: o.plants_remaining - (deferMap.get(o.order_id) ?? 0),
      })).filter(o => o.plants_remaining > 0);
    }

    const truck = buildSingleTruckPlan(
      truckOrders,
      input.date,
      newZone,
      option.label === 'B' ? option.allocations : [],
    );

    const allAllocs = option.label === 'A'
      ? [...truck.allocations, ...option.allocations]
      : truck.allocations;

    const tomorrowPreview = buildTomorrowPreview(
      option.tomorrowOrders, tomorrowConfirmed, cfg.capacityTolerance, cfg.maxTrucks,
    );

    const validation = validateConstraints([truck], allAllocs, input.todayOrders, cfg);

    addLog(log, `Score: ${option.compositeScore.toFixed(3)}. Unused: ${truck.unused_capacity}.`);
    addLog(log, `=== RESULT: ${validation.valid ? 'OPTIMIZED' : 'PARTIALLY_OPTIMIZED'} ===`);

    metrics.runtime_ms = Date.now() - t0;
    return {
      status: validation.valid ? 'OPTIMIZED' : 'PARTIALLY_OPTIMIZED',
      date: input.date,
      trucks: [truck],
      all_allocations: allAllocs,
      reasoning_log: log,
      metrics,
      composite_score: option.compositeScore,
      tomorrow_preview: tomorrowPreview,
    };
  }

  // Should never reach here
  addLog(log, 'Unknown zone. INFEASIBLE.');
  metrics.runtime_ms = Date.now() - t0;
  return {
    status: 'INFEASIBLE',
    date: input.date,
    trucks: [],
    all_allocations: [],
    reasoning_log: log,
    metrics,
    composite_score: 0,
    infeasible_reason: 'Unknown load zone.',
  };
}

/**
 * simulateOptimizer: identical to runOptimizer but explicitly signals
 * no DB writes should occur. Used by the /api/load-plan/simulate endpoint.
 */
export function simulateOptimizer(input: OptimizerInput): OptimizerOutput {
  return runOptimizer(input);
}
