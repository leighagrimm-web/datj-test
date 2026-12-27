// Run with:  node scripts/lineup.test.js
// Made-up studios, songs and dancers only: nothing here is a real family's information.
const assert = require('assert');
const L = require('./lineup.js');

const entry = (n, time, title, type, studio, who, extra) => '<li class="entry" id="e' + n + '"><div class="entry-lead"><a class="entry-no" href="#e' + n + '"><span class="hash" aria-hidden="true">#</span>' + n + '</a><p class="entry-time">' + time + '</p></div>'
  + '<div class="entry-main"><p class="entry-title">' + title + '</p><p class="entry-meta"><span>Junior</span><span class="sep">&bull;</span><span>' + type + '</span><span class="sep">&bull;</span><span>National</span><span class="sep">&bull;</span><span class="genre">Jazz</span><span class="sep">&bull;</span><span class="age">Age 10</span></p></div>'
  + '<div class="entry-who"><p class="entry-studio">' + studio + '</p><span class="who-sep">&middot;</span>' + (who.length > 1 ? '<p class="entry-count">' + who.length + ' dancers</p></div><div class="entry-crew"><p class="crew-names">' + who.map(w => '<span>' + w + '</span>').join(', ') + '</p></div>' : '<p class="entry-dancer">' + who[0] + '</p></div>') + '</li>';
const page = (stageName, body) => '<title>Testville Schedule &#xB7; May 1 - 3, 2030 | Test Dance</title><p class="comp-date">May 1 - 3, 2030</p>'
  + '<select id="sched-stage"><option value="1"' + (stageName === 'Stage 1' ? ' selected' : '') + '>Stage 1</option><option value="2"' + (stageName === 'Stage 2' ? ' selected' : '') + '>Stage 2</option></select>' + body;
const day = (name, date, inner) => '<section class="sched-day"><div class="day-head"><h2><span class="day-name">' + name + ',</span> <span class="day-date">' + date + '</span></h2></div>' + inner + '</section>';
const sess = (entries, after) => '<div class="sess"><ol class="entries">' + entries.join('') + '</ol>' + (after ? '<p class="sess-award hd-container">Awards after #' + after + '</p>' : '') + '</div>';

const STUDIO = 'Dance &amp; All That Jazz';
const p1 = page('Stage 1', day('Friday', 'May 1', sess([
  entry(1, '12:00 PM', 'Fireflies', 'Solo', 'Other Studio', ['Pat Jones']),
  entry(2, '12:03 PM', 'Fireflies', 'Solo', STUDIO, ['Ava Stone']),                         // same song, other studio's dancer is #1
  entry(3, '12:06 PM', 'Duet Song', 'Duet/Trio', STUDIO, ['Isabelle Frost', 'Milana Park']),
], 3) + sess([entry(4, '12:44 PM', 'Big Group', 'Large Group', STUDIO, ['Abby Marsh', 'Bella Moon', 'Zuzanna West'])])));
const p2 = page('Stage 2', day('Friday', 'May 1', sess([entry(5, '01:00 PM', 'Late Solo', 'Solo', STUDIO, ['Cara Lane'])], 5)));

const w1 = L.parseWebPage(p1), w2 = L.parseWebPage(p2);
assert.strictEqual(w1.year, 2030); assert.strictEqual(w1.entries.length, 4); assert.strictEqual(w1.stages.length, 2);
assert.deepStrictEqual(w1.entries[2].dancers, ['Isabelle Frost', 'Milana Park']);
assert.strictEqual(w1.entries[0].day, '2030-05-01'); assert.strictEqual(w1.entries[0].stage, 'Stage 1'); assert.strictEqual(w2.entries[0].stage, 'Stage 2');
assert.strictEqual(w1.entries[0].time, '12:00 PM'); assert.deepStrictEqual(w1.awards, [{ day: '2030-05-01', stage: 'Stage 1', after: 3 }]);
const lineup = L.combine([w1, w2]); assert.strictEqual(lineup.entries.length, 5);

// the studio's own: the song title alone can't tell (two "Fireflies"), the studio can
const mine = L.studioEntries(lineup.entries, ['Dance and All That Jazz']);
assert.deepStrictEqual(mine.map(e => e.n), [2, 3, 4, 5]);

// against the sheet: nicknames, last initials, groups, a song that isn't on the sheet
const sheet = {
  routines: [{ song: 'FIREFLIES', dancers: 'Ava' }, { song: 'Duet Song', dancers: 'Izzy F, Mila' }, { song: 'Big Group', dancers: 'Jazz Group' }, { song: 'Not In This Comp', dancers: 'Zed' }],
  groups: { 'Jazz Group': ['Abby', 'Bella M', 'Zuzu', 'Extra Dancer'] },
  nicks: [{ name: 'Milana', also: 'Mila' }, { name: 'Isabelle F', also: 'Izzy F' }, { name: 'Zuzanna', also: 'Zuzu' }],
};
const checked = L.crossCheck(mine, sheet);
assert.strictEqual(checked[0].status, 'ok'); assert.strictEqual(checked[0].routine.song, 'FIREFLIES');
assert.strictEqual(checked[1].status, 'ok');                                   // Izzy F = Isabelle Frost, Mila = Milana
assert.strictEqual(checked[2].status, 'ok'); assert.deepStrictEqual(checked[2].missing, ['Extra Dancer']); // roster dancer not in this number: told, not failed
assert.strictEqual(checked[3].status, 'noroutine');                            // Late Solo isn't on the sheet
assert.deepStrictEqual(L.routinesNotInLineup(checked, sheet), ['Not In This Comp']);
const wrong = L.crossCheck([Object.assign({}, mine[0], { dancers: ['Someone Else'] })], sheet); assert.strictEqual(wrong[0].status, 'dancers');
const initialWrong = L.crossCheck([Object.assign({}, mine[1], { dancers: ['Isabelle Gold', 'Milana Park'] })], sheet); assert.strictEqual(initialWrong[0].status, 'dancers'); // Izzy F ≠ Isabelle G

// the rows for the tab
const made = L.makeRows(checked, lineup);
assert.deepStrictEqual(made[0].row, ['05/01/2030', '2', 'FIREFLIES', '', '12:03 PM', '', '1']);   // Song spelled the way Routines has it
assert.strictEqual(made[3].row[2], 'Late Solo'); assert.strictEqual(made[3].row[6], '2');
const aw = made.filter(m => m.awards); assert.strictEqual(aw.length, 2);             // after #3 and after #5: sessions with one of ours in them
assert.deepStrictEqual(aw[0].row.slice(0, 3), ['05/01/2030', '3', 'AWARDS']); assert.strictEqual(aw[0].row[4], '12:09 PM'); assert.ok(/estimate/.test(aw[0].row[5]));
assert.strictEqual(L.makeRows(checked, lineup, { awards: false }).filter(m => m.awards).length, 0);
// one stage only: the Stage column stays empty, as the sheet says ("Stage is optional")
const one = L.combine([w2]); assert.strictEqual(L.makeRows(L.crossCheck(L.studioEntries(one.entries, ['Dance & All That Jazz']), sheet), one)[0].row[6], '');

// writing into a tab that already has some rows: add, update what moved, leave the rest
const existing = [{ row: 3, day: '05/01/2030', num: '2', song: 'Fireflies', est: '12:03 PM', stage: '1' }, { row: 4, day: 'Fri 5/1', num: '3', song: 'Duet Song', est: '11:50 AM', stage: '1' }];
const plan = L.plan(made, existing);
assert.strictEqual(plan.same.length, 1); assert.strictEqual(plan.change.length, 1); assert.strictEqual(plan.change[0].sheetRow, 4);
assert.deepStrictEqual(plan.change[0].diffs.map(d => d.col), ['Est. performance']);   // "Fri 5/1" is the same day as 05/01/2030? no: it can't be told apart without a year, so it is left alone
assert.strictEqual(plan.add.length, 4);   // #4, #5 and the two awards rows

// a PDF's text: a song called "252", a wrapped dancer list, the heading and awards lines, page footers
const pdf = ['Testville, ST', 'May 1 - 3, 2030', 'Page 1 of 2', '=', 'STAGE 1 - FRIDAY, MAY 1', '7', 'Moon River', STUDIO.replace('&amp;', '&'), 'Junior • Solo • Jazz', 'Age: 9 National', 'Ava Stone',
  '8', '252', 'Other Studio', 'Junior • Duet/Trio • Tap', 'Age: 10 National', 'Pat Jones, Sam Lee', 'AWARDS SCHEDULED AFTER ACT #8', 'Page 2 of 2',
  'STAGE 2 - SATURDAY, MAY 2', '9', '5 More Minutes', 'Other Studio', 'Junior • Small Group • Jazz', 'Age: 11 Rookie', 'Ann Able, Bo Baker, Cy Cook, Di', 'Dunn, Ed Eden'].filter(x => x !== '=');
const pp = L.parsePdfText([pdf.join('\n')]);
assert.strictEqual(pp.entries.length, 3); assert.strictEqual(pp.year, 2030);
assert.deepStrictEqual(pp.entries.map(e => [e.n, e.title, e.day, e.stage]), [[7, 'Moon River', '2030-05-01', 'Stage 1'], [8, '252', '2030-05-01', 'Stage 1'], [9, '5 More Minutes', '2030-05-02', 'Stage 2']]);
assert.deepStrictEqual(pp.entries[2].dancers, ['Ann Able', 'Bo Baker', 'Cy Cook', 'Di Dunn', 'Ed Eden']);   // a wrapped name is put back together
assert.deepStrictEqual(pp.awards, [{ day: '2030-05-01', stage: 'Stage 1', after: 8 }]);
assert.strictEqual(L.studioEntries(pp.entries, ['Dance & All That Jazz']).length, 1);
// the PDF has no times; a page of the same venue adds them by entry number
const merged = L.combine([L.parseWebPage(page('Stage 1', day('Friday', 'May 1', sess([entry(7, '09:15 AM', 'Moon River', 'Solo', STUDIO, ['Ava Stone'])])))), pp]);
assert.strictEqual(merged.entries.find(e => e.n === 7).time, '9:15 AM'); assert.strictEqual(merged.entries.find(e => e.n === 9).dancers.length, 5);

// pdf.js pieces → lines (drawing order; two dances side by side stay apart)
const piece = (str, x, y, w) => ({ str, transform: [10, 0, 0, 10, x, y], width: w, height: 10 });
const lines = L.pageText([piece('1', 20, 700, 6), piece('The ', 60, 700, 20), piece('Truth', 80, 700, 28), piece('2', 300, 700, 6), piece('Other', 340, 700, 30), piece('Barb', 60, 688, 20), piece('s', 80, 688, 4)]);
assert.strictEqual(lines, ['1', 'The Truth', '2', 'Other', 'Barbs'].join('\n'));
console.log('lineup tests passed');
