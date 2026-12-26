import { battleWindow } from '../domain/WarPreparation.js';
export class Navigation {
  /** Set per interaction: this week already has an official war list (e.g. a promoted preview). */
  static officialWarList = false;
  static welcome() {
    return [{ type: 1, components: [
      { type: 2, style: 2, label: 'Pomoc', emoji: { name: '❓' }, custom_id: 'welcome:help' },
      { type: 2, style: 1, label: 'Start', emoji: { name: '🏠' }, custom_id: 'welcome:start' },
    ] }];
  }
  static update(userId) {
    return [{ type: 1, components: [{ type: 2, style: 1, label: 'Wpisz / edytuj dane',
      emoji: { name: '✏️' }, custom_id: `resources:${userId}:open` },
      { type: 2, style: 2, label: 'Edytuj koszty', emoji: { name: '🔑' }, custom_id: `resources:${userId}:costs` },
      { type: 2, style: 2, label: 'Dodatkowe informacje', emoji: { name: '🧪' }, custom_id: `resources:${userId}:open-extra` }] }];
  }

  static all(userId) { return [...this.update(userId), ...this.reports(userId)]; }

  /**
   * The private player menu: the form, the reports, and only what no Activity covers yet.
   * `links` are the configured Activities (Activities.links()); without one, its button opens the Discord version. The management panel is left out on purpose: it has its own channel.
   */
  static start(userId, links = []) {
    const activity = name => links.find(link => link.name === name);
    const button = (style, label, name, id) => ({ type: 2, style, label, emoji: { name }, custom_id: id });
    const main = (name, label, emoji, id) => activity(name)
      ? button(1, label, emoji, `activity:${name}`) : button(1, label, emoji, id);
    return { content: '**🏠 BotysławSmith: menu gracza**\nWybierz opcję. Ten panel i raporty widzisz tylko Ty.', embeds: [],
      components: [{ type: 1, components: [
        main('dane', 'Formularz', '✏️', `resources:${userId}:open`),
        main('raporty', 'Raporty', '📊', `menu:${userId}:reports`),
      ] }, { type: 1, components: [
        // The Discord form holds five fields, so costs and extra resources keep their buttons until the Activity takes over.
        ...(activity('dane') ? [] : [button(2, 'Edytuj koszty', '🔑', `resources:${userId}:costs`), button(2, 'Dodatkowe informacje', '🧪', `resources:${userId}:open-extra`)]),
        // The reports show the clan technology to everyone.
        ...(activity('raporty') ? [] : [button(2, 'Pokaż tech', '🔬', `menu:${userId}:tech-show`)]),
        button(2, 'Połącz telefon', '📱', `menu:${userId}:phone`),
        button(2, 'Pomoc', '❓', `menu:${userId}:help`),
      ] }] };
  }

  static reports(userId, now = new Date()) {
    return [{ type: 1, components: [
      ['player', 'Mój raport', '📊'], ['clan', 'Raport klanu', '👥'], ['clan-details', 'Szczegóły klanu', '📋'], ['clan-ultra', 'Ultra szczegóły', '🔎'], ['selected', 'Wybrani gracze', '📌'],
    ].map(([kind, label, name]) => ({ type: 2, style: 2, label, emoji: { name }, custom_id: `report:${userId}:${kind}:0` })) },
    { type: 1, components: [
      ['resources', 'Zasoby klanu', '🎒'], ['selected-resources', 'Wybrane zasoby', '🎒'], ['updated', 'Zaktualizowali dziś', '✅'], ['missing', 'Brak aktualizacji', '📋'],
    ].map(([kind, label, name]) => ({ type: 2, style: 2, label, emoji: { name }, custom_id: `report:${userId}:${kind}:0` })) },
    { type: 1, components: [['war-list', 'Lista wojenna', '⚔️'], ['clan-ranking', 'Ranking klanu', '🏆'], ['ascensions', 'Ranking wzniesień', '⛰️'], ['donations', 'Wyścig klanu', '🏁']]
    .map(([kind, label, name]) => ({ type: 2, style: 2, label, emoji: { name }, custom_id: `report:${userId}:${kind}:0`,
      // The official war list exists only on Sunday: the button is greyed out the rest of the week.
      ...(kind === 'war-list' && !battleWindow(now) && !Navigation.officialWarList ? { disabled: true } : {}) })) }];
  }
}
