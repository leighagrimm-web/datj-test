/* Company rehearsal reader: turns Studio Pro's "Roll Sheets" print view (a PDF's text) into rehearsal rows for the
 * Company sheet's Rehearsals tab (Date | Day | Start | End | Studio | Teacher | Dancers or group | Type | Notes).
 *
 * Plain JavaScript with no page or network access, so the admin page and the tests run the same code.
 * Only each class's name, teacher, day, time and dates are used. Students' names, ages, birthdays and parents' phone numbers
 * on the roll sheet are never read into the result.
 *
 * Block: { cls, teacher, start: { y, m, d }, end: { y, m, d }, slots: [{ day, from, to }], dates: [{ m, d }] }
 */
(function (root) {
  'use strict';
  var R = {};
  var MONTHS = { jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, oct: 10, nov: 11, dec: 12 };
  var MON3 = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  var DAY3 = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
  var DAYFULL = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'];
  function clean(s) { return String(s == null ? '' : s).replace(/\s+/g, ' ').trim(); }
  function norm(s) { return clean(s).normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/&/g, 'and').replace(/[^a-z0-9 ]/g, ' ').replace(/\s+/g, ' ').trim(); }
  function pad(n) { return (n < 10 ? '0' : '') + n; }
  function dateIn(s) { var m = /([A-Za-z]{3,9})\.?\s+(\d{1,2}),?\s*(\d{4})/.exec(s || ''); if (!m || !MONTHS[m[1].slice(0, 3).toLowerCase()]) return null; return { y: +m[3], m: MONTHS[m[1].slice(0, 3).toLowerCase()], d: +m[2] }; }
  function tidyTime(t) { var m = /^(\d{1,2}):(\d{2})\s*([AP])\.?M\.?$/i.exec(clean(t)); return m ? (+m[1]) + ':' + m[2] + ' ' + m[3].toUpperCase() + 'M' : clean(t); }
  function minutes(t) { var m = /^(\d{1,2}):(\d{2})\s*([AP])M$/i.exec(clean(t)); return m ? ((+m[1]) % 12 + (/p/i.test(m[3]) ? 12 : 0)) * 60 + (+m[2]) : null; }
  function weekday(y, m, d) { return new Date(Date.UTC(y, m - 1, d)).getUTCDay(); }
  R.isoOf = function (y, m, d) { return y + '-' + pad(m) + '-' + pad(d); };

  // ---------------------------------------------------------------- reading the roll sheets
  // pages: the text of each PDF page, lines separated by newlines (the same shape the lineup reader's pageText gives)
  R.parse = function (pages, now) {
    var lines = []; [].concat(pages || []).forEach(function (p) { String(p || '').split(/\r?\n/).forEach(function (l) { l = clean(l); if (l) lines.push(l); }); });
    if (lines.some(function (l) { return /^\(class_detail\.php\?/i.test(l); })) return parseList(lines, now);
    var starts = []; lines.forEach(function (l, i) { if (/^Roll Sheet:\s*\S/i.test(l)) starts.push(i); });
    var blocks = [];
    starts.forEach(function (s, bi) {
      var seg = lines.slice(s, bi + 1 < starts.length ? starts[bi + 1] : lines.length), b = { cls: clean(seg[0].replace(/^Roll Sheet:\s*/i, '')), teacher: '', start: null, end: null, slots: [], dates: [] };
      var nameAt = -1;
      seg.forEach(function (l, i) {
        var m;
        if ((m = /^Teacher:\s*(.*)$/i.exec(l))) b.teacher = clean(m[1]);
        else if ((m = /^Start Date:\s*(.*)$/i.exec(l))) b.start = dateIn(m[1]);
        else if ((m = /^End Date:\s*(.*)$/i.exec(l))) b.end = dateIn(m[1]);
        else if ((m = /^Days?:\s*(.*)$/i.exec(l))) { var re = /([A-Za-z]+day)\s+(\d{1,2}:\d{2}\s*[AP]\.?M\.?)\s*[-\u2013\u2014]\s*(\d{1,2}:\d{2}\s*[AP]\.?M\.?)/gi, x; while ((x = re.exec(m[1]))) b.slots.push({ day: x[1].toLowerCase(), from: tidyTime(x[2]), to: tidyTime(x[3]) }); }
        else if (nameAt < 0 && /^Name\b/i.test(l)) nameAt = i;
      });
      // The dates are the MM/DD column headings right after "Name  Age/Gender  Rec". Stop at the first line that isn't only dates
      if (nameAt > -1) {
        for (var j = nameAt; j < seg.length; j++) {
          var rest = j === nameAt ? seg[j].replace(/^Name\b.*?\bRec\b/i, ' ').replace(/^Name\b/i, ' ') : seg[j];
          var toks = clean(rest).split(' ').filter(Boolean); if (!toks.length) continue;
          if (!toks.every(function (t) { return /^\d{1,2}\/\d{1,2}$/.test(t); })) break;
          toks.forEach(function (t) { var p = t.split('/'); b.dates.push({ m: +p[0], d: +p[1] }); });
        }
      }
      // Some prints put the date headings after the students, run together with no spaces ("01/0901/16…"): take the one line that is only dates
      if (!b.dates.length) { seg.forEach(function (l) { if (b.dates.length) return; var c = l.replace(/\s+/g, ''); if (!/\d\/\d/.test(c) || !/^(\d{1,2}\/\d{1,2})+$/.test(c)) return;
        (/\s/.test(l) ? l.split(/\s+/) : c.match(/\d{1,2}\/\d{1,2}/g)).forEach(function (t) { var p = t.split('/'); b.dates.push({ m: +p[0], d: +p[1] }); }); }); }
      blocks.push(b);
    });
    return blocks;
  };

  // The other print view: Studio Pro's season class list (Location | Name | Class Days | Teacher | Fee | Enrollment), one row per class,
  // each cell on its own line. No students are listed; the dates are the season's start and end, so every week of that span is used.
  // "Jan 9 to Apr 3" has no year: the next time that date comes up from today (or the year it started, if it's still running).
  function parseList(lines, now) {
    var DAYRE = /^(Sunday|Monday|Tuesday|Wednesday|Thursday|Friday|Saturday)s?$/i, TIME = /(\d{1,2}:\d{2})\s*([AP]M)\s*to\s*(\d{1,2}:\d{2})\s*([AP]M)/i, RANGE = /^([A-Za-z]{3,9})\.?\s+(\d{1,2})\s+to\s+([A-Za-z]{3,9})\.?\s+(\d{1,2})$/;
    var today = now ? new Date(now) : new Date(), blocks = [], i = 0, head = 0;
    for (var h = 0; h < lines.length; h++) { if (/Enrollment$/i.test(lines[h])) { head = h + 1; break; } }
    var recStart = head;
    for (i = head; i < lines.length; i++) {
      if (!/^\d+\s+of\s+\d+$/i.test(lines[i])) continue;           // the enrollment cell ends each class
      var rec = lines.slice(recStart, i + 1); recStart = i + 1;
      var ci = -1; rec.forEach(function (l, k) { if (ci < 0 && /^\(class_detail\.php\?/i.test(l)) ci = k; }); if (ci < 0) continue;
      var nameLines = rec.slice(0, ci); while (nameLines.length && /^(Prospect|Heights)$/i.test(nameLines[0])) nameLines.shift();
      var rest = rec.slice(ci + 1), slots = [], cur = null;
      // after the class id line: day, then the time (it may wrap), possibly more days
      var ri = rest.findIndex(function (l) { return /^cid=/i.test(l); }); var after = rest.slice(ri + 1), range = null, teacher = [];
      for (var q = 0; q < after.length; q++) {
        var l = after[q], m;
        if (DAYRE.test(l)) { cur = l.toLowerCase().replace(/s$/, ''); continue; }
        var joined = l + ' ' + (after[q + 1] || ''), tm = TIME.exec(joined);
        if (cur && tm && /\d:\d\d/.test(l)) { slots.push({ day: cur, from: tidyTime(tm[1] + ' ' + tm[2]), to: tidyTime(tm[3] + ' ' + tm[4]) }); if (!TIME.test(l)) q++; continue; }
        if ((m = RANGE.exec(l)) && MONTHS[m[1].slice(0, 3).toLowerCase()]) { range = { a: { m: MONTHS[m[1].slice(0, 3).toLowerCase()], d: +m[2] }, b: { m: MONTHS[m[3].slice(0, 3).toLowerCase()], d: +m[4] } }; continue; }
        if (/^\(staff_detail\.php\?/i.test(l)) break;
        if (range) teacher.push(l);
      }
      var y = today.getFullYear(), start = { y: y, m: range ? range.a.m : 1, d: range ? range.a.d : 1 };
      if (range) { var endY0 = Date.UTC(y, range.b.m - 1, range.b.d); if (endY0 < Date.UTC(y, today.getMonth(), today.getDate()) - 86400000) { start.y = y + 1; } }
      var end = range ? { y: range.b.m < range.a.m ? start.y + 1 : start.y, m: range.b.m, d: range.b.d } : null;
      blocks.push({ cls: clean(nameLines.join(' ')), teacher: clean(teacher.join(' ')), start: range ? start : null, end: end, slots: slots, dates: [], cut: !range || !teacher.length });
    }
    return blocks;
  }

  // Year for a MM/DD that falls inside the class's start-to-end span (a class can run past New Year)
  function yearFor(b, m) { if (!b.start) return new Date().getFullYear(); return m < b.start.m ? b.start.y + 1 : b.start.y; }
  // When the sheet lists no dates, every week of the span on the class's day
  function weekly(b) {
    var out = [], sl = b.slots[0]; if (!b.start || !b.end || !sl) return out; var dow = DAYFULL.indexOf(sl.day);
    var t = Date.UTC(b.start.y, b.start.m - 1, b.start.d), e = Date.UTC(b.end.y, b.end.m - 1, b.end.d);
    for (; t <= e; t += 86400000) { var d = new Date(t); if (d.getUTCDay() === dow) out.push({ m: d.getUTCMonth() + 1, d: d.getUTCDate() }); }
    return out;
  }

  // ---------------------------------------------------------------- names
  // "Abby & Juliana Solos" is a list of dancers (type Solo); any other class name is kept: it is a group name on the Groups tab
  function whatOf(cls) {
    var m = /^(.*?)\s+(solos?)$/i.exec(clean(cls)); if (m) return { what: m[1].split(/\s*(?:,|&|\band\b)\s*/i).map(clean).filter(Boolean).join(', '), type: 'Solo' };
    return { what: clean(cls), type: '' };
  }
  // The sheet writes teachers its own way ("Miss Katie"); match by first name against the teachers already on the tab
  function teacherLike(name, known) {
    var first = norm(name).split(' ')[0]; if (!first) return clean(name);
    var hit = (known || []).filter(function (k) { return norm(k).split(' ').indexOf(first) > -1; });
    return hit.length ? hit[0] : clean(name);
  }

  // ---------------------------------------------------------------- rows for the tab
  // → [{ key, iso, row: [Date, Day, Start, End, Studio, Teacher, Dancers or group, Type, Notes], block }]
  R.rows = function (blocks, knownTeachers) {
    var out = [];
    (blocks || []).forEach(function (b) {
      var dates = b.dates.length ? b.dates : weekly(b), w = whatOf(b.cls), teacher = teacherLike(b.teacher, knownTeachers);
      dates.forEach(function (dt) {
        var y = yearFor(b, dt.m), dow = weekday(y, dt.m, dt.d), sl = b.slots.filter(function (s) { return s.day === DAYFULL[dow]; })[0] || b.slots[0] || { from: '', to: '' };
        var iso = R.isoOf(y, dt.m, dt.d);
        out.push({ key: iso + '|' + minutes(sl.from) + '|' + norm(w.what), iso: iso, block: b.cls, ok: !!b.slots.length,
          row: [MON3[dt.m - 1] + ' ' + dt.d + ', ' + y, DAY3[dow], sl.from, sl.to, '', teacher, w.what, w.type, b.slots.length ? '' : 'Time not found on the roll sheet'] });
      });
    });
    return out;
  };

  // ---------------------------------------------------------------- comparing with the tab
  // existing: the Rehearsals tab's rows as read from the sheet (header row found by "Date"). → { add, same, differ }
  R.plan = function (made, existing) {
    var hi = (existing || []).findIndex(function (r) { return /^date/i.test(clean(r[0])); }), have = {}, slot = {};
    (hi < 0 ? [] : existing.slice(hi + 1)).forEach(function (r) {
      var d = dateIn(clean(r[0]) + ' ') || (/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.test(clean(r[0])) ? { y: +RegExp.$3, m: +RegExp.$1, d: +RegExp.$2 } : null); if (!d) return;
      var iso = R.isoOf(d.y, d.m, d.d), st = minutes(tidyTime(r[2])), who = norm(r[6]), tch = norm(r[5]).split(' ')[0];
      have[iso + '|' + st + '|' + who] = 1; (slot[iso + '|' + st + '|' + tch] = slot[iso + '|' + st + '|' + tch] || []).push(clean(r[6]));
    });
    var out = { add: [], same: [], differ: [] };
    (made || []).forEach(function (m) {
      if (have[m.key]) { out.same.push(m); return; }
      var k = m.iso + '|' + minutes(m.row[2]) + '|' + norm(m.row[5]).split(' ')[0], other = slot[k];
      if (other && other.length) { out.differ.push(Object.assign({ sheet: other }, m)); return; }
      out.add.push(m);
    });
    return out;
  };

  // The way the tab's own rows read, for the Apps Script write: MM/DD/YYYY for the date
  R.forSheet = function (m) { var r = m.row.slice(), p = m.iso.split('-'); r[0] = p[1] + '/' + p[2] + '/' + p[0]; return r; };

  if (typeof module !== 'undefined' && module.exports) module.exports = R; else root.DATJ_REHEARSALS = R;
})(typeof window !== 'undefined' ? window : this);
