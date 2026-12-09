import {precisionIndex} from './taxonomy-precision.mjs';

export const reviewStorageKey = 'mnm-taxonomy-integrated-review-v1';
export const stageNames = ['개념', '유형', '심화'];
const statusNames = ['candidate', 'approved', 'rejected'];
const idPattern = /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,139}$/;
const reviewFields = ['name','unitId','conceptId','status','stage','bookmarkAreaIds','skillIds','coreSkillIds','supportSkillIds',
  'prerequisiteTypeIds','prerequisiteSkillIds','representativeQuestion','reviewedBookmarkAreaIds','scopeStatus'];
const legacyFields = ['name','unitId','conceptId','status','skillIds'];
const links = ['skillIds','coreSkillIds','supportSkillIds','prerequisiteSkillIds','prerequisiteTypeIds'];
const highCourses = {'H-ALG':'bm-h-algebra','H-D1':'bm-h-calculus1','H-CM1':'bm-h-common1','H-CM2':'bm-h-common2','H-P':'bm-h-probability'};
const unique = values => [...new Set(values)];
const plain = val => val && typeof val==='object' && !Array.isArray(val);
const same = (a,b) => JSON.stringify(a)===JSON.stringify(b);
const validId = id => typeof id==='string' && idPattern.test(id);
const validIds = ids => Array.isArray(ids)&&ids.every(validId)&&unique(ids).length===ids.length;
const text = (v,max,empty=true) => typeof v==='string'&&v.length<=max&&(empty||v.trim().length>0);
const pick = (value,keys) => Object.fromEntries(keys.filter(key=>Object.hasOwn(value,key)).map(key=>[key,value[key]]));

function representative(value){
  return plain(value) && ['prompt','answer','solutionCheck'].every(k=>text(value[k],8000)) &&
    text(value.reviewStatus,100,false) && (value.levelCandidate===undefined || text(value.levelCandidate,100))&&
    (value.diagram===undefined||plain(value.diagram)&&text(value.diagram.alt,500,false)&&
      text(value.diagram.pngBase64,100000,false)&&/^iVBORw0KGgo[A-Za-z0-9+/]+={0,2}$/.test(value.diagram.pngBase64));
}
function assertRecordFields(fields,kind){
  if(!plain(fields)||Object.keys(fields).some(k=>!reviewFields.includes(k))) throw Error('검수 항목 필드를 확인하세요.');
  for(const [key,value] of Object.entries(fields)){
    if(key==='name'&&text(value,240,false) || key==='status'&&statusNames.includes(value) ||
      key==='stage'&&['',...stageNames].includes(value) ||
      key==='scopeStatus'&&['standard','supplement','legacy_reference'].includes(value) ||
      ['unitId','conceptId'].includes(key)&&kind==='type'&&validId(value) ||
      [...links,'bookmarkAreaIds','reviewedBookmarkAreaIds'].includes(key)&&validIds(value) ||
      key==='representativeQuestion'&&kind==='type'&&representative(value)) continue;
    throw Error('검수 항목의 '+key+' 값을 확인하세요.');
  }
}

export function bookmarkCourseId(courseId){
  return highCourses[courseId]||'bm-'+courseId.toLowerCase();
}
function indexedAreas(bookmarks){
  const out=new Map();
  for(const course of bookmarks.courses){
    for(const unit of course.units){
      for(const area of unit.areas){
        if(out.has(area.id))throw Error('책갈피 ID가 중복됩니다.');
        out.set(area.id,{...area,courseId:course.id,courseName:course.name,unitName:unit.name});
      }
    }
  }
  return out;
}

export function openDataset(payload,audit,bookmarks){
  if(payload?.schemaVersion!=='integration-candidate-1'||payload.status!=='review_only'||payload.productionApproved!==false||
    !Array.isArray(payload.courses)||!Array.isArray(audit?.issues)||!same(payload.manifest,audit.courses))
    throw Error('통합 후보와 검사 보고서가 일치하지 않습니다.');
  if(!same(payload.bookmarkSource,bookmarks))throw Error('기존 책갈피 기준과 후보의 책갈피 원본이 다릅니다.');
  const areas=indexedAreas(bookmarks), courses=new Map(), units=new Map(), concepts=new Map(), records=new Map();
  const known=new Set();
  const claim=id=>{
    if(!validId(id)||known.has(id))throw Error('중복되거나 올바르지 않은 고유 ID가 있습니다.');
    known.add(id);
  };
  for(const source of payload.courses){
    const id=source.courseId, bm=bookmarks.courses.find(c=>c.id===bookmarkCourseId(id));
    claim(id);
    if(!bm||!Array.isArray(source.units)||!Array.isArray(source.types)||!Array.isArray(source.skills))
      throw Error('과정 구조를 확인하세요. '+id);
    courses.set(id,{id,name:bm.name,bookmarkId:bm.id,source});
    for(const unit of source.units){
      claim(unit.id);
      if(unit.courseId!==id||!Array.isArray(unit.topics))throw Error('대단원 구조를 확인하세요.');
      units.set(unit.id,unit);
      for(const concept of unit.topics){
        claim(concept.id);
        concepts.set(concept.id,{...concept,unitId:unit.id});
      }
    }
    for(const [kind,values] of [['type',source.types],['skill',source.skills]]){
      for(const item of values){
        claim(item.id);
        if(kind==='type'&&(item.courseId!==id||units.get(item.unitId)?.courseId!==id||
          concepts.get(item.conceptId)?.unitId!==item.unitId||!representative(item.representativeQuestion)))
          throw Error('TYPE의 단원 또는 대표 문항을 확인하세요. '+item.id);
        records.set(item.id,{...item,kind,courseId:id,status:'candidate',stage:'',
          ...(kind==='type'&&{bookmarkAreaIds:item.bookmarkAreaIdCandidate?[item.bookmarkAreaIdCandidate]:[]}),
          prerequisiteTypeIds:[],prerequisiteSkillIds:[]});
      }
    }
  }
  const totals={types:0,skills:0,representatives:0};
  for(const item of records.values()){
    if(item.kind==='skill'){totals.skills++;continue;}
    totals.types++;
    totals.representatives++;
    if(!['skillIds','coreSkillIds','supportSkillIds'].every(key=>validIds(item[key])&&item[key].every(id=>records.get(id)?.kind==='skill')))
      throw Error('SKILL 참조를 확인하세요. '+item.id);
  }
  if(!same(totals,audit.totals))throw Error('후보와 검사 보고서의 건수가 일치하지 않습니다.');
  const mapped=new Map();
  for(const [areaId,refs] of Object.entries(payload.candidateBookmarkLinks)){
    if(!areas.has(areaId)||!Array.isArray(refs)||!refs.length)throw Error('책갈피 연결 인덱스를 확인하세요.');
    const seen=new Set();
    for(const {courseId,typeId} of refs){
      const item=records.get(typeId);
      if(item?.kind!=='type'||item.courseId!==courseId||item.bookmarkAreaIdCandidate!==areaId||seen.has(typeId))
        throw Error('책갈피 연결 대상이 일치하지 않습니다. '+typeId);
      seen.add(typeId);
      mapped.set(typeId,areaId);
    }
  }
  if([...records.values()].some(item=>item.kind==='type'&&item.bookmarkAreaIdCandidate&&mapped.get(item.id)!==item.bookmarkAreaIdCandidate))
    throw Error('책갈피 연결 인덱스에 누락된 TYPE이 있습니다.');
  return {courses,units,concepts,records,areas,totals,audit,
    linkedAreas:Object.keys(payload.candidateBookmarkLinks).length,
    revision:payload.schemaVersion+'-'+payload.manifest.map(row=>row.sha256).join('.')};
}

export function emptyReview(model){
  return {schemaVersion:1,revision:model.revision,edits:{},added:{},archive:{},history:[]};
}
function legacyIndex(snapshot){
  const records=new Map(), units=new Map(), concepts=new Map(), archived=new Set();
  for(const unit of snapshot?.data?.units||[]){
    units.set(unit.id,unit);
    for(const topic of unit.topics||[])concepts.set(topic.id,topic);
  }
  for(const group of ['types','skills'])for(const row of snapshot?.data?.[group]||[])records.set(row.id,row);
  for(const entry of snapshot?.trash||[]){
    if(validId(entry?.item?.id))archived.add(entry.item.id);
    for(const row of entry?.item?.topics||[])archived.add(row.id);
  }
  return {records,units,concepts,archived};
}

export function compareLegacy(model,legacy){
  const snapshot=legacyIndex(legacy);
  const conflicts=new Map();
  let matched=0, legacyOnly=0, legacyOnlyUnits=0;
  for(const [id,item] of snapshot.records){
    const proposal=model.records.get(id);
    if(!proposal){legacyOnly++;continue;}
    matched++;
    const diffs=legacyFields.filter(key=>key!=='status'&&Object.hasOwn(item,key)&&!same(item[key],proposal[key]));
    if(diffs.length)conflicts.set(id,diffs.map(key=>({key,existing:item[key],candidate:proposal[key]})));
  }
  for(const [id,item] of snapshot.units){
    const proposal=model.units.get(id);
    if(!proposal){legacyOnlyUnits++;continue;}
    if(item.name!==proposal.name)conflicts.set(id,[{key:'name',existing:item.name,candidate:proposal.name}]);
  }
  for(const [id,item] of snapshot.concepts){
    const proposal=model.concepts.get(id);
    if(proposal&&item.name!==proposal.name)conflicts.set(id,[{key:'name',existing:item.name,candidate:proposal.name}]);
  }
  return {snapshot,conflicts,matched,legacyOnly,legacyOnlyUnits};
}

export function reviewView(model,state,legacy,bookmarkCourses,precision=null){
  const comparison=compareLegacy(model,legacy), src=comparison.snapshot;
  const official=indexedAreas({courses:bookmarkCourses});
  const areas=new Map([...model.areas].map(([id,a])=>[id,official.get(id)||{...a,archived:true}]));
  for(const [id,a] of official)areas.set(id,a);
  const overrideNames=(map,old)=>new Map([...map].map(([id,item])=>{
    const current=old.get(id);
    return [id,current?{...item,name:current.name,status:current.status}:item];
  }));
  const units=overrideNames(model.units,src.units);
  const concepts=overrideNames(model.concepts,src.concepts);
  const confirmedByType=new Map();
  for(const area of official.values()){
    for(const typeId of area.typeIds||[]){
      if(!confirmedByType.has(typeId))confirmedByType.set(typeId,[]);
      confirmedByType.get(typeId).push(area.id);
    }
  }
  const records=new Map();
  for(const [id,item] of [...model.records,...Object.entries(state.added)]){
    const old=src.records.get(id);
    const fields=old?pick(old,legacyFields):{};
    if(item.kind==='type'&&concepts.get(fields.conceptId)?.unitId!==fields.unitId){
      delete fields.unitId;
      delete fields.conceptId;
    }
    const current={...item,...fields,...state.edits[id]};
    if(!statusNames.includes(current.status))current.status='candidate';
    if(item.kind==='type'){
      const chosen=state.edits[id]?.bookmarkAreaIds;
      const confirmed=confirmedByType.get(id)||[];
      current.bookmarkAreaIds=chosen||unique([...(current.bookmarkAreaIds||[]),...confirmed]);
      current.confirmedBookmarkAreaIds=confirmed;
      current.reviewedBookmarkAreaIds=current.reviewedBookmarkAreaIds||[];
    }
    records.set(id,current);
  }
  function resolve(id){
    const visited=new Set();
    while(state.archive[id]?.into){
      if(visited.has(id))return null;
      visited.add(id);
      id=state.archive[id].into;
    }
    const item=records.get(id);
    return item&&!state.archive[id]&&!src.archived.has(id)&&!src.archived.has(item.unitId)&&!src.archived.has(item.conceptId)?id:null;
  }
  const active=[...records.values()].filter(item=>resolve(item.id)===item.id).map(item=>{
    const current={...item,unresolvedIds:[]};
    for(const field of links){
      current[field]=unique((item[field]||[]).flatMap(id=>{
        const next=resolve(id);
        const expected=field==='prerequisiteTypeIds'?'type':'skill';
        if(next&&records.get(next).kind===expected)return next===item.id?[]:[next];
        current.unresolvedIds.push(id);
        return [];
      }));
    }
    return current;
  });
  const precisionDecisions=new Map(state.history.filter(row=>row.action==='confirmPrecision')
    .map(row=>[row.ids[0],row.precision]));
  return {records,active,byId:new Map(active.map(item=>[item.id,item])),areas,units,concepts,comparison,resolve,
    precisionId:precision?.reviewId,precisionFindings:precisionIndex(precision),precisionDecisions,
    precisionRepairs:new Map((precision?.courses||[]).flatMap(row=>(row.repairs||[]).map(repair=>[repair.id,repair.fields]))),
    precisionResolved:new Set((precision?.courses||[]).flatMap(row=>(row.dispositions||[])
      .filter(decision=>decision.verdict==='resolved').map(decision=>decision.id+':'+decision.check)))};
}

export function validateReview(value,model){
  if(!plain(value)||value.schemaVersion!==1||value.revision!==model.revision||
    !['edits','added','archive'].every(key=>plain(value[key]))||!Array.isArray(value.history))
    throw Error('이 통합 데이터용 검수 백업인지 확인하세요.');
  const idKind=new Map([...model.records].map(([id,item])=>[id,item.kind]));
  for(const [id,item] of Object.entries(value.added)){
    if(!plain(item)||!validId(id)||item.id!==id||idKind.has(id)||!model.courses.has(item.courseId)||!['type','skill'].includes(item.kind)||!text(item.name,240,false))
      throw Error('추가 항목의 ID 또는 과정이 올바르지 않습니다.');
    assertRecordFields(pick(item,reviewFields),item.kind);
    if(item.kind==='type'&&(model.units.get(item.unitId)?.courseId!==item.courseId||model.concepts.get(item.conceptId)?.unitId!==item.unitId))
      throw Error('추가 TYPE의 단원과 개념을 확인하세요.');
    idKind.set(id,item.kind);
  }
  for(const [id,edit] of Object.entries(value.edits)){
    if(!idKind.has(id))throw Error('수정 항목의 ID가 존재하지 않습니다.');
    assertRecordFields(edit,idKind.get(id));
    if(edit.unitId||edit.conceptId){
      const item={...(model.records.get(id)||value.added[id]),...edit};
      if(model.units.get(item.unitId)?.courseId!==item.courseId||model.concepts.get(item.conceptId)?.unitId!==item.unitId)
        throw Error('수정한 TYPE의 단원과 개념을 확인하세요.');
    }
  }
  for(const [id,archive] of Object.entries(value.archive)){
    const courseId=key=>(model.records.get(key)||value.added[key])?.courseId;
    if(!idKind.has(id)||!plain(archive)||!['delete','merge'].includes(archive.action)||
      (archive.action==='merge'&&(!idKind.has(archive.into)||idKind.get(archive.into)!==idKind.get(id)||courseId(id)!==courseId(archive.into))))
      throw Error('삭제·병합 기록의 ID를 확인하세요.');
    const seen=new Set([id]); let next=archive.into;
    while(next){
      if(seen.has(next))throw Error('병합 연결이 서로 순환합니다.');
      seen.add(next);
      next=value.archive[next]?.into;
    }
  }
  if(!value.history.every(entry=>plain(entry)&&text(entry.action,80,false)&&text(entry.at,60,false)&&validIds(entry.ids)&&entry.ids.every(id=>idKind.has(id))))
    throw Error('수정 기록이 올바르지 않습니다.');
  for(const entry of value.history.filter(row=>row.action==='confirmPrecision')){
    const decision=entry.precision;
    if(entry.ids.length!==1||!plain(decision)||!/^[a-f0-9]{64}$/.test(decision.reviewId)||
      !text(decision.note,500,false)||!text(decision.record,150000,false))throw Error('정밀 검수 확인 기록을 확인하세요.');
  }
  return value;
}

function checkConnections(item,view){
  if(item.kind==='type'){
    if(view.units.get(item.unitId)?.courseId!==item.courseId||view.concepts.get(item.conceptId)?.unitId!==item.unitId)
      throw Error('해당 과정의 대단원과 개념을 확인하세요.');
    if(item.bookmarkAreaIds.some(id=>view.areas.get(id)?.courseId!==bookmarkCourseId(item.courseId)||view.areas.get(id).archived))
      throw Error('해당 과정의 활성 책갈피 영역을 확인하세요.');
  }
  for(const field of links){
    const expected=field==='prerequisiteTypeIds'?'type':'skill';
    if((item[field]||[]).some(id=>view.byId.get(id)?.kind!==expected||id===item.id))
      throw Error('연결할 TYPE·SKILL ID를 확인하세요.');
  }
  const predecessors=[...(item.prerequisiteTypeIds||[]),...(item.prerequisiteSkillIds||[])], visited=new Set();
  while(predecessors.length){
    const id=predecessors.pop();
    if(id===item.id)throw Error('선수학습 연결이 서로 순환합니다.');
    if(visited.has(id))continue;
    visited.add(id);
    const parent=view.byId.get(id);
    predecessors.push(...(parent?.prerequisiteTypeIds||[]),...(parent?.prerequisiteSkillIds||[]));
  }
}

function precisionSnapshot(item){
  return JSON.stringify({...pick(item,['name','unitId','conceptId','stage',...links,'bookmarkAreaIds']),
    question:pick(item.representativeQuestion||{},['prompt','answer','solutionCheck','diagram'])});
}

export function outstandingPrecision(item,view){
  const repaired=view.precisionRepairs.get(item.id);
  const matches=repaired&&Object.entries(repaired).every(([key,value])=>
    same(repairComparable(key,item[key]),repairComparable(key,value)));
  const issues=(view.precisionFindings.get(item.id)||[]).filter(finding=>finding.status==='issue'&&
    (!matches||!view.precisionResolved.has(item.id+':'+finding.check)));
  if(!issues.length)return [];
  const saved=view.precisionDecisions.get(item.id);
  return saved?.reviewId===view.precisionId&&saved.record===precisionSnapshot(item)?[]:issues;
}

export function approvalProblem(item,view){
  if(['supplement','legacy_reference'].includes(item.scopeStatus))return '정규 진단에서 제외된 분류입니다.';
  if(item.unresolvedIds?.length)return '삭제되었거나 없는 TYPE·SKILL 연결을 수정하세요.';
  if(item.kind==='type'&&!item.bookmarkAreaIds.length)return '책갈피 영역을 연결한 뒤 승인하세요.';
  if(outstandingPrecision(item,view).length)return '정밀 검수 지적을 검토하고 처리 근거를 기록하세요.';
  try{checkConnections(item,view);return '';}catch(error){return error.message;}
}

function repairComparable(field,value){
  return field==='representativeQuestion'&&value?pick(value,['prompt','answer','solutionCheck','levelCandidate','diagram']):value;
}

export function applyCandidateRepairs(model,state,view,pack){
  const next=structuredClone(state), accepted=[], skipped=[], byId=new Map(view.byId), originalEdits={};
  const list=(pack?.courses||[]).flatMap(course=>course.repairs||[]).slice().sort((a,b)=>
    Number(b.before===null)-Number(a.before===null)||(a.kind===b.kind?0:a.kind==='skill'?-1:1));
  for(const change of list){
    const {id,kind,courseId,before,fields}=change, original=model.records.get(id), current=byId.get(id);
    if(before===null&&view.records.has(id)||before!==null&&(!current||current.status!=='candidate')){
      skipped.push({id,reason:'기존 승인·반려·보관 또는 작성 기록을 유지했습니다.'});
      continue;
    }
    try{
      if(Object.keys(fields).some(key=>['status','reviewedBookmarkAreaIds'].includes(key)))throw Error('승인 상태를 교정 데이터로 변경할 수 없습니다.');
      const patch=structuredClone(fields);
      assertRecordFields(patch,kind);
      if(before!==null){
        const matches=(record,value,key)=>same(repairComparable(key,record[key]),repairComparable(key,value[key]));
        if(Object.keys(fields).some(key=>!matches(original,before,key)))throw Error('원본 필드가 교정 기준과 다릅니다.');
        if(Object.keys(fields).every(key=>matches(current,fields,key))){
          skipped.push({id,reason:'같은 교정이 반영되어 있습니다.'});continue;
        }
        if(Object.keys(fields).some(key=>!matches(current,before,key)))throw Error('기존 편집과 충돌합니다.');
      }
      if(patch.representativeQuestion)patch.representativeQuestion={...(current?.representativeQuestion||{}),
        ...patch.representativeQuestion,reviewStatus:'pending_director_review'};
      if(patch.bookmarkAreaIds&&before!==null)patch.reviewedBookmarkAreaIds=[];
      const updated={...current,...patch,id,courseId,kind,status:'candidate'};
      if(!updated.name)throw Error('추가할 명칭을 확인하세요.');
      checkConnections(updated,{...view,byId});
      byId.set(id,updated);
      if(before===null)next.added[id]=updated;
      else next.edits[id]={...next.edits[id],...patch,status:'candidate'};
      originalEdits[id]=current?pick(current,Object.keys(fields)):{added:false};
      accepted.push(id);
    }catch(error){skipped.push({id,reason:error.message});}
  }
  if(accepted.length)next.history.push({action:'applyCandidateRepairs',ids:accepted,at:new Date().toISOString(),before:originalEdits,
    sourceReviewId:pack.reviewId});
  return {state:validateReview(next,model),accepted,skipped};
}

export function applyReview(model,state,view,command,{idFactory=()=>crypto.randomUUID(),now=()=>new Date().toISOString()}={}){
  const next=structuredClone(state), at=now(), before={}, ids=[];
  const item=view.byId.get(command.id), action=command.action;
  let precision;
  const edit=(record,fields)=>{
    assertRecordFields(fields,record.kind);
    before[record.id]=pick(record,Object.keys(fields));
    next.edits[record.id]={...next.edits[record.id],...fields};
    ids.push(record.id);
  };
  const add=(kind,courseId,fields)=>{
    const id=courseId+'-'+kind.toUpperCase()+'-'+idFactory();
    if(view.records.has(id)||next.added[id])throw Error('이미 사용된 고유 ID입니다.');
    const value={...fields,name:fields.name,status:'candidate',kind,courseId,id};
    assertRecordFields(pick(value,reviewFields),kind);
    checkConnections(value,view);
    next.added[id]=value;
    ids.push(id);
  };
  if(action==='add'){
    add(command.kind,command.courseId,command.fields);
  }else if(action==='approve'||action==='reopen'||action==='reject'){
    const applicable=unique(command.ids||[command.id]).map(id=>view.byId.get(id)).filter(Boolean);
    if(!applicable.length)throw Error('선택한 검수 항목이 없습니다.');
    for(const target of applicable){
      if(action==='approve'){
        const problem=approvalProblem(target,view);
        if(problem)throw Error(target.name+' · '+problem);
      }
      edit(target,{status:{approve:'approved',reopen:'candidate',reject:'rejected'}[action]});
    }
  }else if(action==='restore'){
    const archived=next.archive[command.id];
    if(!archived)throw Error('복구할 항목이 없습니다.');
    before[command.id]=archived;
    delete next.archive[command.id];
    const restored=view.records.get(command.id);
    edit(restored,{status:'candidate'});
    before[command.id]={archive:archived,status:restored.status};
  }else{
    if(!item)throw Error('수정할 검수 항목을 찾지 못했습니다.');
    if(action==='edit'){
      const fields=pick(command.fields,reviewFields.filter(key=>!['status','reviewedBookmarkAreaIds'].includes(key)));
      if(fields.representativeQuestion){
        const previous=item.representativeQuestion;
        fields.representativeQuestion={...previous,...fields.representativeQuestion,
          reviewStatus:same(pick(fields.representativeQuestion,['prompt','answer','solutionCheck']),pick(previous||{},['prompt','answer','solutionCheck']))?
            previous?.reviewStatus||'pending_director_review':'pending_director_review'};
      }
      if(fields.bookmarkAreaIds&&!same(fields.bookmarkAreaIds,item.bookmarkAreaIds))fields.reviewedBookmarkAreaIds=[];
      checkConnections({...item,...fields},view);
      edit(item,{...fields,status:'candidate'});
    }else if(action==='confirmPrecision'){
      const note=command.note?.trim();
      if(!outstandingPrecision(item,view).length||!text(note,500,false))throw Error('정밀 검수 지적의 처리 근거를 입력하세요.');
      precision={reviewId:view.precisionId,record:precisionSnapshot(item),note};
      ids.push(item.id);
    }else if(action==='verifyRepresentative'){
      const question=item.representativeQuestion;
      if(!question||!['prompt','answer','solutionCheck'].every(key=>question[key].trim()))
        throw Error('대표 문항, 정답, 핵심 풀이를 먼저 입력하세요.');
      if(command.verified&&outstandingPrecision(item,view).some(finding=>finding.check==='math'))
        throw Error('독립 풀이·조건 지적을 처리한 뒤 대표 문항을 승인하세요.');
      edit(item,{representativeQuestion:{...question,reviewStatus:command.verified?'approved':'pending_director_review'}});
    }else if(action==='verifyBookmarks'){
      if(item.kind!=='type'||!item.bookmarkAreaIds.length)throw Error('저장된 책갈피 연결이 없습니다.');
      checkConnections(item,view);
      edit(item,{reviewedBookmarkAreaIds:command.verified?[...item.bookmarkAreaIds]:[]});
    }else if(action==='delete'||action==='merge'){
      if(action==='merge'){
        const into=view.byId.get(command.into);
        if(!into||into.id===item.id||into.kind!==item.kind||into.courseId!==item.courseId)throw Error('같은 과정과 분류의 병합 대상을 선택하세요.');
        const fields={status:'candidate'};
        for(const field of links){
          fields[field]=unique([...(into[field]||[]),...(item[field]||[])]).filter(id=>id!==item.id&&id!==into.id);
        }
        if(into.kind==='type'){
          fields.bookmarkAreaIds=unique([...into.bookmarkAreaIds,...item.bookmarkAreaIds]);
          fields.reviewedBookmarkAreaIds=[];
        }
        const redirected=new Map();
        for(const [id,row] of view.byId){
          if(id===item.id)continue;
          const resolved=id===into.id?{...row,...fields}:{...row};
          for(const field of links){
            resolved[field]=unique((resolved[field]||[]).map(ref=>ref===item.id?into.id:ref))
              .filter(ref=>ref!==id);
          }
          redirected.set(id,resolved);
        }
        checkConnections(redirected.get(into.id),{...view,byId:redirected});
        edit(into,fields);
      }
      before[item.id]={archive:null};
      next.archive[item.id]={action,at,...(action==='merge'&&{into:command.into})};
      ids.push(item.id);
    }else if(action==='split'){
      edit(item,{name:command.first,status:'candidate'});
      const inherited=pick(item,['unitId','conceptId','stage','bookmarkAreaIds','skillIds','coreSkillIds','supportSkillIds','prerequisiteTypeIds','prerequisiteSkillIds']);
      add(item.kind,item.courseId,{...inherited,name:command.second,
        ...(item.kind==='type'&&{representativeQuestion:{origin:'review_added',prompt:'',answer:'',solutionCheck:'',reviewStatus:'pending_director_review'}})});
    }else throw Error('지원하지 않는 검수 작업입니다.');
  }
  next.history.push({action,ids:unique(ids),at,before,...(precision&&{precision})});
  return validateReview(next,model);
}

export function reviewBackup(state,legacy){
  return {dataset:'mnm-taxonomy-integrated-review',state,legacy};
}
export function restoreBackup(value,model){
  if(value?.dataset!=='mnm-taxonomy-integrated-review')throw Error('통합 검수 JSON 백업을 선택하세요.');
  if(value.legacy){
    if(!plain(value.legacy)||!plain(value.legacy.data)||!Array.isArray(value.legacy.trash)||
      !['units','types','skills'].every(key=>Array.isArray(value.legacy.data[key])&&value.legacy.data[key].every(row=>plain(row)&&validId(row.id)))||
      !value.legacy.data.units.every(unit=>Array.isArray(unit.topics)&&unit.topics.every(row=>plain(row)&&validId(row.id))))
      throw Error('기존 검수의 백업 구조를 확인하세요.');
  }
  return {state:validateReview(value.state,model),legacy:value.legacy||null};
}

export function approvedExport(model,view){
  const approved=view.active.filter(item=>item.status==='approved'&&!approvalProblem(item,view));
  const ids=new Set(approved.map(item=>item.id));
  const records=approved.map(item=>{
    const fields=pick(item,['id','courseId','kind','name','unitId','conceptId','stage','status']);
    for(const key of links)fields[key]=(item[key]||[]).filter(id=>ids.has(id));
    if(item.kind==='type'){
      const checked=new Set([...item.confirmedBookmarkAreaIds,...item.reviewedBookmarkAreaIds]);
      fields.bookmarkAreaIds=item.bookmarkAreaIds.filter(id=>checked.has(id)&&view.areas.get(id)?.status==='approved');
      if(item.representativeQuestion?.reviewStatus==='approved'&&!item.representativeQuestion.diagram)
        fields.representativeQuestion=item.representativeQuestion;
    }
    return fields;
  });
  return {schemaVersion:1,dataset:'mnm-taxonomy-approved-transfer',productionApproved:false,sourceRevision:model.revision,
    courses:[...model.courses.values()].map(({id,name})=>({id,name})),records,
    mergedIds:Object.fromEntries([...view.records.keys()].flatMap(id=>{
      const target=view.resolve(id);
      return target&&target!==id&&ids.has(target)?[[id,target]]:[];
    }))};
}
