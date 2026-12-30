// Consolidated monthly report builder. Emits ONE Markdown document for a
// selected month, pulling the exact same aggregations the dashboard tabs use so
// the figures always match. Designed as an input for an LLM (Claude Desktop)
// that drafts the human monthly report — every tab rendered as clean Markdown
// tables rather than a PDF an LLM would have to parse.
//
// Period model: the report is calendar-month oriented. Production, breakdowns
// and QC are computed per month prefix (YYYY-MM); operators, destruction, sales
// and reconciliation use the exact [from,to] day range of that month (capped at
// today for the in-progress month). Inventory sections are a live "as of now"
// snapshot and are labelled as such.

import type { InventoryItem, Transaction, User, DailyTarget, QcCheck, Decon, BatchContent, Ticket, TicketEvent, ShiftReport, IssuedBol, Signature, ReturnDismissal, HoldingContent } from "@/lib/api";
import { indexReceived } from "@/lib/received";
import { detectReturns, groupReturns } from "@/lib/returns";
import { fmtNum, fmtMins, fmtClock, shortDay, fmtDate, fmtTime, dateKey } from "@/lib/utils";
import {
  monthTotals, productionByDay, productionVariants, startDeadtimeByDay,
  inventoryMatrix, agedFinishedGoods, lowStock, SITE_ROOMS, RAW_MATERIAL_ROOMS, RAW_LOCATION_ALIASES, PROD_FAMILIES, type MatrixResult,
} from "@/lib/production";
import { operatorStats, inactiveRosterUsers } from "@/lib/operators";
import { qcSummary, logDayKey } from "@/lib/logs";
import { destroyedInRange, wasteInRange, consolidateDestroyed, awaitingDestruction } from "@/lib/destruction";
import { saleEvents, salesSummary } from "@/lib/sales";
import { reconcilePools, reconcileRooms, inRange, type DateRange } from "@/lib/pools";
import { ticketRows, ticketMetrics, fmtHours } from "@/lib/tickets";
import { eosInRange, eosSummary, shiftFlags } from "@/lib/eos";

export type ReportInput = {
  items: InventoryItem[];
  txns: Transaction[];
  users: User[];
  targets: DailyTarget[];
  qc: QcCheck[];
  decon: Decon[];
  contents: BatchContent[];
  tickets: Ticket[];
  events: TicketEvent[];
  eos: ShiftReport[];
  bols: IssuedBol[];
  signatures: Signature[];
  dismissals?: ReturnDismissal[];  // "not a return" marks, so the report matches the Returns tab
  holding?: HoldingContent[];  // parked assemblies in the holding bays (live), for balancing
  month: string;               // "YYYY-MM"
  todayKey: string;            // site-local today, YYYY-MM-DD
  generatedAt?: string | null; // data freshness
  shiftStartHour?: number;
};

const nf = (n: number) => fmtNum(n);
const esc = (s: string) => String(s ?? "").replace(/\|/g, "\\|").replace(/\n/g, " ").trim();

function mdTable(headers: string[], rows: (string | number)[][], align?: ("l" | "r")[]): string {
  if (!rows.length) return "_None._\n";
  const sep = headers.map((_, i) => (align?.[i] === "r" ? "---:" : "---"));
  const line = (cells: (string | number)[]) => `| ${cells.map((c) => esc(String(c))).join(" | ")} |`;
  return [`| ${headers.join(" | ")} |`, `| ${sep.join(" | ")} |`, ...rows.map(line)].join("\n") + "\n";
}

function matrixTable(m: MatrixResult): string {
  if (!m.rows.length) return "_No stock._\n";
  // Financial no. is included so the finance system can see which descriptions
  // already carry a number and which don't yet ("—"). A description can hold more
  // than one number; they're all shown, comma-separated.
  const headers = ["Description", "Financial no.", ...m.locations, "Total"];
  const align = headers.map((_, i) => (i <= 1 ? "l" : "r")) as ("l" | "r")[];
  const rows: (string | number)[][] = m.rows.map((r) => [
    r.description, r.financial_no || "—", ...m.locations.map((l) => (r.cells[l] ? nf(r.cells[l]) : "—")), nf(r.total),
  ]);
  rows.push(["**Total on site**", "", ...m.locations.map((l) => `**${nf(m.colTotals[l])}**`), `**${nf(m.grandTotal)}**`]);
  return mdTable(headers, rows, align);
}

function monthMeta(month: string, todayKey: string) {
  const [y, mm] = month.split("-").map(Number);
  const label = new Date(Date.UTC(y, mm - 1, 1)).toLocaleDateString("en-GB", { month: "long", year: "numeric", timeZone: "UTC" });
  const days = new Date(Date.UTC(y, mm, 0)).getUTCDate();
  const from = `${month}-01`;
  const lastDay = `${month}-${String(days).padStart(2, "0")}`;
  const to = lastDay > todayKey ? todayKey : lastDay;   // cap the in-progress month at today
  return { label, from, to, range: { from, to } as DateRange };
}

export function buildMonthlyReport(inp: ReportInput): string {
  const { items, txns, users, targets, qc, decon, contents, tickets, events, eos, bols, signatures, month, todayKey } = inp;
  const shiftStart = inp.shiftStartHour ?? 6;
  const { label, from, to, range } = monthMeta(month, todayKey);
  const out: string[] = [];
  const P = (s = "") => out.push(s);

  // ── Header ────────────────────────────────────────────────────────────────
  P(`# Nairn Det Plant — Monthly Operations Report`);
  P(`**Period:** ${label}  ·  ${shortDay(from)} → ${shortDay(to)}`);
  P(`**Generated:** ${fmtTime(inp.generatedAt) || "—"} (data freshness) · export ${label}`);
  P(`> Production, breakdowns and QC are for the whole calendar month. Operators, destruction, sales and reconciliation cover ${shortDay(from)}–${shortDay(to)}. Inventory sections are a live snapshot as of the generated time above.`);
  P();

  // ── 1. Executive KPIs ───────────────────────────────────────────────────────
  const sd = startDeadtimeByDay(items, txns, shiftStart, month);
  const tot = monthTotals(items, month);
  const prod = productionByDay(items, month);
  const qcS = qcSummary(qc, todayKey, month);
  const tm = ticketMetrics(tickets, events, from, to);
  const ticketsMonth = ticketRows(tickets, events).filter((t) => { const k = dateKey(t.created_at || ""); return !!k && k >= from && k <= to; });
  const eosMonth = eosInRange(eos, from, to);
  const eosSum = eosSummary(eosMonth);
  const targetByDay = new Map<string, number>();
  for (const t of targets) if (t.date.startsWith(month)) targetByDay.set(t.date, (targetByDay.get(t.date) || 0) + t.quantity);
  const prodByDay = new Map(prod.rows.map((r) => [r.day, PROD_FAMILIES.reduce((s, f) => s + (Number((r as unknown as Record<string, number>)[f]) || 0), 0)]));
  const targetDays = [...targetByDay.keys()];
  const metDays = targetDays.filter((d) => (prodByDay.get(d) || 0) >= (targetByDay.get(d) || 0)).length;

  // Raw materials received (first LABEL_CREATED day per box, still on hand) and
  // returns (Sold→Active boxes back on site, minus "not a return" dismissals) —
  // both scoped to the reporting month. Mirror the Received and Returns tabs.
  const received = indexReceived(items, txns, { type: "RAW_MATERIAL" });
  const recvDays = received.days.filter((d) => d.day >= from && d.day <= to);
  const recvBoxes = recvDays.reduce((s, d) => s + d.boxes, 0);
  const recvUnits = recvDays.reduce((s, d) => s + d.quantity, 0);
  const dismissedMap = new Map<string, number>();
  for (const d of inp.dismissals ?? []) dismissedMap.set(d.qr, Math.max(dismissedMap.get(d.qr) || 0, Date.parse(d.return_ts || "") || 0));
  const returnsMonth = detectReturns(items, txns, dismissedMap)
    .filter((r) => { const k = dateKey(r.returnedAt || ""); return !!k && k >= from && k <= to; });
  const returnUnits = returnsMonth.reduce((s, r) => s + (r.item.current_quantity || 0), 0);

  // Parked assemblies in the holding bays (live) — consumed components not yet
  // boxed, so a real balancing input.
  const held = (inp.holding ?? []).filter((h) => h.item);
  const heldBays = new Map<string, HoldingContent[]>();
  for (const h of held) { const k = h.holding_qr || "(unassigned)"; (heldBays.get(k) ?? heldBays.set(k, []).get(k)!).push(h); }
  const heldUnits = held.reduce((s, h) => s + h.quantity, 0);
  const bayLabel = (q: string) => q.replace(/^HOLD-/i, "") || "(unassigned)";

  P(`## 1. Executive summary`);
  P(mdTable(["Metric", "Value", "Detail"], [
    ["Production (units)", nf(tot.total), `best day ${prod.best.day ? shortDay(prod.best.day) : "—"} · ${sd.rows.length} production day(s)`],
    ["Avg start deadtime", fmtMins(sd.avg), `time from shift start (${fmtClock(shiftStart * 60)}) to first sticker`],
    ["Targets met", targetDays.length ? `${metDays}/${targetDays.length}` : "—", "days at/above target"],
    ["QC pass rate", qcS.monthRate != null ? `${Math.round(qcS.monthRate * 100)}%` : "—", `${qcS.monthChecks} checks`],
    ["Breakdown tickets raised", nf(tm.raised), `${tm.closed} closed · ${tm.openTotal} open now`],
    ["Avg time to resolve", fmtHours(tm.avgResolveHours), "closed tickets"],
    ["Raw materials received", `${nf(recvBoxes)} boxes`, `${nf(recvUnits)} units · ${recvDays.length} delivery day(s)`],
    ["Boxes returned", nf(returnsMonth.length), `${nf(returnUnits)} units back on site`],
    ["Parked in holding bays", `${nf(heldUnits)} units`, `${nf(held.length)} held item(s) · ${nf(heldBays.size)} bay(s) — live`],
    ["Shift reports", nf(eosSum.count), `${eosSum.clean} clean · ${eosSum.flagged} flagged`],
  ], ["l", "r", "l"]));
  P();

  // ── 2. Production & efficiency ──────────────────────────────────────────────
  P(`## 2. Production & efficiency`);
  P(`### Production totals by product family`);
  P(mdTable(["Family", "Units"], [
    ...tot.families.map((f) => [f.name, nf(f.value)]),
    ["**Grand total**", `**${nf(tot.total)}**`],
  ], ["l", "r"]));

  P(`### Production by day`);
  P(mdTable(["Day", ...PROD_FAMILIES, "Total"],
    prod.rows.map((r) => {
      const fam = PROD_FAMILIES.map((f) => Number((r as unknown as Record<string, number>)[f]) || 0);
      return [shortDay(r.day), ...fam.map(nf), nf(fam.reduce((s, n) => s + n, 0))];
    }),
    ["l", "r", "r", "r", "r", "r"]));

  P(`### Manufactured by product & length`);
  const variants = productionVariants(items, (d) => d.startsWith(month));
  P(mdTable(["Product", "Delay", "Length", "Boxes", "Units"],
    variants.map((v) => [v.product, v.delay, v.length, nf(v.boxes), nf(v.qty)]),
    ["l", "l", "l", "r", "r"]));
  P(`_${variants.length} variant(s) · ${nf(variants.reduce((s, v) => s + v.qty, 0))} units._`);

  P(`### Shift-start deadtime by day`);
  P(`Time from shift start (${fmtClock(shiftStart * 60)}) to the first production sticker each day — the metric to drive down. Avg **${fmtMins(sd.avg)}**${sd.worst ? ` · worst ${shortDay(sd.worst.day)} (${fmtMins(sd.worst.startDeadtimeMin)})` : ""}${sd.best ? ` · best ${shortDay(sd.best.day)} (${fmtMins(sd.best.startDeadtimeMin)})` : ""}.`);
  P(mdTable(["Day", "First sticker", "Start deadtime"],
    sd.rows.map((r) => [shortDay(r.day), fmtClock(r.firstMin), fmtMins(r.startDeadtimeMin)]),
    ["l", "r", "r"]));
  P();

  // ── 3. Operators ────────────────────────────────────────────────────────────
  P(`## 3. Operators`);
  const scoped = txns.filter((t) => inRange(t, range));
  const stats = operatorStats(scoped, users);
  const inactive = inactiveRosterUsers(scoped, users);
  const flagged = stats.filter((s) => s.flags.length);
  P(`${stats.length} operator(s) active in period · ${flagged.length} flagged · ${inactive.length} on roster with no activity${inactive.length ? ` (${inactive.join(", ")})` : ""}.`);
  P(mdTable(["Operator", "Actions", "Active days", "Reasons used", "Top reason", "% corrections", "Last activity", "Flags"],
    stats.map((s) => [
      s.user, nf(s.actions), nf(s.activeDays), nf(s.distinctReasons),
      s.reasons[0]?.name ?? "—", `${Math.round(s.correctionShare * 100)}%`,
      fmtTime(s.lastActivity), s.flags.join(" · ") || "—",
    ]),
    ["l", "r", "r", "r", "l", "r", "l", "l"]));
  P();

  // ── 4. Breakdowns (maintenance tickets) & QC ────────────────────────────────
  P(`## 4. Breakdowns (maintenance tickets), QC & decontamination`);
  P(`### Breakdown tickets — ${label}`);
  P(`${nf(tm.raised)} raised · ${nf(tm.closed)} closed${tm.cancelled ? ` · ${tm.cancelled} cancelled` : ""} · ${nf(tm.openTotal)} open now (${tm.openCriticalHigh} Critical/High). Avg time to resolve ${fmtHours(tm.avgResolveHours)} · avg first response ${fmtHours(tm.avgFirstResponseHours)}.`);
  P(mdTable(["Ticket", "Line", "Station", "Title", "Severity", "Status", "Created", "Resolve", "1st resp"],
    ticketsMonth.map((t) => [t.id, t.line_full, t.station || "—", t.title, t.severity, t.status, fmtTime(t.created_at), fmtHours(t.resolve_hours), fmtHours(t.first_response_hours)]),
    ["l", "l", "l", "l", "l", "l", "l", "r", "r"]));

  // Problem → fix narrative: the whole value of the breakdown log for a monthly
  // write-up. Each ticket's station, reported problem, and the solution/resolution.
  const ticketsWithDetail = ticketsMonth.filter((t) => (t.description && t.description.trim()) || (t.resolution && t.resolution.trim()));
  if (ticketsWithDetail.length) {
    P(`#### Problem & fix detail`);
    for (const t of ticketsWithDetail) {
      const where = [t.line_full, t.station].filter(Boolean).join(" · ");
      const meta = [t.severity, t.status, where].filter(Boolean).join(" · ");
      P(`- **${t.id}** — ${t.title || "(no title)"}${meta ? ` _(${meta})_` : ""}`);
      if (t.description && t.description.trim()) P(`  - **Problem:** ${esc(t.description)}`);
      if (t.resolution && t.resolution.trim()) P(`  - **Solution:** ${esc(t.resolution)}`);
      const tail = [
        t.parts_count ? `${nf(t.parts_count)} part(s) used` : "",
        t.photo_count ? `${nf(t.photo_count)} photo(s)` : "",
        t.reopen_count ? `reopened ${nf(t.reopen_count)}×` : "",
        t.closed_by ? `closed by ${t.closed_by}` : "",
      ].filter(Boolean);
      if (tail.length) P(`  - _${tail.join(" · ")}_`);
    }
    P();
  }

  P(`### QC crimp checks — ${label}`);
  const qcFailsMonth = qc.filter((q) => q.status === "Fail" && logDayKey(q.at).startsWith(month))
    .slice().sort((a, b) => (Date.parse(b.at || "") || 0) - (Date.parse(a.at || "") || 0));
  P(`${nf(qcS.monthChecks)} check(s) · pass rate ${qcS.monthRate != null ? `${Math.round(qcS.monthRate * 100)}%` : "—"} · ${qcFailsMonth.length} fail(s).`);
  if (qcFailsMonth.length) {
    const mm = (n: number | null) => (n == null ? "—" : `${n}mm`);
    P(mdTable(["When", "Operator", "Line", "Check", "Mid", "Inhole", "Outhole", "Diameter", "Plug dist."],
      qcFailsMonth.map((q) => [fmtTime(q.at), q.personnel || "—", q.line || "—", q.type || "—", mm(q.mid_mm), mm(q.inhole_mm), mm(q.outhole_mm), mm(q.diameter_mm), mm(q.plug_distance_mm)]),
      ["l", "l", "l", "l", "r", "r", "r", "r", "r"]));
  }

  P(`### Decontamination — ${label}`);
  // Decon_Log is one row per station; collapse to a session by Decon_ID (legacy
  // rows have none → key by time+line) so counts are sessions, not station lines.
  const deconRows = decon.filter((d) => logDayKey(d.at).startsWith(month));
  const sessMap = new Map<string, { at: string; line: string; hmx: boolean; stations: number }>();
  for (const d of deconRows) {
    const key = d.decon_id || `${d.at}|${d.line}`;
    const s = sessMap.get(key) || { at: d.at, line: d.line, hmx: false, stations: 0 };
    s.hmx = s.hmx || d.hmx_spill;
    if (d.station) s.stations += 1;
    sessMap.set(key, s);
  }
  const deconSessions = Array.from(sessMap.values()).sort((a, b) => (Date.parse(b.at || "") || 0) - (Date.parse(a.at || "") || 0));
  const hmxSpills = deconSessions.filter((s) => s.hmx).length;
  P(`${nf(deconSessions.length)} decontamination session(s)${hmxSpills ? ` · **${nf(hmxSpills)} with HMX spill**` : " · no HMX spills"}.`);
  if (deconSessions.length) {
    P(mdTable(["When", "Line", "Stations", "HMX spill"],
      deconSessions.map((s) => [fmtTime(s.at), s.line || "—", s.stations || "—", s.hmx ? "Yes" : "No"]),
      ["l", "l", "r", "l"]));
  }
  P();

  // ── 5. Destruction & Waste ──────────────────────────────────────────────────
  P(`## 5. Destruction & waste`);
  const { batches, direct, lineItems } = destroyedInRange(items, txns, contents, from, to);
  const consolidated = consolidateDestroyed(lineItems);
  const waste = wasteInRange(contents, from, to);
  const awaiting = awaitingDestruction(items, contents);
  P(`${batches.length} NDT batch(es) destroyed · ${direct.length} direct destruction(s) · ${waste.length} waste entr(y/ies) · ${awaiting.length} batch(es) awaiting destruction (live).`);

  P(`### Consolidated destruction summary`);
  P(`Every distinct item destroyed across all batches in the period, quantities summed. Includes waste entries logged inside batches.`);
  P(mdTable(["Item", "Entry types", "Batches", "Unit", "Total Qty"],
    consolidated.map((c) => [c.item, c.entryTypes, nf(c.batches), c.unit, nf(c.qty)]),
    ["l", "l", "r", "l", "r"]));

  P(`### NDT batches destroyed`);
  P(mdTable(["Destroyed", "Batch QR", "Line", "Items", "Pieces", "Metres", "By"],
    batches.map((b) => [fmtTime(b.at), b.qr, b.line || "—", nf(b.lines), nf(b.pieces), nf(b.meters), b.destroyer || "—"]),
    ["l", "l", "l", "r", "r", "r", "l"]));

  P(`### Direct destructions (labels → T1)`);
  P(mdTable(["Destroyed", "Barcode", "Description", "Type", "Qty"],
    direct.map((d) => [fmtTime(d.at), d.qr, d.description, d.type, nf(d.qty)]),
    ["l", "l", "l", "l", "r"]));

  P(`### Waste entries`);
  P(mdTable(["When", "Batch QR", "Line", "Item", "Qty", "Unit", "Logged by"],
    waste.map((w) => [fmtTime(w.at), w.batch_qr, w.line || "—", w.item, nf(w.qty), w.unit, w.logged_by || "—"]),
    ["l", "l", "l", "l", "r", "l", "l"]));
  P();

  // ── 6. Sales ────────────────────────────────────────────────────────────────
  P(`## 6. Sales`);
  const sales = salesSummary(saleEvents(items, txns), from, to);
  P(`${nf(sales.volume)} units sold · ${nf(sales.boxes)} boxes · ${sales.byPo.length} PO(s) · customers: ${sales.customers.join(", ") || "—"}.`);
  P(`### Sales by PO`);
  P(mdTable(["PO number", "Customer", "Boxes", "Volume (units)"],
    sales.byPo.map((p) => [p.po, p.customer || "—", nf(p.boxes), nf(p.volume)]),
    ["l", "l", "r", "r"]));
  P(`### Sale log`);
  P(mdTable(["Sold", "Barcode", "Description", "Product", "Qty", "PO", "Customer"],
    sales.events.map((e) => [fmtTime(e.at), e.qr, e.description, e.product || "—", nf(e.qty), e.po || "—", e.customer || "—"]),
    ["l", "l", "l", "l", "r", "l", "l"]));
  P();

  // ── 7. Returns ──────────────────────────────────────────────────────────────
  P(`## 7. Returns`);
  P(`Sold boxes that came back on site during the period (Status Sold→Active), grouped by day, customer and PO. Excludes any marked "not a return". Mirrors the Returns tab (current-state: boxes still on site now).`);
  const returnGroups = groupReturns(returnsMonth);
  P(`${nf(returnsMonth.length)} box(es) returned · ${nf(returnUnits)} units · ${returnGroups.length} return(s)${returnsMonth.length ? ` · customers: ${Array.from(new Set(returnsMonth.map((r) => r.customer).filter(Boolean))).join(", ") || "—"}` : ""}.`);
  if (returnsMonth.length) {
    P(`### Returns by day`);
    P(mdTable(["Returned", "Customer", "PO", "Boxes", "Units"],
      returnGroups.map((g) => [shortDay(g.day), g.customer || "—", g.po || "—", nf(g.boxes.length), nf(g.boxes.reduce((s, b) => s + (b.item.current_quantity || 0), 0))]),
      ["l", "l", "l", "r", "r"]));
    P(`### Returned boxes`);
    P(mdTable(["Returned", "Barcode", "Description", "Qty", "Back to", "PO", "Customer", "By"],
      returnsMonth.slice().sort((a, b) => (Date.parse(b.returnedAt || "") || 0) - (Date.parse(a.returnedAt || "") || 0))
        .map((r) => [fmtTime(r.returnedAt), r.item.qr, r.item.description, nf(r.item.current_quantity), r.returnLocation || "—", r.po || "—", r.customer || "—", r.returnedBy || "—"]),
      ["l", "l", "l", "r", "l", "l", "l", "l"]));
  }
  P();

  // ── 8. Shipping (Bills of Lading) ───────────────────────────────────────────
  P(`## 8. Shipping — Bills of Lading`);
  // Effective BOL date = the COLLECTION date (receiver's signature), falling back
  // to the stored register Date, then the creation timestamp — mirroring what the
  // BOL prints. Month membership uses that effective date.
  const sigByUrl = new Map(signatures.filter((s) => s.drive_url).map((s) => [s.drive_url, s]));
  const bolPoByQr = new Map<string, string>();
  for (const t of txns) if (t.field === "PO_Number" && t.new_value) bolPoByQr.set(t.qr, t.new_value);
  const bolItemByQr = new Map(items.map((i) => [i.qr, i]));
  const bolPoFor = (qr: string) => bolItemByQr.get(qr)?.po_number || bolPoByQr.get(qr) || "";
  const bolEffDate = (b: IssuedBol) => {
    const s = b.signature_url ? sigByUrl.get(b.signature_url) : undefined;
    return s?.timestamp ? fmtDate(s.timestamp) : (b.date || (b.created_at ? fmtDate(b.created_at) : ""));
  };
  const bolEffKey = (b: IssuedBol) => {
    const s = b.signature_url ? sigByUrl.get(b.signature_url) : undefined;
    return dateKey(s?.timestamp || b.date || b.created_at || "");
  };
  const bolPos = (b: IssuedBol) => Array.from(new Set(
    b.box_qrs.split(",").map((s) => s.trim()).filter(Boolean).map(bolPoFor).filter(Boolean))).join(", ");
  const bolsMonth = bols
    .filter((b) => { const k = bolEffKey(b); return !!k && k >= from && k <= to; })
    .sort((a, b) => a.bol_no.localeCompare(b.bol_no));
  const shipPkgs = bolsMonth.reduce((s, b) => s + b.total_packages, 0);
  const shipUnits = bolsMonth.reduce((s, b) => s + b.total_quantity, 0);
  const shipNeq = bolsMonth.reduce((s, b) => s + b.total_neq_kg, 0);
  const shipCustomers = Array.from(new Set(bolsMonth.map((b) => b.ship_to).filter(Boolean)));
  P(`${nf(bolsMonth.length)} BOL(s) issued · ${nf(shipPkgs)} packages · ${nf(shipUnits)} units · ${shipNeq.toFixed(2)} kg NEQ. Consignees: ${shipCustomers.join(", ") || "—"}.`);
  P(`_Dated by collection (receiver signature), consistent with the printed document._`);
  P(mdTable(["BOL No.", "Collected", "Consignee", "PO", "Driver", "Pkgs", "Units", "NEQ (kg)", "Classes"],
    bolsMonth.map((b) => [b.bol_no, bolEffDate(b), b.ship_to || "—", bolPos(b) || "—", b.driver_name || "—",
      nf(b.total_packages), nf(b.total_quantity), b.total_neq_kg.toFixed(2), b.classes || "—"]),
    ["l", "l", "l", "l", "l", "r", "r", "r", "l"]));
  P();

  // ── 9. Raw materials received ───────────────────────────────────────────────
  P(`## 9. Raw materials received`);
  P(`Raw-material deliveries logged in the period — counted from each box's first label (LABEL_CREATED), summed by day and by item. Reflects boxes still on hand, matching the Received tab.`);
  P(`${nf(recvBoxes)} box(es) received · ${nf(recvUnits)} units · ${recvDays.length} delivery day(s).`);
  if (recvDays.length) {
    P(`### Received by day`);
    P(mdTable(["Day", "Items", "Boxes", "Units"],
      recvDays.map((d) => [shortDay(d.day), nf(d.items), nf(d.boxes), nf(d.quantity)]),
      ["l", "r", "r", "r"]));

    // Consolidate the month's deliveries by description (across all days).
    const recvByItem = new Map<string, { description: string; manufacturer: string; financial_no: string; boxes: number; quantity: number }>();
    for (const d of recvDays) {
      const day = received.byDay.get(d.day);
      if (!day) continue;
      for (const r of day.rows) {
        const g = recvByItem.get(r.description) ?? { description: r.description, manufacturer: r.manufacturer, financial_no: r.financial_no, boxes: 0, quantity: 0 };
        g.boxes += r.boxes; g.quantity += r.quantity;
        if (!g.manufacturer && r.manufacturer) g.manufacturer = r.manufacturer;
        if (!g.financial_no && r.financial_no) g.financial_no = r.financial_no;
        recvByItem.set(r.description, g);
      }
    }
    P(`### Received by item`);
    P(mdTable(["Description", "Manufacturer", "Financial no.", "Boxes", "Units"],
      Array.from(recvByItem.values()).sort((a, b) => b.quantity - a.quantity || a.description.localeCompare(b.description))
        .map((r) => [r.description, r.manufacturer || "—", r.financial_no || "—", nf(r.boxes), nf(r.quantity)]),
      ["l", "l", "l", "r", "r"]));
  }
  P();

  // ── 10. Current inventory snapshot (live) ───────────────────────────────────
  P(`## 10. Current inventory snapshot`);
  P(`_Live "as of now" figures — not bound to the reporting period._`);

  const fg = inventoryMatrix(items, true, SITE_ROOMS);
  const aged = agedFinishedGoods(items);
  const over12 = aged.filter((b) => b.ageDays > 365);
  const over24 = aged.filter((b) => b.ageDays > 730);
  const sumQty = (xs: typeof aged) => xs.reduce((s, b) => s + b.qty, 0);
  P(`### Finished goods on hand — by location`);
  P(`${nf(aged.length)} sellable boxes · ${nf(sumQty(aged))} units. Shelf-age: ${nf(over12.length)} box(es) over 12 months (${nf(sumQty(over12))} units), ${nf(over24.length)} over 24 months — expired, cannot be sold (${nf(sumQty(over24))} units).`);
  P(matrixTable(fg));

  P(`### Raw materials on hand — by location`);
  P(matrixTable(inventoryMatrix(items, false, RAW_MATERIAL_ROOMS, RAW_LOCATION_ALIASES)));

  P(`### Low material alerts`);
  const low = lowStock(items);
  P(mdTable(["Description", "On hand", "Critical", "Location"],
    low.map((l) => [l.description, nf(l.quantity), nf(l.critical), l.location || "—"]),
    ["l", "r", "r", "l"]));

  P(`### Holding bays — parked assemblies`);
  P(`Produced assemblies parked off the floor (end-of-shift leftovers, failed/awaiting retest, staged for destruction) — components consumed but not yet boxed as finished goods. Live contents of both bays; needed to balance.`);
  P(`${nf(held.length)} held item(s) across ${nf(heldBays.size)} bay(s) · ${nf(heldUnits)} units.`);
  if (held.length) {
    const bayList = Array.from(heldBays, ([bay, rows]) => ({ bay, rows })).sort((a, b) => a.bay.localeCompare(b.bay));
    P(mdTable(["Bay", "Items", "Units"],
      bayList.map((b) => [bayLabel(b.bay), nf(b.rows.length), nf(b.rows.reduce((s, h) => s + h.quantity, 0))]),
      ["l", "r", "r"]));
    P(`#### Held items`);
    P(mdTable(["Bay", "Logged", "Line", "Item", "Qty", "Unit", "By", "Notes"],
      held.slice().sort((a, b) => a.holding_qr.localeCompare(b.holding_qr) || (Date.parse(b.timestamp || "") || 0) - (Date.parse(a.timestamp || "") || 0))
        .map((h) => [bayLabel(h.holding_qr), fmtTime(h.timestamp), h.line || "—", h.item, nf(h.quantity), h.unit || "—", h.logged_by || "—", h.notes || "—"]),
      ["l", "l", "l", "l", "r", "l", "l", "l"]));
  }
  P();

  P(`### Reconciliation (explosive pools)`);
  const recon = reconcilePools(items, txns, range);
  const rooms = reconcileRooms(recon);
  const reconFlagged = recon.filter((p) => !p.matches);
  const interventions = recon.reduce((s, p) => s + p.interventions, 0);
  P(`${recon.length} pool(s) reconciled · ${reconFlagged.length} out of balance · ${interventions} manual fix(es) in period.`);
  P(mdTable(["Room", "Pools", "On hand", "In", "Out", "Net", "Flagged", "Manual fixes"],
    rooms.map((r) => [r.room, nf(r.pools), nf(r.actual), nf(r.in_qty), nf(r.out_qty), (r.net > 0 ? "+" : "") + nf(r.net), nf(r.flagged), nf(r.interventions)]),
    ["l", "r", "r", "r", "r", "r", "r", "r"]));
  if (reconFlagged.length) {
    P(`**Pools out of balance:**`);
    P(mdTable(["Pool QR", "Description", "Room", "Actual", "Calc (log)", "Diff"],
      reconFlagged.map((p) => [p.qr, p.description, p.location || "—", nf(p.actual), p.calculated == null ? "—" : nf(p.calculated), (p.diff > 0 ? "+" : "") + nf(p.diff)]),
      ["l", "l", "l", "r", "r", "r"]));
  }
  P();

  // ── 11. End-of-shift reporting ──────────────────────────────────────────────
  P(`## 11. End-of-shift reporting`);
  P(`${nf(eosSum.count)} shift report(s) · ${nf(eosSum.clean)} clean · ${nf(eosSum.flagged)} flagged. ViperDet started on time ${nf(eosSum.viperOnTime)}/${nf(eosSum.count)}. Dead-time days ${nf(eosSum.deadTimeDays)} · QC-issue days ${nf(eosSum.qcDays)} · materials-short days ${nf(eosSum.materialsDays)} · staff-short days ${nf(eosSum.staffMissingDays)}.`);
  P(mdTable(["Date", "ViperDet", "Axxis", "Dead time", "Staff", "QC", "Materials", "Flags", "By"],
    eosMonth.map((r) => [
      shortDay(dateKey(r.date)), r.start_viper || "—", r.start_axxis || "—",
      r.dead_time ? "Yes" : "No",
      r.staff_all_present ? "All present" : `${r.staff_missing_count || "?"} missing`,
      r.qc_issues ? "Yes" : "No", r.materials_shortage ? "Yes" : "No",
      shiftFlags(r).join(" · ") || "clean", r.submitted_by || "—",
    ]),
    ["l", "l", "l", "l", "l", "l", "l", "l", "l"]));
  // Free-text detail for flagged shifts (good for the write-up).
  const withNotes = eosMonth.filter((r) => [r.start_viper_notes, r.start_axxis_notes, r.dead_time_reasons, r.staff_notes, r.qc_notes, r.materials_notes, r.handover_notes, r.other_notes].some((s) => s && s.trim()));
  if (withNotes.length) {
    P(`### Shift notes`);
    for (const r of withNotes) {
      const bits = [
        r.start_viper_notes && `ViperDet: ${r.start_viper_notes}`, r.start_axxis_notes && `Axxis: ${r.start_axxis_notes}`,
        r.dead_time_reasons && `Dead time: ${r.dead_time_reasons}`, r.staff_notes && `Staff: ${r.staff_notes}`,
        r.qc_notes && `QC: ${r.qc_notes}`, r.materials_notes && `Materials: ${r.materials_notes}`,
        r.handover_notes && `Handover: ${r.handover_notes}`, r.other_notes && `Other: ${r.other_notes}`,
      ].filter(Boolean);
      P(`- **${shortDay(dateKey(r.date))}** — ${bits.join(" · ")}`);
    }
  }
  P();
  P(`---`);
  P(`_Generated from the Nairn Det Plant dashboard. Figures mirror the corresponding dashboard tabs for ${label}._`);

  return out.join("\n");
}
