const channelId = '1571167749558902885';
const positionFields = ['币种','方向','持仓量','开仓均价','当前价格','保证金','实际杠杆','强平价格','已实现盈亏'];
const summaryFields = ['总保证金','总浮动收益','总已实现盈亏'];
const positionsTitle = /^(?:📋\s*)?全部持仓\s*[｜|]/u;
const cardTitle = /^(?:📋\s*)?(?:全部持仓|加仓|减仓|开仓|平仓)\s*[｜|]/u;
const updateFooter = /^熬鹰当前全部持仓\s*·\s*更新时间[：:]\s*(.*)$/u;

function formatPositions(lines) {
  const positions = [];
  const summary = new Map();
  let current = null;
  let updatedAt = '';
  for (const rawLine of lines.slice(1)) {
    const line = rawLine.trim();
    const footer = line.match(updateFooter);
    if (footer) { updatedAt = footer[1]; continue; }
    if (/^[A-Z0-9][A-Z0-9._/-]*\s*[｜|]/iu.test(line)) {
      current = {heading:line,fields:new Map()};
      positions.push(current);
      continue;
    }
    const field = line.match(/^([^：:]+)[：:]\s*(.*)$/u);
    if (!field) continue;
    const label = field[1].trim();
    if (summaryFields.includes(label)) summary.set(label,field[2]);
    else if (positionFields.includes(label)) {
      if (!current) {
        current = {heading:'',fields:new Map()};
        positions.push(current);
      }
      current.fields.set(label,field[2]);
    }
  }
  return [lines[0].trim(),
    ...positions.flatMap(position => [position.heading,
      ...positionFields.map(label => `${label}：${position.fields.get(label) ?? ''}`)]),
    '账户汇总',...summaryFields.map(label => `${label}：${summary.get(label) ?? ''}`),updatedAt].join('\n');
}

function displayBody(raw) {
  const body = String(raw ?? '');
  const lines = body.split(/\r?\n/u);
  const output = [];
  let changed = false;
  for (let index = 0; index < lines.length; index++) {
    if (!positionsTitle.test(lines[index].trim())) { output.push(lines[index]); continue; }
    let end = index + 1;
    while (end < lines.length && !updateFooter.test(lines[end].trim()) && !cardTitle.test(lines[end].trim())) end++;
    if (end < lines.length && updateFooter.test(lines[end].trim())) end++;
    output.push(formatPositions(lines.slice(index,end)));
    index = end - 1;
    changed = true;
  }
  return changed ? output.join('\n') : body;
}

module.exports = {channelId,displayBody};
