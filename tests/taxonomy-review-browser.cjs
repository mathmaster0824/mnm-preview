const assert = require('node:assert/strict');
const {once} = require('node:events');
const {readFile} = require('node:fs/promises');
const {createServer} = require('node:http');
const path = require('node:path');
const {chromium} = require('playwright');

const root=path.resolve(__dirname,'..');
const legacyKey='mnm-taxonomy-review-v2', bookmarkKey='mnm-bookmark-areas-review-v1', reviewKey='mnm-taxonomy-integrated-review-v1';
const first='M1-1-factor-C01-T01', second='M1-1-factor-C01-T02', skill='SK-001';
const contentTypes={'.html':'text/html','.mjs':'text/javascript','.css':'text/css','.json':'application/json'};
let checks=0;
const pass=label=>console.log('PASS '+ ++checks +' '+label);

async function run(){
  const index=await readFile(path.join(root,'index.html'),'utf8');
  const state=JSON.parse(index.match(/const seed=(.+?);const extension=/)[1]);
  const extension=JSON.parse(index.match(/const extension=(.+?);const key=/)[1]);
  const bookmarkSeed=JSON.parse(await readFile(path.join(root,'mnm-bookmark-areas-v1.json'),'utf8'));
  const {createReviewBackup,initialBookmarkCourses}=await import('../bookmark-areas.mjs');
  state.types=extension.types; state.skills=extension.skills;
  const edit=state.types.find(t=>t.id===first);
  edit.name='보존할 기존 TYPE 편집'; edit.status='approved';
  state.skills.find(s=>s.id===skill).status='rejected';
  let courses=initialBookmarkCourses(bookmarkSeed);
  courses.find(c=>c.id==='bm-e4-1').units[0].areas[0].name='보존할 기존 책갈피 편집';
  const bookmarkSaved={current:createReviewBackup(courses,bookmarkSeed),beforeImport:null};
  const original={
    [legacyKey]:JSON.stringify(state),
    [legacyKey+'-before-import']:JSON.stringify({example:'기존 복구 데이터'}),
    [legacyKey+'-trash']:JSON.stringify([{parent:'@types',item:{id:second,name:'기존 삭제 표시'}}]),
    [bookmarkKey]:JSON.stringify(bookmarkSaved),
  };
  const files=new Set(['index.html','bookmark-areas.mjs','bookmark-print.mjs','bookmark-review.mjs','bookmark-review.css',
    'mnm-bookmark-areas-v1.json','mnm-taxonomy-integrated-candidate.json','mnm-taxonomy-integration-audit.json',
    'taxonomy-integration.mjs','taxonomy-review.mjs','taxonomy-precision.mjs','taxonomy-integration.css']);
  const server=createServer(async (req,res)=>{
    const name=new URL(req.url,'http://127.0.0.1').pathname.slice(1)||'index.html';
    if(!files.has(name))return res.writeHead(404).end();
    res.setHeader('Content-Type',contentTypes[path.extname(name)]+'; charset=utf-8');
    res.end(await readFile(path.join(root,name)));
  });
  const live=process.env.MNM_LIVE_PREVIEW_URL;
  if(!live){server.listen(0,'127.0.0.1');await once(server,'listening');}
  const url=live||'http://127.0.0.1:'+server.address().port+'/';
  const origin=new URL(url).origin;
  const browser=await chromium.launch({executablePath:process.env.MNM_CHROMIUM||'/usr/bin/chromium',
    args:['--no-sandbox','--no-proxy-server']});
  try{
    const context=await browser.newContext({acceptDownloads:true,viewport:{width:1280,height:1000}});
    if(!live)await context.route('**/*',route=>new URL(route.request().url()).origin===origin?route.continue():route.abort());
    await context.addInitScript(({origin,original,legacyKey})=>{
      if(location.origin===origin&&!localStorage.getItem(legacyKey)){
        for(const [key,value] of Object.entries(original))localStorage.setItem(key,value);
      }
    },{origin,original,legacyKey});
    const page=await context.newPage();
    page.setDefaultTimeout(12000);
    const errors=[];page.on('pageerror',err=>errors.push(err.message));
    const readStored=()=>page.evaluate(keys=>Object.fromEntries(keys.map(key=>[key,localStorage.getItem(key)])),Object.keys(original));
    await page.goto(url);
    const panel=page.locator('#integration-review'), editor=panel.getByRole('dialog');
    const filter=page.getByLabel('과정 · 학년 / 학기');
    const unit=page.locator('#tx-unit'), area=page.locator('#tx-area'), kind=page.locator('#tx-kind');
    const row=id=>page.locator('.tx-row[data-id="'+id+'"]');
    const query=panel.getByRole('searchbox');
    const browse=async id=>{await query.fill(id);await row(id).getByRole('button',{name:'검수 열기'}).click();};
    const save=async()=>{await editor.getByRole('button',{name:'저장',exact:true}).click();await editor.waitFor({state:'hidden'});};
    const accepted=async action=>{page.once('dialog',d=>d.accept());await action();};
    const download=async name=>{
      const [file]=await Promise.all([page.waitForEvent('download'),panel.getByRole('button',{name,exact:true}).click()]);
      return JSON.parse(await readFile(await file.path(),'utf8'));
    };
    await panel.getByText(/17개 과정 · TYPE 1,314개 · SKILL 1,162개 · 대표 문항 1,314개 · 책갈피 479개 영역/).waitFor();
    assert.equal(await filter.locator('option').count(),17);
    await query.fill(first);
    assert.match(await row(first).innerText(),/보존할 기존 TYPE 편집/);
    assert.match(await row(first).innerText(),/기존 값 차이/);
    await query.fill(second);
    assert.equal(await row(second).count(),0);
    assert.deepEqual(await readStored(),original);
    assert.equal(await page.evaluate(key=>localStorage.getItem(key),reviewKey),null);
    pass('실제 후보 집계와 기존 승인·수정·삭제 상태를 읽고 기존 저장 키를 그대로 유지');

    await panel.getByText('첨부 검사 보고서',{exact:true}).click();
    assert.equal(await panel.locator('#tx-issues li').count(),5);
    await panel.locator('#tx-issues li').filter({hasText:'M3-2-NEW-STAT-02'}).getByRole('button').click();
    await row('M3-2-NEW-STAT-02').getByRole('button',{name:'검수 열기'}).click();
    await accepted(()=>editor.getByRole('button',{name:'분류 승인',exact:true}).click());
    assert.match(await editor.locator('#tx-error').innerText(),/책갈피 영역/);
    await editor.getByRole('button',{name:'닫기'}).click();
    pass('검사 보고서의 중복 및 오류 5건을 표시하고 미연결 TYPE 승인을 차단');

    await filter.selectOption('M1-1');
    await panel.locator('#tx-issue-filter').selectOption('');
    await browse(first);
    assert.equal(await editor.getByLabel('대표 문항',{exact:true}).inputValue(),'1, 2, 9, 11 중 소수를 모두 구하시오.');
    await editor.getByLabel('명칭',{exact:true}).fill('통합 검수에서 수정한 TYPE');
    await editor.getByLabel('학습 단계',{exact:true}).selectOption('심화');
    await editor.getByLabel('대표 문항',{exact:true}).fill('검수 시험 문항');
    await editor.getByLabel('정답',{exact:true}).fill('검수 정답');
    await editor.getByLabel('핵심 풀이',{exact:true}).fill('검수 풀이');
    await editor.getByLabel('선수학습 SKILL ID').fill('SK-002');
    await save();
    await browse(first);
    await accepted(()=>editor.getByRole('button',{name:'대표 문항 승인',exact:true}).click());
    await browse(first);
    await accepted(()=>editor.getByRole('button',{name:'책갈피 연결 승인',exact:true}).click());
    await browse(first);
    await accepted(()=>editor.getByRole('button',{name:'분류 승인',exact:true}).click());
    const exportJson=await download('승인된 분류 내보내기');
    const exported=exportJson.records.find(t=>t.id===first);
    assert.equal(exported.representativeQuestion.answer,'검수 정답');
    assert.deepEqual(exported.bookmarkAreaIds,['bm-m1-1-u01-a01']);
    assert.equal(exported.stage,'심화');
    assert.equal(exportJson.productionApproved,false);
    pass('대표 문항·정답·풀이 편집과 단계 및 선수학습 연결, 명시적 승인·연동본 분리');

    await query.fill('');
    await unit.selectOption('M1-1-factor');
    await panel.getByRole('button',{name:'TYPE 추가',exact:true}).click();
    await editor.getByLabel('명칭',{exact:true}).fill('새 TYPE 검수');
    await editor.getByLabel('책갈피 영역 ID',{exact:true}).fill('bm-m1-1-u01-a01');
    await editor.getByLabel('선수학습 TYPE ID',{exact:true}).fill(first);
    await save();
    await query.fill('새 TYPE 검수');
    const uuid=await panel.locator('.tx-row').getAttribute('data-id');
    assert.ok(uuid.startsWith('M1-1-TYPE-'));
    await area.selectOption('bm-m1-1-u01-a01');
    assert.equal(await row(uuid).count(),1);
    await row(uuid).getByRole('button',{name:'검수 열기'}).click();
    await editor.getByRole('button',{name:'분할',exact:true}).click();
    await editor.getByLabel('첫 번째 명칭').fill('첫 번째 TYPE');
    await editor.getByLabel('두 번째 명칭').fill('두 번째 TYPE');
    await save();
    await query.fill('두 번째 TYPE');
    const splitId=await panel.locator('.tx-row').getAttribute('data-id');
    assert.notEqual(splitId,uuid);
    await browse(splitId);
    await editor.getByRole('button',{name:'병합',exact:true}).click();
    await editor.getByLabel('유지할 항목').selectOption(uuid);
    await save();
    assert.equal(await row(splitId).count(),0);
    pass('책갈피·단원 필터, TYPE 추가·분할·병합 및 원래 ID 보존');

    await kind.selectOption('skill');
    await unit.selectOption('');
    await area.selectOption('');
    await query.fill('');
    await panel.getByRole('button',{name:'SKILL 추가',exact:true}).click();
    await editor.getByLabel('명칭',{exact:true}).fill('검수 새 SKILL');
    await save();
    await query.fill('검수 새 SKILL');
    const newSkill=await panel.locator('.tx-row').getAttribute('data-id');
    await browse(newSkill);
    await editor.getByLabel('명칭',{exact:true}).fill('수정한 SKILL');
    await save();
    await browse(newSkill);
    await editor.getByRole('button',{name:'분할',exact:true}).click();
    await editor.getByLabel('두 번째 명칭').fill('분할된 SKILL');
    await save();
    await query.fill('분할된 SKILL');
    const splitSkill=await panel.locator('.tx-row').getAttribute('data-id');
    await browse(splitSkill);
    await editor.getByRole('button',{name:'병합',exact:true}).click();
    await editor.getByLabel('유지할 항목').selectOption(newSkill);
    await save();
    await browse(newSkill);
    await accepted(()=>editor.getByRole('button',{name:'삭제',exact:true}).click());
    await panel.getByText(/삭제·병합 복구/).click();
    await panel.locator('#tx-archive li').filter({hasText:newSkill}).getByRole('button',{name:'복구'}).click();
    await row(newSkill).getByRole('checkbox').check();
    await accepted(()=>panel.getByRole('button',{name:'선택 승인',exact:true}).click());
    assert.match(await row(newSkill).innerText(),/승인/);
    pass('SKILL 생성·편집·병합·분할·삭제 복구와 선택 승인');

    const json=await download('통합 검수 JSON 백업');
    assert.equal(json.state.archive[splitId].into,uuid);
    assert.equal(json.state.archive[splitSkill].into,newSkill);
    assert.equal(json.state.edits[newSkill].status,'approved');
    assert.ok(json.state.history.length>=12);
    const prior=structuredClone(json);
    delete prior.state.edits[first];
    await accepted(()=>panel.locator('#tx-file').setInputFiles({
      name:'test-review.json',mimeType:'application/json',buffer:Buffer.from(JSON.stringify(prior)),
    }));
    await panel.getByText('통합 검수 백업을 복구했습니다.').waitFor();
    await accepted(()=>panel.getByRole('button',{name:'불러오기 전으로 복구'}).click());
    await panel.getByText('불러오기 직전 상태를 복구했습니다.').waitFor();
    assert.deepEqual((await download('통합 검수 JSON 백업')).state,json.state);
    await page.reload();
    await browse(first);
    assert.equal(await editor.getByLabel('정답',{exact:true}).inputValue(),'검수 정답');
    await editor.getByRole('button',{name:'닫기'}).click();
    assert.deepEqual(await readStored(),original);
    pass('백업 가져오기·직전 복구·재접속과 기존 4개 검수 저장 키 보존');

    await page.getByRole('link',{name:'책갈피 소분',exact:true}).click();
    await page.locator('#bm-course').selectOption('bm-e4-1');
    const areaLink=page.locator('[data-area-id="bm-e4-1-u01-a01"] .bm-taxonomy-link');
    await areaLink.click();
    assert.equal(await filter.inputValue(),'E4-1');
    assert.equal(await area.inputValue(),'bm-e4-1-u01-a01');
    assert.ok(await panel.locator('.tx-row').count()>0);
    await page.setViewportSize({width:390,height:844});
    assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1));
    assert.deepEqual(errors,[]);
    pass('기존 책갈피에서 승인 여부를 바꾸지 않고 연결 TYPE 조회 및 모바일 폭 검사');
    if(process.env.MNM_PRECISION_FIXTURE){
      await page.setViewportSize({width:1280,height:1000});
      const beforePrecision=await download('통합 검수 JSON 백업');
      await panel.locator('#tx-precision-file').setInputFiles(process.env.MNM_PRECISION_FIXTURE);
      await panel.getByText('17개 과정의 정밀 검수 근거를 불러왔습니다.').waitFor();
      assert.deepEqual((await download('통합 검수 JSON 백업')).state,beforePrecision.state);
      await filter.selectOption('E6-2');
      await panel.locator('#tx-issue-filter').selectOption('precision');
      const corrected='E6-2-DRAFT-U04-C01-T06';
      await browse(corrected);
      await editor.getByText('정밀 검수 근거',{exact:true}).waitFor();
      await editor.getByRole('button',{name:'대표 문항 수정안 채우기'}).click();
      assert.match(await editor.getByLabel('대표 문항',{exact:true}).inputValue(),/A는 12개, B는 18개/);
      await save();
      await page.reload();
      await filter.selectOption('E6-2');
      await browse(corrected);
      assert.match(await editor.getByLabel('대표 문항',{exact:true}).inputValue(),/A는 12개, B는 18개/);
      await editor.getByLabel('검수 지적 처리 근거').fill('합성 원장 상호작용 테스트');
      await editor.getByRole('button',{name:'저장된 항목의 지적 처리 기록'}).click();
      await editor.waitFor({state:'hidden'});
      const after=await download('통합 검수 JSON 백업');
      assert.equal(after.state.edits[corrected].status,'candidate');
      assert.equal(after.state.edits[corrected].representativeQuestion.reviewStatus,'pending_director_review');
      assert.equal(after.state.history.at(-1).action,'confirmPrecision');
      assert.deepEqual(await readStored(),original);
      assert.deepEqual(errors,[]);
      pass('실제 17과정 근거 불러오기, 원본 ID와 승인 기록 보존, 수정안 명시 저장·지적 처리 및 재접속');
    }
    if(process.env.MNM_R22_FIXTURE){
      const baseline=await download('통합 검수 JSON 백업');
      const artifact=JSON.parse(await readFile(process.env.MNM_R22_FIXTURE,'utf8'));
      await panel.locator('#tx-precision-file').setInputFiles(process.env.MNM_R22_FIXTURE);
      await panel.getByText('17개 과정의 정밀 검수 근거를 불러왔습니다.').waitFor();
      await panel.getByText('이 브라우저에 저장된 교정본 · 17개 과정',{exact:true}).waitFor();
      assert.deepEqual((await download('통합 검수 JSON 백업')).state,baseline.state);
      await accepted(()=>panel.getByRole('button',{name:'재검산 교정본 반영',exact:true}).click());
      await panel.getByRole('status').filter({hasText:/[1-9]\d*개를 교정 후보로 반영/}).waitFor();
      const state=(await download('통합 검수 JSON 백업')).state;
      const firstRepair=artifact.courses.flatMap(course=>course.repairs).find(row=>row.fields.representativeQuestion&&state.edits[row.id]);
      assert.deepEqual(state.edits[first],baseline.state.edits[first]);
      assert.equal(state.history.at(-1).action,'applyCandidateRepairs');
      assert.equal(state.edits[firstRepair.id].representativeQuestion.prompt,firstRepair.fields.representativeQuestion.prompt);
      assert.equal(state.edits[firstRepair.id].representativeQuestion.reviewStatus,'pending_director_review');
      await page.reload();
      await panel.getByText('이 브라우저에 저장된 교정본 · 17개 과정',{exact:true}).waitFor();
      assert.equal((await download('통합 검수 JSON 백업')).state.edits[firstRepair.id].status,'candidate');
      await filter.selectOption('H-D1');
      await browse('H-D1-DRAFT-U01-C01-EXT002');
      await editor.locator('img').waitFor();
      const [popup]=await Promise.all([page.waitForEvent('popup'),
        editor.getByRole('button',{name:'대표 문항 그래프 인쇄 미리보기'}).click()]);
      await popup.getByRole('button',{name:'인쇄 / PDF 저장'}).waitFor();
      await popup.getByRole('img').evaluate(image=>image.decode());
      assert.ok((await popup.pdf({preferCSSPageSize:true})).length>15000);
      assert.equal(await popup.getByText('극한값 3, 함숫값 5',{exact:true}).count(),0);
      await popup.close();
      await editor.getByRole('button',{name:'닫기',exact:true}).click();
      assert.deepEqual(await readStored(),original);
      assert.deepEqual(errors,[]);
      pass('실제 r22 교정본 일괄 반영, 기존 승인·편집·저장 키 유지, 수정 문항 검수 대기 및 그래프 A4 인쇄');
    }
    console.log('TOTAL '+checks+' '+(live?'deployed':'local'));
  }finally{
    await browser.close();
    if(!live)server.close();
  }
}
run().catch(error=>{console.error(error);process.exitCode=1;});
