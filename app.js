import { WarCalendar } from './src/domain/WarCalendar.js';
import { ScoringService } from './src/domain/ScoringService.js';
import { Database } from './src/storage/Database.js';
import { ReportService } from './src/discord/ReportService.js';
import { CommandService } from './src/discord/CommandService.js';
import { InteractionServer } from './src/http/InteractionServer.js';
import { WeeklyReminders } from './src/discord/WeeklyReminders.js';
import { Activities } from './src/http/Activities.js';
import { PlayerData } from './src/activities/PlayerData.js';
import { ReportsData } from './src/activities/ReportsData.js';
import { ManagementData } from './src/activities/ManagementData.js';
import { GuildDirectory } from './src/discord/GuildDirectory.js';
import { MobileSync } from './src/http/MobileSync.js';
import { ClanControl } from './src/discord/ClanControl.js';
import { WarAnnouncement } from './src/discord/WarAnnouncement.js';
import { ParticipationReminders } from './src/discord/ParticipationReminders.js';
import { dirname, resolve } from 'node:path';

// Restrict newly created database, journal and backup files to the hosting user.
process.umask(0o077);
const calendar = new WarCalendar();
const scoring = new ScoringService();
const database = new Database(process.env.DATABASE_PATH || './data/bot.sqlite', calendar, process.env.BACKUP_DIRECTORY || './backups');
database.checkAll();
const reminders = new WeeklyReminders(database, { token: WeeklyReminders.tokenFromEnvironment(), links: () => activities.links() });
const reports = new ReportService(calendar, scoring);
const botToken = WeeklyReminders.tokenFromEnvironment();
const applicationId = process.env.DISCORD_APPLICATION_ID || '1559328501553954925';
const isManager = async (guildId, userId) => botToken ? new ParticipationReminders(database, botToken).isManager(guildId, userId) : false;
const membership = (guildId, userId) => botToken ? new ParticipationReminders(database, botToken).membership(guildId, userId) : Promise.resolve('member');
const mobile = new MobileSync(database, scoring, {
  control: botToken ? new ClanControl(database.recordScreenshots, botToken, { applicationId }) : null,
  announcer: new WarAnnouncement(database, botToken),
  diagnosticsDirectory: process.env.DIAGNOSTICS_DIRECTORY || resolve(dirname(process.env.DATABASE_PATH || './data/bot.sqlite'), 'diagnostics'),
  petClipTesterId: process.env.IOS_PET_CLIP_TESTER_ID,
  isManager,
  membership });
const directory = new GuildDirectory(botToken);
const activities = Activities.fromFile(Activities.path(), { isManager, launches: database,
  handlers: {
    dane: new PlayerData(database, scoring, { mobile, membership }),
    zarzad: new ManagementData(database, { directory, participation: new ParticipationReminders(database, botToken), token: botToken, links: () => activities.links() }),
    raporty: new ReportsData(database, { directory, participation: new ParticipationReminders(database, botToken), mobile, membership }),
  } });
// Management publishes from the reports, so a Sunday scan waits there as a draft. Without that activity the bot publishes it itself.
mobile.warLists.drafts = () => activities.has('raporty');
const commands = new CommandService(database, reports, scoring, mobile, activities.links());
const server = new InteractionServer(process.env.DISCORD_PUBLIC_KEY, commands, applicationId, mobile, activities);
const port = Number(process.env.PORT || 3000);
await server.listen(port);
console.log(`BotyslawSmith HTTP server listening on port ${port}.`);
void reminders.run().catch(error => console.error('Weekly maintenance failed:', error.code ?? error.name));
const timer = setInterval(() => {
  void reminders.run().catch(error => console.error('Weekly maintenance failed:', error.code ?? error.name));
}, 60000);
timer.unref();
for (const signal of ['SIGTERM', 'SIGINT']) process.once(signal, async () => {
  clearInterval(timer);
  await server.close();
  database.close();
});
