import { discordMessageBody } from '../http/DiscordMessageBody.js';

const api = 'https://discord.com/api/v10';
const administrator = 8n, viewChannel = 1024n, sendMessages = 2048n, embedLinks = 16384n, mentionEveryone = 131072n;

/** Live roles, channels and member rights of a server, read with the bot token. */
export class GuildDirectory {
  constructor(token, request = fetch) { this.token = token; this.request = request; this.cache = new Map(); }

  async get(path, optional = false) {
    const response = await this.request(api + path, { headers: { Authorization: `Bot ${this.token}` }, signal: AbortSignal.timeout(8000), redirect: 'error' });
    if (optional && response.status === 404) return null;
    if (!response.ok) throw new Error(`Discord lookup failed: HTTP ${response.status}`);
    return response.json();
  }

  /** Lists for the pickers may be a few seconds old; rights are never taken from here. */
  async cached(key, load) {
    const known = this.cache.get(key);
    if (known && known.expires > Date.now()) return known.work;
    const work = load().catch(error => { this.cache.delete(key); throw error; });
    this.cache.set(key, { work, expires: Date.now() + 20000 });
    return work;
  }

  roles(guildId) { return this.cached(`roles:${guildId}`, () => this.get(`/guilds/${guildId}/roles`)); }

  /**
   * Rights of a member right now: `admin` has the Administrator permission (or owns the server),
   * `management` additionally covers the management roles from /setup, the same rule as the bot's commands.
   */
  async access(guildId, userId, managementRoles) {
    const [member, guild, roles] = await Promise.all([
      this.get(`/guilds/${guildId}/members/${userId}`, true), this.get(`/guilds/${guildId}`), this.get(`/guilds/${guildId}/roles`)]);
    if (!member) return { roles: [], admin: false, management: false };
    const held = new Set([guildId, ...member.roles]);
    const admin = guild.owner_id === userId || roles.some(role => held.has(role.id) && (BigInt(role.permissions) & administrator) !== 0n);
    return { roles: member.roles, admin, management: admin || managementRoles.some(role => held.has(role)) };
  }

  /** Text and announcement channels in the order seen in Discord, with what the bot may do there. */
  channels(guildId) {
    return this.cached(`channels:${guildId}`, async () => {
      const [channels, roles, bot] = await Promise.all([this.raw(guildId), this.roles(guildId), this.get('/users/@me')]);
      const member = await this.get(`/guilds/${guildId}/members/${bot.id}`);
      const groups = new Map(channels.filter(channel => channel.type === 4).map(channel => [channel.id, channel]));
      return channels.filter(channel => channel.type === 0 || channel.type === 5)
        .sort((a, b) => (groups.get(a.parent_id)?.position ?? -1) - (groups.get(b.parent_id)?.position ?? -1) || a.position - b.position)
        .map(channel => {
          const rights = GuildDirectory.permissions(guildId, member.roles, bot.id, roles, channel);
          const can = bit => (rights & bit) !== 0n;
          return { id: channel.id, name: channel.name, group: groups.get(channel.parent_id)?.name ?? '',
            canPost: can(viewChannel) && can(sendMessages) && can(embedLinks), canMention: can(mentionEveryone), permissions: String(rights) };
        });
    });
  }

  /** Ids of the channels an ordinary clan member can see, so a warning can be shown before posting there. */
  async visible(guildId, clanRoles) {
    const [channels, roles] = await Promise.all([this.raw(guildId), this.roles(guildId)]);
    return new Set(channels.filter(channel => [[], ...clanRoles.map(role => [role])]
      .some(held => (GuildDirectory.permissions(guildId, held, '', roles, channel) & viewChannel) !== 0n)).map(channel => channel.id));
  }

  raw(guildId) { return this.cached(`raw:${guildId}`, () => this.get(`/guilds/${guildId}/channels`)); }

  /** Discord's documented order: base roles, then the channel's @everyone, role and member overwrites. */
  static permissions(guildId, memberRoles, userId, roles, channel) {
    const held = new Set([guildId, ...memberRoles]);
    let rights = roles.filter(role => held.has(role.id)).reduce((sum, role) => sum | BigInt(role.permissions), 0n);
    if ((rights & administrator) !== 0n) return ~0n & ((1n << 53n) - 1n);
    const overwrites = channel.permission_overwrites ?? [];
    const apply = list => {
      const deny = list.reduce((sum, item) => sum | BigInt(item.deny), 0n), allow = list.reduce((sum, item) => sum | BigInt(item.allow), 0n);
      rights = rights & ~deny | allow;
    };
    apply(overwrites.filter(item => item.id === guildId));
    apply(overwrites.filter(item => item.id !== guildId && held.has(item.id)));
    apply(overwrites.filter(item => item.id === userId));
    return rights;
  }

  /** Sends a message as the bot. The nonce makes a repeated request harmless. */
  async post(channelId, message, nonce) {
    const send = () => {
      const { headers, body } = discordMessageBody({ ...message, ...(nonce ? { nonce, enforce_nonce: true } : {}) });
      return this.request(`${api}/channels/${channelId}/messages`, { method: 'POST', redirect: 'error', signal: AbortSignal.timeout(15000), headers: { Authorization: `Bot ${this.token}`, ...headers }, body });
    };
    const response = await send();
    if (response.status !== 429) return response;
    // A long list has several messages; Discord asks for a short break after five.
    const wait = Number((await response.json().catch(() => ({}))).retry_after);
    if (!(wait >= 0 && wait <= 6)) return response;
    await new Promise(resolve => setTimeout(resolve, wait * 1000 + 50));
    return send();
  }
}
