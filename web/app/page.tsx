"use client";

import { useEffect, useMemo, useState } from "react";
import Image from "next/image";
import {
  LayoutDashboard, Users, Package, Boxes, Wrench, Scale, RefreshCw, AlertCircle, AlertTriangle,
  CheckCircle2, Search, Download, Factory, ArrowRightLeft, Target, PackageCheck, Flame, ShieldCheck,
  CalendarRange, Wrench as WrenchIcon, ClipboardCheck, Receipt, Clock, X, Hash, LogOut, Trash2, BookOpen, Printer, FileText, UserCheck,
  FileDown, Copy, Check, History,
} from "lucide-react";
import { api, driveThumbUrl, type InventoryItem, type Transaction, type User, type DailyTarget, type QcCheck, type Decon, type BatchContent, type HoldingContent, type ManufacturableLength, type RefRow, type IssuedBol, type Signature, type Ticket, type TicketEvent, type ShiftReport, type Capability, type ReturnDismissal } from "@/lib/api";
import { Card, CardBody, Stat, Badge } from "@/components/ui";
import { ChartCard, BarH, Donut, StackedBar } from "@/components/charts";
import { uniqueSorted, groupSum, maxDate } from "@/lib/data";
import {
  maintenancePools, inRange,
  type DateRange,
} from "@/lib/pools";
import { explosivesBalance, componentDailyLedger, type ClassBalance, type ComponentBalance, type BalanceClass, type DayLedger } from "@/lib/explosivesBalance";
import { capRecon, capDailyTrace, holdingFlows, capKey, HOLDING_STALE_DAYS } from "@/lib/capRecon";
import { indexReceived } from "@/lib/received";
import {
  todaysRecords, productionByDay, printedOn, movedToMagazinesOn,
  lowStock, shiftTimeline, lastT1Destruction, startDeadtimeByDay, monthTotals,
  inventoryMatrix, agedFinishedGoods, productionVariants, financialMatrix, SITE_ROOMS, RAW_MATERIAL_ROOMS, RAW_LOCATION_ALIASES, PROD_FAMILIES,
  type LineRecord, type ShiftInfo, type MatrixResult, type AgedBox, type FinResult,
} from "@/lib/production";
import { operatorStats, inactiveRosterUsers, type OperatorStat } from "@/lib/operators";
import { qcSummary, lastDecon } from "@/lib/logs";
import { ticketRows, ticketMetrics, ticketDetail, fmtHours, OPEN_STATUSES, type TicketRow } from "@/lib/tickets";
import { STATIONS, stationsForLine } from "@/lib/stations";
import { reportForDay, eosInRange, eosSummary, shiftFlags, isCleanShift, eosDay } from "@/lib/eos";
import { saleEvents, salesSummary, offSiteWithoutSale, type SaleEvent, type OffSiteOrphan } from "@/lib/sales";
import { awaitingDestruction, destroyedInRange, wasteInRange, consolidateDestroyed, consolidateDestroyedByType, weighWaste } from "@/lib/destruction";
import { buildMonthlyReport } from "@/lib/report";
import { BolView } from "@/components/bol-view";
import { ReturnsView } from "@/components/returns-view";
import { ManualBolsView } from "@/components/manual-bols-view";
import { VisitorsView } from "@/components/visitors-view";
import { ReceivedView } from "@/components/received-view";
import { SnapshotsView } from "@/components/snapshots-view";
import { TYPE_COLOURS } from "@/lib/colors";
import { fmtTime, fmtDate, fmtNum, todayKey, dayKeyOffset, shortDay, fmtMins, fmtClock, nowMinutesInTz, dateKey } from "@/lib/utils";

const CUSTOMER = "Nairn Det Plant";
const SHIFT_START_HOUR = Number(process.env.NEXT_PUBLIC_SHIFT_START_HOUR) || 6;

const VIEWS = [
  { id: "overview", label: "Overview", icon: LayoutDashboard },
  { id: "monthly", label: "Monthly Report", icon: CalendarRange },
  { id: "report", label: "Monthly Export", icon: FileDown },
  { id: "operators", label: "Operators", icon: Users },
  { id: "breakdowns", label: "Breakdowns", icon: WrenchIcon },
  { id: "finished", label: "Finished Goods", icon: Boxes },
  { id: "rawmaterials", label: "Raw Materials", icon: Package },
  { id: "received", label: "Received", icon: PackageCheck },
  { id: "financial", label: "Financial Lookup", icon: Hash },
  { id: "history", label: "Item History", icon: History },
  { id: "destruction", label: "Destruction & Waste", icon: Trash2 },
  { id: "sales", label: "Sales History", icon: Receipt },
  { id: "bol", label: "Bill of Lading & Returns", icon: FileText },
  { id: "visitors", label: "Visitor Log", icon: UserCheck },
  { id: "stock", label: "Filtered Inventory", icon: Search },
  { id: "recon", label: "Reconciliation", icon: Scale },
  { id: "maint", label: "Maintenance Stores", icon: Wrench },
  { id: "capabilities", label: "Capabilities", icon: BookOpen },
  { id: "snapshots", label: "Snapshots", icon: ShieldCheck },
] as const;
type ViewId = (typeof VIEWS)[number]["id"];

const FAMILY_COLOURS: Record<string, string> = { "MS DUAL": "#f5911e", QS: "#EDC948", TITANIUM: "#D37295", SILVER: "#4E79A7" };
const signed = (n: number) => `${n > 0 ? "+" : ""}${n.toLocaleString("en-GB")}`;

// Role-based access. Two passwords (client-side SHA-256 — not hard security):
//   N@1rn → "all" (every tab) · FG123 → "fg" (Finished Goods tab only).
type Role = "all" | "fg" | null;
const HASH_ALL = "2385eabbf6ba7abaf8db924aef2ee048ec64932a18efd9f1597d611e69ed10e3";
const HASH_FG = "95994036c0699b80bb7907435bc87c37733fbc69853818155051163087c47e19";

// ── Access gate (BME-branded, role-aware) ────────────────────────────────────
function AccessGate({ onUnlock }: { onUnlock: (role: Exclude<Role, null>) => void }) {
  const [pw, setPw] = useState("");
  const [err, setErr] = useState(false);
  const [busy, setBusy] = useState(false);
  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true); setErr(false);
    try {
      const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(pw));
      const hex = [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");
      const role: Role = hex === HASH_ALL ? "all" : hex === HASH_FG ? "fg" : null;
      if (role) {
        try { localStorage.setItem("nairn_role", role); } catch { /* ignore */ }
        onUnlock(role);
      } else { setErr(true); setBusy(false); }
    } catch { setErr(true); setBusy(false); }
  }
  return (
    <div className="flex min-h-screen items-center justify-center bg-white px-4">
      <form onSubmit={submit} className="w-full max-w-sm rounded-2xl border-t-8 border-[#E2231A] bg-white p-8 shadow-2xl">
        <Image src="/bme_logo_v2.png" alt="BME" width={267} height={188} style={{ height: 120, width: "auto" }} className="mx-auto mb-6" priority />
        <div className="text-center text-lg font-semibold text-[#E2231A]">{CUSTOMER} — Inventory</div>
        <div className="mb-5 mt-1 text-center text-sm text-muted">Enter your password to continue.</div>
        <input type="password" autoFocus value={pw} onChange={(e) => { setPw(e.target.value); setErr(false); }}
          placeholder="Password"
          className="w-full rounded-lg border border-border bg-white px-3 py-2 text-sm text-fg outline-none focus:border-[#E2231A]" />
        {err && <div className="mt-2 text-sm text-[#E2231A]">Incorrect password.</div>}
        <button type="submit" disabled={busy || !pw}
          className="mt-4 w-full rounded-lg bg-[#E2231A] px-3 py-2 text-sm font-semibold text-white hover:bg-[#c41e16] disabled:opacity-50">
          {busy ? "Checking…" : "Enter"}
        </button>
        <div className="mt-5 text-center text-xs text-muted">Powered by iMining</div>
      </form>
    </div>
  );
}

export default function Dashboard() {
  const [items, setItems] = useState<InventoryItem[]>([]);
  const [txns, setTxns] = useState<Transaction[]>([]);
  const [users, setUsers] = useState<User[]>([]);
  const [targets, setTargets] = useState<DailyTarget[]>([]);
  const [qc, setQc] = useState<QcCheck[]>([]);
  const [decon, setDecon] = useState<Decon[]>([]);
  const [batchContents, setBatchContents] = useState<BatchContent[]>([]);
  const [lengths, setLengths] = useState<ManufacturableLength[]>([]);
  const [reference, setReference] = useState<RefRow[]>([]);
  const [capabilities, setCapabilities] = useState<Capability[]>([]);
  const [tickets, setTickets] = useState<Ticket[]>([]);
  const [ticketEvents, setTicketEvents] = useState<TicketEvent[]>([]);
  const [eos, setEos] = useState<ShiftReport[]>([]);
  const [generatedAt, setGeneratedAt] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [view, setView] = useState<ViewId>("overview");
  const [role, setRole] = useState<Role>(null);
  const [tv, setTv] = useState(false);
  // Permanent date-range filter (applies to Operators, Breakdowns, Pool, Reconciliation).
  const [lo, setLo] = useState<string>(() => dayKeyOffset(-29));
  const [hi, setHi] = useState<string>(() => todayKey());
  const [preset, setPreset] = useState<string>("30d");
  function applyPreset(p: string) {
    const t = todayKey();
    setPreset(p);
    if (p === "today") { setLo(t); setHi(t); }
    else if (p === "7d") { setLo(dayKeyOffset(-6)); setHi(t); }
    else if (p === "30d") { setLo(dayKeyOffset(-29)); setHi(t); }
    else if (p === "mtd") { setLo(t.slice(0, 7) + "-01"); setHi(t); }
    else if (p === "all") { setLo("2000-01-01"); setHi(t); }
  }
  const range = { from: lo, to: hi };
  const rangeLabel = `${shortDay(lo)}–${shortDay(hi)}`;

  async function load() {
    setLoading(true); setError(null);
    try {
      const [stock, tx, us, tg, qcr, dc, bcs, ml, mr, cap, tk, te, er] = await Promise.all([
        api.stockOnHand(), api.transactions(),
        api.users().catch(() => ({ items: [] as User[] })),
        api.targets().catch(() => ({ items: [] as DailyTarget[] })),
        api.qcChecks().catch(() => ({ items: [] as QcCheck[] })),
        api.decon().catch(() => ({ items: [] as Decon[] })),
        api.batchContents().catch(() => ({ items: [] as BatchContent[] })),
        api.manufacturableLengths().catch(() => ({ items: [] as ManufacturableLength[] })),
        api.manufacturingReference().catch(() => ({ items: [] as RefRow[] })),
        api.manufacturingCapabilities().catch(() => ({ items: [] as Capability[] })),
        api.tickets().catch(() => ({ items: [] as Ticket[] })),
        api.ticketEvents().catch(() => ({ items: [] as TicketEvent[] })),
        api.eosReports().catch(() => ({ items: [] as ShiftReport[] })),
      ]);
      setItems(stock.items || []);
      setTxns(tx.items || []);
      setUsers(us.items || []);
      setTargets(tg.items || []);
      setQc(qcr.items || []);
      setDecon(dc.items || []);
      setBatchContents(bcs.items || []);
      setLengths(ml.items || []);
      setReference(mr.items || []);
      setCapabilities(cap.items || []);
      setTickets(tk.items || []);
      setTicketEvents(te.items || []);
      setEos(er.items || []);
      setGeneratedAt(stock.generated_at);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setLoading(false);
    }
  }
  // Inventory + transactions are already always-live; this is just a clear alias
  // for the post-write / manual-refresh callers.
  function reloadLive() { return load(); }

  useEffect(() => { load(); /* eslint-disable-next-line */ }, []);
  useEffect(() => {
    if (typeof window === "undefined") return;
    const p = new URLSearchParams(window.location.search);
    if (p.has("tv")) setTv(true);
    try {
      const r = localStorage.getItem("nairn_role");
      if (r === "all" || r === "fg") { setRole(r); if (r === "fg") setView("finished"); }
    } catch { /* ignore */ }
  }, []);
  function logout() {
    try { localStorage.removeItem("nairn_role"); } catch { /* ignore */ }
    setRole(null); setView("overview");
  }
  useEffect(() => {
    const id = setInterval(load, 60_000);
    return () => clearInterval(id);
    // eslint-disable-next-line
  }, []);

  const lastUpdated = useMemo(() => maxDate(items.map((i) => i.last_updated_at)) || generatedAt, [items, generatedAt]);
  const headerTitle = VIEWS.find((v) => v.id === view)?.label ?? "Overview";
  // Finished-goods-only role sees just that tab + the Capabilities cheat sheet.
  const navViews = role === "fg" ? VIEWS.filter((v) => v.id === "finished" || v.id === "capabilities") : VIEWS;

  if (!role) return <AccessGate onUnlock={(r) => { setRole(r); if (r === "fg") setView("finished"); }} />;

  return (
    <div className={`app-shell flex h-screen overflow-hidden ${tv ? "tv-mode" : ""}`}>
      {!tv && (
        <aside className="hidden w-60 shrink-0 flex-col bg-sidebar text-sidebarfg md:flex">
          <div className="flex h-16 items-center px-5">
            <Image src="/imining_white.png" alt="iMining" width={220} height={52} style={{ height: 46, width: "auto" }} />
          </div>
          <nav className="px-3">
            {navViews.map(({ id, label, icon: Icon }) => (
              <button key={id} onClick={() => { if (id === "monthly") { setLo(hi); setPreset("custom"); } setView(id); }}
                className={`mb-1 flex w-full items-center gap-3 rounded-xl px-3 py-2 text-sm ${view === id ? "bg-accent font-medium text-white" : "text-sidebarfg/80 hover:bg-white/10"}`}>
                <Icon size={18} /> {label}
              </button>
            ))}
          </nav>
          {role !== "fg" && (
          <div className="mt-4 border-t border-white/10 px-4 py-4">
            <div className="mb-2 text-xs font-semibold uppercase tracking-wide text-sidebarfg/60">Date range</div>
            <div className="mb-2 grid grid-cols-4 gap-1">
              {([["7d", "7d"], ["30d", "30d"], ["MTD", "mtd"], ["All", "all"]] as const).map(([label, p]) => (
                <button key={p} onClick={() => applyPreset(p)}
                  className={`rounded-lg border py-1 text-center text-xs ${preset === p ? "border-accent bg-accent font-semibold text-white" : "border-white/15 bg-white/5 hover:bg-white/15"}`}>{label}</button>
              ))}
            </div>
            <div className="flex flex-col gap-2">
              <input type="date" value={lo} max={view === "monthly" ? undefined : hi}
                onChange={(e) => { const v = e.target.value; setLo(v); if (view === "monthly") setHi(v); setPreset("custom"); }}
                className="rounded-lg border border-white/15 bg-white/5 px-2 py-1 text-sm text-sidebarfg outline-none" />
              <input type="date" value={hi} min={view === "monthly" ? undefined : lo} max={todayKey()}
                onChange={(e) => { const v = e.target.value; setHi(v); if (view === "monthly") setLo(v); setPreset("custom"); }}
                className="rounded-lg border border-white/15 bg-white/5 px-2 py-1 text-sm text-sidebarfg outline-none" />
            </div>
            <div className="mt-2 text-[11px] leading-snug text-sidebarfg/50">
              {view === "monthly"
                ? "Pick any day — the Monthly Report shows that whole month. Both pickers stay in sync."
                : "Applies to Operators, Breakdowns, Item History, Pool & Reconciliation. The Overview is always live (today)."}
            </div>
          </div>
          )}
          <div className="mt-auto px-4 py-4 text-xs text-sidebarfg/50">
            Data: {api.mode === "gviz" ? "Google Sheet (live CSV)" : "Apps Script API"}
          </div>
        </aside>
      )}

      <div className="flex min-w-0 flex-1 flex-col">
        <header className="flex h-16 items-center justify-between border-b border-border bg-surface px-6">
          <div className="flex items-center gap-3">
            <Image src="/bme_logo_v2.png" alt="BME" width={267} height={188} style={{ height: tv ? 88 : 72, width: "auto" }} priority />
            <span className={`font-semibold text-fg ${tv ? "text-2xl" : "text-lg"}`}>{CUSTOMER} — {headerTitle}</span>
          </div>
          <div className="flex items-center gap-3">
            <span className="text-xs text-muted">Updated {fmtTime(lastUpdated)} · auto every 60s</span>
            {!tv && (
              <button onClick={() => reloadLive()} className="flex items-center gap-1 rounded-xl border border-border px-3 py-1.5 text-sm hover:bg-bg">
                <RefreshCw size={15} className={loading ? "animate-spin" : ""} /> Refresh
              </button>
            )}
            {!tv && (
              <button onClick={logout} className="flex items-center gap-1 rounded-xl border border-border px-3 py-1.5 text-sm hover:bg-bg">
                <LogOut size={15} /> Log out
              </button>
            )}
          </div>
        </header>

        <main className="flex-1 overflow-auto p-6">
          {error && (
            <Card><CardBody><div className="flex items-center gap-2 text-danger"><AlertCircle size={18} /> Failed to load data: {error}</div></CardBody></Card>
          )}
          {loading && !items.length ? (
            <div className="text-sm text-muted">Loading…</div>
          ) : (
            <div className="space-y-6">
              {view === "overview" && <OverviewView items={items} txns={txns} targets={targets} tickets={tickets} events={ticketEvents} qc={qc} decon={decon} eos={eos} tv={tv} />}
              {view === "monthly" && <MonthlyView items={items} txns={txns} targets={targets} tickets={tickets} events={ticketEvents} qc={qc} eos={eos} month={hi.slice(0, 7)} />}
              {view === "report" && <MonthlyExportView items={items} txns={txns} users={users} targets={targets} qc={qc} decon={decon} contents={batchContents} tickets={tickets} events={ticketEvents} eos={eos} defaultMonth={hi.slice(0, 7)} generatedAt={lastUpdated} />}
              {view === "operators" && <OperatorsView txns={txns} users={users} range={range} rangeLabel={rangeLabel} />}
              {view === "breakdowns" && <BreakdownsView tickets={tickets} events={ticketEvents} range={range} rangeLabel={rangeLabel} onSaved={reloadLive} />}
              {view === "finished" && <FinishedGoodsView items={items} customer={role === "fg"} />}
              {view === "rawmaterials" && <RawMaterialsView items={items} />}
              {view === "received" && <ReceivedView items={items} txns={txns} />}
              {view === "financial" && <FinancialLookupView items={items} />}
              {view === "history" && <ItemHistoryView items={items} txns={txns} range={range} rangeLabel={rangeLabel} />}
              {view === "destruction" && <DestructionView items={items} txns={txns} contents={batchContents} range={range} rangeLabel={rangeLabel} />}
              {view === "sales" && <SalesHistoryView items={items} txns={txns} range={range} rangeLabel={rangeLabel} onSaved={reloadLive} onNavigate={setView} />}
              {view === "bol" && <><BolView items={items} txns={txns} /><ReturnsView items={items} txns={txns} /><ManualBolsView /></>}
              {view === "visitors" && <VisitorsView />}
              {view === "stock" && <StockView items={items} tv={tv} />}
              {view === "recon" && <ReconView items={items} txns={txns} contents={batchContents} range={range} rangeLabel={rangeLabel} />}
              {view === "maint" && <MaintenanceView items={items} />}
              {view === "capabilities" && <CapabilitiesView items={items} lengths={lengths} reference={reference} capabilities={capabilities} />}
              {view === "snapshots" && <SnapshotsView />}
            </div>
          )}
        </main>
      </div>
    </div>
  );
}

// ── Generic table ────────────────────────────────────────────────────────────
type Col = { key: string; label: string; num?: boolean; fmt?: (v: unknown, row: Record<string, unknown>) => string };
function Grid({ cols, rows, tone, maxH = "28rem", onRowClick, activeRow }: {
  cols: Col[]; rows: Record<string, unknown>[]; tone?: (r: Record<string, unknown>) => "bad" | "warn" | undefined; maxH?: string;
  onRowClick?: (r: Record<string, unknown>) => void; activeRow?: (r: Record<string, unknown>) => boolean;
}) {
  return (
    <div className="overflow-auto rounded-xl border border-border" style={{ maxHeight: maxH }}>
      <table className="w-full text-sm">
        <thead className="sticky top-0 bg-bg text-left text-xs uppercase tracking-wide text-muted">
          <tr>{cols.map((c) => <th key={c.key} className={`px-3 py-2 font-medium ${c.num ? "text-right" : ""}`}>{c.label}</th>)}</tr>
        </thead>
        <tbody>
          {rows.length === 0 ? (
            <tr><td colSpan={cols.length} className="px-3 py-6 text-center text-muted">No records.</td></tr>
          ) : rows.map((r, i) => {
            const t = tone?.(r);
            const active = activeRow?.(r);
            const cls = active ? "bg-accent/10" : t === "bad" ? "bg-danger/10 text-danger" : t === "warn" ? "bg-warn/10" : "hover:bg-bg/60";
            return (
              <tr key={i} onClick={onRowClick ? () => onRowClick(r) : undefined}
                className={`border-t border-border ${cls} ${onRowClick ? "cursor-pointer" : ""}`}>
                {cols.map((c) => (
                  <td key={c.key} className={`px-3 py-2 ${c.num ? "text-right tabular-nums" : ""}`}>
                    {c.fmt ? c.fmt(r[c.key], r) : String(r[c.key] ?? "—")}
                  </td>
                ))}
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

function csvDownload(name: string, cols: Col[], rows: Record<string, unknown>[]) {
  const header = cols.map((c) => `"${c.label}"`).join(",");
  const body = rows.map((r) => cols.map((c) => `"${String(r[c.key] ?? "").replace(/"/g, '""')}"`).join(",")).join("\n");
  const blob = new Blob([`${header}\n${body}`], { type: "text/csv" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url; a.download = name; a.click();
  URL.revokeObjectURL(url);
}

const fmtQty = (v: unknown) => fmtNum(Number(v) || 0);
const fmtTs = (v: unknown) => fmtTime(v as string);

// ── Today's production card (ViperDet / Axxis) — incl. today's target ────────
function TodayCard({ rec, target, accent }: { rec: LineRecord; target: number; accent: string }) {
  const pct = target > 0 ? Math.round((rec.quantity / target) * 100) : null;
  const met = pct != null && pct >= 100;
  return (
    <Card className="border-t-4">
      <CardBody>
        <div className="flex items-center gap-2">
          <Factory size={16} style={{ color: accent }} />
          <span className="font-semibold text-fg">Today — {rec.line}</span>
        </div>
        <div className="mt-2 flex items-end justify-between">
          <div>
            <div className="text-xs text-muted">Quantity{target > 0 ? <span> / {fmtNum(target)} target</span> : ""}</div>
            <div className="text-3xl font-semibold tracking-tight text-fg">
              {fmtNum(rec.quantity)}
              {pct != null && <span className={`ml-2 text-base font-medium ${met ? "text-ok" : "text-warn"}`}>{pct}%</span>}
            </div>
          </div>
          <div className="text-right text-sm">
            <div className="text-muted">Boxes <span className="font-semibold text-fg">{rec.boxes}</span></div>
            <div className="text-muted">Per part <span className="font-semibold text-fg">{rec.perPartSecs != null ? `${rec.perPartSecs}s` : "—"}</span></div>
            <div className="text-muted">Window <span className="font-semibold text-fg">{rec.windowMins != null ? `${rec.windowMins}m` : "—"}</span></div>
          </div>
        </div>
        {target > 0
          ? <div className="mt-3 h-1.5 w-full rounded-full bg-border">
              <div className="h-1.5 rounded-full" style={{ width: `${Math.min(100, pct || 0)}%`, background: met ? "#16a34a" : accent }} />
            </div>
          : <div className="mt-3 text-xs text-muted">No target set for today.</div>}
      </CardBody>
    </Card>
  );
}

// ── Shift start & deadtime banner ────────────────────────────────────────────
function ShiftDeadtimeCard({ shift, tv }: { shift: ShiftInfo; tv: boolean }) {
  // Severity from the start deadtime (machine-start lag): >60m red, >30m amber.
  const sev = (m: number) => (m > 60 ? "danger" : m > 30 ? "warn" : "ok");
  const tone = shift.count === 0 && shift.ongoingMin != null ? sev(shift.ongoingMin) : sev(shift.startDeadtimeMin);
  const border = tone === "danger" ? "border-t-danger" : tone === "warn" ? "border-t-warn" : "border-t-ok";
  const valCls = tone === "danger" ? "text-danger" : tone === "warn" ? "text-warn" : "text-ok";
  const big = tv ? "text-4xl" : "text-3xl";

  const Cell = ({ label, value, hint, cls = "text-fg" }: { label: string; value: string; hint?: string; cls?: string }) => (
    <div className="text-center">
      <div className="text-xs uppercase tracking-wide text-muted">{label}</div>
      <div className={`mt-1 font-semibold tracking-tight ${big} ${cls}`}>{value}</div>
      {hint && <div className="mt-0.5 text-xs text-muted">{hint}</div>}
    </div>
  );

  return (
    <Card className={`border-t-4 ${border}`}>
      <CardBody>
        <div className="mb-3 flex items-center gap-2">
          <Flame size={tv ? 22 : 18} className={valCls} />
          <span className={`font-semibold text-fg ${tv ? "text-xl" : ""}`}>Shift start &amp; deadtime — today</span>
          <span className="text-xs text-muted">shift starts {fmtClock(shift.shiftStartMin)}</span>
        </div>
        {shift.count === 0 ? (
          <div className="grid grid-cols-2 gap-4">
            <Cell label="First production sticker" value="— none yet —" />
            <Cell label="Deadtime since shift start" value={shift.ongoingMin != null ? fmtMins(shift.ongoingMin) : "—"} cls={valCls} hint={shift.ongoingMin != null ? "machine not started" : "before shift start"} />
          </div>
        ) : (
          <div className="grid grid-cols-3 gap-4">
            <Cell label="First sticker" value={fmtClock(shift.firstStickerMin!)} hint={`shift start ${fmtClock(shift.shiftStartMin)}`} />
            <Cell label="Start deadtime" value={fmtMins(shift.startDeadtimeMin)} cls={valCls} hint="time to first part" />
            <Cell label="Longest idle gap" value={fmtMins(shift.longestGapMin)} cls={shift.longestGapMin > 60 ? "text-warn" : "text-fg"} hint={shift.longestGapAtMin != null ? `from ${fmtClock(shift.longestGapAtMin)}` : "between stickers"} />
          </div>
        )}
      </CardBody>
    </Card>
  );
}

// ── OVERVIEW ─────────────────────────────────────────────────────────────────
// A single end-of-shift report rendered as a card (or a "not submitted" prompt).
function EosReportCard({ report, title }: { report: ShiftReport | null; title: string }) {
  if (!report) return (
    <Card className="border-t-4 border-t-warn"><CardBody>
      <div className="flex items-center gap-2 text-sm font-semibold text-warn"><AlertTriangle size={18} /> {title}</div>
      <div className="mt-1 text-sm text-muted">No end-of-shift report submitted yet.</div>
    </CardBody></Card>
  );
  const flags = shiftFlags(report);
  const clean = flags.length === 0;
  const Row = ({ label, value, bad }: { label: string; value: string; bad?: boolean }) => (
    <div className="flex justify-between gap-3 border-t border-border py-1.5 text-sm">
      <span className="text-muted">{label}</span>
      <span className={`text-right font-medium ${bad ? "text-danger" : "text-fg"}`}>{value}</span>
    </div>
  );
  const notes: [string, string][] = [
    ["ViperDet note", report.start_viper_notes], ["Axxis note", report.start_axxis_notes],
    ["Dead time", report.dead_time_reasons], ["Staff", report.staff_notes],
    ["QC", report.qc_notes], ["Materials", report.materials_notes],
    ["Handover", report.handover_notes], ["Other", report.other_notes],
  ];
  const shownNotes = notes.filter(([, v]) => v && v.trim());
  return (
    <Card className={`border-t-4 ${clean ? "border-t-ok" : "border-t-warn"}`}><CardBody>
      <div className="mb-1 flex items-center justify-between">
        <div className="text-sm font-semibold text-fg">{title}</div>
        <Badge tone={clean ? "ok" : "warn"}>{clean ? "Clean shift" : `${flags.length} flag(s)`}</Badge>
      </div>
      <div className="grid gap-x-8 md:grid-cols-2">
        <div>
          <Row label="ViperDet start" value={report.start_viper || "—"} bad={!!report.start_viper && report.start_viper !== "On Time"} />
          <Row label="Axxis start" value={report.start_axxis || "—"} bad={!!report.start_axxis && report.start_axxis !== "On Time" && report.start_axxis !== "No Production"} />
          <Row label="Dead time" value={report.dead_time ? "Yes" : "No"} bad={report.dead_time} />
          <Row label="Staff" value={report.staff_all_present ? "All present" : `${report.staff_missing_count || "?"} missing · ${report.staff_missing_reason || "—"}`} bad={!report.staff_all_present} />
        </div>
        <div>
          <Row label="QC issues" value={report.qc_issues ? "Yes" : "No"} bad={report.qc_issues} />
          <Row label="Materials shortage" value={report.materials_shortage ? "Yes" : "No"} bad={report.materials_shortage} />
          <Row label="Submitted by" value={report.submitted_by || "—"} />
          <Row label="Submitted" value={fmtTime(report.submitted_at)} />
        </div>
      </div>
      {shownNotes.length > 0 && (
        <div className="mt-3 space-y-1 border-t border-border pt-2 text-xs text-muted">
          {shownNotes.map(([k, v]) => <div key={k}><b className="text-fg">{k}:</b> {v}</div>)}
        </div>
      )}
    </CardBody></Card>
  );
}

function OverviewView({ items, txns, targets, tickets, events, qc, decon, eos, tv }:
  { items: InventoryItem[]; txns: Transaction[]; targets: DailyTarget[]; tickets: Ticket[]; events: TicketEvent[]; qc: QcCheck[]; decon: Decon[]; eos: ShiftReport[]; tv: boolean }) {
  const today = todayKey();
  const tomorrow = dayKeyOffset(1);
  const month = today.slice(0, 7);

  const viper = useMemo(() => todaysRecords(items, txns, "ViperDet"), [items, txns]);
  const axxis = useMemo(() => todaysRecords(items, txns, "Axxis"), [items, txns]);
  const shift = useMemo(() => shiftTimeline(items, txns, SHIFT_START_HOUR, nowMinutesInTz()), [items, txns]);
  const t1 = useMemo(() => lastT1Destruction(txns), [txns]);
  const tkt = useMemo(() => ticketMetrics(tickets, events, `${month}-01`, `${month}-31`), [tickets, events, month]);
  const lastTkt = useMemo(() => ticketRows(tickets, events)[0] || null, [tickets, events]);
  const qcSum = useMemo(() => qcSummary(qc, today, month), [qc, today, month]);
  const dcn = useMemo(() => lastDecon(decon), [decon]);
  const { rows: perDay, best } = useMemo(() => productionByDay(items, month), [items, month]);
  const printed = useMemo(() => printedOn(items, today), [items, today]);
  const moved = useMemo(() => movedToMagazinesOn(items, txns, today), [items, txns, today]);
  const low = useMemo(() => lowStock(items), [items]);
  const todayEos = useMemo(() => reportForDay(eos, today, "Day"), [eos, today]);

  const printedTotal = printed.reduce((s, p) => s + p.quantity, 0);
  const reconcileDiff = printedTotal - moved.total;

  const todayTargets = targets.filter((t) => t.date === today);
  const tomoTargets = targets.filter((t) => t.date === tomorrow);
  const lineTarget = (re: RegExp) => todayTargets.filter((t) => re.test(t.production_line)).reduce((s, t) => s + t.quantity, 0);
  const viperTarget = lineTarget(/viper/i);
  const axxisTarget = lineTarget(/axxis/i);

  // Target-days met this month (gauge).
  const targetByDay = new Map<string, number>();
  for (const t of targets) if (t.date.startsWith(month)) targetByDay.set(t.date, (targetByDay.get(t.date) || 0) + t.quantity);
  const prodByDay = new Map(perDay.map((r) => [r.day, PROD_FAMILIES.reduce((s, f) => s + (Number((r as unknown as Record<string, number>)[f]) || 0), 0)]));
  const targetDays = [...targetByDay.keys()];
  const metDays = targetDays.filter((d) => (prodByDay.get(d) || 0) >= (targetByDay.get(d) || 0)).length;

  return (
    <>
      {/* Shift deadtime (motivator) + tomorrow's targets side by side */}
      <div className="grid grid-cols-1 gap-4 xl:grid-cols-3">
        <div className="xl:col-span-2"><ShiftDeadtimeCard shift={shift} tv={tv} /></div>
        <Card><CardBody>
          <div className="mb-3 text-sm font-semibold text-fg">Tomorrow&apos;s targets · {shortDay(tomorrow)}</div>
          <TargetTable rows={tomoTargets} />
        </CardBody></Card>
      </div>

      {/* End-of-shift report — today */}
      <EosReportCard report={todayEos} title={`End-of-shift report — today · ${shortDay(today)}`} />

      {/* Today's production + target gauge */}
      <div className={`grid gap-4 ${tv ? "grid-cols-3" : "grid-cols-1 md:grid-cols-3"}`}>
        <TodayCard rec={viper} target={viperTarget} accent="#f5911e" />
        <TodayCard rec={axxis} target={axxisTarget} accent="#4E79A7" />
        <Card><CardBody>
          <div className="flex items-center gap-2"><Target size={16} className="text-accent" /><span className="font-semibold text-fg">Targets met this month</span></div>
          {targetDays.length ? (
            <div className="mt-2 flex items-end justify-between">
              <div className="text-3xl font-semibold text-fg">{metDays}<span className="text-lg text-muted"> / {targetDays.length}</span></div>
              <div className="text-right text-sm text-muted">days at or above target<br />best day: <span className="font-semibold text-fg">{best.day ? `${shortDay(best.day)} · ${fmtNum(best.total)}` : "—"}</span></div>
            </div>
          ) : (
            <div className="mt-2 text-sm text-muted">No targets yet. Create a <span className="font-mono text-fg">Daily_Targets</span> tab to light this up. Best day so far: <span className="font-semibold text-fg">{best.day ? `${shortDay(best.day)} · ${fmtNum(best.total)}` : "—"}</span></div>
          )}
        </CardBody></Card>
      </div>

      {/* Printed vs moved-to-magazine reconciliation */}
      <div className="grid grid-cols-1 gap-6 xl:grid-cols-2">
        <Card><CardBody>
          <div className="mb-3 flex items-center gap-2"><PackageCheck size={16} className="text-accent" /><span className="text-sm font-semibold text-fg">Printed stickers — today</span></div>
          <Grid maxH="18rem"
            cols={[{ key: "product", label: "Product" }, { key: "delay", label: "Delay" }, { key: "length", label: "Length" }, { key: "quantity", label: "Qty", num: true, fmt: fmtQty }]}
            rows={printed as unknown as Record<string, unknown>[]} />
        </CardBody></Card>
        <Card><CardBody>
          <div className="mb-3 flex items-center gap-2"><ArrowRightLeft size={16} className="text-accent" /><span className="text-sm font-semibold text-fg">Production reconciliation — today</span></div>
          <div className="grid grid-cols-3 gap-3 text-center">
            <div className="rounded-xl border border-border p-3"><div className="text-xs text-muted">Printed</div><div className="text-2xl font-semibold text-fg">{fmtNum(printedTotal)}</div></div>
            <div className="rounded-xl border border-border p-3"><div className="text-xs text-muted">Into magazines</div><div className="text-2xl font-semibold text-fg">{fmtNum(moved.total)}</div></div>
            <div className={`rounded-xl border p-3 ${reconcileDiff !== 0 ? "border-danger bg-danger/10" : "border-ok bg-ok/10"}`}>
              <div className="text-xs text-muted">To reconcile</div>
              <div className={`text-2xl font-semibold ${reconcileDiff !== 0 ? "text-danger" : "text-ok"}`}>{signed(reconcileDiff)}</div>
            </div>
          </div>
          <div className="mt-3 text-xs text-muted">Printed today minus quantity moved into Magazine M1/M2 today. A non-zero figure is stock printed but not yet stored.</div>
        </CardBody></Card>
      </div>

      {/* Low material alerts (left) + 2×2 facility tiles (right) */}
      <div className="grid grid-cols-1 gap-4 xl:grid-cols-2">
        <Card className={low.length ? "border-t-4 border-t-danger" : ""}><CardBody>
          <div className="mb-3 flex items-center gap-2"><AlertTriangle size={16} className={low.length ? "text-danger" : "text-muted"} /><span className="text-sm font-semibold text-fg">Low material alerts</span></div>
          <Grid maxH="16rem"
            cols={[{ key: "description", label: "Material" }, { key: "quantity", label: "Stock", num: true, fmt: fmtQty }, { key: "critical", label: "Critical", num: true, fmt: fmtQty }]}
            rows={low as unknown as Record<string, unknown>[]} tone={() => "bad"} />
          <div className="mt-2 text-xs text-muted">Items below their critical level ({low.length}). Populate Original_Critical_Level on more materials to broaden this.</div>
        </CardBody></Card>

        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          <Card><CardBody>
            <div className="flex items-center gap-2"><ClipboardCheck size={16} className="text-accent" /><span className="text-sm font-semibold text-fg">QC crimp checks</span></div>
            {qc.length ? (
              <>
                <div className="mt-2 flex items-end gap-2">
                  <span className="text-2xl font-semibold text-fg">{qcSum.todayRate != null ? `${Math.round(qcSum.todayRate * 100)}%` : "—"}</span>
                  <span className="mb-1 text-xs text-muted">pass today ({qcSum.todayChecks} checks)</span>
                </div>
                <div className="mt-1 text-sm text-muted">
                  {qcSum.todayFail > 0 ? <span className="font-semibold text-danger">{qcSum.todayFail} fail today · </span> : null}
                  month {qcSum.monthRate != null ? `${Math.round(qcSum.monthRate * 100)}%` : "—"} ({qcSum.monthChecks}) · last {fmtTime(qcSum.lastAt)}
                </div>
              </>
            ) : <div className="mt-2 text-sm text-muted">No QC data available.</div>}
          </CardBody></Card>
          <Card className={tkt.openCriticalHigh ? "border-t-4 border-t-danger" : tkt.openTotal ? "border-t-4 border-t-warn" : ""}><CardBody>
            <div className="flex items-center gap-2"><WrenchIcon size={16} className="text-accent" /><span className="text-sm font-semibold text-fg">Breakdowns (tickets)</span></div>
            <div className="mt-2 text-2xl font-semibold text-fg">{fmtNum(tkt.openTotal)}<span className="text-base font-normal text-muted"> open</span></div>
            <div className="mt-1 text-sm text-muted">
              {tkt.openCriticalHigh ? <span className="font-semibold text-danger">{tkt.openCriticalHigh} Critical/High · </span> : null}
              {tkt.raised} raised this month{tkt.avgResolveHours != null ? ` · avg resolve ${fmtHours(tkt.avgResolveHours)}` : ""}
            </div>
            {lastTkt ? <div className="mt-1 text-xs text-muted">Last: <span className="font-medium text-fg">{lastTkt.title || lastTkt.id}</span> · {fmtTime(lastTkt.created_at)}</div> : null}
          </CardBody></Card>
          <Card className={t1 && t1.daysSince > 14 ? "border-t-4 border-t-danger" : t1 && t1.daysSince > 7 ? "border-t-4 border-t-warn" : ""}><CardBody>
            <div className="flex items-center gap-2"><ShieldCheck size={16} className="text-accent" /><span className="text-sm font-semibold text-fg">Last T1 destruction</span></div>
            {t1 ? (
              <>
                <div className="mt-2 text-2xl font-semibold text-fg">{fmtTime(t1.at)}</div>
                <div className="mt-1 text-sm">
                  <span className={t1.daysSince > 14 ? "font-semibold text-danger" : t1.daysSince > 7 ? "font-semibold text-warn" : "text-muted"}>
                    {t1.daysSince === 0 ? "today" : `${t1.daysSince} day(s) ago`}
                  </span>
                  <span className="text-muted"> · by {t1.user || "—"} · {t1.monthCount} this month</span>
                </div>
              </>
            ) : <div className="mt-2 text-sm text-muted">No destruction events logged.</div>}
          </CardBody></Card>
          <Card><CardBody>
            <div className="flex items-center gap-2"><ShieldCheck size={16} className="text-accent" /><span className="text-sm font-semibold text-fg">Last decontamination</span></div>
            {dcn ? (
              <>
                <div className="mt-2 text-2xl font-semibold text-fg">{fmtTime(dcn.at)}</div>
                <div className="mt-1 text-sm text-muted">{dcn.daysSince === 0 ? "today" : `${dcn.daysSince} day(s) ago`}{dcn.line ? ` · ${dcn.line}` : ""}{dcn.hmx_spill ? " · " : ""}{dcn.hmx_spill ? <span className="font-semibold text-warn">HMX spill noted</span> : ""}</div>
              </>
            ) : <div className="mt-2 text-sm text-muted">No decontamination log available.</div>}
          </CardBody></Card>
        </div>
      </div>
    </>
  );
}

function TargetTable({ rows }: { rows: DailyTarget[] }) {
  if (!rows.length) return <div className="rounded-xl border border-dashed border-border py-6 text-center text-sm text-muted">No targets set. Add rows to the <span className="font-mono">Daily_Targets</span> tab (Date · Production_Line · Product · Specifics · Target_Quantity).</div>;
  return (
    <Grid maxH="16rem"
      cols={[{ key: "production_line", label: "Line" }, { key: "product", label: "Product" }, { key: "specifics", label: "Specifics" }, { key: "quantity", label: "Target", num: true, fmt: fmtQty }]}
      rows={rows as unknown as Record<string, unknown>[]} />
  );
}

// ── MONTHLY REPORT ───────────────────────────────────────────────────────────
// Month is driven by the sidebar date picker (any day in the month).
function MonthlyView({ items, txns, targets, tickets, events, qc, eos, month: m }:
  { items: InventoryItem[]; txns: Transaction[]; targets: DailyTarget[]; tickets: Ticket[]; events: TicketEvent[]; qc: QcCheck[]; eos: ShiftReport[]; month: string }) {
  const sd = useMemo(() => startDeadtimeByDay(items, txns, SHIFT_START_HOUR, m), [items, txns, m]);
  const tot = useMemo(() => monthTotals(items, m), [items, m]);
  const prod = useMemo(() => productionByDay(items, m), [items, m]);
  const qcS = useMemo(() => qcSummary(qc, "", m), [qc, m]);
  const tkt = useMemo(() => ticketMetrics(tickets, events, `${m}-01`, `${m}-31`), [tickets, events, m]);
  const eosMonth = useMemo(() => eosInRange(eos, `${m}-01`, `${m}-31`), [eos, m]);
  const eosSum = useMemo(() => eosSummary(eosMonth), [eosMonth]);
  // Gaps = production days with no end-of-shift report (the "missing report" signal).
  const eosGaps = useMemo(() => {
    const have = new Set(eosMonth.map(eosDay));
    return prod.rows.map((r) => r.day).filter((d) => !have.has(d));
  }, [eosMonth, prod.rows]);

  const targetByDay = new Map<string, number>();
  for (const t of targets) if (t.date.startsWith(m)) targetByDay.set(t.date, (targetByDay.get(t.date) || 0) + t.quantity);
  const prodByDay = new Map(prod.rows.map((r) => [r.day, PROD_FAMILIES.reduce((s, f) => s + (Number((r as unknown as Record<string, number>)[f]) || 0), 0)]));
  const targetDays = [...targetByDay.keys()];
  const metDays = targetDays.filter((d) => (prodByDay.get(d) || 0) >= (targetByDay.get(d) || 0)).length;

  const monthLabel = (() => { const [y, mm] = m.split("-").map(Number); return new Date(Date.UTC(y, mm - 1, 1)).toLocaleDateString("en-GB", { month: "long", year: "numeric", timeZone: "UTC" }); })();

  // Production summary by variant — whole month, or a single day if one is picked
  // from the chart. The chart's x-axis labels are shortDay(day), so map back.
  const [selectedDay, setSelectedDay] = useState<string | null>(null);
  useEffect(() => { setSelectedDay(null); }, [m]);  // clear day pick when month changes
  const dayByLabel = useMemo(() => new Map(prod.rows.map((r) => [shortDay(r.day), r.day])), [prod.rows]);
  const inScope = selectedDay ? (d: string) => d === selectedDay : (d: string) => d.startsWith(m);
  const variants = useMemo(() => productionVariants(items, inScope), [items, selectedDay, m]); // eslint-disable-line
  const scopeLabel = selectedDay ? shortDay(selectedDay) : monthLabel;
  const variantsTotal = variants.reduce((s, v) => s + v.qty, 0);

  return (
    <>
      <div className="flex items-center justify-between">
        <div className="text-base font-semibold text-fg">{monthLabel}</div>
        <div className="text-xs text-muted">Change month with the sidebar date picker</div>
      </div>

      <div className="grid grid-cols-2 gap-4 lg:grid-cols-3 xl:grid-cols-6">
        <Stat label="Avg start deadtime" value={fmtMins(sd.avg)} status={sd.avg > 60 ? "bad" : sd.avg > 30 ? "warn" : "ok"} sub={`${sd.rows.length} production day(s)`} />
        <Stat label="Production (units)" value={fmtNum(tot.total)} sub={`best ${prod.best.day ? shortDay(prod.best.day) : "—"}`} />
        <Stat label="Targets met" value={targetDays.length ? `${metDays}/${targetDays.length}` : "—"} status={targetDays.length && metDays < targetDays.length ? "warn" : "ok"} sub="days at/above target" />
        <Stat label="QC pass rate" value={qcS.monthRate != null ? `${Math.round(qcS.monthRate * 100)}%` : "—"} status={qcS.monthRate != null && qcS.monthRate < 0.98 ? "warn" : "ok"} sub={`${qcS.monthChecks} checks`} />
        <Stat label="Breakdown tickets" value={fmtNum(tkt.raised)} status={tkt.openTotal ? "warn" : "ok"} sub={`${tkt.openTotal} open · ${tkt.closed} closed`} />
        <Stat label="Avg resolve" value={fmtHours(tkt.avgResolveHours)} status="ok" sub="closed tickets" />
      </div>

      <Card><CardBody>
        <div className="mb-1 text-sm font-semibold text-fg">Shift-start deadtime by day — {monthLabel}</div>
        <div className="mb-3 text-xs text-muted">Time from shift start ({fmtClock(SHIFT_START_HOUR * 60)}) to the first production sticker each day. This is the metric to drive down.</div>
        <Grid maxH="22rem"
          cols={[
            { key: "day", label: "Day", fmt: (v) => shortDay(String(v)) },
            { key: "firstMin", label: "First sticker", fmt: (v) => fmtClock(Number(v)) },
            { key: "startDeadtimeMin", label: "Start deadtime", num: true, fmt: (v) => fmtMins(Number(v)) },
          ]}
          rows={sd.rows.slice().reverse() as unknown as Record<string, unknown>[]}
          tone={(r) => ((r.startDeadtimeMin as number) > 60 ? "bad" : (r.startDeadtimeMin as number) > 30 ? "warn" : undefined)} />
      </CardBody></Card>

      <div className="grid grid-cols-1 gap-6 xl:grid-cols-2">
        <ChartCard title={`Production by day — ${monthLabel}`} subtitle="Click a day to filter the summary below">
          {prod.rows.length
            ? <StackedBar
                rows={prod.rows.map((r) => ({ x: shortDay(r.day), ...PROD_FAMILIES.reduce((o, f) => ({ ...o, [f]: Number((r as unknown as Record<string, number>)[f]) || 0 }), {}) }))}
                xKey="x" series={[...PROD_FAMILIES]} colorMap={FAMILY_COLOURS} height={300}
                onSelect={(label) => setSelectedDay(dayByLabel.get(label) ?? null)} />
            : <div className="py-10 text-center text-sm text-muted">No production this month.</div>}
        </ChartCard>
        <Card><CardBody>
          <div className="mb-3 text-sm font-semibold text-fg">Production totals — {monthLabel}</div>
          <div className="grid grid-cols-2 gap-3">
            {tot.families.map((f) => (
              <div key={f.name} className="rounded-xl border border-border p-3">
                <div className="flex items-center gap-1.5 text-xs text-muted"><span className="inline-block h-2.5 w-2.5 rounded-sm" style={{ background: FAMILY_COLOURS[f.name] }} />{f.name}</div>
                <div className="text-2xl font-semibold text-fg">{fmtNum(f.value)}</div>
              </div>
            ))}
          </div>
          <div className="mt-3 border-t border-border pt-2 text-sm">Grand total <span className="text-xl font-semibold text-fg">{fmtNum(tot.total)}</span> units across {sd.rows.length} production day(s)</div>
        </CardBody></Card>
      </div>

      <Card><CardBody>
        <div className="mb-3 flex flex-wrap items-center justify-between gap-3">
          <div>
            <div className="text-sm font-semibold text-fg">Manufactured by product &amp; length — {scopeLabel}</div>
            <div className="text-xs text-muted">{selectedDay ? "Showing one day (picked from the chart)." : "Whole month."} {variants.length} variant(s) · {fmtNum(variantsTotal)} units</div>
          </div>
          <div className="flex items-center gap-2">
            {selectedDay && <button onClick={() => setSelectedDay(null)} className="flex items-center gap-1 rounded-lg border border-accent bg-accent/10 px-3 py-1.5 text-xs font-medium text-accent hover:bg-accent/20"><X size={14} /> Reset to whole month</button>}
            <button onClick={() => csvDownload(`production_${selectedDay || m}.csv`,
              [{ key: "product", label: "Product" }, { key: "delay", label: "Delay" }, { key: "length", label: "Length" }, { key: "boxes", label: "Boxes" }, { key: "qty", label: "Units" }],
              variants as unknown as Record<string, unknown>[])}
              className="flex items-center gap-1 rounded-lg border border-border px-3 py-1.5 text-xs hover:bg-bg"><Download size={14} /> CSV</button>
          </div>
        </div>
        <Grid maxH="30rem"
          cols={[
            { key: "product", label: "Product" }, { key: "delay", label: "Delay" }, { key: "length", label: "Length" },
            { key: "boxes", label: "Boxes", num: true, fmt: fmtQty }, { key: "qty", label: "Units", num: true, fmt: fmtQty },
          ]}
          rows={variants as unknown as Record<string, unknown>[]} />
      </CardBody></Card>

      {/* End-of-shift reporting */}
      <div className="grid grid-cols-2 gap-4 lg:grid-cols-4 xl:grid-cols-6">
        <Stat label="Shift reports" value={fmtNum(eosSum.count)} sub={`${eosGaps.length} production day(s) missing`} status={eosGaps.length ? "warn" : "ok"} />
        <Stat label="Clean shifts" value={eosSum.count ? `${eosSum.clean}/${eosSum.count}` : "—"} status={eosSum.flagged ? "warn" : "ok"} />
        <Stat label="ViperDet on-time" value={eosSum.count ? `${eosSum.viperOnTime}/${eosSum.count}` : "—"} />
        <Stat label="Dead-time days" value={fmtNum(eosSum.deadTimeDays)} status={eosSum.deadTimeDays ? "warn" : "ok"} />
        <Stat label="QC-issue days" value={fmtNum(eosSum.qcDays)} status={eosSum.qcDays ? "warn" : "ok"} />
        <Stat label="Materials-short days" value={fmtNum(eosSum.materialsDays)} status={eosSum.materialsDays ? "warn" : "ok"} />
      </div>

      <Card><CardBody>
        <div className="mb-1 flex flex-wrap items-center justify-between gap-2">
          <div className="text-sm font-semibold text-fg">End-of-shift reports — {monthLabel}</div>
          <button onClick={() => csvDownload(`eos_reports_${m}.csv`,
            [{ key: "date", label: "Date" }, { key: "shift", label: "Shift" }, { key: "start_viper", label: "ViperDet start" }, { key: "start_axxis", label: "Axxis start" },
              { key: "dead_time", label: "Dead time" }, { key: "dead_time_reasons", label: "Dead time reasons" }, { key: "staff_all_present", label: "Staff all present" },
              { key: "staff_missing_count", label: "Missing count" }, { key: "staff_missing_reason", label: "Missing reason" },
              { key: "qc_issues", label: "QC issues" }, { key: "qc_notes", label: "QC notes" }, { key: "materials_shortage", label: "Materials shortage" }, { key: "materials_notes", label: "Materials notes" },
              { key: "handover_notes", label: "Handover" }, { key: "other_notes", label: "Other" }, { key: "submitted_by", label: "Submitted by" }, { key: "submitted_at", label: "Submitted at" }],
            eosMonth.map((r) => ({ ...r, dead_time: r.dead_time ? "Yes" : "No", staff_all_present: r.staff_all_present ? "Yes" : "No", qc_issues: r.qc_issues ? "Yes" : "No", materials_shortage: r.materials_shortage ? "Yes" : "No", submitted_at: fmtTime(r.submitted_at) })))}
            className="flex items-center gap-1 rounded-lg border border-border px-3 py-1.5 text-xs hover:bg-bg"><Download size={14} /> CSV</button>
        </div>
        <div className="mb-3 text-xs text-muted">One row per shift. {eosGaps.length > 0 ? <span className="text-warn">Missing on production day(s): {eosGaps.map((d) => shortDay(d)).join(", ")}.</span> : "A report exists for every production day."}</div>
        <Grid maxH="26rem"
          cols={[
            { key: "date", label: "Date", fmt: (v) => shortDay(dateKey(String(v))) },
            { key: "start_viper", label: "ViperDet" }, { key: "start_axxis", label: "Axxis" },
            { key: "dead_time", label: "Dead time", fmt: (v) => (v ? "Yes" : "No") },
            { key: "staff", label: "Staff" },
            { key: "qc_issues", label: "QC", fmt: (v) => (v ? "Yes" : "No") },
            { key: "materials_shortage", label: "Materials", fmt: (v) => (v ? "Yes" : "No") },
            { key: "flags", label: "Flags" }, { key: "submitted_by", label: "By" },
          ]}
          rows={eosMonth.map((r) => ({ ...r, staff: r.staff_all_present ? "All present" : `${r.staff_missing_count || "?"} missing`, flags: shiftFlags(r).join(" · ") || "clean" })) as unknown as Record<string, unknown>[]}
          tone={(r) => (isCleanShift(r as unknown as ShiftReport) ? undefined : "warn")} />
      </CardBody></Card>
    </>
  );
}

// ── MONTHLY EXPORT ───────────────────────────────────────────────────────────
// One-click consolidated Markdown export of every tab for a chosen month, built
// to paste straight into Claude Desktop as the input for the human monthly report.
function MonthlyExportView({ items, txns, users, targets, qc, decon, contents, tickets, events, eos, defaultMonth, generatedAt }:
  { items: InventoryItem[]; txns: Transaction[]; users: User[]; targets: DailyTarget[]; qc: QcCheck[]; decon: Decon[]; contents: BatchContent[]; tickets: Ticket[]; events: TicketEvent[]; eos: ShiftReport[]; defaultMonth: string; generatedAt: string | null }) {
  const [month, setMonth] = useState(defaultMonth);
  const [copied, setCopied] = useState(false);
  // BOL register + signatures are loaded here (not globally) for the Shipping
  // section. Tolerate their absence so the rest of the report still builds.
  const [bols, setBols] = useState<IssuedBol[]>([]);
  const [sigs, setSigs] = useState<Signature[]>([]);
  const [dismissals, setDismissals] = useState<ReturnDismissal[]>([]);
  const [holding, setHolding] = useState<HoldingContent[]>([]);
  useEffect(() => {
    api.bols().then((r) => setBols(r.items)).catch(() => {});
    api.signatures().then((r) => setSigs(r.items)).catch(() => {});
    api.returnDismissals().then((r) => setDismissals(r.items)).catch(() => {});
    api.holdingContents().then((r) => setHolding(r.items)).catch(() => {});
  }, []);
  const maxMonth = todayKey().slice(0, 7);

  const md = useMemo(() => buildMonthlyReport({
    items, txns, users, targets, qc, decon, contents, tickets, events, eos, bols, signatures: sigs, dismissals, holding,
    month, todayKey: todayKey(), generatedAt, shiftStartHour: SHIFT_START_HOUR,
  }), [items, txns, users, targets, qc, decon, contents, tickets, events, eos, bols, sigs, dismissals, holding, month, generatedAt]);

  const monthLabel = (() => { const [y, mm] = month.split("-").map(Number); return new Date(Date.UTC(y, mm - 1, 1)).toLocaleDateString("en-GB", { month: "long", year: "numeric", timeZone: "UTC" }); })();

  async function copy() {
    try { await navigator.clipboard.writeText(md); setCopied(true); setTimeout(() => setCopied(false), 2000); }
    catch { /* clipboard blocked — user can still select the preview or download */ }
  }
  function download() {
    const blob = new Blob([md], { type: "text/markdown" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url; a.download = `nairn_monthly_report_${month}.md`; a.click();
    URL.revokeObjectURL(url);
  }

  return (
    <>
      <Card className="border-t-4 border-t-accent"><CardBody>
        <div className="flex flex-wrap items-end justify-between gap-4">
          <div>
            <div className="text-base font-semibold text-fg">Monthly report export — {monthLabel}</div>
            <div className="mt-1 max-w-2xl text-sm text-muted">
              Pulls every tab (production, operators, breakdowns &amp; QC, decontamination, destruction, sales, returns, shipping/BOLs, raw materials received, live inventory incl. holding bays)
              into one Markdown document. <span className="font-medium text-fg">Copy</span> it and paste into Claude
              Desktop as the input for your monthly report, or <span className="font-medium text-fg">Download</span> the
              <code className="mx-1 rounded bg-bg px-1 py-0.5 text-xs">.md</code> file.
            </div>
          </div>
          <div className="flex flex-wrap items-end gap-2">
            <div>
              <div className="mb-1 text-xs font-semibold uppercase tracking-wide text-muted">Month</div>
              <input type="month" value={month} max={maxMonth} onChange={(e) => e.target.value && setMonth(e.target.value)}
                className="rounded-lg border border-border bg-bg px-2 py-1.5 text-sm outline-none focus:border-accent" />
            </div>
            <button onClick={copy}
              className="flex items-center gap-1.5 rounded-lg border border-accent bg-accent px-3 py-2 text-sm font-medium text-white hover:opacity-90">
              {copied ? <Check size={15} /> : <Copy size={15} />} {copied ? "Copied!" : "Copy Markdown"}
            </button>
            <button onClick={download}
              className="flex items-center gap-1.5 rounded-lg border border-border px-3 py-2 text-sm hover:bg-bg">
              <Download size={15} /> Download .md
            </button>
          </div>
        </div>
      </CardBody></Card>

      <Card><CardBody>
        <div className="mb-2 flex items-center justify-between">
          <div className="text-sm font-semibold text-fg">Preview</div>
          <div className="text-xs text-muted">{md.length.toLocaleString("en-GB")} characters</div>
        </div>
        <pre className="max-h-[64vh] overflow-auto whitespace-pre-wrap rounded-xl border border-border bg-bg p-4 font-mono text-xs leading-relaxed text-fg">{md}</pre>
      </CardBody></Card>
    </>
  );
}

// ── BREAKDOWNS (maintenance tickets) ─────────────────────────────────────────
// Drill-down for one breakdown ticket: problem, solution, images, event
// timeline, parts — and an "add station" write-back for older tickets.
function TicketDrillCard({ ticket, events, onClose, onSaved }:
  { ticket: TicketRow; events: TicketEvent[]; onClose: () => void; onSaved: () => void }) {
  const d = useMemo(() => ticketDetail(events, ticket.id), [events, ticket.id]);
  const [stationInput, setStationInput] = useState("");
  const [editor, setEditor] = useState(() => { try { return localStorage.getItem("nairn_editor") || ""; } catch { return ""; } });
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [savedStation, setSavedStation] = useState<string | null>(null);
  const station = savedStation || ticket.station;

  async function saveStation() {
    if (!stationInput.trim() || !editor.trim()) return;
    setBusy(true); setErr(null);
    try {
      try { localStorage.setItem("nairn_editor", editor.trim()); } catch { /* ignore */ }
      await api.setTicketStation(ticket.id, stationInput.trim(), editor.trim());
      setSavedStation(stationInput.trim());
      onSaved();
    } catch (e) { setErr(e instanceof Error ? e.message : String(e)); }
    finally { setBusy(false); }
  }

  const evDetail = (e: TicketEvent) => {
    if (e.event_type === "STATUS_CHANGE") return `${e.from_value || "—"} → ${e.to_value}${e.notes ? ` · ${e.notes}` : ""}`;
    if (e.event_type === "ASSIGNED") return e.to_value ? `assigned to ${e.to_value}` : "released";
    if (e.event_type === "PART_USED") return `${e.part_description || e.part_qr}${e.qty_used ? ` ×${fmtNum(e.qty_used)}` : ""}`;
    if (e.event_type === "PHOTO_ADDED") return e.notes || "photo added";
    if (e.event_type === "STATION_SET") return `${e.from_value || "—"} → ${e.to_value}`;
    return e.notes || e.to_value || "";
  };

  return (
    <Card className="border-t-4 border-t-accent"><CardBody>
      <div className="mb-2 flex items-start justify-between gap-3">
        <div>
          <div className="text-sm font-semibold text-fg">{ticket.id} — {ticket.title || "(no title)"}</div>
          <div className="mt-0.5 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted">
            <span>Station: <span className={`font-medium ${station ? "text-fg" : "text-warn"}`}>{station || "— none —"}</span></span>
            <span>Line: <span className="text-fg">{ticket.line_full}</span></span>
            <span>Severity: <span className="text-fg">{ticket.severity || "—"}</span></span>
            <span>Status: <span className="text-fg">{ticket.status || "—"}</span></span>
            <span>Raised: <span className="text-fg">{fmtTime(ticket.created_at)}</span> by {ticket.created_by || "—"}</span>
            {ticket.closed_at ? <span>Closed: <span className="text-fg">{fmtTime(ticket.closed_at)}</span> by {ticket.closed_by || "—"}</span> : null}
          </div>
        </div>
        <button onClick={onClose} className="flex items-center gap-1 rounded-lg border border-border px-2 py-1.5 text-xs hover:bg-bg"><X size={14} /> Close</button>
      </div>

      <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
        <div className="rounded-xl border border-border p-3">
          <div className="mb-1 text-xs font-semibold uppercase tracking-wide text-muted">Problem</div>
          <div className="text-sm text-fg">{ticket.description || ticket.title || "—"}</div>
        </div>
        <div className="rounded-xl border border-border p-3">
          <div className="mb-1 text-xs font-semibold uppercase tracking-wide text-muted">Solution</div>
          <div className="text-sm text-fg">{ticket.resolution || d.closeNotes.join(" · ") || (ticket.status === "Closed" ? "(closed, no resolution text)" : "— not resolved yet —")}</div>
        </div>
      </div>

      {/* Add station for older tickets without one */}
      {!station && (
        <div className="mt-3 rounded-xl border border-warn/40 bg-warn/5 p-3">
          <div className="mb-2 text-xs font-semibold text-warn">This ticket has no station — add one so it&apos;s searchable by station.</div>
          <div className="flex flex-wrap items-end gap-2">
            <div>
              <div className="mb-1 text-[11px] uppercase tracking-wide text-muted">Station · {ticket.line_full}</div>
              <select value={stationInput} onChange={(e) => setStationInput(e.target.value)}
                className="w-56 rounded-lg border border-border bg-bg px-3 py-1.5 text-sm outline-none focus:border-accent">
                <option value="">— select station —</option>
                {stationsForLine(ticket.line).map((s) => <option key={s} value={s}>{s}</option>)}
              </select>
            </div>
            <div>
              <div className="mb-1 text-[11px] uppercase tracking-wide text-muted">Your initials</div>
              <input value={editor} onChange={(e) => setEditor(e.target.value)} placeholder="audit"
                className="w-28 rounded-lg border border-border bg-bg px-3 py-1.5 text-sm outline-none focus:border-accent" />
            </div>
            <button onClick={saveStation} disabled={busy || !stationInput.trim() || !editor.trim() || !api.bolEnabled}
              className="rounded-lg border border-accent bg-accent px-3 py-1.5 text-sm font-medium text-white hover:opacity-90 disabled:opacity-50">
              {busy ? "Saving…" : "Set station"}
            </button>
          </div>
          {!api.bolEnabled && <div className="mt-2 text-xs text-warn">Write-back not configured (NEXT_PUBLIC_BOL_API).</div>}
          {err && <div className="mt-2 flex items-center gap-2 text-sm text-danger"><AlertCircle size={15} /> {err}</div>}
        </div>
      )}

      {/* Photos */}
      {d.photos.length > 0 && (
        <div className="mt-3">
          <div className="mb-1.5 text-xs font-semibold uppercase tracking-wide text-muted">Photos ({d.photos.length})</div>
          <div className="flex flex-wrap gap-2">
            {d.photos.map((p, i) => (
              <a key={i} href={p.url} target="_blank" rel="noreferrer" title={`${p.caption} · ${fmtTime(p.at)}`}
                className="block overflow-hidden rounded-lg border border-border hover:border-accent">
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img src={driveThumbUrl(p.url, 400)} alt={p.caption} className="h-28 w-28 object-cover" />
              </a>
            ))}
          </div>
          <div className="mt-1 text-[11px] text-muted">Click to open full size. Images must be shared &quot;anyone with link&quot; in Drive to preview.</div>
        </div>
      )}

      {/* Timeline */}
      {d.events.length > 0 && (
        <div className="mt-3">
          <div className="mb-1.5 text-xs font-semibold uppercase tracking-wide text-muted">History</div>
          <div className="overflow-hidden rounded-xl border border-border">
            <table className="w-full text-sm">
              <tbody>
                {d.events.map((e, i) => (
                  <tr key={i} className="border-t border-border first:border-t-0">
                    <td className="whitespace-nowrap px-3 py-1.5 align-top text-xs text-muted">{fmtTime(e.timestamp)}</td>
                    <td className="whitespace-nowrap px-3 py-1.5 align-top text-xs font-medium text-fg">{e.event_type.replace(/_/g, " ").toLowerCase()}</td>
                    <td className="px-3 py-1.5 align-top text-fg">{evDetail(e)}</td>
                    <td className="whitespace-nowrap px-3 py-1.5 align-top text-xs text-muted">{e.user}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </CardBody></Card>
  );
}

function BreakdownsView({ tickets, events, range, rangeLabel, onSaved }:
  { tickets: Ticket[]; events: TicketEvent[]; range: DateRange; rangeLabel: string; onSaved: () => void }) {
  const [line, setLine] = useState<"All" | "ViperDet" | "Axxis" | "Other">("All");
  const [scope, setScope] = useState<"raised" | "open" | "all">("raised");
  const [station, setStation] = useState("");
  const [openId, setOpenId] = useState<string | null>(null);

  const allRows = useMemo(() => ticketRows(tickets, events), [tickets, events]);
  const m = useMemo(() => ticketMetrics(tickets, events, range.from, range.to), [tickets, events, range]);
  // Station numbers aren't unique across lines, but the full station STRING is
  // (the name differs), so exact-string equality is unambiguous. Offer the
  // selected line's list, or the union when line is All/Other.
  const stationOptions = line === "ViperDet" || line === "Axxis" ? STATIONS[line] : stationsForLine("");

  const inCreated = (t: TicketRow) => { const k = dateKey(t.created_at || ""); return !!k && k >= range.from && k <= range.to; };
  const rows = useMemo(() => allRows.filter((t) =>
    (line === "All" || t.line === line) &&
    (scope === "all" ? true : scope === "open" ? OPEN_STATUSES.includes(t.status) : inCreated(t)) &&
    (!station || (t.station || "") === station)
  ), [allRows, line, scope, range, station]); // eslint-disable-line react-hooks/exhaustive-deps

  const scopeLabel = scope === "open" ? "open now" : scope === "all" ? "all time" : rangeLabel;
  const open = openId ? allRows.find((t) => t.id === openId) || null : null;

  const cols: Col[] = [
    { key: "id", label: "Ticket" }, { key: "station", label: "Station", fmt: (v) => (String(v ?? "").trim() || "— add —") },
    { key: "line_full", label: "Line" }, { key: "title", label: "Title" },
    { key: "severity", label: "Severity" }, { key: "status", label: "Status" },
    { key: "created_at", label: "Created", fmt: fmtTs },
    { key: "resolve_hours", label: "Resolve", num: true, fmt: (v) => fmtHours(v as number | null) },
  ];
  const exportCols: Col[] = [
    { key: "id", label: "Ticket_ID" }, { key: "station", label: "Station" }, { key: "line", label: "Line" }, { key: "line_detail", label: "Line_Detail" },
    { key: "title", label: "Title" }, { key: "description", label: "Description" }, { key: "severity", label: "Severity" },
    { key: "status", label: "Status" }, { key: "created_by", label: "Created_By" }, { key: "created_at", label: "Created_At" },
    { key: "assigned_to", label: "Assigned_To" }, { key: "closed_by", label: "Closed_By" }, { key: "closed_at", label: "Closed_At" },
    { key: "resolution", label: "Resolution" }, { key: "resolve_hours", label: "Resolve_Hours" }, { key: "first_response_hours", label: "First_Response_Hours" },
    { key: "parts_count", label: "Parts_Count" }, { key: "reopen_count", label: "Reopen_Count" },
  ];
  const exportRows = () => csvDownload(`breakdown_tickets_${today()}.csv`, exportCols, rows.map((r) => ({
    ...r, created_at: fmtTime(r.created_at), closed_at: fmtTime(r.closed_at),
    resolve_hours: r.resolve_hours != null ? r.resolve_hours.toFixed(1) : "",
    first_response_hours: r.first_response_hours != null ? r.first_response_hours.toFixed(1) : "",
  })));

  return (
    <>
      {/* Current-state tiles (live, not range-bound) */}
      <div className="grid grid-cols-2 gap-4 lg:grid-cols-4">
        <Stat label="Open tickets" value={fmtNum(m.openTotal)} status={m.openTotal ? "warn" : "ok"} sub="Open · In Progress · Awaiting" />
        <Stat label="In progress" value={fmtNum(m.inProgress)} />
        <Stat label="Awaiting parts" value={fmtNum(m.awaitingParts)} status={m.awaitingParts ? "warn" : "ok"} />
        <Stat label="Open Critical / High" value={fmtNum(m.openCriticalHigh)} status={m.openCriticalHigh ? "bad" : "ok"} />
      </div>
      {/* Period tiles (follow the date slicer) */}
      <div className="grid grid-cols-2 gap-4 lg:grid-cols-4">
        <Stat label="Raised" value={fmtNum(m.raised)} sub={rangeLabel} />
        <Stat label="Closed" value={fmtNum(m.closed)} sub={`${rangeLabel}${m.cancelled ? ` · ${m.cancelled} cancelled` : ""}`} />
        <Stat label="Avg time to resolve" value={fmtHours(m.avgResolveHours)} sub="closed in range" />
        <Stat label="Avg first response" value={fmtHours(m.avgFirstResponseHours)} sub="raise → first assign" />
      </div>

      <ChartCard title="Tickets by status" subtitle="Current state, all tickets">
        <BarH data={m.byStatus} height={Math.max(200, m.byStatus.length * 30)} />
      </ChartCard>

      {/* Drill-down for the selected ticket */}
      {open && <TicketDrillCard ticket={open} events={events} onClose={() => setOpenId(null)} onSaved={onSaved} />}

      <Card><CardBody>
        <div className="mb-3 flex flex-wrap items-center justify-between gap-3">
          <div>
            <div className="text-sm font-semibold text-fg">Breakdown history ({fmtNum(rows.length)}) · {scopeLabel}</div>
            <div className="text-xs text-muted">Click a ticket to read the problem, solution &amp; photos. Search a station + set scope to <b>All</b> for its full history.</div>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <select value={station} onChange={(e) => setStation(e.target.value)} title="Filter by station"
              className="max-w-[13rem] rounded-lg border border-border bg-bg px-2 py-1.5 text-xs outline-none focus:border-accent">
              <option value="">All stations</option>
              {stationOptions.map((s) => <option key={s} value={s}>{s}</option>)}
            </select>
            <div className="flex gap-1.5">
              {(["All", "ViperDet", "Axxis", "Other"] as const).map((l) => (
                <button key={l} onClick={() => { setLine(l); setStation(""); }}
                  className={`rounded-lg border px-2.5 py-1.5 text-xs ${line === l ? "border-accent bg-accent font-semibold text-white" : "border-border bg-surface hover:bg-bg"}`}>{l}</button>
              ))}
            </div>
            <div className="flex gap-1.5">
              {([["raised", "In range"], ["open", "Open now"], ["all", "All"]] as const).map(([s, lbl]) => (
                <button key={s} onClick={() => setScope(s)}
                  className={`rounded-lg border px-2.5 py-1.5 text-xs ${scope === s ? "border-accent bg-accent font-semibold text-white" : "border-border bg-surface hover:bg-bg"}`}>{lbl}</button>
              ))}
            </div>
            <button onClick={exportRows} disabled={!rows.length}
              className="flex items-center gap-1.5 rounded-lg border border-accent bg-accent px-3 py-1.5 text-sm font-medium text-white hover:opacity-90 disabled:opacity-50">
              <Download size={14} /> Export CSV
            </button>
          </div>
        </div>
        {tickets.length === 0
          ? <div className="rounded-xl border border-dashed border-border py-10 text-center text-sm text-muted">No ticket data — check the <span className="font-mono">Tickets</span> tab exists in the sheet.</div>
          : <Grid cols={cols} rows={rows as unknown as Record<string, unknown>[]}
              onRowClick={(r) => setOpenId(r.id as string)} activeRow={(r) => r.id === openId}
              tone={(r) => (r.severity === "Critical" ? "bad" : r.severity === "High" ? "warn" : undefined)} maxH="34rem" />}
      </CardBody></Card>
    </>
  );
}

// ── OPERATORS ────────────────────────────────────────────────────────────────
function OperatorsView({ txns, users, range, rangeLabel }: { txns: Transaction[]; users: User[]; range: DateRange; rangeLabel: string }) {
  const [includeSystem, setIncludeSystem] = useState(false);
  const scoped = useMemo(() => txns.filter((t) => inRange(t, range)), [txns, range]);
  const stats: OperatorStat[] = useMemo(() => operatorStats(scoped, users, { includeSystem }), [scoped, users, includeSystem]);
  const inactive = useMemo(() => inactiveRosterUsers(scoped, users), [scoped, users]);
  const flagged = stats.filter((s) => s.flags.length);

  const bars = stats.slice(0, 12).map((s) => ({ name: s.user, value: s.actions }));

  const cols: Col[] = [
    { key: "user", label: "Operator" },
    { key: "actions", label: "Actions", num: true, fmt: fmtQty },
    { key: "activeDays", label: "Active days", num: true },
    { key: "distinctReasons", label: "Reasons used", num: true },
    { key: "topReason", label: "Most-used reason" },
    { key: "correctionShare", label: "% corrections", num: true, fmt: (v) => `${Math.round(Number(v) * 100)}%` },
    { key: "lastActivity", label: "Last activity", fmt: fmtTs },
    { key: "flagText", label: "Flags" },
  ];
  const rows = stats.map((s) => ({
    ...s, topReason: s.reasons[0]?.name ?? "—", flagText: s.flags.join(" · ") || "—",
  })) as unknown as Record<string, unknown>[];

  return (
    <>
      <div className="text-sm text-muted">Showing {rangeLabel}</div>
      <div className="grid grid-cols-2 gap-4 lg:grid-cols-4">
        <Stat label="Active operators" value={stats.filter((s) => !s.flags.includes("Not on roster") && !s.test).length} />
        <Stat label="Flagged operators" value={flagged.length} status={flagged.length ? "warn" : "ok"} sub="check usage" />
        <Stat label="Off-roster users" value={stats.filter((s) => s.flags.includes("Not on roster")).length} status={stats.some((s) => s.flags.includes("Not on roster")) ? "bad" : "ok"} />
        <Stat label="Roster, no activity" value={inactive.length} status={inactive.length ? "warn" : "ok"} sub={inactive.join(", ") || "—"} />
      </div>

      {flagged.length > 0 && (
        <Card className="border-t-4 border-t-warn"><CardBody>
          <div className="mb-2 flex items-center gap-2 font-semibold text-warn"><AlertTriangle size={18} /> {flagged.length} operator(s) to review</div>
          <ul className="space-y-1 text-sm">
            {flagged.map((s) => (
              <li key={s.user} className="flex flex-wrap items-center gap-2">
                <span className="font-medium text-fg">{s.user}</span>
                {s.flags.map((f) => <Badge key={f} tone={f === "Not on roster" || f === "Test account" ? "danger" : "warn"}>{f}</Badge>)}
                <span className="text-muted">· {s.actions} actions, {s.distinctReasons} reason(s)</span>
              </li>
            ))}
          </ul>
        </CardBody></Card>
      )}

      <ChartCard title="Activity by operator" subtitle="Transaction count (top 12)">
        <BarH data={bars} height={Math.max(240, bars.length * 30)} />
      </ChartCard>

      <Card><CardBody>
        <div className="mb-3 flex items-center justify-between">
          <div className="text-sm font-semibold text-fg">Operator activity ({stats.length})</div>
          <label className="flex cursor-pointer items-center gap-2 text-xs text-muted">
            <input type="checkbox" checked={includeSystem} onChange={(e) => setIncludeSystem(e.target.checked)} /> show system / automation accounts
          </label>
        </div>
        <Grid cols={cols} rows={rows} tone={(r) => ((r.flags as string[]).includes("Not on roster") || (r.flags as string[]).includes("Test account") ? "bad" : (r.flags as string[]).length ? "warn" : undefined)} maxH="32rem" />
      </CardBody></Card>
    </>
  );
}

// ── Stock on Hand ─────────────────────────────────────────────────────────────
function StockView({ items, tv }: { items: InventoryItem[]; tv: boolean }) {
  const [selTypes, setSelTypes] = useState<Set<string> | null>(null);
  const [selStatuses, setSelStatuses] = useState<Set<string> | null>(() => new Set(["Active"]));
  const [selLoc, setSelLoc] = useState("");
  const [selQc, setSelQc] = useState("");
  const [search, setSearch] = useState("");
  const [dateFrom, setDateFrom] = useState("");
  const [dateTo, setDateTo] = useState("");

  const types = useMemo(() => uniqueSorted(items.map((i) => i.type)), [items]);
  const statuses = useMemo(() => uniqueSorted(items.map((i) => i.status)), [items]);
  const locations = useMemo(() => uniqueSorted(items.map((i) => i.current_location)), [items]);
  const qcPersons = useMemo(() => uniqueSorted(items.map((i) => i.qc_person).filter(Boolean)), [items]);

  const df = useMemo(() => {
    const q = search.trim().toLowerCase();
    return items.filter((i) => {
      if (selTypes && !selTypes.has(i.type)) return false;
      if (selStatuses && !selStatuses.has(i.status)) return false;
      if (selLoc && i.current_location !== selLoc) return false;
      if (selQc && i.qc_person !== selQc) return false;
      if (q && !(i.qr.toLowerCase().includes(q) || i.description.toLowerCase().includes(q))) return false;
      // Date of manufacture (ProdDate_Formatted) — NOT First_Seen_At, which is only
      // when the label was scanned into this system. ProdDate is present on pre-system
      // labels too. Items with no ProdDate are excluded whenever a bound is set.
      if (dateFrom || dateTo) {
        const k = i.prod_date ? dateKey(i.prod_date) : "";
        if (!k) return false;
        if (dateFrom && k < dateFrom) return false;
        if (dateTo && k > dateTo) return false;
      }
      return true;
    });
  }, [items, selTypes, selStatuses, selLoc, selQc, search, dateFrom, dateTo]);

  const totalQty = df.reduce((s, i) => s + i.current_quantity, 0);
  const byType = groupSum(df, (i) => i.type, (i) => i.current_quantity).filter((x) => x.value > 0).sort((a, b) => b.value - a.value);
  const byLoc = groupSum(df.filter((i) => i.current_location), (i) => i.current_location, (i) => i.current_quantity).sort((a, b) => b.value - a.value).slice(0, 12);

  const cols: Col[] = [
    { key: "qr", label: "QR" }, { key: "description", label: "Description" },
    { key: "type", label: "Type" }, { key: "product_type", label: "Product" },
    { key: "delay_display", label: "Delay" }, { key: "length", label: "Length" },
    { key: "current_quantity", label: "Qty", num: true, fmt: fmtQty },
    { key: "current_location", label: "Location" }, { key: "status", label: "Status" },
    { key: "qc_person", label: "QC" },
    { key: "prod_date", label: "Mfg date", fmt: (v) => fmtDate((v as string) || "") },
    { key: "last_updated_at", label: "Updated", fmt: fmtTs }, { key: "last_updated_by", label: "By" },
  ];

  return (
    <>
      <div className="flex flex-wrap items-end gap-x-6 gap-y-3 rounded-2xl border border-border bg-surface p-4">
        <Chips label="Type" all={types} sel={selTypes ?? new Set(types)} onChange={setSelTypes} />
        <Chips label="Status" all={statuses} sel={selStatuses ?? new Set(statuses)} onChange={setSelStatuses} />
        <div>
          <div className="mb-1.5 text-xs font-semibold uppercase tracking-wide text-muted">Location</div>
          <select value={selLoc} onChange={(e) => setSelLoc(e.target.value)}
            className="rounded-lg border border-border bg-bg px-2 py-1.5 text-sm outline-none focus:border-accent">
            <option value="">All locations</option>
            {locations.map((l) => <option key={l} value={l}>{l}</option>)}
          </select>
        </div>
        <div>
          <div className="mb-1.5 text-xs font-semibold uppercase tracking-wide text-muted" title="QC_Person — who signed off QC on the box.">QC person</div>
          <select value={selQc} onChange={(e) => setSelQc(e.target.value)}
            className="rounded-lg border border-border bg-bg px-2 py-1.5 text-sm outline-none focus:border-accent">
            <option value="">All QC people</option>
            {qcPersons.map((p) => <option key={p} value={p}>{p}</option>)}
          </select>
        </div>
        <div>
          <div className="mb-1.5 text-xs font-semibold uppercase tracking-wide text-muted" title="Filters on date of manufacture (ProdDate_Formatted), including pre-system labels. Boxes with no manufacture date are hidden while a date is set.">Manufactured between</div>
          <div className="flex items-center gap-1.5">
            <input type="date" value={dateFrom} max={dateTo || todayKey()} onChange={(e) => setDateFrom(e.target.value)}
              className="rounded-lg border border-border bg-bg px-2 py-1.5 text-sm outline-none focus:border-accent" />
            <span className="text-xs text-muted">to</span>
            <input type="date" value={dateTo} min={dateFrom || undefined} max={todayKey()} onChange={(e) => setDateTo(e.target.value)}
              className="rounded-lg border border-border bg-bg px-2 py-1.5 text-sm outline-none focus:border-accent" />
            {(dateFrom || dateTo) && <button onClick={() => { setDateFrom(""); setDateTo(""); }} className="text-xs text-muted underline hover:text-fg">clear</button>}
          </div>
        </div>
        <div className="ml-auto">
          <div className="mb-1.5 text-xs font-semibold uppercase tracking-wide text-muted">Search</div>
          <div className="relative">
            <Search size={14} className="absolute left-2.5 top-1/2 -translate-y-1/2 text-muted" />
            <input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="QR / description"
              className="w-56 rounded-lg border border-border bg-bg py-1.5 pl-8 pr-3 text-sm outline-none focus:border-accent" />
          </div>
        </div>
      </div>

      <div className={`grid gap-4 ${tv ? "grid-cols-4" : "grid-cols-2 lg:grid-cols-4"}`}>
        <Stat label="Items (filtered)" value={fmtNum(df.length)} />
        <Stat label="Total quantity" value={fmtNum(totalQty)} />
        <Stat label="Locations" value={uniqueSorted(df.map((i) => i.current_location)).length} />
        <Stat label="Item types" value={byType.length} />
      </div>

      <div className="grid grid-cols-1 gap-6 xl:grid-cols-2">
        <ChartCard title="Quantity by item type"><Donut data={byType} colorMap={TYPE_COLOURS} /></ChartCard>
        <ChartCard title="Quantity by location" subtitle="Top 12"><BarH data={byLoc} height={360} /></ChartCard>
      </div>

      <Card>
        <CardBody>
          <div className="mb-3 flex items-center justify-between">
            <div className="text-sm font-semibold text-fg">Inventory records ({fmtNum(df.length)})
              {(dateFrom || dateTo) && <span className="ml-1 font-normal text-muted">· manufactured {dateFrom ? fmtDate(dateFrom) : "start"}–{dateTo ? fmtDate(dateTo) : "today"}</span>}
            </div>
            <button onClick={() => csvDownload(`stock_${today()}.csv`, cols, df.map((i) => ({ ...i, prod_date: fmtDate(i.prod_date || ""), last_updated_at: fmtTime(i.last_updated_at) })))}
              className="flex items-center gap-1 rounded-lg border border-border px-3 py-1.5 text-xs hover:bg-bg"><Download size={14} /> CSV</button>
          </div>
          <Grid cols={cols} rows={df as unknown as Record<string, unknown>[]} />
        </CardBody>
      </Card>
    </>
  );
}
const today = () => new Date().toISOString().slice(0, 10);

// Shared: CSV export of a pivot matrix.
function exportMatrix(name: string, data: MatrixResult) {
  const showClass = data.rows.some((r) => r.packaging_class);
  const cols: Col[] = [{ key: "description", label: "Description" },
    ...(showClass ? [{ key: "packaging_class", label: "Class" }] : []),
    ...data.locations.map((l) => ({ key: l, label: l })), { key: "__total", label: "Total" }];
  const rows = data.rows.map((r) => ({ description: r.description, packaging_class: r.packaging_class || "", ...r.cells, __total: r.total }));
  csvDownload(name, cols, rows);
}
function MatrixHeader({ data, onExport }: { data: MatrixResult; onExport: () => void }) {
  return (
    <div className="flex flex-wrap items-center justify-between gap-3">
      <div className="text-sm text-muted">{data.rows.length} descriptions · <span className="font-semibold text-fg">{fmtNum(data.grandTotal)}</span> units across {data.locations.length} rooms</div>
      <button onClick={onExport} className="flex items-center gap-1 rounded-lg border border-border px-3 py-1.5 text-xs hover:bg-bg"><Download size={14} /> CSV</button>
    </div>
  );
}

// ── Raw Materials: non-finished-goods pivot (description × room) ─────────────
// Raw Materials shows the standard site rooms plus Sea Can 5 and the Production
// Floor (component/detonator pools) — those extras are scoped to this tab only.
// RAW_MATERIAL_ROOMS is defined in lib/production.ts (imported) so the dashboard
// and the monthly export show the same locations (incl. Production Floor).
function RawMaterialsView({ items }: { items: InventoryItem[] }) {
  const data = useMemo(() => inventoryMatrix(items, false, RAW_MATERIAL_ROOMS, RAW_LOCATION_ALIASES), [items]);
  return (
    <Card><CardBody>
      <div className="mb-3 flex flex-wrap items-center justify-between gap-3">
        <div className="text-sm font-semibold text-fg">Raw materials on hand — by location</div>
        <MatrixHeader data={data} onExport={() => exportMatrix(`raw_materials_${today()}.csv`, data)} />
      </div>
      <MatrixTable data={data} maxH="78vh" />
    </CardBody></Card>
  );
}

// ── Financial Lookup: pivot by financial number across ALL rooms ─────────────
function FinancialLookupView({ items }: { items: InventoryItem[] }) {
  const data = useMemo(() => financialMatrix(items), [items]);
  const [q, setQ] = useState("");
  const filtered = useMemo(() => {
    const needle = q.trim().toLowerCase();
    const rows = needle ? data.rows.filter((r) => r.financial_no.toLowerCase().includes(needle) || r.description.toLowerCase().includes(needle)) : data.rows;
    const locations = data.locations.filter((l) => rows.some((r) => r.cells[l]));
    const colTotals: Record<string, number> = {};
    for (const l of locations) colTotals[l] = rows.reduce((s, r) => s + (r.cells[l] || 0), 0);
    return { locations, rows, colTotals, grandTotal: rows.reduce((s, r) => s + r.total, 0) };
  }, [data, q]);

  const exportCsv = () => {
    const cols: Col[] = [{ key: "financial_no", label: "Financial No" }, { key: "description", label: "Description" },
      ...filtered.locations.map((l) => ({ key: l, label: l })), { key: "__total", label: "Total" }];
    csvDownload(`financial_lookup_${today()}.csv`, cols, filtered.rows.map((r) => ({ financial_no: r.financial_no, description: r.description, ...r.cells, __total: r.total })));
  };

  return (
    <Card><CardBody>
      <div className="mb-3 flex flex-wrap items-center justify-between gap-3">
        <div>
          <div className="text-sm font-semibold text-fg">Financial number lookup — totals across all rooms</div>
          <div className="text-xs text-muted">{filtered.rows.length} of {data.rows.length} financial numbers · <span className="font-semibold text-fg">{fmtNum(filtered.grandTotal)}</span> units · Active stock</div>
        </div>
        <div className="flex items-center gap-2">
          <div className="relative">
            <Search size={14} className="absolute left-2.5 top-1/2 -translate-y-1/2 text-muted" />
            <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Financial number"
              className="w-64 rounded-lg border border-border bg-bg py-1.5 pl-8 pr-3 text-sm outline-none focus:border-accent" />
          </div>
          <button onClick={exportCsv} className="flex items-center gap-1 rounded-lg border border-border px-3 py-1.5 text-xs hover:bg-bg"><Download size={14} /> CSV</button>
        </div>
      </div>
      <FinancialTable data={filtered} />
    </CardBody></Card>
  );
}

function FinancialTable({ data }: { data: FinResult }) {
  const { locations, rows, colTotals, grandTotal } = data;
  if (!rows.length) return <div className="py-12 text-center text-sm text-muted">No financial-numbered stock matches.</div>;
  const cell = (n: number) => (n ? fmtNum(n) : "—");
  return (
    <div className="overflow-auto rounded-xl border border-border" style={{ maxHeight: "38rem" }}>
      <table className="w-full text-sm">
        <thead className="sticky top-0 z-10 bg-bg text-xs uppercase tracking-wide text-muted">
          <tr>
            <th className="sticky left-0 z-20 bg-bg px-3 py-2 text-left font-medium">Financial No</th>
            <th className="bg-bg px-3 py-2 text-left font-medium">Description</th>
            {locations.map((l) => <th key={l} className="whitespace-nowrap px-3 py-2 text-right font-medium">{l}</th>)}
            <th className="px-3 py-2 text-right font-semibold text-fg">Total</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((r, i) => (
            <tr key={i} className="border-t border-border hover:bg-bg/60">
              <td className="sticky left-0 z-10 whitespace-nowrap bg-surface px-3 py-2 font-medium text-fg">{r.financial_no}</td>
              <td className="whitespace-nowrap px-3 py-2 text-muted">{r.description}</td>
              {locations.map((l) => <td key={l} className="px-3 py-2 text-right tabular-nums text-muted">{cell(r.cells[l])}</td>)}
              <td className="px-3 py-2 text-right font-semibold tabular-nums text-fg">{fmtNum(r.total)}</td>
            </tr>
          ))}
        </tbody>
        <tfoot className="sticky bottom-0 bg-bg">
          <tr className="border-t-2 border-border">
            <td className="sticky left-0 z-10 bg-bg px-3 py-2 font-semibold text-fg">Total on site</td>
            <td className="bg-bg px-3 py-2" />
            {locations.map((l) => <td key={l} className="px-3 py-2 text-right font-semibold tabular-nums text-fg">{fmtNum(colTotals[l])}</td>)}
            <td className="px-3 py-2 text-right font-bold tabular-nums text-fg">{fmtNum(grandTotal)}</td>
          </tr>
        </tfoot>
      </table>
    </div>
  );
}

// ── Item History: full transaction trail for one box, pool, or product ───────
// Pick any item (a finished-goods/raw box, or a Pool like POOL-MS500-CR-001 in
// the Component Room) and see every Transaction_Log event against it over the
// sidebar date range — movements, quantity changes, pool increments/decrements,
// status changes, reprints. Lets Justin cross-check "what I'm being told" against
// the actual system record. A box is one QR; a pool is one QR; a product (e.g.
// "17ms detonators") is many QRs, so you can also roll up every matching box.
const HISTORY_TYPE_TONE = (t: string): "ok" | "warn" | "danger" | "muted" => {
  const u = t.toUpperCase();
  if (u.includes("DECREMENT") || u.includes("DESTROY") || u.includes("VOID")) return "danger";
  if (u.includes("INCREMENT") || u === "LABEL_CREATED") return "ok";
  if (u.includes("LOCATION") || u.includes("STATUS") || u.includes("MANUAL")) return "warn";
  return "muted";
};

function ItemHistoryView({ items, txns, range, rangeLabel }:
  { items: InventoryItem[]; txns: Transaction[]; range: DateRange; rangeLabel: string }) {
  const [q, setQ] = useState("");
  const [selectedQr, setSelectedQr] = useState<string | null>(null);
  const [showAll, setShowAll] = useState(false);
  const [newestFirst, setNewestFirst] = useState(true);
  const [allOpen, setAllOpen] = useState(false);   // the "everything in range" log below
  const [allQ, setAllQ] = useState("");

  // Matching items by QR / description / financial no / location / PO / customer.
  const needle = q.trim().toLowerCase();
  const matches = useMemo(() => {
    if (needle.length < 2) return [];
    return items.filter((i) => {
      const hay = [i.qr, i.description, i.financial_no, i.current_location, i.current_sub_location, i.po_number, i.customer, i.type]
        .map((s) => String(s || "").toLowerCase());
      return hay.some((h) => h.includes(needle));
    });
  }, [items, needle]);

  // One Inventory_Master row per QR (the current state of the selected item).
  const byQr = useMemo(() => { const m = new Map<string, InventoryItem>(); for (const i of items) if (!m.has(i.qr)) m.set(i.qr, i); return m; }, [items]);
  const selected = selectedQr ? byQr.get(selectedQr) || null : null;

  // Which QRs are in scope for the timeline.
  const scopeQrs = useMemo(() => {
    if (showAll) return new Set(matches.map((i) => i.qr));
    return new Set(selectedQr ? [selectedQr] : []);
  }, [showAll, matches, selectedQr]);

  // The events: this QR-set, within the sidebar date range, sorted.
  const events = useMemo(() => {
    if (!scopeQrs.size) return [];
    const rows = txns.filter((t) => scopeQrs.has(t.qr) && inRange(t, range));
    rows.sort((a, b) => {
      const ta = Date.parse(a.timestamp || "") || 0, tb = Date.parse(b.timestamp || "") || 0;
      return newestFirst ? tb - ta : ta - tb;
    });
    return rows;
  }, [txns, scopeQrs, range, newestFirst]);

  // Net quantity movement across Current_Quantity events in range (handy for pools).
  const qtyStats = useMemo(() => {
    const qrows = txns.filter((t) => scopeQrs.has(t.qr) && t.field === "Current_Quantity" && inRange(t, range));
    qrows.sort((a, b) => (Date.parse(a.timestamp || "") || 0) - (Date.parse(b.timestamp || "") || 0));
    if (!qrows.length) return null;
    const num = (s: string) => { const n = Number(String(s).replace(/[, ]/g, "")); return isNaN(n) ? 0 : n; };
    const startVal = num(qrows[0].old_value);
    const endVal = num(qrows[qrows.length - 1].new_value);
    let inc = 0, dec = 0;
    for (const r of qrows) { const d = num(r.new_value) - num(r.old_value); if (d > 0) inc += d; else dec += -d; }
    return { startVal, endVal, net: endVal - startVal, inc, dec, moves: qrows.length };
  }, [txns, scopeQrs, range]);

  const firstEv = events.length ? events[newestFirst ? events.length - 1 : 0] : null;
  const lastEv = events.length ? events[newestFirst ? 0 : events.length - 1] : null;

  function exportCsv() {
    const cols: Col[] = [
      { key: "timestamp", label: "Timestamp" }, { key: "qr", label: "QR" }, { key: "type", label: "Type" },
      { key: "field", label: "Field" }, { key: "old_value", label: "Old value" }, { key: "new_value", label: "New value" },
      { key: "reason", label: "Reason" }, { key: "user", label: "User" }, { key: "source", label: "Source" }, { key: "notes", label: "Notes" },
    ];
    const label = showAll ? `search_${needle.replace(/\W+/g, "-")}` : (selectedQr || "none");
    csvDownload(`item_history_${label}_${range.from}_to_${range.to}.csv`, cols,
      events.map((e) => ({ ...e, timestamp: fmtTime(e.timestamp) })) as unknown as Record<string, unknown>[]);
  }

  // "Everything in range" — every transaction in the sidebar date range, no item
  // filter, newest first, with an optional free-text filter. A whole-plant log for
  // the day/period, handy when something odd happened and you don't know the QR yet.
  const allInRange = useMemo(() => {
    const rows = txns.filter((t) => inRange(t, range));
    rows.sort((a, b) => (Date.parse(b.timestamp || "") || 0) - (Date.parse(a.timestamp || "") || 0));
    return rows;
  }, [txns, range]);
  const allFiltered = useMemo(() => {
    const n = allQ.trim().toLowerCase();
    if (!n) return allInRange;
    return allInRange.filter((t) => [t.qr, t.type, t.field, t.user, t.source, t.old_value, t.new_value, t.reason, t.notes]
      .some((s) => String(s || "").toLowerCase().includes(n)));
  }, [allInRange, allQ]);
  const ALL_CAP = 1000;
  function exportAll() {
    const cols: Col[] = [
      { key: "timestamp", label: "Timestamp" }, { key: "qr", label: "QR" }, { key: "type", label: "Type" },
      { key: "field", label: "Field" }, { key: "old_value", label: "Old value" }, { key: "new_value", label: "New value" },
      { key: "reason", label: "Reason" }, { key: "user", label: "User" }, { key: "source", label: "Source" }, { key: "notes", label: "Notes" },
    ];
    csvDownload(`all_transactions_${range.from}_to_${range.to}.csv`, cols,
      allFiltered.map((e) => ({ ...e, timestamp: fmtTime(e.timestamp) })) as unknown as Record<string, unknown>[]);
  }

  return (
    <>
      <Card><CardBody>
        <div className="mb-3 flex items-center gap-2 text-sm font-semibold text-fg"><History size={18} /> Item history &amp; audit trail</div>
        <p className="mb-4 max-w-3xl text-sm text-muted">
          Search for a box, a pool (e.g. <span className="font-mono text-fg">POOL-MS500-CR-001</span> in the Component Room), or a product,
          then see every movement and change recorded against it over the selected date range. Use it to check the system&apos;s record against
          what you&apos;re being told on the floor. Date range ({rangeLabel}) is set in the sidebar.
        </p>
        <div className="relative max-w-xl">
          <Search size={16} className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-muted" />
          <input autoFocus value={q} onChange={(e) => { setQ(e.target.value); setSelectedQr(null); setShowAll(false); }}
            placeholder="Search QR, description, financial no, location, PO or customer…"
            className="w-full rounded-lg border border-border bg-bg py-2 pl-9 pr-3 text-sm outline-none focus:border-accent" />
        </div>

        {needle.length >= 2 && (
          <div className="mt-3">
            <div className="mb-2 flex flex-wrap items-center gap-3 text-xs text-muted">
              <span>{matches.length} item(s) match &ldquo;{q.trim()}&rdquo;{matches.length > 200 ? " (showing first 200)" : ""}</span>
              {matches.length > 1 && (
                <button onClick={() => { setShowAll((v) => !v); setSelectedQr(null); }}
                  className={`inline-flex items-center gap-1 rounded-lg border px-2.5 py-1 font-medium ${showAll ? "border-accent bg-accent/10 text-accent" : "border-border hover:bg-bg"}`}>
                  <Boxes size={13} /> {showAll ? "Showing combined history" : `Combine all ${matches.length} boxes`}
                </button>
              )}
            </div>
            {!showAll && (
              <div className="max-h-64 overflow-auto rounded-xl border border-border">
                <table className="w-full min-w-[42rem] text-sm">
                  <thead className="sticky top-0 z-10 bg-bg text-xs uppercase tracking-wide text-muted">
                    <tr>
                      <th className="px-3 py-2 text-left font-medium">QR</th>
                      <th className="px-3 py-2 text-left font-medium">Description</th>
                      <th className="px-3 py-2 text-left font-medium">Type</th>
                      <th className="px-3 py-2 text-left font-medium">Location</th>
                      <th className="px-3 py-2 text-left font-medium">Status</th>
                      <th className="px-3 py-2 text-right font-medium">Qty</th>
                    </tr>
                  </thead>
                  <tbody>
                    {matches.slice(0, 200).map((i) => (
                      <tr key={i.qr} onClick={() => setSelectedQr(i.qr)}
                        className={`cursor-pointer border-t border-border hover:bg-bg/60 ${selectedQr === i.qr ? "bg-accent/10" : ""}`}>
                        <td className="whitespace-nowrap px-3 py-1.5 font-mono text-xs text-fg">{i.qr}</td>
                        <td className="whitespace-nowrap px-3 py-1.5 text-muted">{i.description}</td>
                        <td className="px-3 py-1.5"><span className="inline-flex items-center gap-1 text-xs text-muted"><span className="inline-block h-2 w-2 rounded-sm" style={{ background: TYPE_COLOURS[i.type] || TYPE_COLOURS.Unknown }} />{i.type}</span></td>
                        <td className="whitespace-nowrap px-3 py-1.5 text-muted">{i.current_location}{i.current_sub_location ? ` · ${i.current_sub_location}` : ""}</td>
                        <td className="px-3 py-1.5 text-muted">{i.status}</td>
                        <td className="px-3 py-1.5 text-right tabular-nums text-muted">{fmtNum(i.current_quantity)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        )}
      </CardBody></Card>

      {scopeQrs.size > 0 && (
        <>
          {/* Context header: the selected item, or the combined-search summary */}
          <Card><CardBody>
            {showAll ? (
              <div className="text-sm">
                <div className="font-semibold text-fg">Combined history — {matches.length} box(es) matching &ldquo;{q.trim()}&rdquo;</div>
                <div className="mt-0.5 text-xs text-muted">Every transaction across all matching items. Each row shows which QR it belongs to.</div>
              </div>
            ) : selected ? (
              <div className="grid grid-cols-2 gap-x-6 gap-y-1 text-sm sm:grid-cols-4">
                <div><div className="text-xs text-muted">QR</div><div className="font-mono text-xs text-fg">{selected.qr}</div></div>
                <div><div className="text-xs text-muted">Description</div><div className="text-fg">{selected.description}</div></div>
                <div><div className="text-xs text-muted">Type</div><div className="text-fg">{selected.type}</div></div>
                <div><div className="text-xs text-muted">Financial no</div><div className="text-fg">{selected.financial_no || "—"}</div></div>
                <div><div className="text-xs text-muted">Current location</div><div className="text-fg">{selected.current_location || "—"}{selected.current_sub_location ? ` · ${selected.current_sub_location}` : ""}</div></div>
                <div><div className="text-xs text-muted">Status</div><div className="text-fg">{selected.status}</div></div>
                <div><div className="text-xs text-muted">Current qty</div><div className="text-fg">{fmtNum(selected.current_quantity)}</div></div>
                <div><div className="text-xs text-muted">Customer / PO</div><div className="text-fg">{selected.customer || "—"}{selected.po_number ? ` · ${selected.po_number}` : ""}</div></div>
              </div>
            ) : null}
          </CardBody></Card>

          <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
            <Stat label="Events in range" value={fmtNum(events.length)} sub={rangeLabel} />
            <Stat label="Boxes in view" value={fmtNum(scopeQrs.size)} />
            <Stat label="First event" value={firstEv ? shortDay(dateKey(firstEv.timestamp)) : "—"} sub={firstEv ? fmtTime(firstEv.timestamp) : undefined} />
            <Stat label="Last event" value={lastEv ? shortDay(dateKey(lastEv.timestamp)) : "—"} sub={lastEv ? fmtTime(lastEv.timestamp) : undefined} />
          </div>

          {qtyStats && (
            <div className="grid grid-cols-2 gap-3 sm:grid-cols-5">
              <Stat label="Qty at range start" value={fmtNum(qtyStats.startVal)} />
              <Stat label="Qty at range end" value={fmtNum(qtyStats.endVal)} />
              <Stat label="Net change" value={`${qtyStats.net >= 0 ? "+" : ""}${fmtNum(qtyStats.net)}`} status={qtyStats.net < 0 ? "warn" : "ok"} />
              <Stat label="Total in" value={`+${fmtNum(qtyStats.inc)}`} status="ok" />
              <Stat label="Total out" value={`−${fmtNum(qtyStats.dec)}`} status={qtyStats.dec ? "warn" : undefined} />
            </div>
          )}

          <Card><CardBody>
            <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
              <div className="text-sm font-semibold text-fg">Transaction trail ({events.length})</div>
              <div className="flex items-center gap-2">
                <button onClick={() => setNewestFirst((v) => !v)} className="inline-flex items-center gap-1 rounded-lg border border-border px-2.5 py-1 text-xs hover:bg-bg">
                  <ArrowRightLeft size={13} /> {newestFirst ? "Newest first" : "Oldest first"}
                </button>
                <button onClick={exportCsv} disabled={!events.length} className="inline-flex items-center gap-1 rounded-lg border border-border px-2.5 py-1 text-xs hover:bg-bg disabled:opacity-50">
                  <Download size={13} /> CSV
                </button>
              </div>
            </div>
            {!events.length ? (
              <div className="py-10 text-center text-sm text-muted">No transactions for this item between {rangeLabel}. Widen the date range in the sidebar (try &ldquo;All&rdquo;).</div>
            ) : (
              <div className="overflow-x-auto rounded-xl border border-border">
                <table className="w-full min-w-[52rem] text-sm">
                  <thead className="sticky top-0 z-10 bg-bg text-xs uppercase tracking-wide text-muted">
                    <tr>
                      <th className="px-3 py-2 text-left font-medium">When</th>
                      {showAll && <th className="px-3 py-2 text-left font-medium">QR</th>}
                      <th className="px-3 py-2 text-left font-medium">Event</th>
                      <th className="px-3 py-2 text-left font-medium">Field</th>
                      <th className="px-3 py-2 text-left font-medium">Change</th>
                      <th className="px-3 py-2 text-left font-medium">User</th>
                      <th className="px-3 py-2 text-left font-medium">Reason / notes</th>
                    </tr>
                  </thead>
                  <tbody>
                    {events.map((e, i) => (
                      <tr key={i} className="border-t border-border align-top hover:bg-bg/60">
                        <td className="whitespace-nowrap px-3 py-1.5 text-muted">{fmtTime(e.timestamp)}</td>
                        {showAll && <td className="whitespace-nowrap px-3 py-1.5 font-mono text-xs text-muted">{e.qr}</td>}
                        <td className="px-3 py-1.5"><Badge tone={HISTORY_TYPE_TONE(e.type)}>{e.type}</Badge></td>
                        <td className="whitespace-nowrap px-3 py-1.5 text-muted">{e.field || "—"}</td>
                        <td className="whitespace-nowrap px-3 py-1.5 text-fg">
                          {e.old_value || e.new_value
                            ? <span className="tabular-nums"><span className="text-muted">{e.old_value || "∅"}</span> <span className="text-muted">→</span> <span className="font-medium">{e.new_value || "∅"}</span></span>
                            : "—"}
                        </td>
                        <td className="whitespace-nowrap px-3 py-1.5 text-muted">{e.user || e.source || "—"}</td>
                        <td className="px-3 py-1.5 text-muted">{[e.reason, e.notes].filter(Boolean).join(" · ") || "—"}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </CardBody></Card>
        </>
      )}

      {needle.length >= 2 && !matches.length && (
        <Card><CardBody><div className="py-8 text-center text-sm text-muted">No items match &ldquo;{q.trim()}&rdquo;. Try a QR, description word, financial number, or a location like &ldquo;Component Room&rdquo;.</div></CardBody></Card>
      )}
      {needle.length < 2 && (
        <Card><CardBody><div className="py-8 text-center text-sm text-muted">Start typing above to find an item. Examples: a QR, &ldquo;17ms&rdquo;, a financial number, or &ldquo;Component Room&rdquo; to see the pools there.</div></CardBody></Card>
      )}

      {/* Everything in the date range — the whole-plant log, no item filter */}
      <Card><CardBody>
        <button onClick={() => setAllOpen((v) => !v)} className="flex w-full items-center justify-between gap-2 text-left">
          <span className="flex items-center gap-2 text-sm font-semibold text-fg">
            <ArrowRightLeft size={16} /> All transactions in range — {rangeLabel}
            <span className="rounded-full bg-muted/10 px-2 py-0.5 text-xs font-medium text-muted">{fmtNum(allInRange.length)}</span>
          </span>
          <span className="text-xs text-muted">{allOpen ? "Hide ▲" : "Show ▼"}</span>
        </button>
        {allOpen && (
          <div className="mt-3">
            <div className="mb-3 flex flex-wrap items-center gap-2">
              <div className="relative flex-1 min-w-[12rem] max-w-md">
                <Search size={15} className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-muted" />
                <input value={allQ} onChange={(e) => setAllQ(e.target.value)} placeholder="Filter by QR, type, field, user, value…"
                  className="w-full rounded-lg border border-border bg-bg py-1.5 pl-9 pr-3 text-sm outline-none focus:border-accent" />
              </div>
              <span className="text-xs text-muted">{fmtNum(allFiltered.length)} shown{allFiltered.length > ALL_CAP ? ` (first ${ALL_CAP})` : ""}</span>
              <button onClick={exportAll} disabled={!allFiltered.length} className="inline-flex items-center gap-1 rounded-lg border border-border px-2.5 py-1 text-xs hover:bg-bg disabled:opacity-50">
                <Download size={13} /> CSV{allFiltered.length > ALL_CAP ? " (all)" : ""}
              </button>
            </div>
            {!allFiltered.length ? (
              <div className="py-8 text-center text-sm text-muted">No transactions in this range{allQ ? " matching that filter" : ""}. Widen the date range in the sidebar.</div>
            ) : (
              <div className="max-h-[32rem] overflow-auto rounded-xl border border-border">
                <table className="w-full min-w-[52rem] text-sm">
                  <thead className="sticky top-0 z-10 bg-bg text-xs uppercase tracking-wide text-muted">
                    <tr>
                      <th className="px-3 py-2 text-left font-medium">When</th>
                      <th className="px-3 py-2 text-left font-medium">QR</th>
                      <th className="px-3 py-2 text-left font-medium">Event</th>
                      <th className="px-3 py-2 text-left font-medium">Field</th>
                      <th className="px-3 py-2 text-left font-medium">Change</th>
                      <th className="px-3 py-2 text-left font-medium">User</th>
                      <th className="px-3 py-2 text-left font-medium">Reason / notes</th>
                    </tr>
                  </thead>
                  <tbody>
                    {allFiltered.slice(0, ALL_CAP).map((e, i) => (
                      <tr key={i} className="border-t border-border align-top hover:bg-bg/60">
                        <td className="whitespace-nowrap px-3 py-1.5 text-muted">{fmtTime(e.timestamp)}</td>
                        <td className="whitespace-nowrap px-3 py-1.5 font-mono text-xs text-muted">{e.qr}</td>
                        <td className="px-3 py-1.5"><Badge tone={HISTORY_TYPE_TONE(e.type)}>{e.type}</Badge></td>
                        <td className="whitespace-nowrap px-3 py-1.5 text-muted">{e.field || "—"}</td>
                        <td className="whitespace-nowrap px-3 py-1.5 text-fg">
                          {e.old_value || e.new_value
                            ? <span className="tabular-nums"><span className="text-muted">{e.old_value || "∅"}</span> <span className="text-muted">→</span> <span className="font-medium">{e.new_value || "∅"}</span></span>
                            : "—"}
                        </td>
                        <td className="whitespace-nowrap px-3 py-1.5 text-muted">{e.user || e.source || "—"}</td>
                        <td className="px-3 py-1.5 text-muted">{[e.reason, e.notes].filter(Boolean).join(" · ") || "—"}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        )}
      </CardBody></Card>
    </>
  );
}

// ── Destruction & Waste ──────────────────────────────────────────────────────
function DestructionView({ items, txns, contents, range, rangeLabel }:
  { items: InventoryItem[]; txns: Transaction[]; contents: BatchContent[]; range: DateRange; rangeLabel: string }) {
  const awaiting = useMemo(() => awaitingDestruction(items, contents), [items, contents]);
  const { batches, direct, lineItems } = useMemo(() => destroyedInRange(items, txns, contents, range.from, range.to), [items, txns, contents, range]);
  const waste = useMemo(() => wasteInRange(contents, range.from, range.to), [contents, range]);
  const consolidated = useMemo(() => consolidateDestroyed(lineItems), [lineItems]);
  const consolidatedByType = useMemo(() => consolidateDestroyedByType(lineItems), [lineItems]);
  const weigh = useMemo(() => weighWaste(txns, range.from, range.to), [txns, range]);
  const weighNetKg = weigh.reduce((s, w) => s + w.netKg, 0);
  const directConsolidated = useMemo(() => {
    const m = new Map<string, { item: string; reason: string; quantity: number; count: number }>();
    for (const d of direct) { const k = `${d.description}|${d.type}`; const e = m.get(k) || { item: d.description, reason: d.type, quantity: 0, count: 0 }; e.quantity += d.qty; e.count++; m.set(k, e); }
    return Array.from(m.values());
  }, [direct]);
  const [openBatch, setOpenBatch] = useState<string | null>(null);
  const openBatchLines = useMemo(() => lineItems.filter((c) => c.batch_qr === openBatch), [lineItems, openBatch]);

  const weighCols: Col[] = [
    { key: "at", label: "When", fmt: fmtTs }, { key: "item", label: "Item" },
    { key: "totalKg", label: "Total kg", num: true, fmt: (v) => Number(v).toFixed(1) },
    { key: "tareKg", label: "Tare kg", num: true, fmt: (v) => Number(v).toFixed(1) },
    { key: "netKg", label: "Net kg", num: true, fmt: (v) => Number(v).toFixed(1) },
    { key: "qty", label: "Qty", num: true, fmt: fmtQty }, { key: "unit", label: "Unit" }, { key: "user", label: "By" },
  ];

  // Consolidated month-end export: T1 destruction (split by reason) + direct
  // destructions + off-site weighed waste, one unified CSV for Melisa.
  function exportAll() {
    const cols: Col[] = [
      { key: "category", label: "Category" }, { key: "item", label: "Item" }, { key: "reason", label: "Reason" },
      { key: "unit", label: "Unit" }, { key: "quantity", label: "Quantity" }, { key: "weight_kg", label: "Weight (kg net)" },
      { key: "batches", label: "Batches" }, { key: "disposal", label: "Disposal" }, { key: "detail", label: "Detail" },
    ];
    const rows = [
      ...consolidatedByType.map((r) => ({ category: "NDT batch", item: r.item, reason: r.entryType, unit: r.unit, quantity: r.qty, weight_kg: "", batches: r.batches, disposal: "T1 destruction", detail: "" })),
      ...directConsolidated.map((r) => ({ category: "Direct destruction", item: r.item, reason: r.reason, unit: "", quantity: r.quantity, weight_kg: "", batches: r.count, disposal: "T1 destruction", detail: "" })),
      ...weigh.map((w) => ({ category: "Weighed waste", item: w.item, reason: "Waste weigh", unit: w.unit, quantity: w.qty, weight_kg: w.netKg, batches: "", disposal: "Burning grounds (off-site)", detail: w.detail })),
    ];
    csvDownload(`destruction_and_waste_${range.from}_to_${range.to}.csv`, cols, rows as unknown as Record<string, unknown>[]);
  }

  return (
    <>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="text-sm text-muted">Destroyed / waste shown for {rangeLabel} · awaiting list is live</div>
        <button onClick={exportAll}
          title="One CSV: T1 destruction (by reason) + direct destructions + off-site weighed waste"
          className="flex items-center gap-1.5 rounded-lg border border-accent bg-accent px-3 py-2 text-sm font-medium text-white hover:opacity-90">
          <Download size={15} /> Export all destruction &amp; waste (CSV)
        </button>
      </div>
      <div className="grid grid-cols-2 gap-4 lg:grid-cols-4">
        <Stat label="Awaiting destruction" value={awaiting.length} status={awaiting.length ? "warn" : "ok"} sub="NDT batches not yet destroyed" />
        <Stat label="Batches destroyed" value={batches.length} sub={rangeLabel} />
        <Stat label="Direct destructions" value={direct.length} sub="labels straight to T1" />
        <Stat label="Waste entries" value={waste.length} sub={rangeLabel} />
      </div>

      <Card className={awaiting.length ? "border-t-4 border-t-warn" : ""}><CardBody>
        <div className="mb-3 text-sm font-semibold text-fg">Awaiting destruction — NDT batches</div>
        <Grid maxH="20rem"
          cols={[
            { key: "qr", label: "Batch QR" }, { key: "line", label: "Line" },
            { key: "lines", label: "Items", num: true }, { key: "pieces", label: "Pieces", num: true, fmt: fmtQty },
            { key: "meters", label: "Metres", num: true, fmt: fmtQty }, { key: "opened", label: "Opened", fmt: fmtTs },
          ]}
          rows={awaiting as unknown as Record<string, unknown>[]} tone={() => "warn"} />
      </CardBody></Card>

      <div className="grid grid-cols-1 gap-6 xl:grid-cols-2">
        <Card><CardBody>
          <div className="mb-1 text-sm font-semibold text-fg">NDT batches destroyed · {rangeLabel}</div>
          <div className="mb-3 text-xs text-muted">Click a batch to see exactly what was in it.</div>
          <Grid maxH="22rem"
            cols={[
              { key: "at", label: "Destroyed", fmt: fmtTs }, { key: "qr", label: "Batch QR" }, { key: "line", label: "Line" },
              { key: "lines", label: "Items", num: true }, { key: "pieces", label: "Pieces", num: true, fmt: fmtQty },
              { key: "meters", label: "Metres", num: true, fmt: fmtQty }, { key: "destroyer", label: "By" },
            ]}
            rows={batches as unknown as Record<string, unknown>[]}
            onRowClick={(r) => setOpenBatch((cur) => (cur === r.qr ? null : (r.qr as string)))}
            activeRow={(r) => r.qr === openBatch} />
        </CardBody></Card>
        <Card><CardBody>
          <div className="mb-3 text-sm font-semibold text-fg">Direct destructions (labels → T1) · {rangeLabel}</div>
          <Grid maxH="22rem"
            cols={[
              { key: "at", label: "Destroyed", fmt: fmtTs }, { key: "qr", label: "Barcode" }, { key: "description", label: "Description" },
              { key: "type", label: "Type" }, { key: "qty", label: "Qty", num: true, fmt: fmtQty },
            ]}
            rows={direct as unknown as Record<string, unknown>[]} />
        </CardBody></Card>
      </div>

      {/* Drill-down: contents of the clicked batch */}
      {openBatch && (
        <Card className="border-t-4 border-t-accent"><CardBody>
          <div className="mb-3 flex items-center justify-between">
            <div className="text-sm font-semibold text-fg">Contents of batch <span className="font-mono">{openBatch}</span></div>
            <button onClick={() => setOpenBatch(null)} className="flex items-center gap-1 rounded-lg border border-border px-2 py-1.5 text-xs hover:bg-bg"><X size={14} /> Close</button>
          </div>
          <Grid maxH="24rem"
            cols={[
              { key: "item", label: "Item" }, { key: "quantity", label: "Qty", num: true, fmt: fmtQty },
              { key: "unit", label: "Unit" }, { key: "entry_type", label: "Entry type" }, { key: "logged_by", label: "Logged by" },
            ]}
            rows={openBatchLines as unknown as Record<string, unknown>[]} />
        </CardBody></Card>
      )}

      {/* Consolidated destruction report — one line per distinct item */}
      <Card><CardBody>
        <div className="mb-1 flex items-center justify-between">
          <div className="text-sm font-semibold text-fg">Consolidated destruction summary · {rangeLabel}</div>
          <button onClick={() => csvDownload(`destruction_summary_${today()}.csv`,
            [{ key: "item", label: "Item" }, { key: "entryType", label: "Reason" }, { key: "batches", label: "Batches" }, { key: "unit", label: "Unit" }, { key: "qty", label: "Total Qty" }],
            consolidatedByType as unknown as Record<string, unknown>[])}
            title="Exports one row per item per reason (Waste / QC / Production / …)"
            className="flex items-center gap-1 rounded-lg border border-border px-3 py-1.5 text-xs hover:bg-bg"><Download size={14} /> CSV (split by reason)</button>
        </div>
        <div className="mb-3 text-xs text-muted">Every distinct item destroyed across all batches in the period, quantities summed ({consolidated.length} item{consolidated.length === 1 ? "" : "s"}). Includes waste entries logged inside batches.</div>
        <Grid maxH="28rem"
          cols={[
            { key: "item", label: "Item" }, { key: "entryTypes", label: "Entry types" },
            { key: "batches", label: "Batches", num: true }, { key: "unit", label: "Unit" },
            { key: "qty", label: "Total Qty", num: true, fmt: fmtQty },
          ]}
          rows={consolidated as unknown as Record<string, unknown>[]} />
      </CardBody></Card>

      {/* Shock-tube / EZ-block waste weighed into bags — burned OFF-SITE, not T1 */}
      <Card><CardBody>
        <div className="mb-1 flex flex-wrap items-center justify-between gap-2">
          <div className="text-sm font-semibold text-fg">Weighed waste — shock tube / EZ block · {rangeLabel}</div>
          <button onClick={() => csvDownload(`weighed_waste_${today()}.csv`, weighCols, weigh.map((w) => ({ ...w, at: fmtTime(w.at) })))}
            className="flex items-center gap-1 rounded-lg border border-border px-3 py-1.5 text-xs hover:bg-bg"><Download size={14} /> CSV</button>
        </div>
        <div className="mb-3 text-xs text-muted">Bagged shock-tube / EZ-block waste, weighed and logged. <span className="font-medium text-fg">Not destroyed at T1</span> — burned off-site at the burning grounds. {weigh.length} weigh(s) · <span className="font-medium text-fg">{weighNetKg.toFixed(1)} kg</span> net.</div>
        <Grid maxH="24rem" cols={weighCols} rows={weigh as unknown as Record<string, unknown>[]} />
      </CardBody></Card>
    </>
  );
}

// ── Finished Goods: sellable stock pivot (colour-keyed) + shelf-age alerts ───
function FinishedGoodsView({ items, customer }: { items: InventoryItem[]; customer?: boolean }) {
  const data = useMemo(() => inventoryMatrix(items, true, SITE_ROOMS), [items]);
  const [pt, setPt] = useState<string>("all");
  const [q, setQ] = useState("");
  const filtered = useMemo(() => {
    const needle = q.trim().toLowerCase();
    const rows = data.rows.filter((r) => (pt === "all" || r.family === pt) && (!needle || r.description.toLowerCase().includes(needle)));
    const locations = data.locations.filter((l) => rows.some((r) => r.cells[l]));
    const colTotals: Record<string, number> = {};
    for (const l of locations) colTotals[l] = rows.reduce((s, r) => s + (r.cells[l] || 0), 0);
    return { locations, rows, colTotals, grandTotal: rows.reduce((s, r) => s + r.total, 0) };
  }, [data, pt, q]);

  // Held assemblies / partial cases parked in the holding bays (NDT Room) — e.g.
  // end-of-shift leftovers or test-failed assemblies. Loaded here so produced
  // stock that's off the floor but not yet boxed is still visible.
  const [holding, setHolding] = useState<HoldingContent[]>([]);
  useEffect(() => { api.holdingContents().then((r) => setHolding(r.items)).catch(() => {}); }, []);
  const heldBays = useMemo(() => {
    const m = new Map<string, HoldingContent[]>();
    for (const h of holding) { if (!h.item) continue; const k = h.holding_qr || "(unassigned)"; if (!m.has(k)) m.set(k, []); m.get(k)!.push(h); }
    return Array.from(m, ([bay, rows]) => ({ bay, rows: rows.slice().sort((a, b) => (Date.parse(b.timestamp || "") || 0) - (Date.parse(a.timestamp || "") || 0)) }))
      .sort((a, b) => a.bay.localeCompare(b.bay));
  }, [holding]);
  const heldTotal = useMemo(() => holding.reduce((s, h) => s + h.quantity, 0), [holding]);

  const aged = useMemo(() => agedFinishedGoods(items), [items]);
  const over12 = useMemo(() => aged.filter((b) => b.ageDays > 365), [aged]);
  const over24 = useMemo(() => aged.filter((b) => b.ageDays > 730), [aged]);
  const [filter, setFilter] = useState<null | "12" | "24">(null);
  const sumQty = (xs: AgedBox[]) => xs.reduce((s, b) => s + b.qty, 0);

  const list = filter === "24" ? over24 : filter === "12" ? over12 : [];
  const listCols: Col[] = [
    { key: "qr", label: "Barcode" }, { key: "description", label: "Description" }, { key: "product", label: "Product" },
    { key: "prod_date", label: "Produced", fmt: (v) => fmtDate(v as string) },
    { key: "ageMonths", label: "Age (mo)", num: true },
    { key: "location", label: "Location" }, { key: "qty", label: "Qty", num: true, fmt: fmtQty },
  ];

  const onHandByLocation = (
    <Card><CardBody>
      <div className="mb-3 flex flex-wrap items-center justify-between gap-3">
        <div className="text-sm font-semibold text-fg">Finished goods on hand — by location</div>
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-xs text-muted">What are you looking for?</span>
          <select value={pt} onChange={(e) => setPt(e.target.value)}
            className="rounded-lg border border-border bg-bg px-2 py-1.5 text-sm outline-none focus:border-accent">
            <option value="all">All product types</option>
            {["MS DUAL", "QS", "SILVER", "TITANIUM"].map((f) => <option key={f} value={f}>{f}</option>)}
          </select>
          <div className="relative">
            <Search size={14} className="absolute left-2.5 top-1/2 -translate-y-1/2 text-muted" />
            <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="length or delay — e.g. 12.0m, 25 / 500"
              className="w-64 rounded-lg border border-border bg-bg py-1.5 pl-8 pr-3 text-sm outline-none focus:border-accent" />
          </div>
          <button onClick={() => exportMatrix(`finished_goods_${today()}.csv`, filtered)}
            className="flex items-center gap-1 rounded-lg border border-border px-3 py-1.5 text-xs hover:bg-bg"><Download size={14} /> CSV</button>
        </div>
      </div>
      <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap gap-x-4 gap-y-1 text-xs">
          {Object.entries(FAMILY_COLOURS).map(([fam, col]) => (
            <span key={fam} className="flex items-center gap-1.5"><span className="inline-block h-2.5 w-2.5 rounded-sm" style={{ background: col }} /> {fam}</span>
          ))}
        </div>
        <div className="text-xs text-muted">{filtered.rows.length} of {data.rows.length} lines · <span className="font-semibold text-fg">{fmtNum(filtered.grandTotal)}</span> units</div>
      </div>
      <MatrixTable data={filtered} familyColours={FAMILY_COLOURS} maxH="78vh" />
    </CardBody></Card>
  );

  return (
    <>
      {/* On-hand by location goes first so the customer (FG-only) role sees sellable
          stock immediately; internal alerts/holding follow below. */}
      {onHandByLocation}

      {/* Shelf-age alerts are an internal/ops concern — hidden from the customer (FG-only) role. */}
      {!customer && (
      <div className="grid grid-cols-1 gap-4 md:grid-cols-3">
        <Stat label="Sellable finished goods" value={fmtNum(aged.length)} sub={`${fmtNum(sumQty(aged))} units · ${data.locations.length} rooms`} />
        <Stat label="Over 12 months" value={fmtNum(over12.length)} status={over12.length ? "warn" : "ok"}
          sub={`${fmtNum(sumQty(over12))} units · click to list`} onClick={() => setFilter(filter === "12" ? null : "12")} />
        <Stat label="Over 24 months — expired" value={fmtNum(over24.length)} status={over24.length ? "bad" : "ok"}
          sub={`${fmtNum(sumQty(over24))} units · cannot be sold · click to list`} onClick={() => setFilter(filter === "24" ? null : "24")} />
      </div>
      )}

      {!customer && filter && (
        <Card className={filter === "24" ? "border-t-4 border-t-danger" : "border-t-4 border-t-warn"}><CardBody>
          <div className="mb-3 flex items-center justify-between">
            <div className="flex items-center gap-2 text-sm font-semibold text-fg">
              <Clock size={16} className={filter === "24" ? "text-danger" : "text-warn"} />
              {filter === "24" ? "Expired — over 24 months old" : "Aging — over 12 months old"} ({list.length} boxes)
            </div>
            <div className="flex items-center gap-2">
              <button onClick={() => csvDownload(`finished_goods_over_${filter}mo_${today()}.csv`, listCols, list.map((b) => ({ ...b, prod_date: fmtDate(b.prod_date) })))}
                className="flex items-center gap-1 rounded-lg border border-border px-3 py-1.5 text-xs hover:bg-bg"><Download size={14} /> CSV</button>
              <button onClick={() => setFilter(null)} className="flex items-center gap-1 rounded-lg border border-border px-2 py-1.5 text-xs hover:bg-bg"><X size={14} /> Close</button>
            </div>
          </div>
          <Grid cols={listCols} rows={list as unknown as Record<string, unknown>[]} tone={() => (filter === "24" ? "bad" : "warn")} maxH="26rem" />
        </CardBody></Card>
      )}

      {!customer && heldBays.length > 0 && (
        <Card className="border-t-4 border-t-warn"><CardBody>
          <div className="mb-1 flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2 text-sm font-semibold text-fg">
              <Clock size={16} className="text-warn" /> In holding — NDT Room (partial cases &amp; held assemblies)
            </div>
            <div className="text-xs text-muted"><span className="font-semibold text-fg">{fmtNum(heldTotal)}</span> held across {heldBays.length} bay(s)</div>
          </div>
          <div className="mb-3 text-xs text-muted">Produced assemblies parked off the floor (end-of-shift leftovers, failed/awaiting retest, staged for destruction) — not yet boxed as finished goods, but the components are consumed. From the holding bays&apos; contents.</div>
          {heldBays.map(({ bay, rows }) => (
            <div key={bay} className="mb-3 rounded-xl border border-border">
              <div className="flex items-center justify-between border-b border-border bg-bg px-3 py-2 text-sm font-semibold text-fg">
                <span>{bay}</span>
                <span className="font-normal text-muted">{fmtNum(rows.reduce((s, h) => s + h.quantity, 0))} held · {rows.length} entr{rows.length === 1 ? "y" : "ies"}</span>
              </div>
              <div className="overflow-x-auto">
                <table className="w-full min-w-[40rem] text-sm">
                  <thead className="text-left text-xs uppercase tracking-wide text-muted">
                    <tr className="border-b border-border">
                      <th className="px-3 py-1.5 font-medium">Item</th>
                      <th className="px-3 py-1.5 font-medium">Line</th>
                      <th className="px-3 py-1.5 text-right font-medium">Qty</th>
                      <th className="px-3 py-1.5 font-medium">Logged</th>
                      <th className="px-3 py-1.5 font-medium">When</th>
                      <th className="px-3 py-1.5 font-medium">Notes</th>
                    </tr>
                  </thead>
                  <tbody>
                    {rows.map((h) => (
                      <tr key={h.entry_id || `${h.item}-${h.timestamp}`} className="border-b border-border/60">
                        <td className="px-3 py-1.5 font-medium text-fg">{h.item}</td>
                        <td className="px-3 py-1.5 text-muted">{h.line || "—"}</td>
                        <td className="px-3 py-1.5 text-right tabular-nums">{fmtNum(h.quantity)} <span className="text-muted">{h.unit}</span></td>
                        <td className="px-3 py-1.5 text-muted">{h.logged_by || "—"}</td>
                        <td className="px-3 py-1.5 text-muted">{fmtTime(h.timestamp)}</td>
                        <td className="px-3 py-1.5 text-muted">{h.notes || "—"}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          ))}
        </CardBody></Card>
      )}
    </>
  );
}

// ── Sales History: sold boxes, PO rollup, volume — within the date range ─────
function SalesHistoryView({ items, txns, range, rangeLabel, onSaved, onNavigate }:
  { items: InventoryItem[]; txns: Transaction[]; range: DateRange; rangeLabel: string; onSaved: () => void; onNavigate: (v: ViewId) => void }) {
  // This tab reads Inventory + Transactions LIVE (the gviz cache is unreliable
  // for PO on this sheet). Scoped to this view with a 20s timeout + fallback to
  // the gviz props, so it can NEVER hang or affect page loading elsewhere. Shows
  // gviz data instantly, then upgrades to live when it arrives.
  const [live, setLive] = useState<{ items: InventoryItem[]; txns: Transaction[] } | null>(null);
  const [liveTick, setLiveTick] = useState(0);
  const [liveLoading, setLiveLoading] = useState(false);
  const [liveError, setLiveError] = useState(false);
  useEffect(() => {
    if (!api.liveEnabled) return;
    let cancelled = false;
    setLiveLoading(true); setLiveError(false);
    const timeout = new Promise<never>((_, rej) => setTimeout(() => rej(new Error("timeout")), 45000));
    Promise.race([Promise.all([api.stockOnHandLive(), api.transactionsLive()]), timeout])
      .then((res) => {
        const [s, t] = res as [{ items: InventoryItem[] }, { items: Transaction[] }];
        if (!cancelled) { setLive({ items: s.items || [], txns: t.items || [] }); setLiveError(false); }
      })
      .catch(() => { if (!cancelled) setLiveError(true); /* keep gviz props */ })
      .finally(() => { if (!cancelled) setLiveLoading(false); });
    return () => { cancelled = true; };
  }, [liveTick]);
  const effItems = live?.items ?? items;
  const effTxns = live?.txns ?? txns;
  const refetchLive = () => setLiveTick((n) => n + 1);

  const events = useMemo(() => saleEvents(effItems, effTxns), [effItems, effTxns]);
  const sum = useMemo(() => salesSummary(events, range.from, range.to), [events, range]);

  // Issued BOLs (loaded lazily) → map every box QR to the BOL it shipped on, so
  // after a PO amendment we can prompt to reprint the affected document.
  const [bols, setBols] = useState<IssuedBol[]>([]);
  useEffect(() => { if (api.bolEnabled) api.bols().then((r) => setBols(r.items)).catch(() => {}); }, []);
  const bolByQr = useMemo(() => {
    const m = new Map<string, string>();
    for (const b of bols) b.box_qrs.split(",").map((s) => s.trim()).filter(Boolean).forEach((qr) => m.set(qr, b.bol_no));
    return m;
  }, [bols]);
  const bolsForQrs = (qrs: string[]) => Array.from(new Set(qrs.map((q) => bolByQr.get(q)).filter(Boolean) as string[]));

  // Boxes sold together with the clicked box: same day, sharing its current
  // customer AND PO state (e.g. all missing both). Includes the clicked box.
  const siblings = (e: SaleEvent) => events.filter((x) =>
    dateKey(x.at) === dateKey(e.at) && (x.customer || "") === (e.customer || "") && (x.po || "") === (e.po || ""));

  // ── Sale-amendment panel state (PO + customer) ──────────────────────────────
  const [amend, setAmend] = useState<SaleEvent | null>(null);
  const [poInput, setPoInput] = useState("");
  const [custInput, setCustInput] = useState("");
  const [applyBatch, setApplyBatch] = useState(true);
  const [editor, setEditor] = useState(() => { try { return localStorage.getItem("nairn_editor") || ""; } catch { return ""; } });
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [done, setDone] = useState<{ count: number; bols: string[]; po: boolean } | null>(null);

  function openAmend(e: SaleEvent) {
    setAmend(e); setPoInput(e.po || ""); setCustInput(e.customer || ""); setApplyBatch(true); setErr(null); setDone(null);
  }
  function closeAmend() { setAmend(null); setDone(null); setErr(null); }

  const targetQrs = amend ? (applyBatch ? Array.from(new Set(siblings(amend).map((s) => s.qr))) : [amend.qr]) : [];

  async function save() {
    if (!amend || (!poInput.trim() && !custInput.trim()) || !editor.trim()) return;
    setBusy(true); setErr(null);
    try {
      try { localStorage.setItem("nairn_editor", editor.trim()); } catch { /* ignore */ }
      const r = await api.amendSale(targetQrs, { po: poInput.trim(), customer: custInput.trim() }, editor.trim());
      setDone({ count: r.updated, bols: bolsForQrs(targetQrs), po: !!poInput.trim() });
      refetchLive();   // pull the change back LIVE so it shows immediately
      onSaved();       // also refresh parent feeds (BOL picker, etc.)
    } catch (e) { setErr(e instanceof Error ? e.message : String(e)); }
    finally { setBusy(false); }
  }

  // Orphaned sales (missing PO or customer) across ALL dates — so they're
  // discoverable even when sold outside the current date-range filter.
  const needsAttn = (e: SaleEvent) => !String(e.po ?? "").trim() || !String(e.customer ?? "").trim();
  const orphansAll = useMemo(() => events.filter(needsAttn), [events]);
  const [showAll, setShowAll] = useState(false);
  const [missingOnly, setMissingOnly] = useState(false);
  const baseEvents = showAll ? events : sum.events;
  const displayEvents = missingOnly ? baseEvents.filter(needsAttn) : baseEvents;

  // ── Off-site boxes WITHOUT a sales record — the correction queue ─────────────
  const offOrphans = useMemo(() => offSiteWithoutSale(effItems, effTxns), [effItems, effTxns]);
  const offKey = offOrphans.map((o) => o.qr).join(",");
  const [selFix, setSelFix] = useState<Set<string>>(new Set());
  const [poFix, setPoFix] = useState("");
  const [custFix, setCustFix] = useState("");
  const [fixBusy, setFixBusy] = useState(false);
  const [fixErr, setFixErr] = useState<string | null>(null);
  const [fixDone, setFixDone] = useState<{ count: number } | null>(null);
  useEffect(() => {
    setSelFix(new Set(offOrphans.map((o) => o.qr)));            // default: select all
    const pos = Array.from(new Set(offOrphans.map((o) => o.po).filter(Boolean)));
    const custs = Array.from(new Set(offOrphans.map((o) => o.customer).filter(Boolean)));
    setPoFix(pos.length === 1 ? pos[0] : "");                    // prefill when unambiguous
    setCustFix(custs.length === 1 ? custs[0] : "");
    setFixDone(null); setFixErr(null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [offKey]);
  const toggleFix = (qr: string) => setSelFix((s) => { const n = new Set(s); n.has(qr) ? n.delete(qr) : n.add(qr); return n; });
  const fixCount = offOrphans.filter((o) => selFix.has(o.qr)).length;
  async function fixSave() {
    const qrs = offOrphans.map((o) => o.qr).filter((q) => selFix.has(q));
    if (!qrs.length || !editor.trim()) return;
    setFixBusy(true); setFixErr(null);
    try {
      try { localStorage.setItem("nairn_editor", editor.trim()); } catch { /* ignore */ }
      const r = await api.amendSale(qrs, { po: poFix.trim(), customer: custFix.trim(), markSold: true }, editor.trim());
      setFixDone({ count: r.updated });
      refetchLive();   // pull the change back LIVE so corrected boxes appear immediately
      onSaved();       // also refresh parent feeds
    } catch (e) { setFixErr(e instanceof Error ? e.message : String(e)); }
    finally { setFixBusy(false); }
  }

  const poCols: Col[] = [
    { key: "po", label: "PO number" }, { key: "customer", label: "Customer" },
    { key: "boxes", label: "Boxes", num: true, fmt: fmtQty }, { key: "volume", label: "Volume (units)", num: true, fmt: fmtQty },
  ];
  const logCols: Col[] = [
    { key: "at", label: "Sold", fmt: fmtTs }, { key: "qr", label: "Barcode" }, { key: "description", label: "Description" },
    { key: "product", label: "Product" }, { key: "qty", label: "Qty", num: true, fmt: fmtQty },
    { key: "po", label: "PO", fmt: (v) => (String(v ?? "").trim() ? String(v) : "— add —") },
    { key: "customer", label: "Customer", fmt: (v) => (String(v ?? "").trim() ? String(v) : "— add —") },
  ];

  return (
    <>
      {/* ── Correction queue: off-site boxes with no sales record ────────────── */}
      {offOrphans.length > 0 && (
        <Card className="border-t-4 border-t-danger"><CardBody>
          <div className="mb-1 flex items-center gap-2 text-sm font-semibold text-danger">
            <AlertTriangle size={18} /> {fmtNum(offOrphans.length)} off-site box(es) without a sales record
          </div>
          <div className="mb-3 text-xs text-muted">Moved Off-Site but never recorded as a sale. Select them, set the PO/customer, and mark them Sold — they&apos;ll then appear in the pipeline below. Fully audited.</div>
          {fixDone ? (
            <div className="flex items-center gap-2 rounded-xl border border-ok/40 bg-ok/10 p-3 text-sm font-medium text-ok">
              <CheckCircle2 size={16} /> Marked {fixDone.count} box(es) sold — they now appear in the sales pipeline below.
            </div>
          ) : (
            <>
              <div className="mb-3 overflow-auto rounded-xl border border-border" style={{ maxHeight: "18rem" }}>
                <table className="w-full text-sm">
                  <thead className="sticky top-0 bg-bg text-left text-xs uppercase tracking-wide text-muted">
                    <tr>
                      <th className="px-3 py-2"><input type="checkbox" checked={selFix.size === offOrphans.length && offOrphans.length > 0}
                        onChange={(e) => setSelFix(e.target.checked ? new Set(offOrphans.map((o) => o.qr)) : new Set())} /></th>
                      <th className="px-3 py-2 font-medium">Off-site</th>
                      <th className="px-3 py-2 font-medium">Barcode</th>
                      <th className="px-3 py-2 font-medium">Description</th>
                      <th className="px-3 py-2 text-right font-medium">Qty</th>
                      <th className="px-3 py-2 font-medium">PO</th>
                      <th className="px-3 py-2 font-medium">Customer</th>
                      <th className="px-3 py-2 font-medium">Moved by</th>
                    </tr>
                  </thead>
                  <tbody>
                    {offOrphans.map((o) => (
                      <tr key={o.qr} className="cursor-pointer border-t border-border hover:bg-bg/60" onClick={() => toggleFix(o.qr)}>
                        <td className="px-3 py-2"><input type="checkbox" checked={selFix.has(o.qr)} onChange={() => toggleFix(o.qr)} onClick={(e) => e.stopPropagation()} /></td>
                        <td className="whitespace-nowrap px-3 py-2 text-muted">{fmtTime(o.at)}</td>
                        <td className="px-3 py-2 font-mono text-xs">{o.qr}</td>
                        <td className="px-3 py-2">{o.description}</td>
                        <td className="px-3 py-2 text-right tabular-nums">{fmtNum(o.qty)}</td>
                        <td className="px-3 py-2">{o.po || "—"}</td>
                        <td className="px-3 py-2">{o.customer || "—"}</td>
                        <td className="px-3 py-2 text-muted">{o.movedBy || "—"}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              <div className="flex flex-wrap items-end gap-3">
                <div>
                  <div className="mb-1 text-xs font-semibold uppercase tracking-wide text-muted">PO number</div>
                  <input value={poFix} onChange={(e) => setPoFix(e.target.value)} placeholder="e.g. PO40149"
                    className="w-48 rounded-lg border border-border bg-bg px-3 py-2 text-sm outline-none focus:border-accent" />
                </div>
                <div>
                  <div className="mb-1 text-xs font-semibold uppercase tracking-wide text-muted">Customer</div>
                  <input value={custFix} onChange={(e) => setCustFix(e.target.value)} placeholder="customer"
                    className="w-48 rounded-lg border border-border bg-bg px-3 py-2 text-sm outline-none focus:border-accent" />
                </div>
                <div>
                  <div className="mb-1 text-xs font-semibold uppercase tracking-wide text-muted">Your name / initials</div>
                  <input value={editor} onChange={(e) => setEditor(e.target.value)} placeholder="for the audit log"
                    className="w-40 rounded-lg border border-border bg-bg px-3 py-2 text-sm outline-none focus:border-accent" />
                </div>
                <button onClick={fixSave} disabled={fixBusy || !fixCount || !editor.trim() || !api.bolEnabled}
                  className="rounded-lg border border-accent bg-accent px-4 py-2 text-sm font-medium text-white hover:opacity-90 disabled:opacity-50">
                  {fixBusy ? "Saving…" : `Mark sold & assign → ${fixCount} box(es)`}
                </button>
              </div>
              {!api.bolEnabled && <div className="mt-2 text-xs text-warn">Write-back endpoint not configured (NEXT_PUBLIC_BOL_API) — correction disabled.</div>}
              {fixErr && <div className="mt-2 flex items-center gap-2 text-sm text-danger"><AlertCircle size={15} /> {fixErr}</div>}
              <div className="mt-3 text-xs text-muted">Writes a Sold record + PO/customer per selected box and logs it (STATUS_CHANGE / PO_UPDATE / CUSTOMER_UPDATE). Leave PO/customer blank to leave unchanged.</div>
            </>
          )}
        </CardBody></Card>
      )}

      <div className="flex flex-wrap items-center gap-2 text-sm text-muted">
        Showing {rangeLabel}
        {live ? <span className="rounded bg-ok/10 px-1.5 py-0.5 text-xs font-medium text-ok">live data · PO up to date</span>
          : liveLoading ? <span className="text-xs">· loading live data…</span>
          : liveError ? <span className="rounded bg-danger/10 px-1.5 py-0.5 text-xs font-medium text-danger">live read failed — showing cached (click Refresh)</span>
          : null}
        {live && <button onClick={refetchLive} className="text-xs underline hover:text-fg">re-check</button>}
      </div>
      <div className="grid grid-cols-2 gap-4 lg:grid-cols-4">
        <Stat label="Volume sold" value={fmtNum(sum.volume)} sub="units" />
        <Stat label="Boxes sold" value={fmtNum(sum.boxes)} />
        <Stat label="PO numbers" value={sum.byPo.length} />
        <Stat label="Customers" value={sum.customers.length} sub={sum.customers.join(", ") || "—"} />
      </div>

      {orphansAll.length > 0 && !(showAll && missingOnly) && (
        <Card className="border-t-4 border-t-warn"><CardBody>
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-2 text-sm font-semibold text-warn">
              <AlertTriangle size={18} /> {fmtNum(orphansAll.length)} sold box(es) across all dates are missing a PO or customer.
            </div>
            <button onClick={() => { setShowAll(true); setMissingOnly(true); }}
              className="rounded-lg border border-warn bg-warn/10 px-3 py-1.5 text-xs font-medium text-warn hover:bg-warn/20">
              Review all missing (ignore date filter)
            </button>
          </div>
          <div className="mt-1 text-xs text-muted">These may be outside the current date range. Reviewing shows every sale missing a PO or customer, regardless of the sidebar dates.</div>
        </CardBody></Card>
      )}

      <Card><CardBody>
        <div className="mb-3 text-sm font-semibold text-fg">Sales by PO</div>
        <Grid cols={poCols} rows={sum.byPo as unknown as Record<string, unknown>[]} maxH="20rem" />
      </CardBody></Card>

      {/* ── PO amendment panel ──────────────────────────────────────────────── */}
      {amend && (
        <Card className="border-t-4 border-t-accent"><CardBody>
          <div className="mb-3 flex items-center justify-between">
            <div className="text-sm font-semibold text-fg">Amend sale (PO &amp; customer) — <span className="font-mono">{amend.qr}</span></div>
            <button onClick={closeAmend} className="flex items-center gap-1 rounded-lg border border-border px-2 py-1.5 text-xs hover:bg-bg"><X size={14} /> Close</button>
          </div>
          <div className="mb-4 grid grid-cols-2 gap-x-6 gap-y-1 text-sm md:grid-cols-4">
            <div><span className="text-muted">Description</span><div className="font-medium text-fg">{amend.description || "—"}</div></div>
            <div><span className="text-muted">Product</span><div className="font-medium text-fg">{amend.product || "—"}</div></div>
            <div><span className="text-muted">Qty</span><div className="font-medium text-fg">{fmtNum(amend.qty)}</div></div>
            <div><span className="text-muted">Sold</span><div className="font-medium text-fg">{fmtTime(amend.at)}</div></div>
            <div><span className="text-muted">Customer</span><div className="font-medium text-fg">{amend.customer || "—"}</div></div>
            <div><span className="text-muted">Current PO</span><div className="font-medium text-fg">{amend.po || "— none —"}</div></div>
          </div>

          {done ? (
            <div className="rounded-xl border border-ok/40 bg-ok/10 p-4 text-sm">
              <div className="flex items-center gap-2 font-semibold text-ok"><CheckCircle2 size={16} /> Updated {done.count} box(es){poInput.trim() ? ` · PO “${poInput.trim()}”` : ""}{custInput.trim() ? ` · customer “${custInput.trim()}”` : ""}.</div>
              {done.po && done.bols.length > 0 ? (
                <div className="mt-2 text-fg">
                  {done.bols.join(", ")} already shipped these boxes. Reprint from the Bill of Lading tab to pick up the new PO — the document derives it live from the boxes.
                  <div className="mt-2"><button onClick={() => onNavigate("bol")} className="inline-flex items-center gap-1 rounded-lg border border-accent bg-accent px-3 py-1.5 text-xs font-medium text-white hover:opacity-90"><FileText size={13} /> Go to Bill of Lading</button></div>
                </div>
              ) : done.count === 0 ? <div className="mt-1 text-muted">Nothing to change — those values were already set.</div> : null}
            </div>
          ) : (
            <>
              <div className="flex flex-wrap items-end gap-3">
                <div>
                  <div className="mb-1 text-xs font-semibold uppercase tracking-wide text-muted">PO number</div>
                  <input value={poInput} onChange={(e) => setPoInput(e.target.value)} placeholder="e.g. 4500123456" autoFocus
                    className="w-56 rounded-lg border border-border bg-bg px-3 py-2 text-sm outline-none focus:border-accent" />
                </div>
                <div>
                  <div className="mb-1 text-xs font-semibold uppercase tracking-wide text-muted">Customer</div>
                  <input value={custInput} onChange={(e) => setCustInput(e.target.value)} placeholder="customer name"
                    className="w-56 rounded-lg border border-border bg-bg px-3 py-2 text-sm outline-none focus:border-accent" />
                </div>
                <div>
                  <div className="mb-1 text-xs font-semibold uppercase tracking-wide text-muted">Your name / initials</div>
                  <input value={editor} onChange={(e) => setEditor(e.target.value)} placeholder="for the audit log"
                    className="w-44 rounded-lg border border-border bg-bg px-3 py-2 text-sm outline-none focus:border-accent" />
                </div>
                <button onClick={save} disabled={busy || (!poInput.trim() && !custInput.trim()) || !editor.trim() || !api.bolEnabled}
                  className="rounded-lg border border-accent bg-accent px-4 py-2 text-sm font-medium text-white hover:opacity-90 disabled:opacity-50">
                  {busy ? "Saving…" : `Save to ${targetQrs.length} box(es)`}
                </button>
              </div>
              <label className="mt-3 flex cursor-pointer items-center gap-2 text-sm text-fg">
                <input type="checkbox" checked={applyBatch} onChange={(e) => setApplyBatch(e.target.checked)} />
                Apply to all boxes sold in this batch ({siblings(amend).length} box(es): same day, same current customer &amp; PO)
              </label>
              {poInput.trim() && bolsForQrs(targetQrs).length > 0 && (
                <div className="mt-2 text-xs text-warn">Heads-up: {bolsForQrs(targetQrs).join(", ")} already shipped {targetQrs.length > 1 ? "some of these boxes" : "this box"} — you&apos;ll be prompted to reprint after saving.</div>
              )}
              {!api.bolEnabled && <div className="mt-2 text-xs text-warn">Write-back endpoint not configured (NEXT_PUBLIC_BOL_API) — amendment is disabled.</div>}
              {err && <div className="mt-2 flex items-center gap-2 text-sm text-danger"><AlertCircle size={15} /> {err}</div>}
              <div className="mt-3 text-xs text-muted">Writes to inventory and logs an audited PO_UPDATE / CUSTOMER_UPDATE per changed box. Leave a field blank to leave it unchanged.</div>
            </>
          )}
        </CardBody></Card>
      )}

      <Card><CardBody>
        <div className="mb-3 flex flex-wrap items-center justify-between gap-3">
          <div>
            <div className="text-sm font-semibold text-fg">Sale log ({fmtNum(displayEvents.length)} boxes)</div>
            <div className="text-xs text-muted">Click a row to add or amend its PO number &amp; customer. Amber = missing PO or customer. {showAll ? "Showing all dates." : `Showing ${rangeLabel}.`}</div>
          </div>
          <div className="flex flex-wrap items-center gap-3 text-xs">
            <label className="flex cursor-pointer items-center gap-1.5 text-fg">
              <input type="checkbox" checked={showAll} onChange={(e) => setShowAll(e.target.checked)} /> all dates
            </label>
            <label className="flex cursor-pointer items-center gap-1.5 text-fg">
              <input type="checkbox" checked={missingOnly} onChange={(e) => setMissingOnly(e.target.checked)} /> only missing PO/customer
            </label>
            <button onClick={() => csvDownload(`sales_${today()}.csv`, logCols, displayEvents.map((e) => ({ ...e, at: fmtTime(e.at) })))}
              className="flex items-center gap-1 rounded-lg border border-border px-3 py-1.5 hover:bg-bg"><Download size={14} /> CSV</button>
          </div>
        </div>
        <Grid cols={logCols} rows={displayEvents as unknown as Record<string, unknown>[]} maxH="30rem"
          onRowClick={(r) => openAmend(r as unknown as SaleEvent)}
          activeRow={(r) => !!amend && r.qr === amend.qr && r.at === amend.at}
          tone={(r) => (String(r.po ?? "").trim() && String(r.customer ?? "").trim() ? undefined : "warn")} />
      </CardBody></Card>
    </>
  );
}

// Blend a hex colour toward white by (1-amt) — a solid pale tint for row backgrounds.
function tint(hex: string, amt: number) {
  const h = hex.replace("#", "");
  const mix = (c: number) => Math.round(c * amt + 255 * (1 - amt));
  return `rgb(${mix(parseInt(h.slice(0, 2), 16))}, ${mix(parseInt(h.slice(2, 4), 16))}, ${mix(parseInt(h.slice(4, 6), 16))})`;
}

// Pivot table: sticky header + sticky description column + a totals footer.
// When familyColours is supplied, rows are tinted/keyed by product family.
function MatrixTable({ data, familyColours, maxH = "38rem" }: { data: MatrixResult; familyColours?: Record<string, string>; maxH?: string }) {
  const { locations, rows, colTotals, grandTotal } = data;
  if (!rows.length) return <div className="py-12 text-center text-sm text-muted">No stock for this category.</div>;
  const cell = (n: number) => (n ? fmtNum(n) : "—");
  // Finished-goods rows are split by DG class — show a tight Class column so the
  // split is visible (and so same-variant/different-class lines don't look dup'd).
  const showClass = rows.some((r) => r.packaging_class);
  // Colour the badge by hazard division: 1.1B (mass explosion) = red, 1.4B =
  // amber, 1.4S (safest) = green. Anything else stays neutral.
  const classBadge = (c: string) =>
    c === "1.1B" ? "border-danger text-danger bg-danger/10"
    : c === "1.4B" ? "border-warn text-warn bg-warn/10"
    : c === "1.4S" ? "border-ok text-ok bg-ok/10"
    : "border-border text-muted";
  return (
    <div className="overflow-auto rounded-xl border border-border" style={{ maxHeight: maxH }}>
      <table className="w-full text-sm">
        <thead className="sticky top-0 z-10 bg-bg text-xs uppercase tracking-wide text-muted">
          <tr>
            <th className="sticky left-0 z-20 bg-bg px-3 py-2 text-left font-medium">Description</th>
            {showClass && <th className="whitespace-nowrap px-2 py-2 text-left font-medium">Class</th>}
            {locations.map((l) => <th key={l} className="whitespace-nowrap px-3 py-2 text-right font-medium">{l}</th>)}
            <th className="px-3 py-2 text-right font-semibold text-fg">Total</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((r, i) => {
            const col = r.family && familyColours ? familyColours[r.family] : undefined;
            const bg = col ? tint(col, 0.16) : undefined;
            return (
              <tr key={i} className="border-t border-border" style={bg ? { background: bg } : undefined}>
                <td className="sticky left-0 z-10 whitespace-nowrap px-3 py-2 font-medium text-fg"
                  style={{ background: bg || "rgb(var(--surface))", borderLeft: col ? `3px solid ${col}` : undefined }}>
                  {r.description}
                </td>
                {showClass && <td className="whitespace-nowrap px-2 py-2">{r.packaging_class
                  ? <span className={`rounded border px-1 text-[10px] font-bold ${classBadge(r.packaging_class)}`}>{r.packaging_class}</span>
                  : <span className="text-muted">—</span>}</td>}
                {locations.map((l) => <td key={l} className="px-3 py-2 text-right tabular-nums text-muted">{cell(r.cells[l])}</td>)}
                <td className="px-3 py-2 text-right font-semibold tabular-nums text-fg">{fmtNum(r.total)}</td>
              </tr>
            );
          })}
        </tbody>
        <tfoot className="sticky bottom-0 bg-bg">
          <tr className="border-t-2 border-border">
            <td className="sticky left-0 z-10 bg-bg px-3 py-2 font-semibold text-fg">Total on site</td>
            {showClass && <td className="bg-bg px-2 py-2" />}
            {locations.map((l) => <td key={l} className="px-3 py-2 text-right font-semibold tabular-nums text-fg">{fmtNum(colTotals[l])}</td>)}
            <td className="px-3 py-2 text-right font-bold tabular-nums text-fg">{fmtNum(grandTotal)}</td>
          </tr>
        </tfoot>
      </table>
    </div>
  );
}

// ── Weekly / monthly cap reconciliation ──────────────────────────────────────
// Top of the Reconciliation tab. A mass balance per cap/shell for a selected week
// or month, folding in the holding bays — built to catch a variance the week it
// happens. Caps must balance to zero (no tolerance). See lib/capRecon.ts.
type CapPeriodKind = "this-month" | "last-month" | "this-week" | "last-week" | "custom";

const keyToUTC = (key: string) => new Date(`${key}T00:00:00Z`);
const utcToKey = (d: Date) => d.toISOString().slice(0, 10);
function addDaysKey(key: string, n: number): string { const d = keyToUTC(key); d.setUTCDate(d.getUTCDate() + n); return utcToKey(d); }
function mondayOfWeek(key: string): string { const d = keyToUTC(key); const dow = d.getUTCDay(); return addDaysKey(key, -(dow === 0 ? 6 : dow - 1)); }

function capPeriodRange(kind: CapPeriodKind, cFrom: string, cTo: string, today: string): { from: string; to: string; label: string } {
  const ym = today.slice(0, 7);
  if (kind === "this-month") return { from: `${ym}-01`, to: today, label: `This month (${shortDay(`${ym}-01`)}–${shortDay(today)})` };
  if (kind === "last-month") {
    const [y, m] = ym.split("-").map(Number);
    const lm = m === 1 ? `${y - 1}-12` : `${y}-${String(m - 1).padStart(2, "0")}`;
    const days = new Date(Date.UTC(Number(lm.slice(0, 4)), Number(lm.slice(5)) , 0)).getUTCDate();
    return { from: `${lm}-01`, to: `${lm}-${String(days).padStart(2, "0")}`, label: `Last month (${new Date(`${lm}-01T00:00:00Z`).toLocaleDateString("en-GB", { month: "long", year: "numeric", timeZone: "UTC" })})` };
  }
  if (kind === "this-week") { const mon = mondayOfWeek(today); return { from: mon, to: today, label: `This week (${shortDay(mon)}–${shortDay(today)})` }; }
  if (kind === "last-week") { const mon = addDaysKey(mondayOfWeek(today), -7); const sun = addDaysKey(mon, 6); return { from: mon, to: sun, label: `Last week (${shortDay(mon)}–${shortDay(sun)})` }; }
  const from = cFrom <= cTo ? cFrom : cTo, to = cFrom <= cTo ? cTo : cFrom;
  return { from, to, label: `${shortDay(from)}–${shortDay(to)}` };
}

const vcls = (v: number | null) => (v == null ? "text-muted" : Math.abs(v) <= 0.5 ? "text-ok" : Math.abs(v) >= 50 ? "text-danger font-semibold" : "text-warn font-semibold");

function CapReconPanel({ items, txns, contents }: { items: InventoryItem[]; txns: Transaction[]; contents: BatchContent[] }) {
  const today = todayKey();
  const [holding, setHolding] = useState<HoldingContent[]>([]);
  useEffect(() => { api.holdingContents().then((r) => setHolding(r.items)).catch(() => {}); }, []);

  const [kind, setKind] = useState<CapPeriodKind>("this-month");
  const [cFrom, setCFrom] = useState(dayKeyOffset(-28));
  const [cTo, setCTo] = useState(today);
  const { from, to, label } = capPeriodRange(kind, cFrom, cTo, today);
  const range = useMemo(() => ({ from, to }), [from, to]);

  const recvIdx = useMemo(() => indexReceived(items, txns, { type: "RAW_MATERIAL" }), [items, txns]);
  const received = useMemo(() => {
    const m = new Map<string, number>();
    for (const d of recvIdx.days) {
      if (d.day < from || d.day > to) continue;
      const day = recvIdx.byDay.get(d.day);
      if (!day) continue;
      for (const r of day.rows) m.set(capKey(r.description), (m.get(capKey(r.description)) || 0) + r.quantity);
    }
    return m;
  }, [recvIdx, from, to]);

  const recon = useMemo(() => capRecon(items, txns, contents, holding, received, range, today), [items, txns, contents, holding, received, range, today]);
  const hf = useMemo(() => holdingFlows(holding, range, today), [holding, range, today]);

  const [selCap, setSelCap] = useState("");
  useEffect(() => {
    if (selCap && recon.rows.some((r) => r.desc === selCap)) return;
    const first = recon.rows.find((r) => r.status === "variance") || recon.rows[0];
    setSelCap(first ? first.desc : "");
  }, [recon.rows]); // eslint-disable-line react-hooks/exhaustive-deps
  const trace = useMemo(() => (selCap ? capDailyTrace(items, txns, contents, holding, selCap, range) : []), [selCap, items, txns, contents, holding, range]);

  const staleHeld = hf.rows.filter((r) => r.ageDays > HOLDING_STALE_DAYS);

  function exportCsv() {
    const head = ["Item", "Financial no.", "Opening", "Received", "Production", "Destruction", "Holding (net)", "Expected", "On-hand", "Variance", "Status", "Flags"];
    const lines = recon.rows.map((r) => [r.desc, r.financialNo, r.opening, r.received, r.production, r.destruction, r.holdingNet, r.expected, r.onHand ?? "", r.variance ?? "", r.status, r.flags.join("; ")]);
    const csv = [head, ...lines].map((row) => row.map((c) => `"${String(c).replace(/"/g, '""')}"`).join(",")).join("\n");
    const url = URL.createObjectURL(new Blob([csv], { type: "text/csv" }));
    const a = document.createElement("a"); a.href = url; a.download = `cap_recon_${from}_to_${to}.csv`; a.click(); URL.revokeObjectURL(url);
  }

  const n = (v: number | null, zero = "0") => (v == null ? "—" : Math.abs(v) < 0.5 ? zero : fmtNum(Math.round(v)));
  const PERIODS: { k: CapPeriodKind; label: string }[] = [
    { k: "this-week", label: "This week" }, { k: "last-week", label: "Last week" },
    { k: "this-month", label: "This month" }, { k: "last-month", label: "Last month" }, { k: "custom", label: "Custom" },
  ];

  return (
    <Card className={`border-t-4 ${recon.allBalanced ? "border-t-ok" : "border-t-danger"}`}><CardBody>
      <div className="mb-3 flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-2 text-sm font-semibold text-fg"><Scale size={18} className="text-accent" /> Cap reconciliation — {label}</div>
        <div className="flex flex-wrap items-center gap-1.5">
          {PERIODS.map((p) => (
            <button key={p.k} onClick={() => setKind(p.k)}
              className={`rounded-lg border px-2.5 py-1 text-xs ${kind === p.k ? "border-accent bg-accent/10 text-fg font-medium" : "border-border text-muted hover:bg-bg"}`}>{p.label}</button>
          ))}
          <button onClick={exportCsv} className="flex items-center gap-1 rounded-lg border border-border px-2.5 py-1 text-xs hover:bg-bg"><Download size={13} /> CSV</button>
        </div>
      </div>
      {kind === "custom" && (
        <div className="mb-3 flex flex-wrap items-center gap-2 text-xs text-muted">
          <span>From</span><input type="date" value={cFrom} max={today} onChange={(e) => e.target.value && setCFrom(e.target.value)} className="rounded-lg border border-border bg-bg px-2 py-1 outline-none focus:border-accent" />
          <span>to</span><input type="date" value={cTo} max={today} onChange={(e) => e.target.value && setCTo(e.target.value)} className="rounded-lg border border-border bg-bg px-2 py-1 outline-none focus:border-accent" />
        </div>
      )}

      {/* Summary strip */}
      <div className={`mb-3 grid grid-cols-2 gap-3 rounded-xl border p-3 lg:grid-cols-4 ${recon.allBalanced ? "border-ok/40 bg-ok/5" : "border-danger/40 bg-danger/5"}`}>
        <div><div className="text-xs text-muted">Caps in scope</div><div className="text-xl font-semibold tabular-nums text-fg">{recon.inScope}</div></div>
        <div><div className="text-xs text-muted">Balanced</div><div className="text-xl font-semibold tabular-nums text-ok">{recon.balanced}</div></div>
        <div><div className="text-xs text-muted">With variance</div><div className={`text-xl font-semibold tabular-nums ${recon.withVariance ? "text-danger" : "text-ok"}`}>{recon.withVariance}</div></div>
        <div><div className="text-xs text-muted">Net variance</div><div className={`text-xl font-semibold tabular-nums ${Math.abs(recon.netVariance) <= 0.5 ? "text-ok" : "text-danger"}`}>{signed(Math.round(recon.netVariance))}</div></div>
      </div>
      {recon.allBalanced
        ? <div className="mb-3 flex items-center gap-2 text-sm font-medium text-ok"><CheckCircle2 size={16} /> Every cap balances for {label}.</div>
        : <div className="mb-3 flex items-center gap-2 text-sm font-medium text-danger"><AlertTriangle size={16} /> {recon.withVariance} cap(s) out of balance — zero tolerance. Click a row to trace the day it entered.</div>}

      {/* Recon table */}
      <div className="overflow-x-auto">
        <table className="w-full min-w-[60rem] text-sm">
          <thead className="text-left text-xs uppercase tracking-wide text-muted">
            <tr className="border-b border-border">
              <th className="py-1.5 pr-2 font-medium">Item</th>
              <th className="px-2 py-1.5 text-right font-medium">Opening</th>
              <th className="px-2 py-1.5 text-right font-medium">Received</th>
              <th className="px-2 py-1.5 text-right font-medium">Production</th>
              <th className="px-2 py-1.5 text-right font-medium">Destruction</th>
              <th className="px-2 py-1.5 text-right font-medium" title="Components parked in the holding bays this period (BOM-converted)">Holding (net)</th>
              <th className="px-2 py-1.5 text-right font-medium">Expected</th>
              <th className="px-2 py-1.5 text-right font-medium">On-hand</th>
              <th className="px-2 py-1.5 text-right font-medium">Variance</th>
              <th className="px-2 py-1.5 font-medium">Status</th>
            </tr>
          </thead>
          <tbody>
            {recon.rows.map((r) => (
              <tr key={r.desc} onClick={() => setSelCap(r.desc)}
                className={`cursor-pointer border-b border-border/60 last:border-0 hover:bg-bg/60 ${selCap === r.desc ? "bg-accent/5" : ""}`}>
                <td className="py-1.5 pr-2"><div className="text-fg">{r.desc.replace(/^Detonator - /, "")}</div><div className="font-mono text-[10px] text-muted">{r.financialNo || "—"}</div></td>
                <td className="px-2 py-1.5 text-right tabular-nums">{n(r.opening)}</td>
                <td className="px-2 py-1.5 text-right tabular-nums">{n(r.received, "—")}</td>
                <td className="px-2 py-1.5 text-right tabular-nums">{n(r.production, "—")}</td>
                <td className="px-2 py-1.5 text-right tabular-nums">{n(r.destruction, "—")}</td>
                <td className="px-2 py-1.5 text-right tabular-nums">{r.holdingNet ? n(r.holdingNet) : "—"}</td>
                <td className="px-2 py-1.5 text-right tabular-nums">{n(r.expected)}</td>
                <td className="px-2 py-1.5 text-right tabular-nums">{n(r.onHand)}</td>
                <td className={`px-2 py-1.5 text-right tabular-nums ${vcls(r.variance)}`}>{r.variance == null ? "—" : signed(Math.round(r.variance))}</td>
                <td className="px-2 py-1.5">{r.status === "balanced"
                  ? <span className="rounded border border-ok/40 bg-ok/10 px-1.5 py-0.5 text-[10px] font-medium text-ok">Balanced</span>
                  : <span className="rounded border border-danger/40 bg-danger/10 px-1.5 py-0.5 text-[10px] font-medium text-danger" title={r.flags.join(" · ")}>Variance</span>}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      {/* Holding bay panel */}
      <div className="mt-4 rounded-xl border border-border p-3">
        <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2 text-sm font-semibold text-fg"><Clock size={15} className="text-warn" /> Holding bays — parked assemblies (converted to components)</div>
          <div className="text-xs text-muted">{hf.perBay.map((b) => `${b.bay.replace(/^HOLD-/, "")}: ${fmtNum(b.components)} comp`).join(" · ") || "empty"}{staleHeld.length ? ` · ${staleHeld.length} not signed out (>${HOLDING_STALE_DAYS}d)` : ""}</div>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full min-w-[46rem] text-xs">
            <thead className="text-left uppercase tracking-wide text-muted">
              <tr className="border-b border-border">
                <th className="py-1 pr-2 font-medium">Bay</th><th className="px-2 py-1 font-medium">Parked</th>
                <th className="px-2 py-1 font-medium">Item</th><th className="px-2 py-1 text-right font-medium">Qty</th>
                <th className="px-2 py-1 font-medium">→ Components</th><th className="px-2 py-1 text-right font-medium">Age</th>
                <th className="px-2 py-1 font-medium">By</th><th className="px-2 py-1 font-medium">Notes</th>
              </tr>
            </thead>
            <tbody>
              {hf.rows.map((h, i) => (
                <tr key={h.bay + i} className="border-b border-border/50 last:border-0">
                  <td className="py-1 pr-2 text-muted">{h.bay.replace(/^HOLD-/, "")}</td>
                  <td className="px-2 py-1 text-muted">{fmtDate(h.at)}</td>
                  <td className="px-2 py-1 text-fg">{h.item}</td>
                  <td className="px-2 py-1 text-right tabular-nums">{fmtNum(h.qty)}</td>
                  <td className="px-2 py-1 text-muted">{h.mapped ? h.components.map((c) => `${fmtNum(c.qty)}× ${c.desc.replace(/^Detonator - /, "")}`).join(", ") : <span className="text-warn">unmapped</span>}</td>
                  <td className={`px-2 py-1 text-right tabular-nums ${h.ageDays > HOLDING_STALE_DAYS ? "text-warn font-medium" : "text-muted"}`}>{h.ageDays}d</td>
                  <td className="px-2 py-1 text-muted">{h.loggedBy || "—"}</td>
                  <td className="px-2 py-1 text-muted">{h.notes || "—"}</td>
                </tr>
              ))}
              {!hf.rows.length && <tr><td colSpan={8} className="py-3 text-center text-muted">No items in the holding bays.</td></tr>}
            </tbody>
          </table>
        </div>
      </div>

      {/* Day-by-day trace */}
      <div className="mt-4 rounded-xl border border-accent/30 p-3">
        <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
          <div className="text-sm font-semibold text-fg">Day-by-day trace{selCap ? ` — ${selCap.replace(/^Detonator - /, "")}` : ""}</div>
          <select value={selCap} onChange={(e) => setSelCap(e.target.value)}
            className="rounded-lg border border-border bg-bg px-2 py-1 text-sm outline-none focus:border-accent">
            {recon.rows.map((r) => <option key={r.desc} value={r.desc}>{r.desc.replace(/^Detonator - /, "")}</option>)}
          </select>
        </div>
        <div className="mb-2 text-xs text-muted">The day the <b className="text-fg">running</b> column moves is the day to investigate — it accumulates manual corrections and components newly parked (the two things that shouldn&apos;t happen silently).</div>
        {!trace.length ? <div className="py-4 text-center text-sm text-muted">No movements for {selCap.replace(/^Detonator - /, "")} in {label}.</div> : (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[46rem] text-xs">
              <thead className="text-left uppercase tracking-wide text-muted">
                <tr className="border-b border-border">
                  <th className="py-1 pr-2 font-medium">Day</th><th className="px-2 py-1 text-right font-medium">Issued</th>
                  <th className="px-2 py-1 text-right font-medium">Returned</th><th className="px-2 py-1 text-right font-medium">Production</th>
                  <th className="px-2 py-1 text-right font-medium">Destruction</th><th className="px-2 py-1 text-right font-medium">Holding in</th>
                  <th className="px-2 py-1 text-right font-medium">Corrections</th><th className="px-2 py-1 text-right font-medium">Running</th>
                </tr>
              </thead>
              <tbody>
                {trace.map((d) => (
                  <tr key={d.day} className="border-b border-border/50 last:border-0">
                    <td className="py-1 pr-2 text-fg">{shortDay(d.day)}</td>
                    <td className="px-2 py-1 text-right tabular-nums text-muted">{d.issued ? fmtNum(Math.round(d.issued)) : "—"}</td>
                    <td className="px-2 py-1 text-right tabular-nums text-muted">{d.returned ? fmtNum(Math.round(d.returned)) : "—"}</td>
                    <td className="px-2 py-1 text-right tabular-nums text-muted">{d.production ? fmtNum(Math.round(d.production)) : "—"}</td>
                    <td className="px-2 py-1 text-right tabular-nums text-muted">{d.destruction ? fmtNum(Math.round(d.destruction)) : "—"}</td>
                    <td className="px-2 py-1 text-right tabular-nums text-warn">{d.holdingIn ? fmtNum(Math.round(d.holdingIn)) : "—"}</td>
                    <td className={`px-2 py-1 text-right tabular-nums ${d.corrections ? "text-danger font-medium" : "text-muted"}`}>{d.corrections ? signed(Math.round(d.corrections)) : "—"}</td>
                    <td className={`px-2 py-1 text-right tabular-nums ${Math.abs(d.running) > 0.5 ? "text-danger font-semibold" : "text-muted"}`}>{signed(Math.round(d.running))}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      <div className="mt-3 text-xs leading-relaxed text-muted">
        <b className="text-fg">Mass balance:</b> Opening + Received − Production − Destruction − Holding(net) = Expected; Variance = On-hand − Expected (must be 0). Internal component-room→floor transfers aren&apos;t terms (they don&apos;t change the total). <b className="text-fg">Manual corrections are deliberately not a term</b> — a phantom correction pushes on-hand above Expected and shows as variance instead of hiding. Opening/On-hand are reconstructed from the log; the month-end snapshot is the locked anchor going forward. Riotronic X / Copper Shell 1.4S share one pool, so they reconcile as the combined shell (no part number on pools).
      </div>
    </CardBody></Card>
  );
}

// ── Reconciliation ───────────────────────────────────────────────────────────
// Month-end explosives balance — issued to production vs produced (finished
// goods) + destroyed (NDT), per component, with the manual-adjustment audit
// columns kept visible. Replaces the old calc-vs-actual pool scan check.
function ReconView({ items, txns, contents, range, rangeLabel }:
  { items: InventoryItem[]; txns: Transaction[]; contents: BatchContent[]; range: DateRange; rangeLabel: string }) {
  const bal = useMemo(() => explosivesBalance(items, txns, contents, range, todayKey()), [items, txns, contents, range]);
  const t = {
    consumedFg: bal.classes.reduce((s, c) => s + c.consumedFg, 0),
    destroyedNdt: bal.classes.reduce((s, c) => s + c.destroyedNdt, 0),
    closing: bal.classes.reduce((s, c) => s + c.closing, 0),
    corrections: bal.classes.reduce((s, c) => s + c.corrections, 0),
  };

  // Daily drill-down: pick a component (or click a row) → day-by-day pool ledger
  // + NDT batch codes, for tracing where a month-end discrepancy enters.
  const variants = useMemo(() => bal.classes.flatMap((c) => c.rows.map((r) => ({ cls: r.cls, key: r.variantKey, label: r.variant, unit: r.unit }))), [bal]);
  const [selKey, setSelKey] = useState("");
  useEffect(() => {
    if (selKey && variants.some((v) => `${v.cls}|||${v.key}` === selKey)) return;
    const all = bal.classes.flatMap((c) => c.rows);
    const first = all.find((r) => r.flags.length) || all[0];
    setSelKey(first ? `${first.cls}|||${first.variantKey}` : "");
  }, [variants]); // eslint-disable-line react-hooks/exhaustive-deps
  const sel = variants.find((v) => `${v.cls}|||${v.key}` === selKey) || null;
  const ledger = useMemo(() => sel ? componentDailyLedger(items, txns, contents, sel.cls as BalanceClass, sel.key, range) : [], [sel, items, txns, contents, range]);
  const pick = (r: ComponentBalance) => setSelKey(`${r.cls}|||${r.variantKey}`);

  return (
    <>
      <CapReconPanel items={items} txns={txns} contents={contents} />

      <div className="text-sm text-muted">Explosives balance for <b className="text-fg">{rangeLabel}</b> — each component reconciled through the flow: issued to production → consumed into finished goods or destroyed (NDT). Figures per the transaction log + NDT batch contents.</div>

      {bal.flaggedCount > 0 ? (
        <Card className="border-t-4 border-t-danger"><CardBody className="flex items-center gap-3 font-semibold text-danger">
          <AlertTriangle size={20} /> {bal.flaggedCount} component(s) flagged — negative/impossible stock, a large manual correction, or the ledger not matching live stock. Investigate below.
        </CardBody></Card>
      ) : (
        <Card className="border-t-4 border-t-ok"><CardBody className="flex items-center gap-3 font-semibold text-ok">
          <CheckCircle2 size={20} /> No balance anomalies for {rangeLabel} — every tracked component reconciles.
        </CardBody></Card>
      )}

      <div className="grid grid-cols-2 gap-4 lg:grid-cols-4">
        <Stat label="Consumed → finished goods" value={fmtNum(t.consumedFg)} sub={`backflush · ${bal.totalVariants} component(s)`} />
        <Stat label="Destroyed (NDT)" value={fmtNum(t.destroyedNdt)} sub="NDT batch contents" />
        <Stat label="On hand (period end)" value={fmtNum(t.closing)} sub="reconstructed closing stock" />
        <Stat label="Manual corrections" value={signed(t.corrections)} status={t.corrections ? "warn" : "ok"} sub="reconcile / correction" />
      </div>

      {bal.classes.map((c) => <BalanceClassCard key={c.cls} c={c} selKey={selKey} onPick={pick} />)}

      {/* Daily drill-down ledger */}
      <Card className="border-t-4 border-t-accent"><CardBody>
        <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
          <div className="text-sm font-semibold text-fg">Day-by-day ledger</div>
          <select value={selKey} onChange={(e) => setSelKey(e.target.value)}
            className="rounded-lg border border-border bg-bg px-2 py-1.5 text-sm outline-none focus:border-accent">
            {bal.classes.map((c) => (
              <optgroup key={c.cls} label={c.cls}>
                {c.rows.map((r) => <option key={r.variantKey} value={`${r.cls}|||${r.variantKey}`}>{r.variant}</option>)}
              </optgroup>
            ))}
          </select>
        </div>
        <div className="mb-3 text-xs text-muted"><b className="text-fg">Issued to production</b> = net shells off the component room (onto the floor adds, returns subtract, any reason) · <b className="text-fg">Production</b> = made into finished goods that day · <b className="text-fg">NDT</b> = destroyed that day (hover for batch codes). Tip: click any component row above to load it here.</div>
        {!sel ? <div className="py-6 text-center text-sm text-muted">Pick a component.</div>
          : ledger.length === 0 ? <div className="py-6 text-center text-sm text-muted">No movements for {sel.label} in {rangeLabel}.</div>
          : <DailyLedgerTable rows={ledger} unit={sel.unit} />}
      </CardBody></Card>

      <Card><CardBody className="text-xs leading-relaxed text-muted">
        <b className="text-fg">How to read this.</b> For each component: <b>Opening</b> + <b>In</b> − <b>→ Finished goods</b> − <b>Destroyed</b> ± <b>Corrections</b> − <b>Out</b> = <b>Closing</b> — the ledger always ties Opening→Closing (it is the transaction log).
        {" "}<b>→ Finished goods</b> is the production backflush (clean); <b>Destroyed (NDT)</b> is from the NDT batch contents (an independent source, shown for cross-reference).
        {" "}<b>In</b> and <b>Out</b> are gross pool movements and <i>include internal pool-to-pool relocations</i>, so treat them as upper bounds, not pure issue/consumption.
        {" "}The reliable &ldquo;something is missing&rdquo; signals are the <b className="text-danger">flags</b>: <i>negative stock</i> (more consumed/destroyed than ever existed — impossible), <i>large correction</i> (a count had to be manually overridden), and <i>ledger ≠ live stock</i> (reconstructed closing doesn&apos;t match the sheet&apos;s current quantity). EZ-blocks/bushings have no separate NDT line (destroyed inside a detonator assembly), so their Destroyed (NDT) is 0 by design.
      </CardBody></Card>
    </>
  );
}

const bnum = (v: number, zero = "—") => (Math.abs(v) < 0.5 ? zero : fmtNum(Math.round(v)));

function BalanceClassCard({ c, selKey, onPick }: { c: ClassBalance; selKey: string; onPick: (r: ComponentBalance) => void }) {
  return (
    <Card className={c.flagged ? "border-t-4 border-t-danger" : ""}><CardBody>
      <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
        <div className="text-sm font-semibold text-fg">{c.cls} <span className="font-normal text-muted">· {c.rows.length} variant(s) · in {c.unit}</span></div>
        <div className="flex items-center gap-2 text-xs">
          <span className="text-muted">→ finished goods <b className="text-fg">{bnum(c.consumedFg, "0")}</b> · destroyed <b className="text-fg">{bnum(c.destroyedNdt, "0")}</b> · on hand <b className="text-fg">{bnum(c.closing, "0")}</b></span>
          {c.flagged > 0 ? <Badge tone="danger">{c.flagged} flagged</Badge> : <Badge tone="ok">clear</Badge>}
        </div>
      </div>
      <div className="overflow-x-auto">
        <table className="w-full min-w-[46rem] text-sm">
          <thead className="text-left text-xs uppercase tracking-wide text-muted">
            <tr className="border-b border-border">
              <th className="py-1.5 pr-2 font-medium">Component</th>
              <th className="px-2 py-1.5 text-right font-medium">Opening</th>
              <th className="px-2 py-1.5 text-right font-medium" title="Gross pool inflow, incl. internal transfers">In</th>
              <th className="px-2 py-1.5 text-right font-medium">→ Fin. goods</th>
              <th className="px-2 py-1.5 text-right font-medium">Destroyed (NDT)</th>
              <th className="px-2 py-1.5 text-right font-medium">Corrections</th>
              <th className="px-2 py-1.5 text-right font-medium" title="Gross pool outflow excl. finished goods, incl. internal transfers">Out</th>
              <th className="px-2 py-1.5 text-right font-medium">Closing</th>
              <th className="px-2 py-1.5 font-medium">Flags</th>
            </tr>
          </thead>
          <tbody>
            {c.rows.map((r) => <BalanceRow key={r.variant} r={r} selected={`${r.cls}|||${r.variantKey}` === selKey} onPick={onPick} />)}
            <tr className="border-t-2 border-border font-semibold text-fg">
              <td className="py-1.5 pr-2">Class total</td>
              <td className="px-2 py-1.5 text-right tabular-nums">{bnum(c.opening, "0")}</td>
              <td className="px-2 py-1.5 text-right tabular-nums">{bnum(c.issued, "0")}</td>
              <td className="px-2 py-1.5 text-right tabular-nums">{bnum(c.consumedFg, "0")}</td>
              <td className="px-2 py-1.5 text-right tabular-nums">{bnum(c.destroyedNdt, "0")}</td>
              <td className="px-2 py-1.5 text-right tabular-nums">{c.corrections ? signed(Math.round(c.corrections)) : "—"}</td>
              <td className="px-2 py-1.5 text-right tabular-nums">{bnum(c.otherOut, "0")}</td>
              <td className="px-2 py-1.5 text-right tabular-nums">{bnum(c.closing, "0")}</td>
              <td></td>
            </tr>
          </tbody>
        </table>
      </div>
    </CardBody></Card>
  );
}

function BalanceRow({ r, selected, onPick }: { r: ComponentBalance; selected: boolean; onPick: (r: ComponentBalance) => void }) {
  const flagged = r.flags.length > 0;
  return (
    <tr onClick={() => onPick(r)} title="Show day-by-day ledger"
      className={`cursor-pointer border-b border-border/60 hover:bg-bg ${selected ? "bg-accent/10" : flagged ? "bg-danger/5" : ""}`}>
      <td className="py-1.5 pr-2">{r.variant}{r.pools > 1 ? <span className="text-muted"> · {r.pools} pools</span> : ""}</td>
      <td className="px-2 py-1.5 text-right tabular-nums text-muted">{bnum(r.opening)}</td>
      <td className="px-2 py-1.5 text-right tabular-nums">{bnum(r.issued)}</td>
      <td className="px-2 py-1.5 text-right tabular-nums">{bnum(r.consumedFg)}</td>
      <td className="px-2 py-1.5 text-right tabular-nums">{bnum(r.destroyedNdt)}</td>
      <td className={`px-2 py-1.5 text-right tabular-nums ${r.corrections ? "text-warn" : ""}`}>{r.corrections ? signed(Math.round(r.corrections)) : "—"}</td>
      <td className="px-2 py-1.5 text-right tabular-nums text-muted">{bnum(r.otherOut)}</td>
      <td className={`px-2 py-1.5 text-right tabular-nums font-medium ${r.closing < -0.5 ? "text-danger" : "text-fg"}`}>{bnum(r.closing, "0")}</td>
      <td className="px-2 py-1.5">
        {flagged && <span className="inline-flex flex-wrap gap-1">{r.flags.map((f) => <Badge key={f} tone="danger">{f}</Badge>)}</span>}
      </td>
    </tr>
  );
}

function DailyLedgerTable({ rows, unit }: { rows: DayLedger[]; unit: string }) {
  const sum = (f: (r: DayLedger) => number) => rows.reduce((s, r) => s + f(r), 0);
  const u = unit === "m" ? " (m)" : "";
  return (
    <div className="overflow-x-auto">
      <table className="w-full min-w-[32rem] text-sm">
        <thead className="text-left text-xs uppercase tracking-wide text-muted">
          <tr className="border-b border-border">
            <th className="py-1.5 pr-2 font-medium">Day</th>
            <th className="px-3 py-1.5 text-right font-medium" title="Net shells to production: onto the floor adds, returned to the component room subtracts (any reason)">Issued to production{u}</th>
            <th className="px-3 py-1.5 text-right font-medium" title="Consumed into finished goods (backflush)">Production</th>
            <th className="px-3 py-1.5 text-right font-medium" title="Destroyed in NDT batches — hover for batch codes">NDT</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => {
            const ndtTitle = r.ndtEntries.map((e) => `${e.batch || "?"} — ${fmtNum(Math.round(e.qty))} (${e.entry})`).join("\n") || undefined;
            return (
              <tr key={r.day} className="border-b border-border/60">
                <td className="py-1.5 pr-2 font-medium text-fg">{shortDay(r.day)}</td>
                <td className="px-3 py-1.5 text-right tabular-nums">{r.issued ? signed(Math.round(r.issued)) : "—"}</td>
                <td className="px-3 py-1.5 text-right tabular-nums">{r.production ? fmtNum(Math.round(r.production)) : "—"}</td>
                <td className="px-3 py-1.5 text-right tabular-nums" title={ndtTitle}>
                  {r.ndt ? <span className="underline decoration-dotted">{fmtNum(Math.round(r.ndt))}</span> : "—"}
                </td>
              </tr>
            );
          })}
          <tr className="border-t-2 border-border font-semibold text-fg">
            <td className="py-1.5 pr-2">Total</td>
            <td className="px-3 py-1.5 text-right tabular-nums">{(() => { const v = sum((r) => r.issued); return v ? signed(Math.round(v)) : "0"; })()}</td>
            <td className="px-3 py-1.5 text-right tabular-nums">{bnum(sum((r) => r.production), "0")}</td>
            <td className="px-3 py-1.5 text-right tabular-nums">{bnum(sum((r) => r.ndt), "0")}</td>
          </tr>
        </tbody>
      </table>
    </div>
  );
}

// ── Maintenance Stores ───────────────────────────────────────────────────────
function MaintenanceView({ items }: { items: InventoryItem[] }) {
  const [search, setSearch] = useState("");
  const spares = useMemo(() => maintenancePools(items), [items]);
  const df = useMemo(() => {
    const q = search.trim().toLowerCase();
    return spares.filter((i) => !q || i.qr.toLowerCase().includes(q) || i.description.toLowerCase().includes(q) || i.current_sub_location.toLowerCase().includes(q));
  }, [spares, search]);

  const cols: Col[] = [
    { key: "qr", label: "QR" }, { key: "description", label: "Part" },
    { key: "current_quantity", label: "Qty", num: true, fmt: fmtQty },
    { key: "current_location", label: "Location" }, { key: "current_sub_location", label: "Sub-location" },
    { key: "status", label: "Status" }, { key: "last_updated_at", label: "Updated", fmt: fmtTs },
  ];

  return (
    <>
      <div className="grid grid-cols-2 gap-4 lg:grid-cols-4">
        <Stat label="Spare parts" value={fmtNum(spares.length)} />
        <Stat label="Total on hand" value={fmtNum(spares.reduce((s, i) => s + i.current_quantity, 0))} />
        <Stat label="Out of stock" value={spares.filter((i) => i.current_quantity === 0).length} status="warn" />
        <Stat label="Sub-locations" value={uniqueSorted(spares.map((i) => i.current_sub_location)).length} />
      </div>
      <Card><CardBody>
        <div className="mb-3 flex items-center justify-between">
          <div className="text-sm font-semibold text-fg">Maintenance Room spares ({fmtNum(df.length)})</div>
          <div className="flex items-center gap-2">
            <div className="relative">
              <Search size={14} className="absolute left-2.5 top-1/2 -translate-y-1/2 text-muted" />
              <input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="part / location"
                className="w-56 rounded-lg border border-border bg-bg py-1.5 pl-8 pr-3 text-sm outline-none focus:border-accent" />
            </div>
            <button onClick={() => csvDownload(`maintenance_${today()}.csv`, cols, df.map((i) => ({ ...i, last_updated_at: fmtTime(i.last_updated_at) })))}
              className="flex items-center gap-1 rounded-lg border border-border px-3 py-1.5 text-xs hover:bg-bg"><Download size={14} /> CSV</button>
          </div>
        </div>
        <Grid cols={cols} rows={df as unknown as Record<string, unknown>[]} tone={(r) => ((r.current_quantity as number) === 0 ? "warn" : undefined)} maxH="34rem" />
      </CardBody></Card>
    </>
  );
}

// ── Capabilities (manufacturing cheat sheet) — printable ─────────────────────
// Little isometric carton icon, tinted to the product family — the box "graphic".
function BoxGlyph({ color }: { color: string }) {
  return (
    <svg width="44" height="44" viewBox="0 0 48 48" className="shrink-0" aria-hidden>
      <polygon points="24,4 42,13 24,22 6,13" fill={color} opacity="0.35" stroke={color} strokeWidth="1.5" strokeLinejoin="round" />
      <polygon points="6,13 24,22 24,44 6,35" fill={color} opacity="0.55" stroke={color} strokeWidth="1.5" strokeLinejoin="round" />
      <polygon points="42,13 24,22 24,44 42,35" fill={color} opacity="0.85" stroke={color} strokeWidth="1.5" strokeLinejoin="round" />
    </svg>
  );
}

// Empty-box (dry) mass in kg, subtracted before dividing by units to estimate
// per-assembly mass. 0 = box dry weight not known yet, so "mass / unit" is GROSS
// (includes packaging). Set this once the empty-box weight is measured.
const CAPABILITY_BOX_DRY_KG = 0;

function CapabilitiesView({ items, lengths, reference, capabilities }: { items: InventoryItem[]; lengths: ManufacturableLength[]; reference: RefRow[]; capabilities: Capability[] }) {
  const [capLine, setCapLine] = useState<"All" | "ViperDet" | "Axxis">("All");
  const [capPt, setCapPt] = useState("all");
  const [capClass, setCapClass] = useState("all");
  const [capQ, setCapQ] = useState("");
  const capTypes = useMemo(() => Array.from(new Set(capabilities.map((c) => c.product_type).filter(Boolean))).sort(), [capabilities]);
  const capClasses = useMemo(() => Array.from(new Set(capabilities.map((c) => c.packaging_class).filter(Boolean))).sort(), [capabilities]);
  const caps = useMemo(() => {
    const q = capQ.trim().toLowerCase();
    return capabilities
      .filter((c) => (capLine === "All" || c.line === capLine) && (capPt === "all" || c.product_type === capPt)
        && (capClass === "all" || c.packaging_class === capClass)
        && (!q || `${c.product_type} ${c.length} ${c.delay} ${c.mfr_part_no} ${c.financial_no}`.toLowerCase().includes(q)))
      .sort((a, b) => a.line.localeCompare(b.line) || a.product_type.localeCompare(b.product_type) || (parseFloat(a.length) || 0) - (parseFloat(b.length) || 0) || a.delay.localeCompare(b.delay));
  }, [capabilities, capLine, capPt, capClass, capQ]);
  const capFamColour = (pt: string) => FAMILY_COLOURS[pt.toUpperCase()] || "#64748b";

  // Available delays = every delay we HOLD IN STOCK as raw material (detonator
  // caps in the mags/pools), parsed from item descriptions like "Detonator - 4000ms".
  // Reflects capability, not just what's been produced. Connector colour (for the
  // MS/bench series) comes from the reference connector section.
  const connColour = useMemo(() => {
    const m = new Map<number, { name: string; colour: string }>();
    for (const r of reference) {
      if (!/viper/i.test(r.section) || !/connector|delay/i.test(r.section)) continue;
      const ms = parseFloat(String(r.value).replace(/[^0-9.]/g, "")) || 0;
      if (ms) m.set(ms, { name: r.item, colour: r.colour });
    }
    return m;
  }, [reference]);
  const delayStock = useMemo(() => {
    const m = new Map<number, number>();
    for (const i of items) {
      if (i.type === "FINISHED_GOOD") continue;
      const mt = String(i.description || "").match(/(\d{2,5})\s*ms/i);
      if (!mt) continue;
      const ms = parseInt(mt[1], 10);
      m.set(ms, (m.get(ms) || 0) + (i.current_quantity || 0));
    }
    return Array.from(m, ([ms, qty]) => ({ ms, qty, conn: connColour.get(ms) })).sort((a, b) => a.ms - b.ms);
  }, [items, connColour]);
  const microDelays = delayStock.filter((d) => d.ms < 500);
  const msLpDelays = delayStock.filter((d) => d.ms >= 500);   // 500ms + the LP long-period range
  const vdCombos = useMemo(() => Array.from(new Set(capabilities.filter((c) => c.line === "ViperDet" && c.delay.trim()).map((c) => c.delay.trim())))
    .sort((a, b) => (parseFloat(a) || 0) - (parseFloat(b) || 0)), [capabilities]);

  // Lengths each line can make, from Manufacturable_Lengths (Active only).
  const toFeet = (m: number) => (m * 3.28084).toFixed(1);
  const byLine = useMemo(() => {
    const m = new Map<string, { display: string; m: number }[]>();
    for (const l of lengths) {
      if (!l.active) continue;
      const meters = l.length_numeric || parseFloat(l.length_display) || 0;
      if (!m.has(l.line)) m.set(l.line, []);
      m.get(l.line)!.push({ display: l.length_display, m: meters });
    }
    return Array.from(m, ([line, rows]) => ({ line, rows: rows.sort((a, b) => a.m - b.m) }));
  }, [lengths]);

  // Reference rows grouped by Section, preserving sheet order. The ViperDet
  // connector-colour section is dropped — it's shown in the delays table above.
  const sections = useMemo(() => {
    const order: string[] = [];
    const m = new Map<string, RefRow[]>();
    for (const r of reference) {
      if (/viper/i.test(r.section) && /connector/i.test(r.section)) continue;
      if (!m.has(r.section)) { m.set(r.section, []); order.push(r.section); }
      m.get(r.section)!.push(r);
    }
    return order.map((s) => ({ section: s, rows: m.get(s)! }));
  }, [reference]);

  return (
    <>
      <div className="flex items-center justify-between">
        <div className="text-base font-semibold text-fg">Manufacturing capabilities — cheat sheet</div>
        <button onClick={() => window.print()} className="no-print flex items-center gap-1 rounded-xl border border-border px-3 py-1.5 text-sm hover:bg-bg">
          <Printer size={15} /> Print / Save PDF
        </button>
      </div>

      {/* Lengths per line (live from Manufacturable_Lengths) */}
      <Card className="print-card"><CardBody>
        <div className="mb-3 text-sm font-semibold text-fg">Lengths each line can produce</div>
        {byLine.length ? (
          <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
            {byLine.map(({ line, rows }) => (
              <div key={line} className="overflow-hidden rounded-xl border border-border">
                <div className="border-b border-border bg-bg px-3 py-2 font-semibold text-fg">{line}</div>
                <table className="w-full text-sm">
                  <thead className="text-xs uppercase tracking-wide text-muted">
                    <tr><th className="px-3 py-1.5 text-left font-medium">Metres</th><th className="px-3 py-1.5 text-left font-medium">Feet</th></tr>
                  </thead>
                  <tbody>
                    {rows.map((r, i) => (
                      <tr key={i} className="border-t border-border">
                        <td className="px-3 py-1.5 tabular-nums text-fg">{r.m} m</td>
                        <td className="px-3 py-1.5 tabular-nums text-muted">{toFeet(r.m)} ft</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ))}
          </div>
        ) : <div className="text-sm text-muted">No active lengths in Manufacturable_Lengths.</div>}
      </CardBody></Card>

      {/* ViperDet delays — from raw-material stock (capability, not just produced) */}
      {delayStock.length > 0 && (
        <Card className="print-card"><CardBody>
          <div className="mb-1 text-sm font-semibold text-fg">ViperDet delays available</div>
          <div className="mb-3 text-xs text-muted">Every delay we hold in stock as detonator caps (mags &amp; pools), incl. the LP long-period range — not just what&apos;s been produced.</div>
          <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
            {[{ title: "Microcap delays", rows: microDelays }, { title: "MS and LP delays", rows: msLpDelays }].map(({ title, rows }) => rows.length > 0 && (
              <div key={title}>
                <div className="mb-1.5 text-xs font-medium uppercase tracking-wide text-muted">{title}</div>
                <div className="overflow-hidden rounded-xl border border-border">
                  <table className="w-full text-sm">
                    <thead className="text-xs uppercase tracking-wide text-muted"><tr>
                      <th className="px-3 py-1.5 text-left font-medium">Delay</th>
                      <th className="px-3 py-1.5 text-left font-medium">EZ-Block Connector Colour</th>
                      <th className="px-3 py-1.5 text-right font-medium">In stock</th>
                    </tr></thead>
                    <tbody>
                      {rows.map((d) => (
                        <tr key={d.ms} className="border-t border-border">
                          <td className="px-3 py-1.5 font-semibold tabular-nums text-fg">{d.ms} ms</td>
                          <td className="px-3 py-1.5">
                            {d.conn ? <span className="flex items-center gap-2 text-fg"><span className="inline-block h-3.5 w-3.5 rounded-sm border border-border" style={{ background: d.conn.colour }} />{d.conn.name}</span> : <span className="text-muted">—</span>}
                          </td>
                          <td className={`px-3 py-1.5 text-right tabular-nums ${d.qty > 0 ? "text-fg" : "text-muted"}`}>{fmtNum(d.qty)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            ))}
          </div>
          {vdCombos.length > 0 && (
            <div className="mt-3">
              <div className="mb-1.5 text-xs font-medium uppercase tracking-wide text-muted">MS DUAL combinations produced (in-hole / surface)</div>
              <div className="flex flex-wrap gap-1.5">
                {vdCombos.map((d) => <span key={d} className="rounded-lg border border-border bg-bg px-2.5 py-1.5 text-xs font-medium text-fg">{d}</span>)}
              </div>
            </div>
          )}
        </CardBody></Card>
      )}

      {/* Editable reference sections */}
      {sections.map(({ section, rows }) => (
        <Card key={section} className="print-card"><CardBody>
          <div className="mb-3 text-sm font-semibold text-fg">{section}</div>
          <div className="overflow-hidden rounded-xl border border-border">
            <table className="w-full text-sm">
              <tbody>
                {rows.map((r, i) => (
                  <tr key={i} className="border-t border-border first:border-t-0">
                    <td className="px-3 py-2 align-top font-medium text-fg">
                      <span className="flex items-center gap-2">
                        {r.colour ? <span className="inline-block h-3.5 w-3.5 shrink-0 rounded-sm border border-border" style={{ background: r.colour }} /> : null}
                        {r.item}
                      </span>
                    </td>
                    <td className="px-3 py-2 align-top text-fg">{r.value}</td>
                    <td className="px-3 py-2 align-top text-muted">{r.detail}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </CardBody></Card>
      ))}

      {!sections.length && (
        <Card><CardBody>
          <div className="text-sm text-muted">
            No reference content yet. Create a <span className="font-mono text-fg">Manufacturing_Reference</span> tab with columns:
            <span className="font-mono text-fg"> Section · Item · Value · Detail · Colour</span> and it renders here grouped by Section.
            <div className="mt-2">Examples: Section=<span className="font-mono">Shock Tube Colours</span>, Item=<span className="font-mono">Orange</span>, Value=<span className="font-mono">In-hole / downhole</span>, Colour=<span className="font-mono">#f5911e</span>; or Section=<span className="font-mono">Packing Quantities</span>, Item=<span className="font-mono">1.1D Detonators</span>, Value=<span className="font-mono">100 / box</span>, Detail=<span className="font-mono">UN0030</span>.</div>
          </div>
        </CardBody></Card>
      )}

      {/* Production catalogue — box specs from Manufacturing_Capabilities (bottom) */}
      <Card className="print-card"><CardBody>
        <div className="mb-1 flex flex-wrap items-center justify-between gap-3">
          <div>
            <div className="text-sm font-semibold text-fg">Production catalogue — box specs</div>
            <div className="text-xs text-muted">Everything we&apos;ve produced, with units per box, box weight &amp; size. We can make other options too — this is the known-figures cheat sheet.</div>
          </div>
          <div className="no-print flex flex-wrap items-center gap-2">
            <div className="flex gap-1.5">
              {(["All", "ViperDet", "Axxis"] as const).map((l) => (
                <button key={l} onClick={() => setCapLine(l)}
                  className={`rounded-lg border px-2.5 py-1.5 text-xs ${capLine === l ? "border-accent bg-accent font-semibold text-white" : "border-border bg-surface hover:bg-bg"}`}>{l}</button>
              ))}
            </div>
            <select value={capPt} onChange={(e) => setCapPt(e.target.value)} className="rounded-lg border border-border bg-bg px-2 py-1.5 text-xs outline-none focus:border-accent">
              <option value="all">All products</option>
              {capTypes.map((t) => <option key={t} value={t}>{t}</option>)}
            </select>
            <select value={capClass} onChange={(e) => setCapClass(e.target.value)} title="Classification" className="rounded-lg border border-border bg-bg px-2 py-1.5 text-xs outline-none focus:border-accent">
              <option value="all">All classes</option>
              {capClasses.map((c) => <option key={c} value={c}>{c}</option>)}
            </select>
            <div className="relative">
              <Search size={13} className="absolute left-2.5 top-1/2 -translate-y-1/2 text-muted" />
              <input value={capQ} onChange={(e) => setCapQ(e.target.value)} placeholder="length / delay / part"
                className="w-44 rounded-lg border border-border bg-bg py-1.5 pl-8 pr-3 text-xs outline-none focus:border-accent" />
            </div>
          </div>
        </div>
        <div className="mb-3 flex flex-wrap gap-x-4 gap-y-1 text-xs">
          {capTypes.map((t) => <span key={t} className="flex items-center gap-1.5"><span className="inline-block h-2.5 w-2.5 rounded-sm" style={{ background: capFamColour(t) }} /> {t}</span>)}
          <span className="text-muted">· {caps.length} configuration(s)</span>
        </div>
        {caps.length === 0 ? (
          <div className="rounded-xl border border-dashed border-border py-10 text-center text-sm text-muted">No matching capabilities. {capabilities.length === 0 ? "Check the Manufacturing_Capabilities tab exists." : ""}</div>
        ) : (
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-3">
            {caps.map((c, i) => {
              const col = capFamColour(c.product_type);
              const massPerUnit = c.weight_avg > 0 && c.units_per_box > 0 ? Math.max(0, (c.weight_avg - CAPABILITY_BOX_DRY_KG) * 1000) / c.units_per_box : 0;
              return (
                <div key={i} className="rounded-xl border border-border bg-surface p-3" style={{ borderTop: `3px solid ${col}` }}>
                  <div className="flex items-start gap-3">
                    <BoxGlyph color={col} />
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-2">
                        <span className="truncate font-semibold text-fg">{c.product_type} · {c.length}</span>
                        {c.packaging_class && <span className="shrink-0 rounded border border-accent px-1 text-[10px] font-bold text-accent">{c.packaging_class}</span>}
                      </div>
                      <div className="truncate text-xs text-muted">{c.line}{c.delay ? ` · ${c.delay}` : ""}{c.mfr_part_no ? ` · ${c.mfr_part_no}` : ""}</div>
                      <div className="mt-2 grid grid-cols-2 gap-x-3 gap-y-1.5">
                        <div><div className="text-[11px] uppercase tracking-wide text-muted">Units / box</div><div className="font-semibold text-fg">{c.units_per_box ? fmtNum(c.units_per_box) : "—"}</div></div>
                        <div><div className="text-[11px] uppercase tracking-wide text-muted">Box weight</div><div className="font-semibold text-fg">{c.weight_avg ? `${c.weight_avg} kg` : "—"}{c.weight_min && c.weight_max && c.weight_min !== c.weight_max ? <span className="text-xs font-normal text-muted"> ({c.weight_min}–{c.weight_max})</span> : null}</div></div>
                        <div><div className="text-[11px] uppercase tracking-wide text-muted">Mass / unit{CAPABILITY_BOX_DRY_KG > 0 ? "" : " (gross)"}</div><div className="font-semibold text-fg">{massPerUnit ? `${Math.round(massPerUnit)} g` : "—"}</div></div>
                        <div className="col-span-2"><div className="text-[11px] uppercase tracking-wide text-muted">Box size (W×D×H)</div><div className="font-medium text-fg">{c.box_dimensions || "—"}</div></div>
                      </div>
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </CardBody></Card>
    </>
  );
}

// ── Chip multi-select ────────────────────────────────────────────────────────
function Chips({ label, all, sel, onChange }: { label: string; all: string[]; sel: Set<string>; onChange: (s: Set<string>) => void }) {
  const toggle = (v: string) => { const n = new Set(sel); n.has(v) ? n.delete(v) : n.add(v); onChange(n); };
  return (
    <div>
      <div className="mb-1.5 text-xs font-semibold uppercase tracking-wide text-muted">{label}</div>
      <div className="flex flex-wrap gap-1.5">
        {all.map((v) => {
          const on = sel.has(v);
          return (
            <button key={v} onClick={() => toggle(v)}
              className={`rounded-lg border px-2 py-1 text-xs ${on ? "border-accent bg-accent font-semibold text-white" : "border-border bg-bg text-muted hover:bg-surface"}`}>{v}</button>
          );
        })}
      </div>
    </div>
  );
}
