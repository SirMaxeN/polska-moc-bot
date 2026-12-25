import { readFile } from 'node:fs/promises';
import { setTimeout as sleep } from 'node:timers/promises';
import { UserInputError } from '../domain/UserInputError.js';
import { discordMessageBody } from '../http/DiscordMessageBody.js';
import { escapeVacationReason } from './VacationAnnouncements.js';

const threadNamePrefix = 'Kartoteka · ';
const maxPlayerNameLength = 100 - threadNamePrefix.length;
const allowedMentions = { parse: [] };
/** Sorting makes dozens of messages at once, so they come without notifications. */
export const silent = 1 << 12;
const channelUpdates = new Map();
const panelButton = 'recruiting:open';
export const sortButton = 'records:sort';
const discussionName = 'Rozmowa';
const discussionStarter = '💬 Rozmowa';
const hasThread = 1 << 5;
const announcementHeading = '**⚒️ Kartoteka Gracz:** ';
const previousHeadings = ['**⚒️ Gracz:** ', '**⚒️ Zgłoszenie rekrutacyjne**\n**Gracz:** '];

const compareName = name => name.normalize('NFC').trim().replace(/\s+/gu, ' ').toLowerCase();

function isPanel(message, applicationId) {
  return message?.author?.id === applicationId && message?.components?.some(row =>
    row.components?.some(({ custom_id }) => custom_id === panelButton || custom_id?.startsWith(panelButton + ':')));
}

/** Serialises every change of one records channel within this process. */
export async function updateChannel(channelId, work) {
  const previous = channelUpdates.get(channelId) ?? Promise.resolve();
  const update = previous.catch(() => {}).then(work);
  channelUpdates.set(channelId, update);
  try { return await update; }
  finally {
    if (channelUpdates.get(channelId) === update) channelUpdates.delete(channelId);
  }
}

export class RecruitingCommands {
  static maxNameLength = maxPlayerNameLength;

  constructor(request = fetch, screenshots = null) { this.request = request; this.screenshots = screenshots; }

  recordTitle(threadName) { return threadName?.startsWith(threadNamePrefix) ? threadName.slice(threadNamePrefix.length).trim() : ''; }

  /** Name from a record's starter message, or null for any other message. */
  recordName(message, applicationId) {
    if (message.author?.id !== applicationId || !(message.flags & hasThread)) return null;
    const heading = [announcementHeading, ...previousHeadings].find(prefix => message.content?.startsWith(prefix));
    return heading ? message.content.slice(heading.length).replace(/\\([^\p{L}\p{N}\s])/gu, '$1').trim() : null;
  }

  /** The discussion thread and first panel, kept in the report button: "discussion:panel". */
  panelScope(message) {
    const button = message?.components?.flatMap(row => row.components ?? []).find(({ custom_id }) => custom_id?.startsWith(panelButton));
    return /^recruiting:open:(\d{1,20}:\d{1,20})$/.exec(button?.custom_id)?.[1];
  }

  /** Panels published before the sorting button existed get it the first time they are used. */
  async addSortButton(interaction, token) {
    const { message } = interaction;
    const channelId = interaction.channel?.id ?? interaction.channel_id;
    if (!token || !isPanel(message, interaction.application_id)
      || message.components.some(row => row.components?.some(({ custom_id }) => custom_id === sortButton))) return;
    const scope = /^recruiting:open:(\d{1,20}:\d{1,20})$/.exec(interaction.data?.custom_id)?.[1];
    const updated = await this.discord(token, `/channels/${channelId}/messages/${message.id}`, 'PATCH', { components: this.panelComponents(scope) });
    if (!updated.ok) throw new Error(`Update recruitment panel HTTP ${updated.status}`);
  }

  async currentPanel(channelId, interaction, token) {
    for await (const message of this.channelHistory(channelId, token)) if (isPanel(message, interaction.application_id)) return message;
    return null;
  }

  /** Moves the conversation to the panel's discussion; screenshots nobody sorted yet and open questions stay. */
  async moveConversation(channelId, interaction, token) {
    const scope = this.panelScope(await this.currentPanel(channelId, interaction, token));
    return scope ? this.moveMessages(channelId, scope, null, interaction, token) : { moved: 0, skipped: 0 };
  }

  /** Moves the current panel, with its discussion, back to the bottom of the channel. */
  async repostPanel(channelId, interaction, token) {
    const panel = await this.currentPanel(channelId, interaction, token);
    if (!panel) return;
    await this.movePanel(channelId, { id: interaction.id, application_id: interaction.application_id, message: panel }, token, this.panelScope(panel));
  }

  requireChannel(interaction) {
    if (![undefined, 0, 5].includes(interaction.channel?.type)) {
      throw new UserInputError('Użyj panelu na kanale tekstowym lub kanale ogłoszeń.');
    }
    const permissions = interaction.app_permissions ?? '';
    const needed = (1n << 11n) | (1n << 35n);
    if (/^\d+$/.test(permissions) && !(BigInt(permissions) & 8n) && (BigInt(permissions) & needed) !== needed) {
      throw new UserInputError('Bot musi móc wysyłać wiadomości i tworzyć publiczne wątki na tym kanale.');
    }
  }

  panel(interaction, token) {
    this.requireChannel(interaction);
    this.requirePanelPermissions(interaction);
    const permissions = interaction.app_permissions ?? '';
    const needed = (1n << 13n) | (1n << 38n);
    if (/^\d+$/.test(permissions) && !(BigInt(permissions) & 8n) && (BigInt(permissions) & needed) !== needed) {
      throw new UserInputError('Bot musi móc zarządzać wiadomościami i pisać w wątkach na tym kanale.');
    }
    const channelId = interaction.channel?.id ?? interaction.channel_id;
    if (!token || !channelId) throw new UserInputError('Bot nie może opublikować panelu na tym kanale.');
    return { response: { type: 5, data: { flags: 64 } }, complete: () => updateChannel(channelId, async () => {
      const discussionId = await this.createDiscussion(channelId, interaction.id, token);
      await this.movePanel(channelId, interaction, token, discussionId);
      return { dismissOriginal: true };
    }) };
  }

  async createDiscussion(channelId, interactionId, token) {
    const messages = `/channels/${channelId}/messages`;
    const posted = await this.discord(token, messages, 'POST', {
      content: discussionStarter, allowed_mentions: allowedMentions, nonce: `d${interactionId}`, enforce_nonce: true,
    });
    if (!posted.ok) throw new Error(`Post recruitment discussion starter HTTP ${posted.status}`);
    const { id } = await posted.json();
    const thread = await this.discord(token, `${messages}/${id}/threads`, 'POST', {
      name: discussionName, auto_archive_duration: 10080,
    });
    if (thread.ok || (await thread.json().catch(() => null))?.code === 160004) return id;
    throw new Error(`Create recruitment discussion HTTP ${thread.status}`);
  }

  requirePanelPermissions(interaction) {
    const permissions = interaction.app_permissions ?? '';
    const needed = (1n << 15n) | (1n << 16n);
    if (/^\d+$/.test(permissions) && !(BigInt(permissions) & 8n) && (BigInt(permissions) & needed) !== needed) {
      throw new UserInputError('Bot musi móc załączać pliki i czytać historię wiadomości na tym kanale.');
    }
  }

  panelComponents(scope = '') {
    return [{ type: 1, components: [
      { type: 2, style: 1, label: 'Zgłoś gracza', custom_id: scope ? `${panelButton}:${scope}` : panelButton },
      { type: 2, style: 2, label: 'Posortuj screeny', custom_id: sortButton },
    ] }];
  }

  async panelMessage(scope) {
    return {
      files: [{
        name: 'recruiting-panel.png',
        contentType: 'image/png',
        data: await readFile(new URL('../../assets/recruiting-panel.png', import.meta.url)),
      }],
      components: this.panelComponents(scope),
      allowed_mentions: allowedMentions,
    };
  }

  open(interaction) {
    this.requireChannel(interaction);
    const scope = /^recruiting:open:(\d{1,20}:\d{1,20})$/.exec(interaction.data?.custom_id)?.[1];
    return { type: 9, data: {
      title: 'Kartoteka',
      custom_id: scope ? `recruiting:submit:${scope}` : 'recruiting:submit',
      components: [
        { type: 18, label: 'Gracz z Discorda', component: {
          type: 5, custom_id: 'discord-player', required: false, min_values: 0, max_values: 1,
          placeholder: 'Wyszukaj osobę z tego serwera',
        } },
        { type: 18, label: 'Nazwa gracza z gry', description: 'Wpisana nazwa ma pierwszeństwo przed wyborem z Discorda.', component: {
          type: 4, style: 1, custom_id: 'player-name', required: false, max_length: maxPlayerNameLength,
        } },
      ],
    } };
  }

  submit(interaction, token) {
    this.requireChannel(interaction);
    const components = interaction.data.components?.map(item => item.component) ?? [];
    const typed = components.find(component => component?.custom_id === 'player-name')?.value;
    const selected = components.find(component => component?.custom_id === 'discord-player')?.values?.[0];
    const { members, users } = interaction.data.resolved ?? {};
    const member = members?.[selected];
    const user = users?.[selected];
    const displayName = member ? member.nick || user?.global_name || user?.username : '';
    const name = (typed?.trim() || displayName || '').replace(/\s+/gu, ' ').trim();
    if (!name || name.length > maxPlayerNameLength) {
      throw new UserInputError(`Wybierz gracza z serwera albo wpisz nazwę (od 1 do ${maxPlayerNameLength} znaków).`);
    }
    const channelId = interaction.channel?.id ?? interaction.channel_id;
    if (!token || !channelId) throw new UserInputError('Bot nie może opublikować zgłoszenia na tym kanale.');
    const scope = /^recruiting:submit:(\d{1,20}:\d{1,20})$/.exec(interaction.data.custom_id)?.[1];
    return { response: { type: 5, data: { flags: 64 } }, complete: () => updateChannel(channelId, async () => {
      const existing = await this.findExistingThread(channelId, name, interaction.application_id, token);
      if (existing) return {
        content: `Ten gracz ma już kartotekę na tym kanale. [Otwórz istniejącą kartotekę](https://discord.com/channels/${interaction.guild_id}/${existing}).`,
        allowed_mentions: allowedMentions,
      };
      const threadId = await this.createThread(channelId, interaction.id, name, token);
      if (scope) {
        try {
          const { skipped } = await this.moveMessages(channelId, scope, threadId, interaction, token);
          if (skipped) console.error('Recruitment discussion messages left in the channel:', skipped);
        } catch (error) {
          console.error('Recruitment discussion transfer failed:', error.message);
        }
      }
      try {
        this.requirePanelPermissions(interaction);
        await this.movePanel(channelId, interaction, token, scope);
      } catch (error) {
        console.error('Recruitment panel move failed:', error.message);
      }
      return { dismissOriginal: true };
    }) };
  }

  async *channelHistory(channelId, token) {
    let before = '';
    for (;;) {
      const response = await this.discord(token, `/channels/${channelId}/messages?limit=100${before ? '&before=' + before : ''}`, 'GET');
      if (!response.ok) throw new Error(`Read recruitment channel messages HTTP ${response.status}`);
      const page = await response.json();
      yield* page;
      if (page.length < 100) return;
      const next = page.at(-1)?.id;
      if (!next || next === before) throw new Error('Invalid recruitment channel history cursor');
      before = next;
    }
  }

  async findExistingThread(channelId, name, applicationId, token) {
    const expected = compareName(escapeVacationReason(name));
    for await (const message of this.channelHistory(channelId, token)) {
      if (message.author?.id !== applicationId || !(message.flags & hasThread)) continue;
      const heading = [announcementHeading, ...previousHeadings].find(prefix => message.content?.startsWith(prefix));
      if (!heading || compareName(message.content.slice(heading.length)) !== expected) continue;
      const thread = await this.discord(token, `/channels/${message.id}`, 'GET');
      if (thread.ok) return message.id;
      if (thread.status !== 404) throw new Error(`Read existing player record HTTP ${thread.status}`);
    }
    return null;
  }

  async discord(token, path, method, data) {
    const payload = data ? discordMessageBody(data) : {};
    for (let attempt = 0; ; attempt++) {
      const response = await this.request(`https://discord.com/api/v10${path}`, {
        ...payload, method, headers: { Authorization: `Bot ${token}`, ...payload.headers },
        signal: AbortSignal.timeout(10000), redirect: 'error',
      });
      if (response.status !== 429 || attempt === 2) return response;
      const retryAfter = Number(response.headers.get('Retry-After'));
      if (!Number.isFinite(retryAfter) || retryAfter <= 0 || retryAfter > 15) return response;
      await sleep(Math.ceil(retryAfter * 1000) + 100);
    }
  }

  async moveMessages(channelId, scope, threadId, interaction, token, 
    keep = message => this.screenshots?.isUnsorted(channelId, message)) {
    const [discussionId, initialPanelId] = scope.split(':');
    const cutoff = BigInt(initialPanelId);
    const discussion = await this.discord(token, `/channels/${discussionId}`, 'GET');
    if (!discussion.ok) throw new Error(`Read recruitment discussion HTTP ${discussion.status}`);
    const target = await discussion.json();
    if (target.parent_id !== channelId || target.owner_id !== interaction.application_id || ![10, 11].includes(target.type)) {
      throw new Error('Invalid recruitment discussion channel');
    }
    const messages = `/channels/${channelId}/messages`;
    const pending = [];
    for await (const message of this.channelHistory(channelId, token)) {
      if (BigInt(message.id) <= cutoff) break;
      if ([0, 19, 20, 23].includes(message.type) && !(message.flags & hasThread) &&
          message.id !== threadId && !message.thread && !message.poll && !message.call && !message.activity &&
          !isPanel(message, interaction.application_id) && !keep(message)) pending.push(message);
    }
    let skipped = 0;
    const discussionMessages = `/channels/${discussionId}/messages`;
    for (const message of pending.reverse()) {
      const attributed = await this.discord(token, discussionMessages, 'POST', {
        content: `**Autor:** <@${message.author.id}>`,
        allowed_mentions: allowedMentions,
        nonce: `h${message.id}`, enforce_nonce: true, flags: silent,
      });
      const attribution = await attributed.json().catch(() => null);
      if (!attributed.ok || !attribution?.id) {
        console.error('Recruitment message attribution rejected:', attributed.status);
        skipped++;
        continue;
      }
      const copied = await this.discord(token, discussionMessages, 'POST', {
        message_reference: { type: 1, channel_id: channelId, message_id: message.id },
        allowed_mentions: allowedMentions,
        nonce: `f${message.id}`, enforce_nonce: true, flags: silent,
      });
      const copy = await copied.json().catch(() => null);
      if (!copied.ok || !copy?.id || !copy.message_snapshots?.length || copy.message_reference?.message_id !== message.id) {
        console.error('Recruitment message forward rejected:', copied.status, copy?.code ?? 'unconfirmed');
        const cleaned = await this.discord(token, `${discussionMessages}/${attribution.id}`, 'DELETE');
        if (!cleaned.ok && cleaned.status !== 404) throw new Error(`Delete unpaired attribution HTTP ${cleaned.status}`);
        skipped++;
        continue;
      }
      const removed = await this.discord(token, `${messages}/${message.id}`, 'DELETE');
      if (!removed.ok && removed.status !== 404) skipped++;
    }
    return { moved: pending.length - skipped, skipped };
  }

  async movePanel(channelId, interaction, token, scope) {
    const messages = `/channels/${channelId}/messages`;
    const newDiscussion = scope && !scope.includes(':');
    const panel = await this.panelMessage(newDiscussion ? '' : scope);
    if (newDiscussion) panel.components = [];
    const posted = await this.discord(token, messages, 'POST', {
      ...panel, nonce: `p${interaction.id}`, enforce_nonce: true,
    });
    if (!posted.ok) throw new Error(`Post replacement recruitment panel HTTP ${posted.status}`);
    const { id: panelId } = await posted.json();
    if (newDiscussion) {
      const active = await this.discord(token, `${messages}/${panelId}`, 'PATCH', {
        components: this.panelComponents(scope + ':' + panelId),
      });
      if (!active.ok) throw new Error(`Activate recruitment panel HTTP ${active.status}`);
    }
    const recent = await this.discord(token, `${messages}?limit=100`, 'GET');
    if (!recent.ok) throw new Error(`List recruitment channel messages HTTP ${recent.status}`);
    const panels = new Set([...(await recent.json()), interaction.message].filter(message =>
      isPanel(message, interaction.application_id) && /^\d+$/.test(message.id) && BigInt(message.id) < BigInt(panelId),
    ).map(message => message.id));
    for (const id of panels) {
      const removed = await this.discord(token, `${messages}/${id}`, 'DELETE');
      if (!removed.ok && removed.status !== 404) throw new Error(`Delete previous recruitment panel HTTP ${removed.status}`);
    }
  }

  async createThread(channelId, interactionId, name, token) {
    const messages = `/channels/${channelId}/messages`;
    const announcement = await this.discord(token, messages, 'POST', {
      content: announcementHeading + escapeVacationReason(name),
      allowed_mentions: allowedMentions,
      nonce: interactionId, enforce_nonce: true,
    });
    if (!announcement.ok) throw new Error(`Post recruitment announcement HTTP ${announcement.status}`);
    const { id: messageId } = await announcement.json();
    const message = `${messages}/${messageId}`;
    const thread = await this.discord(token, `${message}/threads`, 'POST', { name: threadNamePrefix + name });
    if (thread.ok) return (await thread.json()).id;
    if ((await thread.json().catch(() => null))?.code === 160004) return messageId;
    if ([400, 403, 404].includes(thread.status)) await this.discord(token, message, 'DELETE');
    throw new Error(`Create recruitment thread HTTP ${thread.status}`);
  }
}
