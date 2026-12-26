import { Ascension } from '../domain/Ascension.js';
import { ResourceImport } from './ResourceImport.js';
import { NumberParser } from '../domain/NumberParser.js';
import { Technology } from '../domain/Technology.js';
import { UserInputError } from '../domain/UserInputError.js';
import { ResourceForm } from './ResourceForm.js';
import { PlayerResources } from '../storage/PlayerResources.js';
import { DonationReport } from './DonationReport.js';
import { Navigation } from './Navigation.js';
import { WarOrders } from './WarOrders.js';
import { WeeklyPlayerRemoval } from './WeeklyPlayerRemoval.js';
import { PlayerHelp } from './PlayerHelp.js';
import { ServerSetup } from './ServerSetup.js';
import { ParticipationReminders } from './ParticipationReminders.js';
import { WeeklyReminders } from './WeeklyReminders.js';
import { SelectedReport } from './SelectedReport.js';
import { ReportDays } from './ReportDays.js';
import { ReportService } from './ReportService.js';
import { ActivityReport } from './ActivityReport.js';
import { VacationCommands } from './VacationCommands.js';
import { RecruitingCommands } from './RecruitingCommands.js';
import { ClanPanel } from './ClanPanel.js';
import { RecordScreenshots } from './RecordScreenshots.js';
import { rankingSvg, reportPng } from './ReportImages.js';

export class CommandService {
  /** Slash commands that open an Activity: command → screen. */
  static screens = { 'activity-data': 'dane', 'activity-reports': 'raporty', 'activity-management': 'zarzad' };
  static launchDenied = 'Na tym kanale nie masz uprawnienia „Używanie aktywności”, więc Discord nie otworzy ekranu. Poproś administratora serwera, żeby włączył je w ustawieniach kanału (Uprawnienia → @everyone lub rola klanowa).';
  /** Discord sends the player's rights in this very channel; without Use Embedded Activities it would only show its own unclear error. */
  static mayLaunch(interaction) {
    const rights = BigInt(interaction.member?.permissions ?? '0');
    return (rights & 8n) !== 0n || (rights & 1n << 39n) !== 0n;
  }
  constructor(database, reports, scoring, mobile = null, activityLinks = []) { this.activityLinks = activityLinks; this.database = database; this.reports = reports; this.scoring = scoring; this.orders = new WarOrders(database); this.mobile = mobile; this.selectedReports = new SelectedReport(); this.activity = new ActivityReport(undefined, database?.activityHistory); }
  reply(data, type = 4) {
    return { type, data: { ...(typeof data === 'string' ? { content: data } : data),
      ...(type === 4 ? { flags: 64 } : {}), allowed_mentions: { parse: [] } } };
  }
  resourcePicker(userId, now) {
    const options = ReportService.resourceOptions().map(([value, label]) => ({ value, label }));
    return { content: '**🎒 Wybrane zasoby**\nWybierz zasoby, które chcesz zobaczyć u wszystkich zapisanych graczy.', embeds: [], components: [
      { type: 1, components: [{ type: 3, custom_id: `resource-pick:${userId}:show:${this.database.calendar.cycle(now).id}`,
        placeholder: 'Wybierz zasoby', min_values: 1, max_values: options.length, options }] },
      { type: 1, components: [{ type: 2, style: 2, label: 'Menu', custom_id: `menu:${userId}:start` }] },
    ] };
  }
  warReportReply(data, interaction, type = 4) {
    if (data.files?.length && /^\d+$/.test(interaction.app_permissions ?? '') && !(BigInt(interaction.app_permissions) & (1n << 15n))) {
      const { files, ...view } = data;
      return this.reply({ ...view, attachments: [], content: view.components.length
        ? 'Pełną listę przejrzysz przyciskami w tej wiadomości. Bot nie ma na tym kanale uprawnienia „Załączanie plików”.'
        : 'Pełny raport poniżej. Bot nie ma na tym kanale uprawnienia „Załączanie plików”.' }, type);
    }
    return this.reply(data, type);
  }
  rankingReply(guildId, userId, interaction, page = 0, type = 4) {
    const { rankingImage, ...view } = this.mobile.clanRankings.report(guildId, userId, page, false, true);
    const permissions = interaction.app_permissions ?? '';
    if (!rankingImage || (/^\d+$/.test(permissions) && !(BigInt(permissions) & (8n | (1n << 15n))))) {
      return this.reply(view, type);
    }
    return { response: type === 7 ? { type: 6 } : { type: 5, data: { flags: 64 } }, complete: async () => {
      const image = await reportPng('ranking-klanu.png', rankingSvg(rankingImage));
      return image ? { ...view, content: '', embeds: [], files: [image] } : { ...view, attachments: [] };
    } };
  }
  ascensionRankingMenu(userId) {
    const options = Object.entries(Ascension.types).map(([value, { label }]) => ({ value, label }));
    return this.reply({ content: '**Ranking wzniesień**\nWybierz kategorie. Każda lista obejmuje graczy z odpowiednią rangą i zapisanymi zasobami.',
      components: [{ type: 1, components: [{ type: 3, custom_id: `ascension-rank:${userId}:show`,
        placeholder: 'Wybierz kategorie', min_values: 1, max_values: options.length, options }] }] });
  }

  reportReply(kind, snapshot, userId, now, type = 4, guildId) {
    const enroll = !['player', 'selected', 'updated'].includes(kind) && guildId && this.database.participationRoles(guildId).length;
    // Ascension roles live on Discord, so reports with points read them when the bot token is available.
    const token = guildId && kind !== 'updated' ? WeeklyReminders.tokenFromEnvironment() : '';
    if (enroll || token) {
      return { eagerReport: true, response: { type: 5, data: { flags: 64 } }, complete: async () => {
        const discord = new ParticipationReminders(this.database, token || WeeklyReminders.tokenFromEnvironment());
        let view = snapshot;
        if (token) {
          try { view = ParticipationReminders.withAscensions(snapshot, await discord.ascensions(guildId)); }
          catch (error) { console.error('Ascension roles unavailable:', error.message); }
        }
        if (!enroll) return this.reports.render(kind, view, userId, now);
        let enrollment;
        try { enrollment = await discord.enrollment(guildId, snapshot.players); }
        catch { enrollment = { unavailable: true }; }
        return this.reports.render(kind, { ...view, enrollment }, userId, now);
      } };
    }
    const { additionalMessages = [], ...first } = this.reports.render(kind, snapshot, userId, now);
    const response = this.reply(first, type);
    return additionalMessages.length
      ? { response, followUps: additionalMessages.map(message => this.reply(message).data) }
      : response;
  }
  donationReport(guildId, userId, now) {
    const {players,tech}=this.database.snapshot(guildId,now);
    const view=DonationReport.render(players,tech.raceDonations);
    return { content: '', embeds: view.embeds, components: Navigation.all(userId) };
  }
  /** Posting takes a few requests to Discord, so the click is acknowledged first. */
  publishPanel(interaction, userId, kind, channelId) {
    const guildId = interaction.guild_id;
    return { response: { type: 6 }, complete: async () => {
      const notice = await new ClanPanel(this.database, WeeklyReminders.tokenFromEnvironment(), kind, this.activityLinks).publish(guildId, channelId, interaction.id);
      return this.reply(ServerSetup.clanPanel(userId, guildId, this.database, kind, notice), 7).data;
    } };
  }
  techView(tech) { return Technology.entries.map(([key,label])=>`${label}: **${tech[key]}%**`).join('\n'); }
  missingReport(interaction, now) {
    return { eagerReport: true, response: { type: 5, data: { flags: 64 } }, complete: async () => {
      const lists = await new ParticipationReminders(this.database, WeeklyReminders.tokenFromEnvironment()).messages(interaction.guild_id, now);
      const messages = lists.length ? lists : [{ content: 'Nie wybrano ról uczestników. Ustaw je przez /setup → Uczestnicy wojny.' }];
      // Keep both sections together instead of showing a follow-up for each list.
      const combined = messages.map(message => message.content).join('\n\n');
      if (combined.length + '**📋 Brakujące aktualizacje**\n'.length <= 2000) {
        messages.splice(0, messages.length, { content: combined });
      }
      const first = { ...messages[0], content: `**📋 Brakujące aktualizacje**\n${messages[0].content}`, components: Navigation.all(interaction.member.user.id), allowed_mentions: { parse: [] } };
      return { ...first, additionalMessages: messages.slice(1) };
    } };
  }
  manages(interaction) {
    if ((BigInt(interaction.member?.permissions ?? '0') & 8n) !== 0n) return true;
    return this.database.managementRoles(interaction.guild_id).some(role => interaction.member?.roles?.includes(role));
  }
  management(interaction) {
    if (!this.manages(interaction)) throw new UserInputError('Ta opcja jest dostępna tylko dla administratora lub wskazanej roli zarządu.');
  }
  administrator(interaction) {
    const permissions = interaction.member?.permissions ?? '';
    if (!/^\d+$/.test(permissions) || (BigInt(permissions) & 8n) === 0n) {
      throw new UserInputError('Ta opcja jest dostępna tylko dla administratora serwera.');
    }
  }
  saveResources(interaction, values, now, tech) {
    const user = interaction.member.user;
    const player = PlayerResources.save(this.database, this.scoring, { guildId: interaction.guild_id, userId: user.id,
      name: interaction.member.nick ?? user.global_name ?? user.username }, values, now, tech);
    return this.reply({ content: `Zapisano dane. Użyj **/report player**, aby zobaczyć swój potencjał.\n\n${this.reports.resources(player)}`,
      components: ResourceForm.buttons(user.id) });
  }
  panel(userId, tech, content = 'Wybierz technologię do aktualizacji.') {
    return { content, components: [{ type: 1, components: [{ type: 3, custom_id: `tech:${userId}:select`, placeholder: 'Wybierz technologię', options:
      Technology.entries.map(([key, label]) => ({ label: `${label}: ${tech[key]}%`, value: key })) }] }] };
  }

  async handle(interaction, now = new Date()) {
    try {
      if (!interaction.guild_id || !interaction.member?.user) throw new UserInputError('Użyj komendy na serwerze Discord.');
      if (interaction.type === 2 && interaction.data?.name === 'activity') {
        this.administrator(interaction);
        return this.activity.start(interaction, WeeklyReminders.tokenFromEnvironment());
      }
      const guildId = interaction.guild_id;
      const user = interaction.member.user;
      const userId = user.id;
      if (interaction.type === 3 && interaction.data?.custom_id === 'forge:launch') {
        const channel = this.database.forgeChannel(guildId);
        if (!channel || (interaction.channel_id ?? interaction.channel?.id) !== channel) {
          return this.reply('Kuźnię otworzysz z aktualnego kanału gry.');
        }
        if (!CommandService.mayLaunch(interaction)) return this.reply(CommandService.launchDenied);
        this.database.addLaunch(guildId, channel, userId, 'kuznia');
        return { type: 12 };
      }
      const opened = interaction.type === 2 ? CommandService.screens[interaction.data?.name]
        : interaction.type === 3 && interaction.data?.custom_id?.startsWith('activity:') ? interaction.data.custom_id.slice(9) : null;
      if (opened) {
        const channel = interaction.channel_id ?? interaction.channel?.id;
        if (!channel || !this.activityLinks.some(link => link.name === opened)) return this.reply('Ten ekran jest teraz wyłączony. Wpisz /start.');
        if (interaction.type === 2 && opened === 'zarzad') this.management(interaction);
        if (!CommandService.mayLaunch(interaction)) return this.reply(CommandService.launchDenied);
        this.database.addLaunch(guildId, channel, userId, opened);
        return { type: 12 };
      }
      if (interaction.type === 2 && interaction.data?.name === 'panel') {
        this.administrator(interaction);
        const panel = interaction.data.options?.[0]?.name;
        if (panel === 'records') return new RecruitingCommands(fetch, this.database.recordScreenshots).panel(interaction, WeeklyReminders.tokenFromEnvironment());
        if (panel === 'vacation') return await new VacationCommands(this.database.vacations).publishPanel(interaction);
        throw new UserInputError('Wybierz panel do opublikowania.');
      }
      if (interaction.type === 2 && interaction.data?.name === 'vacation') {
        this.administrator(interaction);
        const vacations = new VacationCommands(this.database.vacations);
        const option = interaction.data.options?.[0];
        if (option?.name === 'list') return vacations.list(guildId, userId, now);
        if (option?.name === 'add') return vacations.addForPlayer(interaction, now, this, option);
        return await vacations.publishPanel(interaction);
      }
      if (interaction.type === 2 && interaction.data?.name === 'recruiting') {
        this.administrator(interaction);
        return new RecruitingCommands(fetch, this.database.recordScreenshots).panel(interaction, WeeklyReminders.tokenFromEnvironment());
      }
      if (RecordScreenshots.handles(interaction)) {
        return new RecordScreenshots(this.database.recordScreenshots, WeeklyReminders.tokenFromEnvironment(),
          { applicationId: interaction.application_id }).handle(interaction);
      }
      if (interaction.type === 3 && /^recruiting:open(?::\d{1,20}:\d{1,20})?$/.test(interaction.data?.custom_id)) {
        const recruiting = new RecruitingCommands();
        const form = recruiting.open(interaction);
        void recruiting.addSortButton(interaction, WeeklyReminders.tokenFromEnvironment())
          .catch(error => console.error('Recruitment panel update failed:', error.message));
        return form;
      }
      if (interaction.type === 5 && /^recruiting:submit(?::\d{1,20}:\d{1,20})?$/.test(interaction.data?.custom_id)) {
        return new RecruitingCommands(fetch, this.database.recordScreenshots).submit(interaction, WeeklyReminders.tokenFromEnvironment());
      }
      this.database.ensure(guildId, now);
      // The war list button in menus is active on Sunday and whenever this week already has an official list.
      Navigation.officialWarList = !!this.mobile?.warLists.official(guildId);
      const snapshot = () => this.database.snapshot(guildId, now);
      if (interaction.type === 2) {
        const { name, options = [] } = interaction.data;
        if (name === 'import') return this.saveResources(interaction, ResourceImport.parse(options.find(option => option.name === 'dane')?.value), now, snapshot().tech);
        if (name === 'mobile' && this.mobile) {
          if (options[0]?.name === 'revoke') {
            this.mobile.revoke(guildId, userId);
            return this.reply('Odłączono wszystkie telefony od Twoich danych na tym serwerze.');
          }
          // Only clan members may connect the app (user decision 2026-12-05): a participation role from /setup, a
          // management role or Administrator. Leaving the server or the clan disconnects the phone at its next request.
          const roles = interaction.member.roles ?? [];
          const admin = /^\d+$/.test(interaction.member.permissions ?? '') && (BigInt(interaction.member.permissions) & 8n) === 8n;
          if (!admin && !ParticipationReminders.inClan(roles, this.database.participationRoles(guildId)) &&
              !roles.some(role => this.database.managementRoles(guildId).includes(role)))
            return this.reply('Botysław Skaner jest tylko dla członków klanu. Poproś zarząd o rolę klanową i spróbuj ponownie.');
          const code = this.mobile.code(guildId, userId, interaction.member.nick ?? user.global_name ?? user.username);
          return this.reply(`**📱 Połącz Botysław Skaner**\nW aplikacji wybierz **Opcje → Połącz z Discordem** i wklej ten jednorazowy kod:\n\n\`${code}\`\n\nWażny 10 minut. Nie udostępniaj go innym. Telefon będzie aktualizował tylko Twoje dane na tym serwerze. Nowe połączenie zastąpi stare. Cofnięcie dostępu: **/mobile revoke**.`);
        }
        if (name === 'hello') { this.management(interaction); return { type: 4, data: { flags: 0, allowed_mentions: { parse: [] }, embeds: [{ title: '👋 Cześć, klanie! Jestem BotysławSmith!', description: 'Pomagam ogarnąć zasoby, policzyć potencjał wojenny i przekazać rozkazy. Kliknij **Start** pod tą wiadomością, aby otworzyć swoje prywatne menu. Korzystaj z przycisków poniżej: **Start** do danych i raportów albo **Pomoc** do instrukcji. Nie musisz wpisywać komend! ⚔️', color: 0xc72c3b, image: { url: 'https://komars.eu/discord/botyslaw-smith/banner.png' } }], components: Navigation.welcome() } }; }
        if (name === 'setup') { this.administrator(interaction); return this.reply(ServerSetup.panel(userId, guildId, this.database, this.orders, now)); }
        if (name === 'ping-setup') { this.administrator(interaction); return this.reply(this.orders.setup(userId, guildId)); }
        if (name === 'ping-role-setup') { this.administrator(interaction); return this.reply(this.orders.targetSetup(userId, guildId)); }
        if (name === 'ping') {
          if (options[0]?.name === 'setup') { this.administrator(interaction); return this.reply(this.orders.setup(userId, guildId)); }
          if (options.length && options[0]?.name !== 'menu') throw new UserInputError('Wybierz /ping albo /ping-setup.');
          this.orders.access(interaction);
          return this.reply(this.orders.menu(userId, guildId));
        }
        if (name === 'costs') return ResourceForm.costs(userId, this.database.profile(guildId, userId));
        if (name === 'extra') return ResourceForm.openExtras(userId, this.database.profile(guildId, userId));
        if (name === 'delete') {
          this.management(interaction);
          return this.reply(WeeklyPlayerRemoval.panel(userId, snapshot().players, this.database.calendar.cycle(now).id));
        }
        if (name === 'start') return this.reply(Navigation.start(userId, this.activityLinks));
        if (name === 'copy') {
          if (!this.mobile) throw new UserInputError('Lista wojenna nie jest dostępna.');
          const copy = this.mobile.warLists.copy(guildId);
          if (!copy) throw new UserInputError('Nie ma jeszcze oficjalnej listy wojennej. Kopiowanie będzie dostępne, gdy pojawi się oficjalna lista.');
          // One plain message per chunk (≤280 characters — the in-game chat limit — whole players only) for easy copying into the game chat.
          const messages = copy.chunks;
          return { response: this.reply(messages[0]), followUps: messages.slice(1).map(text => this.reply(text).data) };
        }
        if (name === 'help') return this.reply(PlayerHelp.panel(userId, this.activityLinks, this.manages(interaction)));
        if (name === 'update') {
          if (!options.length) return ResourceForm.open(userId, this.database.profile(guildId, userId));
          const values = {};
          const allowed = ['skill_tickets', 'skill_cost_x5', 'mount_keys', 'hammers', 'pets', 'mounts'];
          for (const option of options) {
            if (!allowed.includes(option.name)) throw new UserInputError('Nieznane pole aktualizacji.');
            values[option.name] = NumberParser.integer(option.value, { positive: option.name === 'skill_cost_x5', implicitThousands: option.name !== 'skill_cost_x5' });
          }
          return this.saveResources(interaction, values, now, snapshot().tech);
        }
        const sub = options[0];
        if (name === 'report') {
          if (sub?.name === 'ascensions') return this.ascensionRankingMenu(userId);
          if (sub?.name === 'donations') return this.reply(this.donationReport(guildId,userId,now));
          if (sub?.name === 'clan-ranking') {
            if (!this.mobile) throw new UserInputError('Ranking klanu jest niedostępny.');
            return this.rankingReply(guildId, userId, interaction);
          }
          if (['war-list','war-test','war-list-preview'].includes(sub?.name)) {
            if (!this.mobile) throw new UserInputError('Lista wojenna nie jest dostępna.');
            try { return this.warReportReply(this.mobile.warLists.report(guildId, userId, now,0,sub.name!=='war-list'),interaction); }
            catch (error) { throw new UserInputError(error.message); }
          }
          if (sub?.name === 'missing') return this.missingReport(interaction, now);
          if (ReportDays.kinds.includes(sub?.name)) return this.reply(ReportDays.panel(sub.name, userId, this.database.calendar, now));
          if (sub?.name === 'selected') return this.reply(this.selectedReports.open(userId, guildId, snapshot(), this.database.calendar, now));
          if (sub?.name === 'selected-resources') return this.reply(this.resourcePicker(userId, now));
          if (!['player', 'clan', 'clan-details', 'clan-ultra', 'resources', 'updated'].includes(sub?.name)) throw new UserInputError('Nieznany raport.');
          return this.reportReply(sub.name, snapshot(), userId, now, 4, guildId);
        }
        if (name === 'tech') {
          if (sub?.name === 'show') {
            const tech = snapshot().tech;
            return this.reply(this.techView(tech));
          }
          this.management(interaction);
          if (sub?.name === 'update') return this.reply(this.panel(userId, snapshot().tech));
          if (sub?.name === 'reset') return this.reply({ content: 'Wyzerować wszystkie bonusy techu?', components: [{ type: 1, components: [
            { type: 2, style: 4, label: 'Wyzeruj cały tech', custom_id: `tech:${userId}:reset` },
            { type: 2, style: 2, label: 'Anuluj', custom_id: `tech:${userId}:cancel` },
          ] }] });
        }
        if (name === 'season' && sub?.name === 'reset') {
          this.management(interaction);
          const confirmation = sub.options?.find(option => option.name === 'confirmation')?.value;
          if (String(confirmation).trim().toUpperCase() !== 'BYEBYESEASON') throw new UserInputError('Potwierdź reset, wpisując BYEBYESEASON.');
          return { eagerReport: true, response: { type: 5, data: { flags: 64 } }, complete: async () => {
            const count = await this.database.seasonReset(guildId, userId, now, interaction.id);
            return this.reply(`Sezon zresetowany. Profile graczy: ${count}. Zasoby i tech: 0. Koszty domyślne: umiejętności x5 200, wierzchowiec 50.`).data;
          } };
        }
      }
      if (interaction.type === 3 || interaction.type === 5) {
        if (interaction.data.custom_id?.startsWith('vacation:')) {
          return new VacationCommands(this.database.vacations).handle(interaction, now, this);
        }
        if (interaction.type === 3 && interaction.data.custom_id === 'welcome:reports') {
          return this.reply({ content: '**📊 Raporty klanu**\nWybierz raport. Widzisz go tylko Ty.', embeds: [], components: Navigation.reports(userId, now) });
        }
        if (interaction.type === 3 && ['welcome:help', 'welcome:start', 'welcome:update', 'welcome:costs', 'welcome:extra'].includes(interaction.data.custom_id)) {
          return this.handle({ ...interaction, type: 2, data: { name: interaction.data.custom_id.split(':')[1] } }, now);
        }
        const [kind, owner, action, rawPage] = interaction.data.custom_id.split(':');
        if (owner !== userId) throw new UserInputError('Ten panel należy do innego gracza.');
        if (kind === 'ranking-copy' && interaction.type === 3) {
          if (!this.mobile || action !== 'show' || !/^[a-f0-9-]{36}$/i.test(rawPage ?? '')) throw new UserInputError('Ranking klanu jest niedostępny.');
          const view = this.mobile.clanRankings.report(guildId, userId, rawPage, true);
          if (!view.chunks) return this.reply(view);
          const [first, ...rest] = view.chunks;
          return { response: this.reply(first), followUps: rest.map(chunk => this.reply(chunk).data) };
        }
        if (kind === 'ascension-rank' && action === 'show' && interaction.type === 3) {
          const values = interaction.data.values ?? [];
          const categories = Ascension.ordered(values);
          if (!categories.length || categories.length !== values.length) throw new UserInputError('Wybierz dostępne kategorie.');
          const token = WeeklyReminders.tokenFromEnvironment();
          if (!token) throw new UserInputError('Raport wzniesień wymaga dostępu bota do listy członków Discorda.');
          return { response: { type: 5, data: { flags: 64 } }, complete: async () => {
            const discord = new ParticipationReminders(this.database, token);
            const ranks = await discord.ascensions(guildId);
            const [first, ...rest] = this.reports.ascensionRankings(snapshot(), categories, ranks);
            const allowed_mentions = { parse: [] };
            return { ...first, allowed_mentions, additionalMessages: rest.map(message => ({ ...message, allowed_mentions })) };
          } };
        }
        if (kind === 'resource-pick' && interaction.type === 3) {
          if (rawPage !== this.database.calendar.cycle(now).id) throw new UserInputError('Panel wygasł. Otwórz raport ponownie.');
          const keys = interaction.data.values;
          const allowed = ReportService.resourceOptions().map(([key]) => key);
          if (action !== 'show' || !Array.isArray(keys) || !keys.length || new Set(keys).size !== keys.length || keys.some(key => !allowed.includes(key))) throw new UserInputError('Wybierz zasoby z listy.');
          return this.reportReply('selected-resources', { ...snapshot(), resourceKeys: allowed.filter(key => keys.includes(key)) }, userId, now);
        }
        if (['report-days', 'report-show'].includes(kind) && interaction.type === 3) {
          if (!ReportDays.kinds.includes(action)) throw new UserInputError('Nieznany raport.');
          if (rawPage !== this.database.calendar.cycle(now).id) throw new UserInputError('Panel pochodzi z poprzedniego tygodnia. Otwórz raport ponownie.');
          const days = ReportDays.validate(kind === 'report-days' ? interaction.data.values : interaction.data.custom_id.split(':')[4]?.split(','));
          return kind === 'report-days' ? this.reply(ReportDays.panel(action, userId, this.database.calendar, now, days), 7)
            : this.reportReply(action, { ...snapshot(), reportDays: days }, userId, now, 4, guildId);
        }
        if (kind === 'selected' && interaction.type === 3) {
          const result = this.selectedReports.handle(rawPage, action, interaction.data.values, userId, guildId, snapshot(), this.database.calendar, now);
          return result.report ? this.reportReply('selected', result.report, userId, now, 4, guildId) : this.reply(result.panel, 7);
        }
        if (kind === 'warpromote' && interaction.type === 3) {
          this.management(interaction);
          if (!this.mobile) throw new UserInputError('Lista wojenna nie jest dostępna.');
          let promoted;
          try { promoted = this.mobile.warLists.promote(guildId, userId); } catch (error) { throw new UserInputError(error.message); }
          if (action === 'ping') void this.mobile.announcer?.send(guildId, promoted.war_day, promoted.request_id, this.mobile.listMessages(guildId));
          Navigation.officialWarList = true;
          return this.reply({ content: `✅ Podgląd jest teraz oficjalną listą wojenną (wojna ${promoted.war_day}). ${action === 'ping' ? 'Wysłano @everyone z listą na kanał przypomnień.' : 'Bez powiadomienia.'} Wszyscy zobaczą ją w /report war-list.`, embeds: [], components: Navigation.all(userId) }, 7);
        }
        if (kind === 'setup' && action === 'save-donations' && interaction.type === 5) {
          this.administrator(interaction);
          return this.reply('Wyścig używa stałych stawek gry i premii „Darowizny w wyścigu klanu” z /tech show.');
        }
        if (kind === 'setup' && interaction.type === 3) {
          this.administrator(interaction);
          if (action === 'vacation-role' || action === 'save-vacation-role') {
            const vacations = new VacationCommands(this.database.vacations);
            if (action === 'vacation-role') return this.reply(vacations.settings(userId, guildId), 7);
            const values = interaction.data.values;
            if (!Array.isArray(values) || values.length > 1) throw new UserInputError('Wybierz jedną rolę.');
            const id = values[0] ?? null;
            if (id !== null) ServerSetup.requireVacationRole(interaction.data.resolved?.roles?.[id], id, guildId);
            this.database.vacations.setRole(guildId, id);
            return this.reply(vacations.settings(userId, guildId, id ? 'Zapisano rolę urlopową.\n' : 'Wyłączono rolę urlopową.\n'), 7);
          }
          if (action === 'donations') return this.reply(this.donationReport(guildId,userId,now),7);
          if (action === 'clan-ranking') {
            if (!this.mobile) throw new UserInputError('Ranking klanu jest niedostępny.');
            return this.rankingReply(guildId, userId, interaction, /^[0-2]$/.test(rawPage ?? '') ? Number(rawPage) : 0, 7);
          }
          if (action === 'missing') return this.missingReport(interaction, now);
          if (action === 'participants') return this.reply(ServerSetup.participationPanel(userId, guildId, this.database), 7);
          if (action === 'save-participants') {
            this.database.setParticipationRoles(guildId, interaction.data.values);
            return this.reply(ServerSetup.participationPanel(userId, guildId, this.database, 'Zapisano role uczestników.'), 7);
          }
          if (action === 'ascension') return this.reply(ServerSetup.ascensionPanel(userId, guildId, this.database), 7);
          if (action.startsWith('save-ascension-')) {
            this.database.setAscensionRoles(guildId, action.slice('save-ascension-'.length), interaction.data.values);
            return this.reply(ServerSetup.ascensionPanel(userId, guildId, this.database, 'Zapisano role wzniesienia.'), 7);
          }
          if (action === 'management') return this.reply(ServerSetup.managementPanel(userId, guildId, this.database), 7);
          if (action === 'save-management') {
            this.database.setManagementRoles(guildId, interaction.data.values);
            return this.reply(ServerSetup.managementPanel(userId, guildId, this.database, 'Zapisano role zarządu.'), 7);
          }
          if (action === 'preview') {
            return this.reply(ServerSetup.preview());
          }
          if (action === 'home') return this.reply(ServerSetup.panel(userId, guildId, this.database, this.orders, now), 7);
          if (action === 'channel') return this.reply(ServerSetup.channelPanel(userId, guildId, this.database), 7);
          if (['forge-champion', 'save-forge-champion', 'clear-forge-champion', 'auto-forge-champion'].includes(action)) {
            let notice = '';
            if (action === 'save-forge-champion') {
              const values = interaction.data.values;
              const id = values?.[0];
              const member = interaction.data.resolved?.members?.[id];
              const selected = interaction.data.resolved?.users?.[id];
              if (!Array.isArray(values) || values.length !== 1 || !member || selected?.id !== id || selected.bot) {
                throw new UserInputError('Wybierz jednego uczestnika tego serwera.');
              }
              this.database.setForgeChampion(guildId, { userId: id }, now);
              notice = 'Ustawiono mistrza ręcznie.';
            } else if (action === 'clear-forge-champion') {
              this.database.setForgeChampion(guildId, { userId: null }, now);
              notice = 'Usunięto tytuł mistrza w tym tygodniu.';
            } else if (action === 'auto-forge-champion') {
              this.database.setForgeChampion(guildId, { automatic: true }, now);
              notice = 'Przywrócono wybór mistrza z rankingu.';
            }
            return this.reply(ServerSetup.forgeChampionPanel(userId, guildId, this.database, now, notice), 7);
          }
          if (action === 'forge-channel') return this.reply(ServerSetup.forgeChannelPanel(userId, guildId, this.database), 7);
          const [, panelAction, panelKind] = new RegExp(`^(|save-|repost-)panel-(${Object.keys(ClanPanel.kinds).join('|')})$`).exec(action) ?? [];
          if (panelAction === '') return this.reply(ServerSetup.clanPanel(userId, guildId, this.database, panelKind), 7);
          if (panelAction === 'repost-') {
            const panel = this.database.clanPanel(guildId, panelKind);
            if (!panel) throw new UserInputError('Najpierw wybierz kanał.');
            return this.publishPanel(interaction, userId, panelKind, panel.channelId);
          }
          if (action === 'control-channel') return this.reply(ServerSetup.controlChannelPanel(userId, guildId, this.database), 7);
          if (action === 'roles' || action === 'target') {
            const panel = action === 'roles' ? this.orders.setup(userId, guildId) : this.orders.targetSetup(userId, guildId);
            return this.reply(panel, 7);
          }
          if (panelAction === 'save-' || ['save-channel', 'save-forge-channel', 'save-control-channel'].includes(action)) {
            const values = interaction.data.values;
            if (!Array.isArray(values) || values.length > 1) throw new UserInputError('Wybierz jeden kanał.');
            const id = values[0] ?? null;
            const channel = interaction.data.resolved?.channels?.[id];
            if (id !== null && (!channel || channel.id !== id || ![0, 5].includes(channel.type) || (channel.guild_id && channel.guild_id !== guildId))) throw new UserInputError('Wybierz kanał tekstowy tego serwera.');
            if (panelKind) return this.publishPanel(interaction, userId, panelKind, id);
            if (action === 'save-forge-channel') {
              this.database.setForgeChannel(guildId, id);
              return this.reply(ServerSetup.forgeChannelPanel(userId, guildId, this.database,
                id ? 'Zapisano kanał Kuźni. Panel „Zagraj w Kuźnię” pojawi się na dole kanału.' : 'Wyłączono publikowanie Kuźni.'), 7);
            }
            if (action === 'save-control-channel') {
              this.database.recordScreenshots.control.setChannel(guildId, id);
              return this.reply(ServerSetup.controlChannelPanel(userId, guildId, this.database, id ? 'Zapisano kanał kontroli.' : 'Wyłączono wysyłkę kontroli.'), 7);
            }
            this.database.setReminderChannel(guildId, id);
            return this.reply(ServerSetup.channelPanel(userId, guildId, this.database, id ? 'Zapisano kanał przypomnień.' : 'Przypomnienia wyłączone.'), 7);
          }
          throw new UserInputError('Nieznana opcja ustawień.');
        }
        if (kind === 'delete' && interaction.type === 3) {
          this.management(interaction);
          const cycle = rawPage;
          const page = Number(interaction.data.custom_id.split(':')[4]);
          if (!['page', 'remove'].includes(action) || !Number.isSafeInteger(page) || page < 0) throw new UserInputError('Nieprawidłowa lista graczy.');
          if (cycle !== this.database.calendar.cycle(now).id) throw new UserInputError('Lista pochodzi z poprzedniego tygodnia. Otwórz /delete ponownie.');
          let players = snapshot().players;
          let notice = '';
          if (action === 'remove') {
            WeeklyPlayerRemoval.validateSelection(players, page, interaction.data.values);
            const count = this.database.deleteWeeklyPlayers(guildId, interaction.data.values, cycle, now);
            notice = `Usunięto graczy z tego tygodnia: **${count}**.`;
            players = snapshot().players;
          }
          return this.reply(WeeklyPlayerRemoval.panel(userId, players, cycle, page, notice), 7);
        }
        if (kind === 'orders' && interaction.type === 3) {
          if (action === 'target-mode' || action === 'target-role') {
            this.administrator(interaction);
            const values = interaction.data.values;
            if (!Array.isArray(values) || values.length !== 1) throw new UserInputError('Wybierz dokładnie jedną opcję.');
            const value = values[0];
            if (action === 'target-role') this.database.setPingTarget(guildId, 'role', value);
            else if (value === 'role') return this.reply(this.orders.targetSetup(userId, guildId, true), 7);
            else this.database.setPingTarget(guildId, value);
            return this.reply(this.orders.targetSetup(userId, guildId), 7);
          }
          if (action === 'setup') {
            this.administrator(interaction);
            this.database.setPingRoles(guildId, interaction.data.values);
            return this.reply(this.orders.setup(userId, guildId), 7);
          }
          return this.orders.publish(interaction, action, now);
        }
        if (kind === 'menu' && interaction.type === 3) {
          if (action === 'reports') {
            return this.reply({ content: '**📊 Raporty klanu**\nWybierz raport. Widzisz go tylko Ty.', embeds: [], components: [...Navigation.reports(userId, now),
              { type: 1, components: [{ type: 2, style: 2, label: 'Menu', emoji: { name: '🏠' }, custom_id: `menu:${userId}:start` }] }] }, 7);
          }
          const data = action === 'phone' ? { name: 'mobile', options: [{ name: 'pair' }] } : ['help', 'start'].includes(action) ? { name: action } : action === 'tech-show' ? { name: 'tech', options: [{ name: 'show' }] } : null;
          if (!data) throw new UserInputError('Nieznana opcja menu.');
          const result = await this.handle({ ...interaction, type: 2, data }, now);
          return this.reply({ content: '', embeds: [], components: Navigation.start(userId, this.activityLinks).components, ...result.data, flags: undefined }, 7);
        }
        if (kind === 'resources' && action === 'save-costs' && interaction.type === 5) {
          const values = ResourceForm.parse(interaction.data.components);
          if (Object.keys(values).some(key => !['skill_cost_x5', 'mount_cost'].includes(key))) throw new UserInputError('Nieznane pole kosztu.');
          return this.saveResources(interaction, values, now, snapshot().tech);
        }
        if (kind === 'resources' && interaction.type === 3) {
          if (action === 'costs' || action === 'mount-cost') return ResourceForm.costs(userId, this.database.profile(guildId, userId));
          // Keep old private cost buttons usable after deployment.
          if (action === 'cost') return ResourceForm.costs(userId, this.database.profile(guildId, userId));
          if (action === 'open') return ResourceForm.open(userId, this.database.profile(guildId, userId));
          if (action === 'open-extra') return ResourceForm.openExtras(userId, this.database.profile(guildId, userId));
        }
        if (kind === 'resources' && action === 'save' && interaction.type === 5) {
          const values = ResourceForm.parse(interaction.data.components);
          if (Object.keys(values).some(key => ResourceForm.extras.some(([extra]) => extra === key))) throw new UserInputError('Otwórz formularz Dodatkowe informacje.');
          return this.saveResources(interaction, values, now, snapshot().tech);
        }
        if (kind === 'resources' && action === 'save-all' && interaction.type === 5) {
          return this.saveResources(interaction,ResourceForm.parse(interaction.data.components,{legacyCombined:true}),now,snapshot().tech);
        }
        if (kind === 'resources' && action === 'save-extra' && interaction.type === 5) {
          const values = ResourceForm.parse(interaction.data.components);
          if (Object.keys(values).some(key => !ResourceForm.extras.some(([extra]) => extra === key))) throw new UserInputError('Nieznane pole dodatkowych informacji.');
          return this.saveResources(interaction, values, now, snapshot().tech);
        }
        if (kind === 'resources' && action === 'save-cost' && interaction.type === 5) {
          const values = ResourceForm.parse(interaction.data.components);
          if (Object.keys(values).length !== 1 || !('skill_cost_x5' in values)) throw new UserInputError('Podaj koszt x5.');
          return this.saveResources(interaction, values, now, snapshot().tech);
        }
        if (['report', 'report-page'].includes(kind) && interaction.type === 3) {
          if (['war-list','war-test','war-list-preview'].includes(action)) {
            if (!this.mobile) throw new UserInputError('Lista wojenna nie jest dostępna.');
            const page = Number(rawPage);
            if (!Number.isSafeInteger(page) || page < 0) throw new UserInputError('Nieprawidłowa strona.');
            try { return this.warReportReply(this.mobile.warLists.report(guildId, userId, now, page,action!=='war-list'),interaction,7); }
            catch (error) { throw new UserInputError(error.message); }
          }
          if (action === 'clan-ranking') {
            if (!this.mobile) throw new UserInputError('Ranking klanu jest niedostępny.');
            return this.rankingReply(guildId, userId, interaction, /^[0-2]$/.test(rawPage ?? '') ? Number(rawPage) : 0, 7);
          }
          if (action === 'donations') return this.reply(this.donationReport(guildId,userId,now),7);
          if (action === 'clan-tech') return this.reply({content:this.techView(snapshot().tech),embeds:[],components:Navigation.all(userId)},7);
          if (action === 'ascensions') return this.ascensionRankingMenu(userId);
          if (action === 'missing') return this.missingReport(interaction, now);
          if (ReportDays.kinds.includes(action)) return this.reply(ReportDays.panel(action, userId, this.database.calendar, now), 7);
          if (action === 'selected') return this.reply(this.selectedReports.open(userId, guildId, snapshot(), this.database.calendar, now), 7);
          if (action === 'selected-resources') return this.reply(this.resourcePicker(userId, now), 7);
          const page = Number(rawPage);
          if (!['player', 'clan', 'clan-details', 'clan-ultra', 'resources', 'updated'].includes(action) || !Number.isSafeInteger(page) || page < 0) throw new UserInputError('Nieprawidłowa strona.');
          return this.reportReply(action, snapshot(), userId, now, 7, guildId);
        }
        if (kind === 'tech') {
          this.management(interaction);
          if (action === 'cancel') return this.reply({ content: 'Anulowano.', components: [] }, 7);
          if (action === 'reset') { this.database.resetTech(guildId); return this.reply({ content: 'Tech wyzerowany.', components: [] }, 7); }
          if (action === 'select' && interaction.type === 3) {
            const key = interaction.data.values?.[0];
            const rule=Technology.rule(key);
            if (!rule) throw new UserInputError('Nieznana technologia.');
            return { type: 9, data: { custom_id: `tech:${userId}:save:${key}`, title: Technology.label(key), components: [{ type: 1, components: [
              { type: 4, custom_id: 'percentage', label: `Bonus (0–${rule.max}%, co ${rule.step}%)`, style: 1, value: String(snapshot().tech[key]), required: true, max_length: 8 },
            ] }] } };
          }
          if (action === 'save' && interaction.type === 5) {
            const key = rawPage;
            const input = interaction.data.components.flatMap(row => row.components).find(field => field.custom_id === 'percentage')?.value;
            const rule=Technology.rule(key);
            if(!rule)throw new UserInputError('Nieznana technologia.');
            const value = NumberParser.percentage(input,rule);
            const old = snapshot().tech[key];
            this.database.updateTech(guildId, key, value);
            return this.reply(this.panel(userId, snapshot().tech, `${Technology.label(key)}: ${old}% → ${value}%.`), interaction.message ? 7 : 4);
          }
        }
      }
      throw new UserInputError('Nieznana komenda lub panel.');
    } catch (error) {
      if (error.code?.startsWith('ERR_SQLITE') || error.code?.startsWith('SQLITE')) {
        console.error('Database operation failed:', error.code);
        return this.reply('Nie udało się zapisać danych. Spróbuj ponownie.');
      }
      if (error instanceof UserInputError) return this.reply(error.message);
      console.error('Command failed:', error.code ?? error.name);
      return this.reply('Nie udało się wykonać komendy. Spróbuj ponownie.');
    }
  }
}


