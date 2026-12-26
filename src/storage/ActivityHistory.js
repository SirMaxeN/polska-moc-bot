export class ActivityHistory {
  constructor(db) {
    this.db = db;
    db.exec(`CREATE TABLE IF NOT EXISTS activity_history (
      guild_id TEXT NOT NULL, channel_id TEXT NOT NULL, cutoff TEXT NOT NULL, totals TEXT NOT NULL,
      PRIMARY KEY(guild_id, channel_id)
    )`);
  }

  get(guildId, channelId) {
    const saved = this.db.prepare('SELECT cutoff, totals FROM activity_history WHERE guild_id = ? AND channel_id = ?')
      .get(guildId, channelId);
    if (!saved) return null;
    return { cutoff: saved.cutoff, totals: new Map(JSON.parse(saved.totals)) };
  }

  /** Messages per person over every counted channel, as of the last /activity report. */
  totals(guildId) {
    const rows = this.db.prepare('SELECT cutoff, totals FROM activity_history WHERE guild_id = ?').all(guildId);
    const totals = new Map();
    for (const row of rows) for (const [userId, count] of JSON.parse(row.totals)) totals.set(userId, (totals.get(userId) ?? 0) + count);
    return rows.length ? { cutoff: rows.reduce((last, row) => BigInt(row.cutoff) > last ? BigInt(row.cutoff) : last, 0n), totals } : null;
  }

  save(guildId, channelId, cutoff, totals, previous) {
    const serialized = JSON.stringify([...totals]);
    if (previous === null) {
      this.db.prepare('INSERT OR IGNORE INTO activity_history VALUES (?, ?, ?, ?)').run(guildId, channelId, cutoff, serialized);
      return;
    }
    // Keep an overlapping scan from overwriting a snapshot committed by another worker.
    this.db.prepare('UPDATE activity_history SET cutoff = ?, totals = ? WHERE guild_id = ? AND channel_id = ? AND cutoff = ?')
      .run(cutoff, serialized, guildId, channelId, previous);
  }

  clear(guildId, channelId, cutoff) {
    this.db.prepare('DELETE FROM activity_history WHERE guild_id = ? AND channel_id = ? AND cutoff = ?')
      .run(guildId, channelId, cutoff);
  }
}
