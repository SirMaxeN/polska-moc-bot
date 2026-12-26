import { updateChannel } from './RecruitingCommands.js';

/** Discord's "suppress notifications": the post appears without a push or a sound. */
const silent = 4096;
const api = 'https://discord.com/api/v10';

const button = (style, label, emoji, id) => ({ type: 2, style, label, emoji: { name: emoji }, custom_id: `welcome:${id}` });

/** A public post with a picture on a channel chosen in /setup. Every kind has its own channel, at most one post per server. */
export class ClanPanel {
  static kinds = {
    reports: {
      name: 'Kanał raportów', emoji: '📊', activity: 'raporty', image: 'reports-panel.png', title: '📊 Raporty klanu',
      description: 'Zobacz punkty, zasoby i rankingi klanu. Kliknij przycisk pod grafiką: raporty otworzą się tylko dla Ciebie.',
      setup: 'post z grafiką i przyciskiem do raportów',
      buttons: [button(1, 'Otwórz raporty', '📊', 'reports'), button(2, 'Pomoc', '❓', 'help')],
    },
    data: {
      name: 'Kanał wpisywania danych', emoji: '✏️', activity: 'dane', image: 'data-panel.png', title: '✏️ Wpisz swoje dane',
      description: 'Wpisz, co masz teraz w grze. Kliknij przycisk pod grafiką: formularz widzisz tylko Ty.\nZrób to po każdej większej zmianie zasobów.',
      setup: 'post z grafiką i przyciskami do formularzy',
      buttons: [button(1, 'Wpisz / edytuj dane', '✏️', 'update'), button(2, 'Edytuj koszty', '🔑', 'costs'), button(2, 'Dodatkowe informacje', '🧪', 'extra'), button(2, 'Pomoc', '❓', 'help')],
    },
    management: {
      name: 'Kanał zarządu', emoji: '👑', activity: 'zarzad', image: 'management-panel.png', title: '👑 Panel zarządu', activityOnly: true,
      description: 'Braki, rozkazy, technologia, gracze i sezon w jednym miejscu. Panel działa tylko dla zarządu, a ustawienia tylko dla administratorów.',
      setup: 'post z grafiką i przyciskiem do panelu zarządu',
      buttons: [button(2, 'Pomoc', '❓', 'help')],
    },
  };

  constructor(database, token, kind, links = [], request = fetch) {
    this.database = database; this.token = token; this.kind = kind; this.request = request;
    this.links = links.filter(link => link.name === ClanPanel.kinds[kind].activity);
  }

  message() {
    const { title, description, image, buttons } = ClanPanel.kinds[this.kind];
    const activities = this.links.map(({ name, label, emoji }) => ({ type: 2, style: 1, label, emoji: { name: emoji }, custom_id: `activity:${name}` }));
    return { embeds: [{
      title, description, color: 0xc72c3b, image: { url: `https://komars.eu/discord/botyslaw-smith/${image}` },
    }], components: [...(activities.length ? [{ type: 1, components: activities }] : []),
      // The Activity replaces the old forms and menus; only the help stays next to it.
      { type: 1, components: activities.length ? buttons.filter(item => item.custom_id === 'welcome:help') : buttons }], allowed_mentions: { parse: [] }, flags: silent };
  }

  /**
   * Posts on `channelId` (null turns the post off) and removes the previous post.
   * The new post comes first, so a failure never leaves the server without one. Returns a notice for the manager.
   */
  publish(guildId, channelId, nonce) {
    return updateChannel(`clan-panel:${this.kind}:${guildId}`, async () => {
      if (!this.token) return 'Bot nie może teraz publikować wiadomości.';
      const previous = this.database.clanPanel(guildId, this.kind);
      if (channelId === null) {
        if (previous && !await this.remove(previous)) return 'Nie udało się usunąć posta. Spróbuj ponownie.';
        this.database.setClanPanel(guildId, this.kind, null);
        return 'Usunięto post i wyłączono kanał.';
      }
      if (ClanPanel.kinds[this.kind].activityOnly && !this.links.length) return 'To Activity nie jest jeszcze włączone, więc post nie miałby działającego przycisku.';
      const response = await this.call(`/channels/${channelId}/messages`, 'POST', { ...this.message(), nonce, enforce_nonce: true });
      if ([403, 404].includes(response?.status)) return 'Bot nie ma dostępu do tego kanału. Daj mu uprawnienia: wyświetlanie kanału, wysyłanie wiadomości i osadzanie linków.';
      if (!response?.ok) return 'Discord nie przyjął posta. Spróbuj ponownie za chwilę.';
      const { id } = await response.json();
      this.database.setClanPanel(guildId, this.kind, { channelId, messageId: id });
      if (previous && previous.messageId !== id && !await this.remove(previous)) return 'Opublikowano post, ale poprzedniego nie udało się usunąć. Usuń go ręcznie.';
      return 'Opublikowano post.';
    });
  }

  /**
   * Keeps every post the last message of its channel, and brings back a deleted or outdated one. The bot gets no live events,
   * so the minute maintenance calls this. Posts sharing a channel do not chase each other. Nobody is notified about a move.
   */
  static async keepLast(database, token, links = [], request = fetch, logger = console) {
    const panels = database.clanPanels(), own = new Set(panels.map(panel => panel.messageId));
    for (const { guildId, kind, channelId, messageId } of panels) {
      if (!Object.hasOwn(ClanPanel.kinds, kind)) continue;
      try {
        const panel = new ClanPanel(database, token, kind, links, request);
        const response = await panel.call(`/channels/${channelId}/messages?limit=10`, 'GET');
        if (!response?.ok) continue;
        const messages = await response.json(), place = messages.findIndex(message => message.id === messageId);
        const current = place >= 0 && panel.links.every(link => JSON.stringify(messages[place].components ?? []).includes(`"activity:${link.name}"`));
        if (current && messages.slice(0, place).every(message => own.has(message.id))) continue;
        // The web process and the scheduled job may both get here: the same nonce makes Discord return one message for both.
        await panel.publish(guildId, channelId, `last-${messageId}`);
        own.add(database.clanPanel(guildId, kind)?.messageId);
      } catch (error) { logger.error('Channel post check failed:', error.code ?? error.name); }
    }
  }

  async remove({ channelId, messageId }) {
    const response = await this.call(`/channels/${channelId}/messages/${messageId}`, 'DELETE');
    return !!response && (response.ok || response.status === 404);
  }

  async call(path, method, data) {
    try {
      return await this.request(api + path, { method, redirect: 'error', signal: AbortSignal.timeout(10000),
        headers: { Authorization: `Bot ${this.token}`, ...(data ? { 'Content-Type': 'application/json' } : {}) },
        ...(data ? { body: JSON.stringify(data) } : {}) });
    } catch (error) {
      console.error('Clan panel request failed:', error.code ?? error.name);
      return null;
    }
  }
}
