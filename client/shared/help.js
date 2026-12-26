import { icon } from './icons.js';

// Building blocks of the help: an annotated example, how to use a screen, what follows from it, where the data comes from.
export const n = k => `<b class="hn">${k}</b>`;
export const legend = list => `<ol class="hl">${list.map((t, i) => `<li>${n(i + 1)}<span>${t}</span></li>`).join('')}</ol>`;
export const demo = (html, list) => `<div class="hd" aria-hidden="true">${html}</div>${legend(list)}`;
export const steps = list => `<ul class="hs">${list.filter(Boolean).map(([a, b]) => `<li><b>${a}</b> ${b}</li>`).join('')}</ul>`;
export const cases = list => `<div class="hc">${list.map(([see, mean, act]) => `<div><div class="see" >${see}</div><p>${mean}${act ? ` <b>${act}</b>` : ''}</p></div>`).join('')}</div>`;
export const source = list => `<dl class="hq">${list.map(([a, b]) => `<dt>${a}</dt><dd>${b}</dd>`).join('')}</dl>`;
export const cell = (v, color, depth) => `<td${color ? ` style="background:color-mix(in srgb,var(--${color}) ${depth}%,transparent)"` : ''}>${v}</td>`;
export const mini = (head, rows) => `<table><thead><tr>${head.map(h => `<th>${h}</th>`).join('')}</tr></thead><tbody>${rows.map(r => `<tr>${r.join('')}</tr>`).join('')}</tbody></table>`;
export const bar = (label, w, text, color = 'skill') => `<div class="hb"><span>${label}</span><i style="width:${w}%;background:var(--${color})"></i><span>${text}</span></div>`;
export const odds = p => `<span class="ho"><i style="width:${p}%;background:${p >= 50 ? '#338ced' : '#eb6263'}"></i></span> ${p}%`;
/** How points are counted, with the same example everywhere. */
export const points = `<p><b>Klucze liczą się podwójnie:</b> raz za przyzwanie wierzchowca i drugi raz za jego połączenie.</p>
<div class="hd" aria-hidden="true"><div class="hsum"><span>${icon('mount_keys')} 500 kluczy ÷ koszt 50</span><b>10 wierzchowców</b></div>
<div class="hsum"><span>przyzwanie: 10 × 600</span><b>6 000 pkt</b></div><div class="hsum"><span>połączenie: 10 × 600</span><b>6 000 pkt</b></div>
<div class="hsum"><span>${icon('mounts')} 5 wierzchowców, które już masz: 5 × 600</span><b>3 000 pkt</b></div><div class="hsum total"><span>Razem w środę albo w piątek</span><b>15 000 pkt</b></div></div>
<p>Wierzchowce, które już masz, dają punkty tylko za połączenie. Po przyzwaniu wpisz mniej kluczy i więcej wierzchowców.</p>
${cases([
  [`${icon('skill_tickets')} 1 000 biletów<br>koszt 200 za 5`, '1 000 ÷ 200 = 5 paczek, czyli 25 umiejętności. 25 × 125 = <b>3 125 pkt</b>. Liczą się tylko pełne paczki. Dni: wtorek i czwartek.'],
  [`${icon('hammers')} 1 000 młotków`, '1 000 × 3 = około <b>3 000 pkt</b>. To szacunek. Dni: wtorek, czwartek i sobota.'],
  [`${icon('pets')} 10 zwierzaków lub jajek`, '10 × 1 250 = <b>12 500 pkt</b> za połączenie. Dni: czwartek i sobota.'],
  ['8 lochów', '8 × 3 000 = <b>24 000 pkt</b>. Doliczamy je każdemu, nic nie wpisujesz. Dni: wtorek i piątek.'],
  ['bonus klanu<br>20% + 10%', 'Dodajemy bonus za rodzaj akcji i bonus za dzień. Za wierzchowca zamiast 600 jest wtedy 600 × 130% = <b>780 pkt</b>.'],
  ['wtorek i czwartek', 'Te same bilety widać w obu dniach, ale wydasz je tylko raz. Dlatego punktów z różnych dni nie wolno dodawać.'],
  ['⛰️ wzniesienie', 'Punkty z zasobu, który może pójść na wzniesienie, pokazujemy osobno i nie dodajemy ich do sumy.'],
  ['skorupki, monety, czerwone fiolki', 'Nie dają punktów wojny. Zielone fiolki i diamenty liczą się tylko w wyścigu klanu.'],
])}`;

const parts = [['see', 'Co widzę'], ['use', 'Jak używać'], ['points', 'Jak liczymy punkty'], ['know', 'Co z tego wynika'], ['from', 'Skąd dane']];
export function helpHtml(h) {
  const shown = parts.filter(([key]) => h[key]);
  return `<div class="hhead"><h2>Pomoc: ${h.title}</h2><button type="button" class="btn" data-help-close>Zamknij</button></div><p class="hlead">${h.lead}</p>
  <div class="hnav">${shown.map(([key, label]) => `<button type="button" class="btn" data-help-go="${key}">${label}</button>`).join('')}</div>
  ${shown.map(([key, label]) => `<section data-part="${key}"><h3 tabindex="-1">${label}</h3>${key === 'know' ? '<p class="muted">Przykłady: w ciemnej ramce to, co widzisz, a obok lub pod nią, co to znaczy.</p>' : ''}${h[key]}</section>`).join('')}`;
}

/** Adds the dialog opened by [data-help]; `current` returns the help of the screen that is open now. */
export function initHelp(current) {
  const box = Object.assign(document.createElement('dialog'), { id: 'help' });
  box.setAttribute('aria-label', 'Pomoc');
  document.body.append(box);
  document.addEventListener('click', event => {
    const go = event.target.closest('[data-help-go]');
    if (event.target.closest('[data-help]')) { box.innerHTML = helpHtml(current()); box.showModal(); box.scrollTop = 0; }
    else if (event.target === box || event.target.closest('[data-help-close]')) box.close();
    else if (go) {
      const heading = box.querySelector(`[data-part=${go.dataset.helpGo}] h3`);
      heading.scrollIntoView({ block: 'start' });
      heading.focus({ preventScroll: true });
    }
  });
}
