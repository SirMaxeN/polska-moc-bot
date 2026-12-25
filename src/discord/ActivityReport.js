import { setTimeout as sleep } from 'node:timers/promises';
import { UserInputError } from '../domain/UserInputError.js';
import { ParticipationReminders } from './ParticipationReminders.js';

const messageChannels = new Set([0, 2, 5, 13]);
const threadParents = new Set([0, 5, 15, 16]);
const userMessageTypes = new Set([0, 19, 20, 23]);
const noMentions = { parse: [] };

async function scanConcurrently(items, scan) {
  const pending = items.values();
  let failure;
  const workers = Array.from({ length: Math.min(4, items.length) }, async () => {
    while (!failure) {
      const { done, value } = pending.next();
      if (done) return;
      try { await scan(value); }
      catch (error) { failure = error; }
    }
  });
  await Promise.all(workers);
  if (failure) throw failure;
}

export class ActivityReport {
  constructor(request = (...args) => fetch(...args), history = null) {
    this.request = request;
    this.history = history;
    this.running = new Set();
  }

  start(interaction, token) {
    const guildId = interaction.guild_id;
    const channelId = interaction.channel_id ?? interaction.channel?.id;
    if (!token) throw new UserInputError('Bot nie ma skonfigurowanego dostępu do historii Discorda.');
    if (!channelId) throw new UserInputError('Nie udało się ustalić kanału raportu.');
    if (this.running.has(guildId)) throw new UserInputError('Raport aktywności jest już liczony na tym serwerze.');
    this.running.add(guildId);
    return { response: { type: 4, data: { flags: 64, allowed_mentions: noMentions,
      content: 'Liczenie wiadomości trwa. Bot opublikuje wynik na tym kanale.' } }, complete: async () => {
      try {
        let report;
        try { report = await this.scan(guildId, interaction.id, token); }
        catch (error) {
          console.error('Activity history scan failed:', error.code ?? error.name);
          return { content: 'Nie udało się odczytać całej historii dostępnej dla bota. Spróbuj ponownie.', allowed_mentions: noMentions };
        }
        try { report.authors = await this.currentAuthors(guildId, token, report.totals); }
        catch (error) {
          console.error('Activity server membership lookup failed:', error.code ?? error.name);
          return { content: 'Nie udało się pobrać aktualnej listy osób na serwerze. Spróbuj ponownie.', allowed_mentions: noMentions };
        }
        const pages = this.pages(report);
        for (const [index, content] of pages.entries()) {
          try {
            await this.discord(token, `/channels/${channelId}/messages`, {
              content, allowed_mentions: noMentions, nonce: `${interaction.id}-${index.toString(36)}`, enforce_nonce: true,
            });
          } catch (error) {
            console.error('Activity report delivery failed:', error.code ?? error.name);
            const sent = index ? `Wysłano ${index} z ${pages.length} części. ` : '';
            const detail = error.status === 403 ? 'Sprawdź uprawnienie bota do wysyłania wiadomości na tym kanale.' : 'Spróbuj ponownie.';
            return { content: `${sent}Nie udało się opublikować pełnego raportu. ${detail}`, allowed_mentions: noMentions };
          }
        }
        return { content: 'Raport aktywności został opublikowany na tym kanale.', allowed_mentions: noMentions };
      } finally {
        this.running.delete(guildId);
      }
    } };
  }

  async currentAuthors(guildId, token, totals) {
    if (!totals.size) return [];
    const roster = await new ParticipationReminders(null, token, this.request).members(guildId).catch(() => null);
    const members = roster && new Map(roster.map(member => [member.user.id, member]));
    const authors = [];
    await scanConcurrently([...totals], async ([userId, count]) => {
      try {
        const member = members ? members.get(userId) : await this.discord(token, `/guilds/${guildId}/members/${userId}`);
        if (member) authors.push({ userId, count, name: ParticipationReminders.displayName(member, 'Użytkownik') });
      } catch (error) {
        if (error.status !== 404) throw error;
      }
    });
    return authors;
  }

  async discord(token, path, body) {
    for (let attempt = 0; ; attempt++) {
      let response;
      try {
        response = await this.request(`https://discord.com/api/v10${path}`, {
          headers: { Authorization: `Bot ${token}`, 'Content-Type': 'application/json' },
          ...(body ? { method: 'POST', body: JSON.stringify(body) } : {}),
          signal: AbortSignal.timeout(15000),
        });
      } catch (error) {
        if (attempt >= 3 || !(error instanceof TypeError || error.name === 'TimeoutError')) throw error;
        await sleep(500 * 2 ** attempt);
        continue;
      }
      if (response.ok) {
        const data = await response.json();
        const reset = Number(response.headers.get('x-ratelimit-reset-after'));
        if (!body && response.headers.get('x-ratelimit-remaining') === '0' && reset > 0 && reset <= 120) {
          await sleep(Math.ceil(reset * 1000) + 100);
        }
        return data;
      }
      if (response.status === 429 && attempt < 5) {
        const retry = Number((await response.json()).retry_after);
        if (Number.isFinite(retry) && retry >= 0 && retry <= 120) {
          await sleep(Math.ceil(retry * 1000) + 100);
          continue;
        }
      }
      if (response.status >= 500 && attempt < 3) {
        await response.body?.cancel();
        await sleep(500 * 2 ** attempt);
        continue;
      }
      const code = (await response.json().catch(() => null))?.code;
      const route = path.split('?')[0].replace(/\/\d+(?=\/|$)/g, '/:id');
      throw Object.assign(new Error('Discord activity request failed.'), {
        status: response.status, code: `${body ? 'POST' : 'GET'} ${route} HTTP ${response.status}${Number.isInteger(code) ? ` (${code})` : ''}`,
      });
    }
  }

  async archived(token, channelId, route, cursorKey, histories) {
    let before;
    while (true) {
      const path = `/channels/${channelId}/${route}?limit=100`;
      const page = await this.discord(token, before ? `${path}&before=${encodeURIComponent(before)}` : path);
      for (const thread of page.threads) histories.add(thread.id);
      if (!page.has_more) return;
      const last = page.threads.at(-1);
      const next = cursorKey === 'id' ? last?.id : last?.thread_metadata?.archive_timestamp;
      if (!next || next === before) throw new Error('Invalid archived thread cursor.');
      before = next;
    }
  }

  async scan(guildId, cutoff, token) {
    const channels = await this.discord(token, `/guilds/${guildId}/channels`);
    const active = await this.discord(token, `/guilds/${guildId}/threads/active`);
    const histories = new Set(active.threads.map(thread => thread.id));
    const inaccessible = new Set();
    const skipUnavailable = async (id, work) => {
      try { await work(); }
      catch (error) {
        if (error.status !== 403 && error.status !== 404) throw error;
        inaccessible.add(id);
      }
    };

    for (const { id, type } of channels) if (messageChannels.has(type)) histories.add(id);
    await scanConcurrently(channels.filter(({ type }) => threadParents.has(type)), async ({ id, type }) => {
      await skipUnavailable(id, () => this.archived(token, id, 'threads/archived/public', 'timestamp', histories));
      if (type !== 0) return;
      await skipUnavailable(id, async () => {
        try { await this.archived(token, id, 'threads/archived/private', 'timestamp', histories); }
        catch (error) {
          if (error.status !== 403) throw error;
          await this.archived(token, id, 'users/@me/threads/archived/private', 'id', histories);
        }
      });
    });

    const totals = new Map();
    await scanConcurrently([...histories], async id => {
      await skipUnavailable(id, async () => {
        const channelTotals = await this.scanChannel(guildId, id, cutoff, token);
        for (const [author, count] of channelTotals) totals.set(author, (totals.get(author) ?? 0) + count);
      });
    });
    return { totals, skipped: inaccessible.size };
  }

  async scanChannel(guildId, channelId, cutoff, token) {
    const saved = this.history?.get(guildId, channelId);
    const canExtend = !saved || BigInt(saved.cutoff) < BigInt(cutoff);
    const previous = canExtend ? saved : null;
    const totals = previous?.totals ?? new Map();
    const boundary = previous ? BigInt(previous.cutoff) : 0n;
    let before = cutoff;
    while (true) {
      const page = await this.discord(token, `/channels/${channelId}/messages?limit=100&before=${before}`);
      // Discord can return an empty array when the bot no longer has Read Message History.
      if (before === cutoff && !page.length) {
        if (previous) this.history.clear(guildId, channelId, previous.cutoff);
        return new Map();
      }
      const firstSaved = page.findIndex(message => BigInt(message.id) < boundary);
      const fresh = firstSaved === -1 ? page : page.slice(0, firstSaved);
      for (const { author, webhook_id, type } of fresh) {
        if (webhook_id || !author?.id || author.bot || author.system || !userMessageTypes.has(type)) continue;
        totals.set(author.id, (totals.get(author.id) ?? 0) + 1);
      }
      if (firstSaved !== -1 || page.length < 100) break;
      const next = page.at(-1).id;
      if (!next || BigInt(next) >= BigInt(before)) throw new Error('Invalid message history cursor.');
      before = next;
    }
    if (canExtend) this.history?.save(guildId, channelId, cutoff, totals, previous?.cutoff ?? null);
    return totals;
  }

  pages({ authors, skipped }) {
    const title = '**Aktywność na Discordzie**';
    const coverage = 'Zliczono wiadomości z dostępnej historii całego serwera. Lista obejmuje obecnych członków serwera.';
    const skippedNote = skipped ? ` Nie udało się odczytać części historii (${skipped} kanałów lub wątków).` : '';
    const pages = [`${title}\n${coverage}${skippedNote}\n`];
    if (!authors.length) pages[0] += '\nBrak wiadomości obecnych członków serwera.';
    const ranking = [...authors].sort((first, second) =>
      second.count - first.count || first.name.localeCompare(second.name, 'pl') || first.userId.localeCompare(second.userId));
    for (const { name, count } of ranking) {
      const label = name.replace(/\s+/g, ' ').replace(/[\\`*_{}\[\]()#+\-.!|<>~@]/g, '\\$&');
      const row = `\n${label} — **${count.toLocaleString('pl-PL')}**`;
      if (pages.at(-1).length + row.length > 2000) pages.push(`${title} (cd.)\n`);
      pages[pages.length - 1] += row;
    }
    return pages;
  }
}
