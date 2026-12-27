# Discord Activities

Three screens served by the bot process under one Discord application, BotysławSmith (user decision 2026-12-26). An application has a single Activity start page, so `start.forge.komars.eu` (folder `start-page/`, sent with `npm run start-page`) shares it between the game Kuźnia and these screens. The bot's buttons have the custom id `activity:<name>`: the bot remembers the screen for that channel and player (table `screen_launches`, 30 seconds, handed out once) and answers with LAUNCH_ACTIVITY. The start page asks `/klan/launch.json` for it and goes on to `/klan/<name>/`; every other launch goes to `/kuznia/`. The desktop app sends the text `custom_id=undefined` with such a launch. An Activity that is already open is not reliably reloaded by Discord, so an open screen asks `api/launch.json` for its player's newest press (every 2.5 s, on a computer only while it has no focus) and moves there itself, after a question when something is unsaved. The game does the same (`client/botScreens.js` in its repository): it signs in with `from: "kuznia"`, asks `/klan/dane/api/launch.json?from=kuznia` and asks the player first while a game is running. Never use link buttons (`https://discord.com/activities/…?custom_id=<name>`, still understood): Discord answers each one with a public "Game Invitation" message. The start page must keep `<meta name="referrer" content="no-referrer">`, because the Discord library sends its sign-in to `document.referrer` and would otherwise never reach Discord. The game's code is not involved; its client must keep relative asset addresses and call `/api` from the root. All three are live since 2026-12-26; only "Moje dane" is confirmed inside Discord so far.

| Activity | Purpose | Who |
| --- | --- | --- |
| `dane` (Moje dane) | A player enters all values on one screen. | Clan members |
| `raporty` (Raporty) | Clan reports as sortable tables and charts, war lists, suspicious changes, sending a list to a channel. Player data is read-only. | Clan members; staff functions for management |
| `zarzad` (Zarząd) | Missing updates, orders, technology, removing players, season reset and everything from `/setup`. | Management; settings for server administrators only |

## Access

Everyone in the clan server may open the reports. The Podejrzani tab, flags, drafts of the war list, publishing and sending are for management only. The Zarząd panel is for management, and its settings are for server administrators only, exactly like `/setup`. Hiding things on the page is not protection: `ReportsData` and `ManagementData` ask Discord for the roles on every request and refuse when Discord does not answer.

## Channel posts

Every Activity has its own channel in the settings (`/setup` or Zarząd → Ustawienia): "Kanał raportów", "Kanał wpisywania danych" and "Kanał zarządu". `src/discord/ClanPanel.js` publishes one post there with a picture, a button that opens the Activity and a help button. Until `raporty` or `dane` is configured, its post has the old Discord buttons instead; the management post is refused until `zarzad` is configured. Changing a channel moves the post and clearing it removes the post.

The post is always the last message of its channel. The bot receives no live events, so `WeeklyReminders.run()` checks once a minute (`ClanPanel.keepLast`): when anything newer is there, the post was deleted, or its Activity button is missing, it posts again at the bottom without a notification and deletes the old message. Our posts sharing one channel do not chase each other. Not yet confirmed: whether the link opens the Activity in the mobile apps.

## Switching an Activity on

`npm run build` bundles `client/<name>/` into the ignored `dist/activities/`; the deployment script does it before the tests. `src/http/Activities.js` serves the files below `/discord/botyslaw-smith/activity/<name>`, exchanges the OAuth code, checks membership of the clan server and returns a signed 12-hour session. Without settings the activity answers 404 and the bot works as before. Discord's proxy replaces `no-cache` with four hours for scripts and styles, so the page names them by content (`app.js?v=<hash>`); without that an open screen may run an old version.

1. `npm run start-page` after a change in `start-page/`; raise `?v=` in its `index.html`, because the host caches scripts for a week. The subdomain needs its own certificate, `*.komars.eu` does not cover it (the panel renews it).
2. Developer Portal, BotysławSmith → Activities → URL Mappings: `/` → `start.forge.komars.eu`, `/kuznia` → `forge.komars.eu`, `/api` → `forge.komars.eu/api`, `/klan` → `komars.eu/discord/botyslaw-smith/activity`. To go back to the game alone, set the root to `forge.komars.eu`.
3. On the host, create `activities.json` beside the bot's database, permissions 0600: `{ "clientId": "…", "clientSecret": "…", "guildId": "…" }`, with the same values the game uses. Do not press "Reset Secret": that would sign the game out. Never commit the file.
4. Optional: `"enabled": ["dane", "zarzad"]` switches on only some screens. `raporty` also turns the Sunday scan into a draft.
5. Restart the bot.
6. Every channel with an Activity button needs "Use Activities" (Używanie aktywności) for @everyone or the clan role; without it the bot tells the player what is missing.
7. Open the Activity with the owner's account and with an ordinary clan member, on a computer and a phone. The owner alone proves little: Discord may treat the people of the application differently from other members.

## What the reports should tell about the war

The current reports score every day from the same stock, so they do not show that a resource gives points only once. The "Wojna" tab solves that.

Possible with the data the bot already has:

- A spending planner: which action on which of its war days, with the clan's sum per day. A simulation in the browser; nothing is saved. Merging mounts cannot come before summoning them.
- What expires today (skills on day 3, mounts on day 4, forging and pets on day 5) and who holds the most of it.
- Points reserved by each ascension, and a ranking for every ascension on its own days with the bot's rule (best single war day).
- How much of today's sum rests on the first ten players.
- How reliable the forecast is: data from today, older data, and an estimate for members who entered nothing.
- Sunday: assigned pairs by risk, rivals nobody beats with at least 50%, and the map of all chances. The scanner app already sends the matrix.
- War lists: `war_lists` keeps one official list per Sunday and no code deletes old ones, so past wars can be opened too. The preview (`TEST`) is a single row that each new preview replaces; it is visible to everyone, as with `/report war-list-preview`, until the weekly reset. The war tab opens this week's list or, without one, the preview under a yellow "PODGLĄD · BEZ TECH" box (both clans get equal bonuses). Without either it says so; older wars open only by choice. A payload holds both rosters with power, the war bonuses, the profiles, every simulated pair, the plan, the clan brawl estimate and sometimes the technology hint. Lists saved without a simulation can only show power. Never send the raw profiles to the page; send what the view shows.

Needs new records first:

- Trends between weeks: a snapshot of the resources at each war-day boundary, because the weekly reset deletes them.
- Forecast against the real result: the clan's and the rival's points per day. The bot does not receive them today.
- Win chances checked against real fights: the results of Sunday attacks.

Every view must be readable on a computer and on a phone. The colour of the power column follows the place in the clan, because power differs by a factor of tens between members.

## Arranging and publishing the war list

Once `raporty` is configured, a Sunday scan is saved as a draft (`war_drafts`) and nobody is notified. Management adjusts it under Wojna → Niedziela and publishes it by hand. Until then members read that management is checking the list. Without `raporty` the scan is official at once, as before.

- Manual changes: give a player a chosen rival, exclude a player, skip a rival. Players who share a rival are marked red. `src/domain/WarEdits.js` pairs the rest around those choices; the page and the server use the same code.
- The page keeps unpublished changes on the device and sends only the choices, never a finished plan. The server validates them.
- Publishing names the scan and the version the person was looking at. When either changed in the meantime it is refused, so two people cannot overwrite each other. Sending the list to the reminder channel and the `@everyone` ping are separate choices; without the ping the messages are silent. Management can add its own text above the list (up to 500 characters). An unchanged list can be published again.
- "Kopiuj do gry" splits the published list into messages of at most 280 characters for the in-game chat, with the same code as `/copy war-list` (`WarReport.packPairs`). On Windows the button copies a lone CR per line, because the game shows CR+LF as two breaks; text copied by hand from Discord still has both.
- A newer scan is a draft again and keeps the choices whose players and rivals are still on the lists.
- Still to do: the scanner app must say "draft saved" instead of "list published", and the bot does not yet remind management about an unpublished draft.

## Fresh numbers

An open page asks for `api/version.json` every 5 seconds (every 30 after ten idle minutes, never while hidden). It is a hash of everything the reports take from the database, needs no answer from Discord and is shared by all pages for two seconds. When it changes the page reads `data` again and keeps the filter, sorting, picked players, scrolling and focus. It waits while a window is open, a finger is down or somebody is typing. Names and roles from Discord are read again every three minutes.

## Suspicious changes and marked players

Management sees alerts, marks any player with a reason and an optional note, and dismisses alerts that are fine. `ReportStore` records every changed value in the same transaction as the update and keeps it for 35 days, also across the weekly reset. Recording starts with the deployment; older changes cannot be recovered.

- An ascending member may spend the matching resource on any day, so it is never reported as a loss.
- Loss: a drop of at least 50% (30% or 70% by choice) when no scoring day for that resource lies between the two updates.
- Odd data: a value more than three times higher, or exactly ten times lower, in one update.
- No update for over two days, unless the player has a reported vacation.
- A fall in power is not reported: it is usually a prestige (user decision 2026-12-26).

An alert is a hint, not proof: a typing mistake looks the same as a loss. Marks, notes and changes are returned only to management. The marked player gets no message.

## Sending a list to a channel

"Publikuj" on a list or on the suspects turns on row picking; with nothing picked the list on screen is sent, with its filter, sorting and visible columns. The list goes out as pictures of the table (`src/discord/ListImage.js`, 17 rows each, the filter and sorting named on top); the dialog draws its preview with the same code. Without the right to attach files it goes out as text. The page sends the texts of the rows; the server checks the management role, limits and escapes the texts, disables all mentions and accepts only channels of the clan server where the bot may write. Decorated letters in names become plain ones, because the bundled font has no others. The channel list says who sees each channel, and management notes are never sent. The dialog starts with the visible columns; each can be added or left out for that one message, and the player always stays.

The "Kolumny" button hides columns and shows "5/8" while some are hidden. The choice is kept in the browser storage of the device, separately for every list.

## Screen sizes

Up to 900 px wide, or in a low window, seven lists move into one menu and four tabs stay. Checked at 320, 360, 375, 390, 412 and 430 px, two phones on their side, a tablet and a computer: nothing wider than the screen, no text below 12 px. Wide tables scroll sideways with a pinned name and a fade at the edge.

## Help on every screen

Every screen of the three Activities has a help button with the same parts: what I see (a numbered example), how to use it, what follows from it, and where the data comes from. The texts are in simple Polish. Members get no instructions for management functions. When a rule, a data source or a screen changes, change its help in the same commit.

## The entry form (Moje dane)

- Touching a field selects its number: digits replace it, `+` and `−` continue from it. "Dalej", Enter and Tab go to the next field; Shift+Tab goes back. The helper buttons are outside the tab order.
- `✕` empties a field and an empty field keeps the saved value. `0` enters zero; costs have no such button because they must be positive.
- A red mark means missing, a yellow one means zero. They only remind and never block saving.
- The open form asks for `api/data.json` every 4 seconds (every 32 after ten idle minutes, never while hidden) and takes over numbers saved elsewhere, usually by the scanner. A field with typed text stays and shows the newer number with "Weź tę liczbę"; saving then asks which one to keep. A save also sends `base`, the numbers the page was showing, and the server answers 409 `changed` instead of overwriting a newer one.
- Whole eggs (pets) and eggshells (`shells`) are different resources with different icons.
- The help explains the scoring. Its examples must match `ScoringService`.
- To confirm on real phones: the save bar stays above the keyboard inside Discord.

## The private menu

`/start` shows "Formularz", "Raporty" and only the functions no Activity covers. The Zarząd panel is not there, also for management: it opens from its own channel or with `/activity-management`. `/activity-data` and `/activity-reports` open the other two screens. The commands work like the buttons, without a public invitation. The two main buttons link to their Activity when it is configured in `activities.json`; until then they open the Discord form and the Discord report menu. "Edytuj koszty" and "Dodatkowe informacje" disappear once `dane` is configured, because its form contains them. When an Activity takes over another function, remove its button in `Navigation.start`.

## Moving everything to Activities

The user's goal (2026-12-26) is to move all Discord screens to Activities. This is the inventory and a proposed order; the split into applications is not decided.

| Order | Activity | Takes over |
| --- | --- | --- |
| 1 | Moje dane | `/update`, `/costs`, `/extra`; also `/import` and phone pairing (`/mobile`) |
| 2 | Raporty | `/report`, `/activity`, `/copy war-list`, `/tech show`, war list publishing, suspicious players |
| 3 | Zarząd (management only) | `/setup`, `/tech update` and `reset`, `/delete`, `/season reset`, `/ping` orders, missing updates |
| 4 | Urlopy | `/vacation`, the vacation panel: calendar, own requests, adding a player's vacation |
| 5 | Kartoteki | the records panel, sorting screenshots, clan control results |

Stays on Discord: reminders, pings, published lists and posts, vacation and record threads, and `/start`, which opens the Activities. The slash commands remain as a fallback until each Activity is proven on phones.

## Host limit

The host answers 429 for five minutes after about 25-30 quick requests from one address and browser to paths without a file extension. All Discord traffic comes from one address, so many players opening screens at once can hit it. Keep the number of API requests per screen low.
