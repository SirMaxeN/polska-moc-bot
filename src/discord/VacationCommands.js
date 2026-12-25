import { UserInputError } from '../domain/UserInputError.js';
import { Vacations } from '../storage/Vacations.js';
import { VacationAnnouncements, escapeVacationReason } from './VacationAnnouncements.js';
import { WeeklyReminders } from './WeeklyReminders.js';
import { VacationRoles } from './VacationRoles.js';
import { themedVacationBanner, themedVacationBanners } from './VacationBanners.js';

const row = (...components) => ({ type: 1, components });
const button = (label, custom_id, style = 2, disabled = false) => ({ type: 2, style, label, custom_id, disabled });
const publicMessage = (data) => ({ type: 4, data: { ...data, allowed_mentions: { parse: [] } } });
const monthFormat = new Intl.DateTimeFormat('pl-PL', { month: 'long', year: 'numeric', timeZone: 'UTC' });
const monthNames = new Intl.DateTimeFormat('pl-PL', { month: 'long', timeZone: 'UTC' });

function isDate(value) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value ?? '')) return false;
  const date = new Date(value);
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

export class VacationCommands {
  constructor(store, request = fetch) { this.store = store; this.request = request; }

  list(guildId, userId, now) {
    return { response: { type: 5, data: { flags: 64 } },
      complete: () => this.namedList(userId, guildId, Vacations.today(now)) };
  }

  requireRole(guildId) {
    if (!this.store.role(guildId)) throw new UserInputError('Administrator musi najpierw ustawić rolę urlopową w /setup.');
  }

  async publishPanel(interaction) {
    let owner = interaction.guild?.owner_id;
    if (!owner) {
      const token = WeeklyReminders.tokenFromEnvironment();
      if (!token) throw new UserInputError('Bot nie może sprawdzić właściciela serwera.');
      try {
        const response = await this.request(`https://discord.com/api/v10/guilds/${interaction.guild_id}`, {
          headers: { Authorization: `Bot ${token}` }, signal: AbortSignal.timeout(1500), redirect: 'error',
        });
        if (response.ok) owner = (await response.json()).owner_id;
      } catch { /* Leave enough time to return a private error to Discord. */ }
    }
    if (!owner) throw new UserInputError('Nie udało się sprawdzić właściciela serwera. Spróbuj ponownie.');
    if (owner !== interaction.member.user.id) throw new UserInputError('Panel urlopowy może opublikować tylko właściciel serwera.');
    return this.panel(interaction);
  }

  requireAnnouncementChannel(interaction) {
    this.requireRole(interaction.guild_id);
    const channelType = interaction.channel?.type;
    if (channelType !== undefined && ![0, 5].includes(channelType)) {
      throw new UserInputError('Użyj tej komendy na kanale tekstowym lub kanale ogłoszeń.');
    }
    const permissions = interaction.app_permissions ?? '';
    const needed = (1n << 11n) | (1n << 35n);
    if (/^\d+$/.test(permissions) && (BigInt(permissions) & 8n) === 0n && (BigInt(permissions) & needed) !== needed) {
      throw new UserInputError('Bot musi móc wysyłać wiadomości i tworzyć publiczne wątki na tym kanale.');
    }
  }

  addForPlayer(interaction, now, commands, option) {
    this.requireAnnouncementChannel(interaction);
    const playerId = option.options?.find(value => value.name === 'player')?.value;
    const player = interaction.data.resolved?.users?.[playerId];
    if (!/^\d{17,20}$/.test(playerId ?? '') || player?.id !== playerId || player.bot ||
        !interaction.data.resolved?.members?.[playerId]) {
      throw new UserInputError('Wybierz gracza, który jest członkiem tego serwera.');
    }
    const today = Vacations.today(now);
    return commands.reply(this.calendar(`${interaction.member.user.id}/${playerId}`, today));
  }

  panel(interaction) {
    this.requireAnnouncementChannel(interaction);
    return publicMessage({ embeds: [{
      title: '🏖️ Urlopy',
      description: 'Wybierz pierwszy i ostatni dzień urlopu, a potem podaj powód. Zgłoszenie i wątek do rozmowy pojawią się na tym kanale.',
      image: { url: 'https://komars.eu/discord/botyslaw-smith/vacation-panel.png' },
    }],
      components: [row(button('Zgłoś urlop', 'vacation:open', 1), button('Odwołaj urlopy', 'vacation:cancel', 4))] });
  }

  settings(userId, guildId, notice = '') {
    const role = this.store.role(guildId);
    return { content: `**🏖️ Rola urlopowa**\n${notice}Wybierz osobną rolę „Na urlopie”. Bot potrzebuje uprawnienia „Zarządzanie rolami” i roli ustawionej wyżej na liście Discorda.`,
      components: [row({ type: 6, custom_id: `setup:${userId}:save-vacation-role`, min_values: 0, max_values: 1,
        placeholder: 'Rola na czas urlopu', ...(role ? { default_values: [{ id: role, type: 'role' }] } : {}) }),
      row(button('Ustawienia serwera', `setup:${userId}:home`))] };
  }

  calendar(formOwner, minimum, month = '', start = '', year = month.slice(0, 4)) {
    if (month && (!isDate(`${month}-01`) || month < minimum.slice(0, 7))) {
      throw new UserInputError('Wybierz bieżący lub późniejszy miesiąc.');
    }
    const prefix = `vacation:${formOwner}:`;
    const earliestYear = Math.max(Number(minimum.slice(0, 4)), Number(year) - 12);
    const yearOptions = Array.from({ length: Math.min(25, 10000 - earliestYear) }, (_, index) => {
      const value = String(earliestYear + index);
      return { label: value, value, default: value === year };
    });
    const monthOptions = year ? Array.from({ length: 12 }, (_, index) => {
      const date = new Date(Date.UTC(2000, index, 1));
      const value = `${year}-${date.toISOString().slice(5, 7)}`;
      return { label: monthNames.format(date), value, default: value === month };
    }).filter(({ value }) => value >= minimum.slice(0, 7)) : [{ label: 'Najpierw wybierz rok', value: '-' }];
    const playerId = formOwner.split('/')[1];
    const description = [
      start ? `Data rozpoczęcia **${start}**` : '',
      playerId ? `Zgłoszenie za <@${playerId}>` : '',
    ].filter(Boolean).join('\n');
    return { content: '', embeds: [{
      title: start ? 'Krok 2 z 3 · Wybierz datę końcową' : 'Krok 1 z 3 · Wybierz datę rozpoczęcia',
      color: start ? 0x238766 : 0x2878b5,
      ...(description ? { description } : {}),
    }],
      components: [
        row({ type: 3, custom_id: `${prefix}year-select:${start || '-'}`,
          placeholder: 'Wybierz rok', options: yearOptions }),
        row({ type: 3, custom_id: `${prefix}month-select:${start || '-'}:${year}`,
          placeholder: 'Wybierz miesiąc', options: monthOptions, disabled: !year }),
        row(
          button(start ? 'Wpisz dzień końcowy' : 'Wpisz dzień rozpoczęcia', `${prefix}enter-day:${start || '-'}:${month}`, 1, !month),
          button('Anuluj', `${prefix}dismiss-calendar`),
        ),
      ] };
  }

  dayForm(formOwner, start, month, minimum) {
    const last = new Date(`${month}-01T00:00:00Z`);
    if (!isDate(`${month}-01`) || month < minimum.slice(0, 7)) throw new UserInputError('Wybierz prawidłowy miesiąc.');
    last.setUTCMonth(last.getUTCMonth() + 1, 0);
    const firstDay = month === minimum.slice(0, 7) ? Number(minimum.slice(8)) : 1;
    const components = [{ type: 18, label: start ? 'Dzień zakończenia' : 'Dzień rozpoczęcia',
      description: `${monthFormat.format(last)} · od ${firstDay} do ${last.getUTCDate()}`,
      component: { type: 4, custom_id: 'day', style: 1, required: true, min_length: 1, max_length: 2,
        placeholder: 'Np. 23' } }];
    return { type: 9, data: { title: start ? 'Koniec urlopu' : 'Początek urlopu',
      custom_id: `vacation:${formOwner}:enter-day:${start || '-'}:${month}`, components } };
  }

  chooseReason(formOwner, start, end) {
    const playerId = formOwner.split('/')[1];
    return { content: '', embeds: [{
      title: 'Krok 3 z 3 · Wybierz powód urlopu',
      color: 0x238766,
      description: [`Termin **${start} → ${end}**`, playerId ? `Zgłoszenie za <@${playerId}>` : '',
        'Powód pojawi się w ogłoszeniu na kanale.'].filter(Boolean).join('\n'),
    }], components: [
      row({ type: 3, custom_id: `vacation:${formOwner}:reason:${start}:${end}`, placeholder: 'Wybierz powód',
        options: [...themedVacationBanners].map(([value, { label }]) => ({ value, label }))
          .concat({ value: 'other', label: 'Inny powód' }) }),
      row(button('Anuluj', `vacation:${formOwner}:dismiss-calendar`)),
    ] };
  }

  updateForm(interaction, commands, view) {
    if (!interaction.message?.id) return commands.reply(view);
    return { response: { type: 6 }, complete: async () => ({ ...view, allowed_mentions: { parse: [] } }) };
  }

  async namedList(userId, guildId, today, offset = 0, notice = '', token = WeeklyReminders.tokenFromEnvironment()) {
    const vacations = this.store.list(guildId, today, offset);
    if (!vacations.length && offset) return this.namedList(userId, guildId, today, 0, notice, token);
    const names = new Map();
    if (token) {
      const users = new Set(vacations.slice(0, 5).map(vacation => vacation.user_id));
      await Promise.all([...users].map(async id => {
        try {
          const response = await this.request(`https://discord.com/api/v10/guilds/${guildId}/members/${id}`, {
            headers: { Authorization: `Bot ${token}` }, signal: AbortSignal.timeout(6000), redirect: 'error',
          });
          if (!response.ok) return;
          const member = await response.json();
          const name = member.nick || member.user?.global_name || member.user?.username;
          if (name) names.set(id, name.replace(/\s+/g, ' '));
        } catch { /* An unavailable Discord profile can still be selected using its account ID. */ }
      }));
    }
    return { ...this.renderList(userId, true, vacations, offset, notice, names), allowed_mentions: { parse: [] } };
  }

  vacationList(userId, guildId, today, admin, offset = 0, notice = '') {
    const vacations = this.store.list(guildId, today, offset, admin ? null : userId);
    if (!vacations.length && offset) return this.vacationList(userId, guildId, today, admin, 0, notice);
    return this.renderList(userId, admin, vacations, offset, notice);
  }

  renderList(userId, admin, vacations, offset, notice, names = new Map()) {
    const page = vacations.slice(0, 5);
    const title = admin ? '**🏖️ Aktywne i zaplanowane urlopy**' : '**🏖️ Twoje urlopy**';
    const nameFor = vacation => names.get(vacation.user_id);
    const content = [notice, title, ...page.map(vacation => {
      const name = nameFor(vacation);
      const player = admin ? `${name ? escapeVacationReason(name) : `<@${vacation.user_id}>`} · ` : '';
      return `${player}**${vacation.starts_on} → ${vacation.ends_on}** · ${escapeVacationReason(vacation.reason)}`;
    })]
      .filter(Boolean).join('\n');
    const prefix = `vacation:${userId}:${admin ? 'admin' : 'own'}`;
    const components = page.length ? [row({ type: 3, custom_id: `${prefix}-cancel:${offset}`,
      placeholder: 'Wybierz urlop do odwołania', options: page.map((vacation, index) => ({
        label: admin ? `${nameFor(vacation) ?? `Użytkownik ${vacation.user_id}`} · ${vacation.starts_on} → ${vacation.ends_on}`
          : `${offset + index + 1}. ${vacation.starts_on} → ${vacation.ends_on}`,
        description: vacation.reason.slice(0, 100), value: vacation.id,
      })) }), row(button('← Poprzednia', `${prefix}-list:${Math.max(0, offset - 5)}`, 2, !offset),
      button('Następna →', `${prefix}-list:${offset + 5}`, 2, vacations.length <= 5))] : [];
    if (!admin && vacations.length) {
      components.push(row(button('Odwołaj wszystkie przyszłe', `vacation:${userId}:cancel-planned`, 4)));
    }
    return { content: page.length ? content : `${content}\nBrak urlopów.`, components };
  }

  handle(interaction, now, commands) {
    const { guild_id: guildId, member: { user: { id: userId } }, data, type } = interaction;
    const today = Vacations.today(now);
    if (type === 3 && data.custom_id === 'vacation:open') {
      this.requireRole(guildId);
      return commands.reply(this.calendar(userId, today));
    }
    if (type === 3 && data.custom_id === 'vacation:cancel') {
      return commands.reply(this.vacationList(userId, guildId, today, false));
    }
    const [, formOwner, action, arg, extra] = data.custom_id.split(':');
    const [owner, targetId] = formOwner.split('/');
    if (owner !== userId) throw new UserInputError('Ten formularz należy do innej osoby.');
    if (targetId) commands.administrator(interaction);
    if (type === 3 && action === 'dismiss-calendar') {
      return commands.reply({ content: 'Anulowano zgłoszenie urlopu.', embeds: [], components: [] }, 7);
    }
    if (type === 3 && action === 'cancel-planned') {
      return commands.reply({ content: 'Odwołać wszystkie Twoje urlopy, które jeszcze się nie rozpoczęły?',
        components: [row(button('Odwołaj zaplanowane urlopy', `vacation:${userId}:confirm`, 4))] }, 7);
    }
    if (type === 3 && action === 'confirm') {
      const count = this.store.cancelPlanned(guildId, userId, today);
      return commands.reply({ content: count ? `Odwołane urlopy: **${count}**.` : 'Nie masz zaplanowanych urlopów do odwołania.', components: [] }, 7);
    }
    if (type === 3 && ['admin-list', 'admin-cancel', 'own-list', 'own-cancel'].includes(action)) {
      const admin = action.startsWith('admin-');
      if (admin) commands.administrator(interaction);
      const offset = /^\d{1,8}$/.test(arg) ? Number(arg) : 0;
      if (action.endsWith('-cancel')) {
        const id = data.values?.[0];
        if (!/^\d{17,20}$/.test(id ?? '')) throw new UserInputError('Wybierz urlop z listy.');
        const cancelled = this.store.cancelOne(guildId, id, today, admin ? null : userId);
        const notice = cancelled ? 'Odwołano urlop.' : 'Ten urlop nie jest już dostępny.';
        if (!cancelled && !admin) return commands.reply(this.vacationList(userId, guildId, today, false, offset, notice), 7);
        return { response: { type: 6 }, complete: async () => {
          const token = WeeklyReminders.tokenFromEnvironment();
          if (cancelled && token) {
            const tasks = [new VacationAnnouncements(this.store, token).process(id, now)];
            if (cancelled.starts_on <= today) {
              tasks.push(new VacationRoles(this.store, token).run(now, { guildId, userId: cancelled.user_id }));
            }
            await Promise.all(tasks);
          }
          return admin ? this.namedList(userId, guildId, today, offset, notice, token)
            : { ...this.vacationList(userId, guildId, today, false, offset, notice), allowed_mentions: { parse: [] } };
        } };
      }
      if (admin) return { response: { type: 6 }, complete: () => this.namedList(userId, guildId, today, offset) };
      return commands.reply(this.vacationList(userId, guildId, today, admin, offset), 7);
    }
    this.requireRole(guildId);
    if (type === 3 && ['month', 'year-select', 'month-select', 'day', 'enter-day'].includes(action)) {
      const start = arg === '-' ? '' : arg;
      if (start && (!isDate(start) || start < today)) throw new UserInputError('Data rozpoczęcia minęła. Otwórz kalendarz ponownie.');
      const minimum = start || today;
      if (action === 'enter-day') return this.dayForm(formOwner, start, extra, minimum);
      if (action === 'month') return commands.reply(this.calendar(formOwner, minimum, extra, start), 7);
      if (action === 'month-select') {
        const month = data.values?.[0];
        if (!isDate(`${month}-01`) || (extra && !month.startsWith(`${extra}-`))) {
          throw new UserInputError('Wybierz prawidłowy miesiąc urlopu.');
        }
        return commands.reply(this.calendar(formOwner, minimum, month, start), 7);
      }
      if (action === 'year-select') {
        const year = data.values?.[0];
        if (!isDate(`${year}-01-01`) || year < minimum.slice(0, 4)) {
          throw new UserInputError('Wybierz prawidłowy rok urlopu.');
        }
        return commands.reply(this.calendar(formOwner, minimum, '', start, year), 7);
      }
      const day = data.values?.[0];
      if (!isDate(day) || day < minimum) throw new UserInputError('Wybierz prawidłowy dzień urlopu.');
      if (!start) return commands.reply(this.calendar(formOwner, day, '', day), 7);
      return commands.reply(this.chooseReason(formOwner, start, day), 7);
    }
    if ((type === 5 && ['save', 'enter-day'].includes(action)) || (type === 3 && action === 'reason')) {
      const field = name => data.components?.find(item => item.component?.custom_id === name)?.component.value?.trim();
      let end = extra;
      if (action === 'enter-day') {
        const day = field('day');
        end = `${extra}-${day?.padStart(2, '0')}`;
        if (!/^\d{1,2}$/.test(day ?? '') || !isDate(end) || end < today || (arg !== '-' && end < arg)) {
          throw new UserInputError('Wpisz prawidłowy dzień z wybranego miesiąca, zgodny z terminem urlopu.');
        }
        if (arg === '-') {
          return this.updateForm(interaction, commands, this.calendar(formOwner, end, '', end));
        }
      }
      if (!isDate(arg) || !isDate(end) || arg < today || end < arg) {
        throw new UserInputError('Wybierz prawidłowe daty urlopu.');
      }
      if (action === 'reason' && data.values?.[0] === 'other') {
        return { type: 9, data: { title: 'Inny powód urlopu', custom_id: `vacation:${formOwner}:save:${arg}:${end}`,
          components: [{ type: 18, label: 'Wpisz powód urlopu', description: 'Powód będzie widoczny na kanale.',
            component: { type: 4, custom_id: 'reason', style: 2, required: true, min_length: 1, max_length: 120 } }] } };
      }
      const presetKey = action === 'reason' ? data.values?.[0] : null;
      const preset = themedVacationBanners.get(presetKey);
      const reason = action === 'reason' ? preset?.label : field('reason')?.replace(/\s+/g, ' ');
      if (action === 'enter-day' && reason === undefined) {
        return this.updateForm(interaction, commands, this.chooseReason(formOwner, arg, end));
      }
      if (!reason || reason.length > 120) {
        throw new UserInputError('Wybierz aktualne daty i podaj powód urlopu do 120 znaków.');
      }
      const channelId = interaction.channel_id ?? interaction.channel?.id;
      if (!channelId) throw new UserInputError('Nie udało się ustalić kanału do publikacji urlopu.');
      const vacationUserId = targetId ?? userId;
      const result = this.store.add({ id: interaction.id, guildId, userId: vacationUserId, start: arg, end, reason, channelId,
        banner: themedVacationBanner(presetKey, arg) });
      if (result === 'duplicate') return commands.reply('To zgłoszenie zostało już zapisane.');
      if (result === 'conflict') throw new UserInputError(targetId
        ? 'Ten gracz ma już urlop obejmujący te dni albo rola urlopowa została wyłączona.'
        : 'Masz już urlop obejmujący te dni albo rola urlopowa została wyłączona.');
      const updateCalendar = Boolean(interaction.message?.id);
      return { response: updateCalendar ? { type: 6 } : { type: 5, data: { flags: 64 } }, complete: async () => {
        const token = WeeklyReminders.tokenFromEnvironment();
        const [message, grantDenied] = token ? await Promise.all([
          new VacationAnnouncements(this.store, token).process(interaction.id, now),
          arg === today ? new VacationRoles(this.store, token).run(now, { guildId, userId: vacationUserId }) : false,
        ]) : [];
        if (message && !grantDenied) return { dismissOriginal: true };
        const publication = message ? `Zapisano urlop. Rozmowa: <#${message}>.`
          : 'Zapisano urlop. Bot ponowi publikację zgłoszenia i utworzenie wątku.';
        const roleNotice = grantDenied ? '\nDiscord odmówił nadania roli. Administrator musi nadać botowi uprawnienie „Zarządzanie rolami” i sprawdzić, czy rola bota jest powyżej roli urlopowej.' : '';
        return { content: publication + roleNotice, embeds: [], components: [], allowed_mentions: { parse: [] } };
      } };
    }
    throw new UserInputError('Nieznana opcja urlopowa.');
  }
}
