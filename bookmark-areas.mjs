export const bookmarkStorageKey = 'mnm-bookmark-areas-review-v1';
const lockedCourseId = 'bm-m1-1';
const idPattern = /^[A-Za-z0-9_:-]{1,100}$/;
const backupFormat = 'mnm-bookmark-areas-review';
const validId = value => typeof value === 'string' && idPattern.test(value);
const validName = value => typeof value === 'string' && value.trim() === value && value.length > 0 && value.length <= 100 && !/[\r\n]/.test(value);
const validTimestamp = value => typeof value === 'string' && Number.isFinite(Date.parse(value));

export function bookmarkLocked(course) {
  return course.id === lockedCourseId;
}

export function initialBookmarkCourses(seed) {
  return structuredClone(seed.courses).map(course => ({
    ...course, units:course.units.map(unit => ({...unit, archived:[]})),
  }));
}

function validArea(area, unit, ids) {
  if (!area || !validId(area.id) || !area.id.startsWith(unit.id + '-a') || ids.has(area.id) ||
      !validName(area.name) || !Number.isInteger(area.order) || area.order < 1 ||
      !['draft','approved'].includes(area.status) || !Array.isArray(area.typeIds) || !area.typeIds.every(validId) ||
      new Set(area.typeIds).size !== area.typeIds.length ||
      (area.approvedAt !== undefined && (area.status !== 'approved' || !validTimestamp(area.approvedAt))) ||
      (area.splitFrom !== undefined && !validId(area.splitFrom))) return false;
  ids.add(area.id);
  return true;
}

export function validateBookmarkCourses(courses, seed) {
  if (!Array.isArray(courses) || courses.length !== seed.courses.length) {
    throw Error('백업에 17개 과정이 모두 있어야 합니다.');
  }
  for (const [index, original] of seed.courses.entries()) {
    const course = courses[index];
    if (!course || ['id','name','status','curriculumVerified','textbookVerified'].some(key => course[key] !== original[key]) ||
        !Array.isArray(course.units) || course.units.length !== original.units.length) {
      throw Error('과정 또는 대단원 구성이 원본과 다릅니다.');
    }
    for (const [unitIndex, originalUnit] of original.units.entries()) {
      const unit = course.units[unitIndex];
      const ids = new Set();
      if (!unit || ['id','name','order'].some(key => unit[key] !== originalUnit[key]) ||
          !Array.isArray(unit.areas) || !Array.isArray(unit.archived) ||
          !unit.areas.every((area, i) => validArea(area, unit, ids) && area.order === i + 1) ||
          !unit.archived.every(entry => entry && validArea(entry.area, unit, ids) && ['deleted','merged'].includes(entry.reason)) ||
          !originalUnit.areas.every(area => ids.has(area.id))) {
        throw Error('학습 영역의 ID, 순서 또는 삭제 기록이 올바르지 않습니다.');
      }
      const activeAndArchived = [...unit.areas, ...unit.archived.map(entry => entry.area)];
      if (unit.archived.some(entry => entry.reason === 'merged' && (!ids.has(entry.mergedInto) || entry.area.id === entry.mergedInto)) ||
          activeAndArchived.some(area => area.splitFrom && (!ids.has(area.splitFrom) || area.id === area.splitFrom))) {
        throw Error('병합 또는 분할 연결의 원본 ID를 찾을 수 없습니다.');
      }
      if (bookmarkLocked(course) && (unit.archived.length || unit.areas.length !== originalUnit.areas.length ||
          unit.areas.some((area, i) => {
            const approved = originalUnit.areas[i];
            return ['id','name','order','status','approvedAt','splitFrom'].some(key => area[key] !== approved[key]) ||
              area.typeIds.join(',') !== approved.typeIds.join(',');
          }))) {
        throw Error('원장이 확정한 중1-1의 28개 명칭과 순서를 변경할 수 없습니다.');
      }
    }
  }
  return courses;
}

export function createReviewBackup(courses, seed) {
  return {schemaVersion:1, dataset:backupFormat, seedRevision:seed.revision, courses};
}

export function readReviewBackup(backup, seed) {
  if (backup?.schemaVersion !== 1 || backup.dataset !== backupFormat || backup.seedRevision !== seed.revision) {
    throw Error('이 책갈피 소분 버전에서 만든 검수 백업 JSON을 선택하세요.');
  }
  return validateBookmarkCourses(backup.courses, seed);
}

export function bookmarkStats(areas) {
  const approved = areas.filter(area => area.status === 'approved').length;
  return {approved, total:areas.length, pending:areas.length - approved};
}

export function approvedBookmarkExport(courses, seed) {
  const selected = courses.flatMap(course => {
    const units = course.units.flatMap(unit => {
      const areas = unit.areas.filter(area => area.status === 'approved').map(({id,name,order,status,typeIds}) => ({id,name,order,status,typeIds}));
      return areas.length ? [{id:unit.id,name:unit.name,order:unit.order,areas}] : [];
    });
    return units.length ? [{id:course.id,name:course.name,curriculumVerified:course.curriculumVerified,
      textbookVerified:course.textbookVerified,units}] : [];
  });
  return {schemaVersion:1,dataset:'mnm-bookmark-areas-approved',seedRevision:seed.revision,courses:selected};
}

function nameFrom(value) {
  const name = String(value ?? '').trim();
  if (!validName(name)) throw Error('학습 영역 명칭을 1~100자로 입력하세요.');
  return name;
}

function draft(area) {
  area.status = 'draft';
  delete area.approvedAt;
}

export function editBookmarkCourses(courses, command) {
  const next = structuredClone(courses);
  const course = next.find(item => item.id === command.courseId);
  if (!course || bookmarkLocked(course)) throw Error('원장이 확정한 중1-1은 편집하지 않습니다.');
  const unit = course.units.find(item => item.id === command.unitId);
  const index = unit?.areas.findIndex(area => area.id === command.areaId) ?? -1;
  const area = unit?.areas[index];
  if (command.kind === 'approve') {
    const targets = command.unitId
      ? command.areaId ? (area ? [area] : []) : unit?.areas ?? []
      : course.units.flatMap(item => item.areas);
    const when = new Date().toISOString();
    for (const target of targets.filter(item => item.status === 'draft')) {
      target.status = 'approved';
      target.approvedAt = when;
    }
    return next;
  }
  if (!unit) throw Error('대단원을 선택하세요.');
  if (['rename','split','delete','move','reopen'].includes(command.kind) && !area) throw Error('학습 영역을 찾을 수 없습니다.');
  switch (command.kind) {
    case 'add':
      unit.areas.push({id:unit.id+'-a-'+crypto.randomUUID(),name:nameFrom(command.name),status:'draft',typeIds:[]});
      break;
    case 'rename': {
      const name = nameFrom(command.name);
      if (area.name !== name) {
        area.name = name;
        draft(area);
      }
      break;
    }
    case 'split': {
      const left = nameFrom(command.name);
      const right = nameFrom(command.secondName);
      if (left === right) throw Error('분할할 두 영역의 명칭을 다르게 입력하세요.');
      area.name = left;
      draft(area);
      unit.areas.splice(index+1,0,{id:unit.id+'-a-'+crypto.randomUUID(),name:right,status:'draft',typeIds:[],splitFrom:area.id});
      break;
    }
    case 'merge': {
      const ids = new Set(command.areaIds);
      const [kept, ...merged] = unit.areas.filter(item => ids.has(item.id));
      if (!merged.length || merged.length + 1 !== ids.size) throw Error('같은 대단원 안에서 두 영역 이상 선택하세요.');
      kept.name = nameFrom(command.name);
      draft(kept);
      kept.typeIds = [...new Set([kept,...merged].flatMap(item => item.typeIds))];
      unit.archived.push(...merged.map(item => ({area:item,reason:'merged',mergedInto:kept.id})));
      unit.areas = unit.areas.filter(item => !merged.includes(item));
      break;
    }
    case 'delete':
      unit.archived.push({area,reason:'deleted'});
      unit.areas.splice(index,1);
      break;
    case 'restore': {
      const archivedIndex = unit.archived.findIndex(item => item.area.id === command.areaId && item.reason === 'deleted');
      if (archivedIndex < 0) throw Error('복구할 삭제 항목을 찾을 수 없습니다.');
      const [entry] = unit.archived.splice(archivedIndex,1);
      draft(entry.area);
      unit.areas.splice(entry.area.order-1,0,entry.area);
      break;
    }
    case 'move': {
      const newIndex = index + command.direction;
      if (![1,-1].includes(command.direction) || !unit.areas[newIndex]) return next;
      const other = unit.areas[newIndex];
      [unit.areas[index],unit.areas[newIndex]] = [other,area];
      draft(other);
      draft(area);
      break;
    }
    case 'reopen':
      draft(area);
      break;
    default:
      throw Error('지원하지 않는 검수 작업입니다.');
  }
  unit.areas.forEach((item,i) => { item.order = i+1; });
  return next;
}
