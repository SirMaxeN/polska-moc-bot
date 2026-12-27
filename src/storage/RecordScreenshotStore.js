import { ControlStore } from './ControlStore.js';

const claimTime = 120000;
const keptEquipment = 5;

/** The state of every screenshot the bot recognised, learned names and a lock for running sorts. */
export class RecordScreenshotStore {
  constructor(db) {
    this.db = db;
    this.control = new ControlStore(db);
    db.exec(`
      CREATE TABLE IF NOT EXISTS record_sorts (channel_id TEXT PRIMARY KEY, lease_until INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS record_screenshots (
        attachment_id TEXT PRIMARY KEY, channel_id TEXT NOT NULL, message_id TEXT NOT NULL, name TEXT NOT NULL,
        state TEXT NOT NULL DEFAULT 'new', claimed_until INTEGER NOT NULL DEFAULT 0, suggestion TEXT, prompt_id TEXT
      );
      CREATE INDEX IF NOT EXISTS record_screenshot_messages ON record_screenshots(channel_id, message_id);
      CREATE TABLE IF NOT EXISTS record_aliases (
        channel_id TEXT NOT NULL, name TEXT NOT NULL, thread_id TEXT NOT NULL, PRIMARY KEY(channel_id, name)
      );
      CREATE TABLE IF NOT EXISTS record_equipment (
        attachment_id TEXT PRIMARY KEY, thread_id TEXT, taken_at INTEGER NOT NULL, name TEXT NOT NULL, data TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS record_equipment_threads ON record_equipment(thread_id, taken_at);
    `);
  }

  /** Only one sort may run in a channel at a time, also across hosting workers. */
  lease(channelId, until, now = Date.now()) {
    return this.db.prepare(`INSERT INTO record_sorts VALUES(?,?) ON CONFLICT(channel_id)
      DO UPDATE SET lease_until=excluded.lease_until WHERE lease_until<=?`).run(channelId, until, now).changes === 1;
  }

  isSorting(channelId, now = Date.now()) {
    return !!this.db.prepare('SELECT 1 FROM record_sorts WHERE channel_id=? AND lease_until>?').get(channelId, now);
  }

  extend(channelId, until) { this.db.prepare('UPDATE record_sorts SET lease_until=? WHERE channel_id=?').run(until, channelId); }

  add({ attachmentId, channelId, messageId, name }) {
    this.db.prepare('INSERT OR IGNORE INTO record_screenshots(attachment_id,channel_id,message_id,name) VALUES(?,?,?,?)')
      .run(attachmentId, channelId, messageId, name);
    return this.get(attachmentId);
  }

  get(attachmentId) { return this.db.prepare('SELECT * FROM record_screenshots WHERE attachment_id=?').get(attachmentId); }

  forMessage(channelId, messageId) {
    return this.db.prepare('SELECT * FROM record_screenshots WHERE channel_id=? AND message_id=?').all(channelId, messageId);
  }

  /** What a screenshot shows; it belongs to a record once `threadId` is known. */
  rememberEquipment({ attachmentId, takenAt, name, equipment, threadId = null }) {
    this.db.prepare('INSERT OR REPLACE INTO record_equipment VALUES(?,?,?,?,?)').run(attachmentId, threadId, takenAt, name, JSON.stringify(equipment));
  }

  equipment(attachmentId) { return this.parseEquipment(this.db.prepare('SELECT * FROM record_equipment WHERE attachment_id=?').get(attachmentId)); }

  /** Earlier readings of a record, newest first. */
  previousEquipment(threadId, takenAt) {
    return this.db.prepare('SELECT * FROM record_equipment WHERE thread_id=? AND taken_at<? ORDER BY taken_at DESC').all(threadId, takenAt)
      .map(row => this.parseEquipment(row));
  }

  parseEquipment(row) { return row && { attachmentId: row.attachment_id, takenAt: row.taken_at, name: row.name, equipment: JSON.parse(row.data) }; }

  assignEquipment(attachmentId, threadId) {
    this.db.prepare('UPDATE record_equipment SET thread_id=? WHERE attachment_id=?').run(threadId, attachmentId);
    this.db.prepare(`DELETE FROM record_equipment WHERE thread_id=? AND attachment_id NOT IN
      (SELECT attachment_id FROM record_equipment WHERE thread_id=? ORDER BY taken_at DESC LIMIT ${keptEquipment})`).run(threadId, threadId);
  }

  /** Prevents two clicks, or a click and a sort, from filing the same screenshot twice. */
  claim(attachmentId, now = Date.now()) {
    return this.db.prepare("UPDATE record_screenshots SET claimed_until=? WHERE attachment_id=? AND state IN ('new','asked') AND claimed_until<=?")
      .run(now + claimTime, attachmentId, now).changes === 1;
  }

  release(attachmentId) { this.db.prepare('UPDATE record_screenshots SET claimed_until=0 WHERE attachment_id=?').run(attachmentId); }

  asked(attachmentId, promptId, suggestion) {
    this.db.prepare("UPDATE record_screenshots SET state='asked',claimed_until=0,prompt_id=?,suggestion=? WHERE attachment_id=?")
      .run(promptId, suggestion ?? null, attachmentId);
  }

  /** The question was deleted, so it can be asked again. */
  reopen(attachmentId) { this.db.prepare("UPDATE record_screenshots SET state='new',claimed_until=0 WHERE attachment_id=? AND state='asked'").run(attachmentId); }

  finish(attachmentId, state) { this.db.prepare('UPDATE record_screenshots SET state=?,claimed_until=0 WHERE attachment_id=?').run(state, attachmentId); }

  alias(channelId, name) {
    return this.db.prepare('SELECT thread_id FROM record_aliases WHERE channel_id=? AND name=?').get(channelId, name)?.thread_id;
  }

  learn(channelId, name, threadId) {
    this.db.prepare('INSERT INTO record_aliases VALUES(?,?,?) ON CONFLICT(channel_id,name) DO UPDATE SET thread_id=excluded.thread_id')
      .run(channelId, name, threadId);
  }

  /** Open questions, and screenshots that wait for an answer or were deliberately left, stay in the channel. */
  isPending(channelId, message) {
    return !!this.db.prepare(`SELECT 1 FROM record_screenshots WHERE channel_id=?
      AND ((message_id=? AND state!='filed') OR (prompt_id=? AND state='asked'))`).get(channelId, message.id, message.id);
  }

  /** Reporting a player must not move pictures that nobody has sorted yet. */
  isUnsorted(channelId, message) {
    return this.isPending(channelId, message)
      || (!!message.attachments?.some(({ content_type }) => content_type?.startsWith('image/')) && !this.forMessage(channelId, message.id).length);
  }
}
