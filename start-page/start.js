// The only start page of the BotysławSmith application (start.forge.komars.eu). A bot button leaves its screen with the bot,
// which hands it out once for this channel; an old link names it in custom_id. Everything else opens the game.
// The next page signs in with the same launch parameters, so they are passed on unchanged.
(async () => {
  const screens = ['dane', 'raporty', 'zarzad'], query = new URLSearchParams(location.search);
  let screen = query.get('custom_id');
  // Without a custom id the desktop app sends the text "undefined", so only a known name counts.
  if (!screens.includes(screen) && query.get('guild_id') && query.get('channel_id')) {
    const place = new URLSearchParams({ guild_id: query.get('guild_id'), channel_id: query.get('channel_id') });
    try {
      const answer = await fetch(`/klan/launch.json?${place}`, { method: 'POST', signal: AbortSignal.timeout(4000) });
      if (answer.ok) ({ screen } = await answer.json());
    } catch { /* The bot does not answer: the game must open anyway. */ }
  }
  location.replace((screens.includes(screen) ? `/klan/${screen}/` : '/kuznia/') + location.search + location.hash);
})();
