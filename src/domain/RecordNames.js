/** Player names compared the way the game font is misread: I/l/1 and O/0 look alike, case is unreliable. */
export const plainName = name => String(name ?? '').normalize('NFKD').replace(/\p{M}/gu, '')
  .toLowerCase().replace(/ł/g, 'l').replace(/\s+/gu, ' ').trim();

export const foldName = name => plainName(name).replace(/[^\p{L}\p{N}]/gu, '').replace(/[l1]/g, 'i').replace(/0/g, 'o');

function distance(a, b) {
  const row = Array.from({ length: b.length + 1 }, (_, index) => index);
  for (let i = 1; i <= a.length; i++) {
    let diagonal = row[0];
    row[0] = i;
    for (let j = 1; j <= b.length; j++) {
      const above = row[j];
      row[j] = Math.min(above + 1, row[j - 1] + 1, diagonal + (a[i - 1] !== b[j - 1]));
      diagonal = above;
    }
  }
  return row[b.length];
}

export function nameSimilarity(read, recordName) {
  const a = foldName(read);
  if (!a) return 0;
  // One record may list several names of the same player: "First/Second".
  return Math.max(0, ...[recordName, ...recordName.split('/')].map(foldName).filter(Boolean)
    .map(b => 1 - distance(a, b) / Math.max(a.length, b.length)));
}

const certainSimilarity = 0.8;
const certainMargin = 0.15;
const inexactLength = 8;
const suggestedSimilarity = 0.55;

/**
 * Returns { record } only when one record clearly wins; otherwise { suggestion } may name the closest one.
 * One wrong character in a short name can mean another player, so short names must match exactly.
 */
export function matchRecord(read, records) {
  const ranked = records.map(record => ({ record, score: Math.max(0, ...record.names.map(name => nameSimilarity(read, name))) }))
    .sort((a, b) => b.score - a.score);
  const [best, next] = ranked;
  if (!best || best.score < suggestedSimilarity) return {};
  const certain = best.score - (next?.score ?? 0) >= certainMargin
    && (best.score === 1 || (best.score >= certainSimilarity && foldName(read).length >= inexactLength));
  return certain ? { record: best.record } : { suggestion: best.record };
}
