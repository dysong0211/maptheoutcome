require('./test-evidence.cjs');
const assert=require('node:assert/strict');
const {extractEventDate,cleanDate}=require('../src/lib/event-date.ts');
assert.equal(extractEventDate('Field visit on 12 November 2026 reached 40 women',2026),'2026-11-12');
assert.equal(extractEventDate('Visited Nov 12.',2026),'2026-11-12');
assert.equal(extractEventDate('Held on 2026-11-12',2025),'2026-11-12');
assert.equal(extractEventDate('No date here',2026),'');
assert.equal(extractEventDate('31 Feb 2026',2026),'');
assert.equal(cleanDate('2026-02-30'),'');assert.equal(cleanDate('2026-11-12'),'2026-11-12');
const {conditionStatus,indicatorStatus,progressPercent}=require('../src/stores/tracking-store.ts');
const c={id:'c',programId:'p',statement:'x',comparator:'min',threshold:30,unit:'%'};
assert.equal(conditionStatus(c),'Not enough evidence');
assert.equal(conditionStatus({...c,reported:35}),'Not enough evidence','no source, no verdict');
assert.equal(conditionStatus({...c,reported:35,sourceId:'s'}),'Met');
assert.equal(conditionStatus({...c,reported:20,sourceId:'s'}),'At risk');
assert.equal(conditionStatus({...c,comparator:'max',reported:20,sourceId:'s'}),'Met');
const i={id:'i',programId:'p',name:'n',unit:'',breakdown:[],baseline:0,target:100,latest:40};
assert.equal(indicatorStatus(i),'Dates needed');
const sl={...i,baselineDate:'2026-01-01',targetDate:'2026-12-31',latestDate:'2026-07-02'};
assert.equal(indicatorStatus({...sl,latest:40}),'Behind','about half way through the period, 40 of 100 is behind straight line');
assert.equal(indicatorStatus({...sl,latest:55}),'On track');
assert.equal(indicatorStatus({...sl,latest:undefined}),'Not enough data');
assert.equal(indicatorStatus({...sl,baselineDate:undefined,latest:99}),'Dates needed');
assert.equal(indicatorStatus({...sl,baseline:100,target:0,latest:40}),'On track','falling targets work');
assert.equal(progressPercent(i),40);assert.equal(progressPercent({...i,baseline:undefined}),null);
const ms=require('../src/stores/program-memory-store.ts').useMemoryStore;
const roles=require('../src/stores/demo-store.ts').useDemoStore;
roles.getState().setRole('program');ms.getState().reset();ms.getState().importSample();
const p=ms.getState().proposals.find(x=>x.status==='pending');
assert.equal(ms.getState().prepareProposal(p.id,'dismissed',p.statement),true);
roles.getState().setRole('reviewer');
assert.equal(ms.getState().review(p.id,'approved','Checked','Source checked',false),false,'dismissed suggestion cannot be approved');
assert.equal(ms.getState().proposals.find(x=>x.id===p.id).status,'pending');
assert.equal(ms.getState().review(p.id,'rejected','Checked','Closing it',false),true,'a dismissed suggestion can still be rejected');
const q=ms.getState().proposals.find(x=>x.status==='pending');
assert.equal(ms.getState().review(q.id,'approved','Checked','Source checked',false,{eventDate:'2026-11-12'}),true);
const r=ms.getState().records.find(x=>x.proposalId===q.id);
assert.equal(r.eventDate,'2026-11-12');assert.equal(r.eventDateBasis,'confirmed');
assert.equal(ms.getState().review(q.id,'approved','Checked','again',false),false,'no double approval');
assert.equal(ms.getState().records.filter(x=>x.proposalId===q.id).length,1);
const {reportRecords,undatedReportRecords,createPeriodReport}=require('../src/lib/report-draft.ts');
const src=ms.getState().sources;
const rec=ms.getState().records.find(x=>x.proposalId===q.id);
assert.equal(reportRecords([rec],src,'2026-11-10','2026-11-14').length,1,'confirmed date inside window');
assert.equal(reportRecords([rec],src,'2026-11-13','2026-11-14').length,0,'outside window excluded');
const un={...rec,eventDateBasis:'document-date'};
// A finding with no stated date is anchored to its source document's date and labelled, never dropped silently.
assert.equal(reportRecords([un],src,'2026-01-01','2026-12-31').length,1,'unconfirmed date is anchored to the source document date');
assert.equal(undatedReportRecords([un],src).length,0,'an anchored finding is not listed as having no date');
const noDate={...rec,eventDate:'',eventDateBasis:'document-date'};
assert.equal(undatedReportRecords([noDate],src).length,0,'source document date is used when the record has none');
const q2=ms.getState().proposals.find(x=>x.status==='pending');
assert.equal(ms.getState().review(q2.id,'approved','Checked','ok',false,{reportingPeriod:'Q3 2026'}),true);
assert.equal(ms.getState().records.find(x=>x.proposalId===q2.id).reportingPeriod,'Q3 2026');
const rep=createPeriodReport({title:'T',programName:'P',from:'2026-01-01',to:'2026-12-31',records:[un],sources:src,origin:'https://example.test'});
assert.match(rep.text,/dated by source document/);assert.doesNotMatch(rep.text,/example\.test\/sources\/view/);assert.equal(rep.count,1);
const trk=require('../src/stores/tracking-store.ts').useTracking;
roles.getState().setRole('program');trk.setState({signoffs:[]});
trk.getState().signOff({id:'a',programId:'p',draftKey:'k',stage:'signed',name:'X',at:'2026-01-01'});
assert.equal(trk.getState().signoffs.length,0,'non-reviewer cannot sign off');
roles.getState().setRole('reviewer');
trk.getState().signOff({id:'a',programId:'p',draftKey:'k',stage:'signed',name:'X',at:'2026-01-01'});
assert.equal(trk.getState().signoffs.length,1,'reviewer can');
console.log('Pilot change checks passed: event dates, dismissed review, condition and indicator rules.');
// Update plan: revisions change the current plan, never the original.
{
  const {currentPlan,indicatorStatus:st}=require('../src/stores/tracking-store.ts');
  const b={id:'i',programId:'p',name:'n',unit:'',breakdown:[],baseline:0,target:100,baselineDate:'2026-01-01',targetDate:'2026-12-31',latest:40,latestDate:'2026-07-02'};
  assert.equal(st(b),'Behind');
  const r={...b,revisions:[{id:'r1',at:'2026-07-03T00:00:00Z',reason:'Floods delayed delivery',target:60,targetDate:'2027-06-30'}]};
  assert.equal(r.target,100,'original target kept');assert.equal(r.targetDate,'2026-12-31');
  assert.deepEqual(currentPlan(r),{target:60,targetDate:'2027-06-30',revised:true});
  assert.equal(st(r),'On track','against the revised plan 40 is on the line');
  assert.equal(currentPlan(b).revised,false);
  const d={...b,revisions:[{id:'r1',at:'x',reason:'a',targetDate:'2027-12-31'}]};
  assert.equal(currentPlan(d).target,100,'a date-only change keeps the target');
}
// Requirement suggestions: quotes and numbers must be checkable, others are dropped; only a reviewer decides.
{
  const {validateAIOutput}=require('../src/lib/ai-contract.ts');
  const req={mode:'requirements',question:'q',sources:[{id:'s',title:'A',sourceDate:'2026-01-01',version:1,passages:[{id:'p1',locator:'Section 4',text:'At least 40% of funded ventures must be women-led. Costs shall not exceed 1,200 USD per venture.'}]}]};
  const good={statement:'Women-led ventures',comparator:'min',threshold:40,unit:'%',sourceId:'s',passageId:'p1',quote:'At least 40% of funded ventures must be women-led.',locator:'x'};
  const out=validateAIOutput({document:null,findings:[],nextSteps:[],requirements:[good,{...good,threshold:55},{...good,quote:'Invented sentence 40%'},{...good,statement:'Cost',comparator:'max',threshold:1200,unit:'USD',quote:'Costs shall not exceed 1,200 USD per venture.'}]},req,false).output;
  assert.equal(out.requirements.length,2,'invented number and invented quote dropped');
  assert.equal(out.requirements[0].locator,'Section 4');
  assert.throws(()=>validateAIOutput({document:null,findings:[],nextSteps:[],requirements:[good]},{...req,mode:'ask'},false));
  const {useTracking}=require('../src/stores/tracking-store.ts');
  const sg={id:'g1',programId:'p',statement:'x',comparator:'min',threshold:40,unit:'%',sourceId:'s',quote:'q',locator:'l',runId:'r',model:'m',at:'t',status:'suggested'};
  useTracking.getState().addSuggestions([sg]);useTracking.getState().addSuggestions([sg]);
  assert.equal(useTracking.getState().suggestions.filter(x=>x.id==='g1').length>=1,true);
  roles.getState().setRole('program');
  assert.equal(useTracking.getState().decideSuggestion('g1','confirmed','x'),undefined,'Program Manager cannot confirm');
  roles.getState().setRole('reviewer');
  assert.equal(useTracking.getState().decideSuggestion('g1','confirmed','x').status,'confirmed');
  assert.equal(useTracking.getState().decideSuggestion('g1','dismissed','x'),undefined,'already decided');
}
console.log('Plan revision and requirement suggestion checks passed.');

// local calendar day, not UTC (Bangkok 00:30 on 25 Nov is still 24 Nov in UTC)
{const {localDay}=require('../src/lib/local-date.ts');const p=process.env.TZ;
 process.env.TZ='Asia/Bangkok';assert.equal(localDay('2026-11-24T17:30:00.000Z'),'2026-11-25');
 process.env.TZ='America/Los_Angeles';assert.equal(localDay('2026-11-25T03:00:00.000Z'),'2026-11-24');
 if(p===undefined)delete process.env.TZ;else process.env.TZ=p;console.log('local-day ok');}
