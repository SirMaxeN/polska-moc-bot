import { UserInputError } from '../domain/UserInputError.js';
import { Technology } from '../domain/Technology.js';
import { Ascension } from '../domain/Ascension.js';
import { NumberParser } from '../domain/NumberParser.js';
import { ActivityError } from '../http/ActivityError.js';
import { WarOrders } from '../discord/WarOrders.js';
import { ClanPanel } from '../discord/ClanPanel.js';
import { ServerSetup } from '../discord/ServerSetup.js';
import { DailyReminders } from '../discord/DailyReminders.js';
import { ParticipationReminders } from '../discord/ParticipationReminders.js';

const seasonWord = 'BYEBYESEASON';
const requestId = value => {
  if (typeof value !== 'string' || !/^[\w-]{8,25}$/.test(value)) throw new ActivityError(400, 'bad-request');
  return value;
};

/**
 * Server side of the activity "Zarząd". Every request asks Discord for the person's current rights:
 * management runs the week (technology, players, season, orders), only administrators change /setup.
 */
export class ManagementData {
  constructor(database, { directory, participation, links = () => [], token = null, request = fetch, clock = () => new Date() }) {
    Object.assign(this, { database, directory, participation, links, token, request, clock, orders: new WarOrders(database) });
  }

  async handle(method, route, session, body) {
    const access = await this.directory.access(session.guildId, session.userId, this.database.managementRoles(session.guildId));
    if (!access.management) throw new ActivityError(403, 'management-only');
    if (method === 'GET') {
      if (route === 'data') return this.overview(session, access);
      if (route === 'missing') return this.missing(session);
      if (route === 'channels') return { channels: await this.directory.channels(session.guildId) };
      if (route === 'settings') return this.settings(session, this.requireAdmin(access));
      return null;
    }
    if (!body || typeof body !== 'object') throw new ActivityError(400, 'bad-request');
    const actions = { tech: this.saveTech, 'tech/reset': this.resetTech, players: this.deletePlayers, season: this.resetSeason, order: this.sendOrder };
    if (actions[route]) return actions[route].call(this, session, body, access);
    if (route === 'settings') return this.saveSetting(session, body, this.requireAdmin(access));
    return null;
  }

  requireAdmin(access) {
    if (!access.admin) throw new ActivityError(403, 'not-allowed');
    return access;
  }

  overview({ guildId, name }, access) {
    const now = this.clock();
    const { tech, players } = this.database.snapshot(guildId, now);
    const target = this.orders.target(guildId);
    return { name, admin: access.admin, week: this.database.calendar.cycle(now).id,
      tech: Technology.entries.map(([key, label, , step, levels]) => ({ key, label, value: tech[key], step, max: step * levels })),
      players: players.map(player => ({ id: player.user_id, name: player.name, updatedAt: player.updated_at })),
      orders: { allowed: this.database.pingRoles(guildId).some(role => access.roles.includes(role)), target: target && { kind: target.kind, roleId: target.role_id ?? null },
        groups: WarOrders.groups.map(([title, entries]) => ({ title, entries: entries.map(([key, label, emoji, description]) => ({ key, label, emoji, description })) })) } };
  }

  async missing({ guildId }) {
    const now = this.clock();
    const { players } = this.database.snapshot(guildId, now);
    const status = await this.participation.enrollment(guildId, players);
    if (!status) return { configured: false };
    const { missing, stale } = this.participation.attendance(status, players, now);
    const names = members => members.map(member => ParticipationReminders.plainName(member));
    return { configured: true, enrolled: status.enrolled, total: status.total, missing: names(missing), stale: names(stale), outsiders: status.outsiders };
  }

  saveTech({ guildId }, { key, value }) {
    const rule = Technology.rule(key);
    this.database.ensure(guildId, this.clock());
    if (!rule) throw new UserInputError('Nieznana technologia.');
    this.database.updateTech(guildId, key, NumberParser.percentage(value, rule));
    return { value: this.database.snapshot(guildId, this.clock()).tech[key] };
  }

  resetTech({ guildId }, { confirmed }) {
    if (confirmed !== true) throw new ActivityError(400, 'bad-request');
    this.database.ensure(guildId, this.clock());
    this.database.resetTech(guildId);
    return { done: true };
  }

  deletePlayers({ guildId }, { week, ids }) {
    if (!Array.isArray(ids) || !ids.length || ids.length > 200 || ids.some(id => typeof id !== 'string')) throw new UserInputError('Zaznacz graczy do usunięcia.');
    const now = this.clock();
    if (week !== this.database.calendar.cycle(now).id) throw new ActivityError(409, 'new-week');
    return { count: this.database.deleteWeeklyPlayers(guildId, [...new Set(ids)], week, now) };
  }

  async resetSeason({ guildId, userId }, body) {
    if (String(body.confirmation).trim().toUpperCase() !== seasonWord) throw new UserInputError(`Potwierdź reset, wpisując ${seasonWord}.`);
    return { count: await this.database.seasonReset(guildId, userId, this.clock(), requestId(body.requestId)) };
  }

  async channel(guildId, id) {
    const channel = (await this.directory.channels(guildId)).find(item => item.id === id);
    if (!channel) throw new UserInputError('Wybierz kanał tekstowy tego serwera.');
    return channel;
  }

  async sendOrder({ guildId }, body, access) {
    const channel = await this.channel(guildId, body.channelId);
    if (!channel.canPost) throw new UserInputError('Bot nie może pisać na tym kanale. Wybierz inny albo nadaj mu uprawnienia.');
    const { data } = this.orders.publish({ guild_id: guildId, member: { roles: access.roles }, app_permissions: channel.permissions }, body.order, this.clock());
    const target = this.orders.target(guildId);
    if (target.kind === 'role' && !channel.canMention) {
      const role = (await this.directory.roles(guildId)).find(item => item.id === target.role_id);
      if (!role?.mentionable) throw new UserInputError('Bot nie może oznaczyć tej roli na tym kanale, więc nikt nie dostałby powiadomienia. Nadaj mu uprawnienie do wspominania wszystkich ról.');
    }
    const response = await this.directory.post(channel.id, data, requestId(body.requestId));
    if (!response.ok) throw new UserInputError('Discord nie przyjął rozkazu. Sprawdź uprawnienia bota na tym kanale i spróbuj ponownie.');
    return { channel: channel.name };
  }

  async settings({ guildId }) {
    const now = this.clock();
    const { database } = this;
    const [channels, roles, members] = await Promise.all([this.directory.channels(guildId), this.directory.roles(guildId), this.participation.members(guildId)]);
    const target = this.orders.target(guildId);
    const champion = database.forgeChampion(guildId);
    const reminder = database.reminderChannel(guildId) ?? null;
    return {
      channels, roles: roles.filter(role => role.id !== guildId).sort((a, b) => b.position - a.position)
        .map(role => ({ id: role.id, name: role.name, color: role.color, plain: !role.managed && (BigInt(role.permissions) & 8n) === 0n })),
      members: members.filter(member => !member.user.bot).map(member => ({ id: member.user.id, name: ParticipationReminders.plainName(member) })).sort((a, b) => a.name.localeCompare(b.name, 'pl')),
      values: {
        reminders: reminder, forge: database.forgeChannel(guildId) ?? null, control: database.recordScreenshots.control.channel(guildId),
        ...Object.fromEntries(Object.keys(ClanPanel.kinds).map(kind => [`panel-${kind}`, database.clanPanel(guildId, kind)?.channelId ?? null])),
        management: database.managementRoles(guildId), participants: database.participationRoles(guildId), ping: database.pingRoles(guildId),
        ...Object.fromEntries(Object.keys(Ascension.types).map(type => [`ascension-${type}`, database.ascensionRoles(guildId)[type] ?? []])),
        vacation: database.vacations.role(guildId) ?? null, target: target && { kind: target.kind, roleId: target.role_id ?? null },
        champion: !champion || champion.automatic ? { mode: 'auto' } : champion.userId ? { mode: 'user', userId: champion.userId } : { mode: 'none' },
      },
      reminders: { next: reminder ? DailyReminders.next(now, database.calendar) : null, last: database.lastDailyReminder(guildId) ?? null, weekly: database.calendar.cycle(now).end },
    };
  }

  /** One setting at a time, stored by the same methods as the /setup screens in Discord. */
  async saveSetting(session, { item, value, requestId: id }) {
    const { guildId } = session;
    const { database } = this;
    const channels = { reminders: next => database.setReminderChannel(guildId, next), forge: next => database.setForgeChannel(guildId, next), control: next => database.recordScreenshots.control.setChannel(guildId, next) };
    const roles = { management: next => database.setManagementRoles(guildId, next), participants: next => database.setParticipationRoles(guildId, next), ping: next => database.setPingRoles(guildId, next) };
    const [, ascension] = /^ascension-(\w+)$/.exec(item) ?? [];
    const [, panel] = /^panel-(\w+)$/.exec(item) ?? [];
    let notice = 'Zapisano.';
    if (channels[item] || (panel && Object.hasOwn(ClanPanel.kinds, panel))) {
      if (value !== null) await this.channel(guildId, value);
      if (panel) {
        notice = await new ClanPanel(database, this.token, panel, this.links(), this.request).publish(guildId, value, requestId(id));
        // The panel reports a refused post as text; the stored channel tells whether it worked.
        if ((database.clanPanel(guildId, panel)?.channelId ?? null) !== value) throw new UserInputError(notice);
      } else channels[item](value);
    } else if (roles[item] || ascension) {
      await this.requireRoles(guildId, value);
      if (ascension) database.setAscensionRoles(guildId, ascension, value); else roles[item](value);
    } else if (item === 'vacation') {
      if (value !== null) ServerSetup.requireVacationRole((await this.directory.roles(guildId)).find(role => role.id === value), value, guildId);
      database.vacations.setRole(guildId, value);
    } else if (item === 'target') {
      if (value?.kind === 'role') await this.requireRoles(guildId, [value.roleId]);
      database.setPingTarget(guildId, value?.kind, value?.kind === 'role' ? value.roleId : null);
    } else if (item === 'champion') await this.saveChampion(guildId, value);
    else throw new ActivityError(400, 'bad-request');
    return { notice, ...await this.settings(session) };
  }

  async requireRoles(guildId, ids) {
    const known = new Set((await this.directory.roles(guildId)).map(role => role.id));
    if (!Array.isArray(ids) || ids.some(id => id === guildId || !known.has(id))) throw new UserInputError('Wybierz role tego serwera, bez @everyone.');
  }

  async saveChampion(guildId, value) {
    if (value?.mode === 'auto') return this.database.setForgeChampion(guildId, { automatic: true }, this.clock());
    if (value?.mode === 'none') return this.database.setForgeChampion(guildId, { userId: null }, this.clock());
    const member = value?.mode === 'user' && (await this.participation.members(guildId)).find(item => item.user.id === value.userId);
    if (!member || member.user.bot) throw new UserInputError('Wybierz jednego uczestnika tego serwera.');
    return this.database.setForgeChampion(guildId, { userId: value.userId }, this.clock());
  }
}
