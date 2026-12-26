import { UserInputError } from '../domain/UserInputError.js';
import { ActivityError } from '../http/ActivityError.js';
import { PlayerResources } from '../storage/PlayerResources.js';

const costs = ['skill_cost_x5', 'mount_cost'];
const fields = ['skill_tickets', 'mount_keys', 'mounts', 'hammers', 'pets', ...costs, 'green_vials', 'gems', 'red_vials', 'shells', 'coins'];

/** Server side of the activity "Moje dane": everyone reads and writes only their own numbers. */
export class PlayerData {
  constructor(database, scoring, { mobile = null, membership = async () => 'member', clock = () => new Date() } = {}) {
    Object.assign(this, { database, scoring, mobile, membership, clock });
  }

  async handle(method, route, session, body) {
    // The open form asks for `data.json` every few seconds: the host limits quick requests to addresses without a file name.
    if (method === 'GET' && (route === 'data' || route === 'data.json')) return this.load(session);
    if (method === 'POST' && route === 'data') return this.save(session, body);
    if (method === 'POST' && route === 'phone') return this.pair(session);
    if (method === 'POST' && route === 'phone/revoke') return this.revoke(session);
    return null;
  }

  load({ guildId, userId, name }) {
    const now = this.clock();
    const { tech } = this.database.snapshot(guildId, now);
    const player = this.database.profile(guildId, userId);
    const { calendar } = this.database;
    const cycle = calendar.cycle(now);
    const today = [1, 2, 3, 4, 5, 6].find(day => calendar.status(cycle, day, now) === 'current') ?? 0;
    return { name, week: cycle.id, today, tech, updatedAt: player?.updated_at ?? null,
      values: Object.fromEntries(fields.map(field => [field, player?.[field] ?? null])) };
  }

  async save(session, body) {
    const values = body?.values;
    if (!values || typeof values !== 'object' || Array.isArray(values)) throw new ActivityError(400, 'bad-request');
    for (const [field, value] of Object.entries(values)) {
      if (!fields.includes(field)) throw new ActivityError(400, 'bad-request');
      if (!Number.isSafeInteger(value) || value < (costs.includes(field) ? 1 : 0)) throw new UserInputError('Wpisz liczby całkowite od zera, a koszty większe od zera.');
    }
    // A session lasts for hours; a person who left the server in the meantime may no longer write.
    const membership = await this.membership(session.guildId, session.userId).catch(() => 'unknown');
    if (membership === 'gone') throw new ActivityError(403, 'not-a-member');
    const now = this.clock();
    const { tech } = this.database.snapshot(session.guildId, now);
    // The weekly reset cleared the numbers this page was comparing with.
    if (body.week !== this.database.calendar.cycle(now).id) throw new ActivityError(409, 'new-week');
    // `base` holds what the page was showing. A scan saved in the meantime is never overwritten before the player has seen it.
    const current = this.database.profile(session.guildId, session.userId), base = body.base ?? {};
    if (Object.entries(values).some(([field, value]) => {
      const stored = current?.[field] ?? null;
      return Object.hasOwn(base, field) && base[field] !== stored && value !== stored;
    })) throw new ActivityError(409, 'changed');
    PlayerResources.save(this.database, this.scoring, session, values, now, tech);
    return this.load(session);
  }

  /** Same rule as /mobile: only clan members and management may connect the scanner. */
  async pair({ guildId, userId, name }) {
    if (!this.mobile) throw new ActivityError(404, 'not-found');
    if (await this.membership(guildId, userId) !== 'member') throw new UserInputError('Botysław Skaner jest tylko dla członków klanu. Poproś zarząd o rolę klanową.');
    return { code: this.mobile.code(guildId, userId, name), minutes: 10 };
  }

  revoke({ guildId, userId }) {
    if (!this.mobile) throw new ActivityError(404, 'not-found');
    this.mobile.revoke(guildId, userId);
    return { revoked: true };
  }
}
