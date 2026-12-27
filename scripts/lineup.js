/* Competition lineup reader: turns a venue's schedule (a web page or a PDF's text) into a list of entries,
 * picks out the studio's own, checks them against the Company sheet (Routines, Groups, Nicknames), and makes the rows
 * for the competition's tab (Day | Entry # | Song | Arrival | Est. performance | Note | Stage).
 *
 * Plain JavaScript with no page or network access, so the admin page and the tests run the same code.
 * Nothing here knows any dancer's name: it only works on what it is given.
 *
 * Entry: { n, time, title, ageGroup, type, level, style, age, studio, dancers: [], count, day: 'YYYY-MM-DD', stage }
 * Lineup: { year, title, entries: [...], awards: [{ day, stage, after }], stages: [{ id, name }], source }
 */
(function (root) {
  'use strict';
  var L = {};

  // ---------------------------------------------------------------- small helpers
  var ENT = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', bull: '\u2022', middot: '\u00B7', ndash: '\u2013', mdash: '\u2014', rsquo: '\u2019', lsquo: '\u2018' };
  function decode(s) {
    return String(s == null ? '' : s).replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, function (m, e) {
      if (e[0] === '#') { var c = e[1].toLowerCase() === 'x' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10); return c > 0 && c < 0x110000 ? String.fromCodePoint(c) : m; }
      var k = e.toLowerCase(); return Object.prototype.hasOwnProperty.call(ENT, k) ? ENT[k] : m;
    });
  }
  function text(html) { return decode(String(html || '').replace(/<[^>]+>/g, ' ')).replace(/\s+/g, ' ').trim(); }
  // For comparing names: "Dance & All That Jazz" = "dance and all that jazz"; accents and punctuation don't matter
  function norm(s) { return String(s == null ? '' : s).normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/&/g, 'and').replace(/[^a-z0-9]/g, ''); }
  var MONTHS = { jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, oct: 10, nov: 11, dec: 12 };
  function monthOf(w) { return MONTHS[String(w || '').slice(0, 3).toLowerCase()] || 0; }
  function pad(n) { return (n < 10 ? '0' : '') + n; }
  function iso(y, m, d) { return y + '-' + pad(m) + '-' + pad(d); }
  // "04:59 PM" → "4:59 PM"; anything else that looks like a time is tidied the same way
  function tidyTime(t) {
    var m = /^\s*(\d{1,2}):(\d{2})\s*([ap])\.?m\.?\s*$/i.exec(String(t || '')); if (!m) return '';
    return (+m[1]) + ':' + m[2] + ' ' + m[3].toUpperCase() + 'M';
  }
  function minutes(t) { var m = /^(\d{1,2}):(\d{2}) ([AP])M$/.exec(tidyTime(t)); if (!m) return null; return ((+m[1]) % 12 + (m[3] === 'P' ? 12 : 0)) * 60 + (+m[2]); }
  function fmtMinutes(x) { x = ((Math.round(x) % 1440) + 1440) % 1440; var h = Math.floor(x / 60), m = x % 60; return (h % 12 || 12) + ':' + pad(m) + ' ' + (h >= 12 ? 'PM' : 'AM'); }
  function splitNames(s) { return String(s || '').split(/\s*(?:,|;|\band\b|&|\n)\s*/i).map(function (x) { return x.trim(); }).filter(Boolean); }

  // ---------------------------------------------------------------- a venue's schedule web page (Hall of Fame's layout)
  // One page holds one stage; the stage picker lists the others (read with L.stageOptions).
  L.stageOptions = function (html) {
    var sel = /<select[^>]*id="sched-stage"[^>]*>([\s\S]*?)<\/select>/i.exec(String(html || '')), out = [];
    if (!sel) return out;
    var re = /<option([^>]*)>([\s\S]*?)<\/option>/gi, m;
    while ((m = re.exec(sel[1]))) { var v = /value="([^"]*)"/i.exec(m[1]); out.push({ id: v ? v[1] : '', name: text(m[2]), selected: /\bselected\b/i.test(m[1]) }); }
    return out;
  };
  L.parseWebPage = function (html, opts) {
    opts = opts || {}; html = String(html || '');
    var title = text((/<title>([\s\S]*?)<\/title>/i.exec(html) || [])[1] || '');
    var dateTxt = text((/class="comp-date"[^>]*>([\s\S]*?)<\//i.exec(html) || [])[1] || '') || title;
    var year = +((/\b(20\d\d)\b/.exec(dateTxt) || /\b(20\d\d)\b/.exec(title) || [])[1] || 0);
    var stages = L.stageOptions(html), stage = opts.stage || (stages.filter(function (s) { return s.selected; })[0] || {}).name || '';
    var entries = [], awards = [], day = '';
    var re = /<span class="day-name">([^<]*)<\/span>\s*<span class="day-date">([^<]*)<\/span>|<li class="entry"[^>]*>([\s\S]*?)<\/li>|<p class="sess-award[^"]*">([^<]*)<\/p>/g, m;
    while ((m = re.exec(html))) {
      if (m[2] != null) { var dm = /([A-Za-z]+)\s+(\d{1,2})/.exec(decode(m[2])); day = dm && year ? iso(year, monthOf(dm[1]), +dm[2]) : ''; continue; }
      if (m[4] != null) { var am = /#\s*(\d+)/.exec(m[4]); if (am) awards.push({ day: day, stage: stage, after: +am[1] }); continue; }
      var b = m[3], no = /class="entry-no"[^>]*>[\s\S]*?<\/span>\s*(\d+)\s*<\/a>/i.exec(b) || /class="entry-no"[^>]*>[^<]*?(\d+)/i.exec(b); if (!no) continue;
      var meta = []; var mre = /<span(?: class="[^"]*")?>([^<]*)<\/span>/g, mm, metaHtml = (/<p class="entry-meta">([\s\S]*?)<\/p>/i.exec(b) || [])[1] || '';
      while ((mm = mre.exec(metaHtml))) { if (/class="sep"/.test(mm[0])) continue; meta.push(decode(mm[1]).trim()); }
      var crew = (/<p class="crew-names">([\s\S]*?)<\/p>/i.exec(b) || [])[1], dancers = [], solo = (/<p class="entry-dancer">([\s\S]*?)<\/p>/i.exec(b) || [])[1];
      if (crew) { var cre = /<span>([^<]*)<\/span>/g, cm; while ((cm = cre.exec(crew))) dancers.push(decode(cm[1]).trim()); }
      else if (solo) dancers.push(text(solo));
      var cnt = /(\d+)\s+dancers?/i.exec(text((/<p class="entry-count">([\s\S]*?)<\/p>/i.exec(b) || [])[1] || ''));
      var ageM = /Age\s*(\d+)/i.exec(meta[meta.length - 1] || '');
      entries.push({ n: +no[1], time: tidyTime(text((/<p class="entry-time">([\s\S]*?)<\/p>/i.exec(b) || [])[1] || '')), title: text((/<p class="entry-title">([\s\S]*?)<\/p>/i.exec(b) || [])[1] || ''),
        ageGroup: meta[0] || '', type: meta[1] || '', level: meta.length > 4 ? meta[2] : '', style: (/<span class="genre">([^<]*)<\/span>/i.exec(metaHtml) || [])[1] ? decode(/<span class="genre">([^<]*)<\/span>/i.exec(metaHtml)[1]).trim() : (meta[3] || ''),
        age: ageM ? +ageM[1] : 0, studio: text((/<p class="entry-studio">([\s\S]*?)<\/p>/i.exec(b) || [])[1] || ''), dancers: dancers, count: cnt ? +cnt[1] : dancers.length, day: day, stage: stage });
    }
    return { year: year, title: title, entries: entries, awards: awards, stages: stages, source: 'web' };
  };

  // ---------------------------------------------------------------- a venue's PDF program (its text, one string per page)
  // Hall of Fame's layout: "STAGE 1 - FRIDAY, MAY 1", then per dance: number, title, studio, "Junior • Solo • Lyrical",
  // "Age: 9 National", dancer names (wrapping over lines); "AWARDS SCHEDULED AFTER ACT #88" between sessions.
  // The program has no start times: they come from the web page when there is one.
  var BUL = /[\u2022\u00B7\u25CF\uFFFD|]/g;
  L.parsePdfText = function (pages, opts) {
    opts = opts || {};
    var lines = []; [].concat(pages || []).forEach(function (p) { String(p || '').split(/\r?\n/).forEach(function (l) { l = l.replace(/\s+/g, ' ').trim(); if (l) lines.push(l); }); });
    var year = 0, head = lines.slice(0, 12).join(' '), ym = /\b(20\d\d)\b/.exec(head); if (ym) year = +ym[1];
    var isNo = function (l) { return /^\d{1,4}$/.test(l); }, isMeta = function (l) { return (l.match(BUL) || []).length >= 2; };
    var meta = []; lines.forEach(function (l, i) { if (isMeta(l) && lines[i + 1] && /^Age:?\s*\d+/i.test(lines[i + 1])) meta.push(i); });
    var entries = [], awards = [], cur = { day: '', stage: '' }, marks = [];
    // headings and awards lines, by position
    lines.forEach(function (l, i) {
      var h = /^STAGE\s+(\d+)\s*-\s*([A-Za-z]+),?\s+([A-Za-z]+)\s+(\d{1,2})$/i.exec(l);
      if (h) marks.push({ i: i, stage: 'Stage ' + h[1], day: year && monthOf(h[3]) ? iso(year, monthOf(h[3]), +h[4]) : '' });
      var a = /^AWARDS SCHEDULED AFTER ACT\s*#?\s*(\d+)/i.exec(l); if (a) marks.push({ i: i, awards: +a[1] });
    });
    var stopAt = function (from) { for (var j = from; j < lines.length; j++) if (/^Page \d+ of \d+$/i.test(lines[j]) || /^STAGE\s+\d+\s*-/i.test(lines[j]) || /^AWARDS SCHEDULED/i.test(lines[j])) return j; return lines.length; };
    // A dance's number is the first all-digits line after the previous dance's age line (dancer names are never all digits),
    // so a song called "252" stays a title
    var numAt = meta.map(function (mi, k) { var j = k ? meta[k - 1] + 2 : 0; while (j < mi - 1 && !isNo(lines[j])) j++; return j < mi - 1 ? j : -1; });
    meta.forEach(function (mi, k) {
      var studio = lines[mi - 1], j = numAt[k]; if (j < 0) return;
      var n = +lines[j], title = lines.slice(j + 1, mi - 1).join(' ');
      var end = k + 1 < meta.length && numAt[k + 1] > -1 ? numAt[k + 1] : lines.length;
      end = Math.min(end, stopAt(mi + 2));
      var dn = lines.slice(mi + 2, end).filter(function (x) { return !/^Page \d+ of \d+$/i.test(x); }).join(' ');
      var parts = lines[mi].split(BUL).map(function (x) { return x.trim(); }).filter(Boolean), am = /^Age:?\s*(\d+)\s*(.*)$/i.exec(lines[mi + 1]);
      var info = marks.filter(function (x) { return x.i < j && !x.awards; }).pop(); if (info) cur = info;
      entries.push({ n: n, time: '', title: title, ageGroup: parts[0] || '', type: parts[1] || '', level: am ? am[2].trim() : '', style: parts[parts.length - 1] || '', age: am ? +am[1] : 0,
        studio: studio, dancers: splitNames(dn).filter(function (x) { return !/^\d+ dancers?$/i.test(x); }), count: 0, day: cur.day, stage: cur.stage });
    });
    entries.forEach(function (e) { e.count = e.dancers.length; });
    marks.forEach(function (x) { if (x.awards) { var st = marks.filter(function (y) { return y.i < x.i && !y.awards; }).pop() || {}; awards.push({ day: st.day || '', stage: st.stage || '', after: x.awards }); } });
    var stages = []; entries.forEach(function (e) { if (e.stage && !stages.some(function (s) { return s.name === e.stage; })) stages.push({ id: '', name: e.stage }); });
    return { year: year, title: lines[0] || '', entries: entries, awards: awards, stages: stages, source: 'pdf' };
  };

  // pdf.js hands over a page as small text pieces, in the order the PDF draws them, with positions. Pieces that sit
  // side by side on one baseline with only a normal word gap between them make one line of text; a change of baseline,
  // a jump back to the left, or a wide gap starts the next line. (Two dances sit side by side on a page: reading by
  // position would mix them up, the drawing order doesn't.)
  L.pageText = function (items) {
    var out = [], cur = '', end = null, y = null, h = 10;
    (items || []).forEach(function (it) {
      if (!it || !it.transform) return; var str = String(it.str == null ? '' : it.str); if (str === '') return;
      var x = it.transform[4], iy = it.transform[5], ih = Math.abs(it.height || it.transform[3] || 10), w = it.width || 0;
      var same = cur !== '' && Math.abs(iy - y) <= Math.max(2, ih * 0.35) && x >= end - ih * 0.3 && x - end <= ih * 1.0;
      if (!same) { if (cur.trim()) out.push(cur.replace(/\s+/g, ' ').trim()); cur = ''; }
      cur += str; end = x + w; y = iy; h = ih;
    });
    if (cur.trim()) out.push(cur.replace(/\s+/g, ' ').trim());
    return out.join('\n');
  };

  // ---------------------------------------------------------------- putting sources together
  // Pages of the same venue (one per stage) → one lineup. A second source (the PDF) fills what the first lacks, by entry number.
  L.combine = function (lineups) {
    var out = { year: 0, title: '', entries: [], awards: [], stages: [], source: [] }, by = {};
    lineups.filter(Boolean).forEach(function (lu) {
      out.year = out.year || lu.year; out.title = out.title || lu.title; out.source.push(lu.source);
      lu.entries.forEach(function (e) {
        var k = e.n, prev = by[k];
        if (!prev) { by[k] = Object.assign({}, e); out.entries.push(by[k]); return; }
        Object.keys(e).forEach(function (f) {
          var v = e[f], pv = prev[f];
          if (f === 'dancers') { if (v && v.length > (pv || []).length) prev.dancers = v.slice(); }
          else if ((pv === '' || pv == null || pv === 0) && v !== '' && v != null) prev[f] = v;
        });
      });
      lu.awards.forEach(function (a) { if (!out.awards.some(function (x) { return x.after === a.after; })) out.awards.push(a); });
      lu.stages.forEach(function (s) { if (!out.stages.some(function (x) { return x.name === s.name; })) out.stages.push(s); });
    });
    out.entries.sort(function (a, b) { return a.n - b.n; });
    return out;
  };

  // ---------------------------------------------------------------- which entries are the studio's
  // names: ["Dance & All That Jazz", ...] as the venue spells them. Compared without punctuation or case; "and" = "&".
  L.studioEntries = function (entries, names) {
    var keys = (names || []).map(norm).filter(Boolean);
    return entries.filter(function (e) { var s = norm(e.studio); return s && keys.some(function (k) { return s === k; }); });
  };

  // ---------------------------------------------------------------- checking them against the Company sheet
  // routines: [{ song, dancers }], groups: { 'Jazz Large Group': ['Abby', 'Bella M', ...] }, nicks: [{ name, also }]
  function firstAndInitial(n) {
    var p = String(n || '').trim().split(/\s+/); return { first: norm(p[0] || ''), init: p.length > 1 ? norm(p[p.length - 1])[0] || '' : '' };
  }
  function nickMap(nicks) {
    var m = {};
    (nicks || []).forEach(function (r) { var all = [r.name].concat(splitNames(r.also)).map(function (x) { return firstAndInitial(x).first; }).filter(Boolean);
      all.forEach(function (a) { m[a] = (m[a] || []).concat(all); }); });
    return m;
  }
  function sameDancer(lineupName, rosterName, nm) {
    var a = firstAndInitial(lineupName), b = firstAndInitial(rosterName); if (!a.first || !b.first) return false;
    var ok = a.first === b.first || (nm[a.first] || []).indexOf(b.first) > -1;
    if (!ok) return false;
    // "Isabelle F" on the roster: the venue's last name has to start with F too. Without an initial, the first name is enough.
    var lastName = norm(String(lineupName).trim().split(/\s+/).slice(1).join(' '));
    return !b.init || !lastName || lastName[0] === b.init;
  }
  // → one result per entry: { entry, routine, status: 'ok' | 'dancers' | 'noroutine', roster, extra: [lineup names not on the roster], missing: [roster names not in the lineup], dupTitle }
  L.crossCheck = function (mine, sheet) {
    sheet = sheet || {};
    var routines = {}; (sheet.routines || []).forEach(function (r) { if (r.song) routines[norm(r.song)] = r; });
    var groupsN = {}; Object.keys(sheet.groups || {}).forEach(function (g) { groupsN[norm(g)] = sheet.groups[g]; });
    var nm = nickMap(sheet.nicks), seen = {};
    mine.forEach(function (e) { seen[norm(e.title)] = (seen[norm(e.title)] || 0) + 1; });
    return mine.map(function (e) {
      var r = routines[norm(e.title)], res = { entry: e, routine: r || null, status: 'noroutine', roster: [], extra: [], missing: [], dupTitle: seen[norm(e.title)] > 1 };
      if (!r) return res;
      var cell = String(r.dancers || '').trim(), team = groupsN[norm(cell)], roster = team || splitNames(cell); res.roster = roster; res.fromGroup = !!team;
      res.extra = e.dancers.filter(function (d) { return !roster.some(function (x) { return sameDancer(d, x, nm); }); });
      res.missing = roster.filter(function (x) { return !e.dancers.some(function (d) { return sameDancer(d, x, nm); }); });
      // A dancer in the lineup who isn't on the sheet's list is always flagged. A sheet name missing from the lineup is flagged
      // for a solo or duet, but not for a group (not every dancer on a team's list is in every number): those are only listed.
      res.status = res.extra.length || (!team && res.missing.length && e.dancers.length) ? 'dancers' : 'ok';
      return res;
    });
  };
  // Routines on the sheet that the lineup has no entry for (maybe a different competition's, maybe a typo)
  L.routinesNotInLineup = function (checked, sheet) {
    var found = {}; checked.forEach(function (c) { if (c.routine) found[norm(c.routine.song)] = 1; });
    return (sheet.routines || []).filter(function (r) { return r.song && !found[norm(r.song)]; }).map(function (r) { return r.song; });
  };

  // ---------------------------------------------------------------- the rows for the competition's tab
  // → [{ key, row: [Day, Entry #, Song, Arrival, Est. performance, Note, Stage], awards, entry, flag }]
  // A day is written MM/DD/YYYY. Song is spelled the way the Routines tab has it, so the costume checklist finds it.
  L.makeRows = function (checked, lineup, opts) {
    opts = opts || {};
    var seenStages = {}; (lineup.entries || []).forEach(function (e) { if (e.stage) seenStages[e.stage] = 1; });
    var multi = Object.keys(seenStages).length > 1, rows = [], dm = function (d) { var m = /^(\d{4})-(\d\d)-(\d\d)$/.exec(d || ''); return m ? m[2] + '/' + m[3] + '/' + m[1] : ''; };
    var stageNo = function (s) { var m = /(\d+)/.exec(s || ''); return multi && m ? m[1] : ''; };
    checked.forEach(function (c) {
      var e = c.entry; rows.push({ key: 'e' + e.n, awards: false, entry: e, check: c, flag: !e.time ? 'no time' : '',
        row: [dm(e.day), String(e.n), c.routine ? c.routine.song : e.title, '', e.time, '', stageNo(e.stage)] });
    });
    if (opts.awards !== false) {
      // Awards after a session that has one of ours in it. Their time isn't printed: about when the last dance there ends.
      var all = (lineup.entries || []).slice().sort(function (a, b) { return a.n - b.n; });
      (lineup.awards || []).forEach(function (a) {
        var last = all.filter(function (e) { return e.n === a.after; })[0]; if (!last) return;
        var prevAw = (lineup.awards || []).filter(function (x) { return x.stage === a.stage && x.day === a.day && x.after < a.after; }).map(function (x) { return x.after; }).sort(function (p, q) { return q - p; })[0] || 0;
        var ours = checked.some(function (c) { return c.entry.n > prevAw && c.entry.n <= a.after && c.entry.stage === last.stage && c.entry.day === last.day; }); if (!ours) return;
        var t = minutes(last.time); rows.push({ key: 'a' + a.after, awards: true, entry: last, check: null, flag: t == null ? 'no time' : 'time estimated',
          row: [dm(last.day), String(a.after), 'AWARDS', '', t == null ? '' : fmtMinutes(t + (opts.danceMinutes || 3)), 'Awards after #' + a.after + ' (time is an estimate)', stageNo(last.stage)] });
      });
    }
    return rows;
  };

  // What writing them would do to a tab that already has rows: add new entries, update the ones whose day, time or stage changed, leave the rest.
  // existing: [{ row: 5, day, num, song, est, stage }] (the sheet's own row numbers)
  L.plan = function (made, existing) {
    var byNum = {}; (existing || []).forEach(function (x) { byNum[String(x.num).trim() + '|' + (/^awards?$/i.test(x.song) ? 'a' : 'e')] = x; });
    var add = [], change = [], same = [];
    made.forEach(function (m) {
      var x = byNum[m.row[1] + '|' + (m.awards ? 'a' : 'e')];
      if (!x) { add.push(m); return; }
      var diffs = []; // day compares as a date; est as a time; stage as text
      var d1 = String(x.day || '').trim(), d2 = m.row[0];
      if (d1 && d2 && !L.sameDay(d1, d2)) diffs.push({ col: 'Day', from: d1, to: d2, c: 0 });
      if (m.row[4] && tidyTime(x.est) !== tidyTime(m.row[4])) diffs.push({ col: 'Est. performance', from: x.est || '', to: m.row[4], c: 4 });
      if (m.row[6] && String(x.stage || '').trim() !== m.row[6]) diffs.push({ col: 'Stage', from: x.stage || '', to: m.row[6], c: 6 });
      if (diffs.length) change.push({ made: m, sheetRow: x.row, diffs: diffs }); else same.push(m);
    });
    return { add: add, change: change, same: same };
  };
  // A day in the sheet is "04/10/2027", "2027-04-10" or "Fri 4/10" (no year). Without a year, only the month and day are compared.
  L.dayParts = function (d) {
    var s = String(d || '').trim(), m = /^(\d{4})-(\d\d)-(\d\d)/.exec(s); if (m) return { y: +m[1], m: +m[2], d: +m[3] };
    m = /(\d{1,2})\/(\d{1,2})(?:\/(\d{2,4}))?/.exec(s); if (!m) return null;
    return { y: m[3] ? (+m[3] < 100 ? 2000 + +m[3] : +m[3]) : 0, m: +m[1], d: +m[2] };
  };
  L.sameDay = function (a, b) {
    var x = L.dayParts(a), y = L.dayParts(b); if (!x || !y) return String(a).trim().toLowerCase() === String(b).trim().toLowerCase();
    return x.m === y.m && x.d === y.d && (!x.y || !y.y || x.y === y.y);
  };

  L.util = { norm: norm, decode: decode, tidyTime: tidyTime, minutes: minutes, fmtMinutes: fmtMinutes, splitNames: splitNames };
  if (typeof module !== 'undefined' && module.exports) module.exports = L; else root.DATJ_LINEUP = L;
})(typeof self !== 'undefined' ? self : this);
