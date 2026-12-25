import { isDeepStrictEqual } from 'node:util';
import { Supporters } from '../src/http/Supporters.js';

// "Name" and "Name x2" represent different values for the same supporter.
function nameKey(entry) {
  return entry.replace(/\s+x[1-9]\d*$/i, '').toLowerCase();
}

export function validateSupporters(list, label) {
  const { title, supporters } = list ?? {};
  if (typeof title !== 'string' || !title.trim() || title.length > 60 ||
      !Array.isArray(supporters) || supporters.length > Supporters.MAX ||
      supporters.some(entry => typeof entry !== 'string' || !entry.trim() ||
        entry !== entry.trim() || entry.length > 40 || /[\u0000-\u001f\u007f]/.test(entry))) {
    throw new Error(`Invalid ${label} supporters list.`);
  }
  if (new Set(supporters.map(nameKey)).size !== supporters.length) {
    throw new Error(`Duplicate supporter names in the ${label} list.`);
  }
  return { title, supporters };
}

export function mergeSupporters(base, local, server) {
  if (isDeepStrictEqual(local, server)) return { list: local, conflicts: [] };
  if (!base) return { conflicts: ['No previous sync. Supply a known common version with --base=<commit>.'] };

  const conflicts = [];
  function mergeValue(label, previous, left, right) {
    if (left === right || right === previous) return left;
    if (left === previous) return right;
    conflicts.push(`${label}: local = ${left ?? '(removed)'}, server = ${right ?? '(removed)'}`);
  }

  const title = mergeValue('Title', base.title, local.title, server.title);
  const toMap = list => new Map(list.supporters.map(entry => [nameKey(entry), entry]));
  const ancestor = toMap(base);
  const left = toMap(local);
  const right = toMap(server);
  // Keep the server's displayed order when both sides change, and append local additions.
  const order = isDeepStrictEqual([...right.keys()], [...ancestor.keys()]) ? [left, right] : [right, left];
  const keys = new Set(order.flatMap(map => [...map.keys()]));
  const supporters = [...keys].map(key => mergeValue(key, ancestor.get(key), left.get(key), right.get(key)))
    .filter(entry => entry !== undefined);
  return conflicts.length ? { conflicts } : { list: { title, supporters }, conflicts };
}
