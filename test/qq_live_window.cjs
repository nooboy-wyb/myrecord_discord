const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const {test} = require('node:test');
const {DatabaseSync} = require('node:sqlite');
const {createOutbox} = require('../scripts/qq/core/outbox.cjs');
const {resolveSourceTimestamp} = require('../scripts/qq/core/source_timestamp.cjs');
const tia = require('../scripts/qq_channels/tia/index.cjs');
const source = fs.readFileSync(require.resolve('../scripts/qq/core/forwarder.cjs'),'utf8');
const section = (start,end) => source.slice(source.indexOf(start),source.indexOf(end,source.indexOf(start)));
const time = Date.parse('2026-12-31T12:30:00Z');
const message = (id,age) => ({source_message_id:id,channel_id:tia.channelId,content_sha256:`hash-${id}`,
  captured_at:new Date(time).toISOString(),source_timestamp:new Date(time-age).toISOString()});

test('TIA cannot route to primary, another group, or pre-switch history',()=>{
  const route = {qq_group_number:'1142211154',channel_ids:[tia.channelId],group_openid:'TEST',
    enabled_at:new Date(time-10000).toISOString(),channel_enabled_at:{[tia.channelId]:new Date(time).toISOString()}};
  const routes = [route,{...route,qq_group_number:'wrong'},{...route,channel_ids:['1381635122989891594']}];
  const routing = vm.runInNewContext(section('const exchangeChannelId =','const root =')+
    section('function additionalTargets(','function primaryControl(')+section('function primaryAcceptsMessage(','function sourceTimeLabel(')+
    '\n({additionalTargets,primaryAcceptsMessage,routeAcceptsMessage})',{
    yanchi:{channelIds:[]},fengxun:{channelId:'feng'},tia,channelPaused:()=>false,resolveSourceTimestamp,
    fs:{existsSync:()=>true,readFileSync:()=>JSON.stringify({routes})},target:{group_openid:'PRIMARY'},additionalRoutesFile:'fixture'});
  assert.equal(routing.additionalTargets().length,1);
  assert.equal(routing.primaryAcceptsMessage({},message('1',0)),false);
  assert.equal(routing.routeAcceptsMessage(route,message('1',1)),false);
  assert.equal(routing.routeAcceptsMessage(route,message('2',0)),true);
});

test('archive scan uses publication time, not a late recapture, including the five-minute boundary',async()=>{
  const rows = [message('1',300001),message('2',300000),message('3',100)];
  class Archive {exec(){} close(){} prepare(){return {all:()=>rows};}}
  const read = vm.runInNewContext(section('async function pendingMessages()','function recentMessages(')+'\npendingMessages',{
    discordMaxAgeMs:300000,Date:class extends Date {static now(){return time;}},sourceFiles:()=>['archive'],
    DatabaseSync:Archive,setImmediate,state:{prepare:()=>({get:()=>({value:'2026-11-01T00:00:00Z'})})},
    timestampDiagnostics:{inspect:()=>{}},sourceTime:item=>resolveSourceTimestamp(item).time,attachmentFiles:()=>[]});
  assert.deepEqual(Array.from(await read(),item=>item.source_message_id),['2','3']);
});

test('restart expires deferred DC jobs, prioritizes fresh ones and leaves TG unrestricted',async context=>{
  const state = new DatabaseSync(':memory:');
  context.after(()=>state.close());
  const sent = [],group = {group_openid:'TEST'};
  const queue = createOutbox({state,now:()=>time,discordMaxAgeMs:300000,
    send:async (item,delivery)=>{sent.push(item.source_message_id);
      if (item.source_message_id.startsWith('telegram:')) assert.equal(delivery.liveDeadline,undefined);
      else assert.equal(delivery.liveDeadline,Date.parse(item.source_timestamp)+300000);
      return 'accepted';}});
  const old = queue.enqueue(message('1',300001),group);
  state.prepare("UPDATE sender_outbox SET status='deferred',next_attempt_at=? WHERE task_key=?").run(time+60000,old);
  queue.enqueue(message('2',300000),group);
  queue.enqueue(message('3',10),group);
  queue.enqueue({...message('telegram:42:1',900000),channel_id:'telegram:42:all'},{...group,telegram:true});
  queue.recover();await queue.drain(1);
  assert.deepEqual(sent,['3']);
  assert.equal(state.prepare('SELECT status FROM sender_outbox WHERE task_key=?').get(old).status,'expired');
  await queue.drain();assert.deepEqual(sent,['3','2','telegram:42:1']);
});

test('a live segment expiring during group pacing never reaches QQ; manual history has no deadline',async()=>{
  let clock=time,calls=0;
  const post=vm.runInNewContext(section('async function post(','function sourceFiles(')+'\npost',{
    token:async()=>'fixture',Date:{now:()=>clock},lastMessageAttemptAt:new Map([['TEST',time]]),
    state:{prepare:()=>({get:()=>null,run:()=>{}})},messageSpacingMs:2000,
    setTimeout:(done,delay)=>{clock+=delay;done();},sendBudget:{reserve:()=>({allowed:true})},AbortSignal,
    fetch:async()=>{calls++;return {ok:true,json:async()=>({id:'receipt'})};}});
  await assert.rejects(post('messages',{},'TEST',{liveDeadline:time+1000}),error=>error.expired);
  assert.equal(calls,0);
  await post('messages',{},'TEST',{});assert.equal(calls,1);
});
