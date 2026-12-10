/**
 * Nairn Det Plant — Dashboard read-only API (Google Apps Script Web App)
 * ──────────────────────────────────────────────────────────────────────────────
 * Read-only JSON endpoints for the Inventory Operations dashboard. This is the
 * data layer that the static Next.js front-end (S3 + CloudFront) fetches from.
 * It returns JSON ALREADY IN THE SHAPE the dashboard's lib/api.ts expects, so the
 * future migration to AWS is a backend swap: re-implement these same shapes
 * behind an AWS API and re-point NEXT_PUBLIC_API_BASE — nothing in the UI changes.
 *
 * This script ONLY READS. It never writes inventory data — all writes happen
 * through the BlastStock scanner app's existing flows.
 *
 * ── Deploy ──────────────────────────────────────────────────────────────────
 *  1. Open the "Nairn Det Plant Inventory Labels" spreadsheet.
 *  2. Extensions → Apps Script. Paste this file (or add it as a new .gs).
 *     (Or run it standalone and set SHEET_ID below to the spreadsheet id.)
 *  3. Deploy → New deployment → type "Web app".
 *       Execute as: Me   ·   Who has access: Anyone
 *     (Read-only public data on an internal screen; add a token below to gate it.)
 *  4. Copy the /exec URL → set it as NEXT_PUBLIC_API_BASE in the web app's
 *     .env.local, with NEXT_PUBLIC_DATA_MODE=appsscript.
 *
 * Endpoints (GET ?action=…):
 *   ?action=stockOnHand    → { generated_at, count, items: [InventoryItem] }
 *   ?action=transactions   → { generated_at, count, items: [Transaction] }
 *   ?action=users          → { items: [User] }   (from User_Management)
 *   ?action=targets        → { items: [DailyTarget] }  (from Daily_Targets, if present)
 *
 * The dashboard computes production, pool flows, reconciliation and operator
 * stats client-side from these feeds, so that logic is identical in dev (gviz)
 * and prod (Apps Script) and survives the AWS swap. This script just serves the
 * raw-ish shapes.
 */

// The master "BlastStock" spreadsheet. Hardcoded so this works as a standalone
// script and survives re-paste (if BOUND to the sheet via Extensions → Apps
// Script it would be optional, but keeping the id here means it never needs
// re-setting). This is the "Nairn Det Plant Inventory Labels" / BlastStock sheet.
var SHEET_ID = '15eiq1d-w5av0JIf1u_x4kPAhUiDU_wJIMd3JgmQOxPM';

// Optional shared-secret. If non-empty, requests must include &token=THIS_VALUE
// (the web app sets NEXT_PUBLIC_API_TOKEN to match). Blank = no token check.
var API_TOKEN = '';

function doGet(e) {
  var params = (e && e.parameter) || {};
  try {
    if (API_TOKEN && params.token !== API_TOKEN) {
      return _json({ error: 'unauthorized' });
    }
    switch (params.action) {
      case 'stockOnHand':  return _json(stockOnHand_());
      case 'transactions': return _json(transactions_());
      case 'users':         return _json(users_());
      case 'targets':       return _json(targets_());
      case 'batchContents': return _json(batchContents_());
      case 'manufacturableLengths': return _json(manufacturableLengths_());
      case 'manufacturingReference': return _json(manufacturingReference_());
      case 'bols':          return _json(bols_());
      case 'returns':       return _json(returns_());
      case 'returnDismissals': return _json(dismissals_());
      case 'signatures':    return _json(signatures_());
      case 'snapshots':     return _json(snapshots_());
      case 'snapshotCsv':   return _json(snapshotCsv_(params.tab));
      case 'manualBols':    return _json(manualBols_());
      case 'visitorRoster': return _json(visitorRoster_());
      case 'visitorsOnSite': return _json(visitorsOnSite_());
      case 'visitors':      return _json(visitors_());
      default:              return _json({ error: 'unknown action', actions: ['stockOnHand', 'transactions', 'users', 'targets', 'batchContents', 'manufacturableLengths', 'manufacturingReference', 'bols', 'returns', 'returnDismissals', 'signatures', 'snapshots', 'snapshotCsv', 'manualBols', 'visitorRoster', 'visitorsOnSite', 'visitors'] });
    }
  } catch (err) {
    return _json({ error: String(err && err.message || err) });
  }
}

// ── Write-back: Bill of Lading register ──────────────────────────────────────
// POSTed from the dashboard as text/plain JSON {action:'createBol', ...}.
function doPost(e) {
  try {
    if (API_TOKEN && (!e.parameter || e.parameter.token !== API_TOKEN)) return _json({ error: 'unauthorized' });
    var body = {};
    try { body = JSON.parse(e.postData.contents); } catch (_) { return _json({ error: 'bad request body' }); }
    if (body.action === 'createBol') return _json(createBol_(body));
    if (body.action === 'voidBol') return _json(voidBol_(body));
    if (body.action === 'correctBol') return _json(correctBol_(body));
    if (body.action === 'logManualBol') return _json(logManualBol_(body));
    if (body.action === 'voidManualBol') return _json(voidManualBol_(body));
    if (body.action === 'signVisitorIn') return _json(signVisitorIn_(body));
    if (body.action === 'signVisitorOut') return _json(signVisitorOut_(body));
    if (body.action === 'createSnapshot') return _json(createSnapshot_(body));
    if (body.action === 'createReturn') return _json(createReturn_(body));
    if (body.action === 'dismissReturn') return _json(dismissReturn_(body));
    if (body.action === 'undismissReturn') return _json(undismissReturn_(body));
    if (body.action === 'updatePo' || body.action === 'amendSale') return _json(amendSale_(body));
    if (body.action === 'setTicketStation') return _json(setTicketStation_(body));
    return _json({ error: 'unknown action' });
  } catch (err) {
    return _json({ error: String(err && err.message || err) });
  }
}

// NOTE: 'PO' was added after launch (sale-draw BOLs) — keep it LAST so columns stay
// positionally aligned with rows written before it existed (createBol_ backfills the header).
var BOL_HEADERS = ['BOL_No', 'Created_At', 'Created_By', 'Date', 'Ship_From', 'Ship_To', 'Truck', 'Trailer',
  'Consignor_Name', 'Driver_Name', 'Total_Packages', 'Total_Quantity', 'Total_NEQ_kg', 'Include_NEQ',
  'Classes', 'Box_QRs', 'Lines_JSON', 'Status', 'Signature_URL', 'PO'];

function createBol_(b) {
  var lock = LockService.getScriptLock();
  lock.waitLock(20000);   // serialise so two issues never collide on a number
  try {
    var ss = _ss();
    var sh = ss.getSheetByName('BOL_Register');
    if (!sh) { sh = ss.insertSheet('BOL_Register'); sh.appendRow(BOL_HEADERS); }
    else {
      // Backfill the PO header on a register created before that column existed, so
      // readTab_ can read it and new rows land in the right column.
      var hdr0 = sh.getRange(1, 1, 1, sh.getLastColumn()).getValues()[0];
      if (hdr0.indexOf('PO') === -1) sh.getRange(1, sh.getLastColumn() + 1).setValue('PO');
    }
    var tz = ss.getSpreadsheetTimeZone();
    var year = Utilities.formatDate(new Date(), tz, 'yyyy');
    var data = sh.getDataRange().getValues();

    // Duplicate guard. The dashboard hides boxes already on a BOL, but that check
    // runs on a read that lags by minutes (and a second browser tab never sees the
    // first issue at all), so the same load can be registered twice — which is how
    // BOL-2026-0017/0018 both got the identical 70 boxes on 6 Nov. Only this server,
    // reading the register live under the lock, can reliably stop it. Reject when
    // every incoming box already sits on a single still-live (Issued) BOL — i.e. a
    // re-registration of the same load. A genuine re-ship (new boxes mixed in, or a
    // returned box) is not a subset of one prior BOL, so it still goes through.
    var qrCol = BOL_HEADERS.indexOf('Box_QRs');
    var statusCol = BOL_HEADERS.indexOf('Status');
    var poCol = BOL_HEADERS.indexOf('PO');
    // PO-aware so a partial pool draw can put the SAME box on two different POs' BOLs.
    // Only a re-registration of the same boxes AND the same PO is a duplicate.
    var normPo = function (s) { return String(s == null ? '' : s).trim().toUpperCase(); };
    var incoming = String(b.box_qrs || '').split(',').map(function (s) { return s.trim(); }).filter(String);
    var incomingPo = normPo(b.po);
    if (incoming.length) {
      for (var g = 1; g < data.length; g++) {
        if (String(data[g][statusCol] || '').toLowerCase() !== 'issued') continue;
        if (normPo(data[g][poCol]) !== incomingPo) continue;   // different PO → not the same shipment
        var existSet = {};
        String(data[g][qrCol] || '').split(',').forEach(function (q) { existSet[q.trim()] = true; });
        var allPresent = incoming.every(function (q) { return existSet[q]; });
        if (allPresent) {
          return { error: 'These ' + incoming.length + ' box(es) are already on ' + String(data[g][0]) +
            ' (issued ' + String(data[g][1]) + ') for PO ' + (incomingPo || '(none)') + '. No new BOL was created — reprint ' + String(data[g][0]) +
            ', or void it first if it was a mistake.', duplicate_of: String(data[g][0]) };
        }
      }
    }

    // Next sequence for this year.
    var max = 0, re = new RegExp('^BOL-' + year + '-(\\d+)$');
    for (var i = 1; i < data.length; i++) {
      var m = String(data[i][0] || '').match(re);
      if (m) { var n = parseInt(m[1], 10); if (n > max) max = n; }
    }
    var bolNo = 'BOL-' + year + '-' + ('0000' + (max + 1)).slice(-4);
    var createdAt = Utilities.formatDate(new Date(), tz, 'M/d/yyyy H:mm:ss');
    sh.appendRow([bolNo, createdAt, b.created_by || '', b.date || '', b.ship_from || '', b.ship_to || '',
      b.truck || '', b.trailer || '', b.consignor || '', b.driver || '',
      b.total_packages || 0, b.total_quantity || 0, b.total_neq_kg || 0, b.include_neq ? 'TRUE' : 'FALSE',
      b.classes || '', b.box_qrs || '', b.lines_json || '', 'Issued', b.signature_url || '', b.po || '']);
    return { bol_no: bolNo, created_at: createdAt };
  } finally {
    lock.releaseLock();
  }
}

// Void a BOL — mark an issued row's Status as 'Void' (never deletes the row, so the
// sequential register keeps its audit trail). Used to kill a mistaken duplicate
// like BOL-2026-0017. Once voided it drops out of the dashboard and no longer locks
// its boxes, so the real load can be re-registered if needed.
function voidBol_(b) {
  var no = String(b.bol_no || '').trim();
  if (!no) return { error: 'bol_no required' };
  var lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try {
    var ss = _ss();
    var sh = ss.getSheetByName('BOL_Register');
    if (!sh) return { error: 'no BOL register' };
    var data = sh.getDataRange().getValues();
    var statusCol = BOL_HEADERS.indexOf('Status');
    for (var i = 1; i < data.length; i++) {
      if (String(data[i][0] || '').trim() === no) {
        if (String(data[i][statusCol] || '').toLowerCase() === 'void') return { bol_no: no, status: 'Void', already: true };
        sh.getRange(i + 1, statusCol + 1).setValue('Void');
        return { bol_no: no, status: 'Void' };
      }
    }
    return { error: 'BOL ' + no + ' not found' };
  } finally {
    lock.releaseLock();
  }
}

// Correct an issued BOL's stored totals + line items to the true as-shipped
// figures (computed on the dashboard from each box's quantity as of the BOL date).
// For fixing a BOL built off the old case-template total BEFORE it's invoiced.
// Row kept (same number), only the quantity/line cells change; a Void BOL is left
// alone. The original is still reconstructable from Box_QRs + the log.
//   POST {action:'correctBol', bol_no, total_packages, total_quantity, total_neq_kg, classes, lines_json, corrected_by}
function correctBol_(b) {
  var no = String(b.bol_no || '').trim();
  if (!no) return { error: 'bol_no required' };
  var lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try {
    var sh = _ss().getSheetByName('BOL_Register');
    if (!sh) return { error: 'no BOL register' };
    var data = sh.getDataRange().getValues();
    var cStatus = BOL_HEADERS.indexOf('Status'), cPkg = BOL_HEADERS.indexOf('Total_Packages'),
        cQty = BOL_HEADERS.indexOf('Total_Quantity'), cNeq = BOL_HEADERS.indexOf('Total_NEQ_kg'),
        cCls = BOL_HEADERS.indexOf('Classes'), cLines = BOL_HEADERS.indexOf('Lines_JSON');
    for (var i = 1; i < data.length; i++) {
      if (String(data[i][0] || '').trim() !== no) continue;
      if (String(data[i][cStatus] || '').toLowerCase() === 'void') return { error: 'BOL ' + no + ' is void' };
      if (b.total_packages != null) sh.getRange(i + 1, cPkg + 1).setValue(b.total_packages);
      if (b.total_quantity != null) sh.getRange(i + 1, cQty + 1).setValue(b.total_quantity);
      if (b.total_neq_kg != null) sh.getRange(i + 1, cNeq + 1).setValue(b.total_neq_kg);
      if (b.classes != null) sh.getRange(i + 1, cCls + 1).setValue(String(b.classes));
      if (b.lines_json != null) sh.getRange(i + 1, cLines + 1).setValue(String(b.lines_json));
      return { bol_no: no, total_quantity: b.total_quantity, corrected: true };
    }
    return { error: 'BOL ' + no + ' not found' };
  } finally {
    lock.releaseLock();
  }
}

// ── Manual BOL ledger (standalone generator) ─────────────────────────────────
// A central, append-only record of every Bill of Lading made in the standalone
// BME-BOL-Generator.html that gets handed out company-wide. These are FREE-FORM,
// NOT tied to scanned inventory and never reconciled — a SEPARATE document class
// from BOL_Register, with their own sequential series BOL-M-YYYY-NNNN so the two
// never collide. This endpoint can ONLY append to / void rows in Manual_BOL_Log;
// it cannot touch inventory, the real BOL register, or anything else — safe to
// expose in the HTML that goes to everyone. Dashboard shows the log read-only.
// NOTE: 'Placards' was added after launch — keep it LAST so columns stay positionally
// aligned with rows written before it existed (logManualBol_ backfills the header).
var MANUAL_BOL_HEADERS = ['BOL_No', 'Logged_At', 'Date', 'PO', 'Ship_From', 'Ship_To', 'Truck', 'Trailer',
  'Consignor', 'Driver', 'Total_Packages', 'Total_Quantity', 'Total_NEQ_kg', 'Include_NEQ', 'Classes', 'Lines_JSON', 'Status', 'Consignor_Sig', 'Placards'];

function logManualBol_(b) {
  var lock = LockService.getScriptLock();
  lock.waitLock(20000);   // serialise so two saves never collide on a number
  try {
    var ss = _ss();
    var sh = ss.getSheetByName('Manual_BOL_Log');
    if (!sh) { sh = ss.insertSheet('Manual_BOL_Log'); sh.appendRow(MANUAL_BOL_HEADERS); }
    else {
      // Backfill the Placards header on a sheet created before that column existed,
      // so readTab_ can read it back and new rows land in the right column.
      var hdr = sh.getRange(1, 1, 1, sh.getLastColumn()).getValues()[0];
      if (hdr.indexOf('Placards') === -1) sh.getRange(1, sh.getLastColumn() + 1).setValue('Placards');
    }
    var tz = ss.getSpreadsheetTimeZone();
    var year = Utilities.formatDate(new Date(), tz, 'yyyy');
    var data = sh.getDataRange().getValues();
    var max = 0, re = new RegExp('^BOL-M-' + year + '-(\\d+)$');
    for (var i = 1; i < data.length; i++) {
      var m = String(data[i][0] || '').match(re);
      if (m) { var n = parseInt(m[1], 10); if (n > max) max = n; }
    }
    var bolNo = 'BOL-M-' + year + '-' + ('0000' + (max + 1)).slice(-4);
    var loggedAt = Utilities.formatDate(new Date(), tz, 'M/d/yyyy H:mm:ss');
    sh.appendRow([bolNo, loggedAt, b.date || '', b.po || '', b.ship_from || '', b.ship_to || '',
      b.truck || '', b.trailer || '', b.consignor || '', b.driver || '',
      b.total_packages || 0, b.total_quantity || 0, b.total_neq_kg || 0, b.include_neq ? 'TRUE' : 'FALSE',
      b.classes || '', b.lines_json || '', 'Logged', b.consignor_sig || '', b.placards || '']);
    return { bol_no: bolNo, logged_at: loggedAt };
  } finally {
    lock.releaseLock();
  }
}

// Void a manual-ledger BOL (a bad / test entry). Row kept for audit, Status → Void;
// the dashboard hides voided rows. Does not affect the inventory-backed register.
function voidManualBol_(b) {
  var no = String(b.bol_no || '').trim();
  if (!no) return { error: 'bol_no required' };
  var lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try {
    var sh = _ss().getSheetByName('Manual_BOL_Log');
    if (!sh) return { error: 'no manual BOL log' };
    var data = sh.getDataRange().getValues();
    var statusCol = MANUAL_BOL_HEADERS.indexOf('Status');
    for (var i = 1; i < data.length; i++) {
      if (String(data[i][0] || '').trim() === no) {
        if (String(data[i][statusCol] || '').toLowerCase() === 'void') return { bol_no: no, status: 'Void', already: true };
        sh.getRange(i + 1, statusCol + 1).setValue('Void');
        return { bol_no: no, status: 'Void' };
      }
    }
    return { error: 'manual BOL ' + no + ' not found' };
  } finally {
    lock.releaseLock();
  }
}

function manualBols_() {
  if (!_ss().getSheetByName('Manual_BOL_Log')) return { items: [] };
  var rows = readTab_('Manual_BOL_Log');
  return { items: rows.map(function (r) {
    return {
      bol_no: str_(r['BOL_No']),
      logged_at: str_(r['Logged_At']),
      date: str_(r['Date']),
      po: str_(r['PO']),
      ship_from: str_(r['Ship_From']),
      ship_to: str_(r['Ship_To']),
      truck: str_(r['Truck']),
      trailer: str_(r['Trailer']),
      consignor: str_(r['Consignor']),
      driver: str_(r['Driver']),
      total_packages: num_(r['Total_Packages']),
      total_quantity: num_(r['Total_Quantity']),
      total_neq_kg: num_(r['Total_NEQ_kg']),
      include_neq: str_(r['Include_NEQ']).toUpperCase() === 'TRUE',
      classes: str_(r['Classes']),
      placards: str_(r['Placards']),
      lines_json: str_(r['Lines_JSON']),
      status: str_(r['Status']) || 'Logged',
      consignor_sig: str_(r['Consignor_Sig'])
    };
  }) };
}

// ── Visitor / staff sign-in register (kitchen kiosk) ─────────────────────────
// A tablet by the kitchen signs visitors AND plant staff in and out, for a live
// "who's on site" roll-call (emergencies) and a visit history. The kiosk
// (web/public/visitors.html, served at the dashboard domain) POSTs here; the
// dashboard shows the log read-only.
//   Visitor_Log       — one row per sign-in; sign-out stamps the same row.
//   Visitor_Directory — frequent external visitors the office pre-loads (name,
//                       company, usual host) so they're one tap. Plant-staff names
//                       come from User_Management (names only — never PINs).
var VISITOR_LOG_HEADERS = ['Entry_ID', 'Type', 'Name', 'Company', 'Purpose', 'Host',
  'Sign_In_At', 'Sign_Out_At', 'Status', 'Date', 'Initial_Sig', 'Source'];
var VISITOR_DIR_HEADERS = ['Name', 'Company', 'Default_Host', 'Active'];

function signVisitorIn_(b) {
  var name = String(b.name || '').trim();
  if (!name) return { error: 'name required' };
  var lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try {
    var ss = _ss();
    var sh = ss.getSheetByName('Visitor_Log');
    if (!sh) { sh = ss.insertSheet('Visitor_Log'); sh.appendRow(VISITOR_LOG_HEADERS); }
    var tz = ss.getSpreadsheetTimeZone();
    var now = new Date();
    var entryId = 'V' + Utilities.formatDate(now, tz, 'yyyyMMddHHmmss') + '-' + Math.floor(Math.random() * 900 + 100);
    var at = Utilities.formatDate(now, tz, 'M/d/yyyy H:mm:ss');
    var day = Utilities.formatDate(now, tz, 'M/d/yyyy');
    sh.appendRow([entryId, String(b.type || 'Visitor'), name, String(b.company || ''), String(b.purpose || ''),
      String(b.host || ''), at, '', 'On-Site', day, String(b.initial_sig || ''), 'kiosk']);
    return { entry_id: entryId, name: name, sign_in_at: at };
  } finally {
    lock.releaseLock();
  }
}

function signVisitorOut_(b) {
  var id = String(b.entry_id || '').trim();
  if (!id) return { error: 'entry_id required' };
  var lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try {
    var sh = _ss().getSheetByName('Visitor_Log');
    if (!sh) return { error: 'no visitor log' };
    var data = sh.getDataRange().getValues();
    var cOut = VISITOR_LOG_HEADERS.indexOf('Sign_Out_At'), cStatus = VISITOR_LOG_HEADERS.indexOf('Status');
    var tz = _ss().getSpreadsheetTimeZone();
    var at = Utilities.formatDate(new Date(), tz, 'M/d/yyyy H:mm:ss');
    for (var i = 1; i < data.length; i++) {
      if (String(data[i][0] || '').trim() !== id) continue;
      if (String(data[i][cStatus] || '').toLowerCase() === 'signed-out') return { entry_id: id, already: true, sign_out_at: String(data[i][cOut]) };
      sh.getRange(i + 1, cOut + 1).setValue(at);
      sh.getRange(i + 1, cStatus + 1).setValue('Signed-Out');
      return { entry_id: id, name: String(data[i][VISITOR_LOG_HEADERS.indexOf('Name')]), sign_out_at: at };
    }
    return { error: 'entry ' + id + ' not found' };
  } finally {
    lock.releaseLock();
  }
}

// Names for the kiosk dropdowns. Staff = Active User_Management names (NO PINs).
// Visitors = the curated Visitor_Directory MERGED with everyone who has signed in
// before (learned from Visitor_Log), deduped by name, newest company/host winning
// — so a returning visitor just taps their name.
function visitorRoster_() {
  var ss = _ss();
  // Staff (names only — PINs never leave the sheet).
  var staff = [];
  if (ss.getSheetByName('User_Management')) {
    readTab_('User_Management').forEach(function (r) {
      var nm = str_(r['Name']);
      if (nm && /true|yes|active|^1$/i.test(String(r['Active']))) staff.push(nm);
    });
  }
  staff.sort(function (a, b) { return a.toLowerCase().localeCompare(b.toLowerCase()); });

  // Visitors: curated directory first, then learned from the log.
  var byName = {}; var order = [];
  var push = function (name, company, host) {
    name = String(name || '').trim(); if (!name) return;
    var k = name.toLowerCase();
    if (!byName[k]) { byName[k] = { name: name, company: '', host: '' }; order.push(k); }
    if (company) byName[k].company = String(company).trim();
    if (host) byName[k].host = String(host).trim();
  };
  // Create the directory tab (headers only) on first call so the office can fill it.
  var dir = ss.getSheetByName('Visitor_Directory');
  if (!dir) { dir = ss.insertSheet('Visitor_Directory'); dir.appendRow(VISITOR_DIR_HEADERS); }
  readTab_('Visitor_Directory').forEach(function (r) {
    if (/false|no|^0$|inactive/i.test(String(r['Active'] == null ? '' : r['Active']))) return;
    push(str_(r['Name']), str_(r['Company']), str_(r['Default_Host']));
  });
  // Learned from past sign-ins (visitors only; staff come from User_Management).
  if (ss.getSheetByName('Visitor_Log')) {
    readTab_('Visitor_Log').forEach(function (r) {
      if (String(r['Type'] || '').toLowerCase() === 'plant staff') return;
      push(str_(r['Name']), str_(r['Company']), str_(r['Host']));
    });
  }
  var directory = order.map(function (k) { return byName[k]; })
    .sort(function (a, b) { return a.name.toLowerCase().localeCompare(b.name.toLowerCase()); });

  return { staff: staff, directory: directory };
}

// Live "who's on site" list (Status = On-Site). Lean — no signatures.
function visitorsOnSite_() {
  if (!_ss().getSheetByName('Visitor_Log')) return { items: [] };
  var items = readTab_('Visitor_Log').filter(function (r) {
    return String(r['Status'] || '').toLowerCase() === 'on-site';
  }).map(function (r) {
    return { entry_id: str_(r['Entry_ID']), type: str_(r['Type']), name: str_(r['Name']),
      company: str_(r['Company']), host: str_(r['Host']), sign_in_at: localTs_(r['Sign_In_At']) };
  });
  return { items: items };
}

// Full visit history for the dashboard (lean — omits the stored signature so the
// payload stays small even over thousands of visits).
function visitors_() {
  if (!_ss().getSheetByName('Visitor_Log')) return { items: [] };
  var items = readTab_('Visitor_Log').map(function (r) {
    return { entry_id: str_(r['Entry_ID']), type: str_(r['Type']), name: str_(r['Name']),
      company: str_(r['Company']), purpose: str_(r['Purpose']), host: str_(r['Host']),
      sign_in_at: localTs_(r['Sign_In_At']), sign_out_at: localTs_(r['Sign_Out_At']),
      status: str_(r['Status']) || 'On-Site', date: str_(r['Date']) };
  }).filter(function (v) { return v.entry_id; });
  return { items: items };
}

// ── Month-end inventory snapshots (immutable audit record) ───────────────────
// An append-only, hash-chained record of inventory at a point in time, for an
// external audit trail. Captured SERVER-SIDE straight from Inventory_Master (not
// from client-sent data) so the record reflects the source of truth.
//
// Two tabs:
//   Inventory_Snapshots  — the manifest: one row per snapshot, with a SHA-256 of
//                          the frozen detail and a running chain hash. Editing,
//                          inserting, deleting or reordering any past snapshot
//                          breaks the chain, so tampering is provable.
//   SNAP_<period>         — the frozen per-box detail for that snapshot (one tab
//                          each), downloadable from the dashboard.
//
// NOTE: a Google Sheet is still editable by an owner — the chain makes changes
// DETECTABLE, not impossible. True write-once (WORM) comes when snapshots move to
// S3 object-lock under the AWS plan. See [[nairn-dashboard-architecture]].
var SNAP_MANIFEST = 'Inventory_Snapshots';
var SNAP_HEADERS = ['Snapshot_ID', 'Period', 'Captured_At', 'Captured_By', 'Reconciled', 'Trigger',
  'Scope', 'Item_Count', 'Total_Quantity', 'Class_Breakdown', 'Detail_Tab', 'SHA256', 'Prev_Chain', 'Chain'];
var SNAP_DETAIL_HEADERS = ['QR', 'Description', 'Type', 'Packaging_Class', 'Current_Quantity', 'Original_Quantity',
  'Current_Location', 'Current_Sub_Location', 'Status', 'Financial_No', 'ProdDate', 'Manufacturer', 'Customer', 'PO_Number'];

function _sha256(s) {
  var raw = Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, s, Utilities.Charset.UTF_8);
  return raw.map(function (b) { return ('0' + (b & 0xFF).toString(16)).slice(-2); }).join('');
}

// Deterministic CSV (same routine used at capture AND at verify, so a clean
// snapshot re-hashes to the stored SHA256).
function _snapCsv(rows) {
  return rows.map(function (r) {
    return r.map(function (v) {
      var s = (v == null) ? '' : String(v);
      return /[",\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
    }).join(',');
  }).join('\n');
}

// Capture the current Active inventory as a frozen, hash-chained snapshot.
//   POST {action:'createSnapshot', captured_by:'JJ', period:'2026-11'?, trigger:'button'|'auto'?}
function createSnapshot_(b) {
  var lock = LockService.getScriptLock();
  lock.waitLock(60000);   // a full capture can take a few seconds
  try {
    var ss = _ss();
    var tz = ss.getSpreadsheetTimeZone();
    var now = new Date();
    var trigger = (b.trigger === 'auto') ? 'auto' : 'button';
    var reconciled = (trigger === 'button');   // button = a human reconciliation sign-off
    var period = b.period ? String(b.period).trim() : Utilities.formatDate(now, tz, 'yyyy-MM');
    var capturedBy = String(b.captured_by || (trigger === 'auto' ? 'system (auto)' : 'dashboard')).trim();

    var inv = ss.getSheetByName('Inventory_Master');
    if (!inv) return { error: 'Inventory_Master not found' };
    var data = inv.getDataRange().getValues();
    var head = data[0].map(function (h) { return String(h).trim(); });
    var idx = {}; head.forEach(function (h, i) { idx[h] = i; });
    function v(row, name) { var i = idx[name]; return (i == null || i < 0) ? '' : row[i]; }
    var cStatus = idx['Status'];

    // Every Active (on-site) box, all types.
    var detail = [], totalQty = 0, classBreak = {};
    for (var i = 1; i < data.length; i++) {
      var row = data[i];
      if (String(row[cStatus] || '').trim() !== 'Active') continue;
      var cq = Number(String(v(row, 'Current_Quantity')).replace(/[, ]/g, '')) || 0;
      var cls = String(v(row, 'Packaging_Class') || '').trim() || '(none)';
      totalQty += cq;
      classBreak[cls] = (classBreak[cls] || 0) + cq;
      detail.push([
        String(v(row, 'QR')), String(v(row, 'Description')), String(v(row, 'Type')), cls,
        cq, Number(String(v(row, 'Original_Quantity')).replace(/[, ]/g, '')) || 0,
        String(v(row, 'Current_Location')), String(v(row, 'Current_Sub_Location')), String(v(row, 'Status')),
        String(v(row, 'Financial_No')), String(v(row, 'ProdDate_Formatted')), String(v(row, 'Manufacturer')),
        String(v(row, 'Customer')), String(v(row, 'PO_Number'))
      ]);
    }

    // Holding bays (parked assemblies) live in a SEPARATE tab (Holding_Contents),
    // invisible to Inventory_Master but real on-site stock: components already
    // consumed from the pools and not yet boxed as finished goods. Without them the
    // month-end anchor is blind to held caps/shells — exactly what broke the Nov
    // reconciliation. Fold each held row into the frozen detail (and the total) so
    // the snapshot is a complete picture: on-hand + pools + held. Mapped into the
    // fixed detail schema: Type 'HOLDING', bay as Current_Location, line as
    // Current_Sub_Location, Status 'Held'.
    var hold = ss.getSheetByName('Holding_Contents');
    var holdQty = 0, holdCount = 0;
    if (hold) {
      var hdata = hold.getDataRange().getValues();
      if (hdata.length > 1) {
        var hhead = hdata[0].map(function (h) { return String(h).trim(); });
        var hidx = {}; hhead.forEach(function (h, i) { hidx[h] = i; });
        var hv = function (row, name) { var i = hidx[name]; return (i == null || i < 0) ? '' : row[i]; };
        for (var j = 1; j < hdata.length; j++) {
          var hrow = hdata[j];
          var hitem = String(hv(hrow, 'Item_Description') || '').trim();
          if (!hitem) continue;
          var hq = Number(String(hv(hrow, 'Quantity')).replace(/[, ]/g, '')) || 0;
          var bay = String(hv(hrow, 'Holding_QR') || '').trim();
          var qid = String(hv(hrow, 'Entry_ID') || '').trim() || (bay + '#' + j);
          holdQty += hq; holdCount++;
          detail.push([
            qid, hitem, 'HOLDING', '',
            hq, hq,
            bay || 'Holding Bay', String(hv(hrow, 'Production_Line') || '').trim(), 'Held',
            '', '', '', '', ''
          ]);
        }
      }
    }
    if (holdQty) classBreak['Holding'] = (classBreak['Holding'] || 0) + holdQty;
    totalQty += holdQty;

    // Sort by QR so the serialisation (and its hash) is deterministic.
    detail.sort(function (a, b) { return String(a[0]).localeCompare(String(b[0])); });

    var sha = _sha256(_snapCsv([SNAP_DETAIL_HEADERS].concat(detail)));

    // Manifest: version within the period, and the previous chain value.
    var man = ss.getSheetByName(SNAP_MANIFEST);
    if (!man) { man = ss.insertSheet(SNAP_MANIFEST); man.appendRow(SNAP_HEADERS); }
    var mdata = man.getDataRange().getValues();
    var chainCol = SNAP_HEADERS.indexOf('Chain');
    var prevChain = mdata.length > 1 ? String(mdata[mdata.length - 1][chainCol] || '') : '';
    var seen = 0;
    for (var r = 1; r < mdata.length; r++) { if (String(mdata[r][1]).trim() === period) seen++; }
    var suffix = seen ? ('-v' + (seen + 1)) : '';
    var id = 'SNAP-' + period + suffix;
    var detailTab = 'SNAP_' + period + suffix;
    var chain = _sha256(prevChain + '|' + id + '|' + sha + '|' + period + '|' + capturedBy + '|' + detail.length);

    // Frozen detail tab.
    if (ss.getSheetByName(detailTab)) ss.deleteSheet(ss.getSheetByName(detailTab)); // only if an aborted prior attempt left one
    var dsh = ss.insertSheet(detailTab);
    dsh.appendRow(SNAP_DETAIL_HEADERS);
    if (detail.length) dsh.getRange(2, 1, detail.length, SNAP_DETAIL_HEADERS.length).setValues(detail);
    try { dsh.protect().setDescription('Immutable inventory snapshot ' + id).setWarningOnly(true); } catch (e) {}

    man.appendRow([id, period, Utilities.formatDate(now, tz, 'M/d/yyyy H:mm:ss'), capturedBy,
      reconciled ? 'TRUE' : 'FALSE', trigger, 'Active on-site + holding bays (all types)', detail.length, totalQty,
      JSON.stringify(classBreak), detailTab, sha, prevChain, chain]);

    return { snapshot_id: id, period: period, detail_tab: detailTab, item_count: detail.length,
      total_quantity: totalQty, holding_quantity: holdQty, holding_count: holdCount, sha256: sha, reconciled: reconciled };
  } finally {
    lock.releaseLock();
  }
}

function snapshots_() {
  if (!_ss().getSheetByName(SNAP_MANIFEST)) return { items: [] };
  var rows = readTab_(SNAP_MANIFEST);
  var items = rows.map(function (r) {
    return { snapshot_id: str_(r['Snapshot_ID']), period: str_(r['Period']), captured_at: localTs_(r['Captured_At']),
      captured_by: str_(r['Captured_By']), reconciled: /true/i.test(String(r['Reconciled'])), trigger: str_(r['Trigger']),
      scope: str_(r['Scope']), item_count: num_(r['Item_Count']), total_quantity: num_(r['Total_Quantity']),
      class_breakdown: str_(r['Class_Breakdown']), detail_tab: str_(r['Detail_Tab']), sha256: str_(r['SHA256']),
      prev_chain: str_(r['Prev_Chain']), chain: str_(r['Chain']) };
  }).filter(function (s) { return s.snapshot_id; });
  return { items: items };
}

// Return a snapshot detail tab as its canonical CSV (for download + verify). Built
// with the SAME routine as capture, so an untampered snapshot re-hashes to its
// stored SHA256.
function snapshotCsv_(tab) {
  tab = String(tab || '').trim();
  if (!/^SNAP_/.test(tab)) return { error: 'invalid snapshot tab' };
  var sh = _ss().getSheetByName(tab);
  if (!sh) return { error: 'snapshot ' + tab + ' not found' };
  var values = sh.getDataRange().getValues();
  var rows = values.map(function (r) { return r.map(function (c) { return (c == null) ? '' : c; }); });
  var csv = _snapCsv(rows);
  return { tab: tab, csv: csv, sha256: _sha256(csv) };
}

// ── Automated fallback: snapshot the prior month on the 1st if none was taken ──
// Install once from the editor: pick installSnapshotTrigger in the Run dropdown and
// Run it. It fires on the 1st at 02:00; if the button was already used for that
// month, it does nothing. (No trailing underscore, so it shows in the Run list.)
function monthlySnapshotFallback_() {
  var ss = _ss(); var tz = ss.getSpreadsheetTimeZone();
  var now = new Date();
  var prior = new Date(now.getFullYear(), now.getMonth() - 1, 1);
  var period = Utilities.formatDate(prior, tz, 'yyyy-MM');
  var man = ss.getSheetByName(SNAP_MANIFEST);
  if (man) {
    var md = man.getDataRange().getValues();
    for (var i = 1; i < md.length; i++) { if (String(md[i][1]).trim() === period) return; }   // already done
  }
  createSnapshot_({ period: period, trigger: 'auto', captured_by: 'system (auto month-end)' });
}

function installSnapshotTrigger() {
  ScriptApp.getProjectTriggers().forEach(function (t) {
    if (t.getHandlerFunction() === 'monthlySnapshotFallback_') ScriptApp.deleteTrigger(t);
  });
  ScriptApp.newTrigger('monthlySnapshotFallback_').timeBased().onMonthDay(1).atHour(2).create();
  return 'installed';
}

// ── Write-back: Goods Return register ────────────────────────────────────────
// POSTed from the dashboard as text/plain JSON {action:'createReturn', ...}.
// Mirrors the BOL register: serialised sequential number RTN-YYYY-NNNN written to
// a Return_Register tab (created on first use). A return note is the inbound twin
// of a BOL — the plant is the consignee receiving the goods back.
var RETURN_HEADERS = ['RTN_No', 'Created_At', 'Created_By', 'Date', 'Returned_From', 'Returned_To', 'Received_Into',
  'Carrier', 'Received_By', 'Truck', 'Trailer', 'Total_Packages', 'Total_Quantity', 'Total_NEQ_kg', 'Include_NEQ',
  'Classes', 'Box_QRs', 'Lines_JSON', 'Reason', 'Status'];

function createReturn_(b) {
  var lock = LockService.getScriptLock();
  lock.waitLock(20000);   // serialise so two issues never collide on a number
  try {
    var ss = _ss();
    var sh = ss.getSheetByName('Return_Register');
    if (!sh) { sh = ss.insertSheet('Return_Register'); sh.appendRow(RETURN_HEADERS); }
    var tz = ss.getSpreadsheetTimeZone();
    var year = Utilities.formatDate(new Date(), tz, 'yyyy');
    var data = sh.getDataRange().getValues();
    var max = 0, re = new RegExp('^RTN-' + year + '-(\\d+)$');
    for (var i = 1; i < data.length; i++) {
      var m = String(data[i][0] || '').match(re);
      if (m) { var n = parseInt(m[1], 10); if (n > max) max = n; }
    }
    var rtnNo = 'RTN-' + year + '-' + ('0000' + (max + 1)).slice(-4);
    var createdAt = Utilities.formatDate(new Date(), tz, 'M/d/yyyy H:mm:ss');
    sh.appendRow([rtnNo, createdAt, b.created_by || '', b.date || '', b.returned_from || '', b.returned_to || '',
      b.received_into || '', b.carrier || '', b.received_by || '', b.truck || '', b.trailer || '',
      b.total_packages || 0, b.total_quantity || 0, b.total_neq_kg || 0, b.include_neq ? 'TRUE' : 'FALSE',
      b.classes || '', b.box_qrs || '', b.lines_json || '', b.reason || '', 'Issued']);
    return { rtn_no: rtnNo, created_at: createdAt };
  } finally {
    lock.releaseLock();
  }
}

function returns_() {
  if (!_ss().getSheetByName('Return_Register')) return { items: [] };
  var rows = readTab_('Return_Register');
  var items = rows.map(function (r) {
    return { rtn_no: str_(r['RTN_No']), created_at: localTs_(r['Created_At']), created_by: str_(r['Created_By']),
      date: str_(r['Date']), returned_from: str_(r['Returned_From']), returned_to: str_(r['Returned_To']),
      received_into: str_(r['Received_Into']), carrier: str_(r['Carrier']), received_by: str_(r['Received_By']),
      truck: str_(r['Truck']), trailer: str_(r['Trailer']), total_packages: num_(r['Total_Packages']),
      total_quantity: num_(r['Total_Quantity']), total_neq_kg: num_(r['Total_NEQ_kg']),
      include_neq: /true/i.test(String(r['Include_NEQ'])), classes: str_(r['Classes']),
      box_qrs: str_(r['Box_QRs']), lines_json: str_(r['Lines_JSON']), reason: str_(r['Reason']), status: str_(r['Status']) };
  }).filter(function (b) { return b.rtn_no; });
  return { items: items };
}

// ── Returns: dismiss a detected "return" that isn't really one ────────────────
// The Returns tab detects a box as returned from its Sold→Active + Off-Site→here
// transitions. Sometimes that fires on a non-return — e.g. a box pulled for an
// order then put straight back when the order was wrong. This lets the dashboard
// mark such a box "not a return" so it drops off the list, WITHOUT touching the
// box or the Transaction_Log. We record QR + the return timestamp that was
// dismissed, so if the box is genuinely returned again LATER (a newer Sold→Active
// than Return_Ts) it reappears on its own. Append-only + an Active flag, so an
// undo just flips Active to FALSE — the audit trail is kept.
var RETURN_DISMISS = 'Return_Dismissals';
var RDISMISS_HEADERS = ['QR', 'Return_Ts', 'Dismissed_At', 'Dismissed_By', 'Reason', 'Active'];

function dismissReturn_(b) {
  // Accepts items:[{qr, return_ts}] or qrs:[...] (+ optional return_ts for all).
  var items = b.items && b.items.length ? b.items
    : (b.qrs || []).map(function (q) { return { qr: q, return_ts: b.return_ts || '' }; });
  items = items.filter(function (it) { return it && String(it.qr || '').trim(); });
  if (!items.length) return { error: 'no qrs to dismiss' };
  var by = String(b.by || b.dismissed_by || 'dashboard').trim();
  var reason = String(b.reason || '').trim();
  var lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try {
    var ss = _ss();
    var sh = ss.getSheetByName(RETURN_DISMISS);
    if (!sh) { sh = ss.insertSheet(RETURN_DISMISS); sh.appendRow(RDISMISS_HEADERS); }
    var tz = ss.getSpreadsheetTimeZone();
    var now = Utilities.formatDate(new Date(), tz, 'M/d/yyyy H:mm:ss');
    items.forEach(function (it) {
      sh.appendRow([String(it.qr).trim(), String(it.return_ts || ''), now, by, reason, 'TRUE']);
    });
    return { dismissed: items.length };
  } finally { lock.releaseLock(); }
}

function undismissReturn_(b) {
  var qrs = (b.qrs || []).map(function (q) { return String(q).trim(); }).filter(String);
  if (!qrs.length) return { error: 'no qrs' };
  var want = {}; qrs.forEach(function (q) { want[q] = true; });
  var lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try {
    var ss = _ss();
    var sh = ss.getSheetByName(RETURN_DISMISS);
    if (!sh) return { undismissed: 0 };
    var data = sh.getDataRange().getValues();
    var c = {}; data[0].forEach(function (h, i) { c[String(h).trim()] = i; });
    var n = 0;
    for (var i = 1; i < data.length; i++) {
      if (want[String(data[i][c['QR']]).trim()] && String(data[i][c['Active']]).toUpperCase() !== 'FALSE') {
        sh.getRange(i + 1, c['Active'] + 1).setValue('FALSE'); n++;
      }
    }
    return { undismissed: n };
  } finally { lock.releaseLock(); }
}

function dismissals_() {
  if (!_ss().getSheetByName(RETURN_DISMISS)) return { items: [] };
  var rows = readTab_(RETURN_DISMISS);
  var items = rows.map(function (r) {
    return { qr: str_(r['QR']), return_ts: str_(r['Return_Ts']), dismissed_at: localTs_(r['Dismissed_At']),
      dismissed_by: str_(r['Dismissed_By']), reason: str_(r['Reason']), active: /true/i.test(String(r['Active'])) };
  }).filter(function (d) { return d.qr && d.active; });
  return { items: items };
}

// ── Write-back: amend PO and/or customer on sold boxes ───────────────────────
// Manager correction made from the dashboard's Sales History tab when an
// operator missed the PO number and/or customer at point of sale. Sets
// PO_Number and/or Customer on the Inventory_Master row(s) for the given box
// QR(s) and appends an audited PO_UPDATE / CUSTOMER_UPDATE row to
// Transaction_Log for each field that actually changes. Because a BOL derives
// its PO live from the boxes, reprinting the box's existing BOL carries the PO —
// the immutable BOL_Register is never rewritten. No-op fields are skipped (no
// redundant writes or audit rows).
// With mark_sold:true it also records the SALE itself for boxes that were moved
// Off-Site without one — sets Status='Sold' and appends a Status→Sold record
// (idempotent: skipped for boxes that already have that record) so they enter
// the sales pipeline.
//   POST {action:'amendSale', qrs:[...], po:'PO12345', customer:'Acme', mark_sold:true, user:'JJ'}
function amendSale_(b) {
  var qrs = (b.qrs || []).map(function (q) { return String(q).trim(); }).filter(Boolean);
  var po = String(b.po == null ? '' : b.po).trim();
  var customer = String(b.customer == null ? '' : b.customer).trim();
  var markSold = b.mark_sold === true || b.markSold === true;
  var user = String(b.user || '').trim() || 'dashboard';
  if (!qrs.length || (!po && !customer && !markSold)) return { error: 'qrs and at least one of po/customer/mark_sold are required' };

  var lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try {
    var ss = _ss();
    var inv = ss.getSheetByName('Inventory_Master');
    if (!inv) return { error: 'Inventory_Master not found' };
    var data = inv.getDataRange().getValues();
    var head = data[0].map(function (h) { return String(h).trim(); });
    var cQr = head.indexOf('QR'), cPo = head.indexOf('PO_Number'), cCust = head.indexOf('Customer'), cStatus = head.indexOf('Status');
    var cUpdAt = head.indexOf('Last_Updated_At'), cUpdBy = head.indexOf('Last_Updated_By');
    if (cQr < 0) return { error: 'QR column missing' };
    if (po && cPo < 0) return { error: 'PO_Number column missing' };
    if (customer && cCust < 0) return { error: 'Customer column missing' };
    if (markSold && cStatus < 0) return { error: 'Status column missing' };

    var tz = ss.getSpreadsheetTimeZone();
    var nowStr = Utilities.formatDate(new Date(), tz, 'M/d/yyyy H:mm:ss');
    var want = {}; qrs.forEach(function (q) { want[q] = true; });
    var tlog = ss.getSheetByName('Transaction_Log');

    // For idempotent mark-sold: which requested QRs already have a Status→Sold record.
    var alreadySold = {};
    if (markSold && tlog) {
      var tv = tlog.getDataRange().getValues();
      var th0 = tv[0].map(function (h) { return String(h).trim(); });
      var tq = th0.indexOf('QR'), tf = th0.indexOf('Field'), tn = th0.indexOf('New_Value');
      for (var r = 1; r < tv.length; r++) {
        if (String(tv[r][tf]) === 'Status' && String(tv[r][tn]) === 'Sold') alreadySold[String(tv[r][tq]).trim()] = true;
      }
    }

    var updates = [];   // { qr, oldPo, oldCust, oldStatus, changedPo, changedCust, doSold }
    for (var i = 1; i < data.length; i++) {
      var qr = String(data[i][cQr] || '').trim();
      if (!want[qr]) continue;
      var oldPo = cPo >= 0 ? String(data[i][cPo] || '').trim() : '';
      var oldCust = cCust >= 0 ? String(data[i][cCust] || '').trim() : '';
      var oldStatus = cStatus >= 0 ? String(data[i][cStatus] || '').trim() : '';
      var changedPo = !!po && po !== oldPo;
      var changedCust = !!customer && customer !== oldCust;
      var doSold = markSold && !alreadySold[qr];   // write the missing sale record
      if (!changedPo && !changedCust && !doSold) continue;
      if (changedPo) inv.getRange(i + 1, cPo + 1).setValue(po);
      if (changedCust) inv.getRange(i + 1, cCust + 1).setValue(customer);
      if (doSold && oldStatus !== 'Sold') inv.getRange(i + 1, cStatus + 1).setValue('Sold');
      if (cUpdAt >= 0) inv.getRange(i + 1, cUpdAt + 1).setValue(nowStr);
      if (cUpdBy >= 0) inv.getRange(i + 1, cUpdBy + 1).setValue(user);
      updates.push({ qr: qr, oldPo: oldPo, oldCust: oldCust, oldStatus: oldStatus, changedPo: changedPo, changedCust: changedCust, doSold: doSold });
    }

    // Audit trail: PO_UPDATE / CUSTOMER_UPDATE / Status→Sold per box, only for
    // fields that changed (matches the log schema so the dashboard picks them up).
    var txns = 0;
    if (tlog && updates.length) {
      var thead = tlog.getRange(1, 1, 1, tlog.getLastColumn()).getValues()[0].map(function (h) { return String(h).trim(); });
      var logTxn = function (qr, type, field, oldV, newV, reason) {
        var row = new Array(thead.length).fill('');
        setCol_(row, thead, 'Timestamp', nowStr);
        setCol_(row, thead, 'QR', qr);
        setCol_(row, thead, 'Type', type);
        setCol_(row, thead, 'Field', field);
        setCol_(row, thead, 'Old_Value', oldV);
        setCol_(row, thead, 'New_Value', newV);
        setCol_(row, thead, 'Reason', reason);
        setCol_(row, thead, 'User', user);
        setCol_(row, thead, 'Source', 'dashboard');
        tlog.appendRow(row);
        txns++;
      };
      updates.forEach(function (u) {
        if (u.doSold) logTxn(u.qr, 'STATUS_CHANGE', 'Status', u.oldStatus, 'Sold', 'Marked sold via dashboard');
        if (u.changedPo) logTxn(u.qr, 'PO_UPDATE', 'PO_Number', u.oldPo, po, 'PO amendment via dashboard');
        if (u.changedCust) logTxn(u.qr, 'CUSTOMER_UPDATE', 'Customer', u.oldCust, customer, 'Customer amendment via dashboard');
      });
    }
    return { updated: updates.length, txns: txns, qrs: updates.map(function (u) { return u.qr; }), po: po, customer: customer, mark_sold: markSold };
  } finally {
    lock.releaseLock();
  }
}

function setCol_(row, headers, name, value) {
  var i = headers.indexOf(name);
  if (i >= 0) row[i] = value;
}

// ── Write-back: set a ticket's Station (retro-fit older tickets) ─────────────
// Sets the Station cell on the Tickets row and appends a STATION_SET audit event.
//   POST {action:'setTicketStation', ticket_id:'TKT-2026-0007', station:'Crimp 2', user:'AT'}
function setTicketStation_(b) {
  var ticketId = String(b.ticket_id || '').trim();
  var station = String(b.station == null ? '' : b.station).trim();
  var user = String(b.user || '').trim() || 'dashboard';
  if (!ticketId || !station) return { error: 'ticket_id and station are required' };

  var lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try {
    var ss = _ss();
    var sh = ss.getSheetByName('Tickets');
    if (!sh) return { error: 'Tickets sheet not found' };
    var data = sh.getDataRange().getValues();
    var head = data[0].map(function (h) { return String(h).trim(); });
    var cId = head.indexOf('Ticket_ID');
    var cStation = -1;
    for (var j = 0; j < head.length; j++) { if (/station/i.test(head[j])) { cStation = j; break; } }
    var cUpdAt = head.indexOf('Last_Updated_At'), cUpdBy = head.indexOf('Last_Updated_By');
    if (cId < 0) return { error: 'Ticket_ID column missing' };
    if (cStation < 0) return { error: 'Station column not found in Tickets' };

    var tz = ss.getSpreadsheetTimeZone();
    var nowStr = Utilities.formatDate(new Date(), tz, 'M/d/yyyy H:mm:ss');
    var oldStation = '', found = false;
    for (var i = 1; i < data.length; i++) {
      if (String(data[i][cId]).trim() !== ticketId) continue;
      found = true;
      oldStation = String(data[i][cStation] || '').trim();
      sh.getRange(i + 1, cStation + 1).setValue(station);
      if (cUpdAt >= 0) sh.getRange(i + 1, cUpdAt + 1).setValue(nowStr);
      if (cUpdBy >= 0) sh.getRange(i + 1, cUpdBy + 1).setValue(user);
      break;
    }
    if (!found) return { error: 'Ticket ' + ticketId + ' not found' };

    var ev = ss.getSheetByName('Ticket_Events');
    if (ev) {
      var ehead = ev.getRange(1, 1, 1, ev.getLastColumn()).getValues()[0].map(function (h) { return String(h).trim(); });
      var row = new Array(ehead.length).fill('');
      setCol_(row, ehead, 'Timestamp', nowStr);
      setCol_(row, ehead, 'Ticket_ID', ticketId);
      setCol_(row, ehead, 'Event_Type', 'STATION_SET');
      setCol_(row, ehead, 'User', user);
      setCol_(row, ehead, 'From_Value', oldStation);
      setCol_(row, ehead, 'To_Value', station);
      setCol_(row, ehead, 'Notes', 'Station set via dashboard');
      ev.appendRow(row);
    }
    return { updated: 1, ticket_id: ticketId, station: station };
  } finally {
    lock.releaseLock();
  }
}

function bols_() {
  if (!_ss().getSheetByName('BOL_Register')) return { items: [] };
  var rows = readTab_('BOL_Register');
  var items = rows.map(function (r) {
    return { bol_no: str_(r['BOL_No']), created_at: localTs_(r['Created_At']), created_by: str_(r['Created_By']),
      date: str_(r['Date']), ship_from: str_(r['Ship_From']), ship_to: str_(r['Ship_To']),
      truck: str_(r['Truck']), trailer: str_(r['Trailer']), consignor_name: str_(r['Consignor_Name']),
      driver_name: str_(r['Driver_Name']), total_packages: num_(r['Total_Packages']),
      total_quantity: num_(r['Total_Quantity']), total_neq_kg: num_(r['Total_NEQ_kg']),
      include_neq: /true/i.test(String(r['Include_NEQ'])), classes: str_(r['Classes']),
      box_qrs: str_(r['Box_QRs']), lines_json: str_(r['Lines_JSON']), status: str_(r['Status']),
      signature_url: str_(r['Signature_URL']), po: str_(r['PO']) };
  }).filter(function (b) { return b.bol_no; });
  return { items: items };
}

// Captured receiver signatures (Signatures tab, written by the scanner app).
// Absent tab → []. The Drive_URL serves the transparent PNG directly.
function signatures_() {
  if (!_ss().getSheetByName('Signatures')) return { items: [] };
  var rows = readTab_('Signatures');
  var items = rows.map(function (r) {
    var id = str_(r['Drive_File_ID']);
    var url = str_(r['Drive_URL']) || (id ? 'https://drive.google.com/uc?id=' + id + '&export=view' : '');
    return { timestamp: localTs_(r['Timestamp']), po_number: str_(r['PO_Number']),
             receiver_name: str_(r['Receiver_Name']), drive_file_id: id, drive_url: url,
             operator: str_(r['Operator']), item_count: num_(r['Item_Count']) };
  }).filter(function (s) { return s.po_number; });
  return { items: items };
}

// ── Endpoints ────────────────────────────────────────────────────────────────

function stockOnHand_() {
  var rows = readTab_('Inventory_Master');
  var items = rows.map(mapInventory_);
  return { generated_at: new Date().toISOString(), count: items.length, items: items };
}

function transactions_() {
  var rows = readTab_('Transaction_Log');
  var items = rows.map(mapTransaction_);
  return { generated_at: new Date().toISOString(), count: items.length, items: items };
}

function users_() {
  var rows = readTab_('User_Management');
  var items = rows.map(function (r) {
    return { name: str_(r['Name']), pin: str_(r['PIN']), auth_level: str_(r['Auth_Level']),
             active: str_(r['Active']), email: str_(r['Email']) };
  }).filter(function (u) { return u.name; });
  return { items: items };
}

function manufacturableLengths_() {
  var rows = readTab_('Manufacturable_Lengths');
  var items = rows.map(function (r) {
    return { line: str_(r['Production_Line']), length_display: str_(r['Length_Display']),
             length_numeric: num_(r['Length_Numeric']), active: /true/i.test(String(r['Active'])) };
  }).filter(function (l) { return l.line; });
  return { items: items };
}

function manufacturingReference_() {
  if (!_ss().getSheetByName('Manufacturing_Reference')) return { items: [] };
  var rows = readTab_('Manufacturing_Reference');
  var items = rows.map(function (r) {
    return { section: str_(r['Section']), item: str_(r['Item']), value: str_(r['Value']),
             detail: str_(r['Detail']), colour: str_(r['Colour']) };
  }).filter(function (r) { return r.section; });
  return { items: items };
}

function batchContents_() {
  var rows = readTab_('NDT_Batch_Contents');
  var items = rows.map(function (r) {
    return { timestamp: localTs_(r['Timestamp']), batch_qr: str_(r['Batch_QR']), line: str_(r['Production_Line']),
             item: str_(r['Item_Description']), quantity: num_(r['Quantity']), unit: str_(r['Unit']),
             entry_type: str_(r['Entry_Type']), logged_by: str_(r['Logged_By']),
             assembly_group: str_(r['Assembly_Group_Id']), notes: str_(r['Notes']) };
  }).filter(function (c) { return c.batch_qr; });
  return { items: items };
}

// Daily_Targets is a tab the team still needs to create — return [] if absent.
function targets_() {
  var sheet = _ss().getSheetByName('Daily_Targets');
  if (!sheet) return { items: [] };
  var rows = readTab_('Daily_Targets');
  var items = rows.map(function (r) {
    return { date: iso_(r['Date']), production_line: str_(r['Production_Line']), product: str_(r['Product']),
             specifics: str_(r['Specifics']), quantity: num_(r['Target_Quantity'] || r['Quantity']) };
  });
  return { items: items };
}

// ── Mapping (sheet headers → contract shape) ─────────────────────────────────

function mapInventory_(r) {
  return {
    qr: str_(r['QR']),
    description: str_(r['Description']),
    type: str_(r['Type']) || 'Unknown',
    current_quantity: num_(r['Current_Quantity']),
    original_quantity: num_(r['Original_Quantity']),
    critical_level: str_(r['Original_Critical_Level']) ? num_(r['Original_Critical_Level']) : null,
    financial_no: str_(r['Financial_No']),
    current_location: str_(r['Current_Location']),
    current_sub_location: str_(r['Current_Sub_Location']),
    status: str_(r['Status']) || 'Unknown',
    last_updated_at: iso_(r['Last_Updated_At']),
    last_updated_by: str_(r['Last_Updated_By']),
    first_seen_at: iso_(r['First_Seen_At']),
    destruction_date: iso_(r['Destruction_Date']),
    product_type: str_(r['ProductType']),
    delay_display: str_(r['DelayDisplay']),
    length: str_(r['Length_M_String']),
    weight_kg: num_(r['WeightKg']),
    machine: str_(r['Machine']),
    manufacturer: str_(r['Manufacturer']),
    mfr_part_no: str_(r['Mfr_Part_No']),
    customer: str_(r['Customer']),
    po_number: str_(r['PO_Number']),
    sale_status: str_(r['Sale_Status']),
    prod_purpose: str_(r['ProdPurpose']),
    prod_date: iso_(r['ProdDate_Formatted']),
    prod_shift: str_(r['ProdShift']),
    qc_person: str_(r['QC_Person'])
  };
}

function mapTransaction_(r) {
  return {
    // Naive plant-local wall-clock (matches the gviz CSV exactly), so the
    // dashboard's shift-start/deadtime clock math is identical in both modes.
    timestamp: localTs_(r['Timestamp']),
    qr: str_(r['QR']),
    type: str_(r['Type']),
    field: str_(r['Field']),
    old_value: str_(r['Old_Value']),
    new_value: str_(r['New_Value']),
    reason: str_(r['Reason']),
    user: str_(r['User']),
    source: str_(r['Source']),
    notes: str_(r['Notes']),
    correlation_id: str_(r['Correlation_ID'])
  };
}

// ── Helpers ──────────────────────────────────────────────────────────────────

function _ss() {
  return SHEET_ID ? SpreadsheetApp.openById(SHEET_ID) : SpreadsheetApp.getActiveSpreadsheet();
}

// Read a tab into an array of header-keyed objects.
function readTab_(name) {
  var sheet = _ss().getSheetByName(name);
  if (!sheet) return [];
  var values = sheet.getDataRange().getValues();
  if (values.length < 2) return [];
  var headers = values[0].map(function (h) { return String(h).trim(); });
  var out = [];
  for (var i = 1; i < values.length; i++) {
    var row = values[i];
    if (row.every(function (c) { return c === '' || c === null; })) continue;
    var obj = {};
    for (var j = 0; j < headers.length; j++) obj[headers[j]] = row[j];
    out.push(obj);
  }
  return out;
}

function str_(v) { return v == null ? '' : String(v).trim(); }
function num_(v) {
  var n = Number(String(v == null ? '' : v).replace(/[, ]/g, ''));
  return isNaN(n) ? 0 : n;
}
function iso_(v) {
  if (v == null || v === '') return null;
  if (Object.prototype.toString.call(v) === '[object Date]') return isNaN(v.getTime()) ? null : v.toISOString();
  var t = Date.parse(v);
  return isNaN(t) ? null : new Date(t).toISOString();
}

// Naive plant-local timestamp string "M/d/yyyy H:mm:ss" (preserves wall clock).
function localTs_(v) {
  if (v == null || v === '') return '';
  if (Object.prototype.toString.call(v) === '[object Date]') {
    if (isNaN(v.getTime())) return '';
    return Utilities.formatDate(v, _ss().getSpreadsheetTimeZone(), 'M/d/yyyy H:mm:ss');
  }
  return String(v);
}

function _json(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj)).setMimeType(ContentService.MimeType.JSON);
}
