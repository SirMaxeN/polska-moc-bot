import { ClanPanel } from './ClanPanel.js';
import { Navigation } from './Navigation.js';
import { DailyReminders } from './DailyReminders.js';
import { WeeklyReminders } from './WeeklyReminders.js';
import { Ascension } from '../domain/Ascension.js';
import { UserInputError } from '../domain/UserInputError.js';

const ResourceLabels = { hammers: 'młotki', pets: 'zwierzaki/jajka', mount_keys: 'klucze', mounts: 'wierzchowce', skill_tickets: 'bilety' };

export class ServerSetup {
  static managementPanel(userId, guildId, database, notice = '') {
    const saved = database.managementRoles(guildId);
    return { content: `${notice ? `${notice}\n\n` : ''}**👑 Dostęp zarządu**\nWybierz role uprawnione do /hello, /delete, zmian i resetu techu oraz /season reset. Administrator zawsze ma dostęp, a /setup zmienia tylko on. Wyczyszczenie wyboru pozostawia dostęp tylko administratorom.\nDostęp do /ping ustawiasz osobno.`,
      embeds: [], components: [{ type: 1, components: [{ type: 6, custom_id: `setup:${userId}:save-management`, min_values: 0, max_values: 10,
        placeholder: 'Role zarządu', ...(saved.length ? { default_values: saved.map(id => ({ id, type: 'role' })) } : {}),
      }] }, this.back(userId)] };
  }
  /** The vacation role is added and removed by the bot, so it must be an ordinary role without power over the server. */
  static requireVacationRole(role, id, guildId) {
    if (id === guildId || role?.id !== id || role.managed || !/^\d+$/.test(role.permissions ?? '') || (BigInt(role.permissions) & 8n) !== 0n) {
      throw new UserInputError('Wybierz osobną rolę urlopową bez uprawnienia Administrator.');
    }
  }
  static participationPanel(userId, guildId, database, notice = '') {
    const saved = database.participationRoles(guildId);
    return { content: `${notice}\n**👥 Uczestnicy wojny**\nWybierz role osób, które powinny wpisywać zasoby. Wystarczy jedna z wybranych ról. Boty są pomijane. Przypomnienia pokażą osoby bez wpisu w tym tygodniu i osobno zapisanych bez aktualizacji od ostatniego resetu dnia gry. Wyczyszczenie wyboru wyłącza listy.\nW Discord Developer Portal musi być włączone Server Members Intent.`, embeds: [],
      components: [{ type: 1, components: [{ type: 6, custom_id: `setup:${userId}:save-participants`, min_values: 0, max_values: 10, placeholder: 'Role uczestników', ...(saved.length ? { default_values: saved.map(id => ({ id, type: 'role' })) } : {}) }] }, this.back(userId)] };
  }
  static ascensionPanel(userId, guildId, database, notice = '') {
    const saved = database.ascensionRoles(guildId);
    return { content: `${notice ? `${notice}\n\n` : ''}**${Ascension.emoji} Wzniesienia**\nDla każdego wzniesienia wybierz rolę, którą nadajecie graczom w trakcie wzniesienia. Zasoby takich graczy pokazujemy z ${Ascension.emoji}, a ich punkty liczymy osobno („+ ${Ascension.emoji} … pkt ze wzniesienia”), bo mogą zostać zużyte na wzniesienie.\n`
      + Object.entries(Ascension.types).map(([type, item]) => `• **${item.label}** (${item.resources.map(key => ResourceLabels[key]).join(', ')}): ${saved[type]?.length ? saved[type].map(id => `<@&${id}>`).join(', ') : `nie wybrano · rozpoznaję rolę o nazwie „${item.role}”`}`).join('\n')
      + '\nWyczyszczenie wyboru przywraca rozpoznawanie po nazwie roli.',
    embeds: [], components: [...Object.entries(Ascension.types).map(([type, item]) => ({ type: 1, components: [{ type: 6, custom_id: `setup:${userId}:save-ascension-${type}`, min_values: 0, max_values: 5,
      placeholder: `Wzniesienie: ${item.label}`, ...(saved[type]?.length ? { default_values: saved[type].map(id => ({ id, type: 'role' })) } : {}) }] })), this.back(userId)] };
  }
  static preview() {
    const days = Array.from({ length: 7 }, (_, i) => DailyReminders.message(`2026-10-${19 + i}`));
    return { content: '**🧪 Podgląd wszystkich przypomnień: tylko dla Ciebie**\nNie wykonano resetu ani wysyłki na kanał. Na końcu pokazujemy przykładowe listy uczestników; nazwy są fikcyjne.',
      embeds: [...[...days, WeeklyReminders.message()].map((message, index) => ({
        title: index === 7 ? '🔄 Reset tygodniowy: poniedziałek 00:00 UTC (01:00 zimą / 02:00 latem w Polsce)' : `🔔 ${DailyReminders.weekdays[(index + 1) % 7]}: 20:00`,
        description: message.content, color: 0xc72c3b,
      })), { title: '👥 Przykładowe listy pod przypomnieniem', description: '**Dane przykładowe: fikcyjne nazwy**\nWpisani: **8/10 członków**\nW rzeczywistym przypomnieniu pojawią się osoby z wybranych ról.\n\n**🔴 Bez wpisu w tym tygodniu: 2**\n❗ Gracz Alfa\n❗ Gracz Beta\n\n**🕒 Zapisani, ale bez dzisiejszej aktualizacji: 2**\nGracz Gamma\nGracz Delta', color: 0xc72c3b }], components: Navigation.welcome() };
  }
  static back(userId, refresh = false) {
    return { type: 1, components: [{ type: 2, style: 2, label: refresh ? 'Odśwież' : 'Ustawienia serwera', emoji: { name: refresh ? '🔄' : '⚙️' }, custom_id: `setup:${userId}:home` }] };
  }

  static panel(userId, guildId, database, orders, now = new Date()) {
    const channel = database.reminderChannel(guildId);
    const forgeChannel = database.forgeChannel(guildId);
    const controlChannel = database.recordScreenshots.control.channel(guildId);
    const roles = database.pingRoles(guildId);
    const next = database.calendar.cycle(now).end;
    const minutes = Math.max(1, Math.ceil((next - now) / 60000));
    const days = Math.floor(minutes / 1440);
    const hours = Math.floor(minutes % 1440 / 60);
    const remaining = [days ? `${days} dni` : '', hours ? `${hours} godz.` : '', minutes % 60 ? `${minutes % 60} min` : ''].filter(Boolean).join(' ');
    const format = value => new Intl.DateTimeFormat('pl-PL', { timeZone: 'Europe/Warsaw', dateStyle: 'short', timeStyle: 'short' }).format(new Date(value));
    const last = database.lastReminder(guildId);
    return { content: '**⚙️ Ustawienia serwera**\nDostępne tylko dla administratorów serwera.\n\n'
      + `**👑 Role zarządu:** ${database.managementRoles(guildId).length ? database.managementRoles(guildId).map(id => `<@&${id}>`).join(', ') : 'tylko administratorzy'}\n\n`
      + `**👥 Role uczestników:** ${database.participationRoles(guildId).map(id => `<@&${id}>`).join(', ') || 'listy wyłączone'}\n\n`
      + `**${Ascension.emoji} Wzniesienia:** ${Object.entries(Ascension.types).map(([type, item]) => `${item.label}: ${database.ascensionRoles(guildId)[type]?.map(id => `<@&${id}>`).join(', ') || 'po nazwie roli'}`).join(' · ')}\n\n`
      + `**🔔 Kanał przypomnień:** ${channel ? `<#${channel}>` : 'wyłączone'}\n`
      + '**Codziennie:** 20:00, czas polski.\n'
      + `**Następne codzienne:** ${channel ? format(DailyReminders.next(now, database.calendar)) : 'wyłączone: wybierz kanał'}\n`
      + `**Ostatnie codzienne:** ${database.lastDailyReminder(guildId) ? format(database.lastDailyReminder(guildId)) : 'jeszcze nie wysłano'}\n`
      + '**Reset tygodniowy:** poniedziałek 00:00 UTC (01:00 zimą / 02:00 latem w Polsce), czas polski.\n'
      + `**Następne przypomnienie:** ${channel ? `${format(next)} · za ${remaining}` : 'wyłączone: wybierz kanał'}\n`
      + `**Ostatnia udana wysyłka:** ${last ? format(last) : 'jeszcze nie wysłano'}\n`
      + '-# Czas polski. Odliczanie jest aktualne na moment otwarcia panelu.\n\n'
      + `**⚒️ Kanał Kuźni:** ${forgeChannel ? `<#${forgeChannel}>` : 'wyłączony'}
`
      + Object.entries(ClanPanel.kinds).map(([kind, { name, emoji }]) => {
        const id = database.clanPanel(guildId, kind)?.channelId;
        return `**${emoji} ${name}:** ${id ? `<#${id}>` : 'nie wybrano'}\n`;
      }).join('')
      + `**📱 Kanał kontroli:** ${controlChannel ? `<#${controlChannel}>` : 'nie wybrano'}\n`
      + `**🛡️ Dostęp do /ping:** ${roles.length ? roles.map(id => `<@&${id}>`).join(', ') : 'brak uprawnionych ról'}\n`
      + `**📣 Odbiorca pingów:** ${orders.targetLabel(guildId)}\n`
      + '**🏁 Wyścig klanu:** 2 🧪 = 1 pkt · 1 💎 = 1 pkt · premia z /tech show.',
    embeds: [], components: [{ type: 1, components: [
      ['channel', 'Kanał przypomnień', '🔔'], ['roles', 'Dostęp do /ping', '🛡️'], ['target', 'Odbiorca pingów', '📣'], ['management', 'Role zarządu', '👑'], ['participants', 'Uczestnicy wojny', '👥'],
    ].map(([action, label, name]) => ({ type: 2, style: 2, label, emoji: { name }, custom_id: `setup:${userId}:${action}` })) },
    { type: 1, components: [...this.back(userId, true).components,
      { type: 2, style: 2, label: 'Wzniesienia', emoji: { name: Ascension.emoji }, custom_id: `setup:${userId}:ascension` },
      { type: 2, style: 2, label: 'Brakujące aktualizacje', emoji: { name: '📋' }, custom_id: `setup:${userId}:missing` },
      { type: 2, style: 2, label: 'Podgląd wszystkich przypomnień', emoji: { name: '🧪' }, custom_id: `setup:${userId}:preview` },
      { type: 2, style: 2, label: 'Wyścig klanu', emoji: { name: '🏁' }, custom_id: `setup:${userId}:donations` },
    ] }, { type: 1, components: [
      { type: 2, style: 2, label: 'Kanał Kuźni', emoji: { name: '⚒️' }, custom_id: `setup:${userId}:forge-channel` },
      { type: 2, style: 2, label: 'Mistrz Kuźni', emoji: { name: '👑' }, custom_id: `setup:${userId}:forge-champion` },
      { type: 2, style: 2, label: 'Rola urlopowa', emoji: { name: '🏖️' }, custom_id: `setup:${userId}:vacation-role` },
      { type: 2, style: 2, label: 'Kanał kontroli', emoji: { name: '📱' }, custom_id: `setup:${userId}:control-channel` },
    ] }, { type: 1, components: Object.entries(ClanPanel.kinds).map(([kind, { name, emoji }]) =>
      ({ type: 2, style: 2, label: name, emoji: { name: emoji }, custom_id: `setup:${userId}:panel-${kind}` })) }] };
  }

  static forgeChampionPanel(userId, guildId, database, now, notice = '') {
    const record = database.forgeChampion(guildId);
    const matcher = new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Warsaw', year: 'numeric', month: '2-digit', day: '2-digit' });
    const monday = (instant) => {
      const day = new Date(matcher.format(instant) + 'T00:00:00Z');
      day.setUTCDate(day.getUTCDate() - (day.getUTCDay() + 6) % 7);
      return day.getTime();
    };
    const manual = record && !record.automatic && monday(record.updatedAt) === monday(now);
    const title = manual ? (record.userId ? `ręcznie wybrany <@${record.userId}>` : 'bez mistrza') : 'z rankingu';
    return { content: `${notice ? `${notice}\n\n` : ''}**👑 Mistrz Kuźni**\nAktualnie: ${title}.\n`
      + 'Ręczne zmiany obowiązują do poniedziałku o północy czasu polskiego. „Usuń mistrza” zostawia tytuł wolny, a „Z rankingu” natychmiast przywraca automatyczny wybór.',
      embeds: [], components: [
        { type: 1, components: [{ type: 5, custom_id: `setup:${userId}:save-forge-champion`,
          placeholder: 'Wybierz mistrza', min_values: 1, max_values: 1 }] },
        { type: 1, components: [
          { type: 2, style: 2, label: 'Usuń mistrza', custom_id: `setup:${userId}:clear-forge-champion` },
          { type: 2, style: 2, label: 'Z rankingu', custom_id: `setup:${userId}:auto-forge-champion` },
        ] }, this.back(userId)] };
  }

  static forgeChannelPanel(userId, guildId, database, notice = '') {
    const channel = database.forgeChannel(guildId);
    return { content: `${notice ? `${notice}

` : ''}**⚒️ Kanał Kuźni Botysława**
`
      + `Aktualnie: ${channel ? `<#${channel}>` : 'wyłączony'}. Tu pojawią się rankingi, wyniki tygodnia i udostępniane postacie.
`
      + 'Bot potrzebuje uprawnień do wyświetlania kanału, wysyłania wiadomości i załączania plików. Wyczyszczenie wyboru wyłącza publikowanie.',
      embeds: [], components: [{ type: 1, components: [{ type: 8, custom_id: `setup:${userId}:save-forge-channel`,
        channel_types: [0, 5], min_values: 0, max_values: 1, placeholder: 'Wybierz kanał Kuźni',
        ...(channel ? { default_values: [{ id: channel, type: 'channel' }] } : {}),
      }] }, this.back(userId)] };
  }

  static clanPanel(userId, guildId, database, kind, notice = '') {
    const { name, emoji, setup } = ClanPanel.kinds[kind];
    const channel = database.clanPanel(guildId, kind)?.channelId;
    return { content: `${notice ? `${notice}\n\n` : ''}**${emoji} ${name}**\nAktualnie: ${channel ? `<#${channel}>` : 'nie wybrano'}.\n`
      + `Po wybraniu kanału bot od razu opublikuje na nim ${setup}. Post widzą wszyscy na tym kanale. `
      + 'Gdy ktoś napisze pod nim, bot w około minutę przeniesie go na sam dół, bez powiadomień.\n'
      + 'Zmiana kanału przenosi post, a wyczyszczenie wyboru go usuwa.\n'
      + 'Bot potrzebuje uprawnień do wyświetlania kanału, wysyłania wiadomości i osadzania linków.',
    embeds: [], components: [{ type: 1, components: [{ type: 8, custom_id: `setup:${userId}:save-panel-${kind}`,
      channel_types: [0, 5], min_values: 0, max_values: 1, placeholder: 'Wybierz kanał',
      ...(channel ? { default_values: [{ id: channel, type: 'channel' }] } : {}),
    }] }, { type: 1, components: [
      ...(channel ? [{ type: 2, style: 1, label: 'Opublikuj ponownie', emoji: { name: '🔄' }, custom_id: `setup:${userId}:repost-panel-${kind}` }] : []),
      ...this.back(userId).components,
    ] }] };
  }

  static controlChannelPanel(userId, guildId, database, notice = '') {
    const channel = database.recordScreenshots.control.channel(guildId);
    return { content: `${notice ? `${notice}\n\n` : ''}**📱 Kanał kontroli**\nAktualnie: ${channel ? `<#${channel}>` : 'nie wybrano'}.\n`
      + 'Tu aplikacja Botysław Skaner wyśle screeny graczy z „Kontroli”, a bot posortuje je do kartotek. Wybierz kanał z panelem kartotek. '
      + 'Kontrolę mogą robić tylko role zarządu i administratorzy. Wyczyszczenie wyboru wyłącza wysyłkę.',
    embeds: [], components: [{ type: 1, components: [{ type: 8, custom_id: `setup:${userId}:save-control-channel`,
      channel_types: [0, 5], min_values: 0, max_values: 1, placeholder: 'Wybierz kanał kontroli',
      ...(channel ? { default_values: [{ id: channel, type: 'channel' }] } : {}),
    }] }, this.back(userId)] };
  }

  static channelPanel(userId, guildId, database, notice = '') {
    const channel = database.reminderChannel(guildId);
    return { content: `${notice ? `${notice}\n\n` : ''}**🔔 Kanał automatycznych przypomnień**\n`
      + `Aktualnie: ${channel ? `<#${channel}>` : 'wyłączone'}.\nCodziennie o 20:00 bot przypomni o aktualizacji danych i akcjach danego dnia. Po resecie w poniedziałek przy resecie dnia gry (00:00 UTC) poprosi o nowe zasoby. Czas polski. Koszty graczy pozostają.\nWybierz kanał, na którym bot może wyświetlać kanał i wysyłać wiadomości z osadzonymi linkami. Wyczyszczenie wyboru wyłącza wszystkie przypomnienia. Automatyczna wiadomość nie oznacza @everyone ani ról.`,
    embeds: [], components: [{ type: 1, components: [{ type: 8, custom_id: `setup:${userId}:save-channel`,
      channel_types: [0, 5], min_values: 0, max_values: 1, placeholder: 'Wybierz kanał przypomnień',
      ...(channel ? { default_values: [{ id: channel, type: 'channel' }] } : {}),
    }] }, this.back(userId)] };
  }
}
