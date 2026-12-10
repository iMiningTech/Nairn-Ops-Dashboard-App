"use client";

import { useEffect, useMemo, useState } from "react";
import { createPortal } from "react-dom";
import { Printer, X, FileText, AlertTriangle, RotateCcw, PenLine, Ban, Undo2 } from "lucide-react";
import { api, type InventoryItem, type Transaction, type IssuedBol, type Signature, type ReturnDismissal } from "@/lib/api";
import { buildBol, quantityAsOf, draftBolNumber, type Bol, type BolLine } from "@/lib/bol";
import { saleEvents, type SaleEvent } from "@/lib/sales";
import { Card, CardBody, Stat } from "@/components/ui";
import { fmtNum, fmtDate, fmtTime, dateKey } from "@/lib/utils";

// One shippable sale = a Status→Sold draw (the amount actually drawn, which may be
// a partial pull from a pool box that stays on-site). The box-centric "Sold boxes"
// model couldn't represent those; a draw can, and a box sold twice across two POs
// is two draws. Keyed by QR + PO so each is tracked independently on the register.
type Draw = SaleEvent & { key: string; item: InventoryItem | undefined };
const drawKeyOf = (qr: string, po: string) => `${qr}::${poNorm(po)}`;

const CONSIGNOR_FROM = "Nairn Det Plant";
const CONSIGNOR_SIGNER = "Justin James";
// Transparent PNG of the consignor's signature — place at web/public/consignor_sig.png.
const CONSIGNOR_SIG_URL = "/consignor_sig.png";
// Shown in place of a drawn signature when the consignor is auto-attributed to the
// operator who was signed into the device when the sale was processed.
const AUTO_STAMP = "✓ Digitally signed — operator authenticated via device sign-in";

type DocState = {
  bol: Bol; number: string; date: string; po: string; shipTo: string; truck: string; trailer: string;
  consignor: string; driver: string; signatureUrl: string; includeNeq: boolean; qrs: string[]; issued: boolean;
  receiverDate: string; consignorSigUrl: string; consignorStamp: string; consignorDate: string;
};

const poNorm = (s: string) => s.trim().toUpperCase();
// A signature row is a consignor unless explicitly tagged so. Blank Role = legacy
// receiver signature (all rows before the app added the Role column) = consignee.
const isConsignorRole = (s: Signature) => s.role.trim().toLowerCase() === "consignor";

export function BolView({ items, txns }: { items: InventoryItem[]; txns: Transaction[] }) {
  // "Removed from list" dismissals — a sale a manager took off the BOL list
  // (e.g. legacy junk never actually shipped). Reuses the same store as the
  // Returns tab's "not a return"; a box reappears if it's re-sold later.
  const [dismissals, setDismissals] = useState<ReturnDismissal[]>([]);
  const loadDismissals = () => api.returnDismissals().then((r) => setDismissals(r.items)).catch(() => {});
  useEffect(() => { loadDismissals(); }, []);
  const dismissedMap = useMemo(() => {
    const m = new Map<string, number>();
    for (const d of dismissals) m.set(d.qr, Math.max(m.get(d.qr) || 0, Date.parse(d.return_ts || "") || 0));
    return m;
  }, [dismissals]);

  // Every sale draw (box + PO + the amount actually drawn), newest first. A partial
  // pool pull stays here even though its box reconciled back to Active — the box's
  // status no longer gates the BOL; the sale does.
  const allDraws = useMemo<Draw[]>(() => {
    const byQr = new Map(items.map((i) => [i.qr, i]));
    return saleEvents(items, txns).map((e) => ({ ...e, key: drawKeyOf(e.qr, e.po), item: byQr.get(e.qr) }));
  }, [items, txns]);
  // Shown draws: a resolvable box, a positive drawn quantity, not removed from the list.
  const draws = useMemo(() => allDraws.filter((d) => {
    if (!d.item || d.qty <= 0) return false;
    const dz = dismissedMap.get(d.qr);                 // removed from the list?
    if (dz != null && (Date.parse(d.at || "") || 0) <= dz) return false;
    return true;
  }).sort((a, b) => (Date.parse(b.at || "") || 0) - (Date.parse(a.at || "") || 0)), [allDraws, dismissedMap]);
  const groups = useMemo(() => {
    const m = new Map<string, Draw[]>();
    for (const d of draws) { const k = d.customer || "(no customer)"; if (!m.has(k)) m.set(k, []); m.get(k)!.push(d); }
    return Array.from(m, ([customer, ds]) => ({ customer, draws: ds }));
  }, [draws]);

  // Issued-BOL history + which box QRs are already on a BOL. Voided BOLs (a
  // mistaken duplicate that was killed) are dropped — they neither show in the
  // list nor lock their boxes.
  const [history, setHistory] = useState<IssuedBol[]>([]);
  const loadHistory = () => api.bols().then((r) => setHistory(r.items.filter((b) => b.status.toLowerCase() !== "void"))).catch(() => {});
  useEffect(() => { loadHistory(); }, []);
  const [voiding, setVoiding] = useState<string | null>(null);
  async function voidBol(r: IssuedBol) {
    if (!window.confirm(`Void ${r.bol_no}? It will be removed from the dashboard and its ${r.total_packages} box(es) freed. The register row is kept (marked Void) for audit.`)) return;
    setVoiding(r.bol_no);
    try { await api.voidBol(r.bol_no); await loadHistory(); }
    catch (e) { window.alert(e instanceof Error ? e.message : String(e)); }
    finally { setVoiding(null); }
  }
  const [correcting, setCorrecting] = useState<string | null>(null);
  async function correctBol(r: IssuedBol) {
    const actual = Math.round(actualShipped(r));
    if (!window.confirm(`Correct ${r.bol_no} in the register from ${fmtNum(r.total_quantity)} to the actual as-shipped ${fmtNum(actual)} units? This overwrites the saved totals/lines with what actually shipped. Do this only before it's invoiced.`)) return;
    setCorrecting(r.bol_no);
    let by = "dashboard";
    try { by = localStorage.getItem("nairn_editor") || "dashboard"; } catch { /* ignore */ }
    try { await api.correctBol(r.bol_no, liveBolNote(r), by); await loadHistory(); }
    catch (e) { window.alert(e instanceof Error ? e.message : String(e)); }
    finally { setCorrecting(null); }
  }
  // A draw (QR + PO) is shipped when a live BOL for the SAME PO already holds that
  // box. Legacy BOLs saved no PO → fall back to QR-only so an already-shipped box
  // doesn't resurface as an open draw.
  const usedDraw = useMemo(() => {
    const byKey = new Map<string, string>();      // "qr::PO" -> bol_no
    const legacyQr = new Map<string, string>();   // qr -> bol_no (BOLs with no PO stored)
    for (const b of history) {
      const bp = poNorm(b.po || "");
      for (const qr of b.box_qrs.split(",").map((s) => s.trim()).filter(Boolean)) {
        byKey.set(drawKeyOf(qr, b.po || ""), b.bol_no);
        if (!bp) legacyQr.set(qr, b.bol_no);
      }
    }
    return { byKey, legacyQr };
  }, [history]);
  const shippedOf = (d: Draw) => usedDraw.byKey.get(d.key) || usedDraw.legacyQr.get(d.qr);

  const [dismissing, setDismissing] = useState(false);
  async function removeFromList(ds: Draw[]) {
    if (!ds.length) return;
    const reason = window.prompt(
      `Remove ${ds.length} sale(s) from the BOL list? They stop showing here as to-ship. Nothing on the box or the log changes, and a later sale of the box comes back. Reason (optional):`,
      "legacy / not shipping",
    );
    if (reason === null) return;
    let by = "dashboard";
    try { by = localStorage.getItem("nairn_editor") || "dashboard"; } catch { /* ignore */ }
    setDismissing(true);
    try {
      await api.dismissReturn(ds.map((d) => ({ qr: d.qr, return_ts: d.at || "" })), by, `BOL list: ${reason}`);
      setSel((s) => { const n = new Set(s); ds.forEach((d) => n.delete(d.key)); return n; });
      loadDismissals();
    } catch (e) { window.alert(e instanceof Error ? e.message : String(e)); }
    finally { setDismissing(false); }
  }
  async function restoreToList(qrs: string[]) {
    setDismissing(true);
    try { await api.undismissReturn(qrs); loadDismissals(); }
    catch (e) { window.alert(e instanceof Error ? e.message : String(e)); }
    finally { setDismissing(false); }
  }
  // Draws removed from the list (dismissed on/after the sale) — still resolvable, so
  // "restore" brings them back.
  const removedDraws = useMemo(
    () => allDraws.filter((d) => d.item && d.qty > 0 && dismissedMap.has(d.qr) && (Date.parse(d.at || "") || 0) <= (dismissedMap.get(d.qr) || 0)),
    [allDraws, dismissedMap],
  );

  // Captured receiver signatures (Signatures tab), looked up by PO number.
  const [signatures, setSignatures] = useState<Signature[]>([]);
  useEffect(() => { api.signatures().then((r) => setSignatures(r.items)).catch(() => {}); }, []);
  const itemByQr = useMemo(() => new Map(items.map((i) => [i.qr, i])), [items]);
  // Latest PO per box from PO_UPDATE transactions — only for reconstructing a legacy
  // BOL's PO on reprint (new BOLs store their own PO).
  const poByQr = useMemo(() => {
    const m = new Map<string, string>();
    for (const t of txns) if (t.field === "PO_Number" && t.new_value) m.set(t.qr, t.new_value);
    return m;
  }, [txns]);
  const poForQr = (qr: string) => itemByQr.get(qr)?.po_number || poByQr.get(qr) || "";

  // An issued BOL as what ACTUALLY shipped. Sale-draw BOLs (a PO is stored) recorded
  // the exact drawn quantities in lines_json — authoritative, since a partial pull
  // is NOT the box's current/as-of quantity. Legacy BOLs (no PO) are recomputed from
  // each box's quantity as of the BOL date, which corrects ones built off the old
  // case-template total. Falls back to the stored snapshot if boxes are gone.
  const liveBolNote = (r: IssuedBol): Bol => {
    const stored = (): Bol => {
      let lines: BolLine[] = [];
      try { lines = JSON.parse(r.lines_json || "[]"); } catch { /* ignore */ }
      return { lines, totalPackages: r.total_packages, totalQuantity: r.total_quantity, totalNemKg: r.total_neq_kg,
        classes: r.classes.split(",").map((s) => s.trim()).filter(Boolean), customers: [] };
    };
    if (r.po && r.po.trim()) { const s = stored(); if (s.lines.length) return s; }
    const qrs = r.box_qrs.split(",").map((s) => s.trim()).filter(Boolean);
    const asOf = dateKey(r.date) || dateKey(r.created_at) || "";
    const boxes = qrs.map((qr) => itemByQr.get(qr)).filter(Boolean) as InventoryItem[];
    if (boxes.length) return buildBol(boxes, (b) => { const q = quantityAsOf(txns, b.qr, asOf); return q != null ? q : b.original_quantity; });
    return stored();
  };
  const actualShipped = (r: IssuedBol): number => liveBolNote(r).totalQuantity;
  const bolDrift = useMemo(
    () => history
      .filter((r) => r.status.toLowerCase() !== "void")
      .map((r) => ({ r, stored: r.total_quantity, actual: actualShipped(r) }))
      .filter((x) => Math.round(x.actual) !== Math.round(x.stored)),
    [history, txns, itemByQr], // eslint-disable-line react-hooks/exhaustive-deps
  );

  const [sel, setSel] = useState<Set<string>>(new Set());   // selected draw keys (qr::PO)
  const [fields, setFields] = useState({ date: fmtDate(new Date().toISOString()), shipTo: "", truck: "", trailer: "", consignor: "", driver: "", signatureUrl: "", receiverDate: "", consignorSigUrl: "", consignorStamp: "", consignorDate: "" });
  const [consignorSign, setConsignorSign] = useState(() => { try { return localStorage.getItem("nairn_consignor_sign") === "1"; } catch { return false; } });
  const [includeNeq, setIncludeNeq] = useState(false);
  const [doc, setDoc] = useState<DocState | null>(null);
  const [registering, setRegistering] = useState(false);
  const [regError, setRegError] = useState<string | null>(null);

  const selectedDraws = useMemo(() => draws.filter((d) => sel.has(d.key)), [draws, sel]);
  const selectedBoxes = useMemo(() => {
    const seen = new Set<string>(); const out: InventoryItem[] = [];
    for (const d of selectedDraws) if (d.item && !seen.has(d.qr)) { seen.add(d.qr); out.push(d.item); }
    return out;
  }, [selectedDraws]);
  // The drawn quantity per box across the selected draws — what buildBol puts on the line.
  const drawnByQr = useMemo(() => {
    const m = new Map<string, number>();
    for (const d of selectedDraws) m.set(d.qr, (m.get(d.qr) || 0) + d.qty);
    return m;
  }, [selectedDraws]);
  const bol = useMemo(() => buildBol(selectedBoxes, (b) => drawnByQr.get(b.qr) ?? b.current_quantity), [selectedBoxes, drawnByQr]);
  const draftNo = useMemo(() => draftBolNumber(selectedBoxes), [selectedBoxes]);
  const selectedPos = useMemo(() => Array.from(new Set(selectedDraws.map((d) => d.po).filter(Boolean))), [selectedDraws]);

  // Signatures whose PO matches a PO on the current selection. A PO can have more
  // than one signature (split deliveries / multiple scan sessions) → show them all.
  const matchingSigs = useMemo(() => {
    const pos = new Set(selectedPos.map(poNorm));
    if (!pos.size) return [];
    return signatures.filter((s) => s.po_number && s.drive_url && pos.has(poNorm(s.po_number)))
      .sort((a, b) => (Date.parse(b.timestamp) || 0) - (Date.parse(a.timestamp) || 0));
  }, [selectedPos, signatures]);
  const matchPos = useMemo(() => Array.from(new Set(matchingSigs.map((s) => s.po_number))), [matchingSigs]);
  // Route captured signatures to the right block by Role. Consignor rows are the
  // shipper's signature; everything else (incl. legacy blank-Role rows) is the
  // consignee/receiver signature.
  const consigneeSigs = useMemo(() => matchingSigs.filter((s) => !isConsignorRole(s)), [matchingSigs]);
  const consignorSigs = useMemo(() => matchingSigs.filter((s) => isConsignorRole(s)), [matchingSigs]);
  // The operator logged into the device when this sale was processed — used to
  // auto-attribute the consignor when there is no explicit consignor signature.
  const saleOperator = useMemo(() => matchingSigs.find((s) => s.operator)?.operator || "", [matchingSigs]);

  const applySignature = (s: Signature) =>
    // The consignee signs at collection, so its timestamp is the collection date —
    // set both the signed-date line and the document Date to it (editable after).
    setFields((f) => ({ ...f, driver: s.receiver_name || f.driver, signatureUrl: s.drive_url,
      receiverDate: s.timestamp ? fmtDate(s.timestamp) : f.receiverDate,
      date: s.timestamp ? fmtDate(s.timestamp) : f.date }));
  const clearSignature = () => setFields((f) => ({ ...f, signatureUrl: "", receiverDate: "" }));
  const applyConsignorSig = (s: Signature) =>
    setFields((f) => ({ ...f, consignor: s.receiver_name || f.consignor, consignorSigUrl: s.drive_url, consignorStamp: "", consignorDate: s.timestamp ? fmtDate(s.timestamp) : f.consignorDate }));
  const applyConsignorOperator = () =>
    setFields((f) => ({ ...f, consignor: saleOperator, consignorSigUrl: "", consignorStamp: AUTO_STAMP }));
  const clearConsignorSig = () => setFields((f) => ({ ...f, consignorSigUrl: "", consignorStamp: "", consignorDate: "" }));

  const toggle = (key: string) => setSel((s) => { const n = new Set(s); n.has(key) ? n.delete(key) : n.add(key); return n; });
  const toggleGroup = (ds: Draw[]) => setSel((s) => {
    const n = new Set(s); const all = ds.every((d) => n.has(d.key));
    ds.forEach((d) => all ? n.delete(d.key) : n.add(d.key)); return n;
  });
  // Master "select all": every draw NOT already shipped (so a large collection is one
  // click, and already-shipped sales aren't re-selected).
  const selectable = useMemo(() => draws.filter((d) => !shippedOf(d)), [draws, usedDraw]); // eslint-disable-line react-hooks/exhaustive-deps
  const allSelectableSelected = selectable.length > 0 && selectable.every((d) => sel.has(d.key));
  const toggleSelectAll = () => setSel((s) => {
    const n = new Set(s);
    if (selectable.every((d) => n.has(d.key))) selectable.forEach((d) => n.delete(d.key));
    else selectable.forEach((d) => n.add(d.key));
    return n;
  });
  // Ordering: sales NOT yet on a BOL float to the top (the actionable ones);
  // already-shipped sink. Ties break by most-recent sale.
  const grpOpen = (ds: Draw[]) => ds.some((d) => !shippedOf(d));
  const drawOrder = (a: Draw, b: Draw) =>
    (shippedOf(a) ? 1 : 0) - (shippedOf(b) ? 1 : 0)
    || (Date.parse(b.at || "") || 0) - (Date.parse(a.at || "") || 0);

  // Resolve the consignor block by precedence, honouring anything already set on
  // the form. Order: (1) a name/signature the operator entered or attached →
  // kept as-is; (2) a captured Consignor-role signature for the PO → name +
  // signature image; (3) the operator signed into the device at point of sale →
  // name + a digital-attestation stamp (no drawn signature); (4) the personal
  // "sign as consignor" fallback (Justin James's static signature).
  function deriveConsignor(preset: { name: string; sigUrl: string; stamp: string; date: string }, fallbackDate: string) {
    let name = preset.name.trim();
    let sigUrl = preset.sigUrl;
    let stamp = preset.stamp;
    let date = preset.date || fallbackDate;
    if (!name && !sigUrl && !stamp) {
      const cs = consignorSigs[0];
      if (cs) {
        name = cs.receiver_name || "";
        sigUrl = cs.drive_url || "";
        date = cs.timestamp ? fmtDate(cs.timestamp) : fallbackDate;
      } else if (saleOperator) {
        name = saleOperator;
        stamp = AUTO_STAMP;
      } else if (consignorSign) {
        name = CONSIGNOR_SIGNER;
      }
    }
    // Fill the signature line when nothing already does: the plant signatory
    // (Justin) gets his static signature; any other named consignor with no
    // captured signature = an operator signed into the device → attestation stamp.
    if (!sigUrl && !stamp) {
      if (name.toLowerCase() === CONSIGNOR_SIGNER.toLowerCase()) { if (consignorSign) sigUrl = CONSIGNOR_SIG_URL; }
      else if (name) stamp = AUTO_STAMP;
    }
    return { name, sigUrl, stamp, date };
  }

  function generate() {
    const shipTo = fields.shipTo.trim() || bol.customers.join(", ");
    const po = selectedPos.join(", ");
    setRegError(null);
    const docDate = fields.date.trim() || fmtDate(new Date().toISOString());   // never blank
    const receiverDate = fields.receiverDate || docDate;   // consignee date — always populated
    const c = deriveConsignor({ name: fields.consignor, sigUrl: fields.consignorSigUrl, stamp: fields.consignorStamp, date: fields.consignorDate }, docDate);
    setDoc({ bol, number: draftNo, date: docDate, po, shipTo, truck: fields.truck, trailer: fields.trailer,
      consignor: c.name, driver: fields.driver, signatureUrl: fields.signatureUrl, includeNeq, qrs: selectedBoxes.map((b) => b.qr), issued: false,
      receiverDate, consignorSigUrl: c.sigUrl, consignorStamp: c.stamp, consignorDate: c.date });
  }

  async function registerAndPrint() {
    if (!doc) return;
    setRegistering(true); setRegError(null);
    try {
      const r = await api.registerBol({
        created_by: doc.consignor || "dashboard", date: doc.date, ship_from: CONSIGNOR_FROM, ship_to: doc.shipTo,
        truck: doc.truck, trailer: doc.trailer, consignor: doc.consignor, driver: doc.driver, include_neq: doc.includeNeq,
        total_packages: doc.bol.totalPackages, total_quantity: doc.bol.totalQuantity, total_neq_kg: +doc.bol.totalNemKg.toFixed(3),
        classes: doc.bol.classes.join(", "), box_qrs: doc.qrs.join(","), lines_json: JSON.stringify(doc.bol.lines),
        signature_url: doc.signatureUrl, po: doc.po,
      });
      setDoc((d) => (d ? { ...d, number: r.bol_no, issued: true } : d));
      setSel(new Set());
      loadHistory();
      setTimeout(() => window.print(), 250);   // let the issued number paint first
    } catch (e) {
      setRegError(e instanceof Error ? e.message : String(e));
    } finally { setRegistering(false); }
  }

  function reprint(r: IssuedBol) {
    // Recompute from what actually shipped (quantity as of the BOL date) so the
    // printed document is correct even for a BOL built off the old case-template
    // total. Identical to the stored figures for a BOL that was already right.
    const bolObj = liveBolNote(r);
    const qrs = r.box_qrs.split(",").map((s) => s.trim()).filter(Boolean);
    // Prefer the PO stored on the BOL (sale-draw BOLs); fall back to the boxes' PO for legacy rows.
    const po = (r.po && r.po.trim()) ? r.po : Array.from(new Set(qrs.map(poForQr).filter(Boolean))).join(", ");
    const pos = new Set(po.split(",").map((s) => poNorm(s)).filter(Boolean));
    // All signatures captured for this BOL's PO(s) — drives both the date and the
    // consignor block below.
    const poSigs = pos.size ? signatures.filter((s) => s.po_number && pos.has(poNorm(s.po_number))) : [];
    // The exact consignee signature stored on this BOL (by URL), else the earliest
    // consignee signature captured for the PO.
    const sig = (r.signature_url ? signatures.find((s) => s.drive_url && s.drive_url === r.signature_url) : undefined)
      || poSigs.filter((s) => !isConsignorRole(s) && s.timestamp)
               .sort((a, b) => (Date.parse(a.timestamp) || 0) - (Date.parse(b.timestamp) || 0))[0];
    // The document date is the COLLECTION date — when the receiver signed at pickup —
    // which routinely pre-dates when the BOL was printed/registered. Prefer the
    // captured consignee signature's date; then the stored register Date; then the
    // creation timestamp (never today). This also makes the date robust to the
    // register's Date column not being saved.
    const collectionDate = sig?.timestamp ? fmtDate(sig.timestamp) : "";
    const createdDate = r.created_at ? fmtDate(r.created_at) : "";
    const docDate = collectionDate || r.date || (createdDate && createdDate !== "—" ? createdDate : fmtDate(new Date().toISOString()));
    const receiverDate = collectionDate || docDate;   // consignee date — always populated
    const rConsignorSig = poSigs.find((s) => isConsignorRole(s) && s.drive_url);
    const rOperator = poSigs.find((s) => s.operator)?.operator || "";
    let consignor = r.consignor_name || "";
    let consignorSigUrl = "", consignorStamp = "", consignorDate = docDate;
    if (rConsignorSig) {
      // A consignor signature was captured for this PO → use the drawn signature.
      consignor = consignor || rConsignorSig.receiver_name;
      consignorSigUrl = rConsignorSig.drive_url;
      consignorDate = rConsignorSig.timestamp ? fmtDate(rConsignorSig.timestamp) : docDate;
    } else if (!consignor && rOperator) {
      consignor = rOperator;   // no stored name → the operator who processed the sale
    } else if (!consignor && consignorSign) {
      consignor = CONSIGNOR_SIGNER;
    }
    // Fill the signature line: Justin (the plant signatory) → his static signature;
    // any other named consignor with no captured signature = an operator who was
    // signed into the device at point of sale → digital attestation stamp. This is
    // independent of finding a live Signatures row, so old app-issued BOLs (which
    // predate signature rows) still show the stamp on reprint.
    if (!consignorSigUrl && !consignorStamp) {
      if (consignor.trim().toLowerCase() === CONSIGNOR_SIGNER.toLowerCase()) consignorSigUrl = CONSIGNOR_SIG_URL;
      else if (consignor.trim()) consignorStamp = AUTO_STAMP;
    }
    setDoc({ bol: bolObj, number: r.bol_no, date: docDate, po, shipTo: r.ship_to, truck: r.truck, trailer: r.trailer,
      consignor, driver: r.driver_name, signatureUrl: r.signature_url, includeNeq: r.include_neq, qrs, issued: true,
      receiverDate, consignorSigUrl, consignorStamp, consignorDate });
  }

  // Body flag for print isolation + filename via document.title.
  useEffect(() => {
    if (typeof document === "undefined" || !doc) return;
    const prevTitle = document.title;
    document.body.classList.add("bol-open");
    document.title = `Nairn Det Plant - ${doc.number}`;
    return () => { document.body.classList.remove("bol-open"); document.title = prevTitle; };
  }, [doc]);

  return (
    <>
      <div className="grid grid-cols-2 gap-4 lg:grid-cols-4">
        <Stat label="Sales to ship" value={fmtNum(draws.filter((d) => !shippedOf(d)).length)} />
        <Stat label="Selected for this BOL" value={fmtNum(sel.size)} status={sel.size ? "ok" : undefined} />
        <Stat label="Line items" value={bol.lines.length} />
        <Stat label="Issued BOLs" value={fmtNum(history.length)} />
      </div>

      {!api.bolEnabled && (
        <Card className="border-t-4 border-t-warn"><CardBody>
          <div className="flex items-center gap-2 text-sm text-warn"><AlertTriangle size={16} /> Register not configured — BOLs print with a <b>DRAFT</b> number and aren&apos;t saved. Deploy the Apps Script web app and set <span className="font-mono">NEXT_PUBLIC_BOL_API</span> to enable numbered, saved BOLs.</div>
        </CardBody></Card>
      )}
      {bol.customers.length > 1 && (
        <Card className="border-t-4 border-t-warn"><CardBody>
          <div className="flex items-center gap-2 text-sm font-semibold text-warn"><AlertTriangle size={16} /> Selection spans {bol.customers.length} customers — a BOL is normally one consignee.</div>
        </CardBody></Card>
      )}

      {matchingSigs.length > 0 && (
        <Card className="border-t-4 border-t-accent"><CardBody>
          <div className="flex items-start gap-2">
            <PenLine size={16} className="mt-0.5 shrink-0 text-accent" />
            <div className="min-w-0 flex-1">
              <div className="text-sm font-semibold text-fg">
                Signatures captured for PO {matchPos.join(", ")} — matched to this BOL by PO number.
              </div>

              {/* Consignee (receiver) signatures */}
              <div className="mt-2 text-xs font-semibold uppercase tracking-wide text-muted">Consignee (receiver)</div>
              {consigneeSigs.length === 0 ? (
                <div className="mt-1 text-xs text-muted">No receiver signature captured for this PO yet.</div>
              ) : (
                <div className="mt-1 space-y-2">
                  {consigneeSigs.map((s) => {
                    const active = fields.signatureUrl === s.drive_url;
                    return (
                      <div key={s.drive_file_id || s.timestamp} className="flex items-center gap-3 rounded-lg border border-border p-2">
                        {/* eslint-disable-next-line @next/next/no-img-element */}
                        <img src={s.drive_url} alt="Captured signature" className="h-10 w-24 shrink-0 rounded bg-[#f3f4f6] object-contain" />
                        <div className="min-w-0 flex-1 text-xs">
                          <div className="truncate font-medium text-fg">{s.receiver_name || "(no name recorded)"}</div>
                          <div className="text-muted">PO {s.po_number} · {fmtTime(s.timestamp)}{s.operator ? ` · ${s.operator}` : ""}{s.item_count ? ` · ${fmtNum(s.item_count)} item(s)` : ""}</div>
                        </div>
                        {active ? (
                          <button onClick={clearSignature} className="shrink-0 rounded-lg border border-border px-2 py-1 text-xs font-medium text-muted hover:bg-bg">Attached ✓ · Remove</button>
                        ) : (
                          <button onClick={() => applySignature(s)} className="shrink-0 rounded-lg bg-accent px-2 py-1 text-xs font-semibold text-white">Auto-fill</button>
                        )}
                      </div>
                    );
                  })}
                </div>
              )}

              {/* Consignor (shipper) signature */}
              <div className="mt-3 text-xs font-semibold uppercase tracking-wide text-muted">Consignor (shipper)</div>
              {consignorSigs.length > 0 ? (
                <div className="mt-1 space-y-2">
                  {consignorSigs.map((s) => {
                    const active = fields.consignorSigUrl === s.drive_url;
                    return (
                      <div key={s.drive_file_id || s.timestamp} className="flex items-center gap-3 rounded-lg border border-border p-2">
                        {/* eslint-disable-next-line @next/next/no-img-element */}
                        <img src={s.drive_url} alt="Captured consignor signature" className="h-10 w-24 shrink-0 rounded bg-[#f3f4f6] object-contain" />
                        <div className="min-w-0 flex-1 text-xs">
                          <div className="truncate font-medium text-fg">{s.receiver_name || "(no name recorded)"}</div>
                          <div className="text-muted">PO {s.po_number} · {fmtTime(s.timestamp)}{s.operator ? ` · ${s.operator}` : ""}</div>
                        </div>
                        {active ? (
                          <button onClick={clearConsignorSig} className="shrink-0 rounded-lg border border-border px-2 py-1 text-xs font-medium text-muted hover:bg-bg">Attached ✓ · Remove</button>
                        ) : (
                          <button onClick={() => applyConsignorSig(s)} className="shrink-0 rounded-lg bg-accent px-2 py-1 text-xs font-semibold text-white">Auto-fill</button>
                        )}
                      </div>
                    );
                  })}
                </div>
              ) : (
                <div className="mt-1 flex items-center gap-3 rounded-lg border border-dashed border-border p-2 text-xs">
                  <div className="min-w-0 flex-1 text-muted">
                    No consignor signature captured. {saleOperator
                      ? <>Will be auto-signed as <b className="text-fg">{saleOperator}</b> (operator signed into the device at point of sale) with a digital attestation stamp{fields.consignor.trim() ? " — clear the consignor name to use this" : ""}.</>
                      : <>Falls back to the <b className="text-fg">{CONSIGNOR_SIGNER}</b> signature if enabled below.</>}
                  </div>
                  {saleOperator && !fields.consignor.trim() && (
                    <button onClick={applyConsignorOperator} className="shrink-0 rounded-lg bg-accent px-2 py-1 text-xs font-semibold text-white">Attest now</button>
                  )}
                </div>
              )}
            </div>
          </div>
        </CardBody></Card>
      )}

      <div className="grid grid-cols-1 gap-6 xl:grid-cols-3">
        <Card className="xl:col-span-2"><CardBody>
          <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
            <div className="text-sm font-semibold text-fg">Select boxes for this collection</div>
            <div className="flex items-center gap-3 text-xs">
              {sel.size > 0 && <span className="text-muted">{fmtNum(sel.size)} selected</span>}
              <label className="flex cursor-pointer items-center gap-1.5 font-medium text-fg">
                <input type="checkbox" checked={allSelectableSelected} onChange={toggleSelectAll} disabled={!selectable.length} />
                Select all{selectable.length ? ` (${fmtNum(selectable.length)})` : ""}
              </label>
              {sel.size > 0 && <button onClick={() => setSel(new Set())} className="underline text-muted hover:text-fg">clear</button>}
            </div>
          </div>
          {groups.length === 0 ? (
            <div className="rounded-xl border border-dashed border-border py-8 text-center text-sm text-muted">No sales to ship yet. Sell boxes (full or partial pool draws) in the app, then they appear here.</div>
          ) : (
            <div className="max-h-[26rem] space-y-3 overflow-auto">
              {groups.slice().sort((a, b) => (grpOpen(b.draws) ? 1 : 0) - (grpOpen(a.draws) ? 1 : 0)).map(({ customer, draws: cds }) => {
                // Split each customer's sales by PO so separate collections are
                // distinguishable — each PO cluster gets its own select-all toggle.
                // Open (not-yet-on-a-BOL) collections and sales float to the top.
                const byPo = new Map<string, Draw[]>();
                for (const d of cds) { const k = d.po || "(no PO)"; if (!byPo.has(k)) byPo.set(k, []); byPo.get(k)!.push(d); }
                const poGroups = Array.from(byPo, ([po, ds]) => ({ po, ds: ds.slice().sort(drawOrder) }))
                  .sort((a, b) => (grpOpen(b.ds) ? 1 : 0) - (grpOpen(a.ds) ? 1 : 0)
                    || (a.po === "(no PO)" ? 1 : 0) - (b.po === "(no PO)" ? 1 : 0)
                    || a.po.localeCompare(b.po, undefined, { numeric: true }));
                return (
                <div key={customer} className="rounded-xl border border-border">
                  <label className="flex cursor-pointer items-center gap-2 border-b border-border bg-bg px-3 py-2 text-sm font-semibold text-fg">
                    <input type="checkbox" checked={cds.every((d) => sel.has(d.key))} onChange={() => toggleGroup(cds)} />
                    {customer} <span className="font-normal text-muted">· {cds.length} sale(s) · {poGroups.length} PO(s)</span>
                  </label>
                  {poGroups.map(({ po, ds }) => (
                    <div key={po}>
                      <div className="flex items-center gap-2 border-b border-border bg-bg/50 px-3 py-1.5 pl-5 text-xs font-medium text-fg">
                        <label className="flex flex-1 cursor-pointer items-center gap-2">
                          <input type="checkbox" checked={ds.every((d) => sel.has(d.key))} onChange={() => toggleGroup(ds)} />
                          <span className={po === "(no PO)" ? "text-warn" : "text-accent"}>PO {po}</span>
                          <span className="font-normal text-muted">· {ds.length} sale(s) · {fmtNum(ds.reduce((s, d) => s + d.qty, 0))} u</span>
                        </label>
                        {api.bolEnabled && (
                          <button onClick={() => removeFromList(ds)} disabled={dismissing} title="Remove this PO cluster from the BOL list"
                            className="inline-flex shrink-0 items-center gap-1 rounded-lg border border-border px-2 py-0.5 font-normal text-muted hover:border-danger hover:text-danger disabled:opacity-50">
                            <Ban size={12} /> Remove
                          </button>
                        )}
                      </div>
                      <div className="divide-y divide-border">
                        {ds.map((d) => {
                          const used = shippedOf(d);
                          return (
                            <label key={d.key} className="flex cursor-pointer items-center gap-2 px-3 py-1.5 pl-8 text-sm hover:bg-bg/60">
                              <input type="checkbox" checked={sel.has(d.key)} onChange={() => toggle(d.key)} />
                              <span className="flex-1 truncate">{d.description || d.qr}</span>
                              {used && <span className="shrink-0 rounded bg-danger/10 px-1.5 py-0.5 text-[10px] font-medium text-danger" title="Already on a BOL">on {used}</span>}
                              <span className="w-32 shrink-0 text-right text-xs text-muted" title="When this sale was processed">{fmtTime(d.at)}</span>
                              <span className="w-16 shrink-0 text-right tabular-nums font-medium text-fg" title="Quantity drawn in this sale">{fmtNum(d.qty)} u</span>
                              <span className="hidden w-28 shrink-0 truncate text-right text-xs text-muted sm:inline">{d.qr}</span>
                              {api.bolEnabled && (
                                <button onClick={(e) => { e.preventDefault(); e.stopPropagation(); removeFromList([d]); }} disabled={dismissing}
                                  title="Remove this sale from the BOL list"
                                  className="shrink-0 rounded p-0.5 text-muted hover:text-danger disabled:opacity-50"><Ban size={13} /></button>
                              )}
                            </label>
                          );
                        })}
                      </div>
                    </div>
                  ))}
                </div>
                );
              })}
            </div>
          )}
          {removedDraws.length > 0 && (
            <details className="mt-3 rounded-xl border border-border">
              <summary className="cursor-pointer px-3 py-2 text-xs font-medium text-muted">
                <Ban size={12} className="mb-0.5 mr-1 inline" /> Removed from list ({removedDraws.length}) — click to review / restore
              </summary>
              <div className="max-h-48 divide-y divide-border overflow-auto border-t border-border">
                {removedDraws.map((d) => (
                  <div key={d.key} className="flex items-center gap-2 px-3 py-1.5 text-xs">
                    <span className="flex-1 truncate text-muted">{d.description || d.qr} <span className="font-mono">· {d.qr}</span>{d.po ? ` · PO ${d.po}` : ""}</span>
                    <button onClick={() => restoreToList([d.qr])} disabled={dismissing}
                      className="inline-flex shrink-0 items-center gap-1 rounded-lg border border-border px-2 py-0.5 hover:bg-bg disabled:opacity-50"><Undo2 size={12} /> Restore</button>
                  </div>
                ))}
              </div>
            </details>
          )}
        </CardBody></Card>

        <Card><CardBody>
          <div className="mb-3 text-sm font-semibold text-fg">Document details (editable)</div>
          <div className="space-y-2 text-sm">
            <Field label="Date" value={fields.date} onChange={(v) => setFields((f) => ({ ...f, date: v }))} />
            <div>
              <div className="mb-1 text-xs font-medium uppercase tracking-wide text-muted">Ship to (consignee) + delivery address</div>
              <textarea value={fields.shipTo} onChange={(e) => setFields((f) => ({ ...f, shipTo: e.target.value }))}
                rows={3} placeholder={bol.customers.join(", ") || "Customer + address"}
                className="w-full rounded-lg border border-border bg-bg px-2 py-1.5 text-sm outline-none focus:border-accent" />
            </div>
            <Field label="Truck #" value={fields.truck} onChange={(v) => setFields((f) => ({ ...f, truck: v }))} />
            <Field label="Trailer #" value={fields.trailer} onChange={(v) => setFields((f) => ({ ...f, trailer: v }))} />
            <Field label="Consignor name" value={fields.consignor} onChange={(v) => setFields((f) => ({ ...f, consignor: v }))} />
            {(fields.consignorSigUrl || fields.consignorStamp) && (
              <div className="flex items-center gap-2 rounded-lg border border-border bg-bg px-2 py-1 text-xs text-muted">
                {fields.consignorSigUrl ? (
                  <>
                    {/* eslint-disable-next-line @next/next/no-img-element */}
                    <img src={fields.consignorSigUrl} alt="Consignor signature" className="h-6 w-16 shrink-0 object-contain" />
                    <span className="flex-1">Consignor signature attached</span>
                  </>
                ) : (
                  <span className="flex-1">Consignor auto-signed (digital device attestation)</span>
                )}
                <button onClick={clearConsignorSig} className="underline hover:text-fg">clear</button>
              </div>
            )}
            <Field label="Driver / carrier / consignee name" value={fields.driver} onChange={(v) => setFields((f) => ({ ...f, driver: v }))} />
            {fields.signatureUrl && (
              <div className="flex items-center gap-2 rounded-lg border border-border bg-bg px-2 py-1 text-xs text-muted">
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img src={fields.signatureUrl} alt="Attached signature" className="h-6 w-16 shrink-0 object-contain" />
                <span className="flex-1">Signature attached</span>
                <button onClick={clearSignature} className="underline hover:text-fg">clear</button>
              </div>
            )}
            <label className="flex cursor-pointer items-center gap-2 pt-1 text-xs text-muted">
              <input type="checkbox" checked={consignorSign}
                onChange={(e) => {
                  const on = e.target.checked; setConsignorSign(on);
                  try { localStorage.setItem("nairn_consignor_sign", on ? "1" : "0"); } catch { /* ignore */ }
                  if (on && !fields.consignor.trim()) setFields((f) => ({ ...f, consignor: CONSIGNOR_SIGNER }));
                }} /> sign as consignor ({CONSIGNOR_SIGNER})
            </label>
            <label className="flex cursor-pointer items-center gap-2 pt-1 text-xs text-muted">
              <input type="checkbox" checked={includeNeq} onChange={(e) => setIncludeNeq(e.target.checked)} /> include Total NEQ on the document
            </label>
          </div>
          <button disabled={!sel.size} onClick={generate}
            className="mt-4 flex w-full items-center justify-center gap-2 rounded-lg bg-accent px-3 py-2 text-sm font-semibold text-white disabled:opacity-50">
            <FileText size={16} /> Generate BOL
          </button>
        </CardBody></Card>
      </div>

      {/* Quantity-reconciliation warning: issued BOLs whose stored (invoiced) total
          doesn't match what actually shipped (older BOLs built off the case template). */}
      {bolDrift.length > 0 && (
        <Card className="border-t-4 border-t-danger"><CardBody>
          <div className="flex items-start gap-2 text-sm">
            <AlertTriangle size={18} className="mt-0.5 shrink-0 text-danger" />
            <div>
              <div className="font-semibold text-danger">{bolDrift.length} issued BOL(s) don&apos;t match what actually shipped — check these against their invoices.</div>
              <div className="mt-1 text-muted">Built before the quantity fix, they summed the case template instead of each box&apos;s real contents (a re-shipped partial box is the usual cause).</div>
              <table className="mt-2 w-full max-w-xl text-xs">
                <thead className="text-left text-muted"><tr><th className="pr-3 font-medium">BOL</th><th className="pr-3 font-medium">Ship to</th><th className="pr-3 text-right font-medium">Invoiced</th><th className="pr-3 text-right font-medium">Actual</th><th className="pr-3 text-right font-medium">Over</th><th></th></tr></thead>
                <tbody>
                  {bolDrift.slice().sort((a, b) => (b.stored - b.actual) - (a.stored - a.actual)).map(({ r, stored, actual }) => (
                    <tr key={r.bol_no} className="border-t border-border/60">
                      <td className="py-1 pr-3 font-mono text-fg">{r.bol_no}</td>
                      <td className="py-1 pr-3 text-muted">{r.ship_to}</td>
                      <td className="py-1 pr-3 text-right tabular-nums">{fmtNum(stored)}</td>
                      <td className="py-1 pr-3 text-right tabular-nums">{fmtNum(Math.round(actual))}</td>
                      <td className="py-1 pr-3 text-right tabular-nums font-semibold text-danger">{stored > actual ? "+" : ""}{fmtNum(Math.round(stored - actual))}</td>
                      <td className="py-1 text-right">
                        {api.bolEnabled && (
                          <button onClick={() => correctBol(r)} disabled={correcting === r.bol_no}
                            className="inline-flex items-center gap-1 rounded-lg border border-danger/40 px-2 py-0.5 text-[11px] font-medium text-danger hover:bg-danger/10 disabled:opacity-50">
                            <PenLine size={12} /> {correcting === r.bol_no ? "Correcting…" : "Correct to actual"}
                          </button>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        </CardBody></Card>
      )}

      {/* Issued BOL history */}
      <Card><CardBody>
        <div className="mb-3 text-sm font-semibold text-fg">Issued BOLs ({history.length})</div>
        {history.length === 0 ? (
          <div className="text-sm text-muted">{api.bolEnabled ? "No BOLs issued yet." : "History appears here once the register is configured and BOLs are issued."}</div>
        ) : (
          <div className="max-h-[24rem] overflow-auto rounded-xl border border-border">
            <table className="w-full text-sm">
              <thead className="sticky top-0 bg-bg text-left text-xs uppercase tracking-wide text-muted">
                <tr>
                  <th className="px-3 py-2 font-medium">BOL No.</th><th className="px-3 py-2 font-medium">Issued</th>
                  <th className="px-3 py-2 font-medium">Ship to</th><th className="px-3 py-2 text-right font-medium">Pkgs</th>
                  <th className="px-3 py-2 text-right font-medium">Units</th><th className="px-3 py-2 font-medium">Classes</th><th className="px-3 py-2"></th>
                </tr>
              </thead>
              <tbody>
                {history.slice().sort((a, b) => b.bol_no.localeCompare(a.bol_no)).map((r) => {
                  const actual = r.status.toLowerCase() === "void" ? r.total_quantity : actualShipped(r);
                  const over = Math.round(actual) !== Math.round(r.total_quantity);
                  return (
                  <tr key={r.bol_no} className="border-t border-border hover:bg-bg/60">
                    <td className="px-3 py-2 font-semibold text-fg">{r.bol_no}</td>
                    <td className="px-3 py-2 text-muted">{fmtTime(r.created_at)}</td>
                    <td className="px-3 py-2">{r.ship_to}</td>
                    <td className="px-3 py-2 text-right tabular-nums">{fmtNum(r.total_packages)}</td>
                    <td className="px-3 py-2 text-right tabular-nums" title={over ? `Invoiced ${fmtNum(r.total_quantity)} · actually shipped ${fmtNum(Math.round(actual))}` : undefined}>
                      {over ? <span className="text-danger">{fmtNum(Math.round(actual))} <span className="text-[10px]">(inv {fmtNum(r.total_quantity)})</span></span> : fmtNum(r.total_quantity)}
                    </td>
                    <td className="px-3 py-2">{r.classes}</td>
                    <td className="px-3 py-2 text-right whitespace-nowrap">
                      <button onClick={() => reprint(r)} className="inline-flex items-center gap-1 rounded-lg border border-border px-2 py-1 text-xs hover:bg-bg"><RotateCcw size={13} /> Reprint</button>
                      {api.bolEnabled && (
                        <button onClick={() => voidBol(r)} disabled={voiding === r.bol_no}
                          className="ml-2 inline-flex items-center gap-1 rounded-lg border border-danger/40 px-2 py-1 text-xs text-danger hover:bg-danger/10 disabled:opacity-50">
                          <X size={13} /> {voiding === r.bol_no ? "Voiding…" : "Void"}
                        </button>
                      )}
                    </td>
                  </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </CardBody></Card>

      {doc && typeof document !== "undefined" && createPortal(
        <div className="bol-overlay">
          <div className="no-print sticky top-0 z-10 flex items-center justify-between gap-3 bg-[#2b2d31] px-4 py-3 text-sm text-white">
            <span>
              {doc.issued ? <>Issued <span className="font-mono">{doc.number}</span> ✓ — print 2 copies (customer + file).</>
                : <>Preview <span className="font-mono">{doc.number}</span>{regError && <span className="ml-2 text-[#ffb4b0]">· {regError}</span>}</>}
            </span>
            <span className="flex gap-2">
              {doc.issued ? (
                <button onClick={() => window.print()} className="flex items-center gap-1 rounded-lg bg-accent px-3 py-1.5 font-semibold text-white"><Printer size={15} /> Print</button>
              ) : api.bolEnabled ? (
                <button onClick={registerAndPrint} disabled={registering} className="flex items-center gap-1 rounded-lg bg-accent px-3 py-1.5 font-semibold text-white disabled:opacity-60">
                  <Printer size={15} /> {registering ? "Registering…" : "Register & Print"}
                </button>
              ) : (
                <button onClick={() => window.print()} className="flex items-center gap-1 rounded-lg bg-accent px-3 py-1.5 font-semibold text-white"><Printer size={15} /> Print (draft)</button>
              )}
              <button onClick={() => setDoc(null)} className="flex items-center gap-1 rounded-lg border border-white/30 px-3 py-1.5"><X size={15} /> Close</button>
            </span>
          </div>
          <BolDocument bol={doc.bol} number={doc.number} date={doc.date} po={doc.po} shipTo={doc.shipTo} truck={doc.truck} trailer={doc.trailer} consignor={doc.consignor} driver={doc.driver} signatureUrl={doc.signatureUrl} includeNeq={doc.includeNeq} receiverDate={doc.receiverDate} consignorSigUrl={doc.consignorSigUrl} consignorStamp={doc.consignorStamp} consignorDate={doc.consignorDate} />
        </div>,
        document.body
      )}
    </>
  );
}

function Field({ label, value, onChange }: { label: string; value: string; onChange: (v: string) => void }) {
  return (
    <div>
      <div className="mb-1 text-xs font-medium uppercase tracking-wide text-muted">{label}</div>
      <input value={value} onChange={(e) => onChange(e.target.value)} className="w-full rounded-lg border border-border bg-bg px-2 py-1.5 text-sm outline-none focus:border-accent" />
    </div>
  );
}

function BolDocument({ bol, number, date, po, shipTo, truck, trailer, consignor, driver, signatureUrl, includeNeq, receiverDate, consignorSigUrl, consignorStamp, consignorDate }:
  { bol: Bol; number: string; date: string; po: string; shipTo: string; truck: string; trailer: string; consignor: string; driver: string; signatureUrl: string; includeNeq: boolean; receiverDate: string; consignorSigUrl: string; consignorStamp: string; consignorDate: string }) {
  const placard = (c: string) => bol.classes.includes(c);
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
          <div className="f"><span className="k">Date</span><span className="v">{date}</span></div>
          <div className="f"><span className="k">BOL No.</span><span className="v">{number.startsWith("DRAFT") ? <span className="draft-stamp">{number}</span> : number}</span></div>
          {po && <div className="f"><span className="k">PO No.</span><span className="v">{po}</span></div>}
        </div>
      </div>

      <div className="parties">
        <div className="col">
          <div className="field"><span className="lbl">Shipped from</span><div className="box mid">{CONSIGNOR_FROM}</div></div>
          <div className="field"><span className="lbl">Ship to (consignee) — name &amp; delivery address</span><div className="box addr">{shipTo}</div></div>
        </div>
        <div className="col">
          <div className="field"><span className="lbl">Truck #</span><div className="box mid">{truck}</div></div>
          <div className="field"><span className="lbl">Trailer #</span><div className="box mid">{trailer}</div></div>
        </div>
      </div>

      <table>
        <caption>Dangerous goods description</caption>
        <thead>
          <tr>
            <th>UN No.</th><th>Shipping name</th><th className="num">Class</th><th className="num">PG</th>
            <th>Product description</th><th className="num"># Packages</th><th className="num">Quantity</th>
          </tr>
        </thead>
        <tbody>
          {bol.lines.map((l, i) => (
            <tr key={i}>
              <td className="un">{l.un}</td><td>{l.name}</td>
              <td className="cls"><span className="cls-badge">{l.cls}</span></td>
              <td className="pg">{l.pg}</td><td>{l.description}</td>
              <td className="n">{fmtNum(l.packages)}</td><td className="n">{fmtNum(l.quantity)}</td>
            </tr>
          ))}
          <tr className="empty"><td></td><td></td><td></td><td></td><td></td><td></td><td></td></tr>
        </tbody>
      </table>

      <div className="footrow">
        <div className="box2">
          <div className="placards">
            <div className="ttl">Placards applied (check if applicable)</div>
            {["1.1B", "1.4B", "1.4S"].map((c) => (
              <span key={c} className="pk"><span className={`chk${placard(c) ? " on" : ""}`}>{placard(c) ? "✓" : ""}</span>{c}</span>
            ))}
          </div>
        </div>
        <div className="box2">
          <div className="totals">
            <div className="t"><div className="tk">Total packages</div><div className="tv">{fmtNum(bol.totalPackages)}</div></div>
            <div className="t"><div className="tk">Total quantity</div><div className="tv">{fmtNum(bol.totalQuantity)}</div></div>
            {includeNeq && <div className="t opt"><div className="tk">Total NEQ</div><div className="tv">{bol.totalNemKg.toFixed(2)} kg</div></div>}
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
          <div className="sigline"><div className="l"><div className="cap">Print name</div><div className="u">{consignor}</div></div></div>
          <div className="sigline">
            <div className="l">
              <div className="cap">Signature</div>
              {consignorSigUrl ? (
                <div className="u sig">
                  {/* eslint-disable-next-line @next/next/no-img-element */}
                  <img className="sig-img sig-consignor" src={consignorSigUrl} alt="Consignor signature" onError={(e) => { (e.currentTarget as HTMLImageElement).style.display = "none"; }} />
                </div>
              ) : consignorStamp ? (
                <div className="u sig"><span className="digi-stamp">{consignorStamp}</span></div>
              ) : <div className="u"></div>}
            </div>
            <div className="l" style={{ maxWidth: "32mm" }}><div className="cap">Date</div><div className="u">{consignorDate}</div></div>
          </div>
        </div>
        <div className="s">
          <div className="role">Driver / carrier / consignee</div>
          <div className="sigline"><div className="l"><div className="cap">Name</div><div className="u">{driver}</div></div></div>
          <div className="sigline">
            <div className="l">
              <div className="cap">Signature</div>
              {signatureUrl ? (
                <div className="u sig">
                  {/* eslint-disable-next-line @next/next/no-img-element */}
                  <img className="sig-img sig-consignee" src={signatureUrl} alt="Receiver signature" />
                </div>
              ) : <div className="u"></div>}
            </div>
            <div className="l" style={{ maxWidth: "32mm" }}><div className="cap">Date</div><div className="u">{receiverDate}</div></div>
          </div>
        </div>
      </div>
    </div>
  );
}
