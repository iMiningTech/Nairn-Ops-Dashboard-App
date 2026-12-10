// Sales history derived from Transaction_Log. A sale is a box whose Status moved
// to "Sold" (reason "Sale", box sent Off-Site), written together with a paired
// Current_Quantity draw (how much actually left the box) and a PO_UPDATE (which
// PO it went to). The three rows share no correlation id, so they're matched by
// box + a short time window around the Status→Sold anchor.
//
// Volume = the amount ACTUALLY drawn in that sale (old − new of the paired Sale
// quantity change), NOT Original_Quantity (the case template). A box can be sold
// several times (partial draws across POs), so each Status→Sold is its own event
// with its own quantity and PO.

import type { InventoryItem, Transaction } from "@/lib/api";
import { dateKey } from "@/lib/utils";
import { quantityAsOf } from "@/lib/bol";

const _num = (v?: string | null) => { const n = Number(String(v ?? "").replace(/[, ]/g, "")); return isNaN(n) ? 0 : n; };
const _ms = (s?: string | null) => (s ? Date.parse(s) || 0 : 0);
// A sale's quantity/PO/status rows land within seconds of each other; distinct
// sales of the same box are minutes-to-days apart, so this window never bridges two.
const SALE_WINDOW_MS = 90_000;

export type SaleEvent = {
  at: string | null;
  qr: string;
  description: string;
  product: string;
  qty: number;
  po: string;
  customer: string;
};

// A proper sale record = a box with a Status→Sold transaction. That's what the
// sales pipeline shows. Boxes merely moved Off-Site without that record are NOT
// sales yet — they surface in offSiteWithoutSale() to be corrected first.
export function saleEvents(items: InventoryItem[], txns: Transaction[]): SaleEvent[] {
  const byQr = new Map(items.map((i) => [i.qr, i]));
  // Per box, time-sorted: the Sale quantity draws and every PO change — so each
  // Status→Sold can be matched to the draw/PO written alongside it.
  const draws = new Map<string, Transaction[]>();      // Current_Quantity changes, reason "Sale"
  const poUpd = new Map<string, Transaction[]>();       // PO_Number updates
  for (const t of txns) {
    if (t.field === "Current_Quantity" && /sale/i.test(t.reason || "")) {
      (draws.get(t.qr) || (draws.set(t.qr, []), draws.get(t.qr)!)).push(t);
    } else if (t.field === "PO_Number" && t.new_value) {
      (poUpd.get(t.qr) || (poUpd.set(t.qr, []), poUpd.get(t.qr)!)).push(t);
    }
  }
  const byTime = (a: Transaction, b: Transaction) => _ms(a.timestamp) - _ms(b.timestamp);
  draws.forEach((a) => a.sort(byTime));
  poUpd.forEach((a) => a.sort(byTime));

  const events: SaleEvent[] = [];
  for (const t of txns) {
    if (t.field !== "Status" || t.new_value !== "Sold") continue;
    const i = byQr.get(t.qr);
    const T = _ms(t.timestamp);

    // Amount actually drawn in THIS sale = old − new of the paired Sale quantity
    // change (written just before the Status→Sold). Fallback for a full-box sale
    // that logged no quantity change: the box's quantity as of the sale date, then
    // the case template.
    let qty = 0;
    let bestDraw: Transaction | null = null;
    for (const d of draws.get(t.qr) || []) {
      const dt = _ms(d.timestamp);
      if (dt <= T && T - dt <= SALE_WINDOW_MS && (!bestDraw || dt > _ms(bestDraw.timestamp))) bestDraw = d;
    }
    if (bestDraw) qty = _num(bestDraw.old_value) - _num(bestDraw.new_value);
    if (qty <= 0) qty = quantityAsOf(txns, t.qr, dateKey(t.timestamp)) ?? (i?.original_quantity || 0);

    // PO assigned IN this sale — the PO_UPDATE within the window, else the PO in
    // effect at sale time, else the box's current PO. (Never just the latest PO,
    // which would mis-tag an earlier sale of a re-sold box.)
    let windowPo = "", priorPo = "";
    for (const p of poUpd.get(t.qr) || []) {
      const pt = _ms(p.timestamp);
      if (pt <= T) priorPo = p.new_value;
      if (Math.abs(pt - T) <= SALE_WINDOW_MS) windowPo = p.new_value;
    }
    const po = windowPo || priorPo || i?.po_number || "";

    events.push({
      at: t.timestamp,
      qr: t.qr,
      description: i?.description || t.qr,
      product: i?.product_type || "",
      qty,
      po,
      customer: i?.customer || "",
    });
  }
  return events.sort((a, b) => (Date.parse(b.at || "") || 0) - (Date.parse(a.at || "") || 0));
}

// Boxes physically Off-Site but WITHOUT a sales record (no Status→Sold txn) —
// e.g. an operator moved them off-site without completing the sale. These are
// the ones to correct: mark Sold + assign PO/customer, after which they gain a
// Status→Sold record and appear in the pipeline via saleEvents().
export type OffSiteOrphan = { qr: string; description: string; product: string; qty: number; po: string; customer: string; at: string | null; movedBy: string };
export function offSiteWithoutSale(items: InventoryItem[], txns: Transaction[]): OffSiteOrphan[] {
  const isOffSite = (loc?: string | null) => /off.?site/i.test(loc || "");
  const sold = new Set<string>();
  const offAt = new Map<string, { at: string | null; by: string }>();
  for (const t of txns) {
    if (t.field === "Status" && t.new_value === "Sold") sold.add(t.qr);
    if (t.type === "LOCATION_CHANGE" && isOffSite(t.new_value)) {
      const prev = offAt.get(t.qr);
      if (!prev || (Date.parse(t.timestamp || "") || 0) > (Date.parse(prev.at || "") || 0)) offAt.set(t.qr, { at: t.timestamp, by: t.user });
    }
  }
  return items
    .filter((i) => isOffSite(i.current_location) && !sold.has(i.qr))
    .map((i) => {
      const o = offAt.get(i.qr);
      return { qr: i.qr, description: i.description || i.qr, product: i.product_type || "", qty: i.current_quantity ?? i.original_quantity ?? 0, po: i.po_number || "", customer: i.customer || "", at: o?.at || i.last_updated_at, movedBy: o?.by || i.last_updated_by };
    })
    .sort((a, b) => (Date.parse(b.at || "") || 0) - (Date.parse(a.at || "") || 0));
}

export type PoRollup = { po: string; customer: string; boxes: number; volume: number };
export type SalesSummary = {
  events: SaleEvent[];
  volume: number;
  boxes: number;
  byPo: PoRollup[];
  customers: string[];
};

export function salesSummary(events: SaleEvent[], from: string, to: string): SalesSummary {
  const scoped = events.filter((e) => { const k = dateKey(e.at); return !!k && k >= from && k <= to; });
  const poMap = new Map<string, PoRollup>();
  for (const e of scoped) {
    const key = e.po || "(no PO)";
    const r = poMap.get(key) || { po: key, customer: e.customer, boxes: 0, volume: 0 };
    r.boxes++; r.volume += e.qty;
    if (!r.customer && e.customer) r.customer = e.customer;
    poMap.set(key, r);
  }
  return {
    events: scoped,
    volume: scoped.reduce((s, e) => s + e.qty, 0),
    boxes: scoped.length,
    byPo: Array.from(poMap.values()).sort((a, b) => b.volume - a.volume),
    customers: Array.from(new Set(scoped.map((e) => e.customer).filter(Boolean))),
  };
}
