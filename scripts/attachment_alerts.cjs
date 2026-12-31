const path = require('node:path');
const {DatabaseSync} = require('node:sqlite');

function createAttachmentAlerts(root,now = Date.now) {
  function withDatabase(action) {
    const db = new DatabaseSync(path.join(root,'attachment-alerts.sqlite'));
    try {
      db.exec(`PRAGMA busy_timeout=1000;
        CREATE TABLE IF NOT EXISTS attachment_alerts (
          alert_key TEXT PRIMARY KEY,channel_id TEXT,source_message_id TEXT,reason TEXT,
          terminal INTEGER,created_at INTEGER,due INTEGER,tries INTEGER DEFAULT 0,sent_at INTEGER)`);
      return action(db);
    } finally { db.close(); }
  }
  function enqueue(message,reason,terminal) {
    const {channel_id:channel,source_message_id:source} = message;
    const key = `image:${channel}:${source}:${terminal?'final':reason}`;
    try {
      withDatabase(db => db.prepare(`INSERT OR IGNORE INTO attachment_alerts
        (alert_key,channel_id,source_message_id,reason,terminal,created_at,due) VALUES (?,?,?,?,?,?,?)`)
        .run(key,channel,source,reason,Number(terminal),now(),now()));
    } catch (error) { console.error('Image alert queue unavailable:',error.code); }
  }
  let busy = false;
  async function drain(notify,labels) {
    if (busy) return;
    busy = true;
    try {
      const row = withDatabase(db => db.prepare(`SELECT * FROM attachment_alerts
        WHERE sent_at IS NULL AND due<=? AND tries<6 ORDER BY created_at,rowid LIMIT 1`).get(now()));
      if (!row) return;
      const result = row.terminal ? '已停止自动重试，请核查并仅补发缺图。' : '正在自动恢复，首次失败后最多重试 5 次。';
      const content = `【DC 图片告警】${labels[row.channel_id] || row.channel_id}，消息 ${row.source_message_id}：${row.reason}。${result}`;
      const accepted = await notify(row.alert_key,content);
      withDatabase(db => db.prepare('UPDATE attachment_alerts SET sent_at=?,tries=tries+1,due=? WHERE alert_key=?')
        .run(accepted ? now() : null,now()+30000*2**row.tries,row.alert_key));
    } finally { busy = false; }
  }
  return {enqueue,drain};
}

function countUploadFailure(state,key,index) {
  return Number(state.prepare(`INSERT INTO forward_meta(key,value) VALUES (?,'1')
    ON CONFLICT(key) DO UPDATE SET value=CAST(value AS INTEGER)+1 RETURNING value`)
    .get(`image_failures:${key}:${index}`).value);
}

module.exports = {createAttachmentAlerts,countUploadFailure};
