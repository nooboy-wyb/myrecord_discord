const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const {test} = require('node:test');
const {DatabaseSync} = require('node:sqlite');
const aoying = require('../scripts/qq_channels/aoying/index.cjs');
const {decorateChannelLabel} = require('../scripts/qq/core/channel_title_style.cjs');

const footer = '熬鹰当前全部持仓 · 更新时间：2026-12-02 10:00:01 UTC+8';
const raw = ['全部持仓｜1 个币种','持仓数量：1','TESTUSDT｜做空',
  '币种：TESTUSDT 永续 | 全仓 | 2x',',','方向：做空','持仓量：12 TEST',
  '开仓均价：100 USDT','当前价格：105 USDT','标记价格：105 USDT',
  '保证金：600 USDT (全仓)','实际杠杆：2.10x','强平价格：150 USDT',
  '浮动收益：-60 USDT (-10%)','已实现盈亏：0.00 USDT','账户汇总',
  '总保证金：600 USDT','总浮动收益：-60 USDT','总已实现盈亏：0.00 USDT',footer].join('\n');
const expected = ['全部持仓｜1 个币种','TESTUSDT｜做空 🔴','币种：TESTUSDT 永续 | 全仓 | 2x',
  '方向：做空 🔴','持仓量：12 TEST','开仓均价：100 USDT','当前价格：105 USDT',
  '保证金：600 USDT (全仓)','实际杠杆：2.10x','强平价格：150 USDT','已实现盈亏：0.00 USDT',
  aoying.separator,'账户汇总','总保证金：600 USDT','总浮动收益：-60 USDT','总已实现盈亏：0.00 USDT',
  '2026-12-02 10:00:01 UTC+8'].join('\n');
const signal = '加仓｜TESTUSDT｜做空\n仓位变化\n原仓位：10 TEST\n现仓位：12 TEST\n浮动收益：-60 USDT\n熬鹰交易信号 · 更新时间：2026-12-02 10:00:01 UTC+8';
const formattedSignal = ['加仓 ↑ ↑ ↑｜TESTUSDT｜做空 🔴','仓位变化','原仓位：10 TEST','现仓位：12 TEST','浮动收益：-60 USDT',
  '价格','开仓均价：','当前价格：','强平价格：',aoying.separator,'仓位详情','币种：','方向：','实际杠杆：',
  '浮动收益：-60 USDT','熬鹰交易信号 · 更新时间：2026-12-02 10:00:01 UTC+8',aoying.separator].join('\n');

test('position output follows the requested order and retains only the requested fields',() => {
  assert.equal(aoying.displayBody(raw),expected);
  assert.equal(aoying.displayBody(raw.replaceAll('\n','\r\n')),expected);
});

test('missing and empty values remain empty without falling back to a different field or time',() => {
  const sparse = ['全部持仓｜1 个币种','TESTUSDT｜做空','币种：TESTUSDT 永续',
    '方向：','保证金：','浮动收益：-99 USDT','总已实现盈亏：0.00 USDT'].join('\n');
  assert.equal(aoying.displayBody(sparse),['全部持仓｜1 个币种','TESTUSDT｜做空 🔴',
    '币种：TESTUSDT 永续','方向：','持仓量：','开仓均价：','当前价格：','保证金：',
    '实际杠杆：','强平价格：','已实现盈亏：',aoying.separator,'账户汇总','总保证金：','总浮动收益：',
    '总已实现盈亏：0.00 USDT',''].join('\n'));
});

test('multiple positions retain their own values and missing values never bleed across coins',() => {
  const multiple = raw.replace('全部持仓｜1 个币种','全部持仓｜2 个币种')
    .replace('账户汇总','OTHERUSDT｜做多\n币种：OTHERUSDT 永续\n方向：做多\n持仓量：3 OTHER\n账户汇总');
  const result = aoying.displayBody(multiple);
  assert.ok(result.includes('持仓量：12 TEST\n开仓均价：100 USDT'));
  assert.ok(result.includes('OTHERUSDT｜做多 🟢\n币种：OTHERUSDT 永续\n方向：做多 🟢\n持仓量：3 OTHER\n开仓均价：\n当前价格：'));
  assert.ok(result.includes('已实现盈亏：0.00 USDT\n'+aoying.separator+'\nOTHERUSDT｜做多 🟢'));
  assert.equal(result.split(aoying.separator).length-1,2);
  assert.equal(result.match(/账户汇总/gu).length,1);
  assert.ok(result.endsWith('总浮动收益：-60 USDT\n总已实现盈亏：0.00 USDT\n2026-12-02 10:00:01 UTC+8'));
});

test('zero positions do not create a phantom coin and zero totals remain explicit',() => {
  const empty = ['全部持仓｜0 个币种','持仓数量：0','账户汇总','总保证金：0.00 USDT',
    '总浮动收益：0.00 USDT','总已实现盈亏：0.00 USDT',footer].join('\n');
  assert.equal(aoying.displayBody(empty),['全部持仓｜0 个币种','账户汇总','总保证金：0.00 USDT',
    '总浮动收益：0.00 USDT','总已实现盈亏：0.00 USDT','2026-12-02 10:00:01 UTC+8'].join('\n'));
});

test('signals and surrounding position cards apply their own formatting',() => {
  assert.equal(aoying.displayBody(signal),formattedSignal);
  assert.equal(aoying.displayBody(''), '');
  assert.equal(aoying.displayBody(signal+'\n\n'+raw+'\n\n'+signal),formattedSignal+'\n\n'+expected+'\n\n'+formattedSignal);
  assert.equal(aoying.displayBody('全部持仓｜0 个币种\n'+signal),
    '全部持仓｜0 个币种\n账户汇总\n总保证金：\n总浮动收益：\n总已实现盈亏：\n\n'+formattedSignal);
});

test('position-change signals follow the requested fields and separators, leaving missing fields empty',() => {
  const original = ['减仓｜ETHUSDT｜做空','仓位变化',' 注意，减仓','原仓位：4568.68 ETH','现仓位：3335.14 ETH',
    '价格','开仓均价：1565.81 USDT','当前价格：1615.26 USDT','标记价格：1615.26 USDT','强平价格：1901.79 USDT',
    '仓位详情','币种：ETHUSDT 永续 | 全仓 | 10x','方向：做空','保证金：538711.02 USDT (全仓)',
    '实际杠杆：4.95x','浮动收益：-164907.87 USDT (-30.61%)','已实现盈亏：-62369.00 USDT',
    '熬鹰交易信号 · 更新时间：2026-12-31 08:27:23 UTC+8'].join('\n');
  const result = ['减仓 ↓ ↓ ↓｜ETHUSDT｜做空 🔴','仓位变化','注意，减仓','原仓位：4568.68 ETH','现仓位：3335.14 ETH',
    '价格','开仓均价：1565.81 USDT','当前价格：1615.26 USDT','强平价格：1901.79 USDT',aoying.separator,
    '仓位详情','币种：ETHUSDT 永续 | 全仓 | 10x','方向：做空 🔴','实际杠杆：4.95x',
    '浮动收益：-164907.87 USDT (-30.61%)','熬鹰交易信号 · 更新时间：2026-12-31 08:27:23 UTC+8',aoying.separator].join('\n');
  assert.equal(aoying.displayBody(original),result);
  assert.equal(aoying.displayBody(original.replaceAll('\n','\r\n')),result);
  for (const action of ['加仓','开仓','平仓']) {
    const arrows = action === '加仓' ? ' ↑ ↑ ↑' : '';
    assert.equal(aoying.displayBody(original.replaceAll('减仓',action)),
      result.replace('减仓 ↓ ↓ ↓',action+arrows).replaceAll('减仓',action));
  }
  const long = aoying.displayBody(original.replaceAll('做空','做多 🟩'));
  assert.ok(long.startsWith('减仓 ↓ ↓ ↓｜ETHUSDT｜做多 🟢\n'));
  assert.ok(long.includes('\n方向：做多 🟢\n'));
  assert.ok(!long.includes('🟩'));
  const sparse=aoying.displayBody('减仓｜ETHUSDT｜做空\n价格\n当前价格：0.00 USDT\n仓位详情\n方向：');
  assert.ok(sparse.includes('开仓均价：\n当前价格：0.00 USDT\n强平价格：\n'+aoying.separator));
  assert.ok(sparse.endsWith('币种：\n方向：\n实际杠杆：\n浮动收益：\n\n'+aoying.separator));
});

test('QQ builds formatted parts after reading the archive while keeping original content and other channels intact',() => {
  const source = fs.readFileSync(require.resolve('../scripts/qq/core/forwarder.cjs'),'utf8');
  const buildParts = vm.runInNewContext(source.slice(source.indexOf('function splitText('),source.indexOf('async function token('))+'\nbuildParts',{
    aoying,tia:require('../scripts/qq_channels/tia/index.cjs'),liuyudong:require('../scripts/qq_channels/liuyudong/index.cjs')
  });
  const heading = vm.runInNewContext(source.slice(source.indexOf('function messageHeading('),source.indexOf('async function pendingMessages('))+'\nmessageHeading',{
    channelLabels:()=>({[aoying.channelId]:'熬鹰实盘'}),decorateChannelLabel,
    sourceTimeLabel:()=> '【2026-12-02 10:00:02 UTC+8】'
  });
  const db = new DatabaseSync(':memory:');
  try {
    db.exec('CREATE TABLE discord_web_messages(channel_id TEXT,body_raw TEXT,content_sha256 TEXT)');
    db.prepare('INSERT INTO discord_web_messages VALUES (?,?,?)').run(aoying.channelId,raw,'original-identity');
    const message = Object.freeze(db.prepare('SELECT * FROM discord_web_messages').get());
    const title = heading(message);
    assert.equal(title,'【熬鹰实盘】\n【2026-12-02 10:00:02 UTC+8】');
    const parts = buildParts(message.channel_id,title,message.body_raw,[]);
    assert.equal(parts.length,1);
    assert.equal(parts[0].content,title+'\n'+expected);
    assert.equal(message.body_raw,raw);
    assert.equal(message.content_sha256,'original-identity');
    assert.equal(db.prepare('SELECT body_raw FROM discord_web_messages').get().body_raw,raw);
    assert.equal(buildParts('1381176601802440744','other',raw,[])[0].content,'other\n'+raw);
    assert.equal(buildParts(aoying.channelId,title,signal,[])[0].content,title+'\n'+formattedSignal);
  } finally { db.close(); }
});
