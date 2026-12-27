import { ClanControl } from '../discord/ClanControl.js';
import { WarReport } from '../discord/WarReport.js';
import { UserInputError } from '../domain/UserInputError.js';
import { WarLists } from './WarLists.js';
import { ClanRankings } from './ClanRankings.js';
import { SharedLearning } from './SharedLearning.js';
import { SharedProfiles } from './SharedProfiles.js';
import { ScanDiagnostics } from './ScanDiagnostics.js';
import { Supporters } from './Supporters.js';
import { DeviceLogs } from './DeviceLogs.js';
import { PetDiagnosticClip } from './PetDiagnosticClip.js';
import { ServerExport } from './ServerExport.js';
import { ClanTech } from '../domain/ClanTech.js';
import { createHash, randomBytes } from 'node:crypto';

const digest = value => createHash('sha256').update(value).digest('hex');
const pairingAlphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const fields = ['skill_tickets', 'mount_keys', 'hammers', 'pets', 'mounts', 'skill_cost_x5', 'mount_cost'];
// Sent by app 1.5.1+ when scanned (each optional): green/red vials, gems, shells, coins — shown only, never scored.
const extras = ['green_vials', 'gems', 'red_vials', 'shells', 'coins'];

/** Seconds a confirmed clan membership is trusted before Discord is asked again. */
const membershipCacheMs = 10 * 60000;

export class MobileError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}

/** Device credentials are scoped to one Discord member and guild; only hashes are persisted. */
export class MobileSync {
  constructor(database, scoring, { clock = () => Date.now(), announcer = null, isManager = async () => false, membership = async () => 'member', diagnosticsDirectory = null,
    supportersPath = new URL('../../config/supporters.json', import.meta.url), petClipTesterId = null, control = null } = {}) {
    this.database = database;
    this.announcer = announcer;
    this.isManager = isManager;
    this.membership = membership;
    this.members = new Map();
    this.control = control;
    this.scoring = scoring;
    this.clock = clock;
    this.warLists = new WarLists(database,clock);
    this.clanRankings = new ClanRankings(database,clock);
    this.learning = new SharedLearning(database,clock);
    this.sharedProfiles = new SharedProfiles(database,clock);
    this.diagnostics = new ScanDiagnostics(database,clock,diagnosticsDirectory);
    this.supporters = new Supporters(supportersPath);
    this.deviceLogs = new DeviceLogs(diagnosticsDirectory);
    this.petClip = new PetDiagnosticClip(diagnosticsDirectory, petClipTesterId);
    this.serverExport = new ServerExport(database, diagnosticsDirectory);
    this.serverExport.safeWrite(); // ranking data present before this version becomes files at startup
    this.limits = new Map();
    database.db.exec(`
      CREATE TABLE IF NOT EXISTS mobile_pairings(hash TEXT PRIMARY KEY,guild_id TEXT NOT NULL,user_id TEXT NOT NULL,name TEXT NOT NULL,expires INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS mobile_devices(hash TEXT PRIMARY KEY,guild_id TEXT NOT NULL,user_id TEXT NOT NULL,name TEXT NOT NULL,expires INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS mobile_requests(device TEXT NOT NULL,id TEXT NOT NULL,response TEXT NOT NULL,expires INTEGER NOT NULL,PRIMARY KEY(device,id));
    `);
  }

  prune() {
    const now = this.clock();
    for (const table of ['mobile_pairings', 'mobile_devices', 'mobile_requests']) this.database.db.prepare(`DELETE FROM ${table} WHERE expires<=?`).run(now);
  }

  code(guildId, userId, name) {
    this.prune();
    let code;
    this.database.transaction(() => {
      // 32 symbols divide 256 exactly: six uniformly random characters, without modulo bias.
      for (let attempt = 0; attempt < 16; attempt++) {
        code = [...randomBytes(6)].map(value => pairingAlphabet[value & 31]).join('');
        if (!this.database.db.prepare('SELECT 1 FROM mobile_pairings WHERE hash=?').get(digest(code))) break;
        code = null;
      }
      if (!code) throw new MobileError(503, 'Spróbuj wygenerować kod ponownie.');
      this.database.db.prepare('DELETE FROM mobile_pairings WHERE guild_id=? AND user_id=?').run(guildId, userId);
      this.database.db.prepare('INSERT INTO mobile_pairings VALUES(?,?,?,?,?)').run(digest(code), guildId, userId, name, this.clock() + 600000);
    });
    return code;
  }

  revoke(guildId, userId) {
    this.database.transaction(() => {
      this.database.db.prepare('DELETE FROM mobile_requests WHERE device IN (SELECT hash FROM mobile_devices WHERE guild_id=? AND user_id=?)').run(guildId, userId);
      for (const table of ['mobile_devices', 'mobile_pairings']) this.database.db.prepare(`DELETE FROM ${table} WHERE guild_id=? AND user_id=?`).run(guildId, userId);
    });
  }

  rateLimit(address, route) {
    const now = this.clock();
    for (const [key, value] of this.limits) if (value.until <= now) this.limits.delete(key);
    const key = `${address}:${route}`;
    if (!this.limits.has(key)) {
      if (this.limits.size >= 4096) throw new MobileError(429, 'Spróbuj ponownie za chwilę.');
      this.limits.set(key, { count: 0, until: now + 60000 });
    }
    if (++this.limits.get(key).count > (route === 'pair' ? 10 : 60)) throw new MobileError(429, 'Za dużo prób. Poczekaj minutę.');
  }

  pair(body) {
    if (!body || Object.keys(body).length !== 1 || typeof body.code !== 'string' || !/^(?:[A-HJ-NP-Za-hj-np-z2-9]{6}|[A-Fa-f0-9]{32})$/.test(body.code)) throw new MobileError(400, 'Nieprawidłowy kod połączenia.');
    this.prune();
    const token = randomBytes(32).toString('base64url');
    const expires = this.clock() + 90 * 86400000;
    const account = this.database.transaction(() => {
      const row = this.database.db.prepare('SELECT * FROM mobile_pairings WHERE hash=? AND expires>?').get(digest(body.code.toUpperCase()), this.clock());
      if (!row) throw new MobileError(401, 'Kod wygasł albo został już użyty. Wygeneruj nowy przez /mobile pair.');
      this.database.db.prepare('DELETE FROM mobile_pairings WHERE hash=?').run(row.hash);
      // One active device per account. Pairing again revokes the old device.
      this.database.db.prepare('DELETE FROM mobile_devices WHERE guild_id=? AND user_id=?').run(row.guild_id, row.user_id);
      this.database.db.prepare('INSERT INTO mobile_devices VALUES(?,?,?,?,?)').run(digest(token), row.guild_id, row.user_id, row.name, expires);
      return row;
    });
    return { token, name: account.name, expires_at: new Date(expires).toISOString() };
  }

  authenticate(authorization) {
    if (typeof authorization !== 'string' || !/^Bearer [A-Za-z0-9_-]{43}$/.test(authorization)) throw new MobileError(401, 'Połącz telefon z Discordem ponownie.');
    const device = this.database.db.prepare('SELECT * FROM mobile_devices WHERE hash=? AND expires>?').get(digest(authorization.slice(7)), this.clock());
    if (!device) throw new MobileError(401, 'Połączenie wygasło lub zostało cofnięte.');
    return device;
  }

  /**
   * The app works only for current clan members (user decision 2026-12-05): a device whose owner left the Discord
   * server, or no longer has a clan role, is disconnected at its next request. A confirmed membership is cached for ten
   * minutes; when Discord cannot be reached the request is allowed, so a Discord outage does not lock the clan out.
   */
  async checkMember(device) {
    const now = this.clock();
    if ((this.members.get(device.hash) ?? 0) > now) return device;
    let state;
    try { state = await this.membership(device.guild_id, device.user_id); }
    catch { return device; }
    if (state === 'member') {
      if (this.members.size >= 4096) this.members.clear();
      this.members.set(device.hash, now + membershipCacheMs);
      return device;
    }
    this.members.delete(device.hash);
    this.revoke(device.guild_id, device.user_id);
    throw new MobileError(401, state === 'gone'
      ? 'Nie ma Cię już na serwerze klanu. Telefon został odłączony.'
      : 'Aplikacja jest tylko dla członków klanu. Telefon został odłączony.');
  }

  update(authorization, body) {
    const device = this.authenticate(authorization);
    if (!body || Object.keys(body).sort().join(',') !== 'observed_at,request_id,values' ||
        typeof body.request_id !== 'string' || !/^[a-f0-9-]{36}$/i.test(body.request_id) ||
        typeof body.observed_at !== 'string' || !Number.isFinite(Date.parse(body.observed_at)) ||
        Math.abs(this.clock() - Date.parse(body.observed_at)) > 30 * 60000) throw new MobileError(400, 'Skan jest nieprawidłowy lub ma ponad 30 minut.');
    const values = body.values;
    if (!values || typeof values !== 'object' || Array.isArray(values) || !fields.every(key => key in values) || Object.keys(values).some(key => !fields.includes(key) && !extras.includes(key))) throw new MobileError(400, 'Wymagane jest siedem wartości zasobów i kosztów.');
    for (const key of [...fields, ...extras.filter(key => key in values)]) if (!Number.isSafeInteger(values[key]) || values[key] < 0 || values[key] > 9_000_000_000_000 ||
      (['skill_cost_x5', 'mount_cost'].includes(key) && values[key] === 0)) throw new MobileError(400, 'Nieprawidłowa wartość zasobu lub kosztu.');
    const previous = this.database.db.prepare('SELECT response FROM mobile_requests WHERE device=? AND id=? AND expires>?').get(device.hash, body.request_id, this.clock());
    if (previous) return JSON.parse(previous.response);
    const now = new Date(this.clock());
    const snapshot = this.database.snapshot(device.guild_id, now);
    try { this.scoring.player(values, snapshot.tech); }
    catch { throw new MobileError(400, 'Wartości przekraczają obsługiwany zakres punktów.'); }
    const result = { status: 'saved', name: device.name, updated_at: now.toISOString() };
    try {
      this.database.update(device.guild_id, device.user_id, device.name, values, now, () => {
        this.authenticate(authorization);
        this.database.db.prepare('INSERT INTO mobile_requests VALUES(?,?,?,?)').run(device.hash, body.request_id, JSON.stringify(result), this.clock() + 86400000);
      });
    } catch (error) {
      const concurrent = this.database.db.prepare('SELECT response FROM mobile_requests WHERE device=? AND id=? AND expires>?').get(device.hash, body.request_id, this.clock());
      if (concurrent) return JSON.parse(concurrent.response);
      throw error;
    }
    this.prune();
    return result;
  }

  /** The official list for the announcement: pictures (`{ picture: svg }`) first, then the text messages (empty if it cannot be rendered). */
  listMessages(guildId) {
    try { const row = this.warLists.official(guildId); return row ? [...WarReport.pictures(row).map(picture => ({ picture })), ...WarReport.channelMessages(row)] : []; }
    catch { return []; }
  }

  async receivePetClip(request) {
    if (!this.petClip.enabled) throw new MobileError(404, 'Nagrania testowe są wyłączone.');
    if (!this.petClip.allows(this.authenticate(request.headers.authorization))) {
      throw new MobileError(403, 'Wysyłka nagrania jest dostępna tylko dla testera.');
    }
    if (request.method === 'GET') return { status: 'available' };
    if (request.method !== 'POST') throw new MobileError(405, 'Method not allowed');
    if (request.headers['content-type'] !== 'application/octet-stream') throw new MobileError(415, 'Binary clip required');
    const session = request.headers['x-botyslaw-session'];
    const build = request.headers['x-botyslaw-build'];
    const width = Number(request.headers['x-botyslaw-width']);
    const height = Number(request.headers['x-botyslaw-height']);
    const pitch = Number(request.headers['x-botyslaw-pitch']);
    const size = Number(request.headers['content-length']);
    if (!Number.isSafeInteger(size) || size <= 0) throw new MobileError(400, 'Invalid clip length');
    if (size > PetDiagnosticClip.MAX_BYTES) throw new MobileError(413, 'Clip is too large');
    const frameSize = 8 + width * height;
    if (typeof session !== 'string' || !/^[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}$/i.test(session) ||
        typeof build !== 'string' || !/^\d{1,10}$/.test(build) ||
        !Number.isInteger(width) || width < 1 || width > 360 ||
        !Number.isInteger(height) || height < 1 || height > 640 ||
        !Number.isFinite(pitch) || pitch < 1 || pitch > 640 || size % frameSize !== 0) {
      throw new MobileError(400, 'Invalid clip metadata');
    }
    if (this.petClip.busy) throw new MobileError(409, 'Trwa wysyłka innego nagrania.');
    await this.petClip.save(request, { version: 1, session, build, width, height, pitch, frames: size / frameSize }, size);
    return { status: 'saved' };
  }

  /** Clan checks: management only, with the role read live from Discord. */
  async receiveControl(request, action) {
    if (request.method !== 'POST') throw new MobileError(405, 'Method not allowed');
    const device = await this.checkMember(this.authenticate(request.headers.authorization));
    if (!await this.isManager(device.guild_id, device.user_id).catch(() => false)) throw new MobileError(403, 'Kontrolę może robić tylko zarząd klanu.');
    if (!this.control) throw new MobileError(503, 'Bot nie może teraz przyjąć kontroli.');
    const header = name => request.headers[`x-botyslaw-${name}`];
    const session = header('session');
    if (action !== 'channel' && !/^[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}$/i.test(session ?? '')) throw new MobileError(400, 'Nieprawidłowa kontrola.');
    const chunks = [];
    let length = 0;
    for await (const chunk of request) {
      length += chunk.length;
      if (length > (action === 'upload' ? ClanControl.maxImage : 4096)) throw new MobileError(413, 'Request too large');
      chunks.push(chunk);
    }
    try {
      if (action === 'channel') return await this.control.describe(device.guild_id);
      if (action === 'status') return this.control.status(device, session);
      if (action === 'sort') return this.control.start(device, session);
      const player = header('player');
      if (!/^\d{1,3}$/.test(player ?? '')) throw new MobileError(400, 'Nieprawidłowy numer gracza.');
      const revision = header('revision') ?? '0';
      if (!/^\d{1,3}$/.test(revision)) throw new MobileError(400, 'Nieprawidłowy numer poprawki.');
      return await this.control.upload(device, session, player, Buffer.concat(chunks), Number(revision));
    } catch (error) {
      if (error instanceof UserInputError) throw new MobileError(409, error.message);
      throw error;
    }
  }

  async receive(request, response, path, send) {
    const control = /^(?:\/discord\/botyslaw-smith)?\/mobile\/control-(channel|upload|sort|status)$/.exec(path);
    if (control) {
      try {
        this.rateLimit(request.socket.remoteAddress, `control-${control[1]}`);
        send(response, 200, await this.receiveControl(request, control[1]));
      } catch (error) {
        if (!(error instanceof MobileError)) console.error('Clan check request failed:', error.message);
        send(response, error instanceof MobileError ? error.status : 502, {
          error: error instanceof MobileError ? error.message : 'Discord nie przyjął danych. Spróbuj ponownie.',
        });
      }
      return true;
    }
    if (/^(?:\/discord\/botyslaw-smith)?\/mobile\/pets-clip$/.test(path)) {
      try {
        this.rateLimit(request.socket.remoteAddress, 'pets-clip');
        send(response, 200, await this.receivePetClip(request));
      } catch (error) {
        send(response, error instanceof MobileError ? error.status : 500, {
          error: error instanceof MobileError ? error.message : 'Nie udało się zapisać nagrania.',
        });
      }
      return true;
    }
    if (/^(?:\/discord\/botyslaw-smith)?\/mobile\/supporters$/.test(path)) {
      // Public, no account needed: the names are shown to everyone on the app's start screen.
      try {
        if (request.method !== 'GET') throw new MobileError(405, 'Method not allowed');
        this.rateLimit(request.socket.remoteAddress, 'supporters');
        send(response, 200, this.supporters.read());
      } catch (error) {
        send(response, error instanceof MobileError ? error.status : 500, { error: error instanceof MobileError ? error.message : 'Lista niedostępna.' });
      }
      return true;
    }
    const match = path.match(/^(?:\/discord\/botyslaw-smith)?\/mobile\/(pair|session|resources|war-status|war-list|war-test|war-brawl|clan-ranking|tech|clan-tech|learning|profiles|diagnostics|logs)$/);
    if (!match) return false;
    try {
      if (request.method !== 'POST') throw new MobileError(405, 'Method not allowed');
      this.rateLimit(request.socket.remoteAddress, match[1]);
      if (!/^application\/json(?:\s*;|$)/i.test(request.headers['content-type'] ?? '')) throw new MobileError(415, 'JSON required');
      if (match[1] !== 'pair') await this.checkMember(this.authenticate(request.headers.authorization));
      const chunks = []; let length = 0;
      for await (const chunk of request) {
        length += chunk.length;
        if (length > (['war-list','war-test','war-brawl','clan-ranking','profiles'].includes(match[1]) ? 2*1024*1024 : match[1]==='logs' ? 1536*1024 : ['learning','diagnostics'].includes(match[1]) ? 512*1024 : ['tech','clan-tech'].includes(match[1]) ? 64*1024 : 4096)) throw new MobileError(413, 'Request too large');
        chunks.push(chunk);
      }
      let body;
      try { body = JSON.parse(Buffer.concat(chunks).toString('utf8')); }
      catch { throw new MobileError(400, 'Invalid JSON'); }
      if (!body || typeof body !== 'object' || Array.isArray(body)) throw new MobileError(400, 'Invalid JSON object');
      let result;
      if(match[1].startsWith('war-')) {const paired=this.authenticate(request.headers.authorization);
        // War lists (official and preview) are management only (user decision 2026-12-05); the clan brawl simulation stays open. The role is read live from Discord on every war request,
        // so a rank change applies at the next app start; war-status tells the app whether to show the war list button.
        const device={...paired,manager:await this.isManager(paired.guild_id,paired.user_id).catch(()=>false)};
        if((match[1]==='war-list'||match[1]==='war-test')&&!device.manager)throw new MobileError(403,'Listę wojenną może robić tylko zarząd klanu.');
        try {result=match[1]==='war-status'?{...this.warLists.status(device),...this.clanRankings.status(device.guild_id)}:this.warLists.save(device,body,match[1]==='war-test'||(match[1]==='war-brawl'&&body.test_mode===true),match[1]==='war-brawl');}catch(e){throw new MobileError(409,e.message);}
        // Only the first locked Sunday list (enemy tech scanned) is announced; previews and retries are silent.
        // A draft waits for management in the reports, so nothing is announced yet.
        if(result.draft){const {draft,created,...reply}=result;result=reply;}
        else if(match[1]==='war-list'&&result.created){const {created,...reply}=result;result=reply;void this.announcer?.send(device.guild_id,result.war_day,null,this.listMessages(device.guild_id));}
        else if(match[1]==='war-list'&&result.updated){if(body.notify!==false)void this.announcer?.send(device.guild_id,result.war_day,body.request_id,this.listMessages(device.guild_id));}
        else if(result.created){const {created,...reply}=result;result=reply;}}
      else if(match[1]==='learning') {this.authenticate(request.headers.authorization);result=this.learning.sync(body);}
      else if(match[1]==='diagnostics') {const device=this.authenticate(request.headers.authorization);try {result=this.diagnostics.save(device,body);}catch(e){throw new MobileError(400,e.message);}}
      else if(match[1]==='logs') {const device=this.authenticate(request.headers.authorization);try {result=this.deviceLogs.save(device,body);}catch(e){throw new MobileError(400,e.message);}}
      else if(match[1]==='profiles') {const device=this.authenticate(request.headers.authorization);result=this.sharedProfiles.exchange(device,body);if(result.saved)this.serverExport.safeWrite();}
      else if(['tech','clan-tech'].includes(match[1])) {
        const device=this.authenticate(request.headers.authorization);
        if(!await this.isManager(device.guild_id,device.user_id).catch(()=>false))throw new MobileError(403,'Technologię klanu może aktualizować zarząd.');
        let payload;try {payload=ClanTech.validate(body,this.clock());}catch(e){throw new MobileError(400,e.message);}
        if(!Object.keys(ClanTech.values(payload)).length)throw new MobileError(400,'Brak potwierdzonych bonusów technologii.');
        const nodes=this.database.saveClanTech(device.guild_id,device.user_id,payload,new Date(this.clock()));
        result={status:'saved',nodes};
      }
      else if(match[1]==='clan-ranking') {const device=this.authenticate(request.headers.authorization);try {result=this.clanRankings.save(device,body);}catch(e){throw new MobileError(409,e.message);}this.serverExport.safeWrite();}
      // The app asks at start whether its connection is still valid (membership was checked above).
      else if(match[1]==='session') {const device=this.authenticate(request.headers.authorization);result={status:'ok',name:device.name};}
      else result = match[1] === 'pair' ? this.pair(body) : this.update(request.headers.authorization, body);
      send(response, 200, result);
    } catch (error) {
      send(response, error instanceof MobileError ? error.status : 500, { error: error instanceof MobileError ? error.message : 'Nie udało się zapisać danych.' });
    }
    return true;
  }
}
