import { createHash } from 'node:crypto';
import { Navigation } from './Navigation.js';
import { discordMessageBody } from '../http/DiscordMessageBody.js';
import { reportPng } from './ReportImages.js';

/** The Sunday war list (with enemy tech) on the reminder channel, with an @everyone ping or silently. */
export class WarAnnouncement {
  constructor(database, token, { request = fetch, logger = console } = {}) {
    this.database = database; this.token = token; this.request = request; this.logger = logger;
  }

  /** `intro` is management's own text, right under the headline. */
  static message(updated = false, quiet = false, intro = '') {
    const content = updated
      ? '@everyone\n**🔄 Lista wojenna została zaktualizowana!**\nZarząd odświeżył listę na tę wojnę — przydziały mogły się zmienić. Sprawdź swojego przeciwnika ponownie: **/start → Lista wojenna** albo **/report war-list**.'
      : '@everyone\n**⚔️ Lista wojenna na tę wojnę jest gotowa!**\n'
      + 'Lista jest aktualna: policzona z bonusami technologii obu klanów i **każdy ma przypisanego przeciwnika**. Zmienić ją może tylko zarząd.\n'
      + 'Sprawdź swojego przeciwnika: **/start → Lista wojenna** albo **/report war-list**.';
    const [ping, headline, ...rest] = content.split('\n');
    return { content: [...(quiet ? [] : [ping]), headline, ...(intro ? [intro, ''] : []), ...rest].join('\n'), allowed_mentions: { parse: quiet ? [] : ['everyone'] }, components: Navigation.welcome() };
  }

  /** Returns true when posted. No channel or token: nothing to do. Never throws. `quiet` mentions nobody and makes no sound; `same` is the unchanged list sent once more. */
  async send(guildId, warDay, update = null, list = [], { quiet = false, same = false, intro = '' } = {}) {
    const channel = this.database.reminderChannel(guildId);
    if (!channel || !this.token) return false;
    try {
      // The ping, then the list itself (pictures, then every page of text, no buttons) so it can be read without /report.
      for (const [part, payload] of [WarAnnouncement.message(!!update && !same, quiet, intro), ...list].entries()) {
        // Same guild, war day and part → same nonce, so a retried upload cannot post twice.
        const nonce = createHash('sha256').update(`${guildId}:war-list:${warDay}${update ? `:update:${update}` : ''}:${part}`).digest('hex').slice(0, 24);
        const send = async (data) => {
          const body = discordMessageBody({ ...data, ...(quiet ? { flags: (data.flags ?? 0) | 4096 } : {}), nonce, enforce_nonce: true });
          const post = () => this.request(`https://discord.com/api/v10/channels/${channel}/messages`, {
            ...body, method: 'POST', headers: { Authorization: `Bot ${this.token}`, ...body.headers },
            signal: AbortSignal.timeout(15000), redirect: 'error',
          });
          const response = await post();
          if (response.status !== 429) return response;
          // Several messages in a row can reach Discord's limit for one channel.
          const seconds = Number((await response.json().catch(() => ({}))).retry_after) || 1;
          await new Promise(done => setTimeout(done, Math.min(seconds, 10) * 1000 + 100));
          return post();
        };
        // A picture that cannot be drawn or attached is left out: the text below has every pair.
        const image = payload.picture && await reportPng(`lista-wojenna-${part}.png`, payload.picture, this.logger);
        if (payload.picture && !image) continue;
        const response = await send(image ? { allowed_mentions: { parse: [] }, files: [image] } : payload);
        if (image && [400, 403, 413].includes(response.status)) continue;
        if (!response.ok) { this.logger.error('War list announcement failed: HTTP', response.status); return false; }
      }
      return true;
    } catch (error) {
      this.logger.error('War list announcement failed:', error.code ?? error.name);
      return false;
    }
  }
}
