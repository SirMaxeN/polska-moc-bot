import { UserInputError } from '../domain/UserInputError.js';
import { foldName, matchRecord, nameSimilarity, plainName } from '../domain/RecordNames.js';
import { compareEquipment } from '../vision/Equipment.js';
import { ProfileReader } from '../vision/ProfileReader.js';
import { recordLine } from './EquipmentReport.js';
import { RecruitingCommands, silent, sortButton, updateChannel } from './RecruitingCommands.js';
import { escapeVacationReason } from './VacationAnnouncements.js';

const allowedMentions = { parse: [] };
const uploadLimit = 4 * 1024 * 1024;
const downloadLimit = 25 * 1024 * 1024;
const imageHosts = new Set(['cdn.discordapp.com', 'media.discordapp.net']);
const leaseTime = 300000;
const discordEpoch = 1420070400000n;
const buttonPattern = /^records:(create|use|edit|leave|name):(\d{1,20})$/;

const isImage = attachment => /^image\/(png|jpeg|webp)\b/.test(attachment.content_type ?? '')
  && attachment.size <= downloadLimit && attachment.width > 0 && attachment.width <= 8000 && attachment.height > 0 && attachment.height <= 8000;

/** When a message was sent, in whole seconds as Discord shows it (returned in milliseconds). */
const sentAt = message => Number(((BigInt(message.id) >> 22n) + discordEpoch) / 1000n) * 1000;
const copiedAt = /^\*\*Autor:\*\* <@\d+> · <t:(\d+):f>/;
const listedQuestions = 10;
const previousAttempts = 3;
const filedName = /^screen-(\d{1,20})\.\w+$/;

/** Moves profile screenshots posted next to the records panel to the matching player's record. */
export class RecordScreenshots {
  static reader = new ProfileReader();

  constructor(store, token, { request = fetch, reader = RecordScreenshots.reader, applicationId, logger = console } = {}) {
    this.store = store;
    this.token = token;
    this.request = request;
    this.reader = reader;
    this.applicationId = applicationId;
    this.logger = logger;
    this.records = new RecruitingCommands(request, store);
  }

  static handles(interaction) { return [3, 5].includes(interaction.type) && (interaction.data?.custom_id === sortButton || buttonPattern.test(interaction.data?.custom_id ?? '')); }

  discord(path, method, data) { return this.records.discord(this.token, path, method, data); }

  /** Members' screenshots, and those the app uploaded through the bot; never the bot's other messages. */
  hasScreenshots(message) {
    return (!message.author?.bot || !!this.store.control.upload(message.id)) && [0, 19].includes(message.type) && !!message.attachments?.some(isImage);
  }

  async sortChannel(interaction) {
    const answer = content => ({ content, allowed_mentions: allowedMentions });
    const { busy, filed, moved, failed, questions, compared, changed } = await this.run(interaction);
    if (busy) return answer('Sortowanie właśnie trwa. Spróbuj ponownie za chwilę.');
    if (!filed && !moved && !failed && !questions.length) return answer('Nie ma tu nic do posortowania.');
    const links = questions.slice(0, listedQuestions).map(({ name, url }) => `[${name ? escapeVacationReason(name.slice(0, 40)) : 'bez nazwy'}](${url})`);
    return answer([
      `Gotowe. Do kartotek: **${filed}**. Do Rozmowy: **${moved}**.`,
      compared ? `Zmiany u graczy: **${changed}** z ${compared}. Szczegóły są w kartotekach.` : '',
      questions.length ? `Czeka na odpowiedź: **${questions.length}** – ${links.join(', ')}${questions.length > links.length ? ' i inne' : ''}. `
        + 'Pytania są na tym kanale i odpowiedzieć może każdy, kto go widzi. Po odpowiedzi pytanie i screen znikają.' : '',
      failed ? `Nie udało się obsłużyć: **${failed}**. Spróbuj ponownie.` : '',
    ].filter(Boolean).join('\n'));
  }

  /** Sorts the whole channel: profile screenshots go to records, other messages to the discussion thread. */
  async run(interaction) {
    const channelId = interaction.channel?.id ?? interaction.channel_id;
    if (!this.store.lease(channelId, Date.now() + leaseTime)) return { busy: true };
    this.compared = new Map();
    let filed = 0;
    let failed = 0;
    let moved = 0;
    const unread = new Set();
    try {
      const history = [];
      for await (const message of this.records.channelHistory(channelId, this.token)) history.push(message);
      const present = new Set(history.map(({ id }) => id));
      const records = this.listRecords(history);
      for (const message of history.filter(message => this.hasScreenshots(message)).reverse()) {
        this.store.extend(channelId, Date.now() + leaseTime);
        try { filed += await updateChannel(channelId, () => this.sort(channelId, message, records, present)); }
        catch (error) {
          failed++;
          unread.add(message.id);
          this.logger.error('Record screenshot was not sorted:', error.message);
        }
      }
      const scope = this.records.panelScope(interaction.message);
      if (scope) {
        this.store.extend(channelId, Date.now() + leaseTime * 2);
        const result = await updateChannel(channelId, () => this.records.moveMessages(channelId, scope, null, interaction, this.token,
          message => unread.has(message.id) || this.store.isPending(channelId, message)));
        moved = result.moved;
        failed += result.skipped;
      }
      // Read last, so questions answered during the sort are not listed.
      const questions = history.flatMap(({ id }) => this.store.forMessage(channelId, id)).filter(({ state }) => state === 'asked')
        .map(({ name, prompt_id }) => ({ name, url: `https://discord.com/channels/${interaction.guild_id}/${channelId}/${prompt_id}` }));
      const compared = [...this.compared.values()].filter(({ before }) => before);
      const changed = compared.filter(({ before, after }) => compareEquipment(before.equipment, after.equipment).length);
      return { filed, moved, failed, questions, compared: compared.length, changed: changed.length };
    } finally { this.store.extend(channelId, 0); }
  }

  /** Returns how many screenshots of the message were filed. */
  async sort(channelId, message, records, present) {
    let filed = 0;
    const images = message.attachments.filter(isImage);
    for (const { id } of images) {
      const row = this.store.get(id);
      if (row?.state === 'asked' && !present.has(row.prompt_id)) this.store.reopen(id);
    }
    const readings = [];
    for (const image of images) {
      const known = this.store.get(image.id);
      readings.push(known ? { image, name: known.name, profile: true } : { image, ...await this.reader.read(await this.download(image, 'png')) });
    }
    for (const reading of readings) Object.assign(reading, this.match(channelId, reading.name, records));
    // Ordinary pictures are part of the conversation; the app uploads nothing but profiles.
    if (!readings.some(({ profile, record }) => profile || record) && !this.store.control.upload(message.id)) return filed;
    for (const { image, name, equipment } of readings) {
      if (equipment) this.store.rememberEquipment({ attachmentId: image.id, takenAt: sentAt(message), name, equipment });
    }
    for (const [index, { image, name, record, suggestion }] of readings.entries()) {
      const row = this.store.add({ attachmentId: image.id, channelId, messageId: message.id, name });
      if (row.state !== 'new') continue;
      if (record && await this.file(message, image, record)) { filed++; continue; }
      await this.ask(channelId, message, row, record ? undefined : suggestion, images.length > 1 ? index + 1 : 0);
    }
    await this.removeSorted(channelId, message);
    return filed;
  }

  match(channelId, name, records) {
    const learned = foldName(name) && this.store.alias(channelId, foldName(name));
    const record = learned && records.find(({ threadId }) => threadId === learned);
    return record ? { record } : matchRecord(name, records);
  }

  listRecords(history) {
    const records = [];
    for (const message of history) {
      const name = this.records.recordName(message, this.applicationId);
      if (!name) continue;
      const title = this.records.recordTitle(message.thread?.name);
      records.push({ threadId: message.id, name: title || name, names: [...new Set([name, title].filter(Boolean))] });
    }
    return records;
  }

  async download(image, format) {
    const url = new URL(format ? image.proxy_url : image.url);
    if (url.protocol !== 'https:' || !imageHosts.has(url.hostname)) throw new Error('Unexpected screenshot address');
    if (format) url.searchParams.set('format', format);
    const response = await this.request(url.href, { signal: AbortSignal.timeout(20000), redirect: 'error' });
    if (!response.ok) throw new Error(`Download screenshot HTTP ${response.status}`);
    const data = Buffer.from(await response.arrayBuffer());
    if (data.length > downloadLimit) throw new Error('Screenshot is too large');
    return data;
  }

  /** What the screenshot shows and the newest earlier state of the same player, or null when it shows no equipment. */
  async compare(image, { threadId, names }) {
    const after = this.store.equipment(image.id);
    if (!after) return null;
    // One record may keep several game accounts: "First/Second". Only screenshots of the same one are compared.
    const shared = names.some(name => name.includes('/'));
    const same = ({ name }) => !shared || nameSimilarity(after.name, name) >= 0.8;
    let before;
    try { before = await this.readPrevious(threadId, after.takenAt, same); }
    catch (error) {
      this.logger.error('Previous screenshot was not read:', error.message);
      before = this.store.previousEquipment(threadId, after.takenAt).find(same);
    }
    return { before, after };
  }

  /**
   * The newest earlier screenshot that is still in the record, so everyone can check the comparison; a deleted one does not count.
   * It is read again only when its stored reading is missing or older than the skills, pets and fairy.
   */
  async readPrevious(threadId, takenAt, same) {
    const response = await this.discord(`/channels/${threadId}/messages?limit=100`, 'GET');
    if (!response.ok) throw new Error(`Read player record HTTP ${response.status}`);
    const earlier = (await response.json()).map(message => ({ time: 1000 * Number(copiedAt.exec(message.content)?.[1] ?? 0) || sentAt(message),
      images: (message.attachments ?? []).filter(isImage) }))
      .filter(({ time, images }) => time < takenAt && images.length).sort((a, b) => b.time - a.time)
      .flatMap(({ time, images }) => images.map(image => ({ time, image })));
    let attempts = 0;
    for (const { time, image } of earlier) {
      const id = filedName.exec(image.filename ?? '')?.[1] ?? image.id;
      const stored = this.store.equipment(id);
      let found = stored;
      if (!stored?.equipment.skills) {
        if (++attempts > previousAttempts) break;
        const { profile, name, equipment } = await this.reader.read(await this.download(image, 'png'));
        if (profile && equipment) {
          found = { attachmentId: id, takenAt: time, name, equipment };
          this.store.rememberEquipment({ ...found, threadId });
        }
      }
      if (!found) continue;
      if (same(found)) return found;
    }
    return undefined;
  }

  /** Returns false when the record no longer exists. The original is removed later, once every copy is confirmed. */
  async file(message, image, record, chosenBy) {
    const { threadId } = record;
    if (!this.store.claim(image.id)) throw new Error('Screenshot is already being filed');
    try {
      const large = image.size > uploadLimit;
      const type = large ? 'jpeg' : /^image\/(\w+)/.exec(image.content_type)[1];
      const upload = this.store.control.upload(message.id);
      const comparison = await this.compare(image, record);
      const line = comparison ? recordLine(comparison.before, comparison.before && compareEquipment(comparison.before.equipment, comparison.after.equipment))
        : upload ? '🛡️ Nie udało się odczytać ekwipunku z tego screena' : '';
      const notes = chosenBy ? `Kartotekę wskazał(a): <@${chosenBy}>` : '';
      const text = `**Autor:** <@${upload?.author_id ?? message.author.id}> · <t:${sentAt(message) / 1000}:f>\n${upload ? '📱 Kontrola z aplikacji' : message.content ?? ''}`;
      const response = await this.discord(`/channels/${threadId}/messages`, 'POST', {
        content: `${text.slice(0, 1990 - notes.length).trim()}${notes ? `\n${notes}` : ''}`,
        files: [{ name: `screen-${image.id}.${type === 'jpeg' ? 'jpg' : type}`, contentType: `image/${type}`, data: await this.download(image, large ? 'jpeg' : null) }],
        allowed_mentions: allowedMentions, nonce: `s${image.id}`, enforce_nonce: true, flags: silent,
      });
      if (response.status === 404) { this.store.release(image.id); return false; }
      if (!response.ok) throw new Error(`Post screenshot to record HTTP ${response.status}`);
      this.store.finish(image.id, 'filed');
      if (line) await this.describe(threadId, image.id, line);
      if (comparison) {
        this.store.assignEquipment(image.id, threadId);
        // Several screenshots of one player in one sort: compare the newest with the state before the sort.
        const known = this.compared?.get(threadId);
        this.compared?.set(threadId, { before: known ? known.before : comparison.before, after: comparison.after });
      }
      return { line };
    } catch (error) {
      this.store.release(image.id);
      throw error;
    }
  }

  /** A message of its own, so the picture and the changes are easy to tell apart. The screenshot is already filed without it. */
  async describe(threadId, attachmentId, content) {
    let problem;
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        const response = await this.discord(`/channels/${threadId}/messages`, 'POST',
          { content, allowed_mentions: allowedMentions, nonce: `e${attachmentId}`, enforce_nonce: true, flags: silent });
        if (response.ok) return;
        problem = `HTTP ${response.status}`;
      } catch (error) { problem = error.message; }
    }
    this.logger.error('Equipment changes were not posted to the record:', problem);
  }

  async ask(channelId, message, row, suggestion, position) {
    const which = position ? ` (obraz ${position})` : '';
    const content = row.name
      ? `🔎 Na tym screenie${which} widzę nazwę **${escapeVacationReason(row.name.slice(0, 80))}**, ale nie mam pewności, do której kartoteki go dodać.${suggestion ? ` Najbliższa to **${escapeVacationReason(suggestion.name)}**.` : ''}`
      : `🔎 Nie udało mi się odczytać nazwy gracza z tego screena${which}.`;
    const button = (style, label, action) => ({ type: 2, style, label: label.slice(0, 80), custom_id: `records:${action}:${row.attachment_id}` });
    const response = await this.discord(`/channels/${channelId}/messages`, 'POST', {
      content, allowed_mentions: allowedMentions, // A repeated question needs its own nonce, or Discord returns the deleted one.
      nonce: row.prompt_id ? `q${BigInt(row.attachment_id).toString(36)}${Date.now().toString(36)}` : `q${row.attachment_id}`, enforce_nonce: true,
      message_reference: { type: 0, message_id: message.id, fail_if_not_exists: false },
      flags: silent,
      components: [{ type: 1, components: [
        ...(suggestion ? [button(1, `To ${suggestion.name}`, 'use')] : []),
        ...(row.name ? [button(suggestion ? 2 : 3, 'Utwórz kartotekę', 'create')] : []),
        button(2, row.name ? 'Popraw nazwę' : 'Wpisz nazwę', 'edit'),
        button(2, 'Zostaw na kanale', 'leave'),
      ] }],
    });
    if (!response.ok) throw new Error(`Ask about screenshot HTTP ${response.status}`);
    this.store.asked(row.attachment_id, (await response.json()).id, suggestion?.threadId);
  }

  async removeSorted(channelId, message) {
    const filed = this.store.forMessage(channelId, message.id).filter(({ state }) => state === 'filed').length;
    if (filed < message.attachments.length) return;
    const response = await this.discord(`/channels/${channelId}/messages/${message.id}`, 'DELETE');
    if (!response.ok && response.status !== 404) this.logger.error('Sorted screenshot was left in the channel: HTTP', response.status);
  }

  handle(interaction) {
    if (interaction.data.custom_id === sortButton) {
      if (!this.token) throw new UserInputError('Bot nie może teraz sortować screenów.');
      return { response: { type: 5, data: { flags: 64 } }, complete: () => this.sortChannel(interaction) };
    }
    const [, action, attachmentId] = buttonPattern.exec(interaction.data.custom_id);
    const channelId = interaction.channel?.id ?? interaction.channel_id;
    const row = this.store.get(attachmentId);
    if (!row || row.channel_id !== channelId || row.state !== 'asked') throw new UserInputError('Ten screen jest już obsłużony.');
    if (action === 'edit') return { type: 9, data: { title: 'Nazwa gracza', custom_id: `records:name:${attachmentId}`, components: [
      { type: 18, label: 'Nazwa gracza z gry', description: 'Screen trafi do tej kartoteki. Jeśli jej nie ma, zostanie utworzona.', component: {
        type: 4, style: 1, custom_id: 'player-name', required: true, min_length: 1, max_length: RecruitingCommands.maxNameLength,
        ...(row.name ? { value: row.name.slice(0, RecruitingCommands.maxNameLength) } : {}),
      } },
    ] } };
    const typed = interaction.data.components?.map(item => item.component).find(item => item?.custom_id === 'player-name')?.value;
    const name = (action === 'name' ? typed ?? '' : row.name).replace(/\s+/gu, ' ').trim().slice(0, RecruitingCommands.maxNameLength);
    if (['name', 'create'].includes(action) && !name) throw new UserInputError('Wpisz nazwę gracza.');
    return { response: { type: 5, data: { flags: 64 } }, complete: () => updateChannel(channelId, () => this.resolve(interaction, action, name, attachmentId)) };
  }

  /** Answering a question also clears away the conversation around it. */
  async resolve(interaction, action, name, attachmentId) {
    const result = await this.settle(interaction, action, name, attachmentId);
    const row = this.store.get(attachmentId);
    if (row.state === 'asked') return result;
    // A running sort moves the conversation itself when it ends.
    if (!this.store.lease(row.channel_id, Date.now() + leaseTime * 2)) return result;
    try {
      const { skipped } = await this.records.moveConversation(row.channel_id, interaction, this.token);
      if (skipped) this.logger.error('Messages left in the channel after an answer:', skipped);
    } catch (error) { this.logger.error('Conversation was not moved after an answer:', error.message); }
    finally { this.store.extend(row.channel_id, 0); }
    return result;
  }

  async settle(interaction, action, name, attachmentId) {
    const answer = content => ({ content, allowed_mentions: allowedMentions });
    const row = this.store.get(attachmentId);
    if (row.state !== 'asked') return answer('Ten screen jest już obsłużony.');
    const channelId = row.channel_id;
    const prompt = `/channels/${channelId}/messages/${row.prompt_id}`;
    if (action === 'leave') {
      this.store.finish(attachmentId, 'left');
      await this.discord(prompt, 'DELETE');
      return { dismissOriginal: true };
    }
    // Attachment links expire, so the original message is always read again.
    const response = await this.discord(`/channels/${channelId}/messages/${row.message_id}`, 'GET');
    if (response.status !== 404 && !response.ok) throw new Error(`Read screenshot message HTTP ${response.status}`);
    const message = response.ok ? await response.json() : null;
    const image = message?.attachments?.find(({ id }) => id === attachmentId);
    if (!image) {
      this.store.finish(attachmentId, 'left');
      await this.discord(prompt, 'DELETE');
      return answer('Tego screena nie ma już na kanale.');
    }
    const history = [];
    for await (const item of this.records.channelHistory(channelId, this.token)) history.push(item);
    const records = this.listRecords(history);
    let created = false;
    let threadId;
    if (action === 'use') {
      threadId = records.find(record => record.threadId === row.suggestion)?.threadId;
      if (!threadId) return answer('Tej kartoteki już nie ma. Wybierz „Popraw nazwę” albo „Utwórz kartotekę”.');
    } else {
      threadId = records.find(record => record.names.some(known => plainName(known) === plainName(name)))?.threadId;
      created = !threadId;
      threadId ??= await this.records.createThread(channelId, interaction.id, name, this.token);
    }
    const target = records.find(record => record.threadId === threadId) ?? { threadId, names: [name] };
    const filed = await this.file(message, image, target, interaction.member?.user?.id ?? interaction.user?.id);
    if (!filed) return answer('Tej kartoteki już nie ma. Spróbuj ponownie.');
    // The same misreading or old name goes straight to this record next time.
    if (foldName(row.name).length > 1) this.store.learn(channelId, foldName(row.name), threadId);
    await this.discord(prompt, 'DELETE');
    await this.removeSorted(channelId, message);
    if (created) {
      try { await this.records.repostPanel(channelId, interaction, this.token); }
      catch (error) { this.logger.error('Recruitment panel move failed:', error.message); }
    }
    if (filed.line) return answer(`Dodano do <#${threadId}>.\n${filed.line}`);
    return { dismissOriginal: true };
  }
}
