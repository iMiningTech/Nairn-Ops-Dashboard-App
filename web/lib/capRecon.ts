// Weekly / monthly cap reconciliation (top of the Reconciliation tab).
//
// A mass balance for every blasting cap and the Riotronic/Copper shell, per
// period, built so a variance is caught the week it happens instead of at month
// end. Unlike the lower "explosives balance" (which reconstructs closing from all
// pool movements), this is a deliberate MASS BALANCE anchored on physical counts:
//
//     Opening + Received − Production − Destruction − Holding(net) = Expected
//     Variance = Actual on-hand (all rooms) − Expected          (must be 0 for caps)
//
// Internal transfers (component room → floor) are NOT terms — they don't change
// the total, so they drop out. Manual "corrections" are NOT terms either: that's
// the point. If someone books caps back onto a pool with a Correction, the actual
// on-hand rises above Expected and the row goes out of balance, surfacing the
// phantom instead of absorbing it. See [[returns-detection]] for the dismiss
// pattern; this file is read-only analysis.
//
// The holding bays are the piece that broke November: assemblies parked off the
// floor consumed their caps from the pools but were never boxed or destroyed, so
// they read as missing. Here each parked assembly is converted to its components
// via the BOM and subtracted, so held caps are accounted for.

import type { InventoryItem, Transaction, BatchContent, HoldingContent } from "@/lib/api";
import { dateKey } from "@/lib/utils";
import { isExplosivePool } from "@/lib/pools";
import type { DateRange } from "@/lib/pools";

const num = (v: string) => {
  const n = Number(String(v ?? "").replace(/[, ]/g, ""));
  return isNaN(n) ? 0 : n;
};

// A cap/shell pool is an explosive pool whose description starts "Detonator".
// Everything else on explosive pools (EZ-blocks, bushings, shock tube, glue…) is
// out of scope here — this view is caps + the electronic shell only.
const isCapDesc = (d: string) => /^detonator/i.test((d || "").trim());
export const capKey = (d: string) => (d || "").toLowerCase().replace(/\s+/g, " ").trim();

const CORRECTION_REASONS = new Set(["Reconcile", "Correction", "Stock Correction", "Missed entry"]);
const DESTROY_REASONS = new Set(["Waste", "Testing"]);

// ── BOM: a parked assembly → the cap/shell components it consumed ─────────────
// MS Dual = 1×25ms + 1×500ms per unit; QS = 1 cap of its delay; AXXIS Titanium &
// Silver = 1 Riotronic X (electronic copper shell) per unit. A held row that is
// itself already a component (e.g. loose copper shells after tensile testing) maps
// straight through. Matches the backflush BOM so holding converts like production.
const SHELL_DESC = "Detonator - Electronic - Copper Shell";
export function assemblyToComponents(line: string, item: string, qty: number): { desc: string; qty: number }[] {
  const L = (line || "").toLowerCase();
  const D = (item || "").trim();
  if (!D || !qty) return [];
  // Already a cap/shell component held directly.
  if (isCapDesc(D)) return [{ desc: D, qty }];
  // AXXIS assemblies (Titanium / Silver) each use one Riotronic X copper shell.
  if (/axxis/.test(L) || /\b(titanium|silver)\b/i.test(D)) return [{ desc: SHELL_DESC, qty }];
  // MS Dual = 25ms + 500ms.
  if (/ms\s*dual/i.test(D)) return [{ desc: "Detonator - 25ms", qty }, { desc: "Detonator - 500ms", qty }];
  // QS = one cap of its delay (a single "<n>ms" in the description).
  if (/\bqs\b/i.test(D)) {
    const m = D.match(/(\d+)\s*ms\b/i);
    if (m) return [{ desc: `Detonator - ${m[1]}ms`, qty }];
  }
  // A bare "25ms / 500ms" style dual with no product word.
  if (/\bms\b/i.test(D) && /25\s*ms/i.test(D) && /500\s*ms/i.test(D))
    return [{ desc: "Detonator - 25ms", qty }, { desc: "Detonator - 500ms", qty }];
  return [];   // unrecognised assembly — surfaced as "unmapped" in the holding panel
}

// ── Holding-bay flows, converted to components ───────────────────────────────
export type HeldRow = {
  bay: string;            // HOLD-VIPERDET | HOLD-AXXIS
  line: string;
  item: string;
  qty: number;            // assemblies/units as logged
  at: string | null;      // parked timestamp
  day: string;            // parked day-key
  loggedBy: string;
  notes: string;
  ageDays: number;        // from parked day to today
  components: { desc: string; qty: number }[];
  mapped: boolean;        // did the BOM recognise it
};

export type HoldingFlows = {
  rows: HeldRow[];                         // every current held row (for the panel)
  netByCap: Map<string, number>;           // capKey(cap) → net components parked in the period
  perBay: { bay: string; assemblies: number; components: number; items: number }[];
  unmapped: HeldRow[];
};

// A day older than this (in days) with the item still parked = "not signed out".
export const HOLDING_STALE_DAYS = 1;

export function holdingFlows(holding: HoldingContent[], range: DateRange, todayKey: string): HoldingFlows {
  const rows: HeldRow[] = [];
  const netByCap = new Map<string, number>();
  const perBayMap = new Map<string, { assemblies: number; components: number; items: number }>();
  const todayMs = Date.parse(`${todayKey}T00:00:00`);

  for (const h of holding) {
    if (!h.item) continue;
    const day = dateKey(h.timestamp || "");
    const comps = assemblyToComponents(h.line, h.item, h.quantity);
    const ageDays = day ? Math.max(0, Math.round((todayMs - Date.parse(`${day}T00:00:00`)) / 86400000)) : 0;
    const row: HeldRow = {
      bay: h.holding_qr || "(unassigned)", line: h.line, item: h.item, qty: h.quantity,
      at: h.timestamp, day: day || "", loggedBy: h.logged_by, notes: h.notes, ageDays,
      components: comps, mapped: comps.length > 0,
    };
    rows.push(row);

    const compTotal = comps.reduce((s, c) => s + c.qty, 0);
    const b = perBayMap.get(row.bay) ?? { assemblies: 0, components: 0, items: 0 };
    b.assemblies += h.quantity; b.components += compTotal; b.items += 1;
    perBayMap.set(row.bay, b);

    // Net added to holding in the period: parked (positive qty) within [from,to].
    // Releases aren't reliably logged; a negative qty row (a sign-out) nets out here.
    if (day && day >= range.from && day <= range.to) {
      for (const c of comps) netByCap.set(capKey(c.desc), (netByCap.get(capKey(c.desc)) || 0) + c.qty);
    }
  }

  rows.sort((a, b) => a.bay.localeCompare(b.bay) || (Date.parse(b.at || "") || 0) - (Date.parse(a.at || "") || 0));
  const perBay = Array.from(perBayMap, ([bay, v]) => ({ bay, ...v })).sort((a, b) => a.bay.localeCompare(b.bay));
  return { rows, netByCap, perBay, unmapped: rows.filter((r) => !r.mapped) };
}

// ── Per-cap reconciliation ───────────────────────────────────────────────────
export type CapRow = {
  desc: string;
  financialNo: string;
  unit: string;
  pools: number;
  opening: number;
  received: number;
  production: number;    // consumed into finished goods (POOL_BOM_DECREMENT)
  destruction: number;   // NDT batch contents + pool waste/testing
  holdingNet: number;    // components parked in holding this period
  expected: number;      // opening + received − production − destruction − holdingNet
  onHand: number | null; // actual, all rooms (live when period includes today)
  variance: number | null;
  corrections: number;   // signed net of manual corrections (NOT a balance term — shown + flagged)
  status: "balanced" | "variance" | "unknown";
  flags: string[];
};

export type CapRecon = {
  rows: CapRow[];
  inScope: number;
  balanced: number;
  withVariance: number;
  netVariance: number;
  allBalanced: boolean;
  periodIncludesToday: boolean;
};

type ReceivedByDesc = Map<string, number>;   // normDesc → qty received in period

export function capRecon(
  items: InventoryItem[], txns: Transaction[], contents: BatchContent[],
  holding: HoldingContent[], receivedInPeriod: ReceivedByDesc,
  range: DateRange, todayKey: string,
): CapRecon {
  const periodIncludesToday = range.to >= todayKey;

  // Cap/shell pools in scope, grouped by variant description (CR + PF roll up).
  type Agg = {
    desc: string; financialNo: string; qrs: Set<string>;
    opening: number; closing: number; production: number; destroyPool: number; corrections: number; actual: number;
  };
  const byDesc = new Map<string, Agg>();
  const qrToKey = new Map<string, string>();
  for (const i of items) {
    if (!isExplosivePool(i) || !isCapDesc(i.description)) continue;
    const key = capKey(i.description);
    qrToKey.set(i.qr, key);
    let a = byDesc.get(key);
    if (!a) { a = { desc: i.description.trim(), financialNo: "", qrs: new Set(), opening: 0, closing: 0, production: 0, destroyPool: 0, corrections: 0, actual: 0 }; byDesc.set(key, a); }
    a.qrs.add(i.qr);
    a.actual += i.current_quantity;
    if (!a.financialNo && i.financial_no) a.financialNo = i.financial_no;
  }

  // Opening (latest New_Value strictly before the period) and closing (latest
  // New_Value at/through the period end) per pool, summed into its variant. The
  // reconstructed closing is the on-hand anchor for a CLOSED period; a live period
  // uses current_quantity instead.
  const openByQr = new Map<string, { at: number; v: number }>();
  const closeByQr = new Map<string, { at: number; v: number }>();
  for (const t of txns) {
    if (t.field !== "Current_Quantity") continue;
    const key = qrToKey.get(t.qr);
    if (!key) continue;
    const k = dateKey(t.timestamp);
    if (!k) continue;
    const at = t.timestamp ? Date.parse(t.timestamp) : NaN;
    if (isNaN(at)) continue;
    if (k < range.from) {
      const p = openByQr.get(t.qr); if (!p || at >= p.at) openByQr.set(t.qr, { at, v: num(t.new_value) });
    }
    if (k <= range.to) {
      const p = closeByQr.get(t.qr); if (!p || at >= p.at) closeByQr.set(t.qr, { at, v: num(t.new_value) });
    }
  }
  for (const [qr, o] of openByQr) { const a = byDesc.get(qrToKey.get(qr)!); if (a) a.opening += o.v; }
  for (const [qr, o] of closeByQr) { const a = byDesc.get(qrToKey.get(qr)!); if (a) a.closing += o.v; }

  // In-period pool movements: production (backflush) and manual corrections.
  for (const t of txns) {
    if (t.field !== "Current_Quantity") continue;
    const key = qrToKey.get(t.qr);
    if (!key) continue;
    const k = dateKey(t.timestamp);
    if (!k || k < range.from || k > range.to) continue;
    const a = byDesc.get(key)!;
    const d = num(t.new_value) - num(t.old_value);
    if (!d) continue;
    if (t.type === "POOL_BOM_DECREMENT") a.production += -d;
    else if (CORRECTION_REASONS.has(t.reason)) a.corrections += d;
    else if (DESTROY_REASONS.has(t.reason)) a.destroyPool += -d;
  }

  // Destruction from NDT batch contents, per variant.
  const ndtByKey = new Map<string, number>();
  for (const c of contents) {
    if (!isCapDesc(c.item)) continue;
    const k = dateKey(c.timestamp);
    if (!k || k < range.from || k > range.to) continue;
    ndtByKey.set(capKey(c.item), (ndtByKey.get(capKey(c.item)) || 0) + c.quantity);
  }

  const hf = holdingFlows(holding, range, todayKey);

  const rows: CapRow[] = [];
  for (const [key, a] of byDesc) {
    const received = receivedInPeriod.get(key) || 0;
    const destruction = (ndtByKey.get(key) || 0) + a.destroyPool;
    const holdingNet = hf.netByCap.get(key) || 0;
    const expected = a.opening + received - a.production - destruction - holdingNet;
    const onHand = periodIncludesToday ? a.actual : a.closing;
    const variance = onHand - expected;
    const flags: string[] = [];
    if (Math.abs(a.corrections) > 0.5) flags.push(`manual correction ${a.corrections > 0 ? "+" : ""}${Math.round(a.corrections)}`);
    if (onHand < -0.5) flags.push("negative on-hand");
    if (Math.abs(variance) > 0.5) flags.push(`variance ${variance > 0 ? "+" : ""}${Math.round(variance)}`);
    rows.push({
      desc: a.desc, financialNo: a.financialNo, unit: "u", pools: a.qrs.size,
      opening: a.opening, received, production: a.production, destruction, holdingNet,
      expected, onHand, variance, corrections: a.corrections,
      status: Math.abs(variance) <= 0.5 ? "balanced" : "variance", flags,
    });
  }
  rows.sort((a, b) => {
    const av = Math.abs(a.variance ?? 0), bv = Math.abs(b.variance ?? 0);
    return bv - av || a.desc.localeCompare(b.desc, undefined, { numeric: true });
  });

  const withVariance = rows.filter((r) => r.status === "variance").length;
  return {
    rows, inScope: rows.length, balanced: rows.length - withVariance, withVariance,
    netVariance: rows.reduce((s, r) => s + (r.variance || 0), 0),
    allBalanced: withVariance === 0, periodIncludesToday,
  };
}

// ── Per-cap day-by-day trace (drill-down) ────────────────────────────────────
// The view that finds the day a variance enters: each day's issues to the floor,
// returns, production, NDT/waste, holding in, and manual corrections, with a
// running variance. The day the running variance moves is the day to investigate.
export type CapDay = {
  day: string;
  issued: number;        // net transferred onto the floor (component room → floor)
  returned: number;      // net transferred back off the floor
  production: number;    // backflush into finished goods
  destruction: number;   // NDT + pool waste/testing
  holdingIn: number;     // components parked in holding that day
  corrections: number;   // signed manual corrections
  dayVariance: number;   // corrections − (unexplained) ; movement that shouldn't net to zero
  running: number;       // cumulative corrections + holding (the drift to trace)
};

export function capDailyTrace(
  items: InventoryItem[], txns: Transaction[], contents: BatchContent[], holding: HoldingContent[],
  capDesc: string, range: DateRange,
): CapDay[] {
  const key = capKey(capDesc);
  const poolQrs = new Set(items.filter((i) => isExplosivePool(i) && capKey(i.description) === key).map((i) => i.qr));
  const floorQrs = new Set(items.filter((i) => isExplosivePool(i) && i.qr.endsWith("-PF") && capKey(i.description) === key).map((i) => i.qr));
  const byDay = new Map<string, CapDay>();
  const get = (d: string) => {
    let r = byDay.get(d);
    if (!r) { r = { day: d, issued: 0, returned: 0, production: 0, destruction: 0, holdingIn: 0, corrections: 0, dayVariance: 0, running: 0 }; byDay.set(d, r); }
    return r;
  };

  for (const t of txns) {
    if (t.field !== "Current_Quantity" || !poolQrs.has(t.qr)) continue;
    const k = dateKey(t.timestamp);
    if (!k || k < range.from || k > range.to) continue;
    const d = num(t.new_value) - num(t.old_value);
    if (!d) continue;
    const r = get(k);
    if (t.type === "POOL_BOM_DECREMENT") { r.production += -d; continue; }
    if (CORRECTION_REASONS.has(t.reason)) { r.corrections += d; continue; }
    if (DESTROY_REASONS.has(t.reason)) { r.destruction += -d; continue; }
    // Transfers on the floor pool: + onto floor (issued), − back (returned).
    if (floorQrs.has(t.qr)) { if (d > 0) r.issued += d; else r.returned += -d; }
  }

  for (const c of contents) {
    if (capKey(c.item) !== key) continue;
    const k = dateKey(c.timestamp);
    if (!k || k < range.from || k > range.to) continue;
    get(k).destruction += c.quantity;
  }

  for (const h of holding) {
    if (!h.item) continue;
    const k = dateKey(h.timestamp || "");
    if (!k || k < range.from || k > range.to) continue;
    const comps = assemblyToComponents(h.line, h.item, h.quantity);
    const qty = comps.filter((c) => capKey(c.desc) === key).reduce((s, c) => s + c.qty, 0);
    if (qty) get(k).holdingIn += qty;
  }

  const days = Array.from(byDay.values()).sort((a, b) => a.day.localeCompare(b.day));
  let run = 0;
  for (const r of days) {
    // Floor should net to zero at day end (issued = returned + produced). What
    // doesn't: corrections booked onto the pool and components newly parked.
    r.dayVariance = r.corrections + r.holdingIn;
    run += r.dayVariance;
    r.running = run;
  }
  return days;
}
