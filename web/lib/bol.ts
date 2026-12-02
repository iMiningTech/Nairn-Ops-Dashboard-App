// Bill of Lading logic. Builds DG line items from selected sold boxes using a
// dangerous-goods classification per product. NOTE: this mapping is hardcoded for
// the current product set — it will move to an editable `Dangerous_Goods` sheet
// tab when we wire the register. NEM per unit confirmed with Justin:
//   MS DUAL = 1 g in-hole + 0.25 g surface = 1.25 g · QS = 0.25 g · Axxis = 1.0 g

import type { InventoryItem, Transaction } from "@/lib/api";
import { productionLine } from "@/lib/production";
import { dateKey } from "@/lib/utils";

const _num = (v?: string | null) => { const n = Number(String(v ?? "").replace(/[, ]/g, "")); return isNaN(n) ? 0 : n; };
const _ms = (s?: string | null) => (s ? Date.parse(s) || 0 : 0);

// The quantity a box held AS OF a given day, reconstructed from the transaction
// log — so a historical document (a BOL already issued, a past return note) shows
// what ACTUALLY shipped/returned, not today's figure and not Original_Quantity
// (the case template that doesn't move when a box is partly consumed). Returns the
// New_Value of the latest Current_Quantity change on/before asOfDay; if the box's
// only changes are later, its pre-first-change value; null when it never changed
// (the caller then uses the case quantity, which equals the unchanged value).
export function quantityAsOf(txns: Transaction[], qr: string, asOfDay: string): number | null {
  const changes = txns
    .filter((t) => t.qr === qr && t.field === "Current_Quantity" && t.timestamp)
    .sort((a, b) => _ms(a.timestamp) - _ms(b.timestamp));
  if (!changes.length) return null;
  let v: number | null = null;
  for (const t of changes) { const k = dateKey(t.timestamp); if (k && k <= asOfDay) v = _num(t.new_value); }
  return v !== null ? v : _num(changes[0].old_value);
}

export type Dg = { un: string; name: string; cls: string; pg: string; nemPerUnitG: number };

// UN number per hazard class, by detonator type (standard DG pairings):
//   ViperDet = non-electric detonator assemblies · Axxis = electronic detonators.
// The hazard class comes from the box's Packaging_Class; the UN tracks the class.
const UN_BY_CLASS: Record<string, Record<string, string>> = {
  ViperDet: { "1.1B": "UN 0360", "1.4B": "UN 0361", "1.4S": "UN 0500" },
  Axxis: { "1.1B": "UN 0511", "1.4B": "UN 0512", "1.4S": "UN 0513" },
};
const DG_NAME: Record<string, string> = {
  ViperDet: "DETONATOR ASSEMBLIES, NON-ELECTRIC",
  Axxis: "DETONATORS, ELECTRONIC PROGRAMMABLE",
};

// Normalise a Packaging_Class value to one of the three hazard classes.
function hazClass(raw: string): "1.1B" | "1.4B" | "1.4S" | null {
  const s = (raw || "").toUpperCase().replace(/\s+/g, "");
  if (s === "1.1B") return "1.1B";
  if (s === "1.4B") return "1.4B";
  if (s === "1.4S") return "1.4S";
  return null;
}

export function dgFor(i: InventoryItem): Dg | null {
  const pt = i.product_type.toUpperCase();
  const line = productionLine(i);
  if (!line) return null;
  const nem = pt === "MS DUAL" ? 1.25 : pt === "QS" ? 0.25 : (line === "Axxis" ? 1.0 : 0);
  const byClass = UN_BY_CLASS[line];
  if (!byClass) return null;
  // Use the box's actual DG class; fall back to 1.1B (the higher hazard — never
  // under-classify a shipping document) only when Packaging_Class is blank/unknown.
  const cls = hazClass(i.packaging_class) ?? "1.1B";
  return { un: byClass[cls], name: DG_NAME[line], cls, pg: "II", nemPerUnitG: nem };
}

export type BolLine = { un: string; name: string; cls: string; pg: string; description: string; packages: number; quantity: number; nemG: number };
export type Bol = {
  lines: BolLine[];
  totalPackages: number;
  totalQuantity: number;
  totalNemKg: number;
  classes: string[];        // distinct hazard classes present (for placards)
  customers: string[];      // distinct customers in the selection (>1 = warning)
};

// `qtyOf` returns the quantity to put on the note for a box. It defaults to the
// box's CURRENT quantity (correct for a draft/outbound doc built in realtime) —
// NOT Original_Quantity, the initial case template that doesn't move when a box is
// partly consumed. A reprint of a past RETURN passes a function that reconstructs
// the quantity AS OF that return's date (see quantityAtReturn), so the note shows
// what was actually returned, not today's figure.
export function buildBol(boxes: InventoryItem[], qtyOf: (b: InventoryItem) => number = (b) => b.current_quantity): Bol {
  const m = new Map<string, BolLine>();
  for (const b of boxes) {
    const dg = dgFor(b);
    if (!dg) continue;
    const qty = qtyOf(b);
    if (qty <= 0) continue;   // an emptied box isn't a package on the note
    const key = `${dg.un}|${b.description}`;
    const line = m.get(key) || { un: dg.un, name: dg.name, cls: dg.cls, pg: dg.pg, description: b.description, packages: 0, quantity: 0, nemG: 0 };
    line.packages += 1;
    line.quantity += qty;
    line.nemG += qty * dg.nemPerUnitG;
    m.set(key, line);
  }
  const lines = Array.from(m.values()).sort((a, b) => a.un.localeCompare(b.un) || a.description.localeCompare(b.description));
  return {
    lines,
    totalPackages: lines.reduce((s, l) => s + l.packages, 0),
    totalQuantity: lines.reduce((s, l) => s + l.quantity, 0),
    totalNemKg: lines.reduce((s, l) => s + l.nemG, 0) / 1000,
    classes: Array.from(new Set(lines.map((l) => l.cls))).sort(),
    customers: Array.from(new Set(boxes.map((b) => b.customer).filter(Boolean))),
  };
}

// Provisional draft number until the Apps Script register assigns the real
// sequential BOL-YYYY-NNNN. Deterministic from the selected box QRs so the same
// selection always shows the same draft id.
export function draftBolNumber(boxes: InventoryItem[]): string {
  const key = boxes.map((b) => b.qr).sort().join("|");
  let h = 0;
  for (let i = 0; i < key.length; i++) h = (h * 31 + key.charCodeAt(i)) >>> 0;
  const yyyymmdd = new Date().toISOString().slice(0, 10).replace(/-/g, "");
  return `DRAFT-${yyyymmdd}-${h.toString(36).toUpperCase().slice(0, 4).padStart(4, "0")}`;
}
