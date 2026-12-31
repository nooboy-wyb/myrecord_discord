const assert = require('node:assert/strict');
const {test} = require('node:test');
const fs = require('node:fs');
const vm = require('node:vm');
const {webcrypto} = require('node:crypto');

const content = fs.readFileSync(require.resolve('../edge-discord-collector/content.js'),'utf8');
const background = fs.readFileSync(require.resolve('../edge-discord-collector/background.js'),'utf8');
const channelId = '1571167749558902885';
const sourceId = '1587990639788691649';
const context = {guild_id:'1222459489333018634',channel_id:channelId};

function pageFixture({distance = 400,buttonText = '',buttonVisible = true} = {}) {
  let clock = 1_800_000_000_000;
  let clicks = 0;
  const scrolls = [];
  const body = {};
  const scroller = {clientHeight:600,scrollHeight:2000,scrollTop:1400-distance,
    parentElement:body,overflowY:'auto',scrollTo(options) { scrolls.push(options); this.scrollTop=options.top; }};
  const button = {textContent:buttonText,className:'',disabled:false,
    getAttribute:()=>null,getClientRects:()=>buttonVisible ? [{}] : [],click:()=>clicks++};
  const chat = {querySelectorAll:()=>buttonText ? [button] : []};
  const list = {clientHeight:2000,parentElement:scroller,overflowY:'visible',closest:()=>chat};
  const message = {parentElement:list,closest:()=>list};
  const document = {body,getElementById:id=>id===`chat-messages-${channelId}-${sourceId}` ? message : null};
  class Clock extends Date { static now() { return clock; } }
  const follow = vm.runInNewContext(content.slice(content.indexOf('  let latestFollowRoute ='),
    content.indexOf('  let scanSequence ='))+'\nfollowLatest',{
    document,Date:Clock,getComputedStyle:element=>({overflowY:element.overflowY || 'visible'})});
  return {follow,scroller,scrolls,button,document,clicks:()=>clicks,advance:ms=>{clock+=ms;}};
}

test('uses the present button even when a virtualized historical list is already at its bottom',() => {
  for (const buttonText of ['跳至现在','跳转到最新消息','Jump to Present']) {
    const page=pageFixture({distance:0,buttonText});
    const view=page.follow(context,sourceId);
    assert.equal(view.state,'behind');
    assert.equal(view.action,'jump_to_latest');
    assert.equal(page.clicks(),1);
    assert.equal(page.scrolls.length,0);
    assert.equal(page.follow(context,sourceId).action,'');
    page.advance(15_000);
    assert.equal(page.follow(context,sourceId).action,'jump_to_latest');
  }
});

test('scrolls only the enclosing message scroller and leaves a quiet bottom alone',() => {
  const page=pageFixture();
  assert.equal(page.follow(context,sourceId).action,'scroll_to_bottom');
  assert.equal(page.scrolls[0].top,2000);
  page.scroller.scrollTop=1400;
  page.advance(60*60_000);
  assert.equal(page.follow(context,sourceId).state,'bottom');
  assert.equal(page.scrolls.length,1);
});

test('history tools, missing messages, another channel and invisible or unrelated buttons are safe',() => {
  const page=pageFixture({buttonText:'Jump to Present'});
  assert.equal(page.follow(context,sourceId,true).state,'paused');
  assert.equal(page.follow(context,'').state,'unavailable');
  assert.equal(page.follow({...context,channel_id:'1381176601802440744'},sourceId).state,'unavailable');
  assert.equal(page.clicks(),0);
  assert.equal(page.scrolls.length,0);
  for (const options of [{buttonText:'Delete message'},{buttonText:'Jump to Present',buttonVisible:false}]) {
    const hidden=pageFixture({distance:0,...options});
    assert.equal(hidden.follow(context,sourceId).state,'bottom');
    assert.equal(hidden.clicks(),0);
  }
});

test('a follow failure cannot discard captured data, and capture occurs before moving the page',async () => {
  const events=[];
  let forceError=false;
  const scope={Date,document:{visibilityState:'visible',querySelector:()=>null,querySelectorAll:()=>[]},
    route:()=>context,ensurePanel:()=>{},lastRoute:`${context.guild_id}/${channelId}`,panel:null,
    seen:new Map(),reportedImageGaps:new Set(),visibleMinutes:new Map(),
    messageNodes:()=>({nodesById:[],contentNodes:[],nodes:new Set([{}])}),
    extract:()=>({source_message_id:sourceId,body_raw:'archive',attachments:[]}),
    combineExtracted:messages=>messages,minuteOf:()=>'',
    followLatest:()=>{events.push({type:'follow'});if(forceError)throw Error('DOM changed');return {state:'behind',action:'jump_to_latest'};},
    chrome:{storage:{local:{get:async()=>({allowedChannels:[channelId]})}},
      runtime:{sendMessage:async event=>{events.push(event);}}}};
  const scan=vm.runInNewContext(content.slice(content.indexOf('  let scanSequence ='),
    content.indexOf('  let timer;'))+'\nscan',scope);
  assert.equal((await scan()).extracted,1);
  assert(events.findIndex(event=>event.type==='capture')<events.findIndex(event=>event.type==='follow'));
  forceError=true;
  assert.equal((await scan(true)).extracted,1);
  assert.equal(events.filter(event=>event.type==='pageStatus').at(-1).latestView.state,'error');
});

test('refresh removes permalinks, recovers a stuck position and never treats old-position scans as restored',async () => {
  let now=Date.now();
  class Clock extends Date { static now() { return now; } }
  const noop=()=>{}, navigation=[], diagnostics=[];
  const base=`https://discord.com/channels/${context.guild_id}/${channelId}`;
  const tab={id:1,url:`${base}/${sourceId}?context=1`,discarded:false};
  const data={token:'test',allowedChannels:[channelId],periodicScheduleVersion:1,recoveryRetryVersion:3,
    lastRefreshByTab:{1:now-31*60_000},lastPeriodicRefreshByTab:{1:now-31*60_000},
    'health:1':{lastScanAt:now,lastGoodAt:now,status:'healthy'}};
  let onMessage;
  const chrome={storage:{local:{get:async keys=>Object.fromEntries((Array.isArray(keys)?keys:[keys])
    .filter(key=>key in data).map(key=>[key,structuredClone(data[key])])),
  set:async values=>{Object.assign(data,structuredClone(values));}}},
  tabs:{query:async()=>[tab],update:async(id,options)=>navigation.push({id,...options}),
    reload:async()=>{throw Error('must not reload the old permalink');},onUpdated:{addListener:noop}},
  runtime:{onMessage:{addListener:listener=>{onMessage=listener;}},onStartup:{addListener:noop},onInstalled:{addListener:noop}},
  alarms:{get:async()=>({}),create:noop,onAlarm:{addListener:noop}},
  action:{setBadgeText:async()=>{},setBadgeBackgroundColor:async()=>{}}};
  const scope=vm.createContext({chrome,Date:Clock,URL,URLSearchParams,BigInt,console,crypto:webcrypto,
    setInterval:noop,setTimeout,clearTimeout,AbortSignal,recordDiagnostic:(code,event)=>diagnostics.push({code,...event})});
  vm.runInContext(background,scope);
  vm.runInContext('flush=async()=>{};queueDiagnostic=async(code,event)=>recordDiagnostic(code,event);',scope);
  await vm.runInContext('refreshMonitoredTabs()',scope);
  assert.equal(navigation.length,1);
  assert.equal(navigation[0].url,base);
  data['health:1'].status='healthy';
  onMessage({type:'pageStatus',channel_id:channelId,allowed:true,at:now,extracted:3,
    latestSourceId:sourceId,latestView:{state:'behind',action:'jump_to_latest'}},{tab},noop);
  await vm.runInContext('pageStatusMutations.get(1)',scope);
  assert.equal(data['health:1'].status,'healthy');
  assert.equal(data['health:1'].latestView.state,'behind');
  assert(diagnostics.some(event=>event.code==='LIVE_VIEW_FOLLOW'&&event.detail.action==='jump_to_latest'));
  now+=120_000;
  await vm.runInContext('refreshMonitoredTabs()',scope);
  assert.equal(navigation.length,2,'readable but persistently old viewport must trigger recovery');
  assert(diagnostics.some(event=>event.code==='RECOVERY_STARTED'&&event.detail.trigger_code==='LATEST_VIEW_STUCK'));
  data['health:1'].loadedAt=now;
  const reportView=async state=>{
    onMessage({type:'pageStatus',channel_id:channelId,allowed:true,at:now,extracted:3,
      latestSourceId:sourceId,latestView:{state,action:''}},{tab},noop);
    await vm.runInContext('pageStatusMutations.get(1)',scope);
  };
  await reportView('behind');
  assert.equal(data['health:1'].status,'recovering');
  now+=1000;
  await reportView('bottom');
  assert.equal(data['health:1'].status,'healthy');
  assert.equal(data['health:1'].latestViewBehindAt,0);
  assert.equal(data['health:1'].liveVerifiedAt,0,'bottom is not proof of a new realtime message');
  now+=60_000;
  await vm.runInContext('refreshMonitoredTabs()',scope);
  assert.equal(navigation.length,2,'a quiet latest view must not cause recovery reloads');
  const latest=vm.runInContext('latestChannelUrl',scope);
  assert.equal(latest(base),undefined);
  assert.equal(latest('https://example.com/channels/1/2/3'),undefined);
});
