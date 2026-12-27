import { DiscordSDK } from '@discord/embedded-app-sdk';

const messages = {
  'outside-discord': 'Otwórz tę stronę jako Activity na serwerze Discord.',
  'not-a-member': 'To Activity jest tylko dla członków naszego serwera.',
  'management-only': 'Ten panel jest tylko dla zarządu klanu.',
  'not-allowed': 'Nie masz uprawnień do tej czynności.',
  'discord-token': 'Discord odrzucił logowanie. Zamknij Activity i otwórz ponownie.',
  'discord-unavailable': 'Discord chwilowo nie odpowiada. Spróbuj ponownie.',
  unavailable: 'Bot chwilowo nie odpowiada. Spróbuj ponownie.',
  offline: 'Brak połączenia. Sprawdź internet i spróbuj ponownie.',
  unauthorized: 'Sesja wygasła. Zamknij Activity i otwórz ponownie.',
  timeout: 'Discord nie odpowiedział na czas. Zamknij Activity i otwórz ponownie.',
};

export function fail(code, message) { return Object.assign(new Error(message ?? code), { code, userMessage: message }); }
export const explain = error => error?.userMessage ?? messages[error?.code] ?? 'Coś poszło nie tak. Spróbuj ponownie.';

function within(promise, ms) {
  let timer;
  return Promise.race([promise, new Promise((_, reject) => { timer = setTimeout(() => reject(fail('timeout')), ms); })]).finally(() => clearTimeout(timer));
}

let session;
// Relative addresses work both behind Discord's proxy (mapped to /) and directly on the host.
export async function call(path, body, ms = 20000) {
  let response;
  try {
    response = await fetch(`api/${path}`, {
      method: body ? 'POST' : 'GET', signal: AbortSignal.timeout(ms),
      headers: { ...(body ? { 'Content-Type': 'application/json' } : {}), ...(session ? { Authorization: `Bearer ${session}` } : {}) },
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
  } catch { throw fail('offline'); }
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw fail(data.error ?? 'unavailable', data.message);
  return data;
}

/** Signs the player in through Discord. The page itself never says who the player is. */
export async function connect() {
  if (!new URLSearchParams(location.search).has('frame_id')) throw fail('outside-discord');
  const { clientId } = await call('config');
  const sdk = new DiscordSDK(clientId);
  await within(sdk.ready(), 15000);
  const { code } = await sdk.commands.authorize({ client_id: clientId, response_type: 'code', state: '', prompt: 'none', scope: ['identify', 'guilds.members.read'] });
  const signedIn = await call('session', { code });
  session = signedIn.session;
  await sdk.commands.authenticate({ access_token: signedIn.accessToken });
  return { sdk, name: signedIn.name };
}

/** Asks before a switch would throw away what the player has typed. */
function mayLeave(unsaved) {
  if (!unsaved() && !document.querySelector('dialog[open]')) return Promise.resolve(true);
  const box = document.createElement('dialog');
  box.className = 'leave';
  box.innerHTML = '<p>Masz tu niezapisane zmiany. Otworzyć nowy ekran?</p><button type="button" class="btn" value="go">Otwórz bez zapisu</button> <button type="button" class="btn" value="stay">Zostań tutaj</button>';
  document.body.append(box);
  box.showModal();
  return new Promise(resolve => {
    box.addEventListener('click', event => { if (event.target.value) box.close(event.target.value); });
    box.addEventListener('close', () => { box.remove(); resolve(box.returnValue === 'go'); });
  });
}

/**
 * All screens and the game are one application, so Discord keeps an open Activity when the player presses another button.
 * The open screen asks the bot for that press and moves there itself. A computer needs it only while the player is outside the Activity.
 */
function followButtons(unsaved) {
  const touch = matchMedia('(pointer: coarse)').matches;
  let refused, busy = false, quiet = 0;
  setInterval(async () => {
    if (busy || document.hasFocus() && !touch) { quiet = 0; return; }
    if (++quiet > 120 && quiet % 4) return;
    busy = true;
    try {
      const { id, screen } = await call('launch.json');
      if (screen && id !== refused) {
        if (await mayLeave(unsaved)) location.replace((screen === 'kuznia' ? '/kuznia/' : `../${screen}/`) + location.search);
        else refused = id;
      }
    } catch { /* The next round asks again. */ }
    busy = false;
  }, 2500);
}

/** Runs the page; a failed start shows the reason and a retry button instead of an empty screen. */
export async function start(run, unsaved = () => false) {
  const status = document.querySelector('#status');
  try { await run(await connect()); status.hidden = true; document.body.dataset.state = 'ok'; followButtons(unsaved); }
  catch (error) {
    console.error('Activity start failed:', error);
    document.body.dataset.state = 'error';
    status.hidden = false;
    status.innerHTML = '<p></p><button type="button" class="btn">Spróbuj ponownie</button>';
    status.querySelector('p').textContent = explain(error);
    status.querySelector('button').addEventListener('click', () => location.reload());
  }
}

let toastTimer;
/** Discord may block the clipboard inside an Activity; the older way still works in some of its apps. */
export async function copy(text) {
  try { await navigator.clipboard.writeText(text); return true; } catch { /* fall through */ }
  const area = Object.assign(document.createElement('textarea'), { value: text });
  // Everything outside an open window is inert, so the text has to be selected inside it.
  (document.querySelector('dialog[open]') ?? document.body).append(area);
  area.style.cssText = 'position:fixed;top:0;opacity:0';
  const before = document.activeElement;
  area.focus({ preventScroll: true });
  area.select();
  // A text field changes some line breaks, so the exact text is handed over here.
  const exact = event => { event.clipboardData.setData('text/plain', text); event.preventDefault(); };
  document.addEventListener('copy', exact, { once: true });
  const done = document.execCommand('copy');
  document.removeEventListener('copy', exact);
  area.remove();
  before?.focus({ preventScroll: true });
  return done;
}
export function toast(text, bad = false) {
  const box = document.querySelector('#toast');
  box.textContent = text;
  box.classList.toggle('bad', bad);
  box.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { box.hidden = true; }, bad ? 6000 : 2600);
}
