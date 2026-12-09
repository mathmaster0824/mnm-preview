export const precisionStorageKey='mnm-taxonomy-precision-evidence-v1';

export const precisionChecks={math:'독립 풀이·조건',alignment:'TYPE·SKILL 적합성',curriculum:'교육과정',
  duplicate:'중복',bookmark:'책갈피',prerequisite:'선수학습',stage:'학습 단계',coverage:'분류 누락'};

const validRepairId=id=>typeof id==='string'&&/^[A-Za-z0-9][A-Za-z0-9_.:-]{0,139}$/.test(id);

function readRepairs(value,courseId,model){
  if(value===undefined)return [];
  if(!Array.isArray(value))throw Error('검산 교정본의 수정 이력을 확인하세요.');
  const used=new Set();
  return value.map(entry=>{
    const {id,kind,before,fields,reason,validation}=entry||{};
    const subject=model.records.get(id);
    if(!validRepairId(id)||used.has(id)||!['type','skill'].includes(kind)||
      !fields||typeof fields!=='object'||Array.isArray(fields)||!Object.keys(fields).length||
      (before===null?Boolean(subject):!subject||subject.kind!==kind||subject.courseId!==courseId||!before||typeof before!=='object'||Array.isArray(before))||
      !boundedText(reason,4000)||!boundedText(validation,6000))throw Error('교정본의 원본 ID 또는 재검증 근거를 확인하세요. '+id);
    used.add(id);
    return {id,courseId,kind,before,fields,reason,validation};
  });
}

function boundedText(value,limit){
  return typeof value==='string'&&value.trim().length>0&&value.length<=limit;
}

function readBookmarkReference(input,model){
  if(input===undefined||input===null)return null;
  if(input.dataset!=='mnm-bookmark-areas-approved'||input.schemaVersion!==1||
    !boundedText(input.seedRevision,150)||input.courses?.length!==model.courses.size)
    throw Error('승인 책갈피 참조본의 형식을 확인하세요.');
  const courseIds=new Set([...model.courses.values()].map(course=>course.bookmarkId));
  const areas=new Set(),units=new Set();
  const courses=input.courses.map(course=>{
    if(!courseIds.delete(course.id)||!boundedText(course.name,200)||!Array.isArray(course.units))
      throw Error('승인 책갈피 참조본의 과정을 확인하세요.');
    return {id:course.id,name:course.name,units:course.units.map(unit=>{
      if(typeof unit.id!=='string'||!unit.id.startsWith(course.id+'-u')||units.has(unit.id)||!boundedText(unit.name,200)||!Array.isArray(unit.areas))
        throw Error('승인 책갈피 참조본의 단원을 확인하세요.');
      units.add(unit.id);
      return {id:unit.id,name:unit.name,order:unit.order,areas:unit.areas.map(area=>{
        if(typeof area.id!=='string'||!area.id.startsWith(unit.id+'-a')||areas.has(area.id)||area.status!=='approved'||!boundedText(area.name,200))
          throw Error('승인 책갈피 참조본의 학습 영역을 확인하세요.');
        areas.add(area.id);
        return {id:area.id,name:area.name,order:area.order,status:'approved',typeIds:[]};
      })};
    })};
  });
  if([...model.areas.keys()].some(id=>!areas.has(id)))throw Error('기존 책갈피 ID를 모두 보존한 참조본을 선택하세요.');
  return {dataset:input.dataset,schemaVersion:1,seedRevision:input.seedRevision,courses};
}

export function readPrecisionReview(input,model){
  if(input?.dataset!=='mnm-taxonomy-full-review'||input.schemaVersion!==1||input.productionApproved!==false||
    input.sourceRevision!==model.revision||!/^[a-f0-9]{64}$/.test(input.reviewId)||!Array.isArray(input.courses)||
    input.courses.length!==model.courses.size)throw Error('현재 통합 원본과 일치하는 17개 과정 정밀 검수 JSON을 선택하세요.');
  const courses=[],sourceIds=new Set();
  for(const row of input.courses){
    const src=model.courses.get(row?.courseId)?.source;
    if(!src||sourceIds.has(row.courseId)||!Array.isArray(row.findings))throw Error('정밀 검수 과정 ID를 확인하세요.');
    sourceIds.add(row.courseId);
    const seen=new Set();
    const findings=row.findings.map(finding=>{
      const {id,kind,check,status,evidence,suggestion}=finding||{};
      const subject=model.records.get(id);
      const courseScope=id===row.courseId||model.units.get(id)?.courseId===row.courseId||
        model.units.get(model.concepts.get(id)?.unitId)?.courseId===row.courseId;
      if((kind==='course'?!courseScope:!subject||subject.kind!==kind||subject.courseId!==row.courseId)||
        !Object.hasOwn(precisionChecks,check)||!['verified','issue','pending'].includes(status)||
        !boundedText(evidence,4000)||(suggestion!==undefined&&!boundedText(suggestion,2000)))
        throw Error('정밀 검수 근거 또는 ID를 확인하세요. '+(id||row.courseId));
      const key=id+':'+check;
      if(seen.has(key))throw Error('같은 항목의 정밀 검수 기록이 반복됩니다. '+id);
      seen.add(key);
      return {id,kind,check,status,evidence,...(suggestion&&{suggestion})};
    });
    const corrected=new Set();
    const corrections=(row.corrections||[]).map(correction=>{
      const {id,from,fields}=correction||{};
      const subject=model.records.get(id);
      const keys=['prompt','answer','solutionCheck'];
      if(subject?.kind!=='type'||subject.courseId!==row.courseId||corrected.has(id)||
        !findings.some(finding=>finding.id===id&&finding.check==='math'&&finding.status==='issue')||
        !keys.every(key=>typeof from?.[key]==='string'&&from[key]===subject.representativeQuestion[key]&&boundedText(fields?.[key],8000)))
        throw Error('대표 문항 수정 후보를 확인하세요. '+id);
      corrected.add(id);
      return {id,from:Object.fromEntries(keys.map(key=>[key,from[key]])),fields:Object.fromEntries(keys.map(key=>[key,fields[key]]))};
    });
    const dispositions=(row.dispositions||[]).map(entry=>{
      const {id,check,verdict,reason,validation,material}=entry||{};
      if(!seen.has(id+':'+check)||!['resolved','external_material','unresolved'].includes(verdict)||
        (verdict!=='unresolved'&&(!boundedText(reason,4000)||!boundedText(validation,6000)))||
        (verdict==='external_material'&&!boundedText(material,3000)))throw Error('정밀 검수 처리 근거를 확인하세요. '+id);
      return {id,check,verdict,reason,validation,material};
    });
    courses.push({courseId:row.courseId,findings,corrections,repairs:readRepairs(row.repairs,row.courseId,model),dispositions});
  }
  return {dataset:input.dataset,schemaVersion:1,productionApproved:false,sourceRevision:input.sourceRevision,reviewId:input.reviewId,courses,
    bookmarkReference:readBookmarkReference(input.bookmarkReference,model)};
}

export function precisionBookmarks(reference,local,seed){
  if(!reference)return local||seed;
  if(!local)return reference.courses;
  const retained=new Set(local.flatMap(course=>course.units.flatMap(unit=>[
    ...unit.areas.map(area=>area.id),...(unit.archived||[]).map(entry=>entry.area.id)
  ])));
  return local.map(course=>{
    const approved=reference.courses.find(row=>row.id===course.id);
    const additional=unit=>unit.areas.filter(area=>!retained.has(area.id));
    const byUnit=new Map(approved.units.map(unit=>[unit.id,unit]));
    const localUnits=new Set(course.units.map(unit=>unit.id));
    return {...course,units:[...course.units.map(unit=>({...unit,areas:[...unit.areas,...(byUnit.has(unit.id)?additional(byUnit.get(unit.id)):[])]})),
      ...approved.units.filter(unit=>!localUnits.has(unit.id)).map(unit=>({...unit,areas:additional(unit)}))]};
  });
}

export function precisionIndex(data){
  const records=new Map();
  for(const course of data?.courses||[])for(const finding of course.findings){
    if(!records.has(finding.id))records.set(finding.id,[]);
    records.get(finding.id).push(finding);
  }
  return records;
}
