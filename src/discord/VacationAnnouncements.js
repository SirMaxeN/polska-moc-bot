import { readFile } from 'node:fs/promises';
import { discordMessageBody } from '../http/DiscordMessageBody.js';
import { Vacations } from '../storage/Vacations.js';
import { seasonalVacationBanners, vacationSeason } from './VacationBanners.js';

export const escapeVacationReason = value => value.replace(/[\\`*_{}\[\]()#+\-.!|>~]/g, '\\$&');
function vacationPlayerName(member, fallback) {
  return (member?.nick || member?.user?.global_name || member?.user?.username || fallback).replace(/\s+/g, ' ');
}

export function vacationThreadName(name) {
  return `${name} · Urlop`;
}

export class VacationAnnouncements {
  constructor(store, token, request = fetch, logger = console) {
    this.store = store;
    this.token = token;
    this.request = request;
    this.logger = logger;
  }

  async run(now) {
    for (const id of this.store.announcementIds(Vacations.today(now), Date.now())) {
      await this.process(id, now);
    }
  }

  discord(path, method, body) {
    const payload = body ? discordMessageBody(body) : {};
    return this.request(`https://discord.com/api/v10${path}`, {
      ...payload, method, headers: { Authorization: `Bot ${this.token}`, ...payload.headers },
      signal: AbortSignal.timeout(10000), redirect: 'error',
    });
  }

  async archiveThread(messageId) {
    // Discord uses the starter message ID as the thread ID.
    const path = `/channels/${messageId}`;
    const thread = await this.discord(path, 'GET');
    if (thread.status === 404) return;
    if (!thread.ok) throw new Error(`read vacation thread HTTP ${thread.status}`);
    const metadata = (await thread.json()).thread_metadata;
    if (metadata?.archived && metadata.locked) return;
    if (metadata?.archived) {
      // Discord requires an active thread when changing its lock state.
      const reopen = await this.discord(path, 'PATCH', { archived: false, locked: true });
      if (reopen.status === 404) return;
      if (!reopen.ok) throw new Error(`lock vacation thread HTTP ${reopen.status}`);
    }
    const response = await this.discord(path, 'PATCH', { archived: true, locked: true });
    if (response.ok || response.status === 404) return;
    throw new Error(`archive and lock vacation thread HTTP ${response.status}`);
  }

  async process(id, now) {
    const job = this.store.claimAnnouncement(id, Date.now());
    if (!job) return;
    let messageId = job.message_id;
    const messages = `/channels/${job.channel_id}/messages`;
    try {
      if (!job.id || job.cancelled || job.ends_on < Vacations.today(now)) {
        if (messageId) {
          const response = await this.discord(`${messages}/${messageId}`, 'DELETE');
          if (!response.ok && response.status !== 404) throw new Error(`delete announcement HTTP ${response.status}`);
          await this.archiveThread(messageId);
        }
        this.store.closeAnnouncement(id);
        return;
      }
      if (messageId && job.thread_created) return messageId;
      const lookup = await this.discord(`/guilds/${job.guild_id}/members/${job.user_id}`, 'GET');
      if (!lookup.ok && lookup.status !== 404) throw new Error(`read vacation member HTTP ${lookup.status}`);
      const member = lookup.ok ? await lookup.json() : null;
      const name = vacationPlayerName(member, `Gracz ${job.user_id}`);
      if (!messageId) {
        const response = await this.discord(messages, 'POST', {
          content: `**🏖️ Zgłoszono urlop**\n**Gracz:** ${escapeVacationReason(name)}\nOd **${job.starts_on}** do **${job.ends_on}** włącznie\nPowód: ${escapeVacationReason(job.reason)}`,
          allowed_mentions: { parse: [] }, nonce: id, enforce_nonce: true,
        });
        if (!response.ok) throw new Error(`post announcement HTTP ${response.status}`);
        messageId = (await response.json()).id;
        if (!/^\d{17,20}$/.test(messageId ?? '')) throw new Error('invalid announcement message ID');
        this.store.saveAnnouncementMessage(id, messageId);
      }
      if (!job.thread_created) {
        const response = await this.discord(`${messages}/${messageId}/threads`, 'POST', {
          name: vacationThreadName(name),
        });
        if (!response.ok) {
          const code = (await response.json().catch(() => null))?.code;
          // A retry can find the thread already attached to this exact message.
          if (code !== 160004) throw new Error(`create thread HTTP ${response.status}`);
        }
        const season = vacationSeason(job.starts_on);
        const banner = this.store.reserveBanner(job.guild_id, id, season, seasonalVacationBanners[season]);
        const data = await readFile(new URL(`../../assets/vacation/${banner}`, import.meta.url));
        const welcome = await this.discord(`/channels/${messageId}/messages`, 'POST', {
          content: `**${escapeVacationReason(name)}**, porozmawiajmy o Twoim urlopie.`,
          files: [{ name: banner, contentType: 'image/jpeg', data }],
          allowed_mentions: { parse: [] }, nonce: `t${id}`, enforce_nonce: true,
        });
        if (!welcome.ok) throw new Error(`post vacation welcome HTTP ${welcome.status}`);
        this.store.saveAnnouncementThread(id);
      }
      return messageId;
    } catch (error) {
      this.logger.error('Vacation announcement failed:', error.message);
    }
  }
}
