import {createHash} from 'node:crypto';
import {readFile,readdir,writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {applyCandidateRepairs,emptyReview,openDataset,reviewView} from '../taxonomy-integration.mjs';
import {precisionBookmarks,readPrecisionReview} from '../taxonomy-precision.mjs';

const [reviewFile,roundFile,reviewedBookmarksFile,repairDir,output]=process.argv.slice(2);
if(!output)throw Error('Usage: node scripts/reconcile-round2-review.mjs PRIOR_REVIEW R22 REVIEWED_BOOKMARKS REPAIR_DIR OUTPUT');
const repoFile=name=>new URL('../'+name,import.meta.url);
const digest=value=>createHash('sha256').update(value).digest('hex');
const read=async file=>JSON.parse(await readFile(file,'utf8'));
const [prior,round,rawRound,candidate,audit,seed]=await Promise.all([
  read(reviewFile),read(roundFile),readFile(roundFile),read(repoFile('mnm-taxonomy-integrated-candidate.json')),
  read(repoFile('mnm-taxonomy-integration-audit.json')),read(repoFile('mnm-bookmark-areas-v1.json'))
]);
const model=openDataset(candidate,audit,seed);
const hashes=Object.fromEntries(await Promise.all(Object.entries({
  'mnm-taxonomy-integrated-candidate.json':repoFile('mnm-taxonomy-integrated-candidate.json'),
  'mnm-taxonomy-integration-audit.json':repoFile('mnm-taxonomy-integration-audit.json'),
  'mnm-bookmark-areas-v1.json':repoFile('mnm-bookmark-areas-v1.json'),
  'mnm-bookmark-areas-reviewed.json':reviewedBookmarksFile
}).map(async ([name,file])=>[name,digest(await readFile(file))])));
if(round.status!=='partial_not_approved'||round.autoApproved!==false||round.sourceModified!==false||
    prior.sourceRevision!==model.revision||prior.source.integratedCandidateSha256!==hashes['mnm-taxonomy-integrated-candidate.json'])
  throw Error('r22 또는 정밀 검수 원본의 버전과 승인 상태가 일치하지 않습니다.');
const blocks=Object.entries(round).filter(([key])=>/^crossCourseIncrementR\d+$/.test(key));
const sourceReports=[round.sourceHashes,round.sourceHashesR14,round.sourceHashesR15,
  ...blocks.map(([,block])=>block.sourceHashes||(block.sourceSha256?{'mnm-taxonomy-integrated-candidate.json':block.sourceSha256}:{}))];
for(const reported of sourceReports)for(const [name,sha] of Object.entries(reported||{})){
  if(hashes[name]!==sha)throw Error('r22 원본 해시 불일치 '+name);
}

const r22Checks=[],r22Findings=[],r22Conflicts=[],r22Bookmarks=[],r22Levels=[];
const checkedFields=['prompt','answer','solutionCheck'];
const same=(a,b)=>JSON.stringify(a)===JSON.stringify(b);
function checkEvidence(row,courseId,revision){
  const record=model.records.get(row.typeId);
  if(record?.kind!=='type'||record.courseId!==courseId||
    (row.question&&!checkedFields.every(key=>record.representativeQuestion[key]===row.question[key]))||
    (row.skillIds&&!same(record.skillIds,row.skillIds))){
    r22Conflicts.push({revision,courseId,id:row.typeId,reason:'원본 ID·연결 또는 문항 스냅샷과 불일치'});
    return;
  }
  r22Checks.push({revision,courseId,id:row.typeId,result:row.result??row.answerStatus,
    evidence:row.independentSolution??row.independentDerivation, ...(row.note&&{note:row.note}),
    sourceMatch:row.question?'question-and-hash':'original-hash'});
}
function addFinding(id,source,reason){
  if(!model.records.has(id)){r22Conflicts.push({revision:source,id,reason:'지적의 원본 ID를 찾지 못했습니다.'});return;}
  r22Findings.push({id,source,reason});
}
for(const row of round.independentSampleChecks)checkEvidence(row,round.courseId,'M1-1-checkpoint');
for(const [revision,block] of blocks){
  for(const row of block.newIndependentChecks)checkEvidence(row,row.courseId,revision);
  for(const row of block.findings||block.semanticFindings||[])addFinding(row.typeId,revision,row.issue||row.note||row.finding);
}
for(const [source,list] of Object.entries({additionalFindings:round.additionalFindings,coverageReviewIncrement:round.coverageReviewIncrement.findings}))
  for(const row of list)addFinding(row.typeId,source,row.issue);
for(const row of round.typeCoverageOverlapReview.findings)for(const id of row.ids)addFinding(id,'typeCoverageOverlapReview',row.reason);
const officialAreas=new Map(prior.bookmarkReference.courses.flatMap(course=>course.units.flatMap(unit=>unit.areas.map(area=>[area.id,area]))));
for(const [revision,block] of Object.entries(round).filter(([key])=>key==='bookmarkSemanticNameReview'||key.startsWith('bookmarkPromptReview'))){
  for(const row of block.rows){
    const item=model.records.get(row.typeId), current=officialAreas.get(row.areaId);
    if(!item||!current||(row.prompt&&row.prompt!==item.representativeQuestion.prompt)){
      r22Conflicts.push({revision,id:row.typeId,reason:'책갈피 원본 참조 또는 대표 문항을 다시 확인해야 합니다.'});continue;
    }
    r22Bookmarks.push({revision,id:row.typeId,areaId:row.areaId,priorName:row.areaName,currentName:current.name,
      originalLinkRetained:item.bookmarkAreaIds.includes(row.areaId),status:row.status,evidence:row.finding??row.note??null});
  }
}
for(const row of round.difficultyReview.rows){
  if(model.records.get(row.typeId)?.representativeQuestion.levelCandidate!==row.originalLevel){
    r22Conflicts.push({revision:'difficultyReview',id:row.typeId,reason:'이전 문항 단계가 원본과 다릅니다.'});continue;
  }
  r22Levels.push({id:row.typeId,originalLevel:row.originalLevel,proposedLevel:row.proposedLevel,evidence:row.reason});
}

const sourceIssues=[],resolvedByCourse=new Map(),editByCourse=new Map();
const fieldNames=['name','unitId','conceptId','stage','scopeStatus','bookmarkAreaIds','skillIds','coreSkillIds','supportSkillIds',
  'prerequisiteTypeIds','prerequisiteSkillIds','representativeQuestion'];
const shortlist=(row,keys)=>Object.fromEntries(keys.filter(key=>Object.hasOwn(row,key)).map(key=>[key,row[key]]));
const isText=value=>typeof value==='string'&&!!value.trim();
function queueRepair(courseId,{id,fields,reason,validation},kindHint){
  const original=model.records.get(id), kind=original?.kind??kindHint;
  if(!isText(id)||!['type','skill'].includes(kind)||!isText(reason)||!isText(validation)||
    (original&&original.courseId!==courseId)||!fields||typeof fields!=='object'){
    sourceIssues.push({courseId,id,reason:'교정 필드 또는 재검증 근거가 없거나 원본 과정이 다릅니다.'});return;
  }
  const fixed=shortlist(fields,fieldNames);
  if(fixed.scopeStatus==='prerequisite')fixed.scopeStatus='supplement';
  if(Object.hasOwn(fields,'bookmarkAreaIdCandidate')&&!Object.hasOwn(fixed,'bookmarkAreaIds'))
    fixed.bookmarkAreaIds=fields.bookmarkAreaIdCandidate?[fields.bookmarkAreaIdCandidate]:[];
  if(fixed.representativeQuestion)fixed.representativeQuestion={...(original?.representativeQuestion||{}),
    ...fixed.representativeQuestion,reviewStatus:'pending_director_review'};
  if(!original&&kind==='type'){
    for(const key of fieldNames.filter(key=>key.endsWith('Ids')))fixed[key]??=[];
    fixed.stage??='';
  }
  const book=editByCourse.get(courseId)||new Map();
  const previous=book.get(id);
  const merged={...previous?.fields,...fixed};
  if(original)for(const key of Object.keys(merged))if(same(merged[key],original[key]))delete merged[key];
  if(!Object.keys(merged).length)return;
  const before=original?shortlist(original,Object.keys(merged)):null;
  book.set(id,{id,kind,courseId,before,fields:merged,
    reason:[...new Set([previous?.reason,reason].filter(Boolean))].join(' '),
    validation:[...new Set([previous?.validation,validation].filter(Boolean))].join(' ')});
  editByCourse.set(courseId,book);
}

const inputs=(await readdir(repairDir)).filter(name=>name.endsWith('.json')).sort();
for(const file of inputs){
  let input;
  try{input=await read(join(repairDir,file));}
  catch(error){sourceIssues.push({file,reason:error.message});continue;}
  if(!input.courses)continue;
  for(const [id,piece] of Object.entries(input.courses)){
    if(!model.courses.has(id)){sourceIssues.push({file,courseId:id,reason:'원본에 없는 과정'});continue;}
    for(const patch of piece.patches||[])queueRepair(id,patch);
    for(const row of piece.additions||[])queueRepair(id,{id:row.record?.id,fields:row.record,reason:row.reason,validation:row.validation},row.kind);
    const fixes=resolvedByCourse.get(id)||[];
    fixes.push(...(piece.resolutions||[]));
    resolvedByCourse.set(id,fixes);
  }
}

for(const [courseId,id,question,reason,validation] of [
  ['E4-2','E4-2-DRAFT-U04-C01-T02',{
    prompt:'마주 보는 두 쌍의 변 중 한 쌍은 평행하고 나머지 한 쌍은 평행하지 않은 사각형의 이름을 쓰시오.',
    answer:'사다리꼴',solutionCheck:'서로 마주 보는 변 중 한 쌍이 평행한 사각형의 이름을 확인한다.'},
  'r22의 포함 관계 제안을 초등 과정의 평가 범위와 대조했습니다.',
  '교육부 고시 제2022-33호 별책 8의 초등 3~4학년군은 여러 사각형 사이의 관계를 다루지 않습니다. 한 쌍만 평행한 사례를 판별하게 하여 포함 관계를 요구하지 않습니다.'],
  ['M1-1','M1-1-linear-equation-C-4a12e4da-8d30-4c36-9aac-5a7bfe648cdc-T02',{
    prompt:'실수 x에 관한 식 3(x+2)=3x+6을 만족하는 x를 모두 구하시오. 해가 하나인지 무수히 많은지도 설명하시오.',
    answer:'모든 실수이며 해는 무수히 많다.',solutionCheck:'좌변을 분배하면 3x+6으로 우변과 같다. 어떤 실수 x를 대입해도 성립한다.'},
  'r22에서 비교한 두 기존 ID 중 항등식 해집합 판별과 계수 역결정을 구분했습니다.',
  '3(x+2)−(3x+6)≡0이므로 해집합은 실수 전체입니다. 이 유형은 해집합을 묻고, 계수 유형은 모든 x에서 성립하게 하는 계수를 구합니다.']
])queueRepair(courseId,{id,fields:{representativeQuestion:question},reason,validation});

const sharedGraphId='M1-1-coordinate-C04-T-P150';
const graphReason='두 그래프를 모두 해석해야 하므로 현재 승인된 정비례·반비례 소분을 복수로 연결합니다.';
const graphProof='교점에서 y=2x와 xy=8을 함께 쓰면 x×x=4입니다. 정수 약수 ±1, ±2, ±4 가운데 ±2만 성립하므로 두 영역이 모두 실제 풀이에 쓰입니다.';
queueRepair('M1-1',{id:sharedGraphId,fields:{bookmarkAreaIds:['bm-m1-1-u04-a04','bm-m1-1-u04-a03']},
  reason:graphReason,validation:graphProof});
addDecision('M1-1',{id:sharedGraphId,kind:'type',check:'bookmark'},graphReason,graphProof);

for(const [id,skill,file,prompt,answer,solutionCheck,alt] of [
  ['H-D1-DRAFT-U01-C01-EXT002','H-D1-REF-SK044','one-point-limit.png','아래 그래프에서 x가 1에 한없이 가까워질 때의 극한값과 f(1)을 각각 구하시오.',
    '극한값 3, 함숫값 5','x=1의 양쪽에서 그래프 높이는 3이고, x=1에서 채워진 점의 높이는 5이다.',
    'y=3의 수평선을 따라 x=1의 양쪽에서 접근한다. (1,3)은 빈 점이며 (1,5)는 채워진 점이다.'],
  ['H-D1-DRAFT-U03-C03-EXT011','H-D1-REF-SK072','velocity-and-distance.png','아래는 시간 t(초)에 따른 속도 v(m/s)의 그래프이다. t=0부터 t=4까지의 이동거리를 구하고 구간을 나눈 이유를 쓰시오.',
    '4 m','t=2에서 속도의 부호가 바뀐다. t축 아래·위의 삼각형 넓이는 각각 (2×2)/2=2이므로 절댓값을 합하면 4m이다.',
    '가로축은 시간 t, 세로축은 속도 v이며 (0,−2), (2,0), (4,2)를 잇는 직선이다.']
]){
  let png;
  try{png=await readFile(join(repairDir,'calculus-figures',file));}
  catch(error){if(error.code==='ENOENT')continue;throw error;}
  const courseId='H-D1', reason='숫자로 답 단서를 제시하던 발문을 실제 그래프를 읽는 문항으로 고쳤습니다.';
  if(png.length<8||png.subarray(0,8).toString('hex')!=='89504e470d0a1a0a')throw Error('검증용 그래프의 PNG 형식을 확인하세요.');
  queueRepair(courseId,{id,fields:{representativeQuestion:{prompt,answer,solutionCheck,diagram:{alt,pngBase64:png.toString('base64')}}},
    reason,validation:solutionCheck});
  for(const subject of [id,skill])addDecision(courseId,{id:subject,kind:subject===id?'type':'skill',check:'alignment'},reason,solutionCheck);
}

const prerequisiteEdges=new Map();
for(const [revision,block] of Object.entries(round).filter(([key])=>key.startsWith('prerequisiteTypeSkillIncrement'))){
  for(const row of block.rows){
    const source=model.records.get(row.sourceTypeId), target=model.records.get(row.targetTypeId);
    if(source?.kind!=='type'||target?.kind!=='type'||source.id===target.id||!isText(row.reason)||
      !Array.isArray(row.sourceSkillIds)||!Array.isArray(row.targetSkillIds)||
      !row.sourceSkillIds.every(id=>source.skillIds.includes(id))||!row.targetSkillIds.every(id=>target.skillIds.includes(id))){
      r22Conflicts.push({revision,id:row.targetTypeId,reason:'선수 TYPE·SKILL 참조를 다시 확인해야 합니다.'});continue;
    }
    prerequisiteEdges.set(source.id+'>'+target.id,{revision,source,target,row});
  }
}
for(const {source,target,row,revision} of prerequisiteEdges.values()){
  const previous=editByCourse.get(target.courseId)?.get(target.id)?.fields;
  queueRepair(target.courseId,{id:target.id,fields:{
    prerequisiteTypeIds:[...new Set([...(previous?.prerequisiteTypeIds||target.prerequisiteTypeIds),source.id])],
    prerequisiteSkillIds:[...new Set([...(previous?.prerequisiteSkillIds||target.prerequisiteSkillIds),...row.sourceSkillIds])]
  },reason:'r22 기존 선수 후보 대조 '+revision,validation:row.reason});
}

function addDecision(courseId,row,reason,validation){
  const decisions=resolvedByCourse.get(courseId)||[];
  decisions.push({id:row.id,kind:row.kind,check:row.check,verdict:'resolved',reason,validation});
  resolvedByCourse.set(courseId,decisions);
}
for(const course of prior.courses){
  for(const row of course.findings){
    if(row.kind!=='type'||row.status==='verified'||resolvedByCourse.get(course.courseId)?.some(entry=>
      entry.id===row.id&&entry.check===row.check&&entry.verdict==='resolved'))continue;
    const existing=model.records.get(row.id), fields=editByCourse.get(course.courseId)?.get(row.id)?.fields;
    if(row.check==='prerequisite'){
      const tokens=(row.evidence+' '+(row.suggestion||'')).match(/[A-Za-z][A-Za-z0-9_-]{5,}/g)||[];
      const predecessors=[...new Set(tokens)].filter(id=>id!==row.id&&model.records.get(id)?.kind==='type');
      if(!predecessors.length)continue;
      const skills=[...new Set(tokens)].filter(id=>model.records.get(id)?.kind==='skill'&&
        predecessors.some(typeId=>model.records.get(typeId).skillIds.includes(id)));
      const links={prerequisiteTypeIds:[...new Set([...(fields?.prerequisiteTypeIds||existing.prerequisiteTypeIds),...predecessors])],
        prerequisiteSkillIds:[...new Set([...(fields?.prerequisiteSkillIds||existing.prerequisiteSkillIds),...skills])]};
      const reason='기존 검수에서 구체 풀이 관계가 기록된 TYPE을 선수 후보로 연결했습니다.';
      const validation=row.evidence+' 기존 ID와 관계 방향을 확인했고 순환 연결은 저장 검증에서 거부합니다.';
      queueRepair(course.courseId,{id:row.id,fields:links,reason,validation});
      addDecision(course.courseId,row,reason,validation);
    }
    if(row.check==='stage'&&row.status==='issue'&&/대표.?문항|발문/.test(row.evidence)){
      const stage=row.suggestion?.match(/[→⇒]\s*(개념|유형|심화)/)?.[1];
      if(!stage||fields?.stage||fields?.representativeQuestion?.levelCandidate)continue;
      const reason='기존 독립 풀이에 기록된 요구 과정으로 이 대표 문항의 편집 단계만 보정했습니다.';
      queueRepair(course.courseId,{id:row.id,fields:{representativeQuestion:{levelCandidate:stage}},reason,validation:row.evidence});
      addDecision(course.courseId,row,reason,row.evidence);
    }
  }
}

// Only retired, unreferenced skills are excluded from current diagnosis. Their source records stay intact.
const activeSkillIds=new Set();
for(const course of prior.courses)for(const row of course.types){
  const next={...row,...editByCourse.get(course.courseId)?.get(row.id)?.fields};
  for(const field of ['skillIds','coreSkillIds','supportSkillIds','prerequisiteSkillIds'])
    for(const id of next[field]||[])activeSkillIds.add(id);
}
for(const book of editByCourse.values())for(const row of book.values())for(const field of ['skillIds','coreSkillIds','supportSkillIds','prerequisiteSkillIds'])
  for(const id of row.fields[field]||[])activeSkillIds.add(id);
for(const course of prior.courses){
  const decisions=resolvedByCourse.get(course.courseId)||[];
  for(const row of course.findings.filter(f=>f.kind==='skill'&&f.status==='pending'&&!activeSkillIds.has(f.id)&&
    (f.check==='alignment'||f.check==='coverage')&&/미사용|활성 연결|비활성|구형|이전|레거시|미연결|사용되지/.test(f.evidence))){
    if(decisions.some(decision=>decision.id===row.id&&decision.check===row.check&&decision.verdict==='resolved'))continue;
    const reason='현재 진단 대상에서 제외하고 이전 기록의 SKILL ID를 이력으로 유지합니다.';
    const validation='교정 후 TYPE의 일반·핵심·보조·선수 참조에 이 ID가 없음을 대조했습니다.';
    queueRepair(course.courseId,{id:row.id,fields:{scopeStatus:'legacy_reference'},reason,validation});
    decisions.push({id:row.id,kind:row.kind,check:row.check,verdict:'resolved',reason,validation});
  }
  resolvedByCourse.set(course.courseId,decisions);
}

const courses=prior.courses.map(course=>({...course,repairs:[...(editByCourse.get(course.courseId)?.values()||[])]}));
const pack={...prior,courses,reviewId:digest(JSON.stringify({round:digest(rawRound),repairs:courses.map(row=>row.repairs)}))};
const data=readPrecisionReview(pack,model);
const empty=emptyReview(model);
const bookmarks=precisionBookmarks(data.bookmarkReference,null,seed.courses);
const view=reviewView(model,empty,null,bookmarks,data);
const {state,accepted,skipped}=applyCandidateRepairs(model,empty,view,data);
const usable=new Set(accepted);
const checkedView=reviewView(model,state,null,bookmarks,data);
for(const course of courses){
  course.repairs=course.repairs.filter(row=>usable.has(row.id));
  course.r22Evidence=r22Checks.filter(row=>row.courseId===course.courseId);
  course.r22Findings=r22Findings.filter(row=>model.records.get(row.id).courseId===course.courseId)
    .map(row=>({...row,relatedRepair:usable.has(row.id)}));
  course.r22Bookmarks=r22Bookmarks.filter(row=>model.records.get(row.id).courseId===course.courseId);
  course.r22Levels=r22Levels.filter(row=>model.records.get(row.id).courseId===course.courseId);
  const decisions=new Map((resolvedByCourse.get(course.courseId)||[]).map(row=>[row.id+':'+row.check,row]));
  const issues=course.findings.filter(row=>row.status!=='verified');
  course.dispositions=issues.map(row=>{
    const decision=decisions.get(row.id+':'+row.check);
    if(decision&&isText(decision.reason)&&isText(decision.validation)&&['resolved','external_material','unresolved'].includes(decision.verdict)&&
      (decision.verdict!=='external_material'||isText(decision.material))&&
      (decision.verdict!=='resolved'||!editByCourse.get(course.courseId)?.has(row.id)||usable.has(row.id))&&
      (decision.verdict!=='resolved'||row.check!=='math'||usable.has(row.id)))return {...row,...decision};
    if(row.status==='pending'&&row.kind==='course'&&row.check==='curriculum'&&/교재|교과서|판본/.test(row.evidence))
      return {...row,verdict:'external_material',material:'해당 과정의 2022 개정 교과서·지도서 판본과 목차',
        reason:'학년군 성취기준과 실제 학기 배치를 구분해야 합니다.',validation:'교육부 학년군 기준은 판본별 학기 배치의 증빙이 아닙니다.'};
    return {...row,verdict:'unresolved'};
  });
  const additions=course.repairs.filter(row=>row.before===null).map(row=>checkedView.records.get(row.id));
  course.correctedCandidate={
    types:[...course.types.map(fixedRecord),...additions.filter(row=>row.kind==='type').map(fixedRecord)],
    skills:[...course.skills.map(fixedRecord),...additions.filter(row=>row.kind==='skill')],
    addedRecordIds:additions.map(row=>row.id)
  };
}
function fixedRecord(original){
  const changes=state.edits[original.id];
  const item=changes?{...original,...changes}:original;
  return Object.hasOwn(item,'bookmarkAreaIds')?{...item,bookmarkAreaIdCandidate:item.bookmarkAreaIds[0]||null}:item;
}
const dispositions=courses.flatMap(row=>row.dispositions);
const distinctR22=new Set(r22Checks.map(row=>row.id));
pack.source={...prior.source,r22:{status:'compared',sha256:digest(rawRound),sourceHashes:hashes,checkRows:r22Checks.length,uniqueTypeIds:distinctR22.size,
  bookmarkCheckRows:r22Bookmarks.length,stageCheckRows:r22Levels.length,
  parentHashes:'recorded; predecessor files not supplied'}};
pack.revalidation={patchedRecords:accepted.filter(id=>model.records.has(id)).length,addedRecords:Object.keys(state.added).length,
  originalRecordIds:model.records.size,skipped,sourceIssues,r22Conflicts,r22PrerequisitePairs:prerequisiteEdges.size,
  heldR22Evidence:r22Checks.filter(row=>courseIssue(row)).map(row=>row.id),
  counts:Object.fromEntries(['resolved','external_material','unresolved'].map(verdict=>[verdict,dispositions.filter(row=>row.verdict===verdict).length]))};
readPrecisionReview(pack,model);
await writeFile(output,JSON.stringify(pack)+'\n');
console.log(JSON.stringify({bytes:(await readFile(output)).length,report:pack.revalidation,source:pack.source.r22}));

function courseIssue(row){
  const course=courses.find(value=>value.courseId===row.courseId);
  return ['pass','answer_matches'].includes(row.result)&&course.findings.some(finding=>finding.id===row.id&&finding.check==='math'&&finding.status==='issue');
}
