import { Vacations } from '../storage/Vacations.js';

export class VacationRoles {
  constructor(store, token, request = fetch, logger = console) {
    this.store = store;
    this.token = token;
    this.request = request;
    this.logger = logger;
  }

  async removeDepartedVacations(today, expired) {
    for (const { id, guild_id: guildId, user_id: userId } of expired) {
      try {
        const response = await this.request(`https://discord.com/api/v10/guilds/${guildId}/members/${userId}`, {
          headers: { Authorization: `Bot ${this.token}` }, signal: AbortSignal.timeout(10000), redirect: 'error',
        });
        if (response.ok) {
          await response.body?.cancel();
          this.store.recordExpiryCheck(id);
          continue;
        }
        const code = (await response.json().catch(() => null))?.code;
        if (response.status === 404 && code === 10007) {
          this.store.removeExpired(id, today);
          continue;
        }
        this.store.recordExpiryCheck(id, Date.now() + 300000);
        if (response.status === 429) return;
        this.logger.error('Expired vacation membership check failed: HTTP', response.status);
      } catch (error) {
        this.store.recordExpiryCheck(id, Date.now() + 300000);
        this.logger.error('Expired vacation membership check failed:', error.code ?? error.name);
      }
    }
  }

  async run(now, target = null) {
    const lease = this.store.claim(Date.now());
    if (!lease) return;
    try {
      const today = Vacations.today(now);
      const batch = this.store.roleChanges(today, Date.now(), target);
      let grantDenied = false;
      for (const { guild_id: guildId, user_id: userId, role_id: roleId, grant } of batch) {
        const retry = () => this.store.retry(guildId, userId, roleId, Date.now() + 300000);
        try {
          if (grant) this.store.track(guildId, userId, roleId);
          const response = await this.request(`https://discord.com/api/v10/guilds/${guildId}/members/${userId}/roles/${roleId}`, {
            method: grant ? 'PUT' : 'DELETE', headers: { Authorization: `Bot ${this.token}` },
            signal: AbortSignal.timeout(10000), redirect: 'error',
          });
          if (response.status === 429) { retry(); return; }
          if (response.ok) {
            if (grant) this.store.applied(guildId, userId, roleId);
            else this.store.removed(guildId, userId, roleId);
            continue;
          }
          if (response.status === 404) {
            const code = (await response.json().catch(() => null))?.code;
            if (!grant) {
              this.store.removed(guildId, userId, roleId);
              continue;
            }
            if (code === 10007) {
              // Preserve the vacation in case the member rejoins before it ends.
              retry();
              continue;
            }
          }
          retry();
          if (grant && response.status === 403) grantDenied = true;
          this.logger.error('Vacation role update failed: HTTP', response.status);
        } catch (error) {
          retry();
          this.logger.error('Vacation role update failed:', error.code ?? error.name);
        }
      }
      if (!target) {
        const expired = this.store.expiredForMembershipCheck(today, Date.now());
        if (expired.length) await this.removeDepartedVacations(today, expired);
      }
      return grantDenied;
    } finally { this.store.release(lease); }
  }
}
