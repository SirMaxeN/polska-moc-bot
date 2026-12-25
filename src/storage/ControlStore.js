import { UserInputError } from '../domain/UserInputError.js';

const keepImages = 24 * 60 * 60 * 1000;

/** Clan checks made with the phone app: the target channel, uploaded screenshots and the state of each sort. */
export class ControlStore {
  constructor(db) {
    this.db = db;
    db.exec(`
      CREATE TABLE IF NOT EXISTS control_channels (guild_id TEXT PRIMARY KEY, channel_id TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS control_uploads (
        session TEXT NOT NULL, player TEXT NOT NULL, author_id TEXT NOT NULL, message_id TEXT NOT NULL, PRIMARY KEY(session, player)
      );
      CREATE TABLE IF NOT EXISTS control_images (
        session TEXT NOT NULL, player TEXT NOT NULL, image BLOB NOT NULL, added_at INTEGER NOT NULL, PRIMARY KEY(session, player)
      );
      CREATE TABLE IF NOT EXISTS control_runs (
        session TEXT PRIMARY KEY, guild_id TEXT NOT NULL, author_id TEXT NOT NULL, state TEXT NOT NULL, result TEXT NOT NULL, updated_at INTEGER NOT NULL
      );
    `);
    // The first version allowed only one screenshot per message.
    if (/UNIQUE/.test(db.prepare("SELECT sql FROM sqlite_master WHERE name='control_uploads'").get().sql)) {
      db.exec(`BEGIN IMMEDIATE;
        ALTER TABLE control_uploads RENAME TO control_uploads_old;
        CREATE TABLE control_uploads (
          session TEXT NOT NULL, player TEXT NOT NULL, author_id TEXT NOT NULL, message_id TEXT NOT NULL, PRIMARY KEY(session, player)
        );
        INSERT INTO control_uploads SELECT session,player,author_id,message_id FROM control_uploads_old;
        DROP TABLE control_uploads_old;
        COMMIT;`);
    }
    // A corrected screenshot has a higher revision than the one it replaces.
    for (const table of ['control_uploads', 'control_images']) {
      if (!db.prepare(`PRAGMA table_info(${table})`).all().some(({ name }) => name === 'revision')) {
        db.exec(`ALTER TABLE ${table} ADD COLUMN revision INTEGER NOT NULL DEFAULT 0`);
      }
    }
    db.exec('CREATE INDEX IF NOT EXISTS control_upload_messages ON control_uploads(message_id)');
  }

  channel(guildId) { return this.db.prepare('SELECT channel_id FROM control_channels WHERE guild_id=?').get(guildId)?.channel_id ?? null; }

  setChannel(guildId, channelId) {
    if (channelId === null) return this.db.prepare('DELETE FROM control_channels WHERE guild_id=?').run(guildId);
    if (!/^\d{17,20}$/.test(channelId ?? '')) throw new UserInputError('Wybierz prawidłowy kanał tekstowy.');
    this.db.prepare('INSERT INTO control_channels VALUES(?,?) ON CONFLICT(guild_id) DO UPDATE SET channel_id=excluded.channel_id').run(guildId, channelId);
  }

  /** An upload behind a message of the bot (all in one message share the author), or undefined for any other message. */
  upload(messageId) { return this.db.prepare('SELECT * FROM control_uploads WHERE message_id=?').get(messageId); }

  uploaded(session, player) { return this.db.prepare('SELECT * FROM control_uploads WHERE session=? AND player=?').get(session, player); }

  /** Keeps a screenshot until enough of them are waiting for one message; those of abandoned checks are dropped. */
  addImage({ session, player, image, revision, now }) {
    this.db.prepare('DELETE FROM control_images WHERE added_at<?').run(now - keepImages);
    this.db.prepare(`INSERT INTO control_images(session,player,image,added_at,revision) VALUES(?,?,?,?,?) ON CONFLICT(session,player)
      DO UPDATE SET image=excluded.image,revision=excluded.revision WHERE excluded.revision>revision`).run(session, player, image, now, revision);
  }

  waitingImages(session) {
    return this.db.prepare('SELECT player,image,revision FROM control_images WHERE session=? ORDER BY CAST(player AS INTEGER)').all(session);
  }

  removeImage(session, player) { this.db.prepare('DELETE FROM control_images WHERE session=? AND player=?').run(session, player); }

  removeUpload(session, player) { this.db.prepare('DELETE FROM control_uploads WHERE session=? AND player=?').run(session, player); }

  addUpload({ session, player, authorId, messageId, revision = 0 }) {
    this.db.prepare(`INSERT INTO control_uploads(session,player,author_id,message_id,revision) VALUES(?,?,?,?,?) ON CONFLICT(session,player)
      DO UPDATE SET message_id=excluded.message_id,revision=excluded.revision`).run(session, player, authorId, messageId, revision);
  }

  run(session) {
    const row = this.db.prepare('SELECT * FROM control_runs WHERE session=?').get(session);
    return row && { ...row, result: JSON.parse(row.result) };
  }

  saveRun({ session, guildId, authorId, state, result = {}, now }) {
    this.db.prepare(`INSERT INTO control_runs VALUES(?,?,?,?,?,?) ON CONFLICT(session)
      DO UPDATE SET state=excluded.state,result=excluded.result,updated_at=excluded.updated_at`)
      .run(session, guildId, authorId, state, JSON.stringify(result), now);
  }
}
