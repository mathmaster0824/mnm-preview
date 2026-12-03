function make(tag, className, text) {
  const element = document.createElement(tag);
  if (className) element.className = className;
  if (text) element.textContent = text;
  return element;
}

function addCard(sheets, title, courseName, hasDrafts, number) {
  let sheet = sheets.lastElementChild;
  if (!sheet || sheet.children.length === 2) {
    sheet = make('div','bm-print-sheet');
    sheets.append(sheet);
  }
  const card = make('article','bm-print-card');
  card.append(
    make('small','',hasDrafts ? '완북 트래커 · 검수용 초안' : '완북 트래커'),
    make('h2','',title),
    make('b','',number > 1 ? courseName+' · 계속 '+number : courseName),
    make('p','','이름: __________________'),
    make('p','','이 책을 통해 무엇을 배우고 싶나요?'),
    make('div','bm-print-line'),
    make('div','bm-print-line'),
    make('p','','어떤 마음가짐으로 공부할 건가요?'),
    make('div','bm-print-line'),
    make('div','bm-print-line'),
    make('p','','시작: ____________  목표: ____________'),
  );
  const body = make('div','bm-print-card-body');
  card.append(body,
    make('p','','이 책을 통해 무엇을 배웠나요?'),
    make('div','bm-print-line'),
    make('div','bm-print-line'),
    make('p','','완북일: ____________  별점: ☆☆☆☆☆'),
  );
  sheet.append(card);
  return {body,card};
}

export function renderBookmarkSheets(sheets, course, unitId, title, approvedOnly) {
  const units = course.units.filter(unit => !unitId || unit.id === unitId).map(unit => ({
    name:unit.name, areas:unit.areas.filter(area => !approvedOnly || area.status === 'approved'),
  })).filter(unit => unit.areas.length);
  sheets.replaceChildren();
  if (!units.length) return 0;
  const hasDrafts = units.some(unit => unit.areas.some(area => area.status === 'draft'));
  let cardNumber = 1;
  let current = addCard(sheets,title,course.name,hasDrafts,cardNumber);
  for (const unit of units) {
    const addGroup = () => {
      const group = make('div','bm-print-group'), grid = make('div','bm-print-grid');
      group.append(make('b','',unit.name),grid);
      current.body.append(group);
      return grid;
    };
    let grid = addGroup();
    for (const area of unit.areas) {
      const cell = make('div','');
      cell.append(make('i',''),make('span','',area.name));
      cell.dataset.areaId = area.id;
      grid.append(cell);
      if (current.card.scrollHeight <= current.card.clientHeight + 1) continue;
      cell.remove();
      if (!grid.children.length) grid.parentElement.remove();
      current = addCard(sheets,title,course.name,hasDrafts,++cardNumber);
      grid = addGroup();
      grid.append(cell);
    }
  }
  return units.reduce((total,unit) => total + unit.areas.length,0);
}
