import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {applyCandidateRepairs,approvedExport,emptyReview,openDataset,reviewView} from '../taxonomy-integration.mjs';
import {precisionBookmarks,readPrecisionReview} from '../taxonomy-precision.mjs';

const path=process.argv[2];
if(!path)throw Error('Usage: node scripts/verify-round2-candidate.mjs CORRECTED_CANDIDATE');
const files=['mnm-taxonomy-integrated-candidate.json','mnm-taxonomy-integration-audit.json','mnm-bookmark-areas-v1.json'];
const [original,audit,bookmarks,result]=await Promise.all([
  ...files.map(file=>new URL('../'+file,import.meta.url)),path
].map(async file=>JSON.parse(await readFile(file,'utf8'))));
const model=openDataset(original,audit,bookmarks),pack=readPrecisionReview(result,model);
const areas=precisionBookmarks(pack.bookmarkReference,null,bookmarks.courses);
const areaCourses=new Map(areas.flatMap(course=>course.units.flatMap(unit=>unit.areas.map(area=>[area.id,course.id]))));
const start=emptyReview(model),view=reviewView(model,start,null,areas,pack);
const {state,accepted,skipped}=applyCandidateRepairs(model,start,view,pack);
assert.deepEqual(skipped,[]);
const reviewed=reviewView(model,state,null,areas,pack);
assert.equal(approvedExport(model,reviewed).records.length,0);
assert.equal(applyCandidateRepairs(model,state,reviewed,pack).accepted.length,0);
const types=result.courses.flatMap(course=>course.correctedCandidate.types);
const skills=result.courses.flatMap(course=>course.correctedCandidate.skills);
const index=new Map([...types,...skills].map(row=>[row.id,row]));
assert.equal(index.size,types.length+skills.length);
assert.equal(index.size,model.records.size+Object.keys(state.added).length);
assert.equal(accepted.length,result.revalidation.patchedRecords+result.revalidation.addedRecords);
for(const [id,previous] of model.records)assert.equal(index.get(id)?.status,previous.status,id);
for(const item of types){
  assert.equal(model.units.get(item.unitId).courseId,item.courseId,item.id);
  assert.equal(model.concepts.get(item.conceptId).unitId,item.unitId,item.id);
  const united=new Set([...item.coreSkillIds,...item.supportSkillIds]);
  assert.deepEqual(new Set(item.skillIds),united,item.id);
  assert.equal(item.coreSkillIds.some(id=>item.supportSkillIds.includes(id)),false,item.id);
  for(const id of item.skillIds)assert.equal(reviewed.records.get(id)?.kind,'skill',item.id+' '+id);
  for(const id of item.bookmarkAreaIds??(item.bookmarkAreaIdCandidate?[item.bookmarkAreaIdCandidate]:[]))
    assert.equal(areaCourses.get(id),model.courses.get(item.courseId).bookmarkId,item.id+' '+id);
}
const checked=new Set(),visiting=new Set();
function visit(id){
  if(checked.has(id))return;
  assert.equal(visiting.has(id),false,'선수학습 순환 '+id);
  visiting.add(id);
  const record=index.get(id);
  for(const [field,kind] of [['prerequisiteTypeIds','type'],['prerequisiteSkillIds','skill']])for(const ref of record[field]||[]){
    assert.equal(reviewed.records.get(ref)?.kind,kind,id+' '+ref);visit(ref);
  }
  visiting.delete(id);checked.add(id);
}
for(const id of index.keys())visit(id);
const mathRepairs=result.courses.flatMap(course=>course.dispositions).filter(row=>row.check==='math'&&row.verdict==='resolved');
for(const row of mathRepairs){
  const before=model.records.get(row.id).representativeQuestion, after=index.get(row.id).representativeQuestion;
  const fields=['prompt','answer','solutionCheck'];
  assert.ok(fields.some(field=>before[field]!==after[field]),row.id);
  assert.ok(row.validation.trim(),row.id);
  assert.equal(after.reviewStatus,'pending_director_review',row.id);
}
console.log(JSON.stringify({types:types.length,skills:skills.length,stableOriginalIds:model.records.size,mathRepairs:mathRepairs.length,
  replayWrites:0,automaticApprovals:0}));
