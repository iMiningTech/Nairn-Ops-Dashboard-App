"use client";

import { useEffect, useMemo, useState } from "react";
import { createPortal } from "react-dom";
import { Printer, X, RotateCcw, Ban, FileStack, RefreshCw, ExternalLink } from "lucide-react";
import { api, type ManualBol } from "@/lib/api";
import { Card, CardBody, Stat } from "@/components/ui";
import { fmtNum } from "@/lib/utils";

// A line as stored by the standalone BME-BOL-Generator.html (its own shape).
type ManualLine = { un?: string; name?: string; cls?: string; pg?: string; desc?: string; packages?: string | number; quantity?: string | number; neq?: string | number; neqManual?: boolean; nem?: string | number };

const CONSIGNOR_FROM = "Nairn Det Plant";

function fmtDocDate(iso: string): string {
  if (!iso) return "";
  const d = new Date(iso + "T00:00:00");
  if (isNaN(d.getTime())) return iso;
  return d.toLocaleDateString("en-GB", { day: "2-digit", month: "short", year: "numeric" });
}

function parseLines(json: string): ManualLine[] {
  try { const v = JSON.parse(json || "[]"); return Array.isArray(v) ? v : []; } catch { return []; }
}

// The free-form BOL ledger: every Bill of Lading made in the standalone generator
// that's been handed out company-wide, recorded here via Apps Script. READ-ONLY —
// a separate class from the inventory-backed BOL register; never reconciled, never
// locks a box. Melisa/admins can reprint a copy or void a bad entry.
export function ManualBolsView() {
  const [rows, setRows] = useState<ManualBol[] | null>(null);
  const [sel, setSel] = useState<ManualBol | null>(null);
  const [voiding, setVoiding] = useState<string>("");
  const [err, setErr] = useState<string>("");

  async function load() {
    const r = await api.manualBols();
    setRows(r.items);
  }
  useEffect(() => { load(); }, []);

  // Print isolation: when a reprint overlay is open, the shared `bol-open` body
  // flag + the fixed `.bol-overlay` hide the app chrome so only the doc prints.
  useEffect(() => {
    if (typeof document === "undefined" || !sel) return;
    const prevTitle = document.title;
    document.body.classList.add("bol-open");
    document.title = `BME - ${sel.bol_no}`;
    return () => { document.body.classList.remove("bol-open"); document.title = prevTitle; };
  }, [sel]);

  const live = useMemo(() => (rows ?? []).filter((r) => r.status.toLowerCase() !== "void"), [rows]);
  const voided = useMemo(() => (rows ?? []).filter((r) => r.status.toLowerCase() === "void"), [rows]);
  const sorted = useMemo(() => live.slice().sort((a, b) => b.bol_no.localeCompare(a.bol_no)), [live]);
  const totalQty = useMemo(() => live.reduce((s, r) => s + r.total_quantity, 0), [live]);

  async function voidRow(r: ManualBol) {
    if (!window.confirm(`Void ${r.bol_no}? It stays in the ledger (marked Void) for audit but is hidden here. Use this for a bad or test entry.`)) return;
    setErr(""); setVoiding(r.bol_no);
    try { await api.voidManualBol(r.bol_no); await load(); }
    catch (e) { setErr(String(e instanceof Error ? e.message : e)); }
    finally { setVoiding(""); }
  }

  return (
    <>
      <Card>
        <CardBody>
          <div className="mb-3 flex items-center justify-between gap-3">
            <h2 className="flex items-center gap-2 text-sm font-semibold"><FileStack size={16} className="text-accent" /> Manual BOL ledger</h2>
            <div className="flex items-center gap-2">
              <a href="/bol-generator.html" target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1 rounded-lg bg-accent px-2.5 py-1 text-xs font-semibold text-white hover:opacity-90"><ExternalLink size={13} /> Open BOL generator</a>
              <button onClick={load} className="inline-flex items-center gap-1 rounded-lg border border-border px-2 py-1 text-xs hover:bg-bg"><RefreshCw size={13} /> Refresh</button>
            </div>
          </div>
          <p className="mb-4 text-xs text-muted">
            Every Bill of Lading created in the <b>standalone BME BOL generator</b> (handed out company-wide) is recorded here with its own sequential number <span className="font-mono">BOL-M-YYYY-NNNN</span>. These are free-form shipping documents, <b>separate</b> from the inventory-backed BOL register above — they are never reconciled and never lock a box. Reprint a copy for a customer, or void a bad entry.
          </p>

          <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
            <Stat label="BOLs on record" value={fmtNum(live.length)} />
            <Stat label="Total quantity shipped" value={fmtNum(totalQty)} />
            <Stat label="Voided" value={fmtNum(voided.length)} />
          </div>

          {err && <div className="mt-3 text-xs text-danger">{err}</div>}

          {rows === null ? (
            <div className="mt-4 text-sm text-muted">Loading…</div>
          ) : sorted.length === 0 ? (
            <div className="mt-4 rounded-lg border border-dashed border-border px-4 py-6 text-center text-sm text-muted">
              No manual BOLs recorded yet. They appear here the moment someone clicks <b>Save &amp; Print</b> in the standalone generator.
            </div>
          ) : (
            <div className="mt-4 overflow-x-auto">
              <table className="w-full text-left text-sm">
                <thead className="text-xs text-muted">
                  <tr className="border-b border-border">
                    <th className="px-2 py-2 font-medium">BOL No.</th>
                    <th className="px-2 py-2 font-medium">Date</th>
                    <th className="px-2 py-2 font-medium">Ship to</th>
                    <th className="px-2 py-2 font-medium">PO</th>
                    <th className="px-2 py-2 text-right font-medium">Pkgs</th>
                    <th className="px-2 py-2 text-right font-medium">Qty</th>
                    <th className="px-2 py-2 font-medium">Classes</th>
                    <th className="px-2 py-2 font-medium">Logged</th>
                    <th className="px-2 py-2"></th>
                  </tr>
                </thead>
                <tbody>
                  {sorted.map((r) => (
                    <tr key={r.bol_no} className="border-b border-border/60 align-top">
                      <td className="px-2 py-2 font-mono font-semibold">{r.bol_no}</td>
                      <td className="whitespace-nowrap px-2 py-2">{fmtDocDate(r.date)}</td>
                      <td className="max-w-[18rem] px-2 py-2"><span className="line-clamp-2 whitespace-pre-wrap">{r.ship_to || "—"}</span></td>
                      <td className="px-2 py-2">{r.po || "—"}</td>
                      <td className="px-2 py-2 text-right tabular-nums">{fmtNum(r.total_packages)}</td>
                      <td className="px-2 py-2 text-right tabular-nums">{fmtNum(r.total_quantity)}</td>
                      <td className="px-2 py-2 text-xs">{r.classes || "—"}</td>
                      <td className="whitespace-nowrap px-2 py-2 text-xs text-muted">{r.logged_at}</td>
                      <td className="whitespace-nowrap px-2 py-2 text-right">
                        <button onClick={() => setSel(r)} className="mr-1 inline-flex items-center gap-1 rounded-lg border border-border px-2 py-1 text-xs hover:bg-bg"><RotateCcw size={13} /> Reprint</button>
                        <button onClick={() => voidRow(r)} disabled={voiding === r.bol_no} className="inline-flex items-center gap-1 rounded-lg border border-border px-2 py-1 text-xs text-muted hover:text-danger disabled:opacity-50"><Ban size={13} /> {voiding === r.bol_no ? "…" : "Void"}</button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}

          {voided.length > 0 && (
            <div className="mt-3 text-xs text-muted">{voided.length} voided {voided.length === 1 ? "entry is" : "entries are"} kept in the ledger for audit and hidden here.</div>
          )}
        </CardBody>
      </Card>

      {sel && typeof document !== "undefined" && createPortal(
        <div className="bol-overlay">
          <div className="no-print sticky top-0 z-10 flex items-center justify-between gap-3 bg-[#2b2d31] px-4 py-3 text-sm text-white">
            <span>Reprint <span className="font-mono">{sel.bol_no}</span> — recorded copy from the manual ledger.</span>
            <span className="flex gap-2">
              <button onClick={() => window.print()} className="flex items-center gap-1 rounded-lg bg-accent px-3 py-1.5 font-semibold text-white"><Printer size={15} /> Print</button>
              <button onClick={() => setSel(null)} className="flex items-center gap-1 rounded-lg border border-white/30 px-3 py-1.5"><X size={15} /> Close</button>
            </span>
          </div>
          <ManualBolDocument row={sel} />
        </div>,
        document.body,
      )}
    </>
  );
}

// Mirrors the standalone generator's printed layout exactly, from the stored line
// data — so a reprint is identical to the original. Uses the dashboard's shared
// `.bol-doc` styles and logo.
function ManualBolDocument({ row }: { row: ManualBol }) {
  const lines = parseLines(row.lines_json);
  const classes = row.classes.split(",").map((s) => s.trim()).filter(Boolean);
  // Replay the placards exactly as ticked when the BOL was issued. Records written
  // before the Placards column fall back to the old behaviour (every class present),
  // which is what those BOLs actually printed — so a reprint always matches the paper.
  const ticked = row.placards.trim()
    ? row.placards.split(",").map((s) => s.trim()).filter(Boolean)
    : classes;
  const placardSet = Array.from(new Set(["1.1B", "1.4B", "1.4S", ...classes]));
  const placard = (c: string) => ticked.includes(c);
  const dateH = fmtDocDate(row.date);
  const num = (v: string | number | undefined) => {
    const n = Number(v);
    return v === "" || v == null || isNaN(n) ? "" : fmtNum(n);
  };
  return (
    <div className="bol-doc">
      <div className="titlebar">Dangerous Goods / Explosives — Shipping Document</div>

      <div className="head">
        <div className="brand">
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src="/bme_logo_v2.png" alt="BME" />
          <div className="co">
            <div className="grp">Consignor</div>
            <b>BME Mining Canada Inc.</b><br />
            2736 Belisle Dr.<br />
            Val Caron, ON, P3N 1B3<br />
            Tel: (705) 897-4971
          </div>
        </div>
        <div className="doc">
          <div className="f"><span className="k">Date</span><span className="v">{dateH}</span></div>
          <div className="f"><span className="k">BOL No.</span><span className="v">{row.bol_no}</span></div>
          {row.po && <div className="f"><span className="k">PO No.</span><span className="v">{row.po}</span></div>}
        </div>
      </div>

      <div className="parties">
        <div className="col">
          <div className="field"><span className="lbl">Shipped from</span><div className="box mid">{row.ship_from || CONSIGNOR_FROM}</div></div>
          <div className="field"><span className="lbl">Ship to (consignee) — name &amp; delivery address</span><div className="box addr">{row.ship_to}</div></div>
        </div>
        <div className="col">
          <div className="field"><span className="lbl">Truck #</span><div className="box mid">{row.truck}</div></div>
          <div className="field"><span className="lbl">Trailer #</span><div className="box mid">{row.trailer}</div></div>
        </div>
      </div>

      <table>
        <caption>Dangerous goods description</caption>
        <thead>
          <tr>
            <th>UN No.</th><th>Shipping name</th><th className="num">Class</th><th className="num">PG</th>
            <th>Product description</th><th className="num"># Packages</th><th className="num">Quantity<br /><span style={{ fontWeight: 400, fontSize: "7.5px", textTransform: "none", letterSpacing: 0 }}>(total units)</span></th>
          </tr>
        </thead>
        <tbody>
          {lines.map((l, i) => (
            <tr key={i}>
              <td className="un">{l.un}</td><td>{l.name}</td>
              <td className="cls">{l.cls ? <span className="cls-badge">{l.cls}</span> : null}</td>
              <td className="pg">{l.pg}</td><td>{l.desc}</td>
              <td className="n">{num(l.packages)}</td><td className="n">{num(l.quantity)}</td>
            </tr>
          ))}
          <tr className="empty"><td></td><td></td><td></td><td></td><td></td><td></td><td></td></tr>
        </tbody>
      </table>

      <div className="footrow">
        <div className="box2">
          <div className="placards">
            <div className="ttl">Placards applied (check if applicable)</div>
            {placardSet.map((c) => (
              <span key={c} className="pk"><span className={`chk${placard(c) ? " on" : ""}`}>{placard(c) ? "✓" : ""}</span>{c}</span>
            ))}
          </div>
        </div>
        <div className="box2">
          <div className="totals">
            <div className="t"><div className="tk">Total packages</div><div className="tv">{fmtNum(row.total_packages)}</div></div>
            <div className="t"><div className="tk">Total quantity</div><div className="tv">{fmtNum(row.total_quantity)}</div></div>
            {row.include_neq && <div className="t opt"><div className="tk">Total NEQ</div><div className="tv">{row.total_neq_kg.toFixed(2)} kg</div></div>}
          </div>
        </div>
      </div>

      <div className="erap">
        <div>
          <b>24-Hour Number:</b> 1-888-CAN-UTEC (226-8832) or (*666 from cell phone)<br />
          CANUTEC (Canadian Transport Emergency Centre) — “use in case of a dangerous goods emergency”
        </div>
        <div className="ref">
          ERAP Reference #: <b>2-0781</b><br />
          ERAP Activation Number: <b>1-800-877-0985</b>
        </div>
      </div>

      <div className="cert">
        <div className="h">Consignor&apos;s Certification</div>
        <p>“I hereby declare that the contents of this consignment are fully and accurately described above by the proper shipping name, are properly classified and packaged, have dangerous goods safety marks properly affixed or displayed on them, and are in all respects in proper condition for transport according to the Transportation of Dangerous Goods Regulations.”</p>
      </div>

      <div className="signs">
        <div className="s">
          <div className="role">Consignor</div>
          <div className="sigline"><div className="l"><div className="cap">Print name</div><div className="u">{row.consignor}</div></div></div>
          <div className="sigline"><div className="l"><div className="cap">Signature</div><div className="u">{row.consignor_sig ? (
            // eslint-disable-next-line @next/next/no-img-element
            <img src={row.consignor_sig} alt="Consignor signature" style={{ height: "10mm", maxWidth: "48mm", objectFit: "contain", display: "block", marginBottom: "2mm" }} />
          ) : null}</div></div><div className="l" style={{ maxWidth: "32mm" }}><div className="cap">Date</div><div className="u">{dateH}</div></div></div>
        </div>
        <div className="s">
          <div className="role">Driver / carrier / consignee</div>
          <div className="sigline"><div className="l"><div className="cap">Name</div><div className="u">{row.driver}</div></div></div>
          <div className="sigline"><div className="l"><div className="cap">Signature</div><div className="u"></div></div><div className="l" style={{ maxWidth: "32mm" }}><div className="cap">Date</div><div className="u"></div></div></div>
        </div>
      </div>
    </div>
  );
}
