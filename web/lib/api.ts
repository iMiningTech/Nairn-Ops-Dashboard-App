// ─────────────────────────────────────────────────────────────────────────────
// THE DATA CONTRACT — the one boundary that makes the Sheets→AWS migration a
// backend swap, not a rebuild. The UI ONLY ever calls `api.*` and consumes these
// typed shapes. It never knows whether the JSON came from Google Sheets (today)
// or an AWS API (later). Keep this boundary sacred: no fetching/parsing in
// components. All DOMAIN logic (what a pool is, reconciliation) lives in
// lib/pools.ts, computed from these raw-ish feeds — so it's identical in both
// data modes and survives the AWS swap untouched.
//
// Two data modes, chosen by env (NEXT_PUBLIC_DATA_MODE):
//   "appsscript" (prod) — calls the Apps Script Web App (NEXT_PUBLIC_API_BASE =
//      the /exec URL), which returns JSON already in these shapes.
//   "gviz" (dev/zero-backend) — reads the published Sheet tabs as CSV in the
//      browser and maps them to the same shapes. Lets `npm run dev` hit live data
//      with nothing deployed.
// ─────────────────────────────────────────────────────────────────────────────

const API_BASE = (process.env.NEXT_PUBLIC_API_BASE || "").replace(/\/$/, "");
const API_TOKEN = process.env.NEXT_PUBLIC_API_TOKEN || "";
// Apps Script /exec URL for the BOL register (the one write-back). When unset,
// BOL registration is disabled and the UI stays on draft numbers.
const BOL_API = (process.env.NEXT_PUBLIC_BOL_API || "").trim();
const SHEET_ID = process.env.NEXT_PUBLIC_SHEET_ID || "15eiq1d-w5av0JIf1u_x4kPAhUiDU_wJIMd3JgmQOxPM";
const MODE = (process.env.NEXT_PUBLIC_DATA_MODE || (API_BASE ? "appsscript" : "gviz")).toLowerCase();

// ── Contract types (snake_case, decoupled from sheet headers) ────────────────
export type InventoryItem = {
  qr: string;
  description: string;
  type: string;                 // RAW_MATERIAL | FINISHED_GOOD | POOL | NDT_BATCH | …
  current_quantity: number;
  original_quantity: number;
  critical_level: number | null;  // Original_Critical_Level (set for only some items)
  financial_no: string;
  current_location: string;
  current_sub_location: string;
  status: string;               // Active | Sold | Destroyed | Inactive | Print Error
  last_updated_at: string | null;
  last_updated_by: string;
  first_seen_at: string | null;
  destruction_date: string | null;
  // Product attributes (mostly populated for FINISHED_GOOD / RAW_MATERIAL).
  product_type: string;         // e.g. "MS DUAL"
  delay_display: string;        // e.g. "25 / 500 ms"
  length: string;               // e.g. "12.0m"
  weight_kg: number;
  machine: string;              // ViperDet | Axxis | …
  manufacturer: string;
  mfr_part_no: string;          // Mfr_Part_No — splits a shared description into its real variants
  customer: string;
  po_number: string;
  sale_status: string;
  prod_purpose: string;
  prod_date: string | null;
  prod_shift: string;
  qc_person: string;
  packaging_class: string;      // Packaging_Class — DG hazard class (1.1B | 1.4B | 1.4S)
};

export type StockResponse = {
  generated_at: string | null;
  count: number;
  items: InventoryItem[];
};

// One row of the append-only Transaction_Log. Quantity moves are recorded as
// old_value → new_value on rows where field = "Current_Quantity".
export type Transaction = {
  timestamp: string | null;
  qr: string;
  type: string;                 // LABEL_CREATED | LOCATION_CHANGE | QUANTITY_CHANGE | POOL_AUTO_INCREMENT | …
  field: string;                // Current_Quantity | Current_Location | Status | …
  old_value: string;
  new_value: string;
  reason: string;
  user: string;
  source: string;
  notes: string;
  correlation_id: string;
};

export type TransactionResponse = {
  generated_at: string | null;
  count: number;
  items: Transaction[];
};

export type User = {
  name: string;
  pin: string;
  auth_level: string;
  active: string;     // "TRUE" / "FALSE"
  email: string;
};

// Daily production targets — sourced from a NEW "Daily_Targets" tab (date,
// production line, product, specifics, target qty). Absent tab → empty list.
export type DailyTarget = {
  date: string;             // YYYY-MM-DD (normalised)
  production_line: string;  // ViperDet | Axxis
  product: string;          // MS DUAL | QS | …
  specifics: string;        // e.g. "25/500 · 15m"
  quantity: number;
};

// ── External JotForm-backed log sheets (separate spreadsheets) ───────────────
// These live in their own shared Google Sheets, fetched by gid in the browser.
export type Breakdown = {
  at: string;               // raw timestamp string
  line: "ViperDet" | "Axxis";
  duration_min: number;
  station: string;
  nature: string;           // Critical / Minor / Recurring Issue / Never Seen Before
  info: string;
  personnel: string;
};
export type QcCheck = {
  at: string;
  type: string;             // Check_Type (ViperDet) | derived; legacy: "Mid Crimp at Station"
  status: string;           // Pass | Fail | ""
  mid_mm: number | null;
  inhole_mm: number | null;
  outhole_mm: number | null;
  personnel: string;
  line: string;             // Crimp_Log Line (Axxis | ViperDet); "" for legacy
  variant: string;          // Crimp_Log Variant; "" for legacy
  diameter_mm: number | null;      // Axxis crimp diameter (Crimp_Diameter_mm)
  plug_distance_mm: number | null; // Axxis plug distance (Plug_Distance_mm)
};
export type Decon = { at: string; line: string; hmx_spill: boolean; decon_id: string; station: string };

// ── Maintenance / breakdown tickets (new BlastStock ticketing) ───────────────
// Tickets tab = one row per ticket (current state); Ticket_Events = append-only
// audit trail. Replaces the old JotForm breakdown sheets for the Breakdowns tab.
export type Ticket = {
  id: string; line: string; line_detail: string; station: string; title: string; description: string;
  severity: string; status: string;
  created_by: string; created_at: string | null;
  assigned_to: string; assigned_at: string | null;
  closed_by: string; closed_at: string | null; resolution: string;
  parts_count: number; photo_count: number; reopen_count: number;
  last_updated_at: string | null; last_updated_by: string;
};
export type TicketEvent = {
  timestamp: string | null; ticket_id: string; event_type: string; user: string;
  from_value: string; to_value: string; notes: string; photo_url: string;
  part_qr: string; part_description: string; qty_used: number; correlation_id: string;
};

// End-of-shift report (Shift_Reports tab). One row per Date+Shift, append-only.
export type ShiftReport = {
  report_id: string; date: string; shift: string;
  start_viper: string; start_viper_notes: string;
  start_axxis: string; start_axxis_notes: string;
  dead_time: boolean; dead_time_reasons: string;
  staff_all_present: boolean; staff_missing_count: number; staff_missing_reason: string; staff_notes: string;
  qc_issues: boolean; qc_notes: string;
  materials_shortage: boolean; materials_notes: string;
  handover_notes: string; other_notes: string;
  submitted_by: string; submitted_at: string | null;
};

// Reference / cheat-sheet data for the Capabilities tab.
export type ManufacturableLength = { line: string; length_display: string; length_numeric: number; active: boolean };

// One production capability (from Manufacturing_Capabilities — auto-generated
// from historical finished-good boxes). Box weights/dimensions per variant.
export type Capability = {
  line: string; product_type: string; length: string; delay: string; packaging_class: string;
  financial_no: string; mfr_part_no: string; units_per_box: number; box_dimensions: string;
  weight_avg: number; weight_min: number; weight_max: number; boxes_recorded: number;
  first_produced: string; last_produced: string;
};
// Editable Manufacturing_Reference tab: rows grouped by Section.
export type RefRow = { section: string; item: string; value: string; detail: string; colour: string };

// An issued Bill of Lading, from the BOL_Register tab (immutable once written).
export type IssuedBol = {
  bol_no: string; created_at: string; created_by: string; date: string;
  ship_from: string; ship_to: string; truck: string; trailer: string;
  consignor_name: string; driver_name: string;
  total_packages: number; total_quantity: number; total_neq_kg: number;
  include_neq: boolean; classes: string; box_qrs: string; lines_json: string; status: string;
  signature_url: string;   // captured receiver signature (embedded on reprint)
  po: string;              // PO this BOL shipped (sale-draw BOLs); "" for pre-column records
};

// A free-form Bill of Lading made in the standalone BME-BOL-Generator.html (handed
// out company-wide) and recorded to the Manual_BOL_Log ledger. A SEPARATE document
// class from IssuedBol: NOT tied to scanned inventory and never reconciled. Its
// own sequential series BOL-M-YYYY-NNNN. The dashboard shows these read-only
// (reprint / void); they never feed reconciliation or lock any boxes.
export type ManualBol = {
  bol_no: string; logged_at: string; date: string; po: string;
  ship_from: string; ship_to: string; truck: string; trailer: string;
  consignor: string; driver: string;
  total_packages: number; total_quantity: number; total_neq_kg: number;
  include_neq: boolean; classes: string; lines_json: string; status: string;
  consignor_sig: string;   // optional drawn consignor signature, PNG data URL
  placards: string;        // which placard boxes were ticked (what was on the truck); "" for pre-column records
};

// One row of the kitchen-kiosk sign-in register (Visitor_Log). Covers both
// visitors and plant staff; Status flips On-Site → Signed-Out when they tap out.
// Lean: the stored signature is never shipped to the dashboard.
export type Visitor = {
  entry_id: string; type: string; name: string; company: string; purpose: string; host: string;
  sign_in_at: string; sign_out_at: string; status: string; date: string;
};

// An issued Goods Return note, from the Return_Register tab (immutable once
// written). The inbound twin of IssuedBol — the plant is the consignee here.
export type IssuedReturn = {
  rtn_no: string; created_at: string; created_by: string; date: string;
  returned_from: string; returned_to: string; received_into: string;
  carrier: string; received_by: string; truck: string; trailer: string;
  total_packages: number; total_quantity: number; total_neq_kg: number;
  include_neq: boolean; classes: string; box_qrs: string; lines_json: string; reason: string; status: string;
};

// A "not a return" dismissal: a box the Returns tab detected as returned that a
// manager marked as not a real return (e.g. a cancelled pick). Hides that return
// from the list; a later genuine return (newer than return_ts) reappears.
export type ReturnDismissal = {
  qr: string; return_ts: string; dismissed_at: string; dismissed_by: string; reason: string; active: boolean;
};

// One month-end inventory snapshot, from the Inventory_Snapshots manifest. An
// append-only, hash-chained audit record; the frozen per-box detail lives in the
// Detail_Tab (downloaded via api.snapshotCsv).
export type Snapshot = {
  snapshot_id: string; period: string; captured_at: string; captured_by: string;
  reconciled: boolean; trigger: string; scope: string; item_count: number; total_quantity: number;
  class_breakdown: string; detail_tab: string; sha256: string; prev_chain: string; chain: string;
};

// A captured receiver signature, from the Signatures tab. Written automatically
// by the BlastStock scanner app when an operator completes a bulk sale with a
// signature. Looked up by PO_Number when building a BOL. The Drive_URL serves
// the transparent PNG directly (publicly, no auth) for use as an <img> src.
export type Signature = {
  timestamp: string;
  po_number: string;
  receiver_name: string;
  drive_file_id: string;
  drive_url: string;
  operator: string;
  item_count: number;
  role: string;            // "Consignee" | "Consignor" (blank = legacy consignee)
};

// A line item inside an NDT batch (NDT_Batch_Contents tab).
export type BatchContent = {
  timestamp: string | null;
  batch_qr: string;
  line: string;            // Production_Line
  item: string;            // Item_Description
  quantity: number;
  unit: string;            // pieces | meters | …
  entry_type: string;      // QC Sample | Waste | Production | …
  logged_by: string;
  assembly_group: string;
  notes: string;
};

// A held assembly / partial case parked in a holding bay (Holding_Contents tab).
// HOLD-VIPERDET / HOLD-AXXIS live in the NDT Room — e.g. end-of-shift leftovers or
// test-failed assemblies awaiting retest/destruction, so they're off the floor but
// still account for produced components.
export type HoldingContent = {
  timestamp: string | null;
  holding_qr: string;      // HOLD-VIPERDET | HOLD-AXXIS
  line: string;            // Production_Line
  item: string;            // Item_Description
  quantity: number;
  unit: string;            // units | assemblies | …
  logged_by: string;
  notes: string;
  entry_id: string;
};

// ── Apps Script transport (JSON) ─────────────────────────────────────────────
async function getJson<T>(action: string, params: Record<string, string> = {}): Promise<T> {
  const qs = new URLSearchParams({ action, ...params });
  if (API_TOKEN) qs.set("token", API_TOKEN);
  const res = await fetch(`${API_BASE}?${qs.toString()}`, { cache: "no-store" });
  if (!res.ok) throw new Error(`API ${res.status} on ${action}`);
  return res.json();
}

// ── gviz transport (CSV, browser-side) ──────────────────────────────────────
function gvizUrl(tab: string) {
  return `https://docs.google.com/spreadsheets/d/${SHEET_ID}/gviz/tq?tqx=out:csv&sheet=${encodeURIComponent(tab)}`;
}

// Minimal RFC-4180-ish CSV parser (quoted fields, embedded commas, escaped
// quotes, CRLF). Good enough for Google's gviz CSV output.
function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let inQuotes = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (inQuotes) {
      if (c === '"') {
        if (text[i + 1] === '"') { field += '"'; i++; }
        else inQuotes = false;
      } else field += c;
    } else if (c === '"') {
      inQuotes = true;
    } else if (c === ",") {
      row.push(field); field = "";
    } else if (c === "\n") {
      row.push(field); rows.push(row); row = []; field = "";
    } else if (c === "\r") {
      /* skip */
    } else field += c;
  }
  if (field.length || row.length) { row.push(field); rows.push(row); }
  return rows;
}

function csvToObjects(text: string): Record<string, string>[] {
  const rows = parseCsv(text);
  if (!rows.length) return [];
  const headers = rows[0].map((h) => h.trim());
  return rows.slice(1)
    .filter((r) => r.some((c) => c.trim() !== ""))
    .map((r) => Object.fromEntries(headers.map((h, i) => [h, (r[i] ?? "").trim()])));
}

async function gvizTab(tab: string): Promise<Record<string, string>[]> {
  const res = await fetch(gvizUrl(tab), { cache: "no-store" });
  if (!res.ok) throw new Error(`Sheet ${res.status} on ${tab}`);
  return csvToObjects(await res.text());
}

const toNum = (v: unknown) => {
  const n = Number(String(v ?? "").replace(/[, ]/g, ""));
  return isNaN(n) ? 0 : n;
};
const orNull = (v: string) => (v && v.trim() ? v.trim() : null);

// External log spreadsheets (their own files; fetched by gid, browser-side, in
// both data modes — they're separate sources with their own link-sharing).
const EXT = {
  breakdownViper: { id: "1NpWPun3bcZTnjcxw5fWhcbe3Z5LiAxqhrd77dI4lVbg", gid: "911349347" },
  breakdownAxxis: { id: "1jFimYAgEhWPg0Yze8YB5CCurGXTmPK9fDarCH5OasRU", gid: "564198776" },
  qcCrimp:        { id: "1YXtZAyYqxvpKQRITdgqPC7UVpNGM7xcX0MarLq5hjH0", gid: "942289539" },
  deconViper:     { id: "1j-uKuqCYTTIi9eo36QRVcLTiw-Eo7TwdgQ7-O6HDp0c", gid: "664101187" },
} as const;

async function gvizByGid(id: string, gid: string): Promise<Record<string, string>[]> {
  const res = await fetch(`https://docs.google.com/spreadsheets/d/${id}/gviz/tq?tqx=out:csv&gid=${gid}`, { cache: "no-store" });
  if (!res.ok) throw new Error(`External sheet ${res.status}`);
  return csvToObjects(await res.text());
}

function mapBreakdown(r: Record<string, string>, line: "ViperDet" | "Axxis"): Breakdown {
  return {
    at: r["Submission Date"] || r["Date & Time"] || "",
    line,
    duration_min: toNum(r["Duration of breakdown (min)"]),
    station: r["Station"] ?? "",
    nature: r["Nature"] ?? "",
    info: r["Additional Information (optional)"] ?? "",
    personnel: r["Authorized Personnel"] || [r["Full Name - First Name"], r["Full Name - Last Name"]].filter(Boolean).join(" "),
  };
}
// Crimp_Log tab on the BlastStock master sheet (current source).
function mapQcCrimpLog(r: Record<string, string>): QcCheck {
  const n = (k: string) => (r[k]?.trim() ? toNum(r[k]) : null);
  return {
    at: r["Timestamp"] ?? "",
    type: r["Check_Type"]?.trim() || (r["Line"] ? `${r["Line"]} crimp` : ""),
    status: r["Result"] ?? "",
    mid_mm: n("Mid_Crimp_mm"),
    inhole_mm: n("Inhole_Crimp_mm"),
    outhole_mm: n("Outhole_Crimp_mm"),
    personnel: r["Logged_By"] ?? "",
    line: r["Line"] ?? "",
    variant: r["Variant"] ?? "",
    diameter_mm: n("Crimp_Diameter_mm"),
    plug_distance_mm: n("Plug_Distance_mm"),
  };
}
// Legacy JotForm crimp sheet (pre-24 Sep 2026 history).
function mapQc(r: Record<string, string>): QcCheck {
  return {
    at: r["Submission Date"] || r["Date & Time"] || "",
    type: r["Crimp"] ?? "",
    status: r["Status"] ?? "",
    mid_mm: r["Mid Crimp (mm)"]?.trim() ? toNum(r["Mid Crimp (mm)"]) : null,
    inhole_mm: r["Inhole Crimp (mm)"]?.trim() ? toNum(r["Inhole Crimp (mm)"]) : null,
    outhole_mm: r["Outhole Crimp (mm)"]?.trim() ? toNum(r["Outhole Crimp (mm)"]) : null,
    personnel: r["Authorized Personnel"] ?? "",
    line: "", variant: "", diameter_mm: null, plug_distance_mm: null,
  };
}
// Decon_Log tab (current source). One row per station within a decon session,
// keyed by Decon_ID — consumers dedupe by it to count sessions.
function mapDeconLog(r: Record<string, string>): Decon {
  const v = (r["HMX_Spill"] ?? "").trim().toLowerCase();
  return {
    at: r["Timestamp"] ?? "",
    line: r["Line"] ?? "",
    hmx_spill: /^(y|t|1|spill)/.test(v),
    decon_id: r["Decon_ID"] ?? "",
    station: r["Station"] ?? "",
  };
}
// Legacy JotForm decon sheet (pre-24 Sep 2026 history).
function mapDecon(r: Record<string, string>): Decon {
  const hmx = Object.entries(r).some(([k, v]) => k.includes("HMX powder spill") && String(v).trim() !== "");
  return { at: r["Submission Date"] || r["Date & Time"] || "", line: "ViperDet", hmx_spill: hmx, decon_id: "", station: "" };
}

function mapTicket(r: Record<string, string>): Ticket {
  // Station column was added later; tolerate its exact header name (any header
  // containing "station").
  const stationKey = r["Station"] !== undefined ? "Station" : (Object.keys(r).find((k) => /station/i.test(k)) ?? "");
  const station = (stationKey ? r[stationKey] : "") ?? "";
  return {
    id: r["Ticket_ID"] ?? "", line: r["Line"] ?? "", line_detail: r["Line_Detail"] ?? "", station,
    title: r["Title"] ?? "", description: r["Description"] ?? "",
    severity: r["Severity"] ?? "", status: r["Status"] ?? "",
    created_by: r["Created_By"] ?? "", created_at: orNull(r["Created_At"]),
    assigned_to: r["Assigned_To"] ?? "", assigned_at: orNull(r["Assigned_At"]),
    closed_by: r["Closed_By"] ?? "", closed_at: orNull(r["Closed_At"]), resolution: r["Resolution"] ?? "",
    parts_count: toNum(r["Parts_Count"]), photo_count: toNum(r["Photo_Count"]), reopen_count: toNum(r["Reopen_Count"]),
    last_updated_at: orNull(r["Last_Updated_At"]), last_updated_by: r["Last_Updated_By"] ?? "",
  };
}
function mapTicketEvent(r: Record<string, string>): TicketEvent {
  return {
    timestamp: orNull(r["Timestamp"]), ticket_id: r["Ticket_ID"] ?? "", event_type: r["Event_Type"] ?? "",
    user: r["User"] ?? "", from_value: r["From_Value"] ?? "", to_value: r["To_Value"] ?? "",
    notes: r["Notes"] ?? "", photo_url: r["Photo_URL"] ?? "", part_qr: r["Part_QR"] ?? "",
    part_description: r["Part_Description"] ?? "", qty_used: toNum(r["Qty_Used"]), correlation_id: r["Correlation_ID"] ?? "",
  };
}

// Numbers in Manufacturing_Capabilities that Sheets auto-formatted as dates
// (small integers like a box count) come back as "1900-01-23" — recover the
// underlying serial. Plain numeric strings pass straight through.
function capNum(v?: string): number {
  const s = String(v ?? "").trim();
  if (!s) return 0;
  if (/^\d{4}-\d{2}-\d{2}/.test(s)) {
    const t = Date.parse(s.slice(0, 10) + "T00:00:00Z"), base = Date.parse("1899-12-30T00:00:00Z");
    if (!isNaN(t)) return Math.round((t - base) / 86400000);
  }
  const n = parseFloat(s.replace(/[, ]/g, ""));
  return isNaN(n) ? 0 : n;
}
function mapCapability(r: Record<string, string>): Capability {
  // The first column header is merged with a title note, so resolve it by suffix.
  const lineKey = r["Production_Line"] !== undefined ? "Production_Line" : (Object.keys(r).find((k) => k.trim().endsWith("Production_Line")) ?? "Production_Line");
  return {
    line: (r[lineKey] ?? "").trim(), product_type: r["ProductType"] ?? "", length: r["Length"] ?? "",
    delay: r["Delay_Combination"] ?? "", packaging_class: r["Packaging_Class"] ?? "",
    financial_no: r["Financial_No"] ?? "", mfr_part_no: r["Mfr_Part_No"] ?? "",
    units_per_box: capNum(r["Units_Per_Box"]), box_dimensions: r["Box_Dimensions"] ?? "",
    weight_avg: capNum(r["Box_Weight_Kg_Avg"]), weight_min: capNum(r["Box_Weight_Kg_Min"]), weight_max: capNum(r["Box_Weight_Kg_Max"]),
    boxes_recorded: capNum(r["Boxes_Recorded"]),
    first_produced: r["First_Produced"] ?? "", last_produced: r["Last_Produced"] ?? "",
  };
}

function mapShiftReport(r: Record<string, string>): ShiftReport {
  const yn = (v: string | undefined) => /^y/i.test(String(v ?? "").trim());   // "Yes" → true
  return {
    report_id: r["Report_ID"] ?? "", date: r["Date"] ?? "", shift: r["Shift"] ?? "",
    start_viper: r["Start_Status_ViperDet"] ?? "", start_viper_notes: r["Start_Notes_ViperDet"] ?? "",
    start_axxis: r["Start_Status_Axxis"] ?? "", start_axxis_notes: r["Start_Notes_Axxis"] ?? "",
    dead_time: yn(r["Dead_Time"]), dead_time_reasons: r["Dead_Time_Reasons"] ?? "",
    staff_all_present: yn(r["Staff_All_Present"]), staff_missing_count: toNum(r["Staff_Missing_Count"]),
    staff_missing_reason: r["Staff_Missing_Reason"] ?? "", staff_notes: r["Staff_Notes"] ?? "",
    qc_issues: yn(r["QC_Issues"]), qc_notes: r["QC_Notes"] ?? "",
    materials_shortage: yn(r["Materials_Shortage"]), materials_notes: r["Materials_Notes"] ?? "",
    handover_notes: r["Handover_Notes"] ?? "", other_notes: r["Other_Notes"] ?? "",
    submitted_by: r["Submitted_By"] ?? "", submitted_at: orNull(r["Submitted_At"]),
  };
}

function mapInventoryRow(r: Record<string, string>): InventoryItem {
  return {
    qr: r["QR"] ?? "",
    description: r["Description"] ?? "",
    type: r["Type"] || "Unknown",
    current_quantity: toNum(r["Current_Quantity"]),
    original_quantity: toNum(r["Original_Quantity"]),
    critical_level: r["Original_Critical_Level"]?.trim() ? toNum(r["Original_Critical_Level"]) : null,
    financial_no: r["Financial_No"] ?? "",
    current_location: r["Current_Location"] ?? "",
    current_sub_location: r["Current_Sub_Location"] ?? "",
    status: r["Status"] || "Unknown",
    last_updated_at: orNull(r["Last_Updated_At"] ?? ""),
    last_updated_by: r["Last_Updated_By"] ?? "",
    first_seen_at: orNull(r["First_Seen_At"] ?? ""),
    destruction_date: orNull(r["Destruction_Date"] ?? ""),
    product_type: r["ProductType"] ?? "",
    delay_display: r["DelayDisplay"] ?? "",
    length: r["Length_M_String"] ?? "",
    weight_kg: toNum(r["WeightKg"]),
    machine: r["Machine"] ?? "",
    manufacturer: r["Manufacturer"] ?? "",
    mfr_part_no: r["Mfr_Part_No"] ?? "",
    customer: r["Customer"] ?? "",
    po_number: r["PO_Number"] ?? "",
    sale_status: r["Sale_Status"] ?? "",
    prod_purpose: r["ProdPurpose"] ?? "",
    prod_date: orNull(r["ProdDate_Formatted"] ?? ""),
    prod_shift: r["ProdShift"] ?? "",
    qc_person: r["QC_Person"] ?? "",
    packaging_class: (r["Packaging_Class"] ?? "").trim(),
  };
}

function mapUserRow(r: Record<string, string>): User {
  return {
    name: r["Name"] ?? "",
    pin: r["PIN"] ?? "",
    auth_level: r["Auth_Level"] ?? "",
    active: r["Active"] ?? "",
    email: r["Email"] ?? "",
  };
}

function mapTargetRow(r: Record<string, string>): DailyTarget {
  const raw = r["Date"] ?? "";
  const m = raw.match(/(\d{1,2})\/(\d{1,2})\/(\d{4})/);
  return {
    date: m ? `${m[3]}-${m[1].padStart(2, "0")}-${m[2].padStart(2, "0")}` : raw.slice(0, 10),
    production_line: r["Production_Line"] ?? "",
    product: r["Product"] ?? "",
    specifics: r["Specifics"] ?? "",
    quantity: toNum(r["Target_Quantity"] ?? r["Quantity"]),
  };
}

function mapIssuedBol(r: Record<string, string>): IssuedBol {
  return {
    bol_no: r["BOL_No"] ?? "", created_at: r["Created_At"] ?? "", created_by: r["Created_By"] ?? "",
    date: r["Date"] ?? "", ship_from: r["Ship_From"] ?? "", ship_to: r["Ship_To"] ?? "",
    truck: r["Truck"] ?? "", trailer: r["Trailer"] ?? "", consignor_name: r["Consignor_Name"] ?? "",
    driver_name: r["Driver_Name"] ?? "", total_packages: toNum(r["Total_Packages"]),
    total_quantity: toNum(r["Total_Quantity"]), total_neq_kg: toNum(r["Total_NEQ_kg"]),
    include_neq: /true/i.test(r["Include_NEQ"] ?? ""), classes: r["Classes"] ?? "",
    box_qrs: r["Box_QRs"] ?? "", lines_json: r["Lines_JSON"] ?? "", status: r["Status"] ?? "",
    signature_url: r["Signature_URL"] ?? "", po: r["PO"] ?? "",
  };
}

function mapManualBol(r: Record<string, string>): ManualBol {
  return {
    bol_no: r["BOL_No"] ?? "", logged_at: r["Logged_At"] ?? "", date: r["Date"] ?? "", po: r["PO"] ?? "",
    ship_from: r["Ship_From"] ?? "", ship_to: r["Ship_To"] ?? "", truck: r["Truck"] ?? "", trailer: r["Trailer"] ?? "",
    consignor: r["Consignor"] ?? "", driver: r["Driver"] ?? "",
    total_packages: toNum(r["Total_Packages"]), total_quantity: toNum(r["Total_Quantity"]), total_neq_kg: toNum(r["Total_NEQ_kg"]),
    include_neq: /true/i.test(r["Include_NEQ"] ?? ""), classes: r["Classes"] ?? "",
    lines_json: r["Lines_JSON"] ?? "", status: r["Status"] || "Logged", consignor_sig: r["Consignor_Sig"] ?? "",
    placards: r["Placards"] ?? "",
  };
}

function mapVisitorRow(r: Record<string, string>): Visitor {
  return {
    entry_id: r["Entry_ID"] ?? "", type: r["Type"] ?? "", name: r["Name"] ?? "", company: r["Company"] ?? "",
    purpose: r["Purpose"] ?? "", host: r["Host"] ?? "", sign_in_at: r["Sign_In_At"] ?? "",
    sign_out_at: r["Sign_Out_At"] ?? "", status: r["Status"] || "On-Site", date: r["Date"] ?? "",
  };
}

function mapIssuedReturn(r: Record<string, string>): IssuedReturn {
  return {
    rtn_no: r["RTN_No"] ?? "", created_at: r["Created_At"] ?? "", created_by: r["Created_By"] ?? "",
    date: r["Date"] ?? "", returned_from: r["Returned_From"] ?? "", returned_to: r["Returned_To"] ?? "",
    received_into: r["Received_Into"] ?? "", carrier: r["Carrier"] ?? "", received_by: r["Received_By"] ?? "",
    truck: r["Truck"] ?? "", trailer: r["Trailer"] ?? "", total_packages: toNum(r["Total_Packages"]),
    total_quantity: toNum(r["Total_Quantity"]), total_neq_kg: toNum(r["Total_NEQ_kg"]),
    include_neq: /true/i.test(r["Include_NEQ"] ?? ""), classes: r["Classes"] ?? "",
    box_qrs: r["Box_QRs"] ?? "", lines_json: r["Lines_JSON"] ?? "", reason: r["Reason"] ?? "", status: r["Status"] ?? "",
  };
}

function mapDismissal(r: Record<string, string>): ReturnDismissal {
  return {
    qr: r["QR"] ?? "", return_ts: r["Return_Ts"] ?? "", dismissed_at: r["Dismissed_At"] ?? "",
    dismissed_by: r["Dismissed_By"] ?? "", reason: r["Reason"] ?? "", active: /true/i.test(r["Active"] ?? ""),
  };
}

function mapSnapshot(r: Record<string, string>): Snapshot {
  return {
    snapshot_id: r["Snapshot_ID"] ?? "", period: r["Period"] ?? "", captured_at: r["Captured_At"] ?? "",
    captured_by: r["Captured_By"] ?? "", reconciled: /true/i.test(r["Reconciled"] ?? ""), trigger: r["Trigger"] ?? "",
    scope: r["Scope"] ?? "", item_count: toNum(r["Item_Count"]), total_quantity: toNum(r["Total_Quantity"]),
    class_breakdown: r["Class_Breakdown"] ?? "", detail_tab: r["Detail_Tab"] ?? "", sha256: r["SHA256"] ?? "",
    prev_chain: r["Prev_Chain"] ?? "", chain: r["Chain"] ?? "",
  };
}

// Extract a Drive file id from an explicit id field or any Drive URL shape.
function driveFileId(idField: string, urlField: string): string {
  if (idField && idField.trim()) return idField.trim();
  const s = urlField || "";
  const m = s.match(/\/d\/([-\w]+)/) || s.match(/[?&]id=([-\w]+)/) || s.match(/[-\w]{25,}/);
  return m ? (m[1] || m[0]) : "";
}

// A Drive share/URL → embeddable thumbnail URL (falls back to the raw URL).
// File must be shared "anyone with the link" to render.
export function driveThumbUrl(url: string, size = 1000): string {
  const id = driveFileId("", url || "");
  return id ? `https://drive.google.com/thumbnail?id=${id}&sz=w${size}` : (url || "").trim();
}
function mapSignatureRow(r: Record<string, string>): Signature {
  const id = driveFileId(r["Drive_File_ID"] ?? "", r["Drive_URL"] ?? "");
  // Drive's thumbnail endpoint embeds reliably in <img> and prints, unlike
  // uc?export=view (the file must be shared "anyone with link").
  const url = id ? `https://drive.google.com/thumbnail?id=${id}&sz=w1000` : (r["Drive_URL"] ?? "").trim();
  return {
    timestamp: r["Timestamp"] ?? "",
    po_number: r["PO_Number"] ?? "",
    receiver_name: r["Receiver_Name"] ?? "",
    drive_file_id: id,
    drive_url: url,
    operator: r["Operator"] ?? "",
    item_count: toNum(r["Item_Count"]),
    role: (r["Role"] ?? "").trim(),
  };
}

function mapBatchContentRow(r: Record<string, string>): BatchContent {
  return {
    timestamp: orNull(r["Timestamp"] ?? ""),
    batch_qr: r["Batch_QR"] ?? "",
    line: r["Production_Line"] ?? "",
    item: r["Item_Description"] ?? "",
    quantity: toNum(r["Quantity"]),
    unit: r["Unit"] ?? "",
    entry_type: r["Entry_Type"] ?? "",
    logged_by: r["Logged_By"] ?? "",
    assembly_group: r["Assembly_Group_Id"] ?? "",
    notes: r["Notes"] ?? "",
  };
}

function mapHoldingContentRow(r: Record<string, string>): HoldingContent {
  return {
    timestamp: orNull(r["Timestamp"] ?? ""),
    holding_qr: r["Holding_QR"] ?? "",
    line: r["Production_Line"] ?? "",
    item: r["Item_Description"] ?? "",
    quantity: toNum(r["Quantity"]),
    unit: r["Unit"] ?? "",
    logged_by: r["Logged_By"] ?? "",
    notes: r["Notes"] ?? "",
    entry_id: r["Entry_ID"] ?? "",
  };
}

function mapTransactionRow(r: Record<string, string>): Transaction {
  return {
    timestamp: orNull(r["Timestamp"] ?? ""),
    qr: r["QR"] ?? "",
    type: r["Type"] ?? "",
    field: r["Field"] ?? "",
    old_value: r["Old_Value"] ?? "",
    new_value: r["New_Value"] ?? "",
    reason: r["Reason"] ?? "",
    user: r["User"] ?? "",
    source: r["Source"] ?? "",
    notes: r["Notes"] ?? "",
    correlation_id: r["Correlation_ID"] ?? "",
  };
}

// On-demand LIVE reads that bypass the gviz cache by hitting the Apps Script
// /exec directly. Google caches the gviz CSV for minutes, so a just-written
// correction won't show via gviz; these give an immediate, authoritative read
// after a write or a manual refresh. Cheap because they run only on demand.
const LIVE_BASE = API_BASE || BOL_API;
async function liveJson<T>(action: string): Promise<T> {
  const res = await fetch(`${LIVE_BASE}?action=${encodeURIComponent(action)}`, { cache: "no-store" });
  const j = await res.json();
  if (j && (j as { error?: string }).error) throw new Error((j as { error?: string }).error);
  return j as T;
}

// ── Public client — the only thing the UI imports ───────────────────────────
export const api = {
  mode: MODE,
  liveEnabled: !!LIVE_BASE,
  stockOnHandLive(): Promise<StockResponse> { return liveJson<StockResponse>("stockOnHand"); },
  transactionsLive(): Promise<TransactionResponse> { return liveJson<TransactionResponse>("transactions"); },
  async stockOnHand(): Promise<StockResponse> {
    if (MODE === "gviz") {
      const items = (await gvizTab("Inventory_Master")).map(mapInventoryRow);
      return { generated_at: new Date().toISOString(), count: items.length, items };
    }
    return getJson<StockResponse>("stockOnHand");
  },
  async transactions(): Promise<TransactionResponse> {
    if (MODE === "gviz") {
      const items = (await gvizTab("Transaction_Log")).map(mapTransactionRow);
      return { generated_at: new Date().toISOString(), count: items.length, items };
    }
    return getJson<TransactionResponse>("transactions");
  },
  async users(): Promise<{ items: User[] }> {
    if (MODE === "gviz") return { items: (await gvizTab("User_Management")).map(mapUserRow).filter((u) => u.name) };
    return getJson<{ items: User[] }>("users");
  },
  // Daily_Targets is a tab the team still needs to create — tolerate its absence.
  async targets(): Promise<{ items: DailyTarget[] }> {
    try {
      if (MODE === "gviz") return { items: (await gvizTab("Daily_Targets")).map(mapTargetRow).filter((t) => t.date) };
      return await getJson<{ items: DailyTarget[] }>("targets");
    } catch {
      return { items: [] };
    }
  },
  // External log sheets — fetched directly by gid, graceful per-source.
  async breakdowns(): Promise<{ items: Breakdown[] }> {
    const [v, a] = await Promise.all([
      gvizByGid(EXT.breakdownViper.id, EXT.breakdownViper.gid).then((rs) => rs.map((r) => mapBreakdown(r, "ViperDet"))).catch(() => [] as Breakdown[]),
      gvizByGid(EXT.breakdownAxxis.id, EXT.breakdownAxxis.gid).then((rs) => rs.map((r) => mapBreakdown(r, "Axxis"))).catch(() => [] as Breakdown[]),
    ]);
    return { items: [...v, ...a] };
  },
  // Crimp QC: current Crimp_Log tab on the master sheet, with the legacy JotForm
  // rows merged underneath so pre-24-Sep history stays visible. Each source is
  // independently tolerant of failure.
  async qcChecks(): Promise<{ items: QcCheck[] }> {
    const live = await gvizTab("Crimp_Log").then((rs) => rs.map(mapQcCrimpLog).filter((q) => q.at)).catch(() => [] as QcCheck[]);
    const legacy = await gvizByGid(EXT.qcCrimp.id, EXT.qcCrimp.gid).then((rs) => rs.map(mapQc).filter((q) => q.at)).catch(() => [] as QcCheck[]);
    return { items: [...live, ...legacy] };
  },
  // Decontamination: current Decon_Log tab (one row per station, grouped by
  // Decon_ID) + legacy JotForm rows underneath.
  async decon(): Promise<{ items: Decon[] }> {
    const live = await gvizTab("Decon_Log").then((rs) => rs.map(mapDeconLog).filter((d) => d.at)).catch(() => [] as Decon[]);
    const legacy = await gvizByGid(EXT.deconViper.id, EXT.deconViper.gid).then((rs) => rs.map(mapDecon).filter((d) => d.at)).catch(() => [] as Decon[]);
    return { items: [...live, ...legacy] };
  },
  async batchContents(): Promise<{ items: BatchContent[] }> {
    if (MODE === "gviz") return { items: (await gvizTab("NDT_Batch_Contents")).map(mapBatchContentRow).filter((c) => c.batch_qr) };
    return getJson<{ items: BatchContent[] }>("batchContents");
  },
  // Held assemblies / partial cases in the holding bays (Holding_Contents tab).
  // Tolerate the tab's absence.
  async holdingContents(): Promise<{ items: HoldingContent[] }> {
    try {
      if (MODE === "gviz") return { items: (await gvizTab("Holding_Contents")).map(mapHoldingContentRow).filter((h) => h.holding_qr) };
      return await getJson<{ items: HoldingContent[] }>("holdingContents");
    } catch {
      return { items: [] };
    }
  },
  // Maintenance/breakdown tickets (Tickets + Ticket_Events tabs). Tolerate absence.
  async tickets(): Promise<{ items: Ticket[] }> {
    try {
      if (MODE === "gviz") return { items: (await gvizTab("Tickets")).map(mapTicket).filter((t) => t.id) };
      return await getJson<{ items: Ticket[] }>("tickets");
    } catch { return { items: [] }; }
  },
  async ticketEvents(): Promise<{ items: TicketEvent[] }> {
    try {
      if (MODE === "gviz") return { items: (await gvizTab("Ticket_Events")).map(mapTicketEvent).filter((e) => e.ticket_id) };
      return await getJson<{ items: TicketEvent[] }>("ticketEvents");
    } catch { return { items: [] }; }
  },
  async eosReports(): Promise<{ items: ShiftReport[] }> {
    try {
      if (MODE === "gviz") return { items: (await gvizTab("Shift_Reports")).map(mapShiftReport).filter((r) => r.report_id) };
      return await getJson<{ items: ShiftReport[] }>("eosReports");
    } catch { return { items: [] }; }
  },
  async manufacturableLengths(): Promise<{ items: ManufacturableLength[] }> {
    try {
      if (MODE === "gviz") return { items: (await gvizTab("Manufacturable_Lengths")).map((r) => ({
        line: r["Production_Line"] ?? "", length_display: r["Length_Display"] ?? "",
        length_numeric: toNum(r["Length_Numeric"]), active: /true/i.test(r["Active"] ?? ""),
      })).filter((l) => l.line) };
      return await getJson<{ items: ManufacturableLength[] }>("manufacturableLengths");
    } catch { return { items: [] }; }
  },
  // Auto-generated Manufacturing_Capabilities + an optional, hand-edited
  // Manufacturing_Capabilities_Manual tab (for variants not yet produced, e.g.
  // 1.4B — units/dimensions with weights still blank). Manual rows override the
  // auto row for the same variant (line|product|length|delay|class), and add
  // new ones. The manual tab is never overwritten by the rebuild script.
  async manufacturingCapabilities(): Promise<{ items: Capability[] }> {
    try {
      if (MODE === "gviz") {
        const ok = (c: Capability) => c.line === "ViperDet" || c.line === "Axxis";
        const auto = (await gvizTab("Manufacturing_Capabilities")).map(mapCapability).filter(ok);
        let manual: Capability[] = [];
        try { manual = (await gvizTab("Manufacturing_Capabilities_Manual")).map(mapCapability).filter(ok); } catch { /* optional tab */ }
        const key = (c: Capability) => `${c.line}|${c.product_type}|${c.length}|${c.delay}|${c.packaging_class}`;
        const m = new Map<string, Capability>();
        for (const c of auto) m.set(key(c), c);
        for (const c of manual) m.set(key(c), c);   // manual wins
        return { items: Array.from(m.values()) };
      }
      return await getJson<{ items: Capability[] }>("manufacturingCapabilities");
    } catch { return { items: [] }; }
  },
  // Manufacturing_Reference is a tab the team creates — tolerate its absence.
  async manufacturingReference(): Promise<{ items: RefRow[] }> {
    try {
      if (MODE === "gviz") return { items: (await gvizTab("Manufacturing_Reference")).map((r) => ({
        section: r["Section"] ?? "", item: r["Item"] ?? "", value: r["Value"] ?? "",
        detail: r["Detail"] ?? "", colour: r["Colour"] ?? "",
      })).filter((r) => r.section) };
      return await getJson<{ items: RefRow[] }>("manufacturingReference");
    } catch { return { items: [] }; }
  },

  // ── Bill of Lading register (write-back) ───────────────────────────────────
  bolEnabled: !!BOL_API,
  async registerBol(payload: Record<string, unknown>): Promise<{ bol_no: string; created_at: string }> {
    if (!BOL_API) throw new Error("BOL register not configured (set NEXT_PUBLIC_BOL_API).");
    // text/plain avoids a CORS preflight Apps Script can't answer.
    const res = await fetch(BOL_API, { method: "POST", headers: { "Content-Type": "text/plain;charset=utf-8" }, body: JSON.stringify({ action: "createBol", ...payload }) });
    const j = await res.json();
    if (j.error) throw new Error(j.error);
    return j;
  },
  // Void an issued BOL (e.g. a mistaken duplicate). Marks its register row Status
  // 'Void' — the row is kept for audit but drops out of the dashboard and stops
  // locking its boxes. Needs the Apps Script (voidBol action) deployed.
  async voidBol(bolNo: string, by?: string): Promise<{ bol_no: string; status: string }> {
    if (!BOL_API) throw new Error("BOL register not configured (set NEXT_PUBLIC_BOL_API).");
    const res = await fetch(BOL_API, { method: "POST", headers: { "Content-Type": "text/plain;charset=utf-8" }, body: JSON.stringify({ action: "voidBol", bol_no: bolNo, voided_by: by ?? "" }) });
    const j = await res.json();
    if (j.error) throw new Error(j.error);
    return j;
  },
  // Correct an issued BOL's stored totals + line items to the recomputed
  // as-shipped figures (each box's quantity as of the BOL date). Used to fix a BOL
  // built off the old case-template total before it's invoiced.
  async correctBol(bolNo: string, bol: { totalPackages: number; totalQuantity: number; totalNemKg: number; classes: string[]; lines: unknown[] }, by?: string): Promise<{ bol_no: string; total_quantity: number }> {
    if (!BOL_API) throw new Error("BOL register not configured (set NEXT_PUBLIC_BOL_API).");
    const res = await fetch(BOL_API, { method: "POST", headers: { "Content-Type": "text/plain;charset=utf-8" },
      body: JSON.stringify({ action: "correctBol", bol_no: bolNo, corrected_by: by ?? "",
        total_packages: bol.totalPackages, total_quantity: bol.totalQuantity, total_neq_kg: +bol.totalNemKg.toFixed(3),
        classes: bol.classes.join(", "), lines_json: JSON.stringify(bol.lines) }) });
    const j = await res.json();
    if (j.error) throw new Error(j.error);
    return j;
  },
  // Amend the PO number and/or customer on one or more sold boxes (manager
  // correction from the dashboard). Writes to Inventory_Master and appends an
  // audited PO_UPDATE / CUSTOMER_UPDATE transaction per changed field. Empty
  // values are left unchanged. Reprinting a box's BOL then carries the new PO.
  async amendSale(qrs: string[], changes: { po?: string; customer?: string; markSold?: boolean }, user: string): Promise<{ updated: number; txns: number; qrs: string[]; po: string; customer: string }> {
    if (!BOL_API) throw new Error("Sale amendment not configured (set NEXT_PUBLIC_BOL_API).");
    const res = await fetch(BOL_API, { method: "POST", headers: { "Content-Type": "text/plain;charset=utf-8" }, body: JSON.stringify({ action: "amendSale", qrs, po: changes.po ?? "", customer: changes.customer ?? "", mark_sold: !!changes.markSold, user }) });
    const j = await res.json();
    if (j.error) throw new Error(j.error);
    return j;
  },
  // Set the Station on a ticket that has none (or correct it). Writes the Tickets
  // row and appends a STATION_SET Ticket_Event for audit.
  async setTicketStation(ticketId: string, station: string, user: string): Promise<{ updated: number; ticket_id: string; station: string }> {
    if (!BOL_API) throw new Error("Ticket write-back not configured (set NEXT_PUBLIC_BOL_API).");
    const res = await fetch(BOL_API, { method: "POST", headers: { "Content-Type": "text/plain;charset=utf-8" }, body: JSON.stringify({ action: "setTicketStation", ticket_id: ticketId, station, user }) });
    const j = await res.json();
    if (j.error) throw new Error(j.error);
    return j;
  },
  async bols(): Promise<{ items: IssuedBol[] }> {
    try {
      if (MODE === "gviz") return { items: (await gvizTab("BOL_Register")).map(mapIssuedBol).filter((b) => b.bol_no) };
      return await getJson<{ items: IssuedBol[] }>("bols");
    } catch { return { items: [] }; }
  },

  // ── Manual BOL ledger — free-form BOLs from the standalone generator ─────────
  // Read-only in the dashboard. The tab may not exist until the first one is
  // logged from the standalone, so tolerate its absence (empty list).
  async manualBols(): Promise<{ items: ManualBol[] }> {
    try {
      if (MODE === "gviz") return { items: (await gvizTab("Manual_BOL_Log")).map(mapManualBol).filter((b) => b.bol_no) };
      return await getJson<{ items: ManualBol[] }>("manualBols");
    } catch { return { items: [] }; }
  },
  // Void a bad / test ledger entry (row kept, Status → Void). Needs the Apps Script
  // (voidManualBol action) deployed. Does not touch inventory or the real register.
  async voidManualBol(bolNo: string, by?: string): Promise<{ bol_no: string; status: string }> {
    if (!BOL_API) throw new Error("Manual BOL ledger not configured (set NEXT_PUBLIC_BOL_API).");
    const res = await fetch(BOL_API, { method: "POST", headers: { "Content-Type": "text/plain;charset=utf-8" }, body: JSON.stringify({ action: "voidManualBol", bol_no: bolNo, voided_by: by ?? "" }) });
    const j = await res.json();
    if (j.error) throw new Error(j.error);
    return j;
  },

  // ── Visitor / staff kiosk sign-in register (read-only in the dashboard) ─────
  // Prefer a LIVE read (the /exec endpoint) so the "on site now" roll-call is
  // always current — gviz lags minutes, which matters in an emergency. Falls back
  // to gviz, then to empty. The Apps Script returns lean rows (no signatures).
  async visitors(): Promise<{ items: Visitor[] }> {
    try {
      if (LIVE_BASE) {
        const qs = new URLSearchParams({ action: "visitors" });
        if (API_TOKEN) qs.set("token", API_TOKEN);
        const res = await fetch(`${LIVE_BASE}?${qs.toString()}`, { cache: "no-store" });
        const j = await res.json();
        if (!j.error && Array.isArray(j.items)) return { items: j.items as Visitor[] };
      }
      return { items: (await gvizTab("Visitor_Log")).map(mapVisitorRow).filter((v) => v.entry_id) };
    } catch { return { items: [] }; }
  },

  // ── Goods Return register (write-back) — same /exec endpoint as the BOL ─────
  returnEnabled: !!BOL_API,
  async registerReturn(payload: Record<string, unknown>): Promise<{ rtn_no: string; created_at: string }> {
    if (!BOL_API) throw new Error("Return register not configured (set NEXT_PUBLIC_BOL_API).");
    const res = await fetch(BOL_API, { method: "POST", headers: { "Content-Type": "text/plain;charset=utf-8" }, body: JSON.stringify({ action: "createReturn", ...payload }) });
    const j = await res.json();
    if (j.error) throw new Error(j.error);
    return j;
  },
  async returns(): Promise<{ items: IssuedReturn[] }> {
    try {
      if (MODE === "gviz") return { items: (await gvizTab("Return_Register")).map(mapIssuedReturn).filter((b) => b.rtn_no) };
      return await getJson<{ items: IssuedReturn[] }>("returns");
    } catch { return { items: [] }; }
  },

  // ── "Not a return" dismissals (write-back) — same /exec endpoint ───────────
  async returnDismissals(): Promise<{ items: ReturnDismissal[] }> {
    try {
      if (MODE === "gviz") return { items: (await gvizTab("Return_Dismissals")).map(mapDismissal).filter((d) => d.qr && d.active) };
      return await getJson<{ items: ReturnDismissal[] }>("returnDismissals");
    } catch { return { items: [] }; }
  },
  async dismissReturn(items: { qr: string; return_ts: string }[], by: string, reason: string): Promise<{ dismissed: number }> {
    if (!BOL_API) throw new Error("Not configured (set NEXT_PUBLIC_BOL_API).");
    const res = await fetch(BOL_API, { method: "POST", headers: { "Content-Type": "text/plain;charset=utf-8" }, body: JSON.stringify({ action: "dismissReturn", items, by, reason }) });
    const j = await res.json();
    if (j.error) throw new Error(j.error);
    return j;
  },
  async undismissReturn(qrs: string[]): Promise<{ undismissed: number }> {
    if (!BOL_API) throw new Error("Not configured (set NEXT_PUBLIC_BOL_API).");
    const res = await fetch(BOL_API, { method: "POST", headers: { "Content-Type": "text/plain;charset=utf-8" }, body: JSON.stringify({ action: "undismissReturn", qrs }) });
    const j = await res.json();
    if (j.error) throw new Error(j.error);
    return j;
  },

  // ── Month-end inventory snapshots (audit record, write-back) ───────────────
  snapshotEnabled: !!BOL_API,
  async snapshots(): Promise<{ items: Snapshot[] }> {
    try {
      if (MODE === "gviz") return { items: (await gvizTab("Inventory_Snapshots")).map(mapSnapshot).filter((s) => s.snapshot_id) };
      return await getJson<{ items: Snapshot[] }>("snapshots");
    } catch { return { items: [] }; }
  },
  async createSnapshot(payload: { captured_by?: string; period?: string }): Promise<{ snapshot_id: string; period: string; item_count: number; total_quantity: number; sha256: string }> {
    if (!BOL_API) throw new Error("Snapshots not configured (set NEXT_PUBLIC_BOL_API).");
    const res = await fetch(BOL_API, { method: "POST", headers: { "Content-Type": "text/plain;charset=utf-8" }, body: JSON.stringify({ action: "createSnapshot", trigger: "button", ...payload }) });
    const j = await res.json();
    if (j.error) throw new Error(j.error);
    return j;
  },
  // Fetch a snapshot's frozen detail as canonical CSV + the server's SHA-256 of it.
  // Built server-side with the same routine used at capture, so a clean snapshot's
  // recomputed hash equals the stored one.
  async snapshotCsv(tab: string): Promise<{ csv: string; sha256: string }> {
    const base = API_BASE || BOL_API;
    if (!base) throw new Error("Snapshot download needs the live API (set NEXT_PUBLIC_API_BASE).");
    const qs = new URLSearchParams({ action: "snapshotCsv", tab });
    if (API_TOKEN) qs.set("token", API_TOKEN);
    const res = await fetch(`${base}?${qs.toString()}`, { cache: "no-store" });
    const j = await res.json();
    if (j.error) throw new Error(j.error);
    return { csv: j.csv, sha256: j.sha256 };
  },
  // Captured receiver signatures (Signatures tab). Tolerate the tab's absence.
  async signatures(): Promise<{ items: Signature[] }> {
    try {
      if (MODE === "gviz") return { items: (await gvizTab("Signatures")).map(mapSignatureRow).filter((s) => s.po_number) };
      return await getJson<{ items: Signature[] }>("signatures");
    } catch { return { items: [] }; }
  },
};
