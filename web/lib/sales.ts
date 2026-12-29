// Sales history derived from Transaction_Log. A sale is a DRAW from a box: a
// Current_Quantity change with reason "Sale" (old − new = how much left the box),
// written together with a PO_UPDATE / CUSTOMER_UPDATE naming where it went. The
// rows share no correlation id, so PO/customer are matched to the draw by box + a
// short time window.
//
// We anchor on the DRAW, not on Status. These are POOLS: they're drawn down
// partially and stay Active/Sellable because there's still stock, so a sale often
// never flips Status→Sold — and the ones that do are frequently flipped back to
// Active by hand afterwards. Keying off the draw catches every sale regardless of
// that Status dance. Legacy full-box sales that logged ONLY a Status→Sold flip (no
// quantity draw) are still picked up as a fallback so history isn't lost.
//
// Volume = the amount ACTUALLY drawn (old − new), NOT Original_Quantity (the case
// template). A pool is drawn many times across POs, so each draw is its own sale
// event with its own quantity and PO.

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

  // Per box, time-sorted PO and customer changes (a sale claims the latest of each
  // that falls in its span — see `owned` below). Plus Status→Sold flips, used ONLY to
  // catch legacy full-box sales that logged no quantity draw.
  const poUpd = new Map<string, Transaction[]>();
  const custUpd = new Map<string, Transaction[]>();
  const soldFlips = new Map<string, Transaction[]>();
  const push = (m: Map<string, Transaction[]>, k: string, t: Transaction) =>
    (m.get(k) || (m.set(k, []), m.get(k)!)).push(t);
  for (const t of txns) {
    if (t.field === "PO_Number" && t.new_value) push(poUpd, t.qr, t);
    else if (t.field === "Customer" && t.new_value) push(custUpd, t.qr, t);
    else if (t.field === "Status" && t.new_value === "Sold") push(soldFlips, t.qr, t);
  }
  const byTime = (a: Transaction, b: Transaction) => _ms(a.timestamp) - _ms(b.timestamp);
  poUpd.forEach((a) => a.sort(byTime));
  custUpd.forEach((a) => a.sort(byTime));
  soldFlips.forEach((a) => a.sort(byTime));

  // Gather every sale we'll emit, as a per-box anchor (a draw, or a legacy Status→Sold
  // flip with no draw). We need all of a box's sale times up front so each sale knows
  // where the NEXT sale starts — that boundary is how PO/customer get scoped.
  type Anchor = { at: string; T: number; qty: number };
  const anchors = new Map<string, Anchor[]>();
  const addAnchor = (qr: string, a: Anchor) =>
    (anchors.get(qr) || (anchors.set(qr, []), anchors.get(qr)!)).push(a);
  const drawTimes = new Map<string, number[]>();

  // 1) Each Sale-reason Current_Quantity draw is a sale. Drawn amount = old − new.
  //    This is the real signal — it fires whether or not Status ever flips to Sold.
  for (const t of txns) {
    if (t.field !== "Current_Quantity" || !/sale/i.test(t.reason || "")) continue;
    const qty = _num(t.old_value) - _num(t.new_value);
    if (qty <= 0) continue;
    const T = _ms(t.timestamp);
    (drawTimes.get(t.qr) || (drawTimes.set(t.qr, []), drawTimes.get(t.qr)!)).push(T);
    addAnchor(t.qr, { at: t.timestamp || "", T, qty });
  }

  // 2) Legacy full-box sales logged ONLY as a Status→Sold flip (no Sale draw). Skip
  //    any flip that sits next to a draw above, so a sale isn't counted twice.
  for (const [qr, flips] of soldFlips) {
    const i = byQr.get(qr);
    for (const f of flips) {
      const T = _ms(f.timestamp);
      if ((drawTimes.get(qr) || []).some((dt) => Math.abs(dt - T) <= SALE_WINDOW_MS)) continue;
      const qty = quantityAsOf(txns, qr, dateKey(f.timestamp)) ?? (i?.original_quantity || 0);
      if (qty <= 0) continue;
      addAnchor(qr, { at: f.timestamp || "", T, qty });
    }
  }

  // Per box, the sorted times of the sales we're emitting — so each sale can find the
  // next one and claim the span [this sale, next sale) as its own.
  const saleTimes = new Map<string, number[]>();
  anchors.forEach((a, qr) => saleTimes.set(qr, a.map((x) => x.T).sort((p, q) => p - q)));
  const nextSaleTime = (qr: string, T: number) => {
    let n = Infinity;
    for (const st of saleTimes.get(qr) || []) if (st > T && st < n) n = st;
    return n;
  };
  // The PO/customer a sale owns = the LATEST update before the next sale starts, so a
  // correction made after the sale (e.g. a customer amendment, logged minutes later
  // with no newer sale in between) is honoured — while a genuinely different value set
  // by a later sale of a re-sold box is NOT bled backwards. Falls back to the box's
  // current value when no update was ever logged. (`map` arrays are time-sorted.)
  const owned = (map: Map<string, Transaction[]>, qr: string, nextT: number, fallback?: string | null) => {
    let v = "";
    for (const r of map.get(qr) || []) if (_ms(r.timestamp) < nextT) v = r.new_value;
    return v || fallback || "";
  };

  const events: SaleEvent[] = [];
  for (const [qr, list] of anchors) {
    const i = byQr.get(qr);
    for (const a of list) {
      const nextT = nextSaleTime(qr, a.T);
      events.push({
        at: a.at,
        qr,
        description: i?.description || qr,
        product: i?.product_type || "",
        qty: a.qty,
        po: owned(poUpd, qr, nextT, i?.po_number),
        customer: owned(custUpd, qr, nextT, i?.customer),
      });
    }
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
