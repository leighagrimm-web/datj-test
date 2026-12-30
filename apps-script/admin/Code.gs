/**
 * Dance & All That Jazz: admin Publish backend
 *
 * One script, two web app deployments (tools/deploy-admin.js sets both up and keeps their URLs):
 *   signin  : Execute as Me, Only myself. Opening it with the owner's Google account gives the admin a sign-in
 *             pass (good for 12 hours) and sends her back to the admin page. Anyone else gets plain text.
 *   public  : Execute as Me, Anyone. The admin page posts here (text/plain, so no CORS preflight). Every action
 *             checks the sign-in pass first and answers only the owner.
 *
 * Publish: checks the content on the server, saves it as a new version on the History tab (the full draft,
 * including the private parts, which stay in this Sheet), then writes the public part to content.json in the
 * site's GitHub repo, in one commit with the re-encrypted company.enc.json / recital.enc.json when those changed.
 * The website reads content.json.
 *
 * Private parts never go into content.json: Company Central edits (coEdit), the calendar sheet link, the details of
 * "Company families only" dates, and the Annual Performance "More details". The admin encrypts them in the browser
 * with the current Company / Families passwords (kept in Script Properties, given only to the owner) and sends the sealed files;
 * this script only checks their shape and refuses a publish that changes private parts without them.
 *
 * Script Properties (Project Settings → Script Properties), typed by hand:
 *   GITHUB_TOKEN    fine-grained token: only the site repo, Contents read and write
 *   GITHUB_REPO     owner/name, e.g. leighagrimm-web/datj-test
 *   GITHUB_BRANCH   main
 *   ADMIN_PAGE_URL  the admin page, e.g. https://leighagrimm-web.github.io/datj-test/admin.html
 *   ENVIRONMENT     TEST or LIVE
 *   LOCK_PW_COMPANY / LOCK_PW_FAMILIES  the passwords families use now (Company Central / Annual Performance
 *                   details). Optional: if missing, the admin asks once and saves them here. A new season's
 *                   password set in the admin is saved here by Publish, only after the re-locked file is live.
 * Set from the admin (Admin access, owner only):
 *   ADMIN_HELPERS   Google emails of people who can also use the admin (comma-separated)
 * Set by setup() (run once from the editor, signed in as the owner):
 *   OWNER_EMAIL     the Google account allowed into the admin
 *   SIGNIN_SECRET   random key that signs the sign-in passes
 */

var HISTORY = 'History';
var HEAD = ['Version', 'Published', 'By', 'Size (KB)', 'What changed', 'Website', 'Data'];
var DATA_COL = 7;          // the content JSON starts here, split into pieces across columns
var CHUNK = 45000;         // a cell holds at most 50,000 characters
var PASS_HOURS = 12;
var MAX_BYTES = 3000000;   // the whole draft
var MAX_PUBLIC_BYTES = 1500000;
var MAX_ENC_BYTES = 4000000;
// Photos the admin shrank in the browser arrive inside the draft as data: links. Publish saves each one as a file
// in the site (named by its contents, so the same photo is one file) and the content points to that file instead.
var PHOTO_DIR = 'images/up/';
var MAX_PHOTO_BYTES = 1500000;
var MAX_NEW_PHOTO_BYTES = 15000000;
var PHOTO_RE = /^data:image\/(jpeg|jpg|png|webp);base64,([A-Za-z0-9+\/]+=*)$/;
// Encrypted files Publish may write, by what they protect
var ENC_FILES = { company: 'company.enc.json', recital: 'recital.enc.json' };
var ENC_NAMES = { company: 'Company Central (Company password)', recital: 'Annual Performance details (Families password)' };

// Top-level keys the admin's pick() produces, and their types. Anything else is dropped.
var KEYS = {
  recital: 'boolean', season: 'object', calSheet: 'string', banner: 'object', home: 'object', nav: 'array',
  prices: 'object', photos: 'object', featured: 'array', calendar: 'array', coEdit: 'objectOrNull',
  policies: 'array', rc: 'array', lists: 'object', texts: 'object', teachers: 'object', levels: 'object', filters: 'array', staffV: 'number', staff: 'array'
};
// What the public website reads. Company Central edits (coEdit) and the calendar sheet link stay private.
var PUBLIC_KEYS = ['recital', 'season', 'banner', 'home', 'nav', 'prices', 'photos', 'featured', 'calendar',
  'policies', 'rc', 'lists', 'texts', 'teachers', 'levels', 'filters', 'staffV', 'staff'];
var SECTION_NAMES = {
  recital: 'Annual Performance switch', season: 'Between seasons page', calSheet: 'Calendar sheet link', banner: 'Top banner',
  home: 'Home', nav: 'Menu', prices: 'Sessions & prices', photos: 'Photos', featured: 'Featured events', calendar: 'Studio calendar',
  levels: 'Class levels', filters: 'Class style filters', coEdit: 'Company Central', policies: 'Policies', rc: 'Annual Performance', lists: 'Page cards', texts: 'Page text',
  teachers: 'Teachers', staffV: '', staff: 'Instructors & staff'
};
var NAV_IDS = ['classes', 'pricing', 'company', 'about', 'families', 'shop'];

// ---------------------------------------------------------------- one-time setup (run from the editor)

function setup() {
  var p = PropertiesService.getScriptProperties();
  var me = Session.getEffectiveUser().getEmail();
  p.setProperty('OWNER_EMAIL', String(me).toLowerCase());
  if (!p.getProperty('SIGNIN_SECRET')) p.setProperty('SIGNIN_SECRET', Utilities.getUuid() + Utilities.getUuid());
  historySheet_();
  var need = ['GITHUB_TOKEN', 'GITHUB_REPO', 'GITHUB_BRANCH', 'ADMIN_PAGE_URL', 'ENVIRONMENT'].filter(function (k) { return !p.getProperty(k); });
  console.log('Owner: ' + me + '. History tab ready.' + (need.length ? ' Still to add in Script Properties: ' + need.join(', ') : ' All Script Properties are set.'));
}

// Run from the editor after adding the token: checks the repo can be read with it (writes nothing).
function checkGitHub() {
  var c = gh_();
  var r = UrlFetchApp.fetch('https://api.github.com/repos/' + c.repo, { headers: c.headers, muteHttpExceptions: true });
  noteKeyExpiry_(r);
  var j = JSON.parse(r.getContentText() || '{}');
  if (r.getResponseCode() !== 200) throw new Error('GitHub said ' + r.getResponseCode() + ': ' + (j.message || ''));
  console.log('OK: ' + j.full_name + (j.permissions && j.permissions.push ? ' (can write)' : ' (read only: the token needs Contents read and write)')
    + '. Key expires: ' + (prop_('GITHUB_TOKEN_EXPIRES') || 'never (or GitHub didn’t say)'));
}

// The GitHub key (GITHUB_TOKEN) has its own end date. GitHub sends it with every answer; keep it so the admin can warn
// 30 days ahead (load_ returns it), and turn "401" into words Brittany can act on.
var KEY_EXPIRED = 'The website’s publishing key (the GitHub key) has expired or was removed, so the site can’t be updated. Ask Leigha to renew it; it takes about 5 minutes.';
function noteKeyExpiry_(r) {
  try {
    var h = r.getAllHeaders ? r.getAllHeaders() : r.getHeaders(), v = '';
    Object.keys(h).forEach(function (k) { if (k.toLowerCase() === 'github-authentication-token-expiration') v = String(h[k]); });
    var m = /(\d{4}-\d{2}-\d{2})/.exec(v); if (!m) return;
    if (prop_('GITHUB_TOKEN_EXPIRES') !== m[1]) PropertiesService.getScriptProperties().setProperty('GITHUB_TOKEN_EXPIRES', m[1]);
  } catch (e) {}
}

// ---------------------------------------------------------------- timing (the admin's Site health screen)
// var t = timer_(); … t.lap('Step'); … t.out() → { parts: [[step, ms]], total }
function timer_() {
  var t0 = Date.now(), last = t0, parts = [];
  return { lap: function (name) { var n = Date.now(); parts.push([name, n - last]); last = n; }, out: function () { return { parts: parts, total: Date.now() - t0 }; } };
}
// Google gives scheduled jobs about 90 minutes a day on a free Gmail account, about 6 hours on Workspace.
var RUN_LIMIT_MIN = { TEST: 90, LIVE: 360 };
// Counts a scheduled job's time toward today's total and keeps its last run with steps. Never breaks the job.
function noteRun_(job, ms, steps, result) {
  try {
    var p = PropertiesService.getScriptProperties();
    var today = Utilities.formatDate(new Date(), 'America/Chicago', 'yyyy-MM-dd');
    var t = {}; try { t = JSON.parse(p.getProperty('RUNTIME') || '{}'); } catch (e) {}
    if (t.day !== today) { t = { prevDay: t.day || '', prevMs: t.ms || 0, prevJobs: t.jobs || {}, day: today, ms: 0, jobs: {} }; }
    t.ms = (t.ms || 0) + ms; t.jobs = t.jobs || {};
    var j = t.jobs[job] || (t.jobs[job] = { n: 0, ms: 0 }); j.n += 1; j.ms += ms;
    var runs = {}; try { runs = JSON.parse(p.getProperty('LAST_RUNS') || '{}'); } catch (e) {}
    runs[job] = { at: new Date().toISOString(), ms: ms, steps: steps, result: result || '' };
    p.setProperties({ RUNTIME: JSON.stringify(t), LAST_RUNS: JSON.stringify(runs) });
  } catch (err) { console.warn('noteRun_: ' + err); }
}
function triggerCounts_() {
  var out = {}; try { ScriptApp.getProjectTriggers().forEach(function (tr) { var f = tr.getHandlerFunction(); out[f] = (out[f] || 0) + 1; }); } catch (e) {}
  return out;
}

// ---------------------------------------------------------------- daily health check
// Every morning: is the GitHub publishing key still working, and how long until it expires? Emails the studio owner
// (OWNER_EMAIL) and whoever is in ALERT_EMAILS (Script Properties: Leigha's address, comma-separated; never in the repo).
// Warns at 30, 14, 7, 3, 2 and 1 days and on the day; daily while it's broken; one "all clear" when it's fixed.
// Run setupHealthCheck once from the editor (it asks to allow sending email and the daily trigger).
var KEY_WARN_DAYS = [30, 14, 7, 3, 2, 1, 0];
function setupHealthCheck() {
  ScriptApp.getProjectTriggers().forEach(function (t) { if (t.getHandlerFunction() === 'dailyHealthCheck') ScriptApp.deleteTrigger(t); });
  ScriptApp.newTrigger('dailyHealthCheck').timeBased().everyDays(1).atHour(7).inTimezone('America/Chicago').create();
  var st = dailyHealthCheck();
  console.log('Daily check set for 7am. Today: ' + (st.problems.length ? st.problems.map(function (x) { return x.title; }).join('; ') : 'all good') + '. Emails go to: ' + (healthRecipients_() || 'nobody yet: set OWNER_EMAIL / ALERT_EMAILS'));
}
function healthRecipients_() {
  var list = [ownerEmail_()].concat(prop_('ALERT_EMAILS').split(/[\s,;]+/)).map(function (e) { return String(e || '').trim().toLowerCase(); }).filter(function (e) { return /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(e); });
  return list.filter(function (e, i) { return list.indexOf(e) === i; }).join(',');
}
function keyProblem_(today) {
  var code = 0;
  try {
    var c = gh_();
    var r = UrlFetchApp.fetch('https://api.github.com/repos/' + c.repo, { headers: c.headers, muteHttpExceptions: true });
    noteKeyExpiry_(r); code = r.getResponseCode();
  } catch (e) { return { id: 'key-missing', name: 'The publishing key', title: 'The website’s publishing key isn’t set up', fix: 'Script Properties need GITHUB_TOKEN and GITHUB_REPO. Until then Publish can’t update the site.' }; }
  if (code === 401) return { id: 'key-expired', name: 'The publishing key', title: 'The website’s publishing key has expired', fix: 'Publish can’t update the site until it’s renewed (about 5 minutes: regenerate it on GitHub, paste it into Script Properties → GITHUB_TOKEN, run checkGitHub). Changes in the admin are safe in the meantime.' };
  if (code === 403 || code === 404) return { id: 'key-access', name: 'The publishing key', title: 'The website’s publishing key can’t reach the site’s files', fix: 'GitHub said ' + code + '. The key may have lost access to ' + prop_('GITHUB_REPO') + ' (check its repository and Contents: Read and write).' };
  var exp = prop_('GITHUB_TOKEN_EXPIRES');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(exp)) return null;
  var days = Math.round((Date.parse(exp + 'T12:00:00Z') - Date.parse(today + 'T12:00:00Z')) / 864e5);
  if (days > 30) return null;
  return { id: 'key-soon', name: 'The publishing key', days: days, title: 'The website’s publishing key expires ' + (days <= 0 ? 'today' : days === 1 ? 'tomorrow' : 'in ' + days + ' days') + ' (' + exp + ')',
    fix: 'After that, Publish can’t update the site. Renew it before then: regenerate it on GitHub, paste it into Script Properties → GITHUB_TOKEN, run checkGitHub.' };
}
// Cloudflare R2 (the video storage): warn well before the account passes the free monthly allowance.
// Needs CF_ACCOUNT_ID and CF_API_TOKEN (a read-only token: Account Analytics → Read) in Script Properties; without
// them the check is skipped. Free allowance per account per month: 10 GB stored, 1 million Class A requests
// (uploads, lists), 10 million Class B requests (reads: every video play). Deletes are free. Warn at 80%.
var R2_FREE = { gb: 10, a: 1e6, b: 1e7 }, R2_WARN = 0.8;
function r2Usage_() {
  var acct = prop_('CF_ACCOUNT_ID'), token = prop_('CF_API_TOKEN');
  if (!acct || !token) return null;
  var now = new Date(), iso = function (d) { return d.toISOString().replace(/\.\d+Z$/, 'Z'); };
  var monthStart = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
  var q = 'query($acct: string!, $ms: Time!, $ss: Time!, $end: Time!) { viewer { accounts(filter: {accountTag: $acct}) {'
    + ' storage: r2StorageAdaptiveGroups(limit: 1000, filter: {datetime_geq: $ss, datetime_leq: $end}, orderBy: [datetime_DESC]) { max { payloadSize metadataSize objectCount } dimensions { bucketName datetime } }'
    + ' ops: r2OperationsAdaptiveGroups(limit: 1000, filter: {datetime_geq: $ms, datetime_leq: $end}) { sum { requests } dimensions { actionType } } } } }';
  var r = UrlFetchApp.fetch('https://api.cloudflare.com/client/v4/graphql', { method: 'post', contentType: 'application/json', muteHttpExceptions: true,
    headers: { Authorization: 'Bearer ' + token },
    payload: JSON.stringify({ query: q, variables: { acct: acct, ms: iso(monthStart), ss: iso(new Date(now.getTime() - 2 * 864e5)), end: iso(now) } }) });
  var j = {}; try { j = JSON.parse(r.getContentText() || '{}'); } catch (e) {}
  var acc = j && j.data && j.data.viewer && j.data.viewer.accounts && j.data.viewer.accounts[0];
  if (r.getResponseCode() !== 200 || !acc) return { error: 'Cloudflare said ' + r.getResponseCode() + ((j.errors && j.errors[0] && j.errors[0].message) ? ': ' + j.errors[0].message : '') };
  // Storage: the newest reading for each bucket, added up
  var seen = {}, bytes = 0, objects = 0;
  (acc.storage || []).forEach(function (g) { var k = g.dimensions && g.dimensions.bucketName; if (!k || seen[k]) return; seen[k] = 1; bytes += (g.max.payloadSize || 0) + (g.max.metadataSize || 0); objects += g.max.objectCount || 0; });
  // Requests this month by class (Cloudflare's billing classes)
  var A = 0, B = 0;
  (acc.ops || []).forEach(function (g) { var t = (g.dimensions && g.dimensions.actionType) || '', n = (g.sum && g.sum.requests) || 0;
    if (/^(Delete|Abort)/.test(t)) return; if (/^(Head|Get|UsageSummary)/.test(t)) B += n; else A += n; });
  return { at: now.toISOString(), gb: Math.round(bytes / 1e7) / 100, objects: objects, a: A, b: B, buckets: Object.keys(seen).length };
}
function r2Problems_() {
  var u; try { u = r2Usage_(); } catch (e) { u = { error: String(e && e.message || e) }; }
  if (!u) return [];
  try { PropertiesService.getScriptProperties().setProperty('R2_USAGE', JSON.stringify(u)); } catch (e) {}
  if (u.error) return [{ id: 'r2-check', name: 'The video storage check', weekly: true, title: 'The daily check couldn’t read the video storage’s usage', fix: u.error + '. Check CF_ACCOUNT_ID and CF_API_TOKEN (Account Analytics: Read) in Script Properties. Videos still play; this only affects the warning.' }];
  var out = [], pct = function (x, of) { return Math.round(x / of * 100) + '%'; }, n = function (x) { return Math.round(x).toLocaleString('en-US'); };
  var tail = ' Cloudflare charges only for what goes past the free amount (about $0.015 per GB a month for storage). Remove old videos, or expect a small charge on the studio’s card.';
  if (u.gb >= R2_FREE.gb * R2_WARN) out.push({ id: 'r2-storage', name: 'Video storage', weekly: true, title: 'Video storage is at ' + u.gb + ' GB of the 10 GB free (' + pct(u.gb, R2_FREE.gb) + ')', fix: 'Past 10 GB, Cloudflare starts charging for the extra.' + tail });
  if (u.a >= R2_FREE.a * R2_WARN) out.push({ id: 'r2-a', name: 'Video uploads', weekly: true, title: 'Video uploads this month: ' + n(u.a) + ' of the 1,000,000 free requests (' + pct(u.a, R2_FREE.a) + ')', fix: 'That’s unusually high for a dance studio site; something may be uploading or listing files over and over. Ask Leigha to look.' });
  if (u.b >= R2_FREE.b * R2_WARN) out.push({ id: 'r2-b', name: 'Video plays', weekly: true, title: 'Video plays this month: ' + n(u.b) + ' of the 10,000,000 free requests (' + pct(u.b, R2_FREE.b) + ')', fix: 'Lots of plays (great!) or something loading the videos over and over. Past the free amount it’s about $0.36 per million. Ask Leigha to look.' });
  return out;
}
function dailyHealthCheck(e) {
  var tm = timer_();
  var props = PropertiesService.getScriptProperties();
  var today = Utilities.formatDate(new Date(), 'America/Chicago', 'yyyy-MM-dd');
  var prev = {}; try { prev = JSON.parse(props.getProperty('HEALTH_STATE') || '{}'); } catch (e) {}
  var sentOn = prev.sentOn || {};
  var kp = keyProblem_(today); tm.lap('GitHub key');
  var rp = r2Problems_(); tm.lap('Cloudflare video storage');
  var problems = [kp].concat(rp).filter(Boolean);
  var site = (prop_('ENVIRONMENT') === 'LIVE' ? '' : '[TEST] ') + 'Dance & All That Jazz website';
  var adminUrl = prop_('ADMIN_PAGE_URL');
  var to = healthRecipients_(), emailed = '';
  var mail = function (subject, lines) {
    if (!to) return 'no recipients';
    try { MailApp.sendEmail({ to: to, subject: site + ': ' + subject, body: lines.concat(['', adminUrl ? 'Admin: ' + adminUrl : '', '', 'Sent by the website’s daily check.']).join('\n'), name: 'DATJ website check' }); return 'sent ' + today; }
    catch (e) { console.error('health mail', e); return 'failed: ' + (e && e.message || e); }
  };
  var daysSince = function (d) { return d ? Math.round((Date.parse(today + 'T12:00:00Z') - Date.parse(d + 'T12:00:00Z')) / 864e5) : 999; };
  // Which problems are due an email today: the key's countdown days; a broken key daily; usage warnings weekly
  var due = problems.filter(function (x) {
    var last = sentOn[x.id];
    if (last === today) return false;
    if (x.id === 'key-soon') return KEY_WARN_DAYS.indexOf(x.days) > -1;
    if (x.weekly) return daysSince(last) >= 7;
    return true;
  });
  if (due.length) {
    emailed = mail('Action needed: ' + (due.length === 1 ? due[0].title : due.length + ' things on the website need attention'),
      due.map(function (x) { return '• ' + x.title + '.\n  ' + x.fix; }));
    if (/^sent/.test(emailed)) due.forEach(function (x) { sentOn[x.id] = today; });
  }
  // One "all clear" for anything that was emailed about and is now fixed
  // (the key's states count as one: "expires soon" turning into "expired" isn't fixed)
  var fam = function (id) { return /^key-/.test(id) ? 'key' : id; };
  var fams = problems.map(function (x) { return fam(x.id); });
  var fixed = (prev.problems || []).filter(function (x) { return fams.indexOf(fam(x.id)) === -1 && sentOn[x.id]; });
  if (fixed.length) {
    var ok = mail('All clear: ' + (fixed.length === 1 ? (fixed[0].name || 'the website') + ' is back to normal' : 'the website is working normally'),
      ['Back to normal:'].concat(fixed.map(function (x) { return '• ' + (x.name || x.title); })).concat(['', 'Nothing else to do.']));
    if (/^sent/.test(ok)) { fixed.forEach(function (x) { Object.keys(sentOn).forEach(function (k) { if (fam(k) === fam(x.id)) delete sentOn[k]; }); }); emailed = emailed || ok; }
  }
  var st = { at: new Date().toISOString(), problems: problems, problem: problems[0] || null, sentOn: sentOn, email: emailed || prev.email || '' };
  props.setProperty('HEALTH_STATE', JSON.stringify(st));
  tm.lap('Emails');
  var o = tm.out();
  if (e && e.triggerUid) noteRun_('dailyHealthCheck', o.total, o.parts, problems.length ? problems.length + ' to fix' : 'All good');
  return st;
}

// ---------------------------------------------------------------- web apps

// signin deployment: runs as whoever opens it ("Anyone with a Google account"), and its only permission is their
// email address. The owner and the helpers on ADMIN_HELPERS get a signed pass; everything else then runs as the
// owner in the public deployment, so helpers never need access to the Sheet, Drive or GitHub.
// The URL holds no return address: the pass only ever goes to ADMIN_PAGE_URL.
function doGet(e) {
  // A dancer calendar link (public deployment): see Feed.gs. The code is ?cal=… because Google reserves ?c= on
  // Apps Script addresses (it answers ?c= with its own "page not found")
  if (e && e.parameter && e.parameter.cal) return feedGet_({ c: e.parameter.cal, s: e.parameter.s });
  var me = String(Session.getActiveUser().getEmail() || '').toLowerCase();
  if (!me) return text_('Sign in with a Google account to open the studio admin.');
  if (!allowed_(me)) return text_('The Google account ' + me + ' isn’t on the studio admin’s list. Ask the studio owner to add it under Admin access, then open this link again.');
  var adminUrl = prop_('ADMIN_PAGE_URL');
  if (!/^https:\/\//.test(adminUrl)) return text_('The admin page address (ADMIN_PAGE_URL) isn’t set up yet.');
  var t = HtmlService.createTemplate(SIGNIN_HTML);
  t.href = adminUrl + '#signin=' + makePass_(me);
  t.email = me;
  t.env = prop_('ENVIRONMENT') || 'TEST';
  return t.evaluate().setTitle('Sign in · Studio admin').addMetaTag('viewport', 'width=device-width, initial-scale=1');
}

// public deployment. Body: {"action": "load" | "publish" | "history", "pass": "...", ...}
function doPost(e) {
  var req;
  try { req = JSON.parse((e && e.postData && e.postData.contents) || '{}'); } catch (err) { return json_({ ok: false, error: 'That request couldn’t be read.' }); }
  // Company Central asking for a dancer calendar link: no admin pass, it proves the Company password instead (Feed.gs)
  if (req.action === 'subscribe') { try { return json_(feedSubscribe_(req)); } catch (err) { console.error('subscribe', err); return json_({ ok: false, error: 'Couldn’t make the link. Try again in a minute.' }); } }
  var who = checkPass_(req.pass);
  if (!who.ok) return json_({ ok: false, code: 'signin', error: who.error });
  try {
    if (req.action === 'load') return json_(load_(who));
    if (req.action === 'perf') return json_(perf_());
    if (req.action === 'helpers') return json_(who.owner ? saveHelpers_(req) : { ok: false, error: 'Only the studio owner can change who has access.' });
    if (req.action === 'publish' && req.newLocks && Object.keys(req.newLocks).some(function (k) { return req.newLocks[k]; }) && !who.owner)
      return json_({ ok: false, code: 'invalid', error: 'Only the studio owner can change the Company or Families password.' });
    if (req.action === 'publish') return json_(publish_(who.email, req));
    if (req.action === 'history') return json_({ ok: true, versions: history_(20) });
    if (req.action === 'savelock') return json_(saveLock_(req));
    if (req.action === 'locks') return json_({ ok: true, locks: locks_() });
    // The Company sheet's rehearsals, days off and groups, for Publish to put in the locked Company file (Feed.gs)
    if (req.action === 'sheettabs') return json_(sheetTabs_(req));
    if (req.action === 'saveclasses') return json_(saveClasses_(req));
    // A venue's schedule page, and writing a lineup into a competition's tab (Lineup.gs)
    if (req.action === 'lineupfetch') return json_(lineupFetch_(req));
    if (req.action === 'lineupwrite') return json_(lineupWrite_(req));
    if (req.action === 'rehearsalwrite') return json_(rehearsalWrite_(req));
    if (req.action === 'companysheet') { var cs = readCompanySheet_({ sheet: String(req.sheet || ''), compSheet: String(req.compSheet || '') });
      return json_({ ok: cs.ok, rehearsals: cs.rehearsals, off: cs.off, groups: cs.groups, nicks: cs.nicks || [], error: cs.error }); }
    return json_({ ok: false, error: 'Unknown action.' });
  } catch (err) {
    console.error(req.action, err && err.stack || err);
    return json_({ ok: false, error: 'Something went wrong on the server: ' + (err && err.message || err) });
  }
}

// ---------------------------------------------------------------- owner and sign-in passes

function prop_(k) { return String(PropertiesService.getScriptProperties().getProperty(k) || ''); }
function ownerEmail_() { return prop_('OWNER_EMAIL').toLowerCase(); }
function helpers_() { return prop_('ADMIN_HELPERS').toLowerCase().split(/[\s,;]+/).filter(function (x) { return EMAIL_RE.test(x); }); }
function allowed_(email) { return !!email && (email === ownerEmail_() || helpers_().indexOf(email) > -1); }
var EMAIL_RE = /^[^\s@,;<>"]+@[^\s@,;<>"]+\.[a-z]{2,}$/i;

// Admin access (owner only): replaces the helper list. Takes effect at once, since every action checks it.
function saveHelpers_(req) {
  var list = Array.isArray(req.emails) ? req.emails : [];
  if (list.length > 20) return { ok: false, error: 'That’s more than 20 people. Remove some first.' };
  var out = [], bad = [];
  list.forEach(function (x) {
    var e = String(x || '').trim().toLowerCase();
    if (!e) return;
    if (!EMAIL_RE.test(e) || e.length > 120) bad.push(String(x).slice(0, 60));
    else if (e !== ownerEmail_() && out.indexOf(e) < 0) out.push(e);
  });
  if (bad.length) return { ok: false, error: 'That doesn’t look like an email address: ' + bad.join(', ') };
  PropertiesService.getScriptProperties().setProperty('ADMIN_HELPERS', out.join(','));
  return { ok: true, helpers: out };
}

function sign_(s) {
  var key = prop_('SIGNIN_SECRET');
  if (!key) throw new Error('Run setup() once from the editor first.');
  return Utilities.base64EncodeWebSafe(Utilities.computeHmacSha256Signature(s, key)).replace(/=+$/, '');
}
function makePass_(email) {
  var body = Utilities.base64EncodeWebSafe(JSON.stringify({ e: email, x: Date.now() + PASS_HOURS * 3600000 }), Utilities.Charset.UTF_8).replace(/=+$/, '');
  return body + '.' + sign_(body);
}
function checkPass_(pass) {
  var bad = { ok: false, error: 'Please sign in again.' };
  if (typeof pass !== 'string' || pass.length > 600 || pass.indexOf('.') < 0) return bad;
  var parts = pass.split('.');
  if (parts.length !== 2 || !safeEqual_(sign_(parts[0]), parts[1])) return bad;
  var data;
  try { data = JSON.parse(Utilities.newBlob(Utilities.base64DecodeWebSafe(parts[0] + '=='.slice(0, (4 - parts[0].length % 4) % 4))).getDataAsString()); } catch (err) { return bad; }
  if (!data || data.x < Date.now()) return { ok: false, error: 'Your sign-in timed out. Please sign in again. Your changes are still here.' };
  var email = String(data.e).toLowerCase();
  if (!allowed_(email)) return { ok: false, error: 'This Google account isn’t on the admin’s list any more. Ask the studio owner.' };
  return { ok: true, email: email, owner: email === ownerEmail_() };
}
function safeEqual_(a, b) {
  if (a.length !== b.length) return false;
  var d = 0; for (var i = 0; i < a.length; i++) d |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return d === 0;
}

// ---------------------------------------------------------------- load / publish / history

function load_(who) {
  var tm = timer_();
  var last = lastVersion_(); tm.lap('Reading the History tab');
  var lk = locks_(), fk = feedKey_(), hp = who.owner ? helpers_() : null; tm.lap('Passwords, helpers, calendar key');
  return { ok: true, email: who.email, owner: who.owner, ownerEmail: ownerEmail_(), helpers: hp,
    env: prop_('ENVIRONMENT') || 'TEST', version: last ? last.version : 0,
    publishedAt: last ? last.at : '', by: last ? last.by : '', content: last ? last.content : null, locks: lk, feedKey: fk, keyExpires: prop_('GITHUB_TOKEN_EXPIRES') || '', timing: tm.out() };
}

// The Company and Families passwords, kept here so Brittany's admin can re-lock details without typing them.
// Only the signed-in owner ever gets them (every action checks the pass first). Never written to the repo.
var LOCK_PROPS = { company: 'LOCK_PW_COMPANY', recital: 'LOCK_PW_FAMILIES' };
var LOCK_CHANGED = { company: 'New Company password', recital: 'New Families password' };
function locks_() { var o = {}; Object.keys(LOCK_PROPS).forEach(function (k) { o[k] = prop_(LOCK_PROPS[k]); }); return o; }
// The admin saves a password here only after it has opened the current locked file with it.
function saveLock_(req) {
  if (!LOCK_PROPS[req.which] || typeof req.pw !== 'string' || !req.pw || req.pw.length > 200) return { ok: false, error: 'That password can’t be saved.' };
  PropertiesService.getScriptProperties().setProperty(LOCK_PROPS[req.which], req.pw);
  return { ok: true };
}

function publish_(email, req) {
  var tm = timer_();
  var check = validate_(req.content);
  if (check.errors.length) return { ok: false, code: 'invalid', error: 'Some things need fixing before this can go live:', errors: check.errors.slice(0, 12) };
  var photos = takePhotos_(check.content);
  if (photos.errors.length) return { ok: false, code: 'invalid', error: 'Some photos need fixing before this can go live:', errors: photos.errors.slice(0, 12) };
  var full = photos.content;
  var fullText = JSON.stringify(full);
  if (fullText.length > MAX_BYTES) return { ok: false, error: 'This is too big to publish (' + Math.round(fullText.length / 1024) + ' KB). A photo may be saved inside the text; use a photo link instead.' };

  var lock = LockService.getScriptLock();
  if (!lock.tryLock(30000)) return { ok: false, code: 'busy', error: 'Another publish is still running. Try again in a moment.' };
  try {
    tm.lap('Checking the content and photos');
    var last = lastVersion_(); tm.lap('Reading the last version');
    var latest = last ? last.version : 0;
    // Published from another device (or another tab) since this draft was opened.
    if (!req.force && Number(req.baseVersion || 0) !== latest) {
      return { ok: false, code: 'stale', latest: latest, publishedAt: last ? last.at : '', by: last ? last.by : '',
        error: 'Version ' + latest + ' was published from another device or tab after you opened the admin.' };
    }
    var changed = last ? changedSections_(last.content, full) : ['First version'];
    // A new season's password: the file comes re-locked with it, and it's saved here once that file is live.
    var newPw = {}, pwErr = [];
    Object.keys(LOCK_PROPS).forEach(function (k) {
      var x = req.newLocks && req.newLocks[k];
      if (x == null || x === '') return;
      if (typeof x !== 'string' || x.trim() !== x || x.length < 6 || x.length > 60) pwErr.push(LOCK_CHANGED[k] + ': use 6 to 60 characters, with no spaces at the start or end.');
      else { newPw[k] = x; if (changed.indexOf(LOCK_CHANGED[k]) < 0) changed.push(LOCK_CHANGED[k]); }
    });
    var after = locks_(); Object.keys(newPw).forEach(function (k) { after[k] = newPw[k]; });
    if (after.company && after.company === after.recital) pwErr.push('The Company and Families passwords need to be different, or every family could open Company Central.');
    if (pwErr.length) return { ok: false, code: 'invalid', error: 'Some things need fixing before this can go live:', errors: pwErr };
    // Only a re-locked file (e.g. new rehearsals from the Company sheet) still goes out as a version
    if (last && !changed.length && req.enc && Object.keys(req.enc).some(function (k) { return req.enc[k]; }))
      changed.push(req.enc.company ? 'Company Central (from the Company sheet)' : 'Annual Performance details');
    if (last && !changed.length) return { ok: true, unchanged: true, version: latest, publishedAt: last.at, content: last.content };

    // Private parts that changed must come with their re-encrypted file, or families would keep seeing the old ones.
    var enc = {}, encErr = [], need = [];
    Object.keys(ENC_FILES).forEach(function (k) {
      var x = req.enc && req.enc[k];
      if (x != null) { var v = sealed_(x); if (v) enc[k] = v; else encErr.push(ENC_NAMES[k] + ': the locked file isn’t in the expected format.'); }
      else if (privateKey_(k, last ? last.content : null) !== privateKey_(k, full)) need.push(k);
    });
    Object.keys(newPw).forEach(function (k) { if (!enc[k]) encErr.push(LOCK_CHANGED[k] + ': the file locked with it is missing.'); });
    if (encErr.length) return { ok: false, code: 'invalid', error: 'Some things need fixing before this can go live:', errors: encErr };
    if (need.length) return { ok: false, code: 'needpw', need: need, error: 'Locked details changed, so they need to be locked again with the current password.' };

    var version = latest + 1;
    var at = new Date();
    // The admin sends this backend's own public address; it becomes the dancer calendar address on the site
    var feed = /^https:\/\/script\.google\.com\/macros\/s\/[\w-]{20,}\/exec$/.test(String(req.feedUrl || '')) ? req.feedUrl : '';
    var cal = /^https:\/\/[a-z0-9.-]+\.[a-z]{2,}\/?$/i.test(String(req.calUrl || '')) ? String(req.calUrl).replace(/\/$/, '') + '/' : '';
    var pub = publicPart_(full, version, at, feed, cal);
    var pubText = JSON.stringify(pub);
    if (pubText.length > MAX_PUBLIC_BYTES) return { ok: false, error: 'The website part is too big to publish (' + Math.round(pubText.length / 1024) + ' KB).' };

    var sh = historySheet_();
    var row = sh.getLastRow() + 1;
    var chunks = [];
    for (var i = 0; i < fullText.length; i += CHUNK) chunks.push(fullText.slice(i, i + CHUNK));
    sh.getRange(row, 1, 1, DATA_COL - 1 + chunks.length).setValues([[version, at, email, Math.round(fullText.length / 1024), changed.join(', '), 'Sending…'].concat(chunks)]);
    sh.getRange(row, 2).setNumberFormat('yyyy-mm-dd h:mm am/pm');
    SpreadsheetApp.flush(); tm.lap('Saving to the History tab');

    var files = { 'content.json': pubText };
    Object.keys(photos.files).forEach(function (p) { files[p] = { base64: photos.files[p] }; });
    Object.keys(enc).forEach(function (k) { files[ENC_FILES[k]] = JSON.stringify(enc[k]); });
    var site;
    try { site = ghCommit_(files, 'Content v' + version + ' published from the admin (' + changed.join(', ').slice(0, 120) + ')'); }
    catch (err) {
      sh.getRange(row, 6).setValue('Failed: ' + String(err && err.message || err).slice(0, 300));
      tm.lap('Sending to the website (failed)'); notePublish_(tm.out(), false, version, fullText.length);
      return { ok: false, code: 'site', version: version, publishedAt: at.toISOString(), content: full,
        error: String(err && err.message || err) === KEY_EXPIRED ? 'Saved as version ' + version + ' (nothing is lost). ' + KEY_EXPIRED + ' Once it’s renewed, press Publish again.'
          : 'Saved as version ' + version + ', but the website couldn’t be updated: ' + (err && err.message || err) + '. Press Publish again to retry.' };
    }
    tm.lap('Sending to the website (GitHub)');
    var sheetNotes = []; try { sheetNotes = syncSheets_(full, last && last.content); } catch (e) { sheetNotes = ['The sheets couldn’t be updated: ' + (e && e.message || e)]; }
    if (sheetNotes.length) tm.lap('Updating the Google Sheets');
    notePublish_(tm.out(), true, version, fullText.length);
    var nPhotos = Object.keys(photos.files).length;
    var label = 'Updated' + (nPhotos ? ' + ' + nPhotos + ' photo' + (nPhotos > 1 ? 's' : '') : '') + (Object.keys(enc).length ? ' + locked files' : '');
    sh.getRange(row, 6).setValue(site.url ? '=HYPERLINK("' + site.url + '","' + label + '")' : label);
    try { CacheService.getScriptCache().removeAll(['src0', 'src1', 'src2', 'src3']); } catch (x) {}   // dancer calendars use the new version
    Object.keys(newPw).forEach(function (k) { PropertiesService.getScriptProperties().setProperty(LOCK_PROPS[k], newPw[k]); });
    return { ok: true, version: version, publishedAt: at.toISOString(), changed: changed, content: full, locks: locks_(), sheets: sheetNotes };
  } finally {
    lock.releaseLock();
  }
}

function history_(n) {
  var sh = historySheet_();
  var last = sh.getLastRow();
  if (last < 2) return [];
  var from = Math.max(2, last - n + 1);
  return sh.getRange(from, 1, last - from + 1, 6).getDisplayValues().reverse().map(function (r) {
    return { version: Number(r[0]), at: r[1], by: r[2], kb: Number(r[3]), changed: r[4], site: r[5] };
  });
}

// ---------------------------------------------------------------- the History tab

function historySheet_() {
  var ss = SpreadsheetApp.getActive();
  var sh = ss.getSheetByName(HISTORY);
  if (!sh) { sh = ss.insertSheet(HISTORY); sh.setFrozenRows(1); }
  // Headers: add any missing ones on the end, so older rows never shift.
  var have = sh.getLastColumn() ? sh.getRange(1, 1, 1, sh.getLastColumn()).getValues()[0] : [];
  if (!have[0]) { sh.getRange(1, 1, 1, HEAD.length).setValues([HEAD]).setFontWeight('bold'); sh.setColumnWidths(DATA_COL, 1, 120); }
  return sh;
}

function notePublish_(o, ok, version, bytes) {
  try { PropertiesService.getScriptProperties().setProperty('LAST_PUBLISH', JSON.stringify({ at: new Date().toISOString(), ms: o.total, steps: o.parts, ok: ok, version: version, kb: Math.round(bytes / 1024) })); } catch (e) {}
}
// Everything the admin's Site health screen shows besides its own load time (which the admin measures itself)
function perf_() {
  var p = PropertiesService.getScriptProperties(), j = function (k) { try { return JSON.parse(p.getProperty(k) || 'null'); } catch (e) { return null; } };
  var today = Utilities.formatDate(new Date(), 'America/Chicago', 'yyyy-MM-dd');
  var t = j('RUNTIME') || {}, isToday = t.day === today, limit = RUN_LIMIT_MIN[(prop_('ENVIRONMENT') || 'TEST').toUpperCase()] || 90;
  // History tab: rows and the newest version's size
  var sh = historySheet_(), rows = Math.max(0, sh.getLastRow() - 1), lastKb = rows ? Number(sh.getRange(sh.getLastRow(), 4).getValue()) || 0 : 0;
  // Dancer calendar links: how many, and how many a phone checked in the last 7 days
  var links = { total: 0, active: 0, week: 0 };
  try {
    var lv = linksSheet_().getDataRange().getValues(), wk = Date.now() - 7 * 864e5;
    lv.slice(1).forEach(function (r) { if (!r[0]) return; links.total++; if (r[5] !== false && String(r[5]).toLowerCase() !== 'no') links.active++; var d = r[3] instanceof Date ? r[3].getTime() : Date.parse(r[3]); if (d && d >= wk) links.week++; });
  } catch (e) { links.error = String(e && e.message || e); }
  // GitHub's scheduled jobs (class sync, studio calendar, printable PDF): the newest run of each
  var gh = { runs: [] };
  try {
    var c = gh_(), url = 'https://api.github.com/repos/' + c.repo + '/actions/runs?per_page=40&branch=' + encodeURIComponent(c.branch);
    var r = UrlFetchApp.fetch(url, { headers: c.headers, muteHttpExceptions: true });
    if (r.getResponseCode() !== 200) r = UrlFetchApp.fetch(url, { headers: { Accept: 'application/vnd.github+json' }, muteHttpExceptions: true });   // public repo: no key needed to read
    if (r.getResponseCode() === 200) {
      var seen = {};
      (JSON.parse(r.getContentText()).workflow_runs || []).forEach(function (w) { if (seen[w.name]) return; seen[w.name] = 1;
        gh.runs.push({ name: w.name, at: w.run_started_at || w.created_at, ms: Date.parse(w.updated_at) - Date.parse(w.run_started_at || w.created_at), status: w.status, result: w.conclusion || '', url: w.html_url }); });
    } else gh.error = 'GitHub said ' + r.getResponseCode();
  } catch (e) { gh.error = String(e && e.message || e); }
  return {
    ok: true, env: prop_('ENVIRONMENT') || 'TEST',
    runs: j('LAST_RUNS') || {}, triggers: triggerCounts_(),
    runtime: { today: isToday ? t.ms || 0 : 0, yesterday: isToday ? t.prevMs || 0 : t.ms || 0, limitMin: limit, warnMin: Math.round(limit * 2 / 3) },
    publish: j('LAST_PUBLISH'), health: j('HEALTH_STATE'), keyExpires: prop_('GITHUB_TOKEN_EXPIRES') || '', r2: j('R2_USAGE'),
    history: { rows: rows, lastKb: lastKb, maxKb: Math.round(MAX_BYTES / 1024) }, links: links, github: gh
  };
}

// ---------------------------------------------------------------- Publish writes back to the sheets
// The admin is where Brittany edits, so Publish keeps her two Google Sheets matching it (Publish wins a clash):
//  - Studio calendar sheet, Events tab: every date, rewritten from the admin when the admin's dates changed since the last
//    Publish. The rows it replaces are first copied to a gray "Backup (don’t edit)" tab (it warns before anyone types in it). Locked or Company-only dates keep their
//    private details out of the sheet (title and date only), the same rule as the sheet's own instructions.
//  - Company sheet: a competition added in the admin gets a row on the Competitions tab and its own schedule tab (copied
//    from an existing one); a renamed one gets its name updated. A deleted one is left alone (its tab may hold a schedule).
var CAL_HEAD = ['What', 'Start', 'End', 'Time', 'Where (short)', 'Address', 'Type', 'Who sees details', 'Summary (one or two sentences)', 'Details', 'Button 1', 'Button 1 link', 'Button 2', 'Button 2 link'];
function sheetIdOf_(u) { var m = /\/d\/([a-zA-Z0-9_-]{20,})/.exec(String(u || '')); return m ? m[1] : ''; }
// Dates are read and written in the sheet's own time zone (File → Settings), not the admin's. Writing midnight Central into a
// Pacific sheet showed every date a day early.
function isoOf_(v, tz) { if (Object.prototype.toString.call(v) === '[object Date]') return Utilities.formatDate(v, tz || 'America/Chicago', 'yyyy-MM-dd'); var m = /(\d{4})-(\d{2})-(\d{2})/.exec(String(v || '')); return m ? m[0] : ''; }
function dateOf_(iso, tz) { if (!iso) return ''; return Utilities.parseDate(String(iso).slice(0, 10), tz || 'America/Chicago', 'yyyy-MM-dd'); }
function calRow_(e, tz) {
  var lock = !!e.lock || !!e.hidden, body = lock ? '' : String(e.iBody || ''), links = [], paras = [];
  body.split(/\n\s*\n/).forEach(function (p) { var m = /^\[([^\]]+)\]\(([^)]*)\)$/.exec(p.trim()); if (m && links.length < 2) links.push([m[1], m[2]]); else if (p.trim()) paras.push(p.trim()); });
  var row = {};
  row.what = String(e.title || ''); row.start = dateOf_(e.start, tz); row.end = dateOf_(e.end, tz);
  row.time = lock ? '' : String(e.iWhen || ''); row.where = String(e.where || ''); row.address = lock ? '' : String(e.iWhere || '');
  row.type = String(e.type || 'Event'); row.who = e.hidden ? 'Company Central only' : e.lock ? 'Company details locked' : 'Public';
  row.summary = paras.length > 1 ? paras[0] : ''; row.details = paras.length > 1 ? paras.slice(1).join('\n\n') : (paras[0] || '');
  row.b1 = links[0] ? links[0][0] : ''; row.b1l = links[0] ? links[0][1] : ''; row.b2 = links[1] ? links[1][0] : ''; row.b2l = links[1] ? links[1][1] : '';
  return row;
}
// Which row key goes in which column, matched by header the same way the admin reads the sheet
function calCol_(h) {
  h = String(h || '').trim().toLowerCase();
  if (h === 'button 1 link') return 'b1l'; if (h === 'button 2 link') return 'b2l'; if (h === 'button 1') return 'b1'; if (h === 'button 2') return 'b2';
  var K = [['what', 'what'], ['start', 'start'], ['end', 'end'], ['time', 'time'], ['where', 'where'], ['address', 'address'], ['type', 'type'], ['who', 'who'], ['summary', 'summary'], ['details', 'details']];
  for (var i = 0; i < K.length; i++) if (h.indexOf(K[i][0]) === 0) return K[i][1];
  return '';
}
function syncCalSheet_(full) {
  var id = sheetIdOf_(full.calSheet); if (!id) return '';
  var ss = SpreadsheetApp.openById(id), sh = ss.getSheetByName('Events') || ss.getSheets()[0], tz = ss.getSpreadsheetTimeZone() || 'America/Chicago';
  var data = sh.getDataRange().getValues(), hi = -1;
  for (var i = 0; i < Math.min(10, data.length); i++) if (data[i].some(function (x) { return String(x).trim().toLowerCase() === 'what'; })) { hi = i; break; }
  if (hi < 0) return 'Studio calendar sheet: couldn’t find its header row (the one starting with “What”), so it wasn’t updated.';
  var H = data[hi].map(calCol_), width = data[hi].length;
  var old = data.slice(hi + 1).filter(function (r) { return String(r[H.indexOf('what')] || '').trim(); });
  var examples = old.filter(function (r) { return /^example:/i.test(String(r[H.indexOf('what')]).trim()); });
  var cal = (full.calendar || []).filter(function (e) { return e && e.title && e.start; }).slice().sort(function (a, b) { return a.start < b.start ? -1 : a.start > b.start ? 1 : String(a.title).localeCompare(String(b.title)); });
  var rows = examples.concat(cal.map(function (e) { var o = calRow_(e, tz); return H.map(function (k) { return k ? o[k] : ''; }); }));
  var key = function (r) { return String(r[H.indexOf('what')] || '').trim().toLowerCase() + '|' + isoOf_(r[H.indexOf('start')], tz); };
  var newKeys = {}; rows.forEach(function (r) { newKeys[key(r)] = 1; });
  var gone = old.filter(function (r) { return !/^example:/i.test(String(r[H.indexOf('what')]).trim()) && !newKeys[key(r)]; }).map(function (r) { return String(r[H.indexOf('what')]).trim() + ' (' + isoOf_(r[H.indexOf('start')], tz) + ')'; });
  // A copy of what was there, so nothing replaced is lost
  // Gray, last, and "Are you sure?" before typing, so nobody edits it by mistake (Publish rewrites it every time)
  var BK = 'Backup (don’t edit)', bk = ss.getSheetByName(BK) || ss.getSheetByName('Events backup') || ss.insertSheet(BK, ss.getSheets().length);
  try { if (bk.getName() !== BK) bk.setName(BK); bk.setTabColor('#9E9E9E');
    if (!bk.getProtections(SpreadsheetApp.ProtectionType.SHEET).length) bk.protect().setDescription('Publish rewrites this tab. Edit the Events tab instead.').setWarningOnly(true); } catch (e) {}
  bk.clearContents(); bk.getRange(1, 1).setValue('The Events tab as it was before the admin’s Publish on ' + Utilities.formatDate(new Date(), 'America/Chicago', 'MMM d, yyyy h:mm a') + '. Copy rows back from here if something was replaced by mistake.');
  if (data.length) bk.getRange(2, 1, data.length, width).setValues(data);
  var last = sh.getLastRow();
  if (last > hi + 1) sh.getRange(hi + 2, 1, last - hi - 1, width).clearContent();
  if (rows.length) sh.getRange(hi + 2, 1, rows.length, width).setValues(rows);
  return 'Studio calendar sheet: ' + cal.length + ' dates written.' + (gone.length ? ' Replaced or removed there (a copy is on its “Backup (don’t edit)” tab): ' + gone.slice(0, 8).join(', ') + (gone.length > 8 ? ' and ' + (gone.length - 8) + ' more' : '') + '.' : '');
}
function compName_(title) { return String(title || '').replace(/^Competition:\s*/i, '').replace(/\s*\(.*\)\s*$/, '').trim(); }
function normName_(t) { return String(t || '').toLowerCase().replace(/&/g, 'and').replace(/[^a-z0-9]/g, ''); }
function syncCompanySheet_(full) {
  var ce = full.coEdit || {}, id = sheetIdOf_(ce.sheet || ce.compSheet); if (!id) return '';
  var ss = SpreadsheetApp.openById(id), ct = ss.getSheetByName('Competitions'); if (!ct) return 'Company sheet: no Competitions tab, so new competitions weren’t added.';
  var data = ct.getDataRange().getValues(), hi = -1;
  for (var i = 0; i < Math.min(10, data.length); i++) if (data[i].some(function (x) { return /^tab/i.test(String(x).trim()); })) { hi = i; break; }
  if (hi < 0) return 'Company sheet: couldn’t find the Competitions tab’s header row, so new competitions weren’t added.';
  var tabCol = data[hi].findIndex(function (x) { return /^tab/i.test(String(x).trim()); }), nameCol = data[hi].findIndex(function (x) { return /^competition/i.test(String(x).trim()); }), stCol = data[hi].findIndex(function (x) { return /^status/i.test(String(x).trim()); });
  var rows = data.slice(hi + 1), wb = ce.wbRows || {}, added = [], renamed = [], filled = [];
  // Status, lipstick, notes and links set in the admin go on the competition's row (Publish wins; only changed cells written)
  var HD = data[hi].map(function (x) { return String(x).trim().toLowerCase(); });
  var colOf = function (p) { return HD.findIndex(function (h) { return h.indexOf(p) === 0; }); };
  var linkOf = function (c, p) { return ((c.links || []).filter(function (l) { return String(l.label || '').toLowerCase().indexOf(p) === 0; })[0] || {}).url || ''; };
  var FIELDS = [['status', function (c) { return /final/i.test(c.status || '') ? 'Final' : 'Preliminary'; }], ['lipstick', function (c) { return c.lipstick || ''; }],
    ['notes', function (c) { return (c.notes || []).join('\n'); }], ['prop', function (c) { return linkOf(c, 'prop'); }], ['rules', function (c) { return linkOf(c, 'competition rules'); }],
    ['livestream', function (c) { return linkOf(c, 'livestream'); }], ['hair', function (c) { return linkOf(c, 'hair'); }], ['makeup', function (c) { return linkOf(c, 'makeup'); }]];
  var fill = function (sheetRow, row, e, name) {
    var c = (ce.comps || []).filter(function (x) { return x && ((x.calId || x.id) === e.id || normName_(x.name) === normName_(name)); })[0]; if (!c) return;
    var changed = false;
    FIELDS.forEach(function (f) { var k = colOf(f[0]); if (k < 0) return; var v = f[1](c); if (String(row[k] == null ? '' : row[k]).trim() === String(v).trim()) return; ct.getRange(sheetRow, k + 1).setValue(v); row[k] = v; changed = true; });
    if (changed) filled.push(name);
  };
  (full.calendar || []).filter(function (e) { return e && /^Competition:/i.test(e.title || ''); }).forEach(function (e) {
    var name = compName_(e.title), mapped = wb[e.id];
    var at = rows.findIndex(function (r) { return (mapped && String(r[tabCol]).trim() === mapped) || normName_(r[nameCol]) === normName_(name) || normName_(r[tabCol]) === normName_(name); });
    if (at > -1) {
      if (nameCol > -1 && mapped && String(rows[at][tabCol]).trim() === mapped && String(rows[at][nameCol]).trim() !== name) { ct.getRange(hi + 2 + at, nameCol + 1).setValue(name); renamed.push(name); rows[at][nameCol] = name; }
      fill(hi + 2 + at, rows[at], e, name);
      return;
    }
    // New: a short, unique tab name (initials for long names, like HOF for Hall of Fame)
    var words = name.split(/\s+/).filter(Boolean), base = (words.length > 2 ? words.map(function (w) { return w[0]; }).join('').toUpperCase() : name).replace(/[\[\]\*\?\/\\:]/g, '').slice(0, 24) || 'Comp', tab = base, n = 2;
    while (ss.getSheetByName(tab)) tab = base + ' ' + (n++);
    var row = []; for (var k = 0; k < data[hi].length; k++) row.push(''); row[tabCol] = tab; if (nameCol > -1) row[nameCol] = name; if (stCol > -1) row[stCol] = 'Preliminary';
    ct.getRange(hi + 2 + rows.length, 1, 1, row.length).setValues([row]); rows.push(row); fill(hi + 1 + rows.length, row, e, name);
    // Its schedule tab: a copy of an existing schedule tab (same headers and look) with the rows cleared
    var model = rows.map(function (r) { return ss.getSheetByName(String(r[tabCol]).trim()); }).filter(function (x) { return x && x.getName() !== tab; })[0];
    var st;
    if (model) { st = model.copyTo(ss).setName(tab); var lr = st.getLastRow(); if (lr > 2) st.getRange(3, 1, lr - 2, st.getMaxColumns()).clearContent(); }
    else { st = ss.insertSheet(tab); st.appendRow(['Paste the schedule here when it comes in. For awards, type AWARDS as the Song. Stage is optional. The last columns are optional: Per-dancer arrival (Ava 7:15 AM, Mia 7:45 AM) when dancers in one dance arrive at different times, and the (this comp) columns to change a costume detail for this competition only.']); st.appendRow(['Day', 'Entry #', 'Song', 'Arrival', 'Est. performance', 'Note', 'Stage', 'Per-dancer arrival', 'Tights (this comp)', 'Hair (this comp)', 'Hairpiece (this comp)', 'Shoes (this comp)', 'Accessories (this comp)', 'Props (this comp)']); st.setFrozenRows(2); }
    st.getRange(1, 1).setValue('Paste the ' + name + ' schedule here when it comes in. For awards, type AWARDS as the Song. Stage is optional.');
    added.push(name + ' (tab “' + tab + '”)');
  });
  var calNames = (full.calendar || []).filter(function (e) { return e && /^Competition:/i.test(e.title || ''); }).map(function (e) { return normName_(compName_(e.title)); });
  var orphan = rows.filter(function (r) { return String(r[tabCol]).trim() && calNames.indexOf(normName_(r[nameCol])) < 0 && calNames.indexOf(normName_(r[tabCol])) < 0; }).map(function (r) { return String(r[nameCol] || r[tabCol]).trim(); });
  var out = [];
  if (added.length) out.push('Company sheet: added ' + added.join(', ') + '. Paste each schedule into its tab when it comes in.');
  if (renamed.length) out.push('Company sheet: renamed ' + renamed.join(', ') + ' on the Competitions tab.');
  filled = filled.filter(function (n) { return added.every(function (a) { return a.indexOf(n + ' (') !== 0; }); });
  if (filled.length) out.push('Company sheet: updated status, lipstick, notes or links for ' + filled.join(', ') + ' on the Competitions tab.');
  if (orphan.length) out.push('Company sheet: ' + orphan.join(', ') + (orphan.length === 1 ? ' is' : ' are') + ' on the Competitions tab but not on the Studio calendar. Left as is; delete the row and tab in the sheet if it’s gone for good.');
  return out.join(' ');
}
// Runs after the website is updated. Only when the admin's dates or competitions changed since the last Publish, so
// edits made in the sheets since then (not checked in yet) aren't overwritten for nothing. Never fails the Publish.
function syncSheets_(full, prev) {
  var J = function (x) { return JSON.stringify(x || null); };
  var calChanged = !prev || J(full.calendar) !== J(prev.calendar) || J(full.calSheet) !== J(prev.calSheet);
  var cf = function (x) { return ((x && x.coEdit && x.coEdit.comps) || []).map(function (c) { return [c.calId || c.id, c.status, c.lipstick, c.notes, c.links]; }); };
  var compsChanged = calChanged || !prev || J((full.coEdit || {}).sheet) !== J((prev.coEdit || {}).sheet) || J(cf(full)) !== J(cf(prev));
  var notes = [];
  if (calChanged) { try { var a = syncCalSheet_(full); if (a) notes.push(a); } catch (e) { notes.push('Studio calendar sheet: couldn’t update it (' + (e && e.message || e) + '). The website is updated; the sheet isn’t.'); } }
  if (compsChanged) { try { var b = syncCompanySheet_(full); if (b) notes.push(b); } catch (e) { notes.push('Company sheet: couldn’t update it (' + (e && e.message || e) + '). The website is updated; the sheet isn’t.'); } }
  return notes;
}

function lastVersion_() {
  var sh = historySheet_();
  var row = sh.getLastRow();
  if (row < 2) return null;
  var width = Math.max(DATA_COL, sh.getLastColumn());
  var r = sh.getRange(row, 1, 1, width).getValues()[0];
  var text = r.slice(DATA_COL - 1).join('');
  var content = null;
  try { content = JSON.parse(text); } catch (err) { throw new Error('The last saved version (row ' + row + ') couldn’t be read.'); }
  var at = r[1] instanceof Date ? r[1].toISOString() : String(r[1]);
  return { version: Number(r[0]) || 0, at: at, by: String(r[2]), content: content };
}

function changedSections_(a, b) {
  var out = [];
  Object.keys(KEYS).forEach(function (k) {
    if (JSON.stringify(a ? a[k] : undefined) !== JSON.stringify(b[k]) && SECTION_NAMES[k]) out.push(SECTION_NAMES[k]);
  });
  return out;
}

// ---------------------------------------------------------------- public and private parts

// What goes into content.json. Never trusts the page to have left the private parts out.
function publicPart_(full, version, at, feed, cal) {
  var pub = { _published: { version: version, at: at.toISOString() } };
  if (feed) pub._published.feed = feed;
  if (cal) pub._published.cal = cal;     // the dancer calendar relay that subscription links use (Apple Calendar can't use Apps Script directly)   // where Company Central asks for dancer calendar links
  PUBLIC_KEYS.forEach(function (k) { if (k in full) pub[k] = full[k]; });
  // "Only on Company Central" dates leave content.json entirely; they're in the Company bundle (hiddenCal)
  if (pub.calendar) pub.calendar = pub.calendar.filter(function (e) { return !(e && e.hidden); }).map(function (e) {
    if (!e || !e.lock) return e;
    var o = {}; Object.keys(e).forEach(function (k) { if (['iWhen', 'iWhere', 'iBody', 'info'].indexOf(k) < 0) o[k] = e[k]; });
    return o;
  });
  if (pub.rc) pub.rc = pub.rc.map(function (r) {
    if (!r || !String(r.more || '').trim()) return r;
    var o = {}; Object.keys(r).forEach(function (k) { o[k] = r[k]; });
    o.more = ''; o.lockMore = true;
    return o;
  });
  return pub;
}

// A fingerprint of what each encrypted file holds, to tell whether it needs re-encrypting.
function privateKey_(which, c) {
  c = c || {};
  var t = function (x) { return String(x || '').trim(); };
  if (which === 'company') return JSON.stringify([c.coEdit || null, (c.calendar || []).filter(function (e) { return e && e.lock; })
    .map(function (e) { return [e.id, t(e.iWhen), t(e.iWhere), t(e.iBody)]; }).filter(function (x) { return x[1] || x[2] || x[3]; }),
    (c.calendar || []).filter(function (e) { return e && e.hidden; }).map(hiddenEvent_)]);
  return JSON.stringify((c.rc || []).filter(function (r) { return r && t(r.more); }).map(function (r) { return [t(r.t), t(r.more)]; }));
}

// A Company Central-only date as it goes in the Company bundle (details stay in bundle.locked)
function hiddenEvent_(e) {
  var o = {}; Object.keys(e).forEach(function (k) { if (['iWhen', 'iWhere', 'iBody', 'info'].indexOf(k) < 0) o[k] = e[k]; });
  return o;
}

// An encrypted file as the site reads it: {v, it, s, i, c} (PBKDF2-SHA256 + AES-GCM, all base64). Anything else is refused.
function sealed_(x) {
  if (!x || typeof x !== 'object' || x.v !== 1) return null;
  var b64 = /^[A-Za-z0-9+\/]+={0,2}$/;
  if (typeof x.it !== 'number' || x.it < 100000 || x.it > 5000000 || x.it % 1) return null;
  if (typeof x.s !== 'string' || !b64.test(x.s) || x.s.length < 16 || x.s.length > 64) return null;
  if (typeof x.i !== 'string' || !b64.test(x.i) || x.i.length !== 16) return null;
  if (typeof x.c !== 'string' || !b64.test(x.c) || x.c.length < 24 || x.c.length > MAX_ENC_BYTES) return null;
  return { v: 1, it: x.it, s: x.s, i: x.i, c: x.c };
}

// ---------------------------------------------------------------- photos

// Finds photos (data: links) in the public parts, checks each really is a JPEG, PNG or WebP of a sensible size,
// and swaps it for its file path. Returns { content, files: {path: base64}, errors }.
function takePhotos_(c) {
  var files = {}, errors = [], total = 0, out = {};
  var take = function (v, path) {
    if (typeof v === 'string') {
      var m = PHOTO_RE.exec(v);
      if (!m) return v;
      var bytes;
      try { bytes = Utilities.base64Decode(m[2]); } catch (e) { errors.push(label_(path) + ': that photo couldn’t be read. Choose it again.'); return v; }
      var type = photoType_(bytes);
      if (!type) { errors.push(label_(path) + ': that isn’t a JPEG, PNG or WebP photo. Choose it again.'); return v; }
      if (bytes.length > MAX_PHOTO_BYTES) { errors.push(label_(path) + ': that photo is too big (' + Math.round(bytes.length / 1024) + ' KB). Choose it again so the admin can shrink it.'); return v; }
      var hex = Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, bytes).map(function (b) { return ('0' + (b & 255).toString(16)).slice(-2); }).join('');
      var p = PHOTO_DIR + hex.slice(0, 24) + '.' + type;
      if (!files[p]) { total += bytes.length; files[p] = m[2]; }
      return p;
    }
    if (Array.isArray(v)) return v.map(function (x, i) { return take(x, path + '[' + i + ']'); });
    if (v && typeof v === 'object') { var o = {}; Object.keys(v).forEach(function (k) { o[k] = take(v[k], path ? path + '.' + k : k); }); return o; }
    return v;
  };
  Object.keys(c).forEach(function (k) { out[k] = PUBLIC_KEYS.indexOf(k) > -1 ? take(c[k], k) : c[k]; });
  if (total > MAX_NEW_PHOTO_BYTES) errors.push('That’s a lot of new photos at once (' + Math.round(total / 1048576) + ' MB). Publish some, then the rest.');
  return { content: out, files: files, errors: errors };
}

// What the file really is, from its first bytes (never trust the label).
function photoType_(b) {
  var u = function (i) { return b[i] & 255; };
  if (b.length > 3 && u(0) === 0xFF && u(1) === 0xD8 && u(2) === 0xFF) return 'jpg';
  if (b.length > 8 && u(0) === 0x89 && u(1) === 0x50 && u(2) === 0x4E && u(3) === 0x47) return 'png';
  if (b.length > 12 && u(0) === 0x52 && u(1) === 0x49 && u(2) === 0x46 && u(3) === 0x46 && u(8) === 0x57 && u(9) === 0x45 && u(10) === 0x42 && u(11) === 0x50) return 'webp';
  return '';
}

// ---------------------------------------------------------------- server-side checks (never trust the page)

function validate_(c) {
  var errors = [];
  if (!c || typeof c !== 'object' || Array.isArray(c)) return { errors: ['Nothing to publish.'], content: null };
  var out = {};
  Object.keys(KEYS).forEach(function (k) {
    if (!(k in c)) return;
    var v = c[k], t = KEYS[k];
    var ok = t === 'array' ? Array.isArray(v) : t === 'objectOrNull' ? (v === null || (typeof v === 'object' && !Array.isArray(v)))
      : t === 'object' ? (v && typeof v === 'object' && !Array.isArray(v)) : typeof v === t;
    if (!ok) { errors.push((SECTION_NAMES[k] || k) + ': not in the expected format.'); return; }
    out[k] = v;
  });
  // Every string, anywhere: length limit and no script links.
  walk_(out, '', 0, errors);
  (out.calendar || []).forEach(function (e, i) {
    var name = '“' + String(e && e.title || 'Date ' + (i + 1)) + '”';
    if (!e || typeof e !== 'object') { errors.push('Studio calendar: item ' + (i + 1) + ' is empty.'); return; }
    if (e.start && !/^\d{4}-\d{2}-\d{2}$/.test(e.start)) errors.push('Studio calendar ' + name + ': the start date isn’t a date.');
    if (e.end && !/^\d{4}-\d{2}-\d{2}$/.test(e.end)) errors.push('Studio calendar ' + name + ': the end date isn’t a date.');
    if (e.start && e.end && e.end < e.start) errors.push('Studio calendar ' + name + ': ends before it starts.');
  });
  (out.nav || []).forEach(function (n) { if (!n || NAV_IDS.indexOf(n.id) < 0) errors.push('Menu: an item isn’t one of the site’s pages.'); });
  (out.staff || []).forEach(function (s, i) { if (!s || !String(s.name || '').trim()) errors.push('Instructors & staff: person ' + (i + 1) + ' needs a name.'); });
  return { errors: errors, content: out };
}

function walk_(v, path, depth, errors) {
  if (errors.length > 30) return;
  if (depth > 12) { errors.push(path + ': nested too deeply.'); return; }
  if (typeof v === 'string') {
    var isPhoto = PHOTO_RE.test(v) && PUBLIC_KEYS.indexOf(String(path).split(/[.[]/)[0]) > -1;
    if (v.length > 30000 && !isPhoto) errors.push(label_(path) + ': text is too long (' + v.length + ' characters).');
    var s = v.replace(/[\s\u0000-\u001f]+/g, '').toLowerCase();
    if (/^(javascript|vbscript):/.test(s) || (/^data:/.test(s) && !/^data:image\/(png|jpe?g|webp|gif);/.test(s))) errors.push(label_(path) + ': that link type isn’t allowed.');
    return;
  }
  if (v === null || typeof v === 'number' || typeof v === 'boolean') return;
  if (Array.isArray(v)) {
    if (v.length > 3000) { errors.push(label_(path) + ': too many items.'); return; }
    v.forEach(function (x, i) { walk_(x, path + '[' + i + ']', depth + 1, errors); });
    return;
  }
  if (typeof v === 'object') { Object.keys(v).forEach(function (k) { walk_(v[k], path ? path + '.' + k : k, depth + 1, errors); }); return; }
  errors.push(label_(path) + ': unexpected value.');
}
function label_(path) { var top = String(path).split(/[.[]/)[0]; return (SECTION_NAMES[top] || top) + (path !== top ? ' (' + path + ')' : ''); }

// ---------------------------------------------------------------- GitHub

// ---------------------------------------------------------------- Refresh from Studio Pro now

// The admin fetches the class schedule from Studio Pro in the browser (scripts/studiopro.js, same as the nightly bot)
// and sends it here; this checks it and saves classes.json in the site, so the website updates in about a minute.
var CLASS_FIELDS = { key: 'string', season: 'string', name: 'string', note: 'string', day: 'string', time: 'string', start: 'number',
  end: 'number', mins: 'number', studio: 'string', location: 'string', lo: 'number', hi: 'number' };
function saveClasses_(req) {
  var list = req.classes;
  if (!Array.isArray(list) || list.length > 500) return { ok: false, error: 'That class list didn’t come through right. Try Refresh again.' };
  var clean = [], bad = 0;
  list.forEach(function (c) {
    if (!c || typeof c !== 'object' || typeof c.key !== 'string' || typeof c.name !== 'string') { bad++; return; }
    var o = {};
    Object.keys(CLASS_FIELDS).forEach(function (k) {
      var v = c[k], t = CLASS_FIELDS[k];
      if (t === 'string') o[k] = String(v == null ? '' : v).slice(0, 200);
      else o[k] = typeof v === 'number' && isFinite(v) ? v : (v == null ? null : Number(v) || 0);
    });
    clean.push(o);
  });
  if (bad) return { ok: false, error: bad + ' classes came back in an unexpected shape. Nothing was changed.' };
  var cur = null;
  try { cur = ghGetJson_('classes.json'); } catch (err) { console.error('classes.json', err); }
  var had = cur && Array.isArray(cur.classes) ? cur.classes.length : 0;
  // Same safety net as the nightly bot: a near-empty answer means Studio Pro hiccuped, not that every class was cancelled
  if (clean.length < Math.max(5, Math.floor(had / 2))) return { ok: false, error: 'Only ' + clean.length + ' classes came back from Studio Pro (the site has ' + had + '). Kept the current schedule; try again in a few minutes.' };
  if (cur && JSON.stringify(cur.classes) === JSON.stringify(clean)) return { ok: true, unchanged: true, count: clean.length };
  var text = JSON.stringify({ updated: new Date().toISOString(), source: 'Studio Pro live schedule', classes: clean }, null, 1) + '\n';
  var r = ghCommit_({ 'classes.json': text }, 'Class schedule refreshed from Studio Pro (admin)');
  return { ok: true, count: clean.length, url: r.url };
}
// A JSON file from the site's repo (the Contents API, up to 1 MB)
function ghGetJson_(path) {
  var c = gh_();
  var r = UrlFetchApp.fetch('https://api.github.com/repos/' + c.repo + '/contents/' + path + '?ref=' + encodeURIComponent(c.branch), { headers: c.headers, muteHttpExceptions: true });
  noteKeyExpiry_(r);
  if (r.getResponseCode() === 404) return null;
  if (r.getResponseCode() === 401) throw new Error(KEY_EXPIRED);
  if (r.getResponseCode() !== 200) throw new Error('GitHub said ' + r.getResponseCode() + ' reading ' + path);
  var j = JSON.parse(r.getContentText());
  return JSON.parse(Utilities.newBlob(Utilities.base64Decode(String(j.content).replace(/\s/g, ''))).getDataAsString('UTF-8'));
}

function gh_() {
  var token = prop_('GITHUB_TOKEN'), repo = prop_('GITHUB_REPO');
  if (!token || !/^[\w.-]+\/[\w.-]+$/.test(repo)) throw new Error('GITHUB_TOKEN and GITHUB_REPO aren’t set up in Script Properties');
  return { repo: repo, branch: prop_('GITHUB_BRANCH') || 'main',
    headers: { Authorization: 'Bearer ' + token, Accept: 'application/vnd.github+json', 'X-GitHub-Api-Version': '2022-11-28' } };
}

// Writes several files in one commit (Git Data API), so the site never sees content.json without its matching
// locked files. If the branch moved in between (e.g. the nightly schedule bot), it starts again from the new tip.
function ghCommit_(files, message) {
  var c = gh_();
  var api = 'https://api.github.com/repos/' + c.repo + '/git/';
  var call = function (method, path, body) {
    var o = { method: method, headers: c.headers, muteHttpExceptions: true };
    if (body) { o.contentType = 'application/json'; o.payload = JSON.stringify(body); }
    var r = UrlFetchApp.fetch(api + path, o);
    noteKeyExpiry_(r);
    return { code: r.getResponseCode(), j: JSON.parse(r.getContentText() || '{}') };
  };
  var fail = function (r, what) { return new Error(r.code === 401 ? KEY_EXPIRED : 'GitHub said ' + r.code + ' when ' + what + (r.j && r.j.message ? ': ' + r.j.message : '')); };
  var tree = Object.keys(files).map(function (p) {
    var f = files[p];
    if (typeof f === 'string') return { path: p, mode: '100644', type: 'blob', content: f };
    var b = call('post', 'blobs', { content: f.base64, encoding: 'base64' });
    if (b.code !== 201) throw fail(b, 'saving the photo ' + p);
    return { path: p, mode: '100644', type: 'blob', sha: b.j.sha };
  });
  for (var attempt = 0; attempt < 3; attempt++) {
    var ref = call('get', 'ref/heads/' + encodeURIComponent(c.branch));
    if (ref.code !== 200) throw fail(ref, 'reading the branch');
    var head = ref.j.object.sha;
    var hc = call('get', 'commits/' + head);
    if (hc.code !== 200) throw fail(hc, 'reading the latest commit');
    var t = call('post', 'trees', { base_tree: hc.j.tree.sha, tree: tree });
    if (t.code !== 201) throw fail(t, 'saving the files');
    var cm = call('post', 'commits', { message: message, tree: t.j.sha, parents: [head] });
    if (cm.code !== 201) throw fail(cm, 'making the commit');
    var up = call('patch', 'refs/heads/' + encodeURIComponent(c.branch), { sha: cm.j.sha, force: false });
    if (up.code === 200) return { url: cm.j.html_url, sha: cm.j.sha };
    if (up.code !== 422 && up.code !== 409) throw fail(up, 'updating the branch');
  }
  throw new Error('GitHub kept reporting a conflict');
}

// ---------------------------------------------------------------- replies

function json_(o) { return ContentService.createTextOutput(JSON.stringify(o)).setMimeType(ContentService.MimeType.JSON); }
function text_(s) { return ContentService.createTextOutput(s).setMimeType(ContentService.MimeType.TEXT); }

var SIGNIN_HTML = '<!doctype html><html><head><base target="_top"><meta charset="utf-8">'
  + '<style>body{margin:0;font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,sans-serif;background:#F5F6F5;color:#111}'
  + '.c{max-width:420px;margin:12vh auto;padding:28px 24px;background:#fff;border:1px solid #E2E4E3;border-top:4px solid #00ADB5}'
  + 'h1{font-size:22px;margin:0 0 8px}p{color:#5C6360;line-height:1.5;margin:0 0 20px}'
  + 'a.b{display:flex;align-items:center;justify-content:center;min-height:48px;background:#00ADB5;color:#000;font-weight:700;'
  + 'letter-spacing:.12em;text-transform:uppercase;font-size:13px;text-decoration:none}a.b:focus-visible{outline:3px solid #111;outline-offset:2px}'
  + '.t{display:inline-block;background:#FFE08A;padding:2px 8px;font-size:12px;font-weight:700;margin-bottom:12px}</style></head><body>'
  + '<div class="c"><? if (env !== "LIVE") { ?><span class="t">TEST</span><? } ?><h1>You’re signed in</h1>'
  + '<p>Signed in as <b><?= email ?></b>. This keeps you signed in on this device for 12 hours.</p>'
  + '<a class="b" href="<?= href ?>">Continue to the admin</a></div></body></html>';
