/**
 * Competition lineups: two actions for the admin's "Bring in the lineup" panel (Code.gs routes them, after the sign-in pass).
 *
 *   lineupfetch : reads a venue's schedule web page (and its other stages) and hands the pages back to the admin, which does
 *                 the reading. Only public web addresses; nothing is stored.
 *   lineupwrite : puts rows into a competition's tab in the Company sheet: adds new entries, updates the day, time or stage of
 *                 entries that are already there, never deletes anything. Day, time, entry and stage are written the way the
 *                 tab already has them (real dates and times), so the sheet and the site read them as before.
 */

var LINEUP_MAX_PAGES = 6;
var LINEUP_MAX_BYTES = 4000000;

function lineupHostOk_(u) {
  var m = /^https:\/\/([^\/:?#]+)(?::\d+)?(?:[\/?#]|$)/i.exec(String(u || '').trim()); if (!m) return false;
  var h = m[1].toLowerCase();
  if (h === 'localhost' || /\.(local|internal|localdomain)$/.test(h) || !/\./.test(h)) return false;
  if (/^\d{1,3}(\.\d{1,3}){3}$/.test(h) || h.indexOf(':') > -1 || h.charAt(0) === '[') return false;   // no bare addresses
  return true;
}

function lineupFetchOne_(url) {
  var r = UrlFetchApp.fetch(url, { muteHttpExceptions: true, followRedirects: true, headers: { 'User-Agent': 'Mozilla/5.0 (compatible; StudioScheduleReader)' } });
  var code = r.getResponseCode(); if (code < 200 || code >= 300) throw new Error('The page answered with an error (' + code + ').');
  var html = r.getContentText(); if (html.length > LINEUP_MAX_BYTES) throw new Error('That page is too big to read.');
  return html;
}

// { ok, pages: [{ url, html }] } One page per stage when the page has a stage picker (id "sched-stage"); otherwise the one page.
function lineupFetch_(req) {
  var url = String(req.url || '').trim();
  if (!lineupHostOk_(url)) return { ok: false, error: 'Paste the full web address of the schedule page (it starts with https://).' };
  var first;
  try { first = lineupFetchOne_(url); } catch (err) { return { ok: false, error: 'Couldn’t open that page: ' + String(err && err.message || err).slice(0, 160) }; }
  var pages = [{ url: url, html: first }], sel = /<select[^>]*id="sched-stage"[^>]*>([\s\S]*?)<\/select>/i.exec(first), seen = {};
  if (sel) {
    var re = /<option([^>]*)>/gi, m, ids = [];
    while ((m = re.exec(sel[1]))) { var v = /value="([^"]*)"/i.exec(m[1]); if (v && v[1]) ids.push({ id: v[1], selected: /\bselected\b/i.test(m[1]) }); }
    var base = url.replace(/([?&])StageId=[^&#]*&?/i, '$1').replace(/[?&]$/, '').split('#')[0];
    ids.filter(function (x) { return !x.selected; }).slice(0, LINEUP_MAX_PAGES - 1).forEach(function (x) {
      var u = base + (base.indexOf('?') > -1 ? '&' : '?') + 'StageId=' + encodeURIComponent(x.id);
      try { pages.push({ url: u, html: lineupFetchOne_(u) }); } catch (err) { throw new Error('Read the first stage, but couldn’t open the next one: ' + String(err && err.message || err).slice(0, 120)); }
    });
  }
  return { ok: true, pages: pages };
}

function lineupDate_(s) {
  var m = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(String(s || '').trim()); if (!m) return null;
  return new Date(+m[3], +m[1] - 1, +m[2], 12, 0, 0);
}
function lineupTime_(s) {
  var m = /^(\d{1,2}):(\d{2})\s*([AP])M$/i.exec(String(s || '').trim()); if (!m) return null;
  return (((+m[1]) % 12 + (/p/i.test(m[3]) ? 12 : 0)) * 60 + (+m[2])) / 1440;
}

// req: { sheet: link, tab, add: [[day MM/DD/YYYY, entry, song, arrival, est, note, stage]], change: [{ row, cols: { "0": day, "4": est, "6": stage } }] }
function lineupWrite_(req) {
  var id = sheetIdOf_(req.sheet); if (!id) return { ok: false, error: 'That doesn’t look like a Google Sheet link.' };
  var tab = String(req.tab || '').trim(); if (!tab) return { ok: false, error: 'Which tab? Pick the competition first.' };
  var add = Array.isArray(req.add) ? req.add : [], change = Array.isArray(req.change) ? req.change : [];
  if (add.length > 400 || change.length > 400) return { ok: false, error: 'That’s more rows than expected (over 400). Check the studio name and try again.' };
  var lock = LockService.getScriptLock(); if (!lock.tryLock(20000)) return { ok: false, error: 'Someone else is saving to the sheet. Try again in a moment.' };
  try {
    var ss; try { ss = SpreadsheetApp.openById(id); } catch (err) { return { ok: false, error: 'The studio’s Google account can’t open that sheet.' }; }
    var sh = ss.getSheetByName(tab); if (!sh) return { ok: false, error: 'No tab named “' + tab + '” in that sheet.' };
    var data = sh.getDataRange().getValues(), hi = -1;
    for (var i = 0; i < Math.min(10, data.length); i++) if (/^day/i.test(String(data[i][0]).trim())) { hi = i; break; }
    if (hi < 0) return { ok: false, error: 'Couldn’t find the header row (the one starting with “Day”) on the “' + tab + '” tab.' };
    var head = data[hi].map(function (x) { return String(x).trim().toLowerCase(); });
    var C = { day: head.indexOf('day'), num: head.indexOf('entry #'), song: head.indexOf('song'), arrive: head.indexOf('arrival'), est: head.findIndex(function (h) { return h.indexOf('est') === 0; }), note: head.indexOf('note'), stage: head.indexOf('stage') };
    if (C.day < 0 || C.num < 0 || C.song < 0 || C.est < 0) return { ok: false, error: 'The “' + tab + '” tab needs Day, Entry #, Song and Est. performance columns.' };
    var out = { ok: true, added: 0, updated: 0, skipped: [] };
    // Entries already on the tab (so a second click doesn't add them twice)
    var have = {};
    data.slice(hi + 1).forEach(function (r) { var n = String(r[C.num]).trim(); if (n) have[n + '|' + (/^awards?$/i.test(String(r[C.song]).trim()) ? 'a' : 'e')] = 1; });
    var cell = function (row, c, v) { // writes one value the way the tab already shows that kind of cell
      var rg = sh.getRange(row, c + 1);
      if (c === C.day) { var d = lineupDate_(v); if (d) { rg.setValue(d).setNumberFormat('mm/dd/yyyy'); return; } }
      if (c === C.est || c === C.arrive) { var t = lineupTime_(v); if (t != null) { rg.setValue(t).setNumberFormat('h:mm am/pm'); return; } if (v === '') { rg.clearContent(); return; } }
      if (c === C.num || c === C.stage) { var n = Number(v); if (v !== '' && isFinite(n)) { rg.setValue(n); return; } if (v === '') { rg.clearContent(); return; } }
      rg.setValue(v);
    };
    // Changes first, on the rows they point at (only if that row still holds the same entry)
    change.forEach(function (ch) {
      var row = Number(ch.row); if (!(row > hi + 1) || row > data.length) return;
      var r = data[row - 1], cols = ch.cols || {};
      if (String(r[C.num]).trim() !== String(ch.num || '').trim()) { out.skipped.push('Entry #' + ch.num + ' (the row moved; check it)'); return; }
      Object.keys(cols).forEach(function (k) { var c = Number(k); var target = c === 0 ? C.day : c === 4 ? C.est : c === 6 ? C.stage : -1; if (target > -1) cell(row, target, cols[k]); });
      out.updated++;
    });
    var next = hi + 2, last = data.length; // first empty row after the last row with anything in it
    for (var k = data.length - 1; k > hi; k--) { if (data[k].some(function (x) { return String(x).trim() !== ''; })) { last = k + 1; break; } if (k === hi + 1) last = hi + 1; }
    next = Math.max(last + 1, hi + 2);
    add.forEach(function (r) {
      var key = String(r[1]).trim() + '|' + (/^awards?$/i.test(String(r[2]).trim()) ? 'a' : 'e');
      if (have[key]) { out.skipped.push('Entry #' + r[1] + ' (already on the tab)'); return; }
      have[key] = 1;
      var map = [[C.day, r[0]], [C.num, r[1]], [C.song, r[2]], [C.arrive, r[3]], [C.est, r[4]], [C.note, r[5]], [C.stage, r[6]]];
      map.forEach(function (p) { if (p[0] > -1 && p[1] !== '' && p[1] != null) cell(next, p[0], p[1]); });
      next++; out.added++;
    });
    SpreadsheetApp.flush();
    return out;
  } finally { lock.releaseLock(); }
}

// ---------------------------------------------------------------------------------------------------------------
// Rehearsals read from Studio Pro's roll sheets (the admin shows them first; only the ticked ones come here).
// req: { sheet: link, tab: 'Rehearsals', add: [[MM/DD/YYYY, day, start, end, studio, teacher, dancers or group, type, notes]] }
// Only appends below the last row. Nothing already on the tab is changed or removed.
function rehearsalWrite_(req) {
  var id = sheetIdOf_(req.sheet); if (!id) return { ok: false, error: 'That doesn’t look like a Google Sheet link.' };
  var tab = String(req.tab || 'Rehearsals').trim() || 'Rehearsals', add = Array.isArray(req.add) ? req.add : [];
  if (!add.length) return { ok: false, error: 'Nothing to add.' };
  if (add.length > 600) return { ok: false, error: 'That’s more rows than expected (over 600). Check the PDF and try again.' };
  var lock = LockService.getScriptLock(); if (!lock.tryLock(20000)) return { ok: false, error: 'Someone else is saving to the sheet. Try again in a moment.' };
  try {
    var ss; try { ss = SpreadsheetApp.openById(id); } catch (err) { return { ok: false, error: 'The studio’s Google account can’t open that sheet.' }; }
    var sh = ss.getSheetByName(tab); if (!sh) return { ok: false, error: 'No tab named “' + tab + '” in that sheet.' };
    var data = sh.getDataRange().getValues(), hi = -1;
    for (var i = 0; i < Math.min(10, data.length); i++) if (/^date/i.test(String(data[i][0]).trim())) { hi = i; break; }
    if (hi < 0) return { ok: false, error: 'Couldn’t find the header row (the one starting with “Date”) on the “' + tab + '” tab.' };
    var head = data[hi].map(function (x) { return String(x).trim().toLowerCase(); });
    var at = function (p) { return head.findIndex(function (h) { return h.indexOf(p) === 0; }); };
    var C = { date: at('date'), day: at('day'), start: at('start'), end: at('end'), studio: at('studio'), teacher: at('teacher'), who: at('dancers'), type: at('type'), notes: at('notes') };
    if (C.date < 0 || C.start < 0 || C.who < 0) return { ok: false, error: 'The “' + tab + '” tab needs Date, Start and Dancers or group columns.' };
    var tz = ss.getSpreadsheetTimeZone(), keyOf = function (d, s, w) { return d + '|' + s + '|' + String(w).trim().toLowerCase(); }, have = {};
    data.slice(hi + 1).forEach(function (r) {
      var d = r[C.date] instanceof Date ? Utilities.formatDate(r[C.date], tz, 'MM/dd/yyyy') : String(r[C.date]).trim();
      var s = r[C.start] instanceof Date ? Utilities.formatDate(r[C.start], tz, 'h:mm a').toUpperCase() : String(r[C.start]).trim().toUpperCase();
      if (d) have[keyOf(d, s, r[C.who])] = 1;
    });
    var last = hi + 1; for (var k = data.length - 1; k > hi; k--) if (data[k].some(function (x) { return String(x).trim() !== ''; })) { last = k + 1; break; }
    var next = last + 1, out = { ok: true, added: 0, skipped: [] };
    add.forEach(function (r) {
      var key = keyOf(String(r[0]).trim(), String(r[2]).trim().toUpperCase(), r[6]);
      if (have[key]) { out.skipped.push(r[0] + ' ' + r[2] + ' ' + r[6]); return; }
      have[key] = 1;
      var put = function (c, v, fmt, conv) { if (c < 0 || v === '' || v == null) return; var rg = sh.getRange(next, c + 1), x = conv ? conv(v) : v; if (x == null) { rg.setValue(v); return; } rg.setValue(x); if (fmt) rg.setNumberFormat(fmt); };
      put(C.date, r[0], 'mmm d, yyyy', lineupDate_); put(C.day, r[1]); put(C.start, r[2], 'h:mm am/pm', lineupTime_); put(C.end, r[3], 'h:mm am/pm', lineupTime_);
      put(C.studio, r[4]); put(C.teacher, r[5]); put(C.who, r[6]); put(C.type, r[7]); put(C.notes, r[8]);
      next++; out.added++;
    });
    SpreadsheetApp.flush();
    return out;
  } finally { lock.releaseLock(); }
}
