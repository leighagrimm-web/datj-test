// node scripts/rehearsals.test.js  (made-up names only)
const R = require('./rehearsals.js');
let fails = 0, n = 0; const ok = (c, m) => { n++; if (!c) { fails++; console.log('FAIL', m); } };
const sheet1 = [
  'Roll Sheet: Pat & Quinn Solos', 'Company Rehearsals', 'Teacher: Katie Test', 'Start Date: Jan 09,2027', 'End Date: Apr 03,2027', 'Days: Saturday 1:30 PM-2:00 PM',
  'Name Age/Gender Rec 01/09 01/16 01/23 01/30 02/06 02/13 02/20 02/27 03/06 04/03',
  '1 Pat Example', 'Parent: Pam Example -- Phone #: 5550001111', '11/F', 'Oct 21, 2011 Yes',
  '2 Quinn Sample', 'Parent: Quin Sample -- Phone #: 5550002222', '12/F', 'Nov 7, 2011 Yes', 'Capacity: 2'].join('\n');
const sheet2 = [
  'Roll Sheet: Jazz Large Group', 'Teacher: Kelly Fake', 'Start Date: Dec 12,2026', 'End Date: Jan 16,2027', 'Days: Saturday 8:30 AM-9:30 AM', 'Name\tAge/Gender\tRec',
  '12/12', '12/19', '01/09', '01/16', '1 Rae Placeholder', '10/F'].join('\n');
const blocks = R.parse([sheet1, sheet2]);
ok(blocks.length === 2, 'two classes read');
ok(blocks[0].cls === 'Pat & Quinn Solos' && blocks[0].teacher === 'Katie Test', 'class and teacher');
ok(blocks[0].slots.length === 1 && blocks[0].slots[0].from === '1:30 PM' && blocks[0].slots[0].to === '2:00 PM' && blocks[0].slots[0].day === 'saturday', 'day and time');
ok(blocks[0].dates.length === 10, '10 dates read from the heading line, not 13 weeks (got ' + blocks[0].dates.length + ')');
ok(blocks[1].dates.length === 4, 'dates on their own lines (got ' + blocks[1].dates.length + ')');
ok(!/Example|Sample|Placeholder|5550/.test(JSON.stringify(blocks)), 'no student or parent details are kept');

const made = R.rows(blocks, ['Miss Katie', 'Miss Kelly']);
ok(made.length === 14, '14 rehearsal rows (got ' + made.length + ')');
const a = made[0];
ok(a.row[0] === 'Jan 9, 2027' && a.row[1] === 'Sat' && a.row[2] === '1:30 PM' && a.row[3] === '2:00 PM', 'first row date, day and times: ' + a.row.join(' | '));
ok(a.row[5] === 'Miss Katie' && a.row[6] === 'Pat, Quinn' && a.row[7] === 'Solo', 'teacher matched to the sheet\'s name; solos become names and type Solo: ' + a.row.join(' | '));
ok(!made.some(m => m.iso === '2027-03-13' || m.iso === '2027-03-20'), 'the no-class Saturdays are not added');
const g = made.find(m => m.block === 'Jazz Large Group');
ok(g.row[6] === 'Jazz Large Group' && g.row[7] === '' && g.row[5] === 'Miss Kelly', 'a team class keeps its group name');
ok(made.find(m => m.iso === '2026-12-12') && made.find(m => m.iso === '2027-01-09' && m.block === 'Jazz Large Group'), 'a class that runs past New Year gets the right years');

// compare with a tab that already has some of them
const tab = [['One row per rehearsal.'], ['Date', 'Day', 'Start', 'End', 'Studio', 'Teacher', 'Dancers or group', 'Type', 'Notes'],
  ['Jan 9, 2027', 'Sat', '1:30 PM', '2:00 PM', 'B', 'Miss Katie', 'Pat, Quinn', 'Solo', ''],
  ['Jan 16, 2027', 'Sat', '1:30 PM', '2:00 PM', 'B', 'Miss Katie', 'Pat, Robin', 'Solo', '']];
const plan = R.plan(made, tab);
ok(plan.same.length === 1 && plan.same[0].iso === '2027-01-09', 'one already on the tab and the same');
ok(plan.differ.length === 1 && plan.differ[0].iso === '2027-01-16' && plan.differ[0].sheet[0] === 'Pat, Robin', 'same time and teacher but different dancers is flagged, not added');
ok(plan.add.length === 12, 'the rest are new (got ' + plan.add.length + ')');
ok(R.forSheet(plan.add[0])[0].split('/').length === 3, 'date goes to the sheet as MM/DD/YYYY');

// a roll sheet with no dates listed falls back to every week of the span
const noDates = R.parse([['Roll Sheet: Team Rehearsal', 'Teacher: Kelly Fake', 'Start Date: Jan 09,2027', 'End Date: Jan 30,2027', 'Days: Saturday 8:30 AM-9:30 AM', 'Name Age/Gender Rec', '1 Zed Placeholder'].join('\n')]);
ok(R.rows(noDates).length === 4, 'no date headings: every Saturday of the span (got ' + R.rows(noDates).length + ')');
// a print that lists the students first and the date headings last, run together
const sheet3 = ['Roll Sheet: Sam & Tai Solos', 'Teacher: Katie Test', 'Start Date: Jan 09,2027', 'End Date: Apr 03,2027', 'Days: Saturday 9:00 AM-9:30 AM', 'Name', 'Age/Gender', '1', 'Sam Example', 'Parent: Pat Example -- Phone #: 5550003333', '11/F', 'Oct 3, 2011', '01/0901/1601/2301/3002/0602/1302/2002/2703/0604/03'].join('\n');
const b3 = R.parse([sheet3])[0];
ok(b3.dates.length === 10 && b3.dates[0].m === 1 && b3.dates[0].d === 9 && b3.dates[9].m === 4 && b3.dates[9].d === 3, 'run-together date line read as 10 dates (got ' + b3.dates.length + ')');
ok(!R.rows([b3], []).some(m => m.iso === '2027-03-13'), 'no-class Saturdays not added from that layout');
ok(!/Example|5550/.test(JSON.stringify(b3)), 'no student or parent details kept');
// the season class-list layout (no student rows; every week from start to end)
const list = ['Location', 'Name', 'Class Days', 'Teacher', 'Fee', 'Gender Enrollment', 'Prospect', 'Heights', 'Pat & Quinn', 'Solos', '(class_detail.php?', 'cid=1)', 'Saturday', '8:00 AM to 8:30', 'AM', 'Jan 9 to Apr 3', 'Katie Test', '(staff_detail.php?', 'stid=2)', '$ 0.00 CE', '2 of 0'].join('\n');
const bl = R.parse([list], '2026-12-29');
ok(bl.length === 1 && bl[0].cls === 'Pat & Quinn Solos' && bl[0].teacher === 'Katie Test' && bl[0].slots[0].from === '8:00 AM' && bl[0].start.y === 2027 && bl[0].end.m === 4, 'class-list layout read: ' + JSON.stringify(bl[0]));
ok(R.rows(bl, []).length === 13, 'class list adds every Saturday (13)');
console.log(n + ' checks, ' + fails + ' failed'); process.exit(fails ? 1 : 0);
