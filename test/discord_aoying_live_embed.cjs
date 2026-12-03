const assert = require('node:assert/strict');
const {test} = require('node:test');
const fs = require('node:fs');
const vm = require('node:vm');

const source = fs.readFileSync(require.resolve('../edge-discord-collector/content.js'),'utf8');
const start = source.indexOf('  function messageContainer(');
const end = source.indexOf('  function messageNodes(',start);
const channelId = '1571167749558902885';
const sourceTimestamp = '2026-12-03T06:28:26.000Z';
const messageId = String((BigInt(Date.parse(sourceTimestamp))-1420070400000n)<<22n);
const updateTime = '2026-12-03 14:28:15 UTC+8';
const signal = '加仓｜TESTUSDT｜做空\n仓位变化\n原仓位：10 TEST\n现仓位：12 TEST\n价格\n开仓均价：100 USDT\n当前价格：105 USDT\n仓位详情\n保证金：600 USDT\n浮动收益：-60 USDT\n熬鹰交易信号 · 更新时间：'+updateTime;
const positions = '全部持仓｜1 个币种\n持仓数量：1\nTESTUSDT｜做空\n持仓量：12 TEST\n账户汇总\n总保证金：600 USDT\n熬鹰当前全部持仓 · 更新时间：'+updateTime;

function fixture({channel = channelId,body = '',cards = [signal],contentId = messageId,hasContent = true} = {}) {
  const content = hasContent ? {id:`message-content-${contentId}`,innerText:body} : null;
  const accessories = {querySelectorAll(selector) {
    assert.equal(selector,'article[class*="embedFull"]');
    return cards.map(innerText => ({innerText}));
  }};
  const node = {id:`chat-messages-${channel}-${messageId}`,dataset:{},matches:()=>false,
    querySelector(selector) {
      if (selector === '[id^="message-content-"]') return content;
      if (selector === `[id="message-accessories-${messageId}"]`) return accessories;
      if (selector === 'time[datetime]') return {getAttribute:()=>sourceTimestamp,textContent:'14:28'};
      return null;
    },querySelectorAll:()=>[]};
  const extract = vm.runInNewContext(source.slice(start,end)+'\nextract',{
    URL,Date,document:{body:{},title:'fixture',querySelectorAll:()=>[]},text:()=>''
  });
  return {node,extract,context:{guild_id:'1',channel_id:channel}};
}

test('embed-only signal includes all card fields and its footer without changing Discord publication time',() => {
  const {node,extract,context} = fixture();
  const message = extract(node,context,'熬鹰实盘');
  assert.equal(message.body_raw,signal);
  assert.equal(message.body_kind,'text_only');
  assert.equal(message.source_message_id,messageId);
  assert.equal(message.source_timestamp,sourceTimestamp);
  assert.equal(message.attachments.length,0);
  assert.ok(message.body_raw.includes(updateTime));
});

test('position cards are captured without a message-content element',() => {
  const {node,extract,context} = fixture({hasContent:false,cards:[positions]});
  assert.equal(extract(node,context,'熬鹰实盘').body_raw,positions);
});

test('ordinary text and multiple cards retain their order and both update footers',() => {
  const {node,extract,context} = fixture({body:'fixture heading',cards:[signal,positions]});
  assert.equal(extract(node,context,'熬鹰实盘').body_raw,'fixture heading\n\n'+signal+'\n\n'+positions);
});

test('the fix preserves other channels and existing ordinary text',() => {
  const other = fixture({channel:'1381176601802440744'});
  assert.equal(other.extract(other.node,other.context,'other'),null);
  const ordinary = fixture({body:'unchanged\ntext',cards:[]});
  assert.equal(ordinary.extract(ordinary.node,ordinary.context,'熬鹰实盘').body_raw,'unchanged\ntext');
});

test('quoted text and stale channel DOM cannot become the current message body',() => {
  const {node,extract,context} = fixture({contentId:'123456789012345678',body:'quoted text'});
  assert.equal(extract(node,context,'熬鹰实盘').body_raw,signal);
  assert.equal(extract(node,{...context,channel_id:'1381176601802440744'},'other'),null);
});

test('an accessories container belonging to another message is ignored',() => {
  const {node,extract,context} = fixture();
  const querySelector = node.querySelector;
  node.querySelector = selector => selector.startsWith('[id="message-accessories-')
    ? null : querySelector(selector);
  assert.equal(extract(node,context,'熬鹰实盘'),null);
});
