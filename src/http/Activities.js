import { createHash, createHmac, timingSafeEqual } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { UserInputError } from '../domain/UserInputError.js';
import { ActivityError } from './ActivityError.js';

const api = 'https://discord.com/api/v10';
const sessionMs = 12 * 3600000;
const snowflake = /^\d{17,20}$/;
const files = {
  'index.html': 'text/html; charset=utf-8',
  'app.js': 'text/javascript; charset=utf-8',
  'styles.css': 'text/css; charset=utf-8',
};

/**
 * Discord Activities served by the bot. They all belong to the bot's own Discord application, which the game Kuźnia uses too:
 * a bot button remembers its screen, and the start page (start-page/) asks for it here and sends the player on to /klan/<name>/ (a URL mapping to this server).
 * `settings` maps an activity name to { clientId, clientSecret, guildId }; an activity without settings does not exist.
 */
export class Activities {
  static names = ['dane', 'zarzad', 'raporty'];
  /** Buttons for the channel posts (ClanPanel); only configured activities get one. Never links: Discord answers those with a public invitation. */
  static buttons = { raporty: { label: 'Raporty', emoji: '📊' }, dane: { label: 'Moje dane', emoji: '✏️' }, zarzad: { label: 'Zarząd', emoji: '👑' } };

  /** Pictures shared by all activities: name on the page → file. */
  static icons = ['skill-ticket', 'mount-key', 'mount', 'hammer', 'pet-egg', 'shells', 'green-vial', 'red-vial', 'gem', 'coin'];

  /** `handlers` maps an activity name to an object with handle(method, route, session, body, manager). */
  constructor(settings = {}, { directory = new URL('../../dist/activities/', import.meta.url), request = fetch, clock = () => Date.now(), isManager = async () => false, handlers = {}, launches = null,
    icons = new URL('../../assets/game-icons/', import.meta.url) } = {}) {
    this.handlers = handlers;
    this.isManager = isManager;
    this.launches = launches;
    this.request = request;
    this.clock = clock;
    this.activities = new Map();
    for (const name of Activities.names) {
      const config = settings[name];
      if (!config) continue;
      if (!snowflake.test(config.clientId ?? '') || !snowflake.test(config.guildId ?? '') || typeof config.clientSecret !== 'string' || config.clientSecret.length < 16) {
        throw new Error(`Invalid settings of the activity "${name}".`);
      }
      const assets = new Map(Object.entries(files).map(([file, type]) => [file, { type, body: readFileSync(new URL(`${name}/${file}`, directory)) }]));
      // Discord's proxy ignores our no-cache and lets the app keep scripts for hours, so a changed file needs a new address.
      const page = assets.get('index.html');
      page.body = Buffer.from(page.body.toString('utf8').replace(/(src|href)="(app\.js|styles\.css)"/g, (_, attribute, file) =>
        `${attribute}="${file}?v=${createHash('sha256').update(assets.get(file).body).digest('hex').slice(0, 12)}"`));
      for (const icon of Activities.icons) assets.set(`icons/${icon}.png`, { type: 'image/png', body: readFileSync(new URL(`${icon}.png`, icons)), keep: true });
      this.activities.set(name, { name, ...config, assets });
    }
  }

  /** The private file beside the database: { clientId, clientSecret, guildId } of the bot's application and optionally `enabled`, a list of names. A missing or broken file must never stop the bot itself. */
  static fromFile(path, options) {
    try {
      const { enabled = Activities.names, ...application } = JSON.parse(readFileSync(path, 'utf8'));
      return new Activities(Object.fromEntries(enabled.map(name => [name, application])), options);
    }
    catch (error) {
      if (error.code !== 'ENOENT') console.error('Activities are disabled:', error.code ?? error.name);
      return new Activities({}, options);
    }
  }

  /** The private settings file lies beside the database unless ACTIVITIES_FILE says otherwise. */
  static path() { return process.env.ACTIVITIES_FILE || resolve(dirname(process.env.DATABASE_PATH || './data/bot.sqlite'), 'activities.json'); }

  has(name) { return this.activities.has(name); }

  links() {
    return Object.entries(Activities.buttons).filter(([name]) => this.activities.has(name))
      .map(([name, button]) => ({ name, ...button }));
  }

  /** The screen waiting for this channel, or null for the game. It only picks a page; every screen still signs the player in. */
  launch(query) {
    const guildId = query.get('guild_id') ?? '', channelId = query.get('channel_id') ?? '';
    if (!snowflake.test(guildId) || !snowflake.test(channelId)) return null;
    const screen = this.launches?.takeLaunch(guildId, channelId);
    return this.activities.has(screen) ? screen : null;
  }

  /**
   * The other screen this player has just asked for while `current` is open. It stays noted until that screen signs the player in,
   * because Discord may also restart the Activity, and then the start page needs it.
   */
  nextScreen(current, { guildId, userId }) {
    const next = this.launches?.playerLaunch(guildId, userId);
    if (!next) return { screen: null };
    if (next.screen === current) {
      if (next.age > 8000) this.launches.finishLaunch(guildId, userId, current);
      return { screen: null };
    }
    if (next.screen === 'kuznia') this.launches.finishLaunch(guildId, userId, 'kuznia'); // The game does not confirm it.
    else if (!this.activities.has(next.screen)) return { screen: null };
    return { id: next.id, screen: next.screen };
  }

  /** Asked on every request, never kept in the session: a removed role stops working at once. No answer means no access. */
  async manager({ guildId, userId }) {
    try { return await this.isManager(guildId, userId) === true; }
    catch (error) { console.error('Management check failed:', error.code ?? error.name); return false; }
  }

  /** Answers requests below /activity/<name>; returns false for every other path. */
  async receive(request, response, path, send) {
    const match = /^(?:\/discord\/botyslaw-smith)?\/activity\/([a-z]+)(?:\/(.*))?$/.exec(path);
    if (!match) {
      // A file name on purpose: the host limits quick requests to addresses without one.
      if (!/^(?:\/discord\/botyslaw-smith)?\/activity\/launch\.json$/.test(path)) return false;
      if (request.method !== 'POST') send(response, 405, { error: 'method' });
      else send(response, 200, { screen: this.launch(new URL(request.url, 'http://localhost').searchParams) });
      return true;
    }
    const activity = this.activities.get(match[1]);
    const target = match[2] || 'index.html';
    try {
      if (!activity) throw new ActivityError(404, 'not-found');
      const asset = activity.assets.get(target);
      if (asset) {
        if (request.method !== 'GET') throw new ActivityError(405, 'method');
        response.writeHead(200, {
          'Content-Type': asset.type, 'Content-Length': asset.body.length, 'Cache-Control': asset.keep ? 'public, max-age=604800' : 'no-cache',
          'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer',
          'Content-Security-Policy': "default-src 'none'; script-src 'self'; style-src 'self'; style-src-attr 'unsafe-inline'; connect-src 'self'; img-src 'self' https://cdn.discordapp.com; "
            + "base-uri 'none'; form-action 'none'; frame-ancestors 'self' https://discord.com https://*.discord.com https://*.discordsays.com",
        });
        response.end(asset.body);
      } else if (target === 'api/config' && request.method === 'GET') send(response, 200, { clientId: activity.clientId });
      else if (target === 'api/session' && request.method === 'POST') send(response, 200, await this.signIn(activity, await this.body(request)));
      else if (target === 'api/launch.json' && request.method === 'GET') send(response, 200, this.nextScreen(new URL(request.url, 'http://localhost').searchParams.get('from') === 'kuznia' ? 'kuznia' : activity.name, this.session(activity, request.headers.authorization)));
      else if (target === 'api/me' && request.method === 'GET') {
        const session = this.session(activity, request.headers.authorization);
        send(response, 200, { userId: session.userId, name: session.name, manager: await this.manager(session) });
      } else {
        const handler = target.startsWith('api/') ? this.handlers[activity.name] : null;
        if (!handler || !['GET', 'POST'].includes(request.method)) throw new ActivityError(404, 'not-found');
        const session = this.session(activity, request.headers.authorization);
        const body = request.method === 'POST' ? await this.body(request, handler.bodyLimit) : null;
        const result = await handler.handle(request.method, target.slice(4), session, body, () => this.manager(session));
        if (!result) throw new ActivityError(404, 'not-found');
        send(response, 200, result);
      }
    } catch (error) {
      // Only messages written for people leave the server; everything else is a code.
      if (error instanceof UserInputError) send(response, 400, { error: 'invalid', message: error.message });
      else {
        const known = error instanceof ActivityError;
        if (!known) console.error('Activity request failed:', error.code ?? error.name);
        send(response, known ? error.status : 502, { error: known ? error.code : 'unavailable' });
      }
    }
    return true;
  }

  async body(request, limit = 16384) {
    const chunks = [];
    let size = 0;
    for await (const chunk of request) {
      size += chunk.length;
      if (size > limit) throw new ActivityError(413, 'too-large');
      chunks.push(chunk);
    }
    try { return JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch { throw new ActivityError(400, 'bad-json'); }
  }

  /** The player always comes from Discord, never from the page. Only members of the clan server get a session. */
  async signIn(activity, body) {
    const code = body?.code;
    if (typeof code !== 'string' || !code || code.length > 200) throw new ActivityError(400, 'bad-code');
    const options = { redirect: 'error', signal: AbortSignal.timeout(8000) };
    const exchange = await this.request(`${api}/oauth2/token`, {
      ...options, method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ client_id: activity.clientId, client_secret: activity.clientSecret, grant_type: 'authorization_code', code }),
    });
    if (!exchange.ok) {
      console.warn('Activity sign-in rejected by Discord:', exchange.status);
      throw new ActivityError(401, 'discord-token');
    }
    const { access_token: accessToken } = await exchange.json();
    if (typeof accessToken !== 'string' || !accessToken) throw new ActivityError(401, 'discord-token');
    const lookup = await this.request(`${api}/users/@me/guilds/${activity.guildId}/member`, { ...options, headers: { Authorization: `Bearer ${accessToken}` } });
    if (lookup.status === 404) throw new ActivityError(403, 'not-a-member');
    if (!lookup.ok) throw new ActivityError(502, 'discord-unavailable');
    const { nick, user } = await lookup.json();
    if (!snowflake.test(user?.id ?? '')) throw new ActivityError(502, 'discord-unavailable');
    // The game signs in here only to ask for the next screen, so nothing has been opened yet.
    if (body.from !== 'kuznia') this.launches?.finishLaunch(activity.guildId, user.id, activity.name);
    const name = String(nick || user.global_name || user.username).slice(0, 32);
    return { accessToken, session: this.issue(activity, { userId: user.id, name }), name };
  }

  // Signed instead of stored: the host may run several workers, and sessions survive a restart.
  sign(activity, payload) {
    return createHmac('sha256', activity.clientSecret).update(`activity-session:${activity.name}:${payload}`).digest();
  }

  issue(activity, player) {
    const payload = Buffer.from(JSON.stringify({ ...player, guildId: activity.guildId, expires: this.clock() + sessionMs })).toString('base64url');
    return `${payload}.${this.sign(activity, payload).toString('base64url')}`;
  }

  session(activity, authorization) {
    const [, payload, signature] = /^Bearer ([\w-]{1,1000})\.([\w-]{43})$/.exec(authorization ?? '') ?? [];
    if (!payload || !timingSafeEqual(Buffer.from(signature, 'base64url'), this.sign(activity, payload))) throw new ActivityError(401, 'unauthorized');
    const session = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'));
    if (session.expires <= this.clock() || session.guildId !== activity.guildId) throw new ActivityError(401, 'unauthorized');
    return session;
  }
}
