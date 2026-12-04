import {approvedBookmarkExport, bookmarkLocked, bookmarkStats, bookmarkStorageKey, createReviewBackup,
  editBookmarkCourses, initialBookmarkCourses, readReviewBackup, validateBookmarkCourses} from './bookmark-areas.mjs';
import {renderBookmarkSheets} from './bookmark-print.mjs';

const taxonomy = document.getElementById('taxonomy-review');
const panel = document.getElementById('bookmark-review');
const integration = document.getElementById('integration-review');

function selectReview() {
  const bookmarks = location.hash === '#bookmarks';
  panel.hidden = !bookmarks;
  const legacy = location.hash === '#taxonomy';
  taxonomy.hidden = !legacy;
  integration.hidden = bookmarks || legacy;
  document.getElementById('bookmark-menu').setAttribute('aria-current',bookmarks ? 'page' : 'false');
  document.getElementById('taxonomy-menu').setAttribute('aria-current',legacy ? 'page' : 'false');
  document.getElementById('integration-menu').setAttribute('aria-current',!bookmarks && !legacy ? 'page' : 'false');
  if (!bookmarks) document.getElementById('bm-close-print')?.click();
}

window.addEventListener('hashchange',selectReview);
selectReview();

async function loadBookmarks() {
  const response = await fetch(new URL('./mnm-bookmark-areas-v1.json',import.meta.url));
  if (!response.ok) throw Error('학습 영역 파일을 불러오지 못했습니다.');
  const seed = await response.json();
  if (seed.dataset !== 'mnm-bookmark-areas' || seed.schemaVersion !== 1) throw Error('학습 영역 파일 버전을 확인해주세요.');
  const original = initialBookmarkCourses(seed);
  validateBookmarkCourses(original,seed);

  panel.innerHTML = `
    <h2 id="bookmark-heading">책갈피 소분</h2>
    <p id="bookmark-view-note">검수 내용은 이 브라우저에 저장됩니다. 다른 기기에는 JSON 백업으로 옮길 수 있습니다.</p>
    <div id="bm-editor">
      <div class="bm-toolbar" aria-label="책갈피 백업 및 인쇄">
        <button id="bm-backup" type="button">검수 JSON 백업</button>
        <button id="bm-import" type="button">백업 JSON 불러오기</button>
        <input id="bm-import-file" type="file" accept=".json,application/json" hidden>
        <button id="bm-restore" type="button" disabled>불러오기 전 상태 복구</button>
        <button id="bm-approved-export" type="button">승인 영역 JSON 내보내기</button>
        <button id="bm-open-print" type="button">인쇄 미리보기</button>
      </div>
      <section class="bm-overview" aria-labelledby="bm-progress-heading">
        <h3 id="bm-progress-heading">검수 진행률</h3>
        <p id="bm-total"></p><progress id="bm-total-bar" aria-label="전체 검수 진행률"></progress>
        <div class="bm-filters">
          <label for="bm-course">학년·학기 / 과정</label><select id="bm-course"></select>
          <label for="bm-unit">대단원</label><select id="bm-unit"></select>
        </div>
        <p id="bm-course-progress"></p>
        <p id="bm-verification"></p>
        <button id="bm-approve-course" class="bm-primary" type="button">선택 과정 전체 승인</button>
      </section>
      <p id="bm-status" aria-live="polite"></p>
      <div id="bm-units"></div>
    </div>
    <div id="bm-print-preview" hidden>
      <div class="bm-toolbar bm-print-controls">
        <button id="bm-close-print" type="button">검수로 돌아가기</button>
        <label for="bm-print-title">인쇄 교재명</label><input id="bm-print-title" maxlength="80" placeholder="선택 과정 이름 사용">
        <label><input id="bm-print-approved" type="checkbox"> 승인된 영역만</label>
        <button id="bm-print" class="bm-primary" type="button">인쇄 / PDF 저장</button>
      </div>
      <p id="bm-print-summary" role="status"></p>
      <div class="bm-scroll"><div id="bm-sheets"></div></div>
    </div>
    <dialog id="bm-edit-dialog" aria-labelledby="bm-dialog-title">
      <form id="bm-edit-form">
        <h3 id="bm-dialog-title"></h3><p id="bm-dialog-context"></p>
        <label for="bm-name">학습 영역 명칭</label><input id="bm-name" maxlength="100" required>
        <div id="bm-second-field" hidden><label for="bm-second-name">두 번째 영역 명칭</label><input id="bm-second-name" maxlength="100"></div>
        <p id="bm-modal-error" role="alert"></p>
        <div class="bm-toolbar"><button id="bm-dialog-save" class="bm-primary" type="submit">저장</button>
          <button id="bm-dialog-cancel" type="button">취소</button></div>
      </form>
    </dialog>`;

  const get = id => document.getElementById(id);
  const courseSelect = get('bm-course'), unitSelect = get('bm-unit'), dialog = get('bm-edit-dialog');
  const chosen = new Map();
  let courses = original, beforeImport = null, stored = null, corrupt = false, commandInDialog;
  let printStyle;
  for (const course of courses) {
    const grade = course.name.match(/^([초중]\d)-[12]$/)?.[1] || '고등학교 과정';
    let group = [...courseSelect.children].find(option => option.label === grade);
    if (!group) {
      group = document.createElement('optgroup');
      group.label = grade;
      courseSelect.append(group);
    }
    group.append(new Option(course.name,course.id));
  }
  const tell = (message,error=false) => {
    get('bm-status').textContent = message;
    get('bm-status').classList.toggle('bm-error',error);
  };
  function loadStored() {
    try {
      stored = localStorage.getItem(bookmarkStorageKey);
      if (stored === null) {
        courses = original;
        beforeImport = null;
      } else {
        const value = JSON.parse(stored);
        const loaded = readReviewBackup(value.current,seed);
        if (value.beforeImport) readReviewBackup(value.beforeImport,seed);
        courses = loaded;
        beforeImport = value.beforeImport ?? null;
      }
      corrupt = false;
    } catch {
      corrupt = true;
      tell('책갈피 저장본을 읽지 못했습니다. 검수 백업 JSON을 불러와 복구하세요.',true);
    }
  }
  function write(next, previous=beforeImport) {
    validateBookmarkCourses(next,seed);
    if (localStorage.getItem(bookmarkStorageKey) !== stored) throw Error('다른 탭에서 검수 내용이 바뀌었습니다. 화면을 다시 연 뒤 시도하세요.');
    const value = JSON.stringify({current:createReviewBackup(next,seed),beforeImport:previous});
    localStorage.setItem(bookmarkStorageKey,value);
    stored = value;
    courses = next;
    beforeImport = previous;
    corrupt = false;
  }
  const courseNow = () => courses.find(course => course.id === courseSelect.value) || courses[0];
  const selection = unit => {
    if (!chosen.has(unit.id)) chosen.set(unit.id,new Set());
    return chosen.get(unit.id);
  };

  function element(tag,text,className) {
    const node = document.createElement(tag);
    if (text) node.textContent = text;
    if (className) node.className = className;
    return node;
  }
  function action(parent,text,operation,{area,unit,disabled,primary,label}={}) {
    const button = element('button',text,primary ? 'bm-primary' : '');
    button.type = 'button';
    button.dataset.operation = operation;
    if (area) button.dataset.areaId = area.id;
    if (unit) button.dataset.unitId = unit.id;
    if (label) button.setAttribute('aria-label',label);
    button.disabled = !!disabled;
    parent.append(button);
    return button;
  }
  function renderArea(area,unit,index,locked) {
    const row = element('li','','bm-area');
    row.dataset.areaId = area.id;
    const text = element('div','','bm-area-info');
    if (!locked) {
      const pick = element('input');
      pick.type = 'checkbox';
      pick.dataset.pickUnit = unit.id;
      pick.value = area.id;
      pick.checked = selection(unit).has(area.id);
      pick.setAttribute('aria-label',area.name+' 병합 선택');
      text.append(pick);
    }
    const name = element('strong',area.name);
    name.tabIndex = -1;
    text.append(name,element('span',area.status === 'approved' ? '승인' : '검수 대기','bm-pill bm-'+area.status),
      element('small',area.id));
    const taxonomyLink=element('a','연결 TYPE 보기','bm-taxonomy-link');
    taxonomyLink.href='#integration?area='+encodeURIComponent(area.id);
    text.append(taxonomyLink);
    row.append(text);
    if (!locked) {
      const controls = element('div','','bm-row-actions');
      action(controls,'이름 수정','rename',{area,unit});
      action(controls,'위','up',{area,unit,disabled:index === 0,label:area.name+' 위로 이동'});
      action(controls,'아래','down',{area,unit,disabled:index === unit.areas.length-1,label:area.name+' 아래로 이동'});
      action(controls,'분할','split',{area,unit});
      action(controls,'삭제','delete',{area,unit});
      action(controls,area.status === 'approved' ? '승인 취소' : '승인',area.status === 'approved' ? 'reopen' : 'approve',
        {area,unit,primary:area.status==='draft'});
      row.append(controls);
    }
    return row;
  }
  function renderUnit(unit,locked) {
    const section = element('section','','bm-unit');
    section.dataset.unitId = unit.id;
    const stats = bookmarkStats(unit.areas), heading = element('div','','bm-unit-head');
    heading.append(element('h3',unit.name),element('span',stats.approved+' / '+stats.total+'개 승인','bm-unit-count'));
    section.append(heading);
    if (!locked) {
      const controls = element('div','','bm-row-actions');
      action(controls,'영역 추가','add',{unit});
      action(controls,'선택 병합','merge',{unit,disabled:selection(unit).size<2});
      action(controls,'대단원 승인','approve',{unit,disabled:!stats.pending,primary:true});
      section.append(controls);
    }
    if (unit.areas.length) {
      const list = element('ol','','bm-areas');
      unit.areas.forEach((area,index) => list.append(renderArea(area,unit,index,locked)));
      section.append(list);
    } else section.append(element('p','현재 학습 영역이 없습니다.'));
    if (unit.archived.length) {
      const history = element('details','','bm-history');
      history.append(element('summary','삭제·병합 기록 '+unit.archived.length+'건'));
      for (const {area,reason,mergedInto} of unit.archived) {
        const row = element('div',area.name+' · '+area.id+(mergedInto ? ' → '+mergedInto : ''));
        if (reason==='deleted' && !locked) action(row,'복구','restore',{area,unit});
        history.append(row);
      }
      section.append(history);
    }
    return section;
  }
  function render() {
    const course = courseNow(), current = bookmarkStats(course.units.flatMap(unit => unit.areas));
    const total = bookmarkStats(courses.flatMap(item => item.units.flatMap(unit => unit.areas)));
    const locked = bookmarkLocked(course) || corrupt;
    get('bm-total').textContent = `전체 ${courses.length}개 과정 · ${total.total}개 영역 · 승인 ${total.approved}개 · 검수 대기 ${total.pending}개`;
    get('bm-total-bar').max = Math.max(1,total.total);
    get('bm-total-bar').value = total.approved;
    get('bm-course-progress').textContent = `${course.name} · ${current.approved} / ${current.total}개 승인 · ${current.total ? Math.round(100*current.approved/current.total) : 0}%`;
    get('bm-verification').textContent = bookmarkLocked(course)
      ? '중1-1의 28개 명칭과 순서는 원장 확정본입니다. 교육과정·교재 대조는 별도입니다.'
      : '교육과정·교재 대조는 학습 영역 승인과 별도로 관리합니다.';
    get('bm-approve-course').disabled = locked || !current.pending;
    get('bm-restore').disabled = !beforeImport || corrupt;
    get('bm-approved-export').disabled = !total.approved || corrupt;
    get('bm-backup').disabled = corrupt;
    const units = course.units.filter(unit => !unitSelect.value || unit.id === unitSelect.value);
    get('bm-units').replaceChildren(...units.map(unit => renderUnit(unit,locked)));
  }
  function refreshUnits() {
    unitSelect.replaceChildren(new Option('전체 대단원',''),...courseNow().units.map(unit => new Option(unit.name,unit.id)));
    chosen.clear();
    render();
  }
  function commit(operation, message) {
    if (corrupt) throw Error('검수 백업 JSON을 먼저 복구하세요.');
    write(editBookmarkCourses(courses,operation));
    if (['merge','delete'].includes(operation.kind)) chosen.get(operation.unitId)?.clear();
    render();
    const row = operation.areaId && get('bm-units').querySelector('li[data-area-id="'+operation.areaId+'"]');
    row?.querySelector('strong')?.focus({preventScroll:true});
    tell(message);
  }
  function editFields(operation, unit, area) {
    const titles = {add:'학습 영역 추가',rename:'학습 영역 명칭 수정',split:'학습 영역 분할',merge:'선택 학습 영역 병합'};
    commandInDialog = operation;
    get('bm-dialog-title').textContent = titles[operation.kind];
    get('bm-dialog-context').textContent = operation.kind === 'merge'
      ? '순서가 가장 앞선 영역의 ID를 유지합니다. 나머지 ID는 병합 기록에 남습니다.'
      : operation.kind === 'split' ? '첫 번째 영역은 기존 ID를 유지합니다. 두 번째 영역은 새 ID를 받습니다.' : unit.name;
    get('bm-name').value = area?.name ?? '';
    get('bm-second-name').value = '';
    get('bm-second-field').hidden = operation.kind !== 'split';
    get('bm-second-name').required = operation.kind === 'split';
    get('bm-modal-error').textContent = '';
    dialog.showModal();
    get('bm-name').focus();
  }

  get('bm-units').addEventListener('change',event => {
    const input = event.target;
    if (!input.dataset.pickUnit) return;
    const unit = courseNow().units.find(item => item.id === input.dataset.pickUnit);
    if (input.checked) selection(unit).add(input.value);
    else selection(unit).delete(input.value);
    input.closest('.bm-unit').querySelector('[data-operation=merge]').disabled = selection(unit).size < 2;
  });
  get('bm-units').addEventListener('click',event => {
    const button = event.target.closest('button[data-operation]');
    if (!button) return;
    const course = courseNow(), unit = course.units.find(item => item.id === button.dataset.unitId);
    const area = unit.areas.find(item => item.id===button.dataset.areaId);
    const kind = button.dataset.operation, operation = {kind,courseId:course.id,unitId:unit.id,areaId:button.dataset.areaId};
    try {
      if (['add','rename','split','merge'].includes(kind)) {
        if (kind === 'merge') operation.areaIds = [...selection(unit)];
        editFields(operation,unit,area);
        return;
      }
      if (kind === 'approve' && !area && !confirm(unit.name+'의 검수 대기 영역을 모두 승인할까요?')) return;
      if (kind === 'up' || kind === 'down') {
        operation.kind = 'move';
        operation.direction = kind === 'up' ? -1 : 1;
      }
      commit(operation,kind === 'delete' ? '삭제했습니다. 삭제·병합 기록에서 복구할 수 있습니다.' : '검수 내용을 저장했습니다.');
    } catch (error) { tell(error.message,true); }
  });
  get('bm-edit-form').addEventListener('submit',event => {
    event.preventDefault();
    try {
      commit({...commandInDialog,name:get('bm-name').value,secondName:get('bm-second-name').value},'검수 내용을 저장했습니다.');
      dialog.close();
    } catch (error) { get('bm-modal-error').textContent = error.message; }
  });
  get('bm-dialog-cancel').onclick = () => dialog.close();
  get('bm-approve-course').onclick = () => {
    const course = courseNow();
    if (!confirm(course.name+'의 검수 대기 영역을 모두 승인할까요?')) return;
    try { commit({kind:'approve',courseId:course.id},course.name+' 과정 승인을 저장했습니다.'); }
    catch (error) { tell(error.message,true); }
  };
  courseSelect.onchange = refreshUnits;
  unitSelect.onchange = () => render();

  function download(filename,value) {
    const url = URL.createObjectURL(new Blob([JSON.stringify(value,null,2)+'\n'],{type:'application/json'}));
    const link = element('a');
    link.href = url;
    link.download = filename;
    document.body.append(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url),1000);
  }
  get('bm-backup').onclick = () => download('mnm-bookmark-areas-review-v1.json',createReviewBackup(courses,seed));
  get('bm-approved-export').onclick = () => download('mnm-bookmark-areas-approved-v1.json',approvedBookmarkExport(courses,seed));
  get('bm-import').onclick = () => get('bm-import-file').click();
  get('bm-import-file').onchange = async event => {
    const file = event.target.files[0];
    event.target.value = '';
    if (!file) return;
    try {
      const saved = readReviewBackup(JSON.parse(await file.text()),seed);
      if (!confirm('책갈피 검수 백업을 불러올까요? 현재 상태는 복구할 수 있습니다.')) return;
      write(saved,createReviewBackup(courses,seed));
      refreshUnits();
      tell('책갈피 검수 백업을 불러왔습니다.');
    } catch (error) { tell('불러오기 실패 · '+error.message,true); }
  };
  get('bm-restore').onclick = () => {
    if (!beforeImport || !confirm('책갈피 백업을 불러오기 전 상태로 복구할까요?')) return;
    try {
      write(readReviewBackup(beforeImport,seed),createReviewBackup(courses,seed));
      refreshUnits();
      tell('불러오기 전 상태로 복구했습니다.');
    } catch (error) { tell('복구 실패 · '+error.message,true); }
  };
  window.addEventListener('storage',event => {
    if (event.key!==bookmarkStorageKey && event.key!==null) return;
    if (dialog.open) dialog.close();
    loadStored();
    refreshUnits();
    if (!corrupt) tell('다른 탭에서 저장한 검수 내용을 불러왔습니다.');
    if (!get('bm-print-preview').hidden) updatePrint();
  });

  function updatePrint() {
    const course = courseNow(), title = get('bm-print-title').value.trim() || course.name;
    const count = renderBookmarkSheets(get('bm-sheets'),course,unitSelect.value,title,get('bm-print-approved').checked);
    const sheets = get('bm-sheets').childElementCount;
    get('bm-print-summary').textContent = count
      ? `${count}개 영역 · A4 가로 ${sheets}장 · 책갈피 높이 195mm`
      : '선택 범위에 인쇄할 학습 영역이 없습니다.';
    get('bm-print').disabled = !count;
  }
  get('bm-open-print').onclick = () => {
    get('bm-editor').hidden = true;
    get('bm-print-preview').hidden = false;
    printStyle = element('style','@page { size: A4 landscape; margin: 0; }');
    printStyle.media = 'print';
    document.head.append(printStyle);
    document.body.classList.add('bm-printing');
    updatePrint();
    get('bm-close-print').focus();
  };
  get('bm-close-print').onclick = () => {
    if (get('bm-print-preview').hidden) return;
    get('bm-print-preview').hidden = true;
    get('bm-editor').hidden = false;
    document.body.classList.remove('bm-printing');
    printStyle?.remove();
    if (!panel.hidden) get('bm-open-print').focus();
  };
  get('bm-print-title').oninput = updatePrint;
  get('bm-print-approved').onchange = updatePrint;
  get('bm-print').onclick = async () => {
    await document.fonts.ready;
    updatePrint();
    if (!get('bm-print').disabled) window.print();
  };
  loadStored();
  courseSelect.value = 'bm-m1-1';
  refreshUnits();
}

loadBookmarks().catch(error => {
  const status = document.getElementById('bookmark-load') || document.getElementById('bm-status');
  if (status) status.textContent = error.message;
  else console.error(error);
});
