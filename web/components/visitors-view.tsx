"use client";

import { useEffect, useMemo, useState } from "react";
import { UserCheck, RefreshCw, ExternalLink, Clock, LogIn, LogOut, Printer, Search } from "lucide-react";
import { api, type Visitor } from "@/lib/api";
import { Card, CardBody, Stat } from "@/components/ui";
import { fmtNum } from "@/lib/utils";

// "M/d/yyyy H:mm:ss" (plant-local wall clock) → Date, treated as local.
function parseTs(s: string): Date | null {
  if (!s) return null;
  const d = new Date(s.replace(/-/g, "/"));
  return isNaN(d.getTime()) ? null : d;
}
function fmtClock(s: string): string {
  const d = parseTs(s);
  return d ? d.toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" }) : "";
}
function fmtDateTime(s: string): string {
  const d = parseTs(s);
  return d ? d.toLocaleString("en-GB", { day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit" }) : (s || "");
}
function since(s: string): string {
  const d = parseTs(s);
  if (!d) return "";
  let m = Math.max(0, Math.round((Date.now() - d.getTime()) / 60000));
  if (m < 60) return `${m}m`;
  const h = Math.floor(m / 60); m = m % 60;
  return `${h}h ${m}m`;
}

// The visitor / staff sign-in register. Read-only: the live "on site now"
// roll-call (for emergencies) + the visit history. Sign-in/out happens on the
// kitchen kiosk (/visitors.html); this is the record and the muster list.
export function VisitorsView() {
  const [rows, setRows] = useState<Visitor[] | null>(null);
  const [q, setQ] = useState("");
  const [, setTickNow] = useState(0);

  async function load() { const r = await api.visitors(); setRows(r.items); }
  useEffect(() => { load(); const t = setInterval(load, 60000); return () => clearInterval(t); }, []);
  // Re-render each minute so "on site for" durations stay current.
  useEffect(() => { const t = setInterval(() => setTickNow((n) => n + 1), 60000); return () => clearInterval(t); }, []);

  const onSite = useMemo(() => (rows ?? []).filter((r) => r.status.toLowerCase() === "on-site")
    .sort((a, b) => a.name.toLowerCase().localeCompare(b.name.toLowerCase())), [rows]);
  const staffOn = onSite.filter((r) => r.type.toLowerCase() === "plant staff").length;
  const visitorsOn = onSite.length - staffOn;

  const history = useMemo(() => {
    const list = (rows ?? []).slice().sort((a, b) => (parseTs(b.sign_in_at)?.getTime() ?? 0) - (parseTs(a.sign_in_at)?.getTime() ?? 0));
    const needle = q.trim().toLowerCase();
    return needle ? list.filter((r) => (r.name + " " + r.company + " " + r.host + " " + r.type).toLowerCase().includes(needle)) : list;
  }, [rows, q]);

  function printRoll() {
    document.body.classList.add("roll-print");
    const prev = document.title; document.title = `Nairn roll-call ${new Date().toLocaleString("en-GB")}`;
    window.print();
    setTimeout(() => { document.body.classList.remove("roll-print"); document.title = prev; }, 500);
  }

  return (
    <>
      {/* Emergency roll-call */}
      <Card className="border-t-4 border-t-accent">
        <CardBody>
          <div className="mb-3 flex items-center justify-between gap-3">
            <h2 className="flex items-center gap-2 text-sm font-semibold"><UserCheck size={16} className="text-accent" /> On site now — roll-call</h2>
            <div className="flex items-center gap-2 no-print">
              <a href="/visitors.html" target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1 rounded-lg bg-accent px-2.5 py-1 text-xs font-semibold text-white hover:opacity-90"><ExternalLink size={13} /> Open kiosk</a>
              <button onClick={printRoll} className="inline-flex items-center gap-1 rounded-lg border border-border px-2 py-1 text-xs hover:bg-bg"><Printer size={13} /> Print</button>
              <button onClick={load} className="inline-flex items-center gap-1 rounded-lg border border-border px-2 py-1 text-xs hover:bg-bg"><RefreshCw size={13} /> Refresh</button>
            </div>
          </div>

          <div className="grid grid-cols-3 gap-3">
            <Stat label="People on site" value={fmtNum(onSite.length)} status={onSite.length ? "ok" : undefined} />
            <Stat label="Plant staff" value={fmtNum(staffOn)} />
            <Stat label="Visitors" value={fmtNum(visitorsOn)} />
          </div>

          {rows === null ? (
            <div className="mt-4 text-sm text-muted">Loading…</div>
          ) : onSite.length === 0 ? (
            <div className="mt-4 rounded-lg border border-dashed border-border px-4 py-6 text-center text-sm text-muted">Nobody is signed in right now.</div>
          ) : (
            <div className="mt-4 grid grid-cols-1 gap-2 sm:grid-cols-2">
              {onSite.map((r) => (
                <div key={r.entry_id} className="flex items-center justify-between gap-3 rounded-lg border border-border px-3 py-2">
                  <div className="min-w-0">
                    <div className="truncate font-semibold">{r.name}</div>
                    <div className="truncate text-xs text-muted">
                      {r.type}{r.company ? ` · ${r.company}` : ""}{r.host ? ` · seeing ${r.host}` : ""}
                    </div>
                  </div>
                  <div className="shrink-0 text-right text-xs">
                    <div className="font-medium">in {fmtClock(r.sign_in_at)}</div>
                    <div className="flex items-center justify-end gap-1 text-muted"><Clock size={11} /> {since(r.sign_in_at)}</div>
                  </div>
                </div>
              ))}
            </div>
          )}
        </CardBody>
      </Card>

      {/* History */}
      <Card className="no-print">
        <CardBody>
          <div className="mb-3 flex items-center justify-between gap-3">
            <h2 className="text-sm font-semibold">Visit history</h2>
            <div className="relative">
              <Search size={14} className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-muted" />
              <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search name, company, host…" className="w-56 rounded-lg border border-border bg-bg py-1.5 pl-8 pr-2 text-sm outline-none focus:border-accent" />
            </div>
          </div>

          {rows === null ? (
            <div className="text-sm text-muted">Loading…</div>
          ) : history.length === 0 ? (
            <div className="rounded-lg border border-dashed border-border px-4 py-6 text-center text-sm text-muted">No visits recorded yet.</div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left text-sm">
                <thead className="text-xs text-muted">
                  <tr className="border-b border-border">
                    <th className="px-2 py-2 font-medium">Name</th>
                    <th className="px-2 py-2 font-medium">Type</th>
                    <th className="px-2 py-2 font-medium">Company</th>
                    <th className="px-2 py-2 font-medium">Seeing</th>
                    <th className="px-2 py-2 font-medium">In</th>
                    <th className="px-2 py-2 font-medium">Out</th>
                    <th className="px-2 py-2 font-medium">Status</th>
                  </tr>
                </thead>
                <tbody>
                  {history.slice(0, 500).map((r) => (
                    <tr key={r.entry_id} className="border-b border-border/60">
                      <td className="px-2 py-2 font-medium">{r.name}</td>
                      <td className="px-2 py-2 text-xs">{r.type}</td>
                      <td className="max-w-[16rem] px-2 py-2"><span className="line-clamp-1">{r.company || "—"}</span></td>
                      <td className="px-2 py-2">{r.host || "—"}</td>
                      <td className="whitespace-nowrap px-2 py-2 text-xs">{fmtDateTime(r.sign_in_at)}</td>
                      <td className="whitespace-nowrap px-2 py-2 text-xs">{r.sign_out_at ? fmtDateTime(r.sign_out_at) : "—"}</td>
                      <td className="px-2 py-2">
                        <span className={`inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-xs font-medium ${r.status.toLowerCase() === "on-site" ? "bg-accent/15 text-accent" : "bg-bg text-muted"}`}>
                          {r.status.toLowerCase() === "on-site" ? <LogIn size={11} /> : <LogOut size={11} />} {r.status}
                        </span>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
              {history.length > 500 && <div className="mt-2 text-xs text-muted">Showing the 500 most recent of {fmtNum(history.length)} visits. Search to narrow.</div>}
            </div>
          )}
        </CardBody>
      </Card>
    </>
  );
}
