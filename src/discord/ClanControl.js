import { UserInputError } from '../domain/UserInputError.js';
import { RecordScreenshots } from './RecordScreenshots.js';

const discordEpoch = 1420070400000;
const imagesPerMessage = 10;
/** Discord refuses a larger message on a server without boosts. */
const messageLimit = 9 * 1024 * 1024;
/** The message appears without a notification. */
const silent = 1 << 12;

/** Receives a clan check from the phone app: posts each screenshot on the chosen channel and sorts them on request. */
export class ClanControl {
  static maxImage = 4 * 1024 * 1024;

  constructor(store, token, { applicationId, clock = () => Date.now(), logger = console, ...options } = {}) {
    this.store = store;
    this.applicationId = applicationId;
    this.clock = clock;
    this.logger = logger;
    // Each sort keeps its own comparisons, so every use gets a new instance.
    this.screenshots = () => new RecordScreenshots(store, token, { applicationId, logger, ...options });
    this.uploads = new Map();
  }

  channel(guildId) {
    const channelId = this.store.control.channel(guildId);
    if (!channelId) throw new UserInputError('Najpierw wybierz „Kanał kontroli” na Discordzie w /setup.');
    return channelId;
  }

  /** Lets the app check everything before it walks through the whole clan. */
  async describe(guildId) {
    const response = await this.screenshots().discord(`/channels/${this.channel(guildId)}`, 'GET');
    if ([403, 404].includes(response.status)) throw new UserInputError('Bot nie widzi kanału kontroli. Sprawdź jego uprawnienia albo wybierz inny kanał w /setup.');
    if (!response.ok) throw new Error(`Read check channel HTTP ${response.status}`);
    return { status: 'ready', channel: (await response.json()).name ?? '' };
  }

  /**
   * Sending the same player and revision again returns the first result, so a lost reply never posts a screenshot twice.
   * A higher revision replaces the player's screenshot.
   */
  upload(device, session, player, image, revision = 0) {
    return this.inOrder(session, async () => {
      this.channel(device.guild_id);
      const { control } = this.store;
      const posted = control.uploaded(session, player);
      if (posted?.revision >= revision) return { status: 'saved' };
      if (control.run(session)) throw new UserInputError('Ta kontrola została już wysłana.');
      if (image.length < 1000 || image.readUInt16BE(0) !== 0xffd8) throw new UserInputError('Nieprawidłowy obraz.');
      if (posted) {
        if (await this.replace(device, posted, image, revision)) return { status: 'saved' };
        control.removeUpload(session, player);
      }
      control.addImage({ session, player, image, revision, now: this.clock() });
      await this.post(device, session, false);
      return { status: 'saved' };
    });
  }

  /** Swaps one picture of a posted message. Returns false when somebody has already removed or sorted it. */
  async replace(device, { session, player, author_id: authorId, message_id: messageId }, image, revision) {
    const path = `/channels/${this.channel(device.guild_id)}/messages/${messageId}`;
    const screenshots = this.screenshots();
    const current = await screenshots.discord(path, 'GET');
    if (current.status === 404) return false;
    if (!current.ok) throw new Error(`Read check screenshots HTTP ${current.status}`);
    const { attachments } = await current.json();
    const name = `kontrola-${player}.jpg`;
    if (!attachments.some(({ filename }) => filename === name)) return false;
    const response = await screenshots.discord(path, 'PATCH', {
      attachments: attachments.filter(({ filename }) => filename !== name).map(({ id }) => ({ id })),
      files: [{ name, contentType: 'image/jpeg', data: image }], allowed_mentions: { parse: [] },
    });
    if (response.status === 404) return false;
    if (!response.ok) throw new Error(`Replace check screenshot HTTP ${response.status}`);
    this.store.control.addUpload({ session, player, authorId, messageId, revision });
    return true;
  }

  /** One request of a check at a time, so two never post the same screenshots. */
  async inOrder(session, action) {
    const work = (this.uploads.get(session) ?? Promise.resolve()).catch(() => {}).then(action);
    this.uploads.set(session, work);
    try { return await work; }
    finally { if (this.uploads.get(session) === work) this.uploads.delete(session); }
  }

  /** Posts waiting screenshots in silent messages of up to ten; an incomplete one only when `rest` is set. */
  async post(device, session, rest) {
    const { control } = this.store;
    for (;;) {
      const batch = [];
      let size = 0;
      let full = false;
      for (const item of control.waitingImages(session)) {
        if (batch.length === imagesPerMessage || (batch.length && size + item.image.length > messageLimit)) { full = true; break; }
        batch.push(item);
        size += item.image.length;
      }
      if (!batch.length || !(rest || full || batch.length === imagesPerMessage)) return;
      const response = await this.screenshots().discord(`/channels/${this.channel(device.guild_id)}/messages`, 'POST', {
        content: `📱 Kontrola · <@${device.user_id}>`, allowed_mentions: { parse: [] }, flags: silent,
        files: batch.map(({ player, image }) => ({ name: `kontrola-${player}.jpg`, contentType: 'image/jpeg', data: Buffer.from(image) })),
        nonce: `c${session.replaceAll('-', '').slice(0, 17)}${batch[0].player}r${batch[0].revision}`, enforce_nonce: true,
      });
      if ([403, 404].includes(response.status)) throw new UserInputError('Bot nie może pisać na kanale kontroli. Sprawdź jego uprawnienia.');
      if (!response.ok) throw new Error(`Post check screenshots HTTP ${response.status}`);
      const { id: messageId } = await response.json();
      for (const { player, revision } of batch) {
        control.addUpload({ session, player, authorId: device.user_id, messageId, revision });
        control.removeImage(session, player);
      }
    }
  }

  /** Answers at once; the app asks for the result, which also keeps the hosting process awake. */
  start(device, session) {
    const channelId = this.channel(device.guild_id);
    const current = this.store.control.run(session) && this.status(device, session);
    if (current && current.state !== 'failed') return current;
    const save = (state, result) => this.store.control.saveRun({ session, guildId: device.guild_id, authorId: device.user_id, state, result, now: this.clock() });
    save('running', { channelId });
    void this.inOrder(session, () => this.post(device, session, true)).then(() => this.sort(device, channelId)).then(result => result.busy
      ? save('failed', { error: 'Sortowanie na tym kanale właśnie trwa. Spróbuj za chwilę.' }) : save('done', result))
      .catch(error => {
        this.logger.error('Clan check sort failed:', error.message);
        save('failed', { error: error instanceof UserInputError ? error.message : 'Sortowanie się nie udało. Spróbuj ponownie.' });
      });
    return this.status(device, session);
  }

  async sort(device, channelId) {
    const screenshots = this.screenshots();
    const interaction = { id: String(BigInt(this.clock() - discordEpoch) << 22n), application_id: this.applicationId, guild_id: device.guild_id, channel_id: channelId };
    interaction.message = await screenshots.records.currentPanel(channelId, interaction, screenshots.token);
    return screenshots.run(interaction);
  }

  status(device, session) {
    const run = this.store.control.run(session);
    if (!run || run.guild_id !== device.guild_id) throw new UserInputError('Nie znaleziono tej kontroli.');
    // The hosting process may have been restarted in the middle of a sort; nothing would finish it.
    if (run.state === 'running' && !this.store.isSorting(run.result.channelId) && this.clock() - run.updated_at > 30000) {
      return { state: 'failed', error: 'Sortowanie zostało przerwane. Uruchom je ponownie.' };
    }
    const { filed, moved, failed, questions, compared, changed, error } = run.result;
    return run.state === 'done' ? { state: 'done', filed, moved, failed, questions: questions.length, compared, changed }
      : run.state === 'failed' ? { state: 'failed', error } : { state: 'running' };
  }
}
