const exchangeChannelId = '1265882617530814535';
const windowMs = 60 * 60_000;

function createSendBudget({state,now = Date.now}) {
  state.exec(`CREATE TABLE IF NOT EXISTS qq_message_budget (
    id INTEGER PRIMARY KEY, attempted_at INTEGER NOT NULL, channel_id TEXT NOT NULL);
    CREATE INDEX IF NOT EXISTS ix_qq_message_budget_time ON qq_message_budget(attempted_at);
    CREATE TABLE IF NOT EXISTS qq_message_budget_meta (key TEXT PRIMARY KEY,value TEXT NOT NULL);`);
  state.exec('BEGIN IMMEDIATE');
  try {
    if (!state.prepare("SELECT 1 FROM qq_message_budget_meta WHERE key='initialized'").get()) {
      if (state.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='forward_attempts'").get()) {
        for (const row of state.prepare(`SELECT attempted_at,channel_id FROM forward_attempts
          WHERE attempted_at>=? AND status IN ('accepted','unknown','rate_limited')`)
          .all(new Date(now()-windowMs).toISOString())) {
          const timestamp = Date.parse(row.attempted_at);
          if (Number.isFinite(timestamp)) state.prepare('INSERT INTO qq_message_budget(attempted_at,channel_id) VALUES (?,?)')
            .run(timestamp,row.channel_id || '');
        }
      }
      state.prepare("INSERT INTO qq_message_budget_meta VALUES ('initialized',?)").run(String(now()));
    }
    state.exec('COMMIT');
  } catch (error) { state.exec('ROLLBACK'); throw error; }
  function status() {
    const rows = state.prepare('SELECT attempted_at,channel_id FROM qq_message_budget WHERE attempted_at>? ORDER BY attempted_at,id')
      .all(now()-windowMs);
    const exchange = rows.filter(row => row.channel_id === exchangeChannelId);
    return {window_ms:windowMs,total:{used:rows.length,limit:200},
      exchange:{used:exchange.length,limit:100,spacing_ms:36_000},rows,exchangeRows:exchange};
  }
  function check(channelId) {
    const current = status();
    let retryAt = now();
    if (current.total.used >= 200) retryAt = Math.max(retryAt,current.rows[current.rows.length-200].attempted_at+windowMs);
    if (channelId === exchangeChannelId && current.exchangeRows.length) {
      retryAt = Math.max(retryAt,current.exchangeRows.at(-1).attempted_at+36_000);
      if (current.exchange.used >= 100) retryAt = Math.max(retryAt,current.exchangeRows[current.exchangeRows.length-100].attempted_at+windowMs);
    }
    return {allowed:retryAt<=now(),retry_at:retryAt};
  }
  function reserve(channelId = '') {
    state.exec('BEGIN IMMEDIATE');
    try {
      const result = check(channelId);
      if (result.allowed) {
        state.prepare('DELETE FROM qq_message_budget WHERE attempted_at<=?').run(now()-windowMs);
        state.prepare('INSERT INTO qq_message_budget(attempted_at,channel_id) VALUES (?,?)').run(now(),channelId);
      }
      state.exec('COMMIT');
      return result;
    } catch (error) { state.exec('ROLLBACK'); throw error; }
  }
  return {check,reserve,status:() => {
    const {rows,exchangeRows,...current} = status();
    return current;
  }};
}
module.exports = {createSendBudget,exchangeChannelId};
