const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const {DatabaseSync} = require('node:sqlite');
const {saveDiagnostic} = require('../../collector_diagnostics.cjs');
const yanchi = require('../../qq_channels/yanchi/index.cjs');
const fengxun = require('../../qq_channels/fengxun/index.cjs');
const liuyudong = require('../../qq_channels/liuyudong/index.cjs');
const tia = require('../../qq_channels/tia/index.cjs');
const aoying = require('../../qq_channels/aoying/index.cjs');
const {createManualRecovery} = require('./manual_recovery.cjs');
const {decorateChannelLabel} = require('./channel_title_style.cjs');
const {createOutbox} = require('./outbox.cjs');
const {createSendBudget} = require('./send_budget.cjs');
const {resolveSourceTimestamp} = require('./source_timestamp.cjs');
const {createTimestampDiagnostics} = require('./timestamp_diagnostics.cjs');
const {createSourceIdentityGuard} = require('./source_identity.cjs');
const {convertWebp,imagePreflightError} = require('./image_upload.cjs');
const {discordContentIdentity} = require('../../discord_content_identity.cjs');
const {planTelegram,telegramAllowed} = require('./telegram_source.cjs');
const alerts = require('./alerts.cjs');
const {createAttachmentAlerts,countUploadFailure} = require('../../attachment_alerts.cjs');
const exchangeChannelId = '1265882617530814535';
const zoraChannelId = '1582305649805631498';
const zoraSendDelayMs = 2_000;
const discordMaxAgeMs = 5 * 60_000;
const tiaGroupNumber = '1142211154';
// Keep the retired RA ID excluded from the primary group when rescanning its archive.
const additionalChannelIds = new Set([...yanchi.channelIds, fengxun.channelId, exchangeChannelId,
  '1381634972372308060', '1381635122989891594', '1582305649805631498',
  '1381176601802440744', '1571167749558902885','1332650386720559105']);

const root = path.resolve(process.env.MUSE_DATA_DIR || path.resolve(__dirname, '..', '..', '..', 'data'));
const imageAlerts = createAttachmentAlerts(root);
const target = JSON.parse(fs.readFileSync(path.join(root, 'qq-group-openid.json'), 'utf8'));
const additionalRoutesFile = path.join(root, 'qq-additional-routes.json');
const controlsFile = path.join(root, 'qq-forward-controls.json');
const secret = process.env.QQ_BOT_APP_SECRET;
const labelFile = path.join(root, 'qq-channel-labels.json');
let labelCache = {stamp:'', data:{}};
function channelLabels() {
  try {
    const stat = fs.statSync(labelFile);
    const stamp = `${stat.mtimeMs}:${stat.size}`;
    if (stamp !== labelCache.stamp) {
      labelCache = {stamp, data:JSON.parse(fs.readFileSync(labelFile, 'utf8'))};
    }
  } catch {}
  return labelCache.data;
}
const state = new DatabaseSync(path.join(root, 'qq-forward.sqlite'));
state.exec('PRAGMA busy_timeout=15000');
state.exec(`CREATE TABLE IF NOT EXISTS forward_meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS replay_requests (
  id INTEGER PRIMARY KEY, channel_id TEXT NOT NULL, message_limit INTEGER NOT NULL,
  status TEXT NOT NULL, created_at TEXT NOT NULL, completed_at TEXT);
CREATE TABLE IF NOT EXISTS forward_attempts (
  task_key TEXT NOT NULL, part_index INTEGER NOT NULL, part_type TEXT NOT NULL,
  source_message_id TEXT NOT NULL, group_openid TEXT NOT NULL,
  status TEXT NOT NULL, attempted_at TEXT NOT NULL,
  http_status INTEGER, platform_code TEXT, platform_message_id TEXT, error TEXT,
  PRIMARY KEY (task_key, part_index));`);
for (const [name, type] of [['channel_id','TEXT'],['source_timestamp','TEXT'],['origin','TEXT'],['replay_request_id','INTEGER']]) {
  if (!state.prepare('PRAGMA table_info(forward_attempts)').all().some(column => column.name === name)) {
    state.exec(`ALTER TABLE forward_attempts ADD COLUMN ${name} ${type}`);
  }
}
state.exec(`CREATE TABLE IF NOT EXISTS replay_items (
  request_id INTEGER NOT NULL, source_message_id TEXT NOT NULL, content_sha256 TEXT NOT NULL,
  channel_id TEXT NOT NULL, source_timestamp TEXT, status TEXT NOT NULL,
  PRIMARY KEY (request_id,source_message_id));`);
state.exec(`CREATE TABLE IF NOT EXISTS startup_unknown_alerts (
  alert_key TEXT PRIMARY KEY, accepted_at TEXT NOT NULL);`);
for (const [name, type] of [['group_openid','TEXT'],['mode','TEXT']]) {
  if (!state.prepare('PRAGMA table_info(replay_requests)').all().some(column => column.name === name)) {
    state.exec(`ALTER TABLE replay_requests ADD COLUMN ${name} ${type}`);
  }
}
fengxun.initialize(state);
yanchi.initialize(state);
const sendBudget = createSendBudget({state});
let paused = false;
const pausedGroups = new Set();
const lastMessageAttemptAt = new Map();
const groupCooldownUntil = new Map();
const messageSpacingMs = 2000;
const rateLimitCooldownMs = 2 * 60_000;
let running = false;
let online = false;
let accessToken = null;
let tokenExpiresAt = 0;
const reportedUnconfirmed = new Set();
const plannerStatus = {discord:{},telegram:{}};
const timestampDiagnostics = createTimestampDiagnostics({save:saveDiagnostic});
const sourceIdentity = createSourceIdentityGuard({sourceFiles});
function pauseGroup(groupOpenid) {
  if (groupOpenid === target.group_openid) paused = true;
  else pausedGroups.add(groupOpenid);
}

function splitText(value, size = 1500) {
  const chars = [...value];
  const result = [];
  for (let i = 0; i < chars.length; i += size) result.push(chars.slice(i, i + size).join(''));
  return result;
}
function buildParts(channelId, heading, displayBody, images) {
  if (channelId === tia.channelId) return tia.buildParts(heading,displayBody,images,splitText);
  const body = channelId === aoying.channelId ? aoying.displayBody(displayBody) : displayBody;
  const chunks = splitText(body, 1400);
  if (channelId === liuyudong.channelId && images.length) {
    return [
      {type:'image',sourceUrl:images[0].source_url,content:chunks.length ? `${heading}\n${chunks[0]}` : heading},
      ...chunks.slice(1).map(content => ({type:'text',content})),
      ...images.slice(1).map((item, index) => ({type:'image',sourceUrl:item.source_url,
        content:`图 ${index + 2}/${images.length}`})),
    ];
  }
  return [
    ...(chunks.length ? chunks.map((content, index) => ({type:'text',content:index === 0 ? `${heading}\n${content}` : content}))
      : images.length ? [{type:'text',content:heading}] : []),
    ...images.map(item => ({type:'image',sourceUrl:item.source_url,content:' '})),
  ];
}
async function token() {
  if (accessToken && Date.now() < tokenExpiresAt) return accessToken;
  const response = await fetch('https://api.bot.qq.com/app/getAppAccessToken', {
    method: 'POST', headers: {'content-type': 'application/json'},
    body: JSON.stringify({appId: target.app_id, clientSecret: secret}),
    signal: AbortSignal.timeout(15000),
  });
  const body = await response.json();
  if (!response.ok || body.code || !body.access_token) throw Error(`QQ token: HTTP ${response.status}, code ${body.code ?? 'unknown'}`);
  accessToken = body.access_token;
  tokenExpiresAt = Date.now() + Math.max(0, Number(body.expires_in || 7200) - 120) * 1000;
  return accessToken;
}
async function post(endpoint, payload, groupOpenid = target.group_openid, sendContext = {}) {
  const accessToken = await token();
  if (endpoint === 'messages') {
    const savedAttempt = state.prepare('SELECT value FROM forward_meta WHERE key=?').get(`group_attempt:${groupOpenid}`);
    const previousAt = Math.max(Number(lastMessageAttemptAt.get(groupOpenid) || 0),Number(savedAttempt?.value || 0));
    const wait = Math.max(0,previousAt + messageSpacingMs - Date.now());
    if (wait) await new Promise(resolve => setTimeout(resolve,wait));
    if (Date.now() > sendContext.liveDeadline) throw Object.assign(Error('Discord live window expired'),{expired:true});
    const budget = sendBudget.reserve(sendContext.channelId);
    if (!budget.allowed) throw Object.assign(Error('QQ local send budget deferred'),{localSendBudget:true,retryAt:budget.retry_at});
    sendContext.beforeSend?.();
    lastMessageAttemptAt.set(groupOpenid,Date.now());
    state.prepare(`INSERT INTO forward_meta(key,value) VALUES (?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value`)
      .run(`group_attempt:${groupOpenid}`,String(Date.now()));
  }
  const response = await fetch(`https://api.bot.qq.com/v2/groups/${encodeURIComponent(groupOpenid)}/${endpoint}`, {
    method: 'POST',
    headers: {authorization: `QQBot ${accessToken}`, 'content-type': 'application/json; charset=utf-8'},
    body: JSON.stringify(payload), signal: AbortSignal.timeout(30000),
  });
  const body = await response.json();
  if (!response.ok || body.err_code || body.code) {
    const error = Error(`QQ ${endpoint}: HTTP ${response.status}, code ${body.err_code ?? body.code ?? 'unknown'}, trace ${body.trace_id ?? 'none'}`);
    error.httpStatus = response.status;
    error.platformCode = String(body.err_code ?? body.code ?? 'unknown');
    throw error;
  }
  return body;
}
function sourceFiles() {
  return fs.readdirSync(root, {withFileTypes: true})
    .filter(entry => entry.isDirectory() && /^\d{4}-\d{2}-\d{2}$/.test(entry.name))
    .map(entry => path.join(root, entry.name, 'messages.sqlite'))
    .filter(file => fs.existsSync(file)).sort();
}
function additionalTargets() {
  if (!fs.existsSync(additionalRoutesFile)) return [];
  const routes = JSON.parse(fs.readFileSync(additionalRoutesFile, 'utf8')).routes || [];
  return routes.filter(route => /^[A-Za-z0-9]+$/.test(route.group_openid || '')
    && route.group_openid !== target.group_openid
    && Array.isArray(route.channel_ids)
    && route.channel_ids.length > 0
    && route.channel_ids.every(id => (id === tia.channelId) === (String(route.qq_group_number) === tiaGroupNumber))
    && route.channel_ids.every(id => additionalChannelIds.has(id))
    && new Set(route.channel_ids).size === route.channel_ids.length
    && Number.isFinite(Date.parse(route.enabled_at || '')));
}
function primaryControl() {
  return fs.existsSync(controlsFile) ? JSON.parse(fs.readFileSync(controlsFile, 'utf8')) : {primary_enabled:true};
}
function channelPaused(channelId) {
  return primaryControl().paused_channels?.[channelId] === true;
}
function forwardingStatus(channelId) {
  if (!/^\d{15,22}$/.test(channelId || '')) throw Error('频道 ID 无效');
  const label = channelLabels()[channelId] || `频道 ${channelId}`;
  return {channel_id:channelId,label,paused:channelPaused(channelId)};
}
function setForwardingPaused(channelId, value) {
  forwardingStatus(channelId);
  if (typeof value !== 'boolean') throw Error('暂停状态无效');
  const controls = primaryControl();
  controls.paused_channels = {...controls.paused_channels,[channelId]:value};
  fs.writeFileSync(controlsFile, JSON.stringify(controls,null,2));
  console.log(`Discord 频道 ${channelId} 自动转发已${value ? '暂停' : '恢复'}。`);
  return forwardingStatus(channelId);
}
function primaryAcceptsMessage(control, message) {
  if (control.primary_enabled === false) return false;
  if (control.paused_channels?.[message.channel_id] === true) return false;
  if (additionalChannelIds.has(message.channel_id)) return false;
  const liveAfter = Date.parse(control.primary_live_after || '');
  if (Number.isFinite(liveAfter) && sourceTime(message) < liveAfter) return false;
  const channelEnabledAt = Date.parse(control.primary_channel_enabled_at?.[message.channel_id] || '');
  if (Number.isFinite(channelEnabledAt) && sourceTime(message) < channelEnabledAt) return false;
  return message.channel_id !== liuyudong.channelId
    || liuyudong.acceptsPrimary(control, message, sourceTime);
}
function routeAcceptsMessage(route, message) {
  return additionalChannelIds.has(message.channel_id)
    && !channelPaused(message.channel_id)
    && route.channel_ids.includes(message.channel_id)
    && sourceTime(message) >= Date.parse(route.channel_enabled_at?.[message.channel_id] || route.enabled_at);
}
function sourceTime(message) {
  return resolveSourceTimestamp(message)?.time ?? NaN;
}
function sourceTimeLabel(message) {
  const resolved = resolveSourceTimestamp(message);
  if (!resolved) return '【时间未知】';
  const {time,origin} = resolved;
  const formatted = new Intl.DateTimeFormat('sv-SE', {timeZone:'Asia/Shanghai',year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',second:'2-digit'}).format(new Date(time));
  const note = origin === 'discord_snowflake' ? '（由消息 ID 推算）'
    : origin === 'captured_plus_1s' ? '（采集时间+1秒估算）' : '';
  return `【${formatted} UTC+8】${note}`;
}
function liveWatermark(groupOpenid, channelId) {
  const key = `live_watermark:${groupOpenid}:${channelId}`;
  const stored = state.prepare('SELECT value FROM forward_meta WHERE key=?').get(key);
  if (stored) return JSON.parse(stored.value);
  const latest = state.prepare(`SELECT source_message_id,source_timestamp FROM forward_attempts
    WHERE group_openid=? AND channel_id=? AND status='accepted' AND origin='live'
    ORDER BY source_timestamp DESC, source_message_id DESC LIMIT 1`).get(groupOpenid,channelId);
  if (!latest) return null;
  state.prepare('INSERT OR IGNORE INTO forward_meta(key,value) VALUES (?,?)').run(key,JSON.stringify(latest));
  return latest;
}
function isAfterLiveWatermark(message, watermark) {
  const publishedAt = sourceTime(message);
  if (!Number.isFinite(publishedAt)) return false;
  if (!watermark) return true;
  const previousAt = sourceTime(watermark);
  if (publishedAt !== previousAt) return publishedAt > previousAt;
  try { return BigInt(message.source_message_id) > BigInt(watermark.source_message_id); }
  catch { return false; }
}
function advanceLiveWatermark(groupOpenid, message) {
  if (!isAfterLiveWatermark(message,liveWatermark(groupOpenid,message.channel_id))) return;
  const key = `live_watermark:${groupOpenid}:${message.channel_id}`;
  const value = JSON.stringify({source_message_id:message.source_message_id,source_timestamp:message.source_timestamp});
  state.prepare(`INSERT INTO forward_meta(key,value) VALUES (?,?)
    ON CONFLICT(key) DO UPDATE SET value=excluded.value`).run(key,value);
}
function liveMessageEligible(groupOpenid, message, startupFloor) {
  const taskKey = crypto.createHash('sha256').update(JSON.stringify([
    groupOpenid,message.channel_id,message.source_message_id,message.content_sha256
  ])).digest('hex');
  if (state.prepare("SELECT 1 FROM forward_attempts WHERE task_key=? AND status='skipped_attachment' LIMIT 1").get(taskKey)) return false;
  if (state.prepare(`SELECT 1 FROM forward_attempts WHERE task_key=?
    AND (status IN ('preparing','rate_limited') OR (status='failed_preflight'
      AND error NOT LIKE 'Original image format requires separate validation%'
      AND error NOT LIKE 'Original image exceeds 5 MB%')) LIMIT 1`).get(taskKey)) return true;
  const watermark = liveWatermark(groupOpenid,message.channel_id);
  if ((watermark || sourceTime(message) >= startupFloor)
    && isAfterLiveWatermark(message,watermark)) return true;
  if (message.channel_id !== liuyudong.channelId || !watermark) return false;
  const publishedAt = sourceTime(message);
  const watermarkAt = sourceTime(watermark);
  const capturedAt = Date.parse(message.captured_at || '');
  const lateWindowMs = 30 * 60_000;
  if (!Number.isFinite(publishedAt) || !Number.isFinite(watermarkAt) || !Number.isFinite(capturedAt)
    || publishedAt < startupFloor || publishedAt > watermarkAt
    || watermarkAt - publishedAt > lateWindowMs || Date.now() - publishedAt > lateWindowMs
    || capturedAt - publishedAt > lateWindowMs) return false;
  return !state.prepare('SELECT 1 FROM forward_attempts WHERE group_openid=? AND channel_id=? AND source_message_id=? LIMIT 1')
    .get(groupOpenid,message.channel_id,message.source_message_id);
}
function speakerName(value) {
  const name = String(value || '').replace(/[,，]?\s*服务器标签：.*$/u, '')
    .replace(/\s*\[情报局\]$/u, '')
    .replace(/情报局(?:会员plus|机器人(?:已验证\s*)?APP(?:APP)?)$/u, '')
    .trim();
  return [...(name || '未知发言人')].slice(0, 60).join('');
}
function messageHeading(message, context = {}) {
  const label = String(channelLabels()[message.channel_id] || message.channel_name || `频道 ${message.channel_id}`).slice(0, 40);
  const history = context.imageRepairPart ? `｜补图 ${context.imageRepairPart}`
    : context.imageRepair ? '｜补图'
    : context.confirmedRetry ? '｜确认补发'
    : context.history || context.replayRequestId ? '｜历史补发' : '';
  const speaker = message.channel_id === '1265882617530814535' ? `｜${speakerName(message.author_display)}` : '';
  const title = message.channel_id === '1571167749558902885' ? label : decorateChannelLabel(message.channel_id,label);
  return `【${title}${history}${speaker}】\n${sourceTimeLabel(message)}`;
}
async function pendingMessages() {
  const rows = [];
  let scannedMessages = 0;
  const startAt = state.prepare('SELECT value FROM forward_meta WHERE key=?').get('start_at').value;
  const cutoff = Date.now() - discordMaxAgeMs;
  const since = new Date(Math.max(Date.parse(startAt),cutoff-1000)).toISOString();
  for (const file of sourceFiles()) {
    const db = new DatabaseSync(file, {readOnly: true});
    try {
      db.exec('PRAGMA busy_timeout=5000');
      const messages = db.prepare(`SELECT id,channel_id,channel_name,author_display,source_message_id,source_timestamp,content_sha256,body_raw,attachments_json,captured_at
        FROM discord_web_messages WHERE captured_at >= ? ORDER BY captured_at,id`).all(since);
      for (const message of messages) {
        if (++scannedMessages % 100 === 0) await new Promise(resolve => setImmediate(resolve));
        timestampDiagnostics.inspect(message);
        const publishedAt = sourceTime(message);
        if (!Number.isFinite(publishedAt) || publishedAt < cutoff) continue;
        const attachments = attachmentFiles(db,message.id);
        rows.push({...message, attachments, file});
      }
    } finally { db.close(); }
    await new Promise(resolve => setImmediate(resolve));
  }
  return rows.sort((a, b) => sourceTime(a) - sourceTime(b)
    || String(a.source_message_id).localeCompare(String(b.source_message_id)));
}
function recentMessages(channelId, limit) {
  const bySourceId = new Map();
  for (const file of sourceFiles()) {
    const db = new DatabaseSync(file, {readOnly: true});
    try {
      db.exec('PRAGMA busy_timeout=5000');
      const messages = db.prepare(`SELECT id,channel_id,channel_name,author_display,source_message_id,source_timestamp,
        content_sha256,body_raw,attachments_json,captured_at FROM discord_web_messages WHERE channel_id=?`).all(channelId);
      for (const message of messages) {
        const old = bySourceId.get(message.source_message_id);
        if (old && old.captured_at >= message.captured_at) continue;
        const attachments = attachmentFiles(db,message.id);
        bySourceId.set(message.source_message_id, {...message,attachments,file});
      }
    } finally { db.close(); }
  }
  return [...bySourceId.values()]
    .sort((a,b) => sourceTime(b) - sourceTime(a)).slice(0,limit)
    .sort((a,b) => sourceTime(a) - sourceTime(b));
}
function replayMessages(request) {
  let items = state.prepare('SELECT * FROM replay_items WHERE request_id=?').all(request.id);
  if (!items.length) {
    const selected = recentMessages(request.channel_id,request.message_limit);
    if (selected.length !== request.message_limit) throw Error(`历史补发需要 ${request.message_limit} 条，当前仅入库 ${selected.length} 条`);
    for (const message of selected) {
      state.prepare(`INSERT INTO replay_items(request_id,source_message_id,content_sha256,channel_id,source_timestamp,status)
        VALUES (?,?,?,?,?,'pending')`).run(request.id,message.source_message_id,message.content_sha256,message.channel_id,message.source_timestamp);
    }
    return selected;
  }
  const messages = [];
  for (const item of items) {
    let found;
    for (const file of sourceFiles()) {
      const db = new DatabaseSync(file,{readOnly:true});
      try {
        db.exec('PRAGMA busy_timeout=5000');
        const message = db.prepare(`SELECT id,channel_id,channel_name,author_display,source_message_id,source_timestamp,
          content_sha256,body_raw,attachments_json,captured_at FROM discord_web_messages
          WHERE channel_id=? AND source_message_id=? AND content_sha256=?`).get(item.channel_id,item.source_message_id,item.content_sha256);
        if (message) {
          const attachments = attachmentFiles(db,message.id);
          if (!found || message.captured_at > found.captured_at) found = {...message,attachments,file};
        }
      } finally { db.close(); }
    }
    if (!found) throw Error(`历史补发原始记录缺失：${item.source_message_id}`);
    messages.push(found);
  }
  return messages.sort((a,b) => sourceTime(a) - sourceTime(b));
}
function attachmentFiles(db, messageId) {
  const hasJobs = db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='discord_web_attachment_jobs'").get();
  if (!hasJobs) return db.prepare('SELECT source_url,local_path,status,error FROM discord_web_attachment_files WHERE message_id=?').all(messageId);
  return db.prepare(`SELECT f.source_url,f.local_path,f.status,f.error,j.status AS download_status,j.attempts AS download_attempts
    FROM discord_web_attachment_files f LEFT JOIN discord_web_attachment_jobs j
      ON j.message_id=f.message_id AND j.source_url=f.source_url WHERE f.message_id=?`).all(messageId);
}
function record(key, index, type, message, status, detail = {}, context = {}) {
  state.prepare(`INSERT INTO forward_attempts
    (task_key,part_index,part_type,source_message_id,group_openid,status,attempted_at,http_status,platform_code,platform_message_id,error,channel_id,source_timestamp,origin,replay_request_id)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
    ON CONFLICT(task_key,part_index) DO UPDATE SET status=excluded.status,attempted_at=excluded.attempted_at,
    http_status=excluded.http_status,platform_code=excluded.platform_code,
    platform_message_id=excluded.platform_message_id,error=excluded.error`)
    .run(key,index,type,message.source_message_id,context.group_openid || target.group_openid,status,new Date().toISOString(),
      detail.httpStatus ?? null,detail.platformCode ?? null,detail.platformId ?? null,detail.error ?? null,
      message.channel_id,message.source_timestamp ?? null,
      context.imageRepair || context.confirmedRetry ? 'repair' : context.history || context.replayRequestId ? 'history' : 'live',
      context.replayRequestId ?? null);
}
function rememberPendingLiveImage(message, groupOpenid) {
  if (!message.attachments.some(item => item.status === 'pending')) return;
  const key = crypto.createHash('sha256').update(JSON.stringify([
    groupOpenid,message.channel_id,message.source_message_id,message.content_sha256
  ])).digest('hex');
  if (!state.prepare('SELECT status FROM forward_attempts WHERE task_key=? AND part_index=0').get(key)) {
    record(key,0,'image',message,'preparing',{}, {group_openid:groupOpenid});
  }
}
async function processMessage(message, context = {}) {
  try {
    if (!await sourceIdentity.check(message)) {
      saveDiagnostic({event_id:crypto.randomUUID(),at:Date.now(),code:'QQ_SOURCE_CONFLICT_BLOCKED',
        channel_id:message.channel_id,source_message_id:message.source_message_id,
        error:'Source message is missing or belongs to conflicting channels'});
      return 'blocked_source';
    }
  } catch (error) {
    console.warn(`QQ 来源校验暂不可用，稍后重试：${error.message}`);
    return 'deferred';
  }
  const groupOpenid = context.group_openid || target.group_openid;
  if (context.replayRequestId && message.channel_id === tia.channelId && !additionalTargets().some(route =>
    route.group_openid === groupOpenid && route.channel_ids.includes(tia.channelId))) return 'blocked_source';
  if (Date.now() < Number(groupCooldownUntil.get(groupOpenid) || 0)) return 'deferred';
  const isolateUnknown = groupOpenid !== target.group_openid || message.channel_id === liuyudong.channelId;
  const key = crypto.createHash('sha256').update(JSON.stringify([groupOpenid,message.channel_id,message.source_message_id,message.content_sha256])).digest('hex');
  if (!context.history && !context.replayRequestId && !context.imageRepair && !context.confirmedRetry
    && state.prepare(`SELECT 1 FROM forward_attempts WHERE group_openid=? AND source_message_id=?
      AND task_key<>? AND status='unknown' LIMIT 1`).get(groupOpenid,message.source_message_id,key)) {
    if (!isolateUnknown) pauseGroup(groupOpenid);
    return 'unknown';
  }
  const fengxunResult = message.channel_id === fengxun.channelId
    ? fengxun.beforeSend(state, key, message, groupOpenid, sourceTime) : null;
  if (fengxunResult?.skip) return 'skipped_duplicate';
  const fanwanResult = message.channel_id === yanchi.fanwanChannelId
    ? yanchi.beforeSend(state, key, message, groupOpenid, sourceTime) : null;
  if (fanwanResult?.skip) return 'skipped_duplicate';
  const images = message.channel_id === liuyudong.channelId
    ? liuyudong.images(message)
    : JSON.parse(message.attachments_json).filter(item => item?.source_url);
  const heading = messageHeading(message, context);
  const displayBody = context.imageRepair ? '' : yanchi.channelIds.includes(message.channel_id)
    ? yanchi.displayBody(message, images)
    : message.channel_id === liuyudong.channelId
      ? liuyudong.displayBody(message, images) : message.body_raw;
  const parts = context.imageOnlyRepair
    ? images.map(item => ({type:'image',sourceUrl:item.source_url,content:'补图'}))
    : buildParts(message.channel_id,heading,displayBody,images);
  const tiaLive = Number.isFinite(context.liveDeadline) && message.channel_id === tia.channelId;
  const prior = tiaLive ? tia.priorReceipts(state,groupOpenid,message,splitText) : null;
  const imageReady = part => message.attachments.some(file => file.source_url === part.sourceUrl
    && file.status === 'saved' && file.local_path && fs.existsSync(file.local_path));
  let waitingForImage = false;
  if (state.prepare("SELECT 1 FROM forward_attempts WHERE task_key=? AND status='skipped_attachment' LIMIT 1").get(key)) return 'skipped_attachment';
  const failedParts = tiaLive ? [] : parts.flatMap((part,index) => {
    if (part.type !== 'image') return [];
    const attachment = message.attachments.find(item => item.source_url === part.sourceUrl);
    const previous = state.prepare('SELECT status FROM forward_attempts WHERE task_key=? AND part_index=?').get(key,index);
    return attachment?.status === 'failed' && attachment.download_status === 'failed'
      && (!previous || ['preparing','failed_preflight'].includes(previous.status))
      ? [{index,attachment}] : [];
  });
  if (failedParts.length && !state.prepare("SELECT 1 FROM forward_attempts WHERE task_key=? AND status='unknown' LIMIT 1").get(key)) {
    const failures = failedParts.map(({index,attachment}) => ({part_index:index,attempts:attachment.download_attempts,
      reason:/^(HTTP \d{3}|attachment download timeout|attachment (download|save|archive) failed|invalid image response|image too large)$/.test(attachment.error || '')
        ? attachment.error : 'attachment download failed'}));
    const error = `Attachment download attempts exhausted: ${JSON.stringify(failures)}`;
    state.exec('BEGIN IMMEDIATE');
    try {
      for (const {index} of failedParts) record(key,index,'image',message,'skipped_attachment',{error},context);
      state.prepare(`UPDATE forward_attempts SET status='skipped_attachment',error=?,attempted_at=?
        WHERE task_key=? AND status IN ('preparing','failed_preflight')`).run(error,new Date().toISOString(),key);
      state.exec('COMMIT');
    } catch (failure) { state.exec('ROLLBACK'); throw failure; }
    try {
      saveDiagnostic({event_id:crypto.randomUUID(),at:Date.now(),code:'QQ_ATTACHMENT_SKIPPED',
        channel_id:message.channel_id,source_message_id:message.source_message_id,detail:{failures}});
    } catch (failure) { console.warn('QQ attachment skip diagnostic:',failure.message); }
    console.warn(`QQ 附件下载已达失败上限，Discord ${message.source_message_id} 已记录并跳过，继续处理后续消息：${JSON.stringify(failures)}`);
    return 'skipped_attachment';
  }
  for (const [index, part] of parts.entries()) {
    if (Date.now() > context.liveDeadline) return 'expired';
    const previous = state.prepare('SELECT status,attempted_at FROM forward_attempts WHERE task_key=? AND part_index=?').get(key,index);
    if (previous?.status === 'accepted') continue;
    if (tiaLive && (!previous || ['preparing','failed_preflight'].includes(previous.status))) {
      if (part.type === 'text' && (prior.text.has(index)
        || (part.content === heading && !parts.some(item => item.type === 'image' && imageReady(item))))) continue;
      if (part.type === 'image') {
        if (prior.hasImage(part.sourceUrl)) continue;
        if (!imageReady(part)) {
          if (!previous) record(key,index,'image',message,'preparing',{},context);
          waitingForImage = true;
          continue;
        }
        if (previous || prior.text.size) part.content = `【TIA｜补图】${sourceTimeLabel(message)}`;
      }
    }
    const pendingAttachment = part.type === 'image' && message.attachments.find(item =>
      item.source_url === part.sourceUrl && item.status === 'pending');
    if (pendingAttachment && (!previous || previous.status === 'preparing')) {
      // Keep the part retryable behind the live watermark, without a QQ request
      // or the two-minute cooldown used for actual upload/preflight failures.
      record(key,index,part.type,message,'preparing',{},context);
      return 'deferred';
    }
    if (previous?.status === 'failed_preflight'
      && Date.now() - Date.parse(previous.attempted_at) < 2 * 60_000) return 'deferred';
    if (previous?.status === 'rate_limited'
      && Date.now() - Date.parse(previous.attempted_at) < rateLimitCooldownMs) {
      groupCooldownUntil.set(groupOpenid,Date.parse(previous.attempted_at) + rateLimitCooldownMs);
      return 'deferred';
    }
    if (previous && !['failed_preflight','rate_limited','preparing'].includes(previous.status)) {
      if (!isolateUnknown) pauseGroup(groupOpenid);
      console.error(isolateUnknown
        ? `Discord ${message.source_message_id} 第 ${index + 1} 段结果未知，已隔离该条，继续处理后续消息；请人工核查。`
        : `QQ 目标群 ${groupOpenid === target.group_openid ? '主群' : '附加群'} 转发已暂停：第 ${index + 1} 段存在未确认记录，请人工核查后处理。`);
      return 'unknown';
    }
    if (!sendBudget.check(message.channel_id).allowed) return 'deferred';
    record(key,index,part.type,message,'preparing',{},context);
    let qqMessageStarted = false;
    let imageUploadStarted = false;
    try {
      let payload;
      if (part.type === 'text') payload = {msg_type: 0, content: part.content};
      else {
        const attachment = message.attachments.find(item => item.source_url === part.sourceUrl);
        if (!attachment || attachment.status !== 'saved' || !attachment.local_path || !fs.existsSync(attachment.local_path)) {
          throw Error(`Original image unavailable: ${attachment?.error || 'not downloaded'}`);
        }
        let bytes = fs.readFileSync(attachment.local_path);
        let fileName = path.basename(attachment.local_path);
        if (/\.webp$/i.test(attachment.local_path)) {
          const converted = await convertWebp(attachment.local_path,{root});
          bytes = converted.bytes;
          fileName = converted.fileName;
        } else if (!/\.(png|jpe?g)$/i.test(attachment.local_path)) {
          throw imagePreflightError('Original image format requires separate validation');
        }
        if (bytes.length > 5_000_000) throw imagePreflightError('Original image exceeds 5 MB direct upload limit; chunk upload is required');
        imageUploadStarted = true;
        const uploaded = await post('files', {file_type: 1,file_name: fileName,
          file_data: bytes.toString('base64'),srv_send_msg: false},groupOpenid);
        if (!uploaded.file_info) throw Error('QQ image upload returned no file_info');
        payload = {msg_type: 7,content:part.content || ' ',media: {file_info: uploaded.file_info}};
      }
      let sent;
      const sendContext = {channelId:message.channel_id,liveDeadline:context.liveDeadline,beforeSend:() => {
        record(key,index,part.type,message,'unknown',{},context);
        qqMessageStarted = true;
      }};
      const fallbackKey = `${key}:fallback_text`;
      let fallback = message.channel_id === liuyudong.channelId && index === 0 && part.type === 'image'
        ? state.prepare('SELECT status FROM forward_attempts WHERE task_key=? AND part_index=0').get(fallbackKey) : null;
      if (!fallback) {
        try { sent = await post('messages', payload, groupOpenid,sendContext); }
        catch (error) {
          const canSplit = message.channel_id === liuyudong.channelId && index === 0 && part.type === 'image'
            && part.content?.trim() && error.httpStatus === 400
            && ['22006','40011000'].includes(error.platformCode);
          if (!canSplit) throw error;
          record(key,index,part.type,message,'preparing',{},context);
          qqMessageStarted = false;
          record(fallbackKey,0,'text',message,'preparing',{},context);
          fallback = {status:'preparing'};
        }
      }
      if (fallback) {
        if (fallback.status === 'unknown') return 'unknown';
        if (fallback.status !== 'accepted') {
          let fallbackText;
          try {
            fallbackText = await post('messages',{msg_type:0,content:part.content},groupOpenid,
              {channelId:message.channel_id,liveDeadline:context.liveDeadline,beforeSend:() => {
                record(fallbackKey,0,'text',message,'unknown',{},context);
                qqMessageStarted = true;
              }});
          } catch (error) {
            if (qqMessageStarted && error.platformCode === '40034100' && error.httpStatus === 400) {
              record(fallbackKey,0,'text',message,'rate_limited',{},context);
            }
            throw error;
          }
          if (!fallbackText.id) throw Error('QQ fallback text returned no message ID');
          record(fallbackKey,0,'text',message,'accepted',{platformId:fallbackText.id},context);
        }
        qqMessageStarted = false;
        sent = await post('messages',{msg_type:7,content:' ',media:payload.media},groupOpenid,sendContext);
      }
      if (!sent.id) throw Error('QQ send returned no message ID');
      record(key,index,part.type,message,'accepted',{platformId: sent.id},context);
      console.log(`QQ 接受转发：Discord ${message.source_message_id}，目标群 ${groupOpenid === target.group_openid ? '主群' : '附加群'}，第 ${index + 1}/${parts.length} 段。`);
    } catch (error) {
      if (error.expired) return 'expired';
      if (error.localSendBudget) return 'deferred';
      // /files uses srv_send_msg:false, so only /messages can create a group message.
      const preflight = !qqMessageStarted;
      const rateLimited = error.platformCode === '40034100' && error.httpStatus === 400;
      const errorDetail = [error.message,error.cause?.code,error.cause?.message].filter(Boolean).join(' | ');
      const imageFailure = preflight && part.type === 'image' && !context.telegram && !rateLimited;
      const exhausted = imageFailure && !error.permanentPreflight && countUploadFailure(state,key,index) >= 6;
      if (preflight && (error.permanentPreflight || exhausted)) {
        record(key,index,part.type,message,'skipped_attachment',{error:errorDetail},context);
        if (imageFailure) imageAlerts.enqueue(message,exhausted ? '图片准备或上传连续失败 6 次' : '图片格式或大小不支持',true);
        try {
          saveDiagnostic({event_id:crypto.randomUUID(),at:Date.now(),code:'QQ_ATTACHMENT_SKIPPED',
            channel_id:message.channel_id,source_message_id:message.source_message_id,
            error:errorDetail,detail:{part_index:index,reason:exhausted?'image_retries_exhausted':'permanent_image_preflight'}});
        } catch (failure) { console.warn('QQ attachment skip diagnostic:',failure.message); }
        console.warn(`QQ 图片预检无法自动处理，Discord ${message.source_message_id} 第 ${index + 1} 段已记录并停止重试：${errorDetail}`);
        return 'skipped_attachment';
      }
      record(key,index,part.type,message,rateLimited ? 'rate_limited' : preflight ? 'failed_preflight' : 'unknown',
        {httpStatus:error.httpStatus,platformCode:error.platformCode,error:errorDetail},context);
      if (rateLimited) {
        groupCooldownUntil.set(groupOpenid,Date.now() + rateLimitCooldownMs);
        try {
          saveDiagnostic({event_id:crypto.randomUUID(),at:Date.now(),code:'QQ_RATE_LIMITED',
            channel_id:message.channel_id,source_message_id:message.source_message_id,error:errorDetail,
            detail:{part_index:index,retry_after_ms:rateLimitCooldownMs}});
        } catch (logError) { console.warn('QQ rate limit diagnostic:',logError.message); }
        console.warn(`QQ 限频，Discord ${message.source_message_id} 第 ${index + 1} 段两分钟后重试。`);
        return 'deferred';
      }
      if (preflight) {
        if (imageFailure) imageAlerts.enqueue(message,'图片准备或上传失败',false);
        console.warn(`QQ 图片发送前${imageUploadStarted ? '上传' : '检查'}失败，Discord ${message.source_message_id} 第 ${index + 1} 段稍后重试：${errorDetail}`);
        return 'deferred';
      }
      if (!isolateUnknown) pauseGroup(groupOpenid);
      console.error(isolateUnknown
        ? `Discord ${message.source_message_id} 第 ${index + 1} 段发送结果未知，已隔离该条，继续处理后续消息：${errorDetail}`
        : `QQ 目标群 ${groupOpenid === target.group_openid ? '主群' : '附加群'} 转发暂停：Discord ${message.source_message_id}，第 ${index + 1} 段：${errorDetail}`);
      alerts.notify(`send:${groupOpenid}:${message.source_message_id}:${index}`,
        `【QQ 转发告警】${groupOpenid === target.group_openid ? '群 1' : '附加群'}发送结果未知。Discord 消息 ${message.source_message_id}，原消息时间 ${sourceTimeLabel(message)}，第 ${index + 1} 段；${errorDetail}。${isolateUnknown ? '该条已隔离，其他消息继续。' : '该群已暂停转发。'}请先核对群内是否收到，勿直接重发。`);
      return 'unknown';
    }
  }
  if (waitingForImage) return 'deferred';
  fengxun.afterSend(state, key, message, fengxunResult);
  yanchi.afterSend(state, key, message, fanwanResult);
  return 'accepted';
}
const manualRecovery = createManualRecovery({state,target,additionalChannelIds,additionalTargets,sourceFiles,sourceTime,
  replayMessages,processMessage,sourceIdentity,isOnline:() => online,
  isPaused:groupOpenid => groupOpenid === target.group_openid ? paused : pausedGroups.has(groupOpenid),pauseGroup});
const outbox = createOutbox({state,send:processMessage,
  discordMaxAgeMs,
  lowPriorityChannelIds:[exchangeChannelId],maxDrainMs:5000,
  identityFor: message => message.channel_id === zoraChannelId
    ? `zora-source:${message.source_message_id}` : discordContentIdentity(message),
  delayFor: message => message.channel_id === zoraChannelId ? zoraSendDelayMs : 0,
  allowed:(message,context) => {
    if (!online) return false;
    if (!sendBudget.check(message.channel_id).allowed) return false;
    if (context.telegram) {
      try { return !pausedGroups.has(context.group_openid) && telegramAllowed(root,message,context); } catch { return false; }
    }
    if (context.group_openid === target.group_openid) return !paused && primaryAcceptsMessage(primaryControl(),message);
    return !pausedGroups.has(context.group_openid) && additionalTargets().some(route =>
      route.group_openid === context.group_openid && routeAcceptsMessage(route,message));
  },
  onAccepted:(message,context) => advanceLiveWatermark(context.group_openid,message)});
function health() {
  const monitorFile = path.join(root,'telegram','monitor-status.json');
  let telegramCollector = null;
  try { telegramCollector = JSON.parse(fs.readFileSync(monitorFile,'utf8')); } catch {}
  return {role:'qq-sender',online,running,planners:plannerStatus,outbox:outbox.status(),
    send_budget:sendBudget.status(),
    timestamps:timestampDiagnostics.status(),
    telegram_collector:telegramCollector,at:new Date().toISOString()};
}
async function tick() {
  if (running) return;
  running = true;
  try { plannerStatus.telegram = {...planTelegram(root,outbox.enqueue,outbox.terminal),at:new Date().toISOString()}; }
  catch (error) { plannerStatus.telegram = {error:error.message,at:new Date().toISOString()}; }
  try {
    const routes = additionalTargets();
    const control = primaryControl();
    const unconfirmedPrimary = new Set(state.prepare(`SELECT DISTINCT a.source_message_id FROM forward_attempts a
      WHERE a.group_openid=? AND a.channel_id=? AND a.status='unknown'
        AND NOT EXISTS (SELECT 1 FROM forward_attempts b
          WHERE b.group_openid=a.group_openid AND b.source_message_id=a.source_message_id
            AND b.origin='repair' AND b.status='accepted' AND b.attempted_at>a.attempted_at)`)
      .all(target.group_openid,liuyudong.channelId)
      .map(row => row.source_message_id));
    const repairedPrimary = new Set(state.prepare(`SELECT DISTINCT a.source_message_id FROM forward_attempts a
      WHERE a.group_openid=? AND a.channel_id=? AND a.status='unknown'
        AND EXISTS (SELECT 1 FROM forward_attempts b
          WHERE b.group_openid=a.group_openid AND b.source_message_id=a.source_message_id
            AND b.origin='repair' AND b.status='accepted' AND b.attempted_at>a.attempted_at)`)
      .all(target.group_openid,liuyudong.channelId)
      .map(row => row.source_message_id));
    const unresolvedAdditional = new Map(routes.map(route => [route.group_openid,
      new Set(state.prepare(`SELECT DISTINCT a.source_message_id FROM forward_attempts a
        WHERE a.group_openid=? AND a.status='unknown'
          AND NOT EXISTS (SELECT 1 FROM forward_attempts b
            WHERE b.group_openid=a.group_openid AND b.source_message_id=a.source_message_id
              AND b.origin='repair' AND b.status='accepted' AND b.attempted_at>a.attempted_at)`)
        .all(route.group_openid).map(row => row.source_message_id))]));
    const repairedAdditional = new Map(routes.map(route => [route.group_openid,
      new Set(state.prepare(`SELECT DISTINCT a.source_message_id FROM forward_attempts a
        WHERE a.group_openid=? AND a.status='unknown'
          AND EXISTS (SELECT 1 FROM forward_attempts b
            WHERE b.group_openid=a.group_openid AND b.source_message_id=a.source_message_id
              AND b.origin='repair' AND b.status='accepted' AND b.attempted_at>a.attempted_at)`)
        .all(route.group_openid).map(row => row.source_message_id))]));
    const startupFloor = Date.parse(state.prepare('SELECT value FROM forward_meta WHERE key=?').get('start_at').value) - 120000;
    let plannedMessages = 0;
    for (const message of await pendingMessages()) {
      if (++plannedMessages % 100 === 0) await new Promise(resolve => setImmediate(resolve));
      if (!paused && primaryAcceptsMessage(control,message)
        && liveMessageEligible(target.group_openid,message,startupFloor)) {
        if (message.channel_id === liuyudong.channelId) {
          if (repairedPrimary.has(message.source_message_id)) continue;
          if (unconfirmedPrimary.has(message.source_message_id)) {
            if (!reportedUnconfirmed.has(message.source_message_id)) {
              reportedUnconfirmed.add(message.source_message_id);
              console.warn(`柳玉东 Discord ${message.source_message_id} 存在状态不明的 QQ 发送，已隔离该条；后续消息继续处理。`);
            }
            continue;
          }
          if (!liuyudong.readyForLive(message,sourceTime)
            && !message.attachments.some(item => item.status === 'failed' && item.download_status === 'failed')) {
            rememberPendingLiveImage(message,target.group_openid);
            continue;
          }
        }
        outbox.enqueue(message,{group_openid:target.group_openid});
      }
      for (const route of routes) {
        if (pausedGroups.has(route.group_openid)) continue;
        if (!routeAcceptsMessage(route,message)) continue;
        if (!liveMessageEligible(route.group_openid,message,startupFloor)) {
          if (message.channel_id !== tia.channelId || !JSON.parse(message.attachments_json).some(tia.isImage)
            || outbox.terminal(message,{group_openid:route.group_openid})
            || !tia.priorReceipts(state,route.group_openid,message,splitText).text.size) continue;
        }
        if (unresolvedAdditional.get(route.group_openid).has(message.source_message_id)
          || repairedAdditional.get(route.group_openid).has(message.source_message_id)) continue;
        outbox.enqueue(message,{group_openid:route.group_openid});
      }
    }
    if (online && !paused && control.primary_enabled !== false) {
      const request = state.prepare("SELECT * FROM replay_requests WHERE status='pending' AND (mode IS NULL OR mode='legacy') ORDER BY id LIMIT 1").get();
      if (request) {
        const messages = replayMessages(request);
        let sourceBlocked = false;
        let deferred = false;
        for (const message of messages) {
          const outcome = await processMessage(message,{replayRequestId:request.id});
          if (outcome === 'deferred') { deferred = true; break; }
          state.prepare('UPDATE replay_items SET status=? WHERE request_id=? AND source_message_id=?')
            .run(paused ? 'unknown' : outcome,request.id,message.source_message_id);
          if (outcome === 'blocked_source') { sourceBlocked = true; break; }
          if (paused) break;
        }
        if (sourceBlocked) state.prepare("UPDATE replay_requests SET status='blocked' WHERE id=?").run(request.id);
        else if (!paused && !deferred) {
          state.prepare("UPDATE replay_requests SET status='complete',completed_at=? WHERE id=?")
            .run(new Date().toISOString(),request.id);
          console.log(`频道 ${request.channel_id} 最近 ${request.message_limit} 条历史补发接口调用完成。`);
        }
      }
    }
    if (online) await manualRecovery.processNext();
    plannerStatus.discord = {ok:true,at:new Date().toISOString()};
  }
  catch (error) {
    if ([5,6].includes(Number(error.errcode) & 255)) {
      plannerStatus.discord = {retrying:true,error:'Discord archive is busy; next tick will retry',at:new Date().toISOString()};
      console.warn('DC 归档暂时繁忙，下一轮重新规划待发消息。');
    } else {
      plannerStatus.discord = {error:error.message,at:new Date().toISOString()};
      console.error(`DC 待发消息规划失败，下一轮重试：${error.message}`);
      alerts.notify(`tick:${error.message}`,`【QQ 转发告警】DC 待发消息规划失败，下一轮重试：${error.message}。请检查本地服务日志。`);
    }
  }
  try { if (online) await outbox.drain(); }
  catch (error) { console.error(`QQ 待发队列处理失败：${error.message}`); }
  finally { running = false; }
}
function start() {
  if (!secret) throw Error('QQ_BOT_APP_SECRET is required');
  const recovered = outbox.recover();
  if (recovered.skipped_duplicate_tasks) {
    console.log(`启动检查：已合并 ${recovered.skipped_duplicate_tasks} 个仅下载签名不同的 Discord 待发任务，保留已有发送记录。`);
  }
  const preflightUnknown = state.prepare(`SELECT task_key,part_index,source_message_id,channel_id,error
    FROM forward_attempts WHERE status='unknown' AND part_type='image'
      AND error LIKE 'Original image unavailable:%'`).all();
  for (const item of preflightUnknown) {
    state.prepare("UPDATE forward_attempts SET status='failed_preflight' WHERE task_key=? AND part_index=?")
      .run(item.task_key,item.part_index);
    try {
      saveDiagnostic({event_id:crypto.randomUUID(),at:Date.now(),code:'QQ_IMAGE_PREFLIGHT_RECLASSIFIED',
        channel_id:item.channel_id,source_message_id:item.source_message_id,error:item.error,
        detail:{part_index:item.part_index}});
    } catch (error) { console.warn('QQ preflight diagnostic:',error.message); }
    console.warn(`QQ 图片发送前失败已改为可重试：Discord ${item.source_message_id} 第 ${item.part_index + 1} 段。`);
  }
  const limitedUnknown = state.prepare(`SELECT task_key,part_index,source_message_id,channel_id,error
    FROM forward_attempts WHERE status='unknown' AND http_status=400 AND platform_code='40034100'`).all();
  for (const item of limitedUnknown) {
    state.prepare("UPDATE forward_attempts SET status='rate_limited' WHERE task_key=? AND part_index=?")
      .run(item.task_key,item.part_index);
    try {
      saveDiagnostic({event_id:crypto.randomUUID(),at:Date.now(),code:'QQ_RATE_LIMIT_RECLASSIFIED',
        channel_id:item.channel_id,source_message_id:item.source_message_id,error:item.error,
        detail:{part_index:item.part_index}});
    } catch (error) { console.warn('QQ rate limit diagnostic:',error.message); }
    console.warn(`QQ 限频拒绝已改为可重试：Discord ${item.source_message_id} 第 ${item.part_index + 1} 段。`);
  }
  if (!state.prepare('SELECT 1 FROM forward_meta WHERE key=?').get('start_at')) {
    state.prepare('INSERT INTO forward_meta(key,value) VALUES (?,?)').run('start_at', new Date().toISOString());
  }
  console.log('QQ 转发已启用，仅处理首次启用后入库的消息；接口接受不代表手机已收到。');
  const interrupted = state.prepare(`SELECT a.source_message_id,a.source_timestamp,a.channel_id,a.part_index,a.group_openid FROM forward_attempts a
    WHERE a.status='unknown'
      AND NOT EXISTS (SELECT 1 FROM forward_attempts b
        WHERE b.group_openid=a.group_openid AND b.source_message_id=a.source_message_id
          AND b.origin='repair'
          AND b.status='accepted' AND b.attempted_at>a.attempted_at)
    ORDER BY a.attempted_at DESC LIMIT 10`).all();
  for (const item of interrupted) {
    const detail = `Discord ${item.source_message_id}（${channelLabels()[item.channel_id] || item.channel_id}，原消息时间 ${sourceTimeLabel(item)}，第 ${item.part_index + 1} 段）`;
    const alertKey = `unresolved:${item.group_openid}:${item.source_message_id}:${item.part_index}`;
    const alreadyAlerted = state.prepare('SELECT 1 FROM startup_unknown_alerts WHERE alert_key=?').get(alertKey);
    console.warn(`启动检查：${detail} 发送结果未知；需核对 QQ 群后定向补发。${alreadyAlerted ? ' 此前已私聊提醒，本次不重复发送。' : ''}`);
    if (alreadyAlerted) continue;
    alerts.notify(alertKey,
      `【QQ 转发告警】启动检查发现 ${detail} 发送结果未知。请先核对 QQ 群是否收到，勿直接重发。`)
      .then(sent => {
        if (sent) state.prepare('INSERT OR IGNORE INTO startup_unknown_alerts(alert_key,accepted_at) VALUES (?,?)')
          .run(alertKey,new Date().toISOString());
      }).catch(error => console.error(`启动告警状态保存失败：${error.message}`));
  }
  setInterval(tick, 5000);
  const drainImageAlerts = () => imageAlerts.drain(alerts.notify,channelLabels())
    .catch(error => console.warn('Image alert delivery unavailable:',error.code));
  setInterval(drainImageAlerts,5000);
  drainImageAlerts();
  tick();
}
function setOnline(value) {
  const wasOnline = online;
  online = value;
  if (!online || wasOnline) return;
  const routes = additionalTargets();
  const control = primaryControl();
  const groupNames = {'1132949059':'群 2','1130863739':'群 3'};
  for (const [channelId,label] of Object.entries(channelLabels())) {
    const groups = routes.filter(route => route.channel_ids.includes(channelId))
      .map(route => groupNames[route.qq_group_number]
        ? groupNames[route.qq_group_number]
        : `QQ群 ${route.qq_group_number}`);
    if (!additionalChannelIds.has(channelId) && control.primary_enabled !== false) groups.push('群 1');
    const paused = control.paused_channels?.[channelId] === true;
    const status = paused ? '转发已暂停' : groups.length ? '已启动自动转发' : '未启用自动转发';
    console.log(`频道 ${label}：${status}${groups.length ? `（${groups.join('、')}）` : ''}；Discord 页面待扫描确认。`);
  }
}
module.exports = {start,setOnline,health,splitText,sourceTimeLabel,messageHeading,fengxunFingerprint:fengxun.fingerprint,
  routeAcceptsMessage,primaryAcceptsMessage,isAfterLiveWatermark,buildParts,processMessage,
  recoveryCandidates:manualRecovery.recoveryCandidates,queueRecovery:manualRecovery.queueRecovery,
  recoveryStatus:manualRecovery.recoveryStatus,cancelRecovery:manualRecovery.cancelRecovery,
  forwardingStatus,setForwardingPaused};
