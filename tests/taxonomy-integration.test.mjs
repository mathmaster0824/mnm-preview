import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {applyCandidateRepairs, applyReview, approvedExport, approvalProblem, emptyReview, openDataset, restoreBackup,
  reviewBackup, reviewView} from '../taxonomy-integration.mjs';
import {readPrecisionReview} from '../taxonomy-precision.mjs';

const load=async file=>JSON.parse(await readFile(new URL('../'+file,import.meta.url),'utf8'));
const [raw,audit,bookmarks]=await Promise.all([
  load('mnm-taxonomy-integrated-candidate.json'),load('mnm-taxonomy-integration-audit.json'),load('mnm-bookmark-areas-v1.json'),
]);
const model=openDataset(raw,audit,bookmarks);
const type='M1-1-factor-C01-T01', one='SK-001', two='SK-002';
const fixture=()=> {
  let state=emptyReview(model), legacy=null, sequence=0;
  const current=()=>reviewView(model,state,legacy,bookmarks.courses);
  const action=command=>state=applyReview(model,state,current(),command,{
    idFactory:()=>('test-'+ ++sequence),now:()=> '2026-12-04T00:00:00.000Z',
  });
  return {current,action,withLegacy:value=>legacy=value,getState:()=>state};
};

test('첨부 원본과 보고서 실제 전체 건수, 479개 연결, 고유 ID 및 초안 상태를 검증한다',()=>{
  assert.deepEqual(model.totals,{types:1314,skills:1162,representatives:1314});
  assert.equal(model.courses.size,17);
  assert.equal(model.records.size,2476);
  assert.equal(model.linkedAreas,479);
  assert.equal(model.records.get('M3-2-NEW-STAT-02').bookmarkAreaIds.length,0);
  assert.deepEqual(audit.issueCounts,{duplicate_name_candidate:4,bookmark_invalid:1});
  assert.equal(fixture().current().active.filter(x=>x.status==='approved').length,0);
  assert.equal(approvedExport(model,fixture().current()).records.length,0);
});

test('기존 동일 ID의 편집·승인과 삭제 기록을 유지하고 새 대표 문항은 별도 대기한다',()=>{
  const f=fixture();
  f.withLegacy({data:{units:[],types:[{...model.records.get(type),name:'기존 편집',status:'approved'}],skills:[]},
    trash:[{item:{id:one}}]});
  const view=f.current(), old=view.byId.get(type);
  assert.equal(old.status,'approved');
  assert.equal(old.name,'기존 편집');
  assert.notEqual(old.representativeQuestion.reviewStatus,'approved');
  assert.deepEqual(old.unresolvedIds,[one,one]);
  assert.equal(view.byId.has(one),false);
  assert.equal(view.comparison.conflicts.get(type)[0].candidate,'소수·합성수 판별');
  assert.ok(approvalProblem(old,view));
});

test('TYPE 수정, 선수학습 연결, 승인과 대표 문항·책갈피 연결 승인 분리를 확인한다',()=>{
  const f=fixture(), original=f.current().byId.get(type);
  f.action({action:'edit',id:type,fields:{name:'수정 명칭',stage:'심화',prerequisiteSkillIds:[two],
    representativeQuestion:{...original.representativeQuestion,answer:'검수 정답'}}});
  assert.equal(f.current().byId.get(type).stage,'심화');
  assert.equal(f.current().byId.get(type).representativeQuestion.reviewStatus,'pending_director_review');
  f.action({action:'approve',ids:[type,two]});
  const lookup=()=>approvedExport(model,f.current()).records.find(r=>r.id===type);
  assert.equal(lookup().representativeQuestion,undefined);
  assert.deepEqual(lookup().bookmarkAreaIds,[]);
  assert.deepEqual(lookup().prerequisiteSkillIds,[two]);
  f.action({action:'verifyRepresentative',id:type,verified:true});
  f.action({action:'verifyBookmarks',id:type,verified:true});
  assert.equal(lookup().representativeQuestion.answer,'검수 정답');
  assert.deepEqual(lookup().bookmarkAreaIds,['bm-m1-1-u01-a01']);
  assert.equal(f.getState().history[0].before[type].name,original.name);
});

test('삭제·복구, SKILL 병합 및 TYPE/SKILL 분할에서 기존 ID와 참조를 보존한다',()=>{
  const f=fixture();
  f.action({action:'merge',id:one,into:two});
  assert.equal(f.current().byId.has(one),false);
  assert.equal(f.current().resolve(one),two);
  assert.deepEqual(f.current().byId.get(type).skillIds,[two]);
  f.action({action:'restore',id:one});
  assert.deepEqual(f.current().byId.get(type).skillIds,[one]);
  f.action({action:'delete',id:one});
  assert.ok(f.current().byId.get(type).unresolvedIds.includes(one));
  f.action({action:'restore',id:one});
  f.action({action:'split',id:type,first:'첫 유형',second:'둘째 유형'});
  f.action({action:'split',id:one,first:'첫 기술',second:'둘째 기술'});
  assert.equal(f.current().byId.get(type).name,'첫 유형');
  assert.equal(f.current().byId.get('M1-1-TYPE-test-1').name,'둘째 유형');
  assert.equal(f.current().byId.get('M1-1-SKILL-test-2').name,'둘째 기술');
  assert.equal(f.current().byId.get('M1-1-TYPE-test-1').representativeQuestion.prompt,'');
});

test('빠진 연결, 잘못된 과정 영역, 순환 선수학습 및 변조 백업을 거부한다',()=>{
  const f=fixture();
  assert.throws(()=>f.action({action:'approve',id:'M3-2-NEW-STAT-02'}),/책갈피/);
  assert.throws(()=>f.action({action:'edit',id:type,fields:{bookmarkAreaIds:['bm-e4-1-u01-a01']}}),/해당 과정/);
  f.action({action:'edit',id:one,fields:{prerequisiteSkillIds:[two]}});
  assert.throws(()=>f.action({action:'edit',id:two,fields:{prerequisiteSkillIds:[one]}}),/순환/);
  const valid=JSON.parse(JSON.stringify(reviewBackup(f.getState(),null)));
  assert.deepEqual(restoreBackup(valid,model).state,f.getState());
  valid.state.edits['unknown-id']={status:'approved'};
  assert.throws(()=>restoreBackup(valid,model),/존재하지/);
});

test('통합 백업은 수정, 보관, 승인 및 기존 스냅샷을 담고 복구 후 ID를 유지한다',()=>{
  const f=fixture();
  f.action({action:'edit',id:type,fields:{name:'보관할 수정'}});
  f.action({action:'merge',id:one,into:two});
  f.action({action:'approve',id:type});
  const legacy={data:{units:[],types:[],skills:[]},trash:[]};
  const json=JSON.parse(JSON.stringify(reviewBackup(f.getState(),legacy)));
  const imported=restoreBackup(json,model);
  assert.deepEqual(imported.legacy,legacy);
  const view=reviewView(model,imported.state,legacy,bookmarks.courses);
  assert.equal(view.byId.get(type).name,'보관할 수정');
  assert.equal(view.byId.get(type).status,'approved');
  assert.equal(view.resolve(one),two);
  assert.equal(imported.state.history.length,3);
});

test('정밀 근거를 읽어도 승인 기록은 유지하고 확인 근거가 없으면 연동만 보류한다',()=>{
  const issue={id:type,kind:'type',check:'math',status:'issue',evidence:'합성 독립 검수 지적'};
  const source={dataset:'mnm-taxonomy-full-review',schemaVersion:1,productionApproved:false,
    sourceRevision:model.revision,reviewId:'a'.repeat(64),courses:
      [...model.courses.keys()].map(courseId=>({courseId,findings:courseId==='M1-1'?[issue]:[]}))};
  const precision=readPrecisionReview(source,model);
  const f=fixture();
  f.action({action:'approve',id:type});
  let state=f.getState();
  const current=()=>reviewView(model,state,null,bookmarks.courses,precision);
  assert.equal(current().byId.get(type).status,'approved');
  assert.equal(approvedExport(model,current()).records.length,0);
  assert.throws(()=>applyReview(model,state,current(),{action:'verifyRepresentative',id:type,verified:true}),/독립 풀이/);
  state=applyReview(model,state,current(),{action:'confirmPrecision',id:type,note:'합성 조건 검토를 마쳤음'});
  assert.equal(current().byId.get(type).status,'approved');
  assert.deepEqual(approvedExport(model,current()).records.map(row=>row.id),[type]);
  assert.equal(restoreBackup(reviewBackup(state,null),model).state.history.at(-1).precision.note,'합성 조건 검토를 마쳤음');
  state=applyReview(model,state,current(),{action:'edit',id:type,fields:{name:'조건 수정한 기존 ID'}});
  assert.match(approvalProblem(current().byId.get(type),current()),/정밀 검수/);
  const wrong=structuredClone(source);
  wrong.courses.find(row=>row.courseId==='M1-1').findings[0].id='nonexistent';
  assert.throws(()=>readPrecisionReview(wrong,model),/근거 또는 ID/);
});

test('검산 교정은 기존 승인과 수정 기록을 보존하고 새 ID와 후보의 수정만 적용한다',()=>{
  const f=fixture();
  f.action({action:'approve',id:type});
  f.action({action:'edit',id:two,fields:{name:'원장이 이미 수정한 이름'}});
  const newId='M1-1-R22-SKILL-TEST';
  const entry=(id,kind,before,fields)=>({id,kind,courseId:'M1-1',before,fields,reason:'합성 교정',validation:'합성 확인'});
  const pack={reviewId:'d'.repeat(64),courses:[{repairs:[
    entry(type,'type',{name:model.records.get(type).name},{name:'기존 승인과 충돌'}),
    entry(two,'skill',{name:model.records.get(two).name},{name:'기존 편집과 충돌'}),
    entry(one,'skill',{}, {scopeStatus:'legacy_reference'}),
    entry(newId,'skill',null,{name:'새 SKILL 후보'})
  ]}]};
  const current=applyCandidateRepairs(model,f.getState(),f.current(),pack);
  assert.deepEqual(current.accepted,[newId,one]);
  assert.deepEqual(current.skipped.map(row=>row.id).sort(),[type,two].sort());
  assert.equal(current.state.edits[type].status,'approved');
  assert.equal(current.state.edits[two].name,'원장이 이미 수정한 이름');
  assert.equal(current.state.added[newId].status,'candidate');
  const view=reviewView(model,current.state,null,bookmarks.courses);
  assert.match(approvalProblem(view.byId.get(one),view),/정규 진단/);
  assert.equal(approvedExport(model,view).records.find(row=>row.id===newId),undefined);
  assert.deepEqual(applyCandidateRepairs(model,current.state,view,pack).accepted,[]);
  assert.equal(restoreBackup(reviewBackup(current.state,null),model).state.history.at(-1).sourceReviewId,pack.reviewId);
});
