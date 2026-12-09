import {applyCandidateRepairs, applyReview, approvalProblem, approvedExport, bookmarkCourseId, emptyReview, openDataset,
  outstandingPrecision, restoreBackup, reviewBackup, reviewStorageKey, reviewView, stageNames} from './taxonomy-integration.mjs?v=r22';
import {bookmarkStorageKey, initialBookmarkCourses, readReviewBackup as readBookmarkBackup} from './bookmark-areas.mjs';
import {precisionBookmarks, precisionChecks, precisionStorageKey, readPrecisionReview} from './taxonomy-precision.mjs';

const root=document.getElementById('integration-review');
const get=id=>document.getElementById(id);
const el=(tag,value,className)=>{
  const node=document.createElement(tag);
  if(value!==undefined)node.textContent=value;
  if(className)node.className=className;
  return node;
};
const options=(node,values)=>node.replaceChildren(...values.map(([id,label])=>new Option(label,id)));
const statuses={candidate:'검수 대기',approved:'승인',rejected:'반려'};
const issueNames={duplicate_name_candidate:'중복 명칭 후보',bookmark_invalid:'책갈피 연결 오류'};
const fieldNames={name:'명칭',skillIds:'연결 SKILL',unitId:'대단원 ID',conceptId:'개념 ID'};
const actionNames={add:'추가',edit:'수정',delete:'삭제',merge:'병합',split:'분할',restore:'복구',approve:'승인',
  reject:'반려',reopen:'검수 대기',verifyRepresentative:'대표 문항 검수',verifyBookmarks:'책갈피 연결 검수',confirmPrecision:'정밀 검수 지적 처리',
  applyCandidateRepairs:'재검산 교정본 반영'};
const namedKind=kind=>kind==='type'?'TYPE':'SKILL';

async function fetchJSON(name){
  const result=await fetch(new URL(name,import.meta.url));
  if(!result.ok)throw Error('검수 자료 파일을 불러오지 못했습니다.');
  return result.json();
}

async function start(){
  const [candidate,audit,bookmarks]=await Promise.all([
    fetchJSON('mnm-taxonomy-integrated-candidate.json'),fetchJSON('mnm-taxonomy-integration-audit.json'),fetchJSON('mnm-bookmark-areas-v1.json'),
  ]);
  const model=openDataset(candidate,audit,bookmarks);
  root.innerHTML=`
    <section class="tx-header">
      <h2 id="tx-title">TYPE·SKILL 통합 검수</h2>
      <p id="tx-total"></p>
      <p id="tx-global-progress"></p>
      <p>대표 문항과 책갈피 연결은 검수 후보입니다. 승인 상태와 수정 기록은 이 브라우저에 저장됩니다.</p>
      <div class="tx-actions">
        <button type="button" id="tx-backup">통합 검수 JSON 백업</button>
        <button type="button" id="tx-import">통합 백업 불러오기</button>
        <input id="tx-file" type="file" accept=".json,application/json" hidden>
        <button type="button" id="tx-undo-import">불러오기 전으로 복구</button>
        <button type="button" id="tx-export">승인된 분류 내보내기</button>
        <button type="button" id="tx-precision-import">정밀 검수 JSON 불러오기</button>
        <input id="tx-precision-file" type="file" accept=".json,application/json" hidden>
        <button type="button" id="tx-repair" hidden>재검산 교정본 반영</button>
      </div>
      <p id="tx-precision-storage"></p>
    </section>
    <p id="tx-status" role="status" aria-live="polite"></p>
    <section aria-labelledby="tx-filter-title">
      <h3 id="tx-filter-title">분류 검색</h3>
      <div class="tx-filters">
        <label>과정 · 학년 / 학기<select id="tx-course"></select></label>
        <label>대단원<select id="tx-unit"></select></label>
        <label>책갈피 영역<select id="tx-area"></select></label>
        <label>분류<select id="tx-kind"><option value="type">TYPE</option><option value="skill">SKILL</option></select></label>
        <label>학습 단계<select id="tx-stage"><option value="">전체 단계</option><option>개념</option><option>유형</option><option>심화</option></select></label>
        <label>검수 상태<select id="tx-filter-state"><option value="">전체 상태</option><option value="candidate">검수 대기</option><option value="approved">승인</option><option value="rejected">반려</option></select></label>
        <label>확인 필요<select id="tx-issue-filter"><option value="">전체 항목</option><option value="audit">검사 보고서</option><option value="conflict">기존 데이터 차이</option><option value="broken">연결 수정 필요</option><option value="precision">정밀 검수 미해결</option></select></label>
        <label>검색<input id="tx-query" type="search" placeholder="명칭 · 고유 ID · 문항"></label>
      </div>
      <p id="tx-progress"></p><progress id="tx-progress-bar" max="100" aria-label="선택 범위 검수 진행률"></progress>
    </section>
    <details id="tx-audit">
      <summary>첨부 검사 보고서</summary><p id="tx-audit-note"></p><ul id="tx-issues"></ul>
      <p>검사 보고서는 구조를 검사한 자료입니다. 문항의 수학적 정답과 교육과정 범위는 개별 검수가 필요합니다.</p>
    </details>
    <details id="tx-precision">
      <summary>과정별 정밀 검수</summary><p id="tx-precision-count"></p><ul id="tx-precision-course"></ul><ul id="tx-repair-skipped"></ul>
    </details>
    <details>
      <summary>기존 데이터와 비교</summary><p id="tx-diff"></p><ul id="tx-diff-items"></ul>
      <p><a href="#taxonomy">기존 TYPE·SKILL 검수 기록 열기</a></p>
    </details>
    <section aria-label="분류 목록">
      <div class="tx-actions">
        <button type="button" id="tx-add">TYPE 추가</button>
        <button type="button" id="tx-pick">현재 페이지 전체 선택</button>
        <button type="button" id="tx-clear">선택 해제</button>
        <button type="button" class="tx-primary" id="tx-approve-selected">선택 승인</button>
        <button type="button" id="tx-approve-filtered">현재 조회 범위 승인</button>
      </div>
      <p id="tx-count" aria-live="polite"></p>
      <ul id="tx-list" class="tx-list"></ul>
      <div class="tx-actions"><button type="button" id="tx-prev">이전 페이지</button><span id="tx-page"></span><button type="button" id="tx-next">다음 페이지</button></div>
    </section>
    <details><summary id="tx-archive-title">삭제·병합 복구</summary><ul id="tx-archive"></ul></details>
    <details><summary id="tx-history-title">수정 이력</summary><ol id="tx-history"></ol></details>
    <dialog id="tx-editor" aria-labelledby="tx-editor-title">
      <form id="tx-form"><h3 id="tx-editor-title"></h3>
        <p id="tx-editor-id"></p><div id="tx-context"></div><div id="tx-fields"></div>
        <p id="tx-error" role="alert"></p><div id="tx-editor-actions" class="tx-actions"></div>
      </form>
    </dialog>`;

  let state=emptyReview(model), prior=null, backupLegacy=null, stored=null, storageBroken=false;
  let precision=null, storedPrecision=null;
  let view, list=[], page=0, editorRevision;
  const selected=new Set(), pageSize=20;
  const course=get('tx-course'), unit=get('tx-unit'), area=get('tx-area'), kind=get('tx-kind'), query=get('tx-query');
  const editor=get('tx-editor'), form=get('tx-form');
  const groups=new Map();
  for(const {id,name} of [...model.courses.values()].sort((a,b)=>
    [...bookmarks.courses].findIndex(x=>x.id===a.bookmarkId)-[...bookmarks.courses].findIndex(x=>x.id===b.bookmarkId))){
    const nameGroup=name.startsWith('초')?'초등학교':name.startsWith('중')?'중학교':'고등학교';
    if(!groups.has(nameGroup)){
      const group=el('optgroup'); group.label=nameGroup; course.append(group); groups.set(nameGroup,group);
    }
    groups.get(nameGroup).append(new Option(name+' · '+id,id));
  }
  course.value='M1-1';
  const tell=(message,error=false)=>{
    const node=get('tx-status');
    node.textContent=message;
    node.classList.toggle('tx-error',error);
  };
  function storedBookmarks(){
    let local=null;
    try{
      const parsed=JSON.parse(localStorage.getItem(bookmarkStorageKey));
      if(parsed?.current)local=readBookmarkBackup(parsed.current,bookmarks);
    }catch{/* The bookmark editor reports corrupt storage using its own controls. */}
    return precisionBookmarks(precision?.bookmarkReference,local,initialBookmarkCourses(bookmarks));
  }
  const legacyNow=()=>{
    const local=window.mnmLegacyTaxonomy();
    return local.saved||local.trash.length||!backupLegacy?local:backupLegacy;
  };
  function restoreStored(){
    try{
      stored=localStorage.getItem(reviewStorageKey);
      if(stored){
        const container=JSON.parse(stored);
        const current=restoreBackup(container.current,model);
        const previous=container.before?restoreBackup(container.before,model):null;
        ({state,legacy:backupLegacy}=current);
        prior=previous&&container.before;
      }else{
        state=emptyReview(model);
        prior=null;
        backupLegacy=null;
      }
      storageBroken=false;
    }catch {
      storageBroken=true;
      tell('통합 검수 저장본을 읽지 못했습니다. 백업 파일을 불러와 복구하세요.',true);
    }
    refresh();
  }
  function restorePrecision(){
    try{
      storedPrecision=localStorage.getItem(precisionStorageKey);
      precision=storedPrecision?readPrecisionReview(JSON.parse(storedPrecision),model):null;
    }catch(error){tell('정밀 검수 근거를 읽지 못했습니다. 검수 JSON을 다시 불러오세요.',true);}
  }
  function write(next,{before=prior,legacy=backupLegacy,allowRecovery=false}={}){
    if(storageBroken&&!allowRecovery)throw Error('저장본은 그대로 보존했습니다. 유효한 백업을 불러오세요.');
    if(localStorage.getItem(reviewStorageKey)!==stored)throw Error('다른 탭에서 검수 기록이 바뀌었습니다. 다시 불러온 뒤 시도하세요.');
    const value=JSON.stringify({current:reviewBackup(next,legacy),before});
    try{localStorage.setItem(reviewStorageKey,value);}catch{throw Error('브라우저 저장 공간이 부족합니다. JSON 백업을 먼저 저장하세요.');}
    stored=value;
    state=next;
    prior=before;
    backupLegacy=legacy;
    storageBroken=false;
    refresh();
  }
  function commit(command,message){
    const next=applyReview(model,state,view,command);
    write(next);
    tell(message);
  }

  function auditFor(item){
    const original=model.records.get(item.id);
    return audit.issues.filter(issue=>issue.courseId===item.courseId&&
      (issue.id===item.id||issue.kind==='duplicate_name_candidate'&&[item.name,original?.name].includes(issue.id)));
  }
  function issuesFor(item){
    const out=auditFor(item).map(issue=>issueNames[issue.kind]||issue.kind);
    if(view.comparison.conflicts.has(item.id))out.push('기존 값 차이');
    if(item.unresolvedIds.length)out.push('연결 수정 필요');
    if(outstandingPrecision(item,view).length)out.push('정밀 검수 미해결');
    return out;
  }
  function changeOptions(){
    const unitValue=unit.value, areaValue=area.value;
    options(unit,[['','전체 대단원'],...[...view.units.values()].filter(item=>item.courseId===course.value).map(item=>[item.id,item.name])]);
    options(area,[['','전체 책갈피 영역'],['@unlinked','미연결'],...[...view.areas.values()]
      .filter(item=>item.courseId===bookmarkCourseId(course.value))
      .map(item=>[item.id,item.unitName+' · '+item.name+(item.archived?' (기존 기록)':'')])]);
    unit.value=[...unit.options].some(o=>o.value===unitValue)?unitValue:'';
    area.value=[...area.options].some(o=>o.value===areaValue)?areaValue:'';
  }
  function refresh(){
    view=reviewView(model,state,legacyNow(),storedBookmarks(),precision);
    changeOptions();
    const {totals,linkedAreas}=model;
    get('tx-total').textContent=model.courses.size+'개 과정 · TYPE '+totals.types.toLocaleString()+'개 · SKILL '+
      totals.skills.toLocaleString()+'개 · 대표 문항 '+totals.representatives.toLocaleString()+'개 · 책갈피 '+linkedAreas+'개 영역';
    const approved=view.active.filter(record=>record.status==='approved').length;
    const rejected=view.active.filter(record=>record.status==='rejected').length;
    const completed=view.active.length?Math.round((approved+rejected)*100/view.active.length):0;
    get('tx-global-progress').textContent='전체 승인 '+approved+'개 · 반려 '+rejected+'개 · 검수 진행률 '+completed+'%';
    const {matched,legacyOnly,legacyOnlyUnits,conflicts}=view.comparison;
    const newTypes=[...model.records.values()].filter(item=>item.kind==='type'&&!view.comparison.snapshot.records.has(item.id)).length;
    const newSkills=[...model.records.values()].filter(item=>item.kind==='skill'&&!view.comparison.snapshot.records.has(item.id)).length;
    get('tx-diff').textContent='공통 TYPE·SKILL ID '+matched+'개 · 기존 값과 차이 '+conflicts.size+'건 · 기존 검수 페이지에만 있는 단원 '+
      legacyOnlyUnits+'개, TYPE·SKILL '+legacyOnly+'개 · 신규 후보 TYPE '+newTypes+'개, SKILL '+newSkills+'개';
    const differences=[...conflicts].filter(([id])=>view.records.get(id)?.courseId===course.value||view.units.get(id)?.courseId===course.value||
      view.units.get(view.concepts.get(id)?.unitId)?.courseId===course.value);
    get('tx-diff-items').replaceChildren(...differences.map(([id,fields])=>el('li',id+' · '+
      fields.map(({key,existing,candidate})=>(fieldNames[key]||key)+' 기존 '+(Array.isArray(existing)?existing.join(', '):existing)+
        ' / 후보 '+(Array.isArray(candidate)?candidate.join(', '):candidate)).join(' · '))));
    get('tx-audit-note').textContent='첨부 보고서 '+audit.issues.length+'건 · 중복 명칭 후보 '+audit.issueCounts.duplicate_name_candidate+
      '건 · 책갈피 연결 오류 '+audit.issueCounts.bookmark_invalid+'건';
    const courseEvidence=precision?.courses.find(row=>row.courseId===course.value);
    const courseFindings=courseEvidence?.findings||[];
    const countRepairs=precision?.courses.reduce((count,row)=>count+(row.repairs?.length||0),0)||0;
    get('tx-repair').hidden=!countRepairs;
    get('tx-precision-storage').textContent=countRepairs
      ? '이 브라우저에 저장된 교정본 · '+precision.courses.length+'개 과정'
      : '통합 교정본을 처음 사용할 때 정밀 검수 JSON을 불러오세요. 같은 브라우저에서는 다시 불러올 필요가 없습니다.';
    const answers=courseFindings.filter(finding=>finding.check==='math'&&finding.kind==='type');
    const subjectCount=model.courses.get(course.value).source.types.length;
    get('tx-precision-count').textContent=precision?'대표 문항 '+subjectCount+'개 중 독립 풀이 일치 '+
      answers.filter(finding=>finding.status==='verified').length+'건 · 오류 확인 '+answers.filter(finding=>finding.status==='issue').length+
      '건 · 판정 대기 '+(subjectCount-answers.filter(finding=>finding.status!=='pending').length)+'건'+
      (courseEvidence?.dispositions?.length?' · 교정 후 확인 '+courseEvidence.dispositions.filter(row=>row.verdict==='resolved').length+
        '건 · 실물 자료 필요 '+courseEvidence.dispositions.filter(row=>row.verdict==='external_material').length+'건':''):
      '정밀 검수 JSON을 불러오면 과정별 진행률과 근거를 확인할 수 있습니다.';
    get('tx-precision-course').replaceChildren(...courseFindings.filter(finding=>finding.kind==='course')
      .map(finding=>el('li',precisionLine(finding))));
    get('tx-issues').replaceChildren(...audit.issues.map(issue=>{
      const row=el('li');
      row.append(el('span',model.courses.get(issue.courseId)?.name+' · '+(issueNames[issue.kind]||issue.kind)+' · '+issue.id+' '),
        button('관련 항목 조회',()=>{
          course.value=issue.courseId;kind.value='type';query.value=issue.kind==='bookmark_invalid'?issue.id:'';
          get('tx-issue-filter').value='audit';get('tx-filter-state').value='';get('tx-stage').value='';
          unit.value='';area.value='';reset();
        }));
      return row;
    }));
    get('tx-undo-import').disabled=!prior;
    const archived=Object.entries(state.archive).reverse();
    get('tx-archive-title').textContent='삭제·병합 복구 '+archived.length+'건';
    get('tx-archive').replaceChildren(...archived.map(([id,record])=>{
      const row=el('li');
      row.append(el('span',(view.records.get(id)?.name||id)+' · '+id+' · '+(actionNames[record.action]||record.action)+' '),
        button('복구',()=>run(()=>commit({action:'restore',id},'항목을 검수 대기로 복구했습니다.'))));
      return row;
    }));
    get('tx-history-title').textContent='수정 이력 '+state.history.length+'건';
    get('tx-history').replaceChildren(...state.history.slice(-50).reverse().map(record=>
      el('li',new Date(record.at).toLocaleString('ko-KR')+' · '+(actionNames[record.action]||record.action)+' · '+record.ids.join(', ')+
        (record.precision?' · '+record.precision.note:''))));
    renderList();
  }
  function reset(){page=0;selected.clear();refresh();}
  function renderList(){
    const q=query.value.trim().toLowerCase();
    const stateFilter=get('tx-filter-state').value,stage=get('tx-stage').value,error=get('tx-issue-filter').value;
    const types=view.active.filter(item=>item.kind==='type'&&item.courseId===course.value&&
      (!unit.value||item.unitId===unit.value)&&(!area.value||(area.value==='@unlinked'?!item.bookmarkAreaIds.length:item.bookmarkAreaIds.includes(area.value))));
    const skillScope=new Set(types.flatMap(item=>[...item.skillIds,...item.coreSkillIds,...item.supportSkillIds]));
    list=(kind.value==='type'?types:view.active.filter(item=>
      item.kind==='skill'&&((item.courseId===course.value&&!unit.value&&!area.value)||skillScope.has(item.id))))
      .filter(item=>(!stateFilter||item.status===stateFilter)&&(!stage||(item.stage||item.representativeQuestion?.levelCandidate)===stage)&&
      (!error||error==='audit'&&auditFor(item).length||error==='conflict'&&view.comparison.conflicts.has(item.id)||
        error==='precision'&&outstandingPrecision(item,view).length||
        error==='broken'&&(item.unresolvedIds.length||item.kind==='type'&&!item.bookmarkAreaIds.length||
          item.bookmarkAreaIds?.some(id=>!view.areas.has(id)||view.areas.get(id).archived)))&&
      (!q||[item.id,item.name,item.representativeQuestion?.prompt].some(s=>s?.toLowerCase().includes(q))));
    const approved=list.filter(item=>item.status==='approved').length, rejected=list.filter(item=>item.status==='rejected').length;
    const pct=list.length?Math.round((approved+rejected)*100/list.length):0;
    get('tx-progress').textContent='조회 범위 '+list.length+'개 중 승인 '+approved+'개 · 반려 '+rejected+'개 · 검수 진행률 '+pct+'%';
    get('tx-progress-bar').value=pct;
    const pages=Math.max(1,Math.ceil(list.length/pageSize));
    page=Math.min(page,pages-1);
    get('tx-page').textContent=(page+1)+' / '+pages;
    get('tx-prev').disabled=page===0;
    get('tx-next').disabled=page===pages-1;
    get('tx-add').textContent=namedKind(kind.value)+' 추가';
    get('tx-list').replaceChildren(...list.slice(page*pageSize,(page+1)*pageSize).map(item=>{
      const row=el('li',undefined,'tx-row'); row.dataset.id=item.id;
      const check=el('input'); check.type='checkbox'; check.checked=selected.has(item.id);
      check.setAttribute('aria-label',item.name+' 선택');
      check.onchange=()=>{check.checked?selected.add(item.id):selected.delete(item.id);selectionText();};
      const content=el('div',undefined,'tx-row-info');
      const identities=[item.id,view.units.get(item.unitId)?.name,view.concepts.get(item.conceptId)?.name].filter(Boolean);
      content.append(el('strong',item.name),el('small',identities.join(' · ')));
      const badges=el('span',undefined,'tx-badges');
      badges.append(el('span',statuses[item.status],'tx-status-'+item.status));
      if(item.scopeStatus==='supplement')badges.append(el('span','보충·확장'));
      if(item.scopeStatus==='legacy_reference')badges.append(el('span','이전 기준'));
      if(item.stage||item.representativeQuestion?.levelCandidate)badges.append(el('span',item.stage||item.representativeQuestion.levelCandidate+' 후보'));
      for(const label of issuesFor(item))badges.append(el('span',label,'tx-warning'));
      content.append(badges);
      row.append(check,content,button('검수 열기',()=>open(item)));
      return row;
    }));
    if(!list.length)get('tx-list').append(el('li','조건에 맞는 항목이 없습니다.'));
    selectionText();
  }
  function selectionText(){
    get('tx-count').textContent='조회 '+list.length+'개 · 선택 '+selected.size+'개';
    get('tx-approve-selected').disabled=!selected.size;
    get('tx-approve-filtered').disabled=!list.some(item=>item.status!=='approved');
    get('tx-pick').disabled=!list.length;
    get('tx-clear').disabled=!selected.size;
  }
  const button=(label,onClick,primary=false)=>{
    const node=el('button',label,primary?'tx-primary':'');
    node.type='button';
    node.onclick=onClick;
    return node;
  };
  const run=fn=>{try{fn();}catch(error){tell(error.message,true);}};
  const precisionLine=finding=>precisionChecks[finding.check]+' · '+({verified:'일치',issue:'지적',pending:'보류'}[finding.status])+
    ' · '+finding.evidence+(finding.suggestion?' · 수정 제안 '+finding.suggestion:'');
  const showError=err=>{get('tx-error').textContent=err.message;};
  const dialogRun=fn=>{
    try{
      if(editorRevision!==stored)throw Error('다른 탭에서 검수 기록이 바뀌었습니다. 검수 창을 다시 여세요.');
      fn();
    }catch(error){showError(error);}
  };
  function approve(targets){
    const pending=targets.filter(item=>item.status!=='approved');
    const allowed=pending.filter(item=>!approvalProblem(item,view));
    const excluded=pending.length-allowed.length;
    if(!allowed.length){tell(pending.length?'연결 또는 정밀 검수 지적을 먼저 확인하세요.':'새로 승인할 항목이 없습니다.',true);return;}
    if(!confirm(allowed.length+'개 분류를 승인할까요?'+(excluded?' 검수가 필요한 '+excluded+'개는 보류합니다.':'')))return;
    commit({action:'approve',ids:allowed.map(item=>item.id)},allowed.length+'개 승인'+(excluded?' · '+excluded+'개 보류':''));
    selected.clear();renderList();
  }

  function field(host,label,name,value='',tag='input'){
    const wrapper=el('div'), caption=el('label',label);
    const input=el(tag);
    input.name=name;
    input.id='tx-field-'+name;
    caption.htmlFor=input.id;
    if(tag!=='select')input.value=value;
    wrapper.append(caption,input);
    host.append(wrapper);
    return input;
  }
  const ids=value=>[...new Set(String(value).split(/[\s,]+/).filter(Boolean))];
  function footer(host,onSave,extra=[]){
    const save=el('button','저장','tx-primary'); save.type='submit';
    host.replaceChildren(save,...extra,button('닫기',()=>editor.close()));
    form.onsubmit=e=>{e.preventDefault();dialogRun(onSave);};
  }
  function reviewDiagram(doc,diagram){
    const image=doc.createElement('img');
    image.alt=diagram.alt;
    image.src='data:image/png;base64,'+diagram.pngBase64;
    image.style.cssText='display:block;width:min(100%,480px);height:auto;margin:12px 0';
    return image;
  }
  function printDiagram(item){
    const popup=window.open('','_blank');
    if(!popup)throw Error('그래프 미리보기 팝업을 허용하세요.');
    const document=popup.document, question=item.representativeQuestion;
    document.title='대표 문항 인쇄 미리보기';
    const style=document.createElement('style');
    style.textContent='@page{size:A4 portrait;margin:15mm}@media print{button{display:none}}body{font:16px sans-serif}';
    const heading=document.createElement('h1'),prompt=document.createElement('p'),print=document.createElement('button');
    heading.textContent=item.name;prompt.textContent=question.prompt;print.textContent='인쇄 / PDF 저장';
    print.onclick=()=>popup.print();
    document.head.append(style);document.body.append(heading,prompt,reviewDiagram(document,question.diagram),print);
  }
  function open(item){
    editorRevision=stored;
    const itemKind=item?.kind||kind.value, courseId=item?.courseId||course.value;
    const content=get('tx-fields'), actions=get('tx-editor-actions'), context=get('tx-context');
    get('tx-editor-title').textContent=namedKind(itemKind)+(item?' 검수':' 추가');
    get('tx-editor-id').textContent=item?.id||model.courses.get(courseId).name;
    get('tx-error').textContent='';
    content.replaceChildren();context.replaceChildren();
    const differences=item&&view.comparison.conflicts.get(item.id);
    if(differences)for(const diff of differences)context.append(el('p',(fieldNames[diff.key]||diff.key)+' · 기존 '+diff.existing+' / 후보 '+diff.candidate,'tx-warning'));
    if(item?.unresolvedIds.length)context.append(el('p','현재 연결을 확인할 ID '+item.unresolvedIds.join(', '),'tx-warning'));
    if(item?.legacySkillIds?.length)context.append(el('p','원본의 이전 SKILL ID '+item.legacySkillIds.join(', '),'tx-muted'));
    for(const label of item?auditFor(item):[])context.append(el('p',(issueNames[label.kind]||label.kind)+' · '+label.id,'tx-warning'));
    const findings=item?view.precisionFindings.get(item.id)||[]:[];
    if(findings.length){
      const list=el('ul');
      list.append(...findings.map(finding=>el('li',precisionLine(finding),finding.status==='issue'?'tx-warning':'')));
      context.append(el('h4','정밀 검수 근거'),list);
    }
    const checkedRepair=item&&precision?.courses.find(row=>row.courseId===courseId)?.repairs?.find(row=>row.id===item.id);
    if(checkedRepair)context.append(el('p','교정 근거 · '+checkedRepair.reason),el('p','재검증 · '+checkedRepair.validation));
    if(item?.confirmedBookmarkAreaIds?.length)context.append(el('p','기존 책갈피 검수에서 연결된 영역 '+item.confirmedBookmarkAreaIds.join(', ')));
    const entry=el('div',undefined,'tx-editor-fields');
    content.append(entry);
    const name=field(entry,'명칭','name',item?.name);name.required=true;name.maxLength=240;
    const stage=field(entry,'학습 단계','stage','','select');
    options(stage,[['','단계 미확정'],...stageNames.map(n=>[n,n])]);stage.value=item?.stage||'';
    if(item?.representativeQuestion?.levelCandidate)context.append(el('p','원본 학습 단계 후보 '+item.representativeQuestion.levelCandidate,'tx-muted'));

    if(itemKind==='type'){
      const byUnit=field(entry,'단원','unitId','','select');
      const byConcept=field(entry,'개념','conceptId','','select');
      const units=[...view.units.values()].filter(u=>u.courseId===courseId);
      options(byUnit,units.map(u=>[u.id,u.name]));
      byUnit.value=item?.unitId||unit.value||units[0].id;
      const fillConcepts=()=>{
        options(byConcept,[...view.concepts.values()].filter(c=>c.unitId===byUnit.value).map(c=>[c.id,c.name]));
      };
      fillConcepts(); if(item?.conceptId)byConcept.value=item.conceptId; byUnit.onchange=fillConcepts;
      field(content,'책갈피 영역 ID','bookmarkAreaIds',item?.bookmarkAreaIds.join(', ')|| (area.value&&area.value!=='@unlinked'?area.value:''));
    }
    field(content,'선수학습 TYPE ID','prerequisiteTypeIds',item?.prerequisiteTypeIds.join(', ')||'');
    field(content,'선수학습 SKILL ID','prerequisiteSkillIds',item?.prerequisiteSkillIds.join(', ')||'');
    if(itemKind==='type'){
      field(content,'연결 SKILL ID','skillIds',item?.skillIds.join(', ')||'');
      field(content,'핵심 SKILL ID','coreSkillIds',item?.coreSkillIds.join(', ')||'');
      field(content,'보조 SKILL ID','supportSkillIds',item?.supportSkillIds.join(', ')||'');
    }
    const searchPanel=el('details');searchPanel.append(el('summary','연결할 고유 ID 찾기'));content.append(searchPanel);
    const lookup=field(searchPanel,'이름 또는 ID','lookup','');
    const result=el('select');result.setAttribute('aria-label','검색 결과');searchPanel.append(result);
    const destination=el('select');destination.setAttribute('aria-label','연결할 항목');
    const keys=[['prerequisiteTypeIds','선수학습 TYPE'],['prerequisiteSkillIds','선수학습 SKILL'],...(itemKind==='type'?
      [['skillIds','연결 SKILL'],['coreSkillIds','핵심 SKILL'],['supportSkillIds','보조 SKILL'],['bookmarkAreaIds','책갈피 영역']]:[])];
    options(destination,keys);searchPanel.append(destination);
    function find(){
      const target=destination.value, q=lookup.value.trim().toLowerCase();
      const list=target==='bookmarkAreaIds'?[...view.areas.values()].filter(a=>a.courseId===bookmarkCourseId(courseId)&&!a.archived):
        view.active.filter(a=>a.kind===(target==='prerequisiteTypeIds'?'type':'skill')&&a.id!==item?.id);
      options(result,list.filter(row=>(row.name+' '+row.id).toLowerCase().includes(q)).slice(0,30)
        .map(row=>[row.id,row.name+' · '+row.id]));
    }
    destination.onchange=find;lookup.oninput=find;find();
    searchPanel.append(button('ID 추가',()=>{
      if(!result.value)return;
      const input=form.elements.namedItem(destination.value);
      input.value=ids(input.value+' '+result.value).join(', ');
    }));
    if(itemKind==='type'){
      const question=item?.representativeQuestion||{};
      field(content,'대표 문항','prompt',question.prompt||'','textarea');
      if(question.diagram){
        content.append(reviewDiagram(document,question.diagram),button('대표 문항 그래프 인쇄 미리보기',()=>dialogRun(()=>printDiagram(item))));
        content.append(el('p','그림을 포함한 대표 문항은 검수 화면에서 대조하거나 인쇄할 수 있습니다.','tx-muted'));
      }
      field(content,'정답','answer',question.answer||'','textarea');
      field(content,'핵심 풀이','solutionCheck',question.solutionCheck||'','textarea');
      const isApproved=question.reviewStatus==='approved';
      content.append(el('p','대표 문항 검수 '+(isApproved?'승인 완료':'검수 대기'),'tx-muted'));
      if(question.visualReview)content.append(el('p','원본 시각 검수 참고 '+(typeof question.visualReview==='string'?question.visualReview:JSON.stringify(question.visualReview)),'tx-muted'));
    }
    const extra=[], verified=item?.representativeQuestion?.reviewStatus==='approved';
    if(item){
      if(outstandingPrecision(item,view).length){
        const note=field(content,'검수 지적 처리 근거','precisionNote','','textarea');
        note.maxLength=500;
        extra.push(button('저장된 항목의 지적 처리 기록',()=>dialogRun(()=>{
          commit({action:'confirmPrecision',id:item.id,note:note.value},'처리 근거를 저장했습니다. 승인 상태는 유지됩니다.');
          editor.close();
        })));
      }
      extra.push(button(item.status==='approved'?'승인 취소':'분류 승인',()=>dialogRun(()=>{
        const approved=item.status!=='approved';
        if(approved&&!confirm('이 분류를 승인할까요?'))return;
        commit({action:approved?'approve':'reopen',id:item.id},'분류 검수 상태를 저장했습니다.');editor.close();
      })),button('반려',()=>dialogRun(()=>{
        commit({action:'reject',id:item.id},'분류를 반려했습니다.');editor.close();
      })));
      if(itemKind==='type'){
        const correction=precision?.courses.find(row=>row.courseId===courseId)?.corrections.find(row=>row.id===item.id);
        if(correction&&Object.keys(correction.from).every(key=>item.representativeQuestion[key]===correction.from[key])){
          extra.push(button('대표 문항 수정안 채우기',()=>dialogRun(()=>{
            if(Object.entries(correction.from).some(([key,value])=>form.elements.namedItem(key).value!==value))
              throw Error('편집 중인 문항이 있습니다. 저장하거나 검수 창을 다시 여세요.');
            for(const [key,value] of Object.entries(correction.fields))form.elements.namedItem(key).value=value;
            get('tx-error').textContent='수정안을 채웠습니다. 확인하고 저장하세요.';
          })));
        }
        extra.push(button(verified?'대표 문항 승인 취소':'대표 문항 승인',()=>dialogRun(()=>{
          if(!verified&&['prompt','answer','solutionCheck'].some(key=>
            form.elements.namedItem(key).value.trim()!==item.representativeQuestion[key].trim()))throw Error('수정한 대표 문항을 먼저 저장하세요.');
          if(!verified&&!confirm('저장된 문항, 정답, 핵심 풀이를 검수했고 모두 승인할까요?'))return;
          commit({action:'verifyRepresentative',id:item.id,verified:!verified},'대표 문항 검수 상태를 저장했습니다.');editor.close();
        })));
        const reviewed=item.bookmarkAreaIds.length>0&&item.bookmarkAreaIds.every(id=>item.reviewedBookmarkAreaIds.includes(id));
        extra.push(button(reviewed?'책갈피 연결 승인 취소':'책갈피 연결 승인',()=>dialogRun(()=>{
          if(!reviewed&&JSON.stringify(ids(form.elements.namedItem('bookmarkAreaIds').value))!==JSON.stringify(item.bookmarkAreaIds))
            throw Error('변경한 책갈피 연결을 먼저 저장하세요.');
          if(!reviewed&&!confirm('이 TYPE과 저장된 책갈피 영역의 연결을 승인할까요?'))return;
          commit({action:'verifyBookmarks',id:item.id,verified:!reviewed},'책갈피 연결 검수 상태를 저장했습니다.');editor.close();
        })));
      }
      extra.push(button('병합',()=>operation('merge',item)),button('분할',()=>operation('split',item)),
        button('삭제',()=>dialogRun(()=>{
          if(!confirm(item.name+'을 검수 목록에서 삭제할까요? 복구 메뉴에서 되돌릴 수 있습니다.'))return;
          commit({action:'delete',id:item.id},'삭제 기록을 보관했습니다.');editor.close();
        })));
    }
    footer(actions,()=>{
      const fd=new FormData(form);
      const read=name=>String(fd.get(name)||'').trim();
      const fields={name:read('name'),stage:read('stage'),
        prerequisiteTypeIds:ids(read('prerequisiteTypeIds')),prerequisiteSkillIds:ids(read('prerequisiteSkillIds'))};
      if(itemKind==='type'){
        Object.assign(fields,{unitId:read('unitId'),conceptId:read('conceptId'),bookmarkAreaIds:ids(read('bookmarkAreaIds')),
          skillIds:ids(read('skillIds')),coreSkillIds:ids(read('coreSkillIds')),supportSkillIds:ids(read('supportSkillIds')),
          representativeQuestion:{origin:item?.representativeQuestion?.origin||'review_added',prompt:read('prompt'),answer:read('answer'),
            solutionCheck:read('solutionCheck'),reviewStatus:'pending_director_review'}});
      }
      commit({action:item?'edit':'add',id:item?.id,kind:itemKind,courseId,fields},'저장했습니다. 검수 상태는 대기입니다.');
      editor.close();
    },extra);
    if(!editor.open)editor.showModal();
  }
  function operation(action,item){
    const content=get('tx-fields'), actions=get('tx-editor-actions');
    get('tx-context').replaceChildren();
    get('tx-error').textContent='';
    get('tx-editor-title').textContent=namedKind(item.kind)+' '+actionNames[action];
    content.replaceChildren();
    if(action==='merge'){
      content.append(el('p','선택한 대상의 ID와 대표 문항을 유지합니다. 현재 ID는 연결 및 이력에 남습니다.'));
      const into=field(content,'유지할 항목','into','','select');
      options(into,[['','대상을 선택하세요'],...view.active.filter(row=>row.id!==item.id&&row.kind===item.kind&&row.courseId===item.courseId)
        .map(row=>[row.id,row.name+' · '+row.id])]); into.required=true;
    }else{
      content.append(el('p','첫 항목은 현재 ID를 유지합니다. 두 번째 항목은 새 ID를 받습니다.'));
      field(content,'첫 번째 명칭','first',item.name).required=true;
      field(content,'두 번째 명칭','second','').required=true;
    }
    footer(actions,()=>{
      const fd=new FormData(form);
      commit({action,id:item.id,into:fd.get('into'),first:String(fd.get('first')||'').trim(),
        second:String(fd.get('second')||'').trim()},actionNames[action]+' 결과를 저장했습니다.');
      editor.close();
    },[button('편집으로 돌아가기',()=>open(item))]);
  }

  function download(filename,value){
    const url=URL.createObjectURL(new Blob([JSON.stringify(value,null,2)],{type:'application/json'}));
    const link=el('a');link.href=url;link.download=filename;link.click();
    setTimeout(()=>URL.revokeObjectURL(url),1000);
  }
  get('tx-backup').onclick=()=>download('mnm-taxonomy-integrated-review.json',reviewBackup(state,legacyNow()));
  get('tx-export').onclick=()=>download('mnm-taxonomy-approved-transfer.json',approvedExport(model,view));
  get('tx-precision-import').onclick=()=>get('tx-precision-file').click();
  get('tx-repair').onclick=()=>run(()=>{
    const {state:next,accepted,skipped}=applyCandidateRepairs(model,state,view,precision);
    if(accepted.length){
      if(!confirm(accepted.length+'개를 검수 대기로 저장할까요? 기존 승인·반려·충돌 기록은 유지합니다.'))return;
      write(next);
    }
    get('tx-repair-skipped').replaceChildren(...skipped.map(row=>el('li',row.id+' · '+row.reason)));
    tell(accepted.length+'개를 교정 후보로 반영했습니다. · '+skipped.length+'개 유지');
  });
  get('tx-precision-file').onchange=async e=>{
    const file=e.target.files[0];e.target.value='';
    if(!file)return;
    try{
      if(file.size>8*1024*1024)throw Error('8MB 이하의 정밀 검수 JSON을 선택하세요.');
      const evidence=readPrecisionReview(JSON.parse(await file.text()),model);
      if(localStorage.getItem(precisionStorageKey)!==storedPrecision)
        throw Error('다른 탭에서 정밀 검수 근거를 갱신했습니다.');
      const encoded=JSON.stringify(evidence);
      localStorage.setItem(precisionStorageKey,encoded);
      storedPrecision=encoded;precision=evidence;
      if(editor.open)editor.close();
      reset();
      tell(evidence.courses.length+'개 과정의 정밀 검수 근거를 불러왔습니다.');
    }catch(error){tell('정밀 검수 불러오기 실패 · '+error.message,true);}
  };
  get('tx-import').onclick=()=>get('tx-file').click();
  get('tx-file').onchange=async e=>{
    const file=e.target.files[0];e.target.value='';
    if(!file)return;
    try{
      if(file.size>8*1024*1024)throw Error('8MB 이하의 통합 검수 백업을 선택하세요.');
      const next=restoreBackup(JSON.parse(await file.text()),model);
      if(!confirm('통합 검수 기록을 복구할까요? 현재 통합 검수는 되돌릴 수 있도록 보관합니다.'))return;
      write(next.state,{before:reviewBackup(state,legacyNow()),legacy:next.legacy,allowRecovery:true});
      tell('통합 검수 백업을 복구했습니다.');
    }catch(error){tell('복구 실패 · '+error.message,true);}
  };
  get('tx-undo-import').onclick=()=>run(()=>{
    if(!prior||!confirm('불러오기 직전 상태로 되돌릴까요?'))return;
    const restored=restoreBackup(prior,model);
    write(restored.state,{before:reviewBackup(state,legacyNow()),legacy:restored.legacy});tell('불러오기 직전 상태를 복구했습니다.');
  });
  get('tx-pick').onclick=()=>{
    for(const item of list.slice(page*pageSize,(page+1)*pageSize))selected.add(item.id);
    renderList();
  };
  get('tx-clear').onclick=()=>{selected.clear();renderList();};
  get('tx-approve-selected').onclick=()=>run(()=>approve(list.filter(item=>selected.has(item.id))));
  get('tx-approve-filtered').onclick=()=>run(()=>approve(list));
  get('tx-add').onclick=()=>open();
  get('tx-prev').onclick=()=>{page--;renderList();};
  get('tx-next').onclick=()=>{page++;renderList();};
  course.onchange=()=>{unit.value='';area.value='';reset();};
  for(const filter of [unit,area,kind,get('tx-stage'),get('tx-filter-state'),get('tx-issue-filter')])filter.onchange=reset;
  query.oninput=()=>{page=0;selected.clear();renderList();};
  function route(){
    if(root.hidden)return;
    const requested=new URLSearchParams(location.hash.split('?')[1]).get('area');
    const lookup=requested&&view.areas.get(requested);
    if(lookup){
      course.value=[...model.courses.values()].find(c=>c.bookmarkId===lookup.courseId)?.id||course.value;
      changeOptions(); unit.value='';area.value=requested;kind.value='type';query.value='';
      get('tx-issue-filter').value='';get('tx-stage').value='';get('tx-filter-state').value='';
      reset();
    }else refresh();
  }
  window.addEventListener('storage',e=>{
    if(e.key===reviewStorageKey){restoreStored();tell('다른 탭의 통합 검수 기록을 불러왔습니다.');}
    if(e.key===precisionStorageKey){if(editor.open)editor.close();restorePrecision();reset();}
    if([bookmarkStorageKey,'mnm-taxonomy-review-v2','mnm-taxonomy-review-v2-trash'].includes(e.key))refresh();
  });
  window.addEventListener('hashchange',route);
  restorePrecision();restoreStored();route();
}

start().catch(error=>{(get('tx-loading')||get('tx-status')).textContent='통합 검수 자료 연결 실패 · '+error.message;});
