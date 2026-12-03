import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import test from 'node:test';
import {approvedBookmarkExport, bookmarkStats, createReviewBackup, editBookmarkCourses, initialBookmarkCourses,
  readReviewBackup, validateBookmarkCourses} from '../bookmark-areas.mjs';

const seed = JSON.parse(readFileSync(new URL('../mnm-bookmark-areas-v1.json',import.meta.url)));
const getCourse = (data,id='bm-e4-1') => data.find(course => course.id===id);
const firstUnit = data => getCourse(data).units[0];
const update = (data,command) => validateBookmarkCourses(editBookmarkCourses(data,{courseId:'bm-e4-1',
  unitId:firstUnit(data).id,...command}),seed);
const initial = () => initialBookmarkCourses(seed);

test('17 courses and 479 source areas import with exactly 28 approvals',() => {
  const data = validateBookmarkCourses(initial(),seed);
  assert.equal(data.length,17);
  assert.deepEqual(bookmarkStats(data.flatMap(course=>course.units.flatMap(unit=>unit.areas))),{total:479,approved:28,pending:451});
  const ids = data.flatMap(course=>course.units.flatMap(unit=>unit.areas.map(area=>area.id)));
  assert.equal(new Set(ids).size,479);
  assert.deepEqual(getCourse(data,'bm-m1-1').units.map(unit=>unit.areas),seed.courses[6].units.map(unit=>unit.areas));
});

test('rename, add and reorder keep existing IDs and return changed approvals to drafts',() => {
  let data = initial();
  const id = firstUnit(data).areas[0].id;
  data = update(data,{kind:'approve',areaId:id});
  assert.ok(firstUnit(data).areas[0].approvedAt);
  data = update(data,{kind:'rename',areaId:id,name:'수정 영역'});
  data = update(data,{kind:'add',name:'추가 영역'});
  data = update(data,{kind:'move',areaId:id,direction:1});
  const areas=firstUnit(data).areas;
  assert.equal(areas[1].id,id);
  assert.equal(areas[1].name,'수정 영역');
  assert.equal(areas[1].status,'draft');
  assert.equal(areas.at(-1).name,'추가 영역');
  assert.deepEqual(areas.map(area=>area.order),[1,2,3,4,5]);
});

test('split and merge preserve lineage and existing TYPE references',() => {
  let data = initial();
  const [first,second] = firstUnit(data).areas;
  first.typeIds = ['T-100'];
  second.typeIds = ['T-200'];
  data = update(data,{kind:'merge',areaIds:[second.id,first.id],name:'통합 영역'});
  assert.equal(firstUnit(data).areas[0].id,first.id);
  assert.deepEqual(firstUnit(data).areas[0].typeIds,['T-100','T-200']);
  assert.equal(firstUnit(data).archived[0].area.id,second.id);
  assert.equal(firstUnit(data).archived[0].mergedInto,first.id);
  data = update(data,{kind:'split',areaId:first.id,name:'분리 영역 1',secondName:'분리 영역 2'});
  const [original,created] = firstUnit(data).areas;
  assert.equal(original.id,first.id);
  assert.equal(created.splitFrom,first.id);
  assert.deepEqual(created.typeIds,[]);
  assert.equal(created.status,'draft');
  assert.throws(()=>update(data,{kind:'split',areaId:created.id,name:'같은 이름',secondName:'같은 이름'}));
});

test('deleted areas can be restored with the same ID and require a new approval',() => {
  let data = initial();
  const id = firstUnit(data).areas[0].id;
  data = update(data,{kind:'approve',areaId:id});
  data = update(data,{kind:'delete',areaId:id});
  assert.ok(!firstUnit(data).areas.some(area=>area.id===id));
  assert.equal(firstUnit(data).archived[0].reason,'deleted');
  data = update(data,{kind:'restore',areaId:id});
  assert.equal(firstUnit(data).areas[0].id,id);
  assert.equal(firstUnit(data).areas[0].status,'draft');
});

test('approval respects area, unit and course scope and the integration export excludes all drafts',() => {
  let data=initial();
  const course = getCourse(data);
  const unit = course.units[0];
  const area = unit.areas[0];
  data = update(data,{kind:'approve',areaId:area.id});
  assert.equal(firstUnit(data).areas.filter(item=>item.status==='approved').length,1);
  data = update(data,{kind:'approve'});
  assert.equal(firstUnit(data).areas.filter(item=>item.status==='approved').length,4);
  assert.ok(getCourse(data).units[1].areas.every(item=>item.status==='draft'));
  data = update(data,{kind:'approve',unitId:undefined});
  const exported=approvedBookmarkExport(data,seed);
  assert.equal(exported.courses.length,2);
  assert.equal(exported.courses[0].textbookVerified,false);
  assert.equal(exported.courses[0].curriculumVerified,false);
  assert.ok(exported.courses.flatMap(item=>item.units.flatMap(unit=>unit.areas)).every(item=>item.status==='approved'));
  data = update(data,{kind:'reopen',areaId:area.id});
  assert.ok(!approvedBookmarkExport(data,seed).courses[0].units[0].areas.some(item=>item.id===area.id));
});

test('locked middle 1-1 cannot be edited or replaced by a changed backup',() => {
  const data=initial();
  const course=getCourse(data,'bm-m1-1');
  assert.throws(()=>editBookmarkCourses(data,{kind:'add',courseId:course.id,unitId:course.units[0].id,name:'변경'}),/확정한 중1-1/);
  const backup=createReviewBackup(data,seed);
  course.units[0].areas[0].name='잘못된 복구';
  assert.throws(()=>readReviewBackup(backup,seed),/확정한 중1-1/);
});

test('backup round-trips every active and removed area and rejects incompatible or damaged files',() => {
  let data=initial();
  const id=firstUnit(data).areas[0].id;
  data=update(data,{kind:'delete',areaId:id});
  const backup=JSON.parse(JSON.stringify(createReviewBackup(data,seed)));
  assert.deepEqual(readReviewBackup(backup,seed),data);
  assert.throws(()=>readReviewBackup(approvedBookmarkExport(data,seed),seed),/검수 백업/);
  assert.throws(()=>readReviewBackup({...backup,seedRevision:'another'},seed),/검수 백업/);
  firstUnit(backup.courses).archived.length=0;
  assert.throws(()=>readReviewBackup(backup,seed),/삭제 기록/);
});
