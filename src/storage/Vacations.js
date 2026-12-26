import { randomInt } from 'node:crypto';

const dateFormat = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Europe/Warsaw', dateStyle: 'short' });

export class Vacations {
  constructor(db) {
    this.db = db;
    db.exec(`
      CREATE TABLE IF NOT EXISTS vacation_settings (guild_id TEXT PRIMARY KEY, role_id TEXT);
      CREATE TABLE IF NOT EXISTS vacations (
        id TEXT PRIMARY KEY, guild_id TEXT NOT NULL, user_id TEXT NOT NULL,
        starts_on TEXT NOT NULL, ends_on TEXT NOT NULL, reason TEXT NOT NULL, cancelled INTEGER NOT NULL DEFAULT 0
      );
      CREATE INDEX IF NOT EXISTS vacation_dates ON vacations(guild_id, user_id, cancelled, starts_on, ends_on);
      CREATE TABLE IF NOT EXISTS vacation_roles (
        guild_id TEXT NOT NULL, user_id TEXT NOT NULL, role_id TEXT NOT NULL,
        synced INTEGER NOT NULL DEFAULT 0, retry_after INTEGER NOT NULL DEFAULT 0,
        PRIMARY KEY(guild_id, user_id, role_id)
      );
      CREATE TABLE IF NOT EXISTS vacation_sync (id INTEGER PRIMARY KEY, lease_until INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS vacation_announcements (
        vacation_id TEXT PRIMARY KEY, channel_id TEXT NOT NULL, message_id TEXT,
        thread_created INTEGER NOT NULL DEFAULT 0, closed INTEGER NOT NULL DEFAULT 0,
        next_attempt INTEGER NOT NULL DEFAULT 0
      );
      CREATE TABLE IF NOT EXISTS vacation_expiry_checks (vacation_id TEXT PRIMARY KEY, retry_after INTEGER);
      CREATE TABLE IF NOT EXISTS vacation_banner_decks (guild_id TEXT PRIMARY KEY, remaining TEXT NOT NULL, last_banner TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS vacation_seasonal_banner_decks (
        guild_id TEXT NOT NULL, season TEXT NOT NULL, remaining TEXT NOT NULL, last_banner TEXT NOT NULL,
        PRIMARY KEY(guild_id, season)
      );
      INSERT OR IGNORE INTO vacation_seasonal_banner_decks
        SELECT guild_id, 'summer', remaining, last_banner FROM vacation_banner_decks;
      CREATE TABLE IF NOT EXISTS vacation_banner_assignments (vacation_id TEXT PRIMARY KEY, banner TEXT NOT NULL);
    `);
  }

  static today(now) { return dateFormat.format(now); }

  role(guildId) {
    return this.db.prepare('SELECT role_id FROM vacation_settings WHERE guild_id = ?').get(guildId)?.role_id;
  }

  setRole(guildId, roleId) {
    this.db.prepare('INSERT INTO vacation_settings VALUES (?, ?) ON CONFLICT(guild_id) DO UPDATE SET role_id = excluded.role_id')
      .run(guildId, roleId);
  }

  add({ id, guildId, userId, start, end, reason, channelId, banner }) {
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const result = this.insertVacation({ id, guildId, userId, start, end, reason });
      if (result === 'saved' && channelId) {
        this.db.prepare('INSERT INTO vacation_announcements(vacation_id, channel_id) VALUES (?, ?)').run(id, channelId);
        if (banner) this.db.prepare('INSERT INTO vacation_banner_assignments VALUES (?, ?)').run(id, banner);
      }
      this.db.exec('COMMIT');
      return result;
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    }
  }

  insertVacation({ id, guildId, userId, start, end, reason }) {
    if (this.db.prepare(`INSERT OR IGNORE INTO vacations(id, guild_id, user_id, starts_on, ends_on, reason)
      SELECT ?, ?, ?, ?, ?, ? WHERE
        EXISTS (SELECT 1 FROM vacation_settings WHERE guild_id = ? AND role_id IS NOT NULL)
        AND NOT EXISTS (SELECT 1 FROM vacations WHERE guild_id = ? AND user_id = ?
          AND cancelled = 0 AND starts_on <= ? AND ends_on >= ?)`)
      .run(id, guildId, userId, start, end, reason, guildId, guildId, userId, end, start).changes) return 'saved';
    return this.db.prepare('SELECT 1 FROM vacations WHERE id = ? AND guild_id = ? AND user_id = ?')
      .get(id, guildId, userId) ? 'duplicate' : 'conflict';
  }

  list(guildId, today, offset, userId = null) {
    return this.db.prepare(`SELECT * FROM vacations WHERE guild_id = ? AND cancelled = 0 AND ends_on >= ?
      AND (? IS NULL OR user_id = ?) ORDER BY starts_on, id LIMIT 6 OFFSET ?`).all(guildId, today, userId, userId, offset);
  }

  /** Members whose vacation covers the given day. */
  away(guildId, day) {
    return this.db.prepare('SELECT DISTINCT user_id FROM vacations WHERE guild_id = ? AND cancelled = 0 AND starts_on <= ? AND ends_on >= ?')
      .all(guildId, day, day).map(row => row.user_id);
  }

  cancelPlanned(guildId, userId, today) {
    return this.db.prepare(`UPDATE vacations SET cancelled = 1 WHERE guild_id = ? AND user_id = ?
      AND cancelled = 0 AND starts_on > ?`).run(guildId, userId, today).changes;
  }

  cancelOne(guildId, id, today, userId = null) {
    return this.db.prepare(`UPDATE vacations SET cancelled = 1 WHERE guild_id = ? AND id = ? AND cancelled = 0 AND ends_on >= ?
      AND (? IS NULL OR user_id = ?) RETURNING user_id, starts_on`).get(guildId, id, today, userId, userId);
  }

  announcementIds(today, now) {
    return this.db.prepare(`SELECT a.vacation_id FROM vacation_announcements a LEFT JOIN vacations v ON v.id = a.vacation_id
      WHERE a.closed = 0 AND a.next_attempt <= ? AND (v.id IS NULL OR a.thread_created = 0 OR v.cancelled = 1 OR v.ends_on < ?)
      ORDER BY a.next_attempt, a.vacation_id LIMIT 10`).all(now, today).map(row => row.vacation_id);
  }

  claimAnnouncement(id, now) {
    const claimed = this.db.prepare(`UPDATE vacation_announcements SET next_attempt = ?
      WHERE vacation_id = ? AND closed = 0 AND next_attempt <= ? RETURNING *`)
      .get(now + 60000, id, now);
    if (!claimed) return null;
    return { ...this.db.prepare('SELECT * FROM vacations WHERE id = ?').get(id), ...claimed };
  }

  saveAnnouncementMessage(id, messageId) {
    this.db.prepare('UPDATE vacation_announcements SET message_id = ? WHERE vacation_id = ?').run(messageId, id);
  }

  saveAnnouncementThread(id) {
    this.db.prepare('UPDATE vacation_announcements SET thread_created = 1, next_attempt = 0 WHERE vacation_id = ?').run(id);
  }

  closeAnnouncement(id) {
    this.db.prepare('UPDATE vacation_announcements SET closed = 1 WHERE vacation_id = ?').run(id);
    this.db.prepare('DELETE FROM vacation_banner_assignments WHERE vacation_id = ?').run(id);
    this.db.prepare(`DELETE FROM vacation_announcements WHERE vacation_id = ? AND closed = 1
      AND NOT EXISTS (SELECT 1 FROM vacations WHERE id = ?)`).run(id, id);
  }

  reserveBanner(guildId, id, season, banners) {
    this.db.exec('BEGIN IMMEDIATE');
    try {
      let banner = this.db.prepare('SELECT banner FROM vacation_banner_assignments WHERE vacation_id = ?').get(id)?.banner;
      if (!banner) {
        const deck = this.db.prepare('SELECT remaining, last_banner FROM vacation_seasonal_banner_decks WHERE guild_id = ? AND season = ?')
          .get(guildId, season);
        const queue = deck ? JSON.parse(deck.remaining).filter(name => banners.includes(name)) : [];
        if (!queue.length) {
          queue.push(...banners);
          for (let index = queue.length - 1; index > 0; index--) {
            const other = randomInt(index + 1);
            [queue[index], queue[other]] = [queue[other], queue[index]];
          }
          if (queue[0] === deck?.last_banner && queue.length > 1) {
            const other = randomInt(1, queue.length);
            [queue[0], queue[other]] = [queue[other], queue[0]];
          }
        }
        banner = queue.shift();
        this.db.prepare(`INSERT INTO vacation_seasonal_banner_decks VALUES (?, ?, ?, ?)
          ON CONFLICT(guild_id, season) DO UPDATE SET remaining = excluded.remaining, last_banner = excluded.last_banner`)
          .run(guildId, season, JSON.stringify(queue), banner);
        this.db.prepare('INSERT INTO vacation_banner_assignments VALUES (?, ?)').run(id, banner);
      }
      this.db.exec('COMMIT');
      return banner;
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    }
  }

  expiredForMembershipCheck(today, now) {
    return this.db.prepare(`SELECT v.id, v.guild_id, v.user_id FROM vacations v
      WHERE v.ends_on < ? AND NOT EXISTS (
        SELECT 1 FROM vacation_expiry_checks c WHERE c.vacation_id = v.id AND (c.retry_after IS NULL OR c.retry_after > ?)
      ) ORDER BY v.ends_on, v.id LIMIT 10`).all(today, now);
  }

  recordExpiryCheck(id, retryAfter = null) {
    this.db.prepare(`INSERT INTO vacation_expiry_checks VALUES (?, ?)
      ON CONFLICT(vacation_id) DO UPDATE SET retry_after = excluded.retry_after`).run(id, retryAfter);
  }

  removeExpired(id, today) {
    this.db.exec('BEGIN IMMEDIATE');
    try {
      if (this.db.prepare('DELETE FROM vacations WHERE id = ? AND ends_on < ?').run(id, today).changes) {
        this.db.prepare('DELETE FROM vacation_expiry_checks WHERE vacation_id = ?').run(id);
        this.db.prepare('DELETE FROM vacation_announcements WHERE vacation_id = ? AND closed = 1').run(id);
      }
      this.db.exec('COMMIT');
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    }
  }

  claim(now) {
    return this.db.prepare(`INSERT INTO vacation_sync VALUES (1, ?) ON CONFLICT(id) DO UPDATE
      SET lease_until = excluded.lease_until WHERE lease_until <= ? RETURNING lease_until`).get(now + 300000, now)?.lease_until;
  }

  release(lease) { this.db.prepare('DELETE FROM vacation_sync WHERE id = 1 AND lease_until = ?').run(lease); }

  roleChanges(today, now, target = null) {
    return this.db.prepare(`WITH desired AS (
      SELECT DISTINCT v.guild_id, v.user_id, s.role_id FROM vacations v JOIN vacation_settings s USING (guild_id)
      WHERE v.cancelled = 0 AND v.starts_on <= ? AND v.ends_on >= ? AND s.role_id IS NOT NULL
    ), changes AS (
    SELECT r.guild_id, r.user_id, r.role_id, 0 AS grant FROM vacation_roles r
      WHERE r.retry_after <= ? AND NOT EXISTS
        (SELECT 1 FROM desired d WHERE (d.guild_id, d.user_id, d.role_id) = (r.guild_id, r.user_id, r.role_id))
    UNION ALL
    SELECT d.guild_id, d.user_id, d.role_id, 1 FROM desired d
      WHERE NOT EXISTS (SELECT 1 FROM vacation_roles r WHERE (r.guild_id, r.user_id, r.role_id) =
        (d.guild_id, d.user_id, d.role_id) AND (r.synced = 1 OR r.retry_after > ?))
    )
    SELECT * FROM changes WHERE (? IS NULL OR (guild_id = ? AND user_id = ?))
    ORDER BY grant, guild_id, user_id, role_id LIMIT 10`)
      .all(today, today, now, now, target?.guildId ?? null, target?.guildId ?? null, target?.userId ?? null);
  }

  track(guildId, userId, roleId) {
    this.db.prepare('INSERT OR IGNORE INTO vacation_roles(guild_id, user_id, role_id) VALUES (?, ?, ?)').run(guildId, userId, roleId);
  }

  applied(guildId, userId, roleId) {
    this.db.prepare('UPDATE vacation_roles SET synced = 1, retry_after = 0 WHERE guild_id = ? AND user_id = ? AND role_id = ?')
      .run(guildId, userId, roleId);
  }

  retry(guildId, userId, roleId, at) {
    this.db.prepare('UPDATE vacation_roles SET retry_after = ? WHERE guild_id = ? AND user_id = ? AND role_id = ?')
      .run(at, guildId, userId, roleId);
  }

  removed(guildId, userId, roleId) {
    this.db.prepare('DELETE FROM vacation_roles WHERE guild_id = ? AND user_id = ? AND role_id = ?').run(guildId, userId, roleId);
  }
}
