const assert = require('node:assert/strict');
const {test} = require('node:test');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const {DatabaseSync} = require('node:sqlite');
const {createSendBudget,exchangeChannelId} = require('../scripts/qq/core/send_budget.cjs');

test('exchange is smoothed to 100 per rolling hour while other feeds have no hourly quota',t=>{
  const state = new DatabaseSync(':memory:');
  t.after(()=>state.close());
  let clock=1_000_000;
  const budget = createSendBudget({state,now:()=>clock});
  for (let index=0;index<100;index++) {
    assert.equal(budget.reserve(exchangeChannelId).allowed,true);
    assert.equal(budget.reserve(exchangeChannelId).allowed,false);
    if (index<99) clock+=36_000;
  }
  for (let index=0;index<250;index++) assert.equal(budget.reserve(index%2?'discord':'telegram').allowed,true);
  assert.equal(budget.reserve('discord').allowed,true);
  assert.equal(budget.status().total.used,351);
  assert.equal(budget.status().total.limit,null);
  clock=1_000_000+3_600_000;
  assert.equal(budget.status().exchange.used,99);
  assert.equal(budget.reserve(exchangeChannelId).allowed,true);
  assert.equal(budget.reserve('telegram').allowed,true);
});

test('budget survives restart and is shared across database connections',t=>{
  const folder=fs.mkdtempSync(path.join(os.tmpdir(),'muse-budget-'));
  const file=path.join(folder,'state.sqlite');
  let state=new DatabaseSync(file);
  const clock=Date.parse('2026-12-30T09:00:00Z');
  let budget=createSendBudget({state,now:()=>clock});
  budget.reserve(exchangeChannelId);
  state.close();
  state=new DatabaseSync(file);
  const other=new DatabaseSync(file);
  t.after(()=>{state.close();other.close();fs.rmSync(folder,{recursive:true,force:true});});
  budget=createSendBudget({state,now:()=>clock});
  const second=createSendBudget({state:other,now:()=>clock});
  assert.equal(second.reserve(exchangeChannelId).allowed,false);
  assert.equal(budget.reserve('discord').allowed,true);
  assert.equal(budget.status().total.used,2);
});

test('a dense inherited exchange window cannot bypass its cap even after spacing expires',t=>{
  const state=new DatabaseSync(':memory:');
  t.after(()=>state.close());
  const clock=4_000_000;
  const budget=createSendBudget({state,now:()=>clock});
  for (let index=0;index<100;index++) {
    state.prepare('INSERT INTO qq_message_budget(attempted_at,channel_id) VALUES (?,?)').run(clock-60_000,exchangeChannelId);
  }
  assert.equal(budget.reserve(exchangeChannelId).allowed,false);
  assert.equal(budget.check(exchangeChannelId).retry_at,clock-60_000+3_600_000);
  assert.equal(budget.reserve('discord').allowed,true);
});

test('deployment imports recent send attempts once and excludes uploads and preflight failures',t=>{
  const state=new DatabaseSync(':memory:');
  t.after(()=>state.close());
  const clock=Date.parse('2026-12-30T09:00:00Z');
  state.exec('CREATE TABLE forward_attempts(attempted_at TEXT,channel_id TEXT,status TEXT)');
  for (const status of ['accepted','unknown','rate_limited','preparing','failed_preflight','skipped_attachment']) {
    state.prepare('INSERT INTO forward_attempts VALUES (?,?,?)').run(new Date(clock-1000).toISOString(),exchangeChannelId,status);
  }
  state.prepare('INSERT INTO forward_attempts VALUES (?,?,?)').run(new Date(clock-3_600_001).toISOString(),'discord','accepted');
  assert.equal(createSendBudget({state,now:()=>clock}).status().total.used,3);
  assert.equal(createSendBudget({state,now:()=>clock}).status().total.used,3);
});

test('each messages request reserves budget before the send marker; files uploads consume none',async t=>{
  const state=new DatabaseSync(':memory:');
  t.after(()=>state.close());
  state.exec('CREATE TABLE forward_meta(key TEXT PRIMARY KEY,value TEXT)');
  let clock=1_000_000,requests=0,markers=0;
  class Clock extends Date {static now() {return clock;}}
  const sendBudget=createSendBudget({state,now:()=>clock});
  const source=fs.readFileSync(require.resolve('../scripts/qq/core/forwarder.cjs'),'utf8');
  const post=vm.runInNewContext(source.slice(source.indexOf('async function post('),source.indexOf('function sourceFiles('))+'\npost',
    {state,Date:Clock,sendBudget,target:{group_openid:'group'},lastMessageAttemptAt:new Map(),messageSpacingMs:2000,
      token:async()=>'fixture',AbortSignal,setTimeout:(callback,delay)=>{clock+=delay;callback();},
      fetch:async()=>{requests++;return {ok:true,json:async()=>({id:'accepted'})};}});
  sendBudget.reserve(exchangeChannelId);
  await post('files',{});
  await assert.rejects(post('messages',{},'group',{channelId:exchangeChannelId,beforeSend:()=>markers++}),error=>error.localSendBudget);
  assert.equal(markers,0);
  assert.equal(requests,1);
  clock+=3_600_000;
  await post('messages',{},'group',{beforeSend:()=>markers++});
  assert.equal(markers,1);
  assert.equal(sendBudget.status().total.used,1);
});

test('legacy usage above 200 cannot block other channels or reduce the exchange allowance',t=>{
  const state=new DatabaseSync(':memory:');
  t.after(()=>state.close());
  const clock=4_000_000;
  const budget=createSendBudget({state,now:()=>clock});
  for (let index=0;index<250;index++) {
    state.prepare('INSERT INTO qq_message_budget(attempted_at,channel_id) VALUES (?,?)').run(clock-60_000,'other');
  }
  assert.equal(budget.reserve('aoying').allowed,true);
  assert.equal(budget.reserve(exchangeChannelId).allowed,true);
});
