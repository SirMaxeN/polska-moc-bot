export class CommandRegistrar {
  static definitions() {
    const sub = (name, description, options) => ({ type: 1, name, description, ...(options ? { options } : {}) });
    const command = (name, description, options, admin = false) => ({ name, description, type: 1, contexts: [0], integration_types: [0],
      ...(admin ? { default_member_permissions: null, description: `${description} (admin only)` } : {}), options });
    return [
      command('hello', 'Introduce the bot publicly with its banner', [], true),
      command('ping', 'Open your private war orders menu', []),
      { ...command('activity', 'Post server-wide message counts by player', []), default_member_permissions: '8' },
      { ...command('panel', 'Publish a panel in this channel', [
        sub('records', 'Publish the player records panel'),
        sub('vacation', 'Publish the vacation panel'),
      ]), default_member_permissions: '8' },
      { ...command('vacation', 'Manage vacation requests', [
        sub('list', 'List and cancel active or planned vacations'),
        sub('add', 'Schedule a vacation for a server member', [
          { type: 6, name: 'player', description: 'Player taking the vacation', required: true },
        ]),
      ]), default_member_permissions: '8' },
      command('setup', 'Configure reminders, ping access and recipients', [], true),
      command('costs', 'Edit your skill and mount summon costs', []),
      command('mobile', 'Connect or disconnect the Android resource scanner', [sub('pair', 'Generate a private one-time phone pairing code'), sub('revoke', 'Disconnect your phone from this server')]),
      command('delete', 'Remove selected players from this week', [], true),
      command('start', 'Open the player menu', []),
      command('activity-data', 'Open the Activity for entering your resources and costs', []),
      command('activity-reports', 'Open the clan reports Activity', []),
      command('activity-management', 'Open the management panel Activity (management only)', []),
      command('import', 'Import your complete resources and costs from the scanner', [{ type: 3, name: 'dane', description: 'Paste the complete JSON payload copied by Botysław Skaner', required: true, max_length: 1024 }]),
      command('update', 'Open your private resource form', []),
      command('extra', 'Wpisz dodatkowe zasoby: fiolki, diamenty, skorupki i monety', []),
      command('help', 'Learn how to update resources and view reports', []),
      command('report', 'View a private potential report', [sub('player', 'Your six-day potential'), sub('ascensions', 'Rank members by their ascension points'), sub('clan', 'Clan daily totals'), sub('clan-details', 'Every player and daily clan totals'), sub('clan-ultra', 'Every player with daily points broken down by action'), sub('resources', 'Saved resources of every clan member and clan totals'), sub('selected-resources', 'Wybierz zasoby do pokazania dla wszystkich graczy'), sub('selected', 'Choose players and a war day to see their points and sum'), sub('updated', 'Players who entered or updated resources today'), sub('missing', 'Missing weekly entries and daily updates'), sub('clan-ranking', 'Rank clan members by round-robin battles'), sub('war-list', 'Official Sunday war list (Sunday only)'), sub('war-list-preview', 'Preview war list with equal tech (this week)'), sub('donations', 'Clan race: points from donating green potions and gems')]),
      command('copy', 'Copy data for the in-game chat', [sub('war-list', 'Short war list split into chat-sized messages')]),
      command('tech', 'View or manage clan technology', [sub('show', 'Show all clan bonuses'), sub('update', 'Update technology (administrator)'), sub('reset', 'Clear technology (administrator)')]),
      command('season', 'Manage clan seasons', [sub('reset', 'Reset resources, costs and technology (admin only)', [{ type: 3, name: 'confirmation', description: 'Type BYEBYESEASON to confirm', required: true, max_length: 32 }])], true),
    ];
  }

  async register(applicationId, token, guildId) {
    if (!/^\d+$/.test(applicationId ?? '') || !token) throw new Error('Set DISCORD_APPLICATION_ID and DISCORD_BOT_TOKEN.');
    if (guildId && !/^\d+$/.test(guildId)) throw new Error('Invalid DISCORD_GUILD_ID.');
    const scope = guildId ? `guilds/${guildId}/` : '';
    const url = `https://discord.com/api/v10/applications/${applicationId}/${scope}commands`, headers = { Authorization: `Bot ${token}`, 'Content-Type': 'application/json' };
    // Discord made the command that launches the game (type 4) and refuses a list without it, so it goes back as it is.
    const current = await fetch(url, { headers, signal: AbortSignal.timeout(15000) });
    if (!current.ok) throw new Error(`Discord command list failed (HTTP ${current.status}).`);
    const launch = (await current.json()).filter(command => command.type === 4);
    const result = await fetch(url, { method: 'PUT', headers, body: JSON.stringify([...CommandRegistrar.definitions(), ...launch]), signal: AbortSignal.timeout(15000) });
    if (!result.ok) throw new Error(`Discord command registration failed (HTTP ${result.status}).`);
    return (await result.json()).length;
  }
}
