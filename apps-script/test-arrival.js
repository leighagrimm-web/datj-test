// Checks per-dancer arrival times in the calendar feed. Made-up names only: node apps-script/test-arrival.js
const fs=require('fs'),vm=require('vm');
const box={module:{exports:{}}};vm.createContext(box);
vm.runInContext(fs.readFileSync(require('path').join(__dirname,'calendar-feed.gs'),'utf8'),box);const F=box.module.exports;
let fails=0;const ok=(c,m)=>{if(!c){fails++;console.log('FAIL',m);}else console.log('ok  ',m);};
// 1. the sheet reader keeps the new per-dancer column
const tabs={Routines:[['note'],['Song','Dancers','Choreographer'],['Sunrise','Ava Test, Mia Test','Ms. Test']],Groups:[['x'],['Group','Dancers']],
 Competitions:[['Competition','Tab','Venue','Dates','Status'],['Test Comp','TC','Hall','Apr 9-11, 2027','Final']],
 TC:[['Paste'],['Day','Entry #','Song','Arrival','Est. performance','Note','Stage','Per-dancer arrival'],
 ['Fri 4/9','12','Sunrise','7:30 AM','8:15 AM','','1','Ava Test 7:15 AM, Mia Test 7:45 AM'],
 ['Fri 4/9','13','Sunrise','7:30 AM','9:15 AM','','1','']]};
let out;try{out=F.readComps(n=>tabs[n]||[]);}catch(e){console.log('readComps error',e.message);fails++;}
if(out){const rows=out[0].days[0].rows;ok(rows[0].arriveBy&&rows[0].arriveBy.length===2,'two dancers read');
 ok(rows[0].arriveBy[1].t==='7:45 AM'&&rows[0].arriveBy[0].n==='Ava Test','names and times parsed');
 ok(!rows[1].arriveBy.length,'a row without the column has none');
 // 2. each dancer's calendar uses their own arrival
 const co={comps:out.map(c=>Object.assign({},c,{show:true,hideAfter:'2027-12-31',dates:'Apr 9–11, 2027'}))};
 const cal=[];
 const ev=q=>{try{return F.dancerEvents({co,cal,teams:[],q,today:'2027-01-01',siteUrl:'https://example.org/'});}catch(e){console.log('dancerEvents error',e.message);fails++;return[];}};
 const arr=q=>ev(q).filter(e=>/^Arrive/.test(e.title)).map(e=>e.t0);
 const A=arr('ava'),M=arr('mia');console.log('Ava',A,'Mia',M);ok(A.length>0&&M.length>0,'both dancers have an arrival');ok(A[0]!==M[0],'different arrival times');const d=ev('ava').filter(e=>/^Arrive/.test(e.title))[0];ok(!!d&&/Arrive 7:15 AM/.test(d.desc),'Ava description says 7:15 AM');
}
process.exit(fails?1:0);
