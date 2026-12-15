const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const {test} = require('node:test');
const {DatabaseSync} = require('node:sqlite');
const {createOutbox} = require('../scripts/qq/core/outbox.cjs');
const {resolveSourceTimestamp} = require('../scripts/qq/core/source_timestamp.cjs');

test('ZORA routes only new enabled messages to its group and does not resend after recovery',async context => {
  const source = fs.readFileSync(require.resolve('../scripts/qq/core/forwarder.cjs'),'utf8');
  const paused = new Set();
  const routing = vm.runInNewContext(source.slice(source.indexOf('const exchangeChannelId ='),source.indexOf('const root ='))
    + source.slice(source.indexOf('function primaryAcceptsMessage('),source.indexOf('function sourceTimeLabel('))
    + '\n({primaryAcceptsMessage,routeAcceptsMessage})',{
    yanchi:require('../scripts/qq_channels/yanchi/index.cjs'),
    fengxun:require('../scripts/qq_channels/fengxun/index.cjs'),
    liuyudong:require('../scripts/qq_channels/liuyudong/index.cjs'),
    channelPaused:channel => paused.has(channel),resolveSourceTimestamp
  });
  const channel = '1582305649805631498';
  const enabledAt = '2026-12-15T09:10:00Z';
  const route = {group_openid:'ZORAFIXTURE',channel_ids:[channel],enabled_at:'2026-12-15T09:00:00Z',channel_enabled_at:{[channel]:enabledAt}};
  const message = {channel_id:channel,source_message_id:'1582305649805631499',source_timestamp:enabledAt,
    captured_at:enabledAt,content_sha256:'fixture',body_raw:'ZORA fixture',attachments_json:'[]'};
  assert.equal(routing.primaryAcceptsMessage({primary_enabled:true},message),false);
  assert.equal(routing.routeAcceptsMessage({...route,channel_ids:['1381635122989891594']},message),false);
  assert.equal(routing.routeAcceptsMessage(route,{...message,source_timestamp:'2026-12-15T09:09:59Z'}),false);
  assert.equal(routing.routeAcceptsMessage(route,message),true);
  paused.add(channel);
  assert.equal(routing.routeAcceptsMessage(route,message),false);
  paused.clear();
  const state = new DatabaseSync(':memory:');
  context.after(() => state.close());
  const sent = [];
  const options = {state,allowed:(item,target) => target.group_openid === route.group_openid && routing.routeAcceptsMessage(route,item),
    send:async (item,target) => {sent.push({message:item.source_message_id,group:target.group_openid});return 'accepted';}};
  let outbox = createOutbox(options);
  outbox.enqueue(message,{group_openid:route.group_openid});
  await outbox.drain();
  outbox = createOutbox(options);
  outbox.recover();
  outbox.enqueue(message,{group_openid:route.group_openid});
  await outbox.drain();
  assert.deepEqual(sent,[{message:message.source_message_id,group:'ZORAFIXTURE'}]);
});
