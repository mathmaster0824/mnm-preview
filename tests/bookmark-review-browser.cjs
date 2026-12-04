const assert = require('node:assert/strict');
const {execFileSync} = require('node:child_process');
const {once} = require('node:events');
const {mkdtemp,readFile,rm} = require('node:fs/promises');
const {createServer} = require('node:http');
const {tmpdir} = require('node:os');
const path = require('node:path');
const {chromium} = require('playwright');

const root = path.resolve(__dirname,'..');
const storageKey = 'mnm-bookmark-areas-review-v1';
const taxonomyKey = 'mnm-taxonomy-review-v2';
const sourceFiles = new Set(['index.html','bookmark-areas.mjs','bookmark-print.mjs','bookmark-review.mjs','bookmark-review.css','mnm-bookmark-areas-v1.json',
  'taxonomy-integration.css','taxonomy-integration.mjs','taxonomy-review.mjs','mnm-taxonomy-integrated-candidate.json','mnm-taxonomy-integration-audit.json']);
const mime = {'.html':'text/html','.css':'text/css','.mjs':'text/javascript','.json':'application/json'};
let checks = 0;
function pass(label) { console.log('PASS '+ ++checks + ' '+label); }

async function run() {
  const scratch = await mkdtemp(path.join(tmpdir(),'mnm-bookmark-browser-'));
  const index = await readFile(path.join(root,'index.html'),'utf8');
  const original = JSON.parse(index.match(/const seed=(.+?);const extension=/)[1]);
  const extension = JSON.parse(index.match(/const extension=(.+?);const key=/)[1]);
  original.types = extension.types;
  original.skills = extension.skills;
  original.units[0].name = '저장된 TYPE·SKILL 검수 단원';
  original.units[0].status = 'approved';
  original.types[0].status = 'approved';
  original.skills[0].status = 'rejected';
  const older = structuredClone(original);
  older.units[0].name = '기존 복구본';
  const taxonomy = {[taxonomyKey]:JSON.stringify(original),[taxonomyKey+'-before-import']:JSON.stringify(older),
    [taxonomyKey+'-trash']:JSON.stringify([{parent:null,item:{id:'archived-legacy-unit',status:'rejected'}}])};
  const server = createServer(async (request,response) => {
    const file = request.url==='/' ? 'index.html' : request.url.slice(1);
    if (!sourceFiles.has(file)) { response.writeHead(404).end(); return; }
    response.setHeader('Content-Type',mime[path.extname(file)]+'; charset=utf-8');
    response.end(await readFile(path.join(root,file)));
  });
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  const origin = 'http://127.0.0.1:'+server.address().port;
  const browser = await chromium.launch({executablePath:process.env.MNM_CHROMIUM||'/usr/bin/chromium',args:['--no-sandbox']});
  try {
    const context = await browser.newContext({acceptDownloads:true,viewport:{width:1280,height:980}});
    await context.route('**/*',route => new URL(route.request().url()).origin===origin ? route.continue() : route.abort());
    await context.addInitScript(({taxonomy,taxonomyKey})=>{
      if (!localStorage.getItem(taxonomyKey)){
        Object.entries(taxonomy).forEach(([key,value])=>localStorage.setItem(key,value));
      }
    },{taxonomy,taxonomyKey});
    const page = await context.newPage();
    const pageErrors = [];
    page.on('pageerror',error=>pageErrors.push(error.message));
    await page.goto(origin);
    assert.equal(await page.locator('#taxonomy-review').getByText('저장된 TYPE·SKILL 검수 단원',{exact:false}).count(),1);
    await page.getByRole('link',{name:'책갈피 소분',exact:true}).click();
    await page.getByText(/17개 과정 · 479개 영역 · 승인 28개 · 검수 대기 451개/).waitFor();
    assert.equal(await page.locator('.bm-area').count(),28);
    assert.equal(await page.getByRole('button',{name:'이름 수정',exact:true}).count(),0);
    assert.equal(await page.getByRole('button',{name:'선택 과정 전체 승인'}).isEnabled(),false);
    pass('기존 TYPE·SKILL 저장본을 표시하고 최초 479개 학습 영역과 잠긴 28개 확인');

    const savedJson = async function(button){
      const [file] = await Promise.all([page.waitForEvent('download'),page.getByRole('button',{name:button,exact:true}).click()]);
      return JSON.parse(await readFile(await file.path(),'utf8'));
    };
    const approved = await savedJson('승인 영역 JSON 내보내기');
    const savedAreas = value => value.courses.flatMap(course=>course.units.flatMap(unit=>unit.areas));
    assert.equal(approved.dataset,'mnm-bookmark-areas-approved');
    assert.equal(savedAreas(approved).length,28);
    assert.ok(savedAreas(approved).every(area=>area.status==='approved'));
    pass('첫 수학훈련소 연동용 JSON은 원장 확정 28개만 포함');

    const course = page.getByLabel('학년·학기 / 과정'), unit = page.getByLabel('대단원',{exact:true});
    await course.selectOption('bm-e4-1');
    await unit.selectOption('bm-e4-1-u01');
    const currentRows = () => page.locator('.bm-area');
    const areaRow = id => currentRows().filter({has:page.getByText(id,{exact:true})});
    const first = 'bm-e4-1-u01-a01', second = 'bm-e4-1-u01-a02';
    const editor = page.locator('#bm-edit-dialog');
    const fillEditor = async (name,secondName) => {
      await editor.getByLabel('학습 영역 명칭',{exact:true}).fill(name);
      if (secondName) await editor.getByLabel('두 번째 영역 명칭').fill(secondName);
      await editor.getByRole('button',{name:'저장',exact:true}).click();
      await editor.waitFor({state:'hidden'});
    };
    await page.getByRole('button',{name:'영역 추가',exact:true}).click();
    await fillEditor('새 영역');
    await areaRow(first).getByRole('button',{name:'이름 수정'}).click();
    await fillEditor('수정한 자릿값');
    await areaRow(first).getByRole('button',{name:'수정한 자릿값 아래로 이동'}).click();
    assert.equal(await currentRows().nth(1).getAttribute('data-area-id'),first);
    await areaRow(first).getByRole('button',{name:'승인',exact:true}).click();
    assert.equal(await areaRow(first).getByRole('button',{name:'승인 취소'}).count(),1);
    await areaRow(first).getByRole('button',{name:'승인 취소'}).click();
    await areaRow(first).getByRole('button',{name:'삭제',exact:true}).click();
    assert.equal(await areaRow(first).count(),0);
    await page.getByText(/삭제·병합 기록 1건/).click();
    await page.getByRole('button',{name:'복구',exact:true}).click();
    assert.equal(await currentRows().nth(1).getAttribute('data-area-id'),first);
    pass('추가·명칭 수정·이동·개별 승인/취소·삭제/복구에서 기존 ID 유지');

    await areaRow(first).getByRole('checkbox').check();
    await areaRow(second).getByRole('checkbox').check();
    await page.getByRole('button',{name:'선택 병합',exact:true}).click();
    await fillEditor('병합 영역');
    assert.equal(await areaRow(first).count(),0);
    await areaRow(second).getByRole('button',{name:'분할',exact:true}).click();
    await fillEditor('분할 영역 A','분할 영역 B');
    assert.equal(await areaRow(second).getByText('분할 영역 A',{exact:true}).count(),1);
    await page.getByText('분할 영역 B',{exact:true}).waitFor();
    assert.equal(await currentRows().count(),5);
    pass('대단원 내 병합·분할과 원래 ID 및 새 ID 유지');

    page.once('dialog',confirmation=>confirmation.accept());
    await page.getByRole('button',{name:'대단원 승인',exact:true}).click();
    assert.equal(await currentRows().getByText('승인',{exact:true}).count(),5);
    const unitExport = await savedJson('승인 영역 JSON 내보내기');
    assert.equal(savedAreas(unitExport).length,33);
    page.once('dialog',confirmation=>confirmation.accept());
    await page.getByRole('button',{name:'선택 과정 전체 승인'}).click();
    await page.getByText(/초4-1 .* 100%/).waitFor();
    const backup = await savedJson('검수 JSON 백업');
    assert.equal(backup.dataset,'mnm-bookmark-areas-review');
    assert.equal(backup.courses.length,17);
    pass('대단원과 과정 범위 승인 및 승인 전용 내보내기');

    await areaRow(second).getByRole('button',{name:'이름 수정'}).click();
    await fillEditor('복구 전 값');
    const importInput = page.locator('#bm-import-file');
    const upload = value => importInput.setInputFiles({name:'backup.json',mimeType:'application/json',buffer:Buffer.from(JSON.stringify(value))});
    page.once('dialog',confirmation=>confirmation.accept());
    await upload(backup);
    await page.getByText('책갈피 검수 백업을 불러왔습니다.',{exact:true}).waitFor();
    await page.getByText('분할 영역 A',{exact:true}).waitFor();
    page.once('dialog',confirmation=>confirmation.accept());
    await page.getByRole('button',{name:'불러오기 전 상태 복구'}).click();
    await page.getByText('복구 전 값',{exact:true}).waitFor();
    const tampered = structuredClone(backup);
    tampered.courses.find(item=>item.id==='bm-m1-1').units[0].areas[0].name='바뀐 확정본';
    await upload(tampered);
    await page.getByText(/불러오기 실패 .* 확정한 중1-1/).waitFor();
    await page.getByText('복구 전 값',{exact:true}).waitFor();
    await upload(original);
    await page.getByText(/불러오기 실패 .* 검수 백업 JSON/).waitFor();
    pass('JSON 복구/되돌리기와 손상된 확정본, TYPE·SKILL 백업 거부');

    const taxonomyRead = () => page.evaluate(keys=>Object.fromEntries(keys.map(key=>[key,localStorage.getItem(key)])),Object.keys(taxonomy));
    assert.deepEqual(await taxonomyRead(),taxonomy);
    await page.reload();
    await course.selectOption('bm-e4-1');
    await page.getByText('복구 전 값',{exact:true}).waitFor();
    await page.getByRole('link',{name:'TYPE·SKILL 검수',exact:true}).click();
    const bookmarkBefore = await page.evaluate(key=>localStorage.getItem(key),storageKey);
    await page.locator('#course').selectOption('M1-1');
    await page.locator('#taxonomy-review').getByText('저장된 TYPE·SKILL 검수 단원',{exact:false}).waitFor();
    await page.getByRole('button',{name:'단원 추가',exact:true}).click({trial:true});
    page.once('dialog',confirmation=>confirmation.accept('TYPE·SKILL 회귀 검사용 단원'));
    await page.getByRole('button',{name:'단원 추가',exact:true}).click();
    await page.getByText('TYPE·SKILL 회귀 검사용 단원',{exact:false}).waitFor();
    assert.equal(await page.evaluate(key=>localStorage.getItem(key),storageKey),bookmarkBefore);
    pass('재접속 후 소분 보존과 TYPE·SKILL 저장·복구·삭제 키 양방향 격리');

    await page.getByRole('link',{name:'책갈피 소분',exact:true}).click();
    await course.selectOption('bm-m1-1');
    await page.getByRole('button',{name:'인쇄 미리보기'}).click();
    await page.getByText(/28개 영역 · A4 가로/).waitFor();
    assert.equal(await page.locator('.bm-print-card [data-area-id]').count(),28);
    assert.ok(await page.locator('.bm-print-card').evaluateAll(cards=>cards.every(card=>card.scrollHeight<=card.clientHeight+1)));
    await page.getByLabel('인쇄 교재명').fill('책갈피 인쇄 테스트');
    const pdfPath=path.join(scratch,'bookmark.pdf');
    await page.pdf({path:pdfPath,preferCSSPageSize:true,printBackground:true});
    const info = execFileSync('pdfinfo',[pdfPath],{encoding:'utf8'});
    assert.match(info,/Pages:\s+1\b/);
    assert.match(info,/Page size:\s+84[12][.\d]* x 59[45][.\d]* pts/);
    const content = execFileSync('pdftotext',[pdfPath,'-'],{encoding:'utf8'});
    assert.match(content,/G\.L의\s*활용/);
    assert.ok(!content.includes('검수 JSON 백업'));
    if(process.env.MNM_BOOKMARK_SCREENSHOTS) await page.screenshot({path:path.join(process.env.MNM_BOOKMARK_SCREENSHOTS,'print.png'),fullPage:true});
    pass('중1-1 책갈피 28개가 들어간 A4 가로 PDF를 실제 생성');

    await page.getByRole('button',{name:'검수로 돌아가기'}).click();
    await course.selectOption('bm-e4-2');
    await page.getByRole('button',{name:'인쇄 미리보기'}).click();
    await page.getByText('완북 트래커 · 검수용 초안',{exact:true}).first().waitFor();
    await page.getByRole('checkbox',{name:'승인된 영역만'}).check();
    await page.getByText('선택 범위에 인쇄할 학습 영역이 없습니다.',{exact:true}).waitFor();
    assert.equal(await page.getByRole('button',{name:'인쇄 / PDF 저장'}).isEnabled(),false);
    await page.getByRole('button',{name:'검수로 돌아가기'}).click();
    await page.setViewportSize({width:390,height:844});
    assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth));
    if(process.env.MNM_BOOKMARK_SCREENSHOTS) await page.screenshot({path:path.join(process.env.MNM_BOOKMARK_SCREENSHOTS,'mobile.png'),fullPage:true});
    assert.deepEqual(pageErrors,[]);
    pass('인쇄의 승인 필터·초안 표시 및 모바일 레이아웃');

    await page.setViewportSize({width:1280,height:980});
    const extended = structuredClone(backup);
    const crowded = extended.courses.find(item=>item.id==='bm-e4-2').units[0];
    for (let i=0; i<90; i++) {
      crowded.areas.push({id:crowded.id+'-a-print-'+i,name:'인쇄 범위를 점검하는 학습 영역 '.repeat(4)+i,
        order:crowded.areas.length+1,status:'draft',typeIds:[]});
    }
    page.once('dialog',confirmation=>confirmation.accept());
    await upload(extended);
    await page.getByText('책갈피 검수 백업을 불러왔습니다.',{exact:true}).waitFor();
    await unit.selectOption(crowded.id);
    await page.getByRole('button',{name:'인쇄 미리보기'}).click();
    await page.getByRole('checkbox',{name:'승인된 영역만'}).uncheck();
    const pageCount = await page.locator('.bm-print-sheet').count();
    assert.ok(pageCount>1);
    assert.equal(await page.locator('.bm-print-card [data-area-id]').count(),crowded.areas.length);
    assert.ok(await page.locator('.bm-print-card').evaluateAll(cards=>cards.every(card=>card.scrollHeight<=card.clientHeight+1)));
    const output = path.join(scratch,'multiple.pdf');
    await page.pdf({path:output,preferCSSPageSize:true,printBackground:true});
    assert.match(execFileSync('pdfinfo',[output],{encoding:'utf8'}),new RegExp('Pages:\\s+'+pageCount+'\\b'));
    pass('긴 학습 영역 이름을 다음 책갈피로 이어 인쇄하며 빈 페이지와 누락 없음');
  } finally {
    await browser.close();
    await new Promise(resolve=>server.close(resolve));
    await rm(scratch,{recursive:true,force:true});
  }
}

run().catch(error=>{console.error(error);process.exitCode=1;});
