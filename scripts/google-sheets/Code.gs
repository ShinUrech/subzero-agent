/**
 * Subzero pilot study -> Google Sheet. Paste this file (Code.gs) and scripts/study/metrics.cjs (as Metrics.gs) into the
 * Apps Script project of the sheet, set the SECRET (see setup below), and deploy as a Web app. Full steps: docs/STUDY.md.
 *
 * Tabs it keeps:
 *   responses  one row per participant, updated after every step they finish (column A = participant id)
 *   Summary    the study numbers and the verdicts against the thresholds, refreshed at most every 30 seconds
 *   Codebook   what every column means
 * Only our server knows the web app address and the secret; browsers never call this directly.
 */

/** Run once from the editor (choose "setup", press Run): asks for permission, creates the tabs, prints a new secret. */
function setup() {
  var props = PropertiesService.getScriptProperties();
  if (!props.getProperty('SECRET')) props.setProperty('SECRET', Utilities.getUuid().replace(/-/g, '') + Utilities.getUuid().replace(/-/g, ''));
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  ['responses', 'Summary', 'Codebook'].forEach(function (n) { if (!ss.getSheetByName(n)) ss.insertSheet(n); });
  Logger.log('SECRET (put it in Vercel as SHEETS_SECRET): ' + props.getProperty('SECRET'));
}

function doGet() {
  return ContentService.createTextOutput(JSON.stringify({ ok: true, service: 'subzero-study' })).setMimeType(ContentService.MimeType.JSON);
}

function doPost(e) {
  var out = function (o) { return ContentService.createTextOutput(JSON.stringify(o)).setMimeType(ContentService.MimeType.JSON); };
  var body;
  try { body = JSON.parse(e.postData.contents); } catch (x) { return out({ ok: false, error: 'bad json' }); }
  if (!body || body.secret !== PropertiesService.getScriptProperties().getProperty('SECRET')) return out({ ok: false, error: 'forbidden' });
  if (!/^[a-z0-9-]{8,40}$/.test(String(body.id || '')) || !Array.isArray(body.columns)) return out({ ok: false, error: 'bad request' });

  var lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try {
    var ss = SpreadsheetApp.getActiveSpreadsheet();
    var sh = responsesSheet(ss);
    // Header: the server's column order; new columns are added at the end, never reordered (old rows stay aligned).
    // Cells keep their positions (an emptied header cell stays an empty column), so the values below never shift.
    var lastCol = Math.max(sh.getLastColumn(), 1);
    var header = sh.getLastRow() ? sh.getRange(1, 1, 1, lastCol).getValues()[0].map(String) : [];
    while (header.length && header[header.length - 1] === '') header.pop();
    var missing = body.columns.filter(function (c) { return header.indexOf(c) < 0; });
    if (missing.length) {
      header = header.concat(missing);
      sh.getRange(1, 1, 1, header.length).setValues([header]).setFontWeight('bold');
      sh.setFrozenRows(1);
      if (body.notes) writeCodebook(ss, header, body.columns, body.notes);
    }
    // One row per participant: find it by id (in the "id" column, wherever it is) or add it.
    var idCol = header.indexOf('id') + 1;
    var found = sh.getLastRow() > 1 ? sh.getRange(2, idCol, sh.getLastRow() - 1, 1).createTextFinder(body.id).matchEntireCell(true).findNext() : null;
    var rowIx = found ? found.getRow() : sh.getLastRow() + 1;
    var current = found ? sh.getRange(rowIx, 1, 1, header.length).getValues()[0] : header.map(function () { return ''; });
    var rec = body.record || {};
    rec.id = body.id;
    var row = header.map(function (c, i) {
      if (!(c in rec)) return current[i];
      var v = rec[c];
      if (typeof v === 'string' && /^[=+\-@]/.test(v)) v = "'" + v;   // never run text as a formula
      return v;
    });
    sh.getRange(rowIx, 1, 1, header.length).setValues([row]);
  } finally { lock.releaseLock(); }

  // The Summary tab: at most every 30 seconds, so a busy hour stays fast.
  var cache = CacheService.getScriptCache();
  if (!cache.get('summary-fresh')) { cache.put('summary-fresh', '1', 30); try { refreshSummary(); } catch (x) { Logger.log('summary failed: ' + x); } }
  return out({ ok: true });
}

/**
 * The responses tab, with our column names in row 1. If row 1 is not our header (it was deleted, so a participant's row moved up,
 * or it was typed over), the tab is set aside exactly as it is (renamed "responses-broken-<date-time>", nothing deleted) and a
 * fresh tab is started, so new answers never mix with a broken layout.
 */
function responsesSheet(ss) {
  var sh = ss.getSheetByName('responses');
  if (!sh) return ss.insertSheet('responses', 0);
  if (sh.getLastRow() === 0) return sh;
  var row1 = sh.getRange(1, 1, 1, Math.max(sh.getLastColumn(), 1)).getValues()[0].map(String);
  if (row1.indexOf('id') >= 0 && row1.indexOf('updated_at') >= 0 && row1.indexOf('source') >= 0) return sh;
  sh.setName('responses-broken-' + Utilities.formatDate(new Date(), Session.getScriptTimeZone(), 'yyyy-MM-dd-HHmmss'));
  return ss.insertSheet('responses', 0);
}

/** Rebuilds the Summary tab from all rows (also runnable by hand from the editor). */
function refreshSummary() {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var sh = ss.getSheetByName('responses');
  // No rows (or no tab) still rebuilds the Summary, with 0 participants, so deleted test rows disappear from it.
  var values = sh && sh.getLastRow() > 0 ? sh.getDataRange().getValues() : [[]], header = values[0].map(String);
  if (header.indexOf('id') < 0) values = [[]];   // no column names in row 1: count nothing rather than count garbage (the next answer repairs the tab)
  var rows = values.slice(1).map(function (r) { var o = {}; header.forEach(function (h, i) { o[h] = r[i]; }); return o; });
  var m = studyMetrics(rows);   // from Metrics.gs (scripts/study/metrics.cjs)
  var sum = ss.getSheetByName('Summary') || ss.insertSheet('Summary');
  // Never clear the whole tab: only the block (columns A-C) this script wrote last time, so notes typed below it or from column D on stay.
  var props = PropertiesService.getScriptProperties(), before = Number(props.getProperty('SUMMARY_ROWS')) || 0;
  var out = [['Subzero pilot study \u00b7 ' + m.n + ' participants \u00b7 updated ' + new Date().toLocaleString(), '', 'Columns A-C are rewritten after every answer: write your own notes in another tab.']];
  var bold = [1];
  m.sections.forEach(function (s) { out.push(['', '', '']); out.push([s.title, '', '']); bold.push(out.length); s.rows.forEach(function (r) { out.push([String(r[0]), String(r[1]), String(r[2])]); }); });
  if (before > out.length) sum.getRange(out.length + 1, 1, before - out.length, 3).clear();   // a shorter Summary: remove our own old tail only
  sum.getRange(1, 1, out.length, 3).clear();
  sum.getRange(1, 1, out.length, 3).setValues(out).setWrap(true).setVerticalAlignment('top');
  props.setProperty('SUMMARY_ROWS', String(out.length));
  bold.forEach(function (i) { sum.getRange(i, 1).setFontWeight('bold').setFontSize(i === 1 ? 13 : 11); });
  sum.setColumnWidth(1, 330); sum.setColumnWidth(2, 260); sum.setColumnWidth(3, 520);
  var verdicts = sum.getRange(1, 3, out.length, 1).getValues();
  verdicts.forEach(function (v, i) { var t = String(v[0]); if (/^SUCCESS/.test(t)) sum.getRange(i + 1, 3).setFontColor('#178a4a'); else if (/^FAILURE/.test(t)) sum.getRange(i + 1, 3).setFontColor('#d02d2d'); else if (/^INCONCLUSIVE/.test(t)) sum.getRange(i + 1, 3).setFontColor('#b26b00'); });
}

function writeCodebook(ss, header, columns, notes) {
  var cb = ss.getSheetByName('Codebook') || ss.insertSheet('Codebook');
  // Never clear the whole tab: the column list only grows, so writing rows 1..n of columns A-B replaces only what this script wrote before.
  var rows = [['Column', 'Meaning']].concat(header.map(function (c) { var i = columns.indexOf(c); return [c, i >= 0 ? String(notes[i] || '') : '']; }));
  cb.getRange(1, 1, rows.length, 2).setValues(rows);
  cb.getRange(1, 1, 1, 2).setFontWeight('bold'); cb.setColumnWidth(1, 200); cb.setColumnWidth(2, 640);
}
