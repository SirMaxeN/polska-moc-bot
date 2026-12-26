import { listImages } from '../../src/discord/ListImage.js';
import { call, explain, toast } from '../shared/discord.js';
import { esc, manager, newId } from './store.js';

export const pick = { on: false, set: new Set() };
export const box = key => pick.on ? `<input type="checkbox" class="pick" tabindex="-1" aria-label="Zaznacz" ${pick.set.has(key) ? 'checked' : ''}>` : '';
const $ = selector => document.querySelector(selector);
let sending = null;

export function pickBar(source) {
  const bar = $('#pickbar'), s = pick.on && source();
  bar.hidden = !s;
  if (!s) return;
  const n = pick.set.size;
  bar.innerHTML = `<div><b>${n ? `Zaznaczone: ${n}` : `Cała lista: ${s.current.length}`}</b><span class="muted">${n ? 'Opublikujesz tylko zaznaczone.' : 'Zaznacz wiersze, aby wysłać tylko wybrane.'}</span></div><button type="button" class="btn" data-pub="cancel">Anuluj</button><button type="button" class="btn go" data-pub="next" ${n || s.current.length ? '' : 'disabled'}>Dalej</button>`;
}
export function stopPicking() { pick.on = false; pick.set.clear(); }

async function dialog(s) {
  // Always in the order of the screen; rows picked before a filter was changed stay in the list.
  const list = pick.set.size ? s.all.filter(item => pick.set.has(item.key)) : s.current, seen = new Set(s.current.map(item => item.key)), outside = list.filter(item => !seen.has(item.key)).length;
  const { channels } = await call('channels'), card = $('#card'), usable = channels.filter(channel => channel.canPost);
  sending = { requestId: newId(), title: s.title, note: s.note(!!pick.set.size), columns: s.columns, rows: list.map(item => item.cells.map(String)), shades: s.shaded ? list.map(item => item.shades) : null, foot: s.foot?.(list) ?? null };
  const images = listImages(sending);
  card.innerHTML = `<div class="cardhead"><h2>Publikuj: ${esc(s.title)}</h2><button type="button" class="btn" id="close">Zamknij</button></div>
    <label class="note">Kanał<select id="channel" data-secret="${s.secret ? 1 : ''}"><option value="">Wybierz kanał</option>${usable.map(channel => `<option value="${esc(channel.id)}" data-name="${esc(channel.name)}" data-clan="${channel.clan ? 1 : ''}"># ${esc(channel.name)} (${channel.clan ? 'widzi cały klan' : 'ukryty przed klanem'})</option>`).join('')}</select></label>
    ${usable.length < channels.length ? '<p class="muted">Nie ma tu kanałów, na których bot nie może pisać.</p>' : ''}
    <p class="warn" id="leak" hidden>⚠ Ten kanał widzi cały klan, a to lista podejrzanych. Sprawdź, czy na pewno tak ma być.</p>
    <label class="note">Wiadomość nad listą (niewymagana)<textarea id="intro" rows="2" maxlength="500"></textarea></label>
    <p class="muted previewhead">Tak to będzie wyglądać. Pozycji: ${list.length}${images.length > 1 ? `, obrazków: ${images.length}` : ''}${outside ? `, w tym spoza filtra: ${outside}` : ''}. ${s.about}</p><div class="sendpreview" tabindex="0" aria-label="Podgląd">${images.join('')}</div>
    <div class="cardtools"><button type="button" class="btn go" data-pub="send" disabled>Wyślij</button></div>`;
  if (!card.open) card.showModal();
  card.scrollTop = 0;
}

/** Handles the publish button, its bar and dialog, and row picking. `source` describes the list on screen. */
export function publishClick(e, source, repaint) {
  if (!manager) return false;
  const button = e.target.closest?.('[data-pub]'), act = button?.dataset.pub;
  if (act === 'start') { if (pick.on) stopPicking(); else pick.on = true; repaint(''); return true; }
  if (act === 'cancel') { stopPicking(); repaint(''); return true; }
  if (act === 'next') { button.disabled = true; dialog(source()).catch(error => toast(explain(error), true)).finally(() => { button.disabled = false; }); return true; }
  if (act === 'send') {
    button.disabled = true;
    call('send', { ...sending, channelId: $('#channel').value, intro: $('#intro').value }, 60000)
      .then(({ channel }) => { $('#card').close(); stopPicking(); repaint(`Wysłano na #${channel}`); })
      .catch(error => { button.disabled = false; toast(explain(error), true); });
    return true;
  }
  const row = pick.on && e.target.closest?.('#view [data-key]');
  if (!row) return false;
  const { key } = row.dataset;
  if (!pick.set.delete(key)) pick.set.add(key);
  row.querySelector('.pick').checked = pick.set.has(key);
  row.classList.toggle('picked', pick.set.has(key));
  pickBar(source);
  return true;
}
export function publishChange(e) {
  if (e.target.id !== 'channel') return;
  const option = e.target.selectedOptions[0], send = $('[data-pub=send]');
  send.disabled = !option.value;
  send.textContent = option.value ? `Wyślij na #${option.dataset.name}` : 'Wyślij';
  $('#leak').hidden = !(option.value && e.target.dataset.secret && option.dataset.clan);
}
