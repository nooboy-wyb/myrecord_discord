const {attachmentIdentityUrl} = require('../../discord_content_identity.cjs');
const channelId = '1332650386720559105';

function isImage(item) {
  if (!item?.source_url || item.kind === 'video') return false;
  try {
    const url = new URL(item.source_url);
    return url.protocol === 'https:' && ['cdn.discordapp.com','media.discordapp.net'].includes(url.hostname)
      && /\.(?:png|jpe?g|webp|gif)$/i.test(url.pathname);
  } catch { return false; }
}

function buildParts(heading, body, attachments, splitText) {
  const images = attachments.filter(isImage);
  const caption = /^(no text)?$/i.test(String(body || '').trim()) ? '' : String(body);
  if (!images.length && (attachments.some(item => item.kind === 'video') || !caption.replace(/https?:\/\/\S+/gi,'').trim())) return [];
  const chunks = splitText(caption,1400);
  return [
    ...(chunks.length ? chunks.map((content,index) => ({type:'text',content:index ? content : `${heading}\n${content}`}))
      : [{type:'text',content:heading}]),
    ...images.map(item => ({type:'image',sourceUrl:item.source_url,content:' '})),
  ];
}

function priorReceipts(state,group,message,splitText) {
  const text = new Set(), images = new Set();
  const rows = state.prepare(`SELECT a.part_index,a.part_type,o.message_json FROM sender_outbox o
    JOIN forward_attempts a ON a.task_key=o.task_key
    WHERE o.group_openid=? AND o.channel_id=? AND o.source_message_id=?
      AND a.status='accepted' AND a.origin='live'`).all(group,channelId,message.source_message_id);
  for (const row of rows) {
    const snapshot = JSON.parse(row.message_json);
    if (snapshot.body_raw !== message.body_raw) continue;
    if (row.part_type === 'text') text.add(row.part_index);
    else {
      const parts = buildParts('',snapshot.body_raw,JSON.parse(snapshot.attachments_json),splitText);
      const url = parts[row.part_index]?.sourceUrl;
      if (url) images.add(attachmentIdentityUrl(url));
    }
  }
  return {text,hasImage:url => images.has(attachmentIdentityUrl(url))};
}

module.exports = {channelId,isImage,buildParts,priorReceipts};
