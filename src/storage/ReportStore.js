const tracked = ['skill_tickets', 'mount_keys', 'mounts', 'hammers', 'pets'];
const keepMs = 35 * 86400000;

/** What the reports need beyond the current numbers: changes made by updates, finished weeks, and notes of management. */
export class ReportStore {
  constructor(db) {
    this.db = db;
    db.exec(`CREATE TABLE IF NOT EXISTS resource_changes (guild_id TEXT NOT NULL, user_id TEXT NOT NULL, field TEXT NOT NULL,
        old_value INTEGER NOT NULL, new_value INTEGER NOT NULL, since TEXT NOT NULL, changed_at TEXT NOT NULL);
      CREATE INDEX IF NOT EXISTS resource_changes_time ON resource_changes(guild_id, changed_at);
      CREATE TABLE IF NOT EXISTS week_history (guild_id TEXT NOT NULL, cycle TEXT NOT NULL, payload TEXT NOT NULL, PRIMARY KEY(guild_id, cycle));
      CREATE TABLE IF NOT EXISTS player_flags (guild_id TEXT NOT NULL, user_id TEXT NOT NULL, name TEXT NOT NULL, reason TEXT NOT NULL, note TEXT NOT NULL,
        author TEXT NOT NULL, author_name TEXT NOT NULL, flagged_at TEXT NOT NULL, PRIMARY KEY(guild_id, user_id));
      CREATE TABLE IF NOT EXISTS cleared_signals (guild_id TEXT NOT NULL, signal TEXT NOT NULL, cleared_at TEXT NOT NULL, PRIMARY KEY(guild_id, signal));`);
  }

  /** Called inside the saving transaction with the row before and after. */
  recordChanges(guildId, userId, before, after, at) {
    if (!before?.updated_at) return;
    const insert = this.db.prepare('INSERT INTO resource_changes VALUES(?,?,?,?,?,?,?)');
    for (const field of tracked) if (before[field] !== after[field]) insert.run(guildId, userId, field, before[field], after[field], before.updated_at, at);
    this.db.prepare('DELETE FROM resource_changes WHERE guild_id=? AND changed_at<?').run(guildId, new Date(Date.parse(at) - keepMs).toISOString());
  }

  changes(guildId, since) {
    return this.db.prepare('SELECT c.*,p.name FROM resource_changes c LEFT JOIN players p ON p.guild_id=c.guild_id AND p.user_id=c.user_id WHERE c.guild_id=? AND c.changed_at>=? ORDER BY c.changed_at DESC').all(guildId, since);
  }

  saveWeek(guildId, cycle, summary) {
    this.db.prepare('INSERT OR IGNORE INTO week_history VALUES(?,?,?)').run(guildId, cycle, JSON.stringify(summary));
  }

  /** Finished weeks, oldest first. */
  weeks(guildId, count) {
    return this.db.prepare('SELECT cycle,payload FROM week_history WHERE guild_id=? ORDER BY cycle DESC LIMIT ?').all(guildId, count)
      .reverse().map(row => ({ cycle: row.cycle, ...JSON.parse(row.payload) }));
  }

  flags(guildId) { return this.db.prepare('SELECT user_id,name,reason,note,author_name,flagged_at FROM player_flags WHERE guild_id=? ORDER BY flagged_at DESC').all(guildId); }
  flag(guildId, userId, { name, reason, note, author, authorName, at }) {
    this.db.prepare(`INSERT INTO player_flags VALUES(?,?,?,?,?,?,?,?) ON CONFLICT(guild_id,user_id) DO UPDATE SET name=excluded.name,reason=excluded.reason,note=excluded.note,
      author=excluded.author,author_name=excluded.author_name,flagged_at=excluded.flagged_at`).run(guildId, userId, name, reason, note, author, authorName, at);
  }
  unflag(guildId, userId) { this.db.prepare('DELETE FROM player_flags WHERE guild_id=? AND user_id=?').run(guildId, userId); }

  cleared(guildId) { return this.db.prepare('SELECT signal FROM cleared_signals WHERE guild_id=?').all(guildId).map(row => row.signal); }
  setCleared(guildId, signal, cleared, at) {
    if (!cleared) return this.db.prepare('DELETE FROM cleared_signals WHERE guild_id=? AND signal=?').run(guildId, signal);
    this.db.prepare('INSERT OR REPLACE INTO cleared_signals VALUES(?,?,?)').run(guildId, signal, at);
    this.db.prepare('DELETE FROM cleared_signals WHERE guild_id=? AND cleared_at<?').run(guildId, new Date(Date.parse(at) - keepMs).toISOString());
  }
}
