export const fmt = value => value == null ? '–' : Math.round(value).toLocaleString('pl-PL', { useGrouping: 'always' });
export const escapeHtml = text => String(text ?? '').replace(/[&<>"']/g, char => `&#${char.charCodeAt(0)};`);
export const dayNames = ['wtorek', 'środa', 'czwartek', 'piątek', 'sobota'];
export const when = date => date ? new Date(date).toLocaleString('pl-PL', { weekday: 'long', day: 'numeric', month: 'long', hour: '2-digit', minute: '2-digit' }) : '';
/** 1 pole, 2 pola, 5 pól */
export const plural = (count, one, few, many) => `${fmt(count)} ${count === 1 ? one : count % 10 >= 2 && count % 10 <= 4 && (count % 100 < 12 || count % 100 > 14) ? few : many}`;
