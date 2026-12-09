import {createHash} from 'node:crypto';
import {readFile,readdir,writeFile} from 'node:fs/promises';
import {resolve} from 'node:path';
import {compareLegacy,openDataset} from '../taxonomy-integration.mjs';
import {readPrecisionReview} from '../taxonomy-precision.mjs';

const [evidenceDir,approvedBookmarksFile,output]=process.argv.slice(2);
if(!output)throw Error('Usage: node scripts/build-precision-review.mjs EVIDENCE_DIR APPROVED_BOOKMARKS_JSON OUTPUT');
const parsed=async file=>JSON.parse(await readFile(file,'utf8'));
const base=file=>new URL('../'+file,import.meta.url);
const candidateFile=base('mnm-taxonomy-integrated-candidate.json');
const [candidate,audit,seed,approvedBookmarks,legacyPage]=await Promise.all([
  parsed(candidateFile),parsed(base('mnm-taxonomy-integration-audit.json')),parsed(base('mnm-bookmark-areas-v1.json')),
  parsed(approvedBookmarksFile),readFile(base('index.html'),'utf8')
]);
const model=openDataset(candidate,audit,seed);
const legacySeed=JSON.parse(legacyPage.match(/const seed=(.+?);const extension=/s)[1]);
const extension=JSON.parse(legacyPage.match(/const extension=(.+?);const key=/s)[1]);
legacySeed.units=legacySeed.units.map(unit=>extension.units.find(next=>next.id===unit.id)||unit);
const legacyComparison=compareLegacy(model,{data:{...legacySeed,types:extension.types,skills:extension.skills},trash:[]});
const byCourse=new Map(), evidenceErrors=[], supplementalCorrections=[];
const hash=value=>createHash('sha256').update(value).digest('hex');
const candidateSha256=hash(await readFile(candidateFile));
const evidenceFiles=(await readdir(evidenceDir)).filter(name=>name.endsWith('.json'));
for(const filename of evidenceFiles){
  let input;
  try{input=await parsed(resolve(evidenceDir,filename));}
  catch(error){evidenceErrors.push({file:filename,error:error.message});continue;}
  if(input.dataset==='mnm-elementary-math-correction-proposals'){
    if(input.sourceSha256===candidateSha256&&input.productionApproved===false&&Array.isArray(input.proposals)){
      supplementalCorrections.push(...input.proposals);
    }else evidenceErrors.push({file:filename,error:'교정안의 원본 또는 형식 불일치'});
    continue;
  }
  if(!input.courses||Array.isArray(input.courses)){
    evidenceErrors.push({file:filename,error:'과정별 검수 기록을 확인하세요.'});
    continue;
  }
  for(const [id,rows] of Object.entries(input.courses)){
    if(!model.courses.has(id)||byCourse.has(id)||!Array.isArray(rows?.findings)){
      evidenceErrors.push({file:filename,courseId:id,error:'알 수 없거나 중복된 과정 또는 잘못된 검수 기록'});
      continue;
    }
    try{
      readPrecisionReview({dataset:'mnm-taxonomy-full-review',schemaVersion:1,productionApproved:false,sourceRevision:model.revision,
        reviewId:'0'.repeat(64),courses:[...model.courses.keys()].map(courseId=>({courseId,findings:courseId===id?rows.findings:[]}))},model);
      byCourse.set(id,rows);
    }catch(error){evidenceErrors.push({file:filename,courseId:id,error:error.message});}
  }
}

const normalize=value=>value.normalize('NFKC').trim().replace(/\s+/g,' ').toLowerCase();
function repeated(rows,get){
  const groups=new Map();
  for(const item of rows){
    const key=normalize(get(item));
    if(!key)continue;
    if(!groups.has(key))groups.set(key,[]);
    groups.get(key).push(item.id);
  }
  return [...groups].filter(([,ids])=>ids.length>1).map(([label,ids])=>({label,ids}));
}
function bookmarkIndex(value){
  return new Map(value.courses.flatMap(course=>course.units.flatMap(unit=>unit.areas.map(area=>[area.id,{...area,courseId:course.id,unitId:unit.id}]))));
}
if(approvedBookmarks.dataset!=='mnm-bookmark-areas-approved'||approvedBookmarks.courses.length!==model.courses.size)
  throw Error('승인 책갈피 참조본의 과정 수를 확인하세요.');
const oldAreas=bookmarkIndex(seed), currentAreas=bookmarkIndex(approvedBookmarks);
const changedAreaIds=[...currentAreas].filter(([id,row])=>oldAreas.has(id)&&oldAreas.get(id).name!==row.name).map(([id])=>id);
const measure=(findings,kind,check,total)=>{
  const assessed=findings.filter(row=>row.kind===kind&&row.check===check);
  const verified=assessed.filter(row=>row.status==='verified').length;
  const issues=assessed.filter(row=>row.status==='issue').length;
  return {total,assessed:verified+issues,verified,issues,pending:total-verified-issues};
};

const corrections=[
  ['E6-2-DRAFT-U04-C01-T06','A는 12개, B는 18개이다. A에 6개를 더하고 B는 그대로 두었을 때 새 비 A:B를 가장 간단한 자연수의 비로 나타내시오.','1:1','A는 12+6=18개이고 B는 18개이다. 18:18의 두 항을 18로 나누면 1:1이다.'],
  ['M1-2-DRAFT-U04-C04-T06','수평 단면의 넓이가 항상 20 cm²인 수직 벽 용기에 물 100 cm³를 넣었다. 물의 높이를 구하시오.','5 cm','물의 부피는 일정한 단면적 20 cm²와 높이의 곱이므로 100÷20=5 cm이다.'],
  ['M1-2-DRAFT-U05-C02-T01','줄기와 잎 그림에서 십의 자리 줄기 2에 일의 자리 잎 1, 4, 8이 있다. 이 줄기에 속한 자료 중 최댓값을 구하시오.','28','자료는 21, 24, 28이며 셋 중 가장 큰 수는 28이다.'],
  ['M2-2-DRAFT-U01-C01-EXT013','둘레가 30이고 내접원 반지름이 2인 삼각형의 넓이를 구하시오.','30','내심과 세 꼭짓점을 연결하면 높이가 2인 삼각형 세 개로 나뉜다. 넓이 합은 1/2×30×2=30이다. 변의 길이 5, 12, 13인 직각삼각형이 주어진 조건을 만족한다.'],
  ['M2-2-DRAFT-U02-C01-EXT001','평행사변형 ABCD의 대각선 AC와 BD의 교점을 O라 하자. BO=4일 때 BD의 길이를 구하시오.','8','대각선은 서로를 이등분하므로 BO=OD=4이다. BD=BO+OD=8이다.'],
  ['M2-2-DRAFT-U03-C01-EXT006','삼각형 ABC에서 D는 변 AB 위, E는 변 AC 위에 있고 DE∥BC이다. AD=3, DB=6, AE=5일 때 EC를 구하시오.','10','닮음으로 AD:AB=AE:AC=1:3이다. AC=15이고 EC=AC−AE=10이다.'],
  ['H-CM2-NEW-U02-C08-T01','임의의 두 홀수의 합이 짝수임을 정수 문자를 이용하여 증명하시오.','두 홀수를 2m+1, 2n+1(m,n은 정수)로 쓰면 합은 2(m+n+1)이다. m+n+1은 정수이므로 합은 짝수이다.','홀수의 일반형을 두 개 쓰고 합을 2의 정수배로 인수분해한다.'],
  ['H-CM2-NEW-U03-C05-T02','1/x+1/(x+1)을 하나의 분수로 나타내고 식이 정의되지 않는 실수 x의 값을 모두 구하시오.','(2x+1)/(x(x+1)), 정의되지 않는 값: 0, −1','공통분모는 x(x+1)이다. 분자는 (x+1)+x=2x+1이고 원래 각 분모가 0인 x=0, −1은 제외한다.']
];
const proposalById=new Map(corrections.map(([id,prompt,answer,solutionCheck])=>{
  const original=model.records.get(id)?.representativeQuestion;
  if(!original)throw Error('수정 후보의 기존 ID가 없습니다. '+id);
  const from={prompt:original.prompt,answer:original.answer,solutionCheck:original.solutionCheck};
  return [id,{id,from,fields:{prompt,answer,solutionCheck},status:'pending_director_review'}];
}));
for(const entry of supplementalCorrections){
  const id=entry.typeId, row=model.records.get(id);
  if(proposalById.has(id))continue;
  const original=row?.representativeQuestion;
  const changes=entry.proposedFields;
  const from=original&&{prompt:original.prompt,answer:original.answer,solutionCheck:original.solutionCheck};
  const fields={...from};
  if(row?.courseId!==entry.courseId||!from||!changes||!Object.entries(changes).every(([name,change])=>{
    const key=name.replace(/^representativeQuestion\./,'');
    if(!Object.hasOwn(from,key)||!change||from[key]!==change.before||typeof change.after!=='string'||!change.after.trim())return false;
    fields[key]=change.after;
    return true;
  })){
    evidenceErrors.push({courseId:entry.courseId,id,error:'교정안과 원본 필드 불일치'});
    continue;
  }
  proposalById.set(id,{id,from,fields,status:'pending_director_review'});
}

const courses=candidate.courses.map(source=>{
  const subjectIds=new Set([...source.types,...source.skills].map(row=>row.id));
  const evidence=byCourse.get(source.courseId);
  const findings=(evidence?.findings||[]).slice().sort((a,b)=>a.id.localeCompare(b.id)||a.check.localeCompare(b.check));
  const used=new Set(source.types.flatMap(row=>[...row.skillIds,...row.coreSkillIds,...row.supportSkillIds]));
  const linkedIds=source.types.map(type=>type.bookmarkAreaIdCandidate).filter(Boolean);
  return {...source,
    counts:{types:source.types.length,skills:source.skills.length,representatives:source.types.length},findings,
    proposedChanges:evidence?.proposedChanges||[],prerequisiteProposals:evidence?.prerequisiteProposals||[],
    review:{math:measure(findings,'type','math',source.types.length),typeSkillAlignment:measure(findings,'type','alignment',source.types.length),
      skillReview:measure(findings,'skill','alignment',source.skills.length)},
    structural:{unlinkedTypeIds:source.types.filter(row=>!row.bookmarkAreaIdCandidate).map(row=>row.id),
      unreferencedSkillIds:source.skills.filter(row=>!used.has(row.id)).map(row=>row.id),
      duplicateTypeNames:repeated(source.types,row=>row.name),duplicateSkillNames:repeated(source.skills,row=>row.name),
      identicalPrompts:repeated(source.types,row=>row.representativeQuestion.prompt),
      changedBookmarkReferences:[...new Set(linkedIds.filter(id=>changedAreaIds.includes(id)))],
      missingApprovedBookmarkIds:[...new Set(linkedIds.filter(id=>!currentAreas.has(id)))],
      prerequisiteEdges:[...source.types,...source.skills].reduce((count,row)=>count+(row.prerequisiteTypeIds?.length||0)+(row.prerequisiteSkillIds?.length||0),0)},
    corrections:[...proposalById.values()].filter(row=>subjectIds.has(row.id)&&findings.some(item=>item.id===row.id&&item.check==='math'&&item.status==='issue'))};
});
const totals=Object.fromEntries(['math','typeSkillAlignment','skillReview'].map(check=>[check,
  Object.fromEntries(['total','assessed','verified','issues','pending'].map(key=>[key,courses.reduce((n,course)=>n+course.review[check][key],0)]))]));
const pack={schemaVersion:1,dataset:'mnm-taxonomy-full-review',productionApproved:false,sourceRevision:model.revision,
  reviewId:hash(JSON.stringify({bookmarkRevision:approvedBookmarks.seedRevision,
    courses:courses.map(({courseId,findings,corrections})=>({courseId,findings,corrections}))})),
  source:{integratedCandidateSha256:candidateSha256,r22:{status:'missing'},
    officialCurriculum:'교육부 고시 제2022-33호 별책 8 수학과 교육과정',bookmarkRevision:approvedBookmarks.seedRevision},
  coverage:{courses:model.courses.size,...model.totals,...totals,allCriterionCompleted:null},
  previewComparison:{matchingRecordIds:legacyComparison.matched,legacyOnlyRecordCount:legacyComparison.legacyOnly,
    legacyOnlyUnitIds:[...legacyComparison.snapshot.units.keys()].filter(id=>!model.units.has(id)),
    differences:Object.fromEntries(legacyComparison.conflicts),scope:'committed seed only; browser approval history is owner-controlled'},
  bookmarkComparison:{originalCount:oldAreas.size,approvedCount:currentAreas.size,addedAreaIds:[...currentAreas.keys()].filter(id=>!oldAreas.has(id)),
    removedAreaIds:[...oldAreas.keys()].filter(id=>!currentAreas.has(id)),changedAreaIds},
  bookmarkReference:approvedBookmarks,originalAudit:audit.issues,evidenceErrors,
  sharedPrompts:repeated(courses.flatMap(course=>course.types),row=>row.representativeQuestion.prompt),courses};
readPrecisionReview(pack,model);
await writeFile(output,JSON.stringify(pack,null,2)+'\n');
console.log(JSON.stringify({coverage:pack.coverage,correctionCount:courses.reduce((n,course)=>n+course.corrections.length,0)}));
