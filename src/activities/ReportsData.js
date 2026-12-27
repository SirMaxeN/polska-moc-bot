import { createHash } from 'node:crypto';
import { UserInputError } from '../domain/UserInputError.js';
import { noEdits, packFights, solveWar, warOutcome } from '../domain/WarEdits.js';
import { ActivityError } from '../http/ActivityError.js';
import { ParticipationReminders } from '../discord/ParticipationReminders.js';
import { listImages, palette } from '../discord/ListImage.js';
import { reportPng } from '../discord/ReportImages.js';
import { WarReport } from '../discord/WarReport.js';

const resources = ['skill_tickets', 'mount_keys', 'mounts', 'hammers', 'pets', 'skill_cost_x5', 'mount_cost', 'green_vials', 'gems'];
const changeDays = 14, dayMs = 86400000;
const text = (value, max) => typeof value === 'string' ? value.replace(/[\u0000-\u0009\u000b-\u001f\u007f]/g, ' ').trim().slice(0, max) : '';
const requestId = value => {
  if (typeof value !== 'string' || !/^[\w-]{8,22}$/.test(value)) throw new ActivityError(400, 'bad-request');
  return value;
};

/**
 * Server side of the activity "Raporty". Everybody in the clan reads the reports; drafts, previews, suspicious changes,
 * marked players and publishing are for management, checked with Discord on every request.
 */
export class ReportsData {
  static reasons = ['Utrata zasobów', 'Podejrzane dane', 'Brak aktywności', 'Inne'];
  bodyLimit = 131072;
  outcomes = new Map();
  versions = new Map();

  constructor(database, { directory, participation, mobile, membership = async () => 'member', clock = () => new Date() }) {
    Object.assign(this, { database, directory, participation, mobile, membership, clock, lists: mobile.warLists, rankings: mobile.clanRankings });
  }

  async handle(method, route, session, body, manager) {
    // Asked every few seconds by every open page, so it needs no answer from Discord. A hash tells nothing about the data.
    if (method === 'GET' && route === 'version.json') return { version: this.version(session.guildId) };
    const [membership, staff] = await Promise.all([this.membership(session.guildId, session.userId).catch(() => 'unknown'), manager()]);
    if (membership === 'gone') throw new ActivityError(403, 'not-a-member');
    if (method === 'GET') {
      if (route === 'data') return this.overview(session, staff);
      if (route === 'weeks') return { weeks: this.sundays(session.guildId) };
      if (route.startsWith('war/')) return this.war(session.guildId, route.slice(4), staff);
      if (route === 'channels') { this.require(staff); return this.channels(session.guildId); }
      return null;
    }
    const action = { 'war/publish': this.publishWar, flag: this.flag, unflag: this.unflag, clear: this.clear, send: this.send }[route];
    if (!action) return null;
    this.require(staff);
    if (!body || typeof body !== 'object') throw new ActivityError(400, 'bad-request');
    return action.call(this, session, body);
  }

  require(staff) { if (!staff) throw new ActivityError(403, 'not-allowed'); }

  /** Changes with everything the reports take from the database; one answer serves all open pages for two seconds. */
  version(guildId, fresh = false) {
    const now = this.clock(), known = this.versions.get(guildId);
    if (!fresh && known && now - known.at >= 0 && now - known.at < 2000) return known.version;
    const { database } = this, { calendar, reportStore, vacations } = database, cycle = calendar.cycle(now);
    const parts = [cycle.id, [1, 2, 3, 4, 5, 6].find(day => calendar.status(cycle, day, now) === 'current') ?? 0, database.snapshot(guildId, now), database.clanTech(guildId)?.observed_at,
      this.rankings.overview(guildId), this.warRows(guildId, true).map(({ id, row, official }) => [id, row.request_id, official?.request_id]),
      reportStore.flags(guildId), reportStore.cleared(guildId), vacations.away(guildId, calendar.dateKey(now))];
    const version = createHash('sha256').update(JSON.stringify(parts)).digest('base64url').slice(0, 22);
    this.versions.set(guildId, { at: now, version });
    return version;
  }

  async overview(session, staff) {
    const { guildId, name } = session, now = this.clock(), { database } = this, { calendar } = database;
    // Taken before the numbers: a change in between only makes the page ask once more.
    const version = this.version(guildId, true), { tech, players } = database.snapshot(guildId, now);
    // The numbers stay readable when Discord does not answer; only names, roles and ascensions are then missing.
    const [members, ascensions, enrollment] = await Promise.all([this.participation.members(guildId).catch(() => null),
      this.participation.ascensions(guildId).catch(() => null), this.participation.enrollment(guildId, players).catch(() => null)]);
    const cycle = calendar.cycle(now), dayStart = calendar.boundary(now.toISOString().slice(0, 10)).toISOString();
    const missing = enrollment ? this.participation.attendance(enrollment, players, now).missing.map(member => ParticipationReminders.plainName(member)) : [];
    const clanTech = database.clanTech(guildId);
    return {
      version, name, manager: staff, now: now.toISOString(), today: [1, 2, 3, 4, 5, 6].find(day => calendar.status(cycle, day, now) === 'current') ?? 0,
      week: { from: cycle.tuesday, to: calendar.shift(cycle.monday, 6) }, tech, members: enrollment?.total ?? null, missing, ascensionsKnown: ascensions !== null,
      players: players.map(player => ({ id: player.user_id, name: player.name, updatedAt: player.updated_at, fresh: player.updated_at >= dayStart,
        ascension: ascensions?.get(player.user_id) ?? [], ...Object.fromEntries(resources.map(field => [field, player[field] ?? null])) })),
      weeks: database.reportStore.weeks(guildId, 7), ranking: this.rankings.overview(guildId), wars: this.warIndex(guildId, staff),
      clanTech: clanTech && { at: clanTech.observed_at, nodes: clanTech.nodes.map(node => ({ name: node.name || node.text.slice(0, 40), level: node.level, max: node.max, percent: node.percent, maxed: node.maxed })) },
      chat: this.chat(guildId, members), ...(staff ? { staff: this.staff(guildId, now) } : {}),
    };
  }

  /** Counted by the /activity report; opening the page never reads the history of the channels. */
  chat(guildId, members) {
    const saved = this.database.activityHistory.totals(guildId);
    if (!saved || !members) return null;
    return { at: new Date(Number((saved.cutoff >> 22n) + 1420070400000n)).toISOString(),
      rows: members.filter(member => !member.user.bot).map(member => ({ id: member.user.id, name: ParticipationReminders.plainName(member), count: saved.totals.get(member.user.id) ?? 0 })) };
  }

  staff(guildId, now) {
    const { reportStore, vacations, calendar } = this.database;
    return { flags: reportStore.flags(guildId).map(flag => ({ id: flag.user_id, name: flag.name, reason: flag.reason, note: flag.note, by: flag.author_name, at: flag.flagged_at })),
      cleared: reportStore.cleared(guildId), away: vacations.away(guildId, calendar.dateKey(now)), reasons: ReportsData.reasons,
      changes: reportStore.changes(guildId, new Date(now - changeDays * dayMs).toISOString())
        .map(change => ({ id: change.user_id, name: change.name, field: change.field, from: change.old_value, to: change.new_value, since: change.since, at: change.changed_at })) };
  }

  warRows(guildId, staff) {
    const preview = this.lists.preview(guildId), draft = staff ? this.lists.draft(guildId) : null, official = this.lists.official(guildId);
    return [...(draft || official ? [{ id: 'now', row: draft ?? official, official }] : []), ...(preview ? [{ id: 'preview', row: preview }] : []),
      ...this.lists.archive(guildId).map(row => ({ id: row.war_day, row }))];
  }

  warIndex(guildId, staff) {
    return this.warRows(guildId, staff).map(({ id, row, official }) => {
      const { own_clan: own, enemy_clan: foe } = JSON.parse(row.payload);
      return { id, version: id === 'now' && staff ? `${row.request_id}:${official?.request_id ?? ''}` : row.request_id, day: id === 'preview' ? null : row.war_day, own: own ?? null, foe: foe ?? null, published: id === 'now' ? !!official : id !== 'preview' };
    });
  }

  /** One war with every fight. Raw player profiles stay on the server. */
  war(guildId, id, staff) {
    const entry = this.warRows(guildId, staff).find(item => item.id === id);
    if (!entry) throw new ActivityError(404, 'not-found');
    const { row, official } = entry, preview = id === 'preview';
    const payload = this.lists.withBrawl(row, this.lists.estimates(guildId, preview));
    const published = official ? JSON.parse(official.payload) : null;
    const ranged = new Map();
    for (const item of payload.plan.assignments) for (const fight of item.matchups ?? []) if (typeof fight.ranged === 'boolean') ranged.set(fight.name, fight.ranged);
    const enemies = payload.enemies.map(enemy => ({ name: enemy.name, power: enemy.power, ranged: ranged.get(enemy.name) ?? null }));
    const edits = published?.edits ?? payload.edits ?? noEdits();
    return { id, preview, day: preview ? null : row.war_day, at: payload.observed_at ?? row.created_at, own: payload.own_clan ?? null, foe: payload.enemy_clan ?? null,
      base: row.request_id, published: official ? { id: official.request_id, at: official.created_at, current: published.request_id === payload.request_id } : null,
      own_bonus: payload.own_bonus, enemy_bonus: payload.enemy_bonus, realTech: !preview || payload.real_tech === true, simulated: payload.plan.type === 'simulation',
      complete: [payload.plan.completeOurs ?? 0, payload.plan.completeEnemies ?? 0], brawl: payload.plan.brawl ? [payload.plan.brawl.nearest, payload.plan.brawl.focus] : null,
      ours: payload.ours.map(player => ({ name: player.name, power: player.power })), enemies, fights: packFights(payload.plan, enemies),
      edits: ReportsData.fitting(payload, edits), hint: ReportsData.hint(payload.simulation?.tech_hint) };
  }

  /** Published Sundays, oldest first. A published list never changes, so each is worked out once. */
  sundays(guildId) {
    return this.warRows(guildId, false).filter(({ id }) => id !== 'preview').reverse().map(({ id, row }) => {
      if (!this.outcomes.has(row.request_id)) {
        const war = JSON.parse(row.payload);
        this.outcomes.set(row.request_id, { good: warOutcome(solveWar(war, war.edits)).good, of: Math.min(45, war.enemies.length) });
      }
      return { id, day: row.war_day, ...this.outcomes.get(row.request_id) };
    });
  }

  /** A new scan keeps the manual choices about everybody who is still on the lists. */
  static fitting(war, edits) {
    const ours = new Set(war.ours.map(player => player.name)), enemies = new Set(war.enemies.map(enemy => enemy.name));
    return { pins: edits.pins.filter(([player, rival]) => ours.has(player) && enemies.has(rival)), out: edits.out.filter(name => ours.has(name)), skip: edits.skip.filter(name => enemies.has(name)) };
  }

  static hint(hint) {
    if (!Array.isArray(hint?.enemies)) return [];
    const levels = value => Number.isInteger(value) && value > 0 && value <= 1000 ? value : null;
    return hint.enemies.slice(0, 10).map(enemy => ({ name: text(enemy?.name, 60), damage: levels(enemy?.damage), health: levels(enemy?.health), both: levels(enemy?.both) }));
  }

  async publishWar({ guildId, userId }, body) {
    const note = text(body.intro, 500);
    let result;
    try { result = this.lists.publish(guildId, userId, { base: body.base, published: body.published ?? null, edits: body.edits }); }
    catch (error) { throw new UserInputError(error.message); }
    // Sending to the channel and pinging everybody are separate choices; a ping needs the message.
    const ping = body.ping === true, wanted = ping || body.post === true;
    const posted = wanted && !!await this.mobile.announcer?.send(guildId, result.war_day, result.updated ? result.request_id : null, this.mobile.listMessages(guildId), { quiet: !ping, same: result.same, intro: note });
    return { war: this.war(guildId, 'now', true), posted, notified: ping && posted, channel: !!this.database.reminderChannel(guildId) };
  }

  /** Discord members by id; people known only from the game (war lists, ranking) as "gra:<name>". */
  async flag(session, { id, name, reason, note }) {
    const known = /^\d{17,20}$/.test(id ?? '') || (typeof id === 'string' && /^gra:.{1,80}$/u.test(id));
    if (!known || !text(name, 80) || !ReportsData.reasons.includes(reason)) throw new ActivityError(400, 'bad-request');
    this.database.reportStore.flag(session.guildId, id, { name: text(name, 80), reason, note: text(note, 200), author: session.userId, authorName: session.name, at: this.clock().toISOString() });
    return { staff: this.staff(session.guildId, this.clock()) };
  }

  unflag({ guildId }, { id }) {
    if (typeof id !== 'string') throw new ActivityError(400, 'bad-request');
    this.database.reportStore.unflag(guildId, id);
    return { staff: this.staff(guildId, this.clock()) };
  }

  clear({ guildId }, { signal, cleared }) {
    if (!text(signal, 200) || typeof cleared !== 'boolean') throw new ActivityError(400, 'bad-request');
    this.database.reportStore.setCleared(guildId, text(signal, 200), cleared, this.clock().toISOString());
    return { staff: this.staff(guildId, this.clock()) };
  }

  async channels(guildId) {
    const [channels, visible] = await Promise.all([this.directory.channels(guildId), this.directory.visible(guildId, this.database.participationRoles(guildId))]);
    return { channels: channels.map(channel => ({ id: channel.id, name: channel.name, group: channel.group, canPost: channel.canPost, clan: visible.has(channel.id) })) };
  }

  /** Sends the rows as pictures of the table, or as text where the bot may not attach files. Nothing in them can mention anybody. */
  async send({ guildId }, body) {
    const nonce = requestId(body.requestId), title = text(body.title, 100), intro = text(body.intro, 500), note = text(body.note, 300);
    const cells = (list, max) => Array.isArray(list) && list.length > 0 && list.length <= 12 && list.every(cell => typeof cell === 'string' && cell.length <= max);
    const columns = Array.isArray(body.columns) && body.columns.length <= 12 && body.columns.every(column => typeof column?.label === 'string' && column.label.length <= 60)
      ? body.columns.map(({ label, color, sort }) => ({ label, color: Object.hasOwn(palette, color ?? '') ? color : null, sort: sort === 1 || sort === -1 ? sort : 0 })) : [];
    if (!title || !columns.length || !Array.isArray(body.rows) || !body.rows.length || body.rows.length > 200 || !body.rows.every(row => cells(row, 200) && row.length === columns.length)) {
      throw new UserInputError('Nie ma czego wysłać. Zaznacz od 1 do 200 pozycji.');
    }
    const channel = (await this.directory.channels(guildId)).find(item => item.id === body.channelId);
    if (!channel?.canPost) throw new UserInputError('Bot nie może pisać na tym kanale. Wybierz inny.');
    const percent = value => Number.isInteger(value) && value >= 0 && value <= 100;
    const shades = Array.isArray(body.shades) && body.shades.length === body.rows.length && body.shades.every(row => Array.isArray(row) && row.length === columns.length && row.every(percent)) ? body.shades : null;
    const foot = cells(body.foot, 60) && body.foot.length === columns.length ? body.foot : null;
    const plain = () => ReportsData.messages(title, intro, note, columns, body.rows);
    let messages = await ReportsData.pictures(title, intro, listImages({ title, note, columns, rows: body.rows, shades, foot })) ?? plain();
    for (let part = 0; part < messages.length; part++) {
      let response = await this.directory.post(channel.id, messages[part], `${nonce}-${part}`);
      // Without the right to attach files the same list goes out as text.
      if (part === 0 && messages[0].files && [400, 403, 413].includes(response.status)) {
        messages = plain();
        response = await this.directory.post(channel.id, messages[0], `${nonce}-t`);
      }
      if (!response.ok) throw new UserInputError(part ? `Wysłano ${part} z ${messages.length} części. Discord nie przyjął reszty.` : 'Discord nie przyjął wiadomości. Sprawdź uprawnienia bota na tym kanale.');
    }
    return { channel: channel.name };
  }

  static async pictures(title, intro, images) {
    const messages = [];
    for (const [index, svg] of images.entries()) {
      const file = await reportPng(`lista-${index + 1}.png`, svg);
      if (!file) return null;
      messages.push({ content: index ? '' : `${intro ? `${intro}\n` : ''}**${WarReport.clean(title)}**`, allowed_mentions: { parse: [] }, files: [file] });
    }
    return messages;
  }

  static messages(title, intro, note, columns, rows) {
    // The sorted column leads, the rest is small print below the name.
    const lead = Math.max(1, columns.findIndex((column, i) => i && column.sort));
    const cell = (row, i) => `${WarReport.clean(columns[i].label)}: ${WarReport.clean(row[i])}`;
    const lines = rows.map((row, index) => {
      const rest = columns.map((_, i) => i).filter(i => i && i !== lead).map(i => cell(row, i)).join(' · ');
      return `**${index + 1}. ${WarReport.clean(row[0])}**${columns.length > 1 ? ` · ${cell(row, lead)}` : ''}${rest ? `\n-# ${rest}` : ''}`;
    });
    const parts = [note ? `-# ${WarReport.clean(note)}\n` : ''];
    for (const line of lines) {
      if (parts.at(-1).length + line.length + 1 > 3900) parts.push('');
      parts[parts.length - 1] += `${parts.at(-1) ? '\n' : ''}${line}`;
    }
    return parts.map((description, index) => ({ ...(index === 0 && intro ? { content: intro } : {}), allowed_mentions: { parse: [] },
      embeds: [{ title: `${WarReport.plain(title)}${parts.length > 1 ? ` (${index + 1}/${parts.length})` : ''}`, color: 0x61d6ac, description }] }));
  }
}
