const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const vm = require('node:vm');
const {DatabaseSync} = require('node:sqlite');
const {test} = require('node:test');
const liuyudong = require('../scripts/qq_channels/liuyudong/index.cjs');
const aoying = require('../scripts/qq_channels/aoying/index.cjs');
const tia = require('../scripts/qq_channels/tia/index.cjs');
const {createOutbox} = require('../scripts/qq/core/outbox.cjs');
const {resolveSourceTimestamp} = require('../scripts/qq/core/source_timestamp.cjs');

const source = fs.readFileSync(require.resolve('../scripts/qq/core/forwarder.cjs'),'utf8');
const section = (start,end) => source.slice(source.indexOf(start),source.indexOf(end,source.indexOf(start)));
const functions = [
  section('function splitText(','async function token('),
  section('function liveMessageEligible(','function speakerName('),
  section('function attachmentFiles(','async function processMessage('),
  section('async function processMessage(','const manualRecovery ='),
  section('async function tick(','function start('),
].join('\n');
const keyFor = (message,group = 'primary') => crypto.createHash('sha256').update(JSON.stringify([
  group,message.channel_id,message.source_message_id,message.content_sha256
])).digest('hex');
const image = status => ({source_url:'https://cdn.discordapp.com/attachments/1/2/image.png',
  local_path:'test/image.png',status,download_status:status,download_attempts:5,error:'attachment download timeout'});
const message = (id,attachments = []) => ({channel_id:liuyudong.channelId,source_message_id:String(id),
  content_sha256:'digest',source_timestamp:new Date(Date.now()-180000).toISOString(),body_raw:'synthetic',
  attachments_json:JSON.stringify(attachments.map(item=>({source_url:item.source_url}))),attachments});
function fixture(t) {
  const state = new DatabaseSync(':memory:');
  t.after(()=>state.close());
  state.exec(`CREATE TABLE forward_meta(key TEXT PRIMARY KEY,value TEXT);
    INSERT INTO forward_meta VALUES ('start_at','2026-11-01T00:00:00Z');
    CREATE TABLE forward_attempts(task_key TEXT,part_index INTEGER,part_type TEXT,source_message_id TEXT,
      group_openid TEXT,status TEXT,attempted_at TEXT,http_status INTEGER,platform_code TEXT,
      platform_message_id TEXT,error TEXT,channel_id TEXT,source_timestamp TEXT,origin TEXT,replay_request_id INTEGER,
      PRIMARY KEY(task_key,part_index));
    CREATE TABLE replay_requests(id INTEGER,status TEXT,mode TEXT);`);
  const messages = [],requests = [],diagnostics = [],warnings = [],advanced = [];
  const fileSystem = {existsSync:()=>true,statSync:()=>({size:5}),readFileSync:()=>Buffer.from('image')};
  const liuModule = {exports:{}};
  vm.runInNewContext(fs.readFileSync(require.resolve('../scripts/qq_channels/liuyudong/index.cjs'),'utf8'),
    {module:liuModule,require:()=>fileSystem,Date});
  const context = vm.createContext({crypto,path,Date,Buffer,state,setImmediate,aoying,liuyudong:liuModule.exports,
    imageAlerts:{enqueue:()=>{}},countUploadFailure:require('../scripts/attachment_alerts.cjs').countUploadFailure,
    sourceIdentity:{check:async()=>true},
    target:{group_openid:'primary'},running:false,online:true,paused:false,
    root:'test',plannerStatus:{},planTelegram:()=>({enabled:0}),
    sendBudget:{check:()=>({allowed:true})},
    fs:fileSystem,
    tia,fengxun:{channelId:'feng',afterSend:()=>{}},
    yanchi:{channelIds:[],fanwanChannelId:'fan',afterSend:()=>{}},
    groupCooldownUntil:new Map(),rateLimitCooldownMs:120000,pausedGroups:new Set(),reportedUnconfirmed:new Set(),
    primaryControl:()=>({}),primaryAcceptsMessage:()=>true,additionalTargets:()=>[],pendingMessages:()=>messages,
    sourceTime:item=>resolveSourceTimestamp(item)?.time ?? NaN,liveWatermark:()=>null,isAfterLiveWatermark:()=>true,
    advanceLiveWatermark:(group,item)=>advanced.push(item.source_message_id),
    manualRecovery:{processNext:async()=>{}},messageHeading:()=> 'heading',sourceTimeLabel:()=>'',
    post:async (endpoint,payload,group,sendContext)=>{
      sendContext?.beforeSend?.();
      requests.push(endpoint);
      return endpoint==='files'?{file_info:'file'}:{id:'accepted'};
    },
    saveDiagnostic:event=>diagnostics.push(event),alerts:{notify:()=>{throw Error('unexpected alert');}},
    pauseGroup:()=>{throw Error('unexpected group pause');},
    console:{log:()=>{},warn:line=>warnings.push(line),error:()=>{}},
  });
  const api = vm.runInContext(functions+'\n({processMessage,tick,record,liveMessageEligible,attachmentFiles})',context);
  context.outbox = createOutbox({state,send:api.processMessage,
    onAccepted:(item)=>advanced.push(item.source_message_id)});
  return {state,context,api,messages,requests,diagnostics,warnings,advanced};
}

function tiaFixture(t) {
  const base = fixture(t);
  const {context,api,state} = base;
  const sent = [];
  context.primaryAcceptsMessage = () => false;
  context.additionalTargets = () => [{group_openid:'tia-test'}];
  context.routeAcceptsMessage = () => true;
  context.outbox = createOutbox({state,send:api.processMessage,discordMaxAgeMs:300000});
  const post = context.post;
  context.post = async (endpoint,payload,group,options) => {
    assert.equal(group,'tia-test');
    if (endpoint === 'messages') sent.push(payload.content);
    return post(endpoint,payload,group,options);
  };
  return {...base,sent};
}

test('TIA sends text and ready pictures past exhausted downloads; recovery sends only the missing image',async t=>{
  const {api,messages,requests,context,sent} = tiaFixture(t);
  const second = {...image('saved'),source_url:'https://cdn.discordapp.com/attachments/1/3/second.png'};
  const item = {...message('101',[image('failed'),second]),channel_id:tia.channelId};
  messages.push(item);
  await api.tick();
  assert.deepEqual(requests,['messages','files','messages']);
  assert.equal(sent[0],'heading\nsynthetic');
  messages.push({...message('102'),channel_id:tia.channelId,body_raw:'next'});
  await api.tick();
  assert.equal(sent[2],'heading\nnext');
  context.isAfterLiveWatermark = () => false;
  item.attachments[0] = image('saved');
  await api.tick();
  await api.tick();
  assert.deepEqual(requests,['messages','files','messages','messages','files','messages']);
  assert.match(sent[3],/补图/);
});

test('TIA can gain images behind the watermark without repeating text or signed originals',async t=>{
  const {api,messages,context,sent} = tiaFixture(t);
  const item = {...message('103'),channel_id:tia.channelId,body_raw:'😀'.repeat(1401)};
  messages.push(item);
  await api.tick();
  assert.equal(sent.length,2);
  context.isAfterLiveWatermark = () => false;
  const first = image('saved');
  messages.push({...item,...message('103',[first]),body_raw:item.body_raw,content_sha256:'later',channel_id:tia.channelId});
  await api.tick();
  assert.match(sent[2],/补图/);
  const second = {...first,source_url:'https://cdn.discordapp.com/attachments/1/3/second.png'};
  messages.push({...message('103',[second,{...first,source_url:first.source_url+'?hm=refresh'}]),
    channel_id:tia.channelId,body_raw:item.body_raw,content_sha256:'more'});
  await api.tick();
  assert.equal(sent.length,4);
  assert.match(sent[3],/补图/);
});

test('TIA does not send a bare heading or a late image after the five minute deadline',async t=>{
  const {api,messages,context,requests,state} = tiaFixture(t);
  const item = {...message('104',[image('pending')]),channel_id:tia.channelId,body_raw:'No text'};
  messages.push(item);
  await api.tick();
  assert.deepEqual(requests,[]);
  item.source_timestamp = new Date(Date.now()-301000).toISOString();
  item.attachments[0] = image('saved');
  context.outbox.enqueue(item,{group_openid:'tia-test'});
  await context.outbox.drain();
  assert.equal(state.prepare('SELECT status FROM sender_outbox').get().status,'expired');
  assert.deepEqual(requests,[]);
});

test('exhausted Liu attachments are recorded once and the next message sends in the same tick',async t=>{
  const {state,context,api,messages,requests,diagnostics,warnings,advanced} = fixture(t);
  const failed = message('1568956663539695738',[image('failed'),{...image('failed'),source_url:'https://cdn.discordapp.com/attachments/1/2/second.png'}]);
  const next = message('1568956663539695739');
  api.record(keyFor(failed),0,'image',failed,'preparing');
  messages.push(failed,next);
  await api.tick();
  assert.equal(state.prepare('SELECT status FROM forward_attempts WHERE task_key=? AND part_index=0').get(keyFor(failed)).status,'skipped_attachment');
  assert.equal(state.prepare('SELECT count(*) AS n FROM forward_attempts WHERE task_key=?').get(keyFor(failed)).n,2);
  assert.deepEqual(requests,['messages']);
  assert.deepEqual(advanced,[next.source_message_id]);
  assert.equal(diagnostics.length,1);
  assert.equal(diagnostics[0].code,'QQ_ATTACHMENT_SKIPPED');
  assert.equal(diagnostics[0].detail.failures[0].attempts,5);
  assert.equal(diagnostics[0].detail.failures.length,2);
  assert.equal(api.liveMessageEligible('primary',failed,0),false);
  assert.equal(await api.processMessage(failed),'skipped_attachment');
  vm.runInContext(functions,context);
  assert.equal(await vm.runInContext('processMessage',context)(failed),'skipped_attachment');
  assert.equal(diagnostics.length,1);
  assert.equal(warnings.length,1);
  assert.equal(requests.length,1);
});

test('local quota deferral between image upload and send stays retryable',async t=>{
  const {state,context,api,requests} = fixture(t);
  const item = {...message('1568956663539695801',[image('saved')]),channel_id:'exchange'};
  let denied = true;
  context.post = async (endpoint,payload,group,sendContext)=>{
    if (endpoint==='messages' && payload.msg_type===7 && denied) {
      throw Object.assign(Error('budget exhausted'),{localSendBudget:true});
    }
    sendContext?.beforeSend?.();
    requests.push(endpoint);
    return endpoint==='files'?{file_info:'file'}:{id:'accepted'};
  };
  assert.equal(await api.processMessage(item),'deferred');
  assert.equal(state.prepare('SELECT status FROM forward_attempts WHERE task_key=? AND part_index=0').get(keyFor(item)).status,'accepted');
  assert.equal(state.prepare('SELECT status FROM forward_attempts WHERE task_key=? AND part_index=1').get(keyFor(item)).status,'preparing');
  denied = false;
  assert.equal(await api.processMessage(item),'accepted');
  assert.deepEqual(requests,['messages','files','files','messages']);
});

test('image caption fallback resumes after quota deferral without resending accepted text',async t=>{
  const {state,context,api} = fixture(t);
  const item = message('1568956663539695802',[image('saved')]);
  let remaining=2;
  const sent=[];
  context.post = async (endpoint,payload,group,sendContext)=>{
    if (endpoint==='files') return {file_info:'file'};
    if (!remaining) throw Object.assign(Error('budget exhausted'),{localSendBudget:true});
    remaining--;
    sendContext?.beforeSend?.();
    sent.push(payload.msg_type);
    if (payload.msg_type===7 && payload.content.trim()) {
      throw Object.assign(Error('caption rejected'),{httpStatus:400,platformCode:'22006'});
    }
    return {id:'accepted'};
  };
  assert.equal(await api.processMessage(item),'deferred');
  assert.equal(state.prepare('SELECT status FROM forward_attempts WHERE task_key=? AND part_index=0').get(keyFor(item)+':fallback_text').status,'accepted');
  remaining=1;
  assert.equal(await api.processMessage(item),'accepted');
  assert.deepEqual(sent,[7,0,7]);
});

test('restart after a confirmed segment cannot resend it when the outbox was still processing',async t=>{
  const {state,context,api,requests} = fixture(t);
  const item = message('1568956663539695791');
  api.record(keyFor(item),0,'text',item,'accepted',{platformId:'confirmed-before-crash'});
  const key = context.outbox.enqueue(item,{group_openid:'primary'});
  state.prepare("UPDATE sender_outbox SET status='processing' WHERE task_key=?").run(key);
  context.outbox.recover();
  await context.outbox.drain();
  assert.deepEqual(requests,[]);
  assert.equal(state.prepare('SELECT status FROM sender_outbox WHERE task_key=?').get(key).status,'accepted');
});

test('an edited TG message cannot bypass an uncertain send from before queue migration',async t=>{
  const {api,requests} = fixture(t);
  const item = {...message('telegram:-1001:10'),channel_id:'telegram:-1001:all'};
  api.record(keyFor(item,'additional'),0,'text',item,'unknown',{}, {group_openid:'additional'});
  assert.equal(await api.processMessage({...item,content_sha256:'edited'},{group_openid:'additional',telegram:true}),'unknown');
  assert.equal(requests.length,0);
  assert.equal(await api.processMessage({...item,source_message_id:'telegram:-1001:11'},{group_openid:'additional',telegram:true}),'accepted');
  assert.deepEqual(requests,['messages']);
});

test('temporary archive contention retries planning without permanently pausing DC forwarding',async t=>{
  const {api,context,requests} = fixture(t);
  context.pendingMessages = () => {throw Object.assign(Error('database is locked'),{errcode:5});};
  await api.tick();
  assert.equal(context.paused,false);
  assert.equal(context.running,false);
  assert.equal(context.plannerStatus.discord.retrying,true);
  context.pendingMessages = () => [message('1568956663539695799')];
  await api.tick();
  assert.equal(context.plannerStatus.discord.ok,true);
  assert.deepEqual(requests,['messages']);
});

test('a grouped message with no DOM time cannot block a later primary channel message',async t=>{
  const {state,api,context,messages,requests} = fixture(t);
  const first = {...message('1575373315126595588'),source_timestamp:null,channel_id:'exchange'};
  const next = {...message('1575373324362453093'),channel_id:'primary-channel'};
  context.additionalTargets = () => [{group_openid:'additional',channel_ids:['exchange']}];
  context.primaryAcceptsMessage = (control,item) => item.channel_id === 'primary-channel';
  context.routeAcceptsMessage = (route,item) => route.channel_ids.includes(item.channel_id);
  messages.push(first,next);
  await api.tick();
  assert.equal(context.paused,false);
  assert.equal(context.plannerStatus.discord.ok,true);
  assert.deepEqual(requests,['messages','messages']);
  assert.equal(state.prepare("SELECT COUNT(*) AS n FROM sender_outbox WHERE status='accepted'").get().n,2);
});

test('a planner error does not pause queued sends and the next tick can recover',async t=>{
  const {api,context,requests} = fixture(t);
  context.alerts = {notify:() => {}};
  context.outbox.enqueue(message('1568956663539695798'),{group_openid:'primary'});
  context.pendingMessages = () => {throw Error('synthetic planner failure');};
  await api.tick();
  assert.equal(context.paused,false);
  assert.equal(context.plannerStatus.discord.error,'synthetic planner failure');
  assert.deepEqual(requests,['messages']);
  context.pendingMessages = () => [message('1568956663539695799')];
  await api.tick();
  assert.equal(context.plannerStatus.discord.ok,true);
  assert.deepEqual(requests,['messages','messages']);
});

test('archive reads yield to gateway callbacks before processing the whole archive',async()=>{
  const messages = Array.from({length:600},(_,index)=>({id:index}));
  let processed = 0,processedAtCallback = null;
  class FixtureDatabase {
    exec() {}
    prepare() {return {all:()=>messages};}
    close() {}
  }
  const context = vm.createContext({DatabaseSync:FixtureDatabase,setImmediate,
    state:{prepare:()=>({get:()=>({value:'2026-11-01T00:00:00Z'})})},
    sourceFiles:()=>['fixture'],sourceTime:()=>Date.now(),discordMaxAgeMs:300000,
    timestampDiagnostics:{inspect:()=>{}},
    attachmentFiles:()=>{
      if (++processed === 1) setImmediate(()=>{processedAtCallback=processed;});
      return [];
    }});
  const read = vm.runInContext(section('async function pendingMessages()','function recentMessages(')+'\npendingMessages',context);
  assert.equal((await read()).length,messages.length);
  assert(processedAtCallback > 0 && processedAtCallback < messages.length);
});

test('bulk DC planning yields to gateway callbacks while excluding overlapping ticks',async t=>{
  const {api,context,messages} = fixture(t);
  messages.push(...Array.from({length:600},(_,index)=>message(1000+index)));
  let planned = 0,plannedAtCallback = null,wasRunning = false;
  context.primaryAcceptsMessage = ()=>{
    if (++planned === 1) setImmediate(()=>{
      plannedAtCallback=planned;
      wasRunning=context.running;
      api.tick();
    });
    return false;
  };
  await api.tick();
  assert(plannedAtCallback > 0 && plannedAtCallback < messages.length);
  assert.equal(wasRunning,true);
  assert.equal(planned,messages.length);
  assert.equal(context.running,false);
});

test('restart retains uncertain segments and drains the next message without retrying them',async t=>{
  const {state,context,api,requests} = fixture(t);
  const item = message('1568956663539695792');
  api.record(keyFor(item),0,'text',item,'unknown');
  const key = context.outbox.enqueue(item,{group_openid:'primary'});
  state.prepare("UPDATE sender_outbox SET status='processing' WHERE task_key=?").run(key);
  context.outbox.enqueue({...message('1568956663539695793'),source_timestamp:new Date().toISOString()},{group_openid:'primary'});
  context.outbox.recover();
  await context.outbox.drain();
  assert.deepEqual(requests,['messages']);
  assert.equal(state.prepare('SELECT status FROM sender_outbox WHERE task_key=?').get(key).status,'unknown');
  assert.equal(state.prepare('SELECT status FROM forward_attempts WHERE task_key=?').get(key).status,'unknown');
});

test('failed images stop retrying without changing accepted text or resending it',async t=>{
  const {state,api,requests} = fixture(t);
  const item = {...message('1568956663539695740',[image('failed')]),channel_id:'exchange'};
  api.record(keyFor(item),0,'text',item,'accepted',{platformId:'existing'});
  api.record(keyFor(item),1,'image',item,'failed_preflight');
  assert.equal(await api.processMessage(item),'skipped_attachment');
  const text = state.prepare('SELECT status,platform_message_id FROM forward_attempts WHERE task_key=? AND part_index=0').get(keyFor(item));
  assert.equal(text.status,'accepted');
  assert.equal(text.platform_message_id,'existing');
  assert.equal(requests.length,0);
});

test('unknown QQ send results remain unknown when a different attachment fails',async t=>{
  const {state,api,requests,diagnostics} = fixture(t);
  const item = message('1568956663539695741',[image('saved'),{...image('failed'),source_url:'https://cdn.discordapp.com/attachments/1/2/other.png'}]);
  api.record(keyFor(item),0,'image',item,'unknown');
  assert.equal(await api.processMessage(item),'unknown');
  assert.equal(state.prepare('SELECT status FROM forward_attempts WHERE task_key=?').get(keyFor(item)).status,'unknown');
  assert.equal(requests.length,0);
  assert.equal(diagnostics.length,0);
});

test('pending downloads keep waiting and send as soon as originals are saved',async t=>{
  const {api,messages,requests,diagnostics} = fixture(t);
  const item = message('1568956663539695742',[image('pending')]);
  messages.push(item);
  await api.tick();
  assert.equal(requests.length,0);
  assert.equal(diagnostics.length,0);
  item.attachments[0] = image('saved');
  await api.tick();
  assert.deepEqual(requests,['files','messages']);
});

test('failure records redact URLs and are isolated by target group',async t=>{
  const {api,diagnostics,warnings} = fixture(t);
  const item = message('1568956663539695743',[{...image('failed'),error:'private https://example.com/?secret=token'}]);
  assert.equal(await api.processMessage(item),'skipped_attachment');
  assert.equal(api.liveMessageEligible('other-group',item,0),true);
  assert.equal(await api.processMessage(item,{group_openid:'other-group'}),'skipped_attachment');
  assert.equal(diagnostics.length,2);
  const output = JSON.stringify({diagnostics,warnings});
  assert(!output.includes('https:'));
  assert(!output.includes('secret'));
  assert(!output.includes('private'));
});

test('unconfirmed uploads have five retries and never replay acknowledged text',async t=>{
  const {state,context,api} = fixture(t);
  const item = {...message('1568956663539695746',[image('saved')]),channel_id:'exchange'};
  const key = keyFor(item),alerts = [];
  api.record(key,0,'text',item,'accepted');
  context.imageAlerts.enqueue = (source,reason,terminal)=>alerts.push(terminal);
  let uploads = 0;
  context.post = async endpoint => { assert.equal(endpoint,'files');uploads++;throw Error('reset'); };
  for (let attempt=1;attempt<=6;attempt++) {
    assert.equal(await api.processMessage(item),attempt===6?'skipped_attachment':'deferred');
    state.prepare("UPDATE forward_attempts SET attempted_at='2020-01-01' WHERE task_key=?").run(key);
  }
  assert.equal(await api.processMessage(item),'skipped_attachment');
  assert.equal(uploads,6);
  assert.equal(alerts.at(-1),true);
});

test('attachment reads use persisted attempts and support archives without a job table',t=>{
  const {state,api} = fixture(t);
  state.exec(`CREATE TABLE discord_web_attachment_files(message_id INTEGER,source_url TEXT,
    local_path TEXT,status TEXT,error TEXT);
    INSERT INTO discord_web_attachment_files VALUES(1,'image',NULL,'failed','attachment download timeout');`);
  assert.equal(api.attachmentFiles(state,1)[0].download_status,undefined);
  state.exec(`CREATE TABLE discord_web_attachment_jobs(message_id INTEGER,source_url TEXT,status TEXT,attempts INTEGER);
    INSERT INTO discord_web_attachment_jobs VALUES(1,'image','failed',5);`);
  const row = api.attachmentFiles(state,1)[0];
  assert.equal(row.download_status,'failed');
  assert.equal(row.download_attempts,5);
});
