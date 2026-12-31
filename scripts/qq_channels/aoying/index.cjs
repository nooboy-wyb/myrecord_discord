const channelId = '1571167749558902885';
const positionFields = ['币种','方向','持仓量','开仓均价','当前价格','保证金','实际杠杆','强平价格','已实现盈亏'];
const summaryFields = ['总保证金','总浮动收益','总已实现盈亏'];
const positionsTitle = /^(?:📋\s*)?全部持仓\s*[｜|]/u;
const cardTitle = /^(?:📋\s*)?(?:全部持仓|加仓|减仓|开仓|平仓)\s*[｜|]/u;
const updateFooter = /^熬鹰当前全部持仓\s*·\s*更新时间[：:]\s*(.*)$/u;
const signalTitle = /^(?:📋\s*)?(?:加仓|减仓|开仓|平仓)\s*[｜|]/u;
const signalFooter = /^熬鹰交易信号\s*·\s*更新时间[：:]\s*(.*)$/u;
const separator = '────────────';
const priceFields = ['开仓均价','当前价格','强平价格'];
const signalFields = ['币种','方向','实际杠杆','浮动收益'];

function markDirection(value) {
  return value.replace(/(做空|做多)(?:\s*[🔴🟥🟢🟩])*/gu,
    (_match,direction) => `${direction} ${direction === '做空' ? '🔴' : '🟢'}`);
}

function fieldLine(label, fields) {
  const value = fields.get(label) ?? '';
  return `${label}：${label === '方向' ? markDirection(value) : value}`;
}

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
    ...positions.flatMap(position => [markDirection(position.heading),
      ...positionFields.map(label => fieldLine(label,position.fields)),separator]),
    '账户汇总',...summaryFields.map(label => `${label}：${summary.get(label) ?? ''}`),updatedAt].join('\n');
}

function formatSignal(lines) {
  const fields = new Map();
  const changes = [];
  let inChanges = false;
  let footer = '';
  for (const rawLine of lines.slice(1)) {
    const line = rawLine.trim();
    if (signalFooter.test(line)) { footer = line; inChanges = false; continue; }
    if (line === '仓位变化') { inChanges = true; continue; }
    if (['价格','仓位详情'].includes(line)) { inChanges = false; continue; }
    if (!line || line === separator) continue;
    if (inChanges) changes.push(line);
    const field = line.match(/^([^：:]+)[：:]\s*(.*)$/u);
    if (field) fields.set(field[1].trim(),field[2]);
  }
  const heading = markDirection(lines[0].trim()).replace(/^((?:📋\s*)?)(加仓|减仓)\s*(?=[｜|])/u,
    (_match,prefix,action) => `${prefix}${action} ${action === '加仓' ? '↑ ↑ ↑' : '↓ ↓ ↓'}`);
  return [heading,'仓位变化',...changes,'价格',
    ...priceFields.map(label => `${label}：${fields.get(label) ?? ''}`),separator,
    '仓位详情',...signalFields.map(label => fieldLine(label,fields)),footer,separator].join('\n');
}

function displayBody(raw) {
  const body = String(raw ?? '');
  const lines = body.split(/\r?\n/u);
  const output = [];
  let changed = false;
  for (let index = 0; index < lines.length; index++) {
    const positions = positionsTitle.test(lines[index].trim());
    const signal = signalTitle.test(lines[index].trim());
    if (!positions && !signal) { output.push(lines[index]); continue; }
    const footer = positions ? updateFooter : signalFooter;
    let end = index + 1;
    while (end < lines.length && !footer.test(lines[end].trim()) && !cardTitle.test(lines[end].trim())) end++;
    if (end < lines.length && footer.test(lines[end].trim())) end++;
    output.push((positions ? formatPositions : formatSignal)(lines.slice(index,end)));
    index = end - 1;
    changed = true;
  }
  return changed ? output.join('\n') : body;
}

module.exports = {channelId,displayBody,separator};
