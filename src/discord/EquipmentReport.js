const names = { helmet: 'Hełm', armor: 'Zbroja', gloves: 'Rękawice', necklace: 'Naszyjnik', ring: 'Pierścień', weapon: 'Broń',
  shoes: 'Buty', belt: 'Pas', mount: 'Wierzchowiec' };

export function describeChanges(changes) {
  return changes.map(({ slot, kind, from, to }) => {
    const levels = `${from ?? '?'} → ${to ?? '?'}`;
    if (kind === 'removed') return `**${names[slot]}** zdjęty przedmiot (${from ?? '?'})`;
    if (kind === 'added') return `**${names[slot]}** założony przedmiot (${to ?? '?'})`;
    return `**${names[slot]}** ${kind === 'replaced' ? '🔁 ' : ''}${levels}`;
  }).map(change => `• ${change}`).join('\n');
}

/** The message under a screenshot in a player's record; without an earlier state there is nothing to compare with. */
export function recordLine(before, changes) {
  if (!before) return '🛡️ Nie mam wcześniejszego screena do porównania ekwipunku';
  const when = `<t:${Math.floor(before.takenAt / 1000)}:d>`;
  return changes.length ? `🛡️ **Zmiany w ekwipunku** od ${when}:\n${describeChanges(changes)}` : `🛡️ Od ${when}: bez zmian w ekwipunku`;
}
