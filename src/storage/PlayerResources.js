import { UserInputError } from '../domain/UserInputError.js';

/** One way of saving a player's own numbers, shared by the Discord forms, the scanner import and the activity. */
export class PlayerResources {
  static save(database, scoring, { guildId, userId, name }, values, now, tech) {
    if (!Object.keys(values).length) throw new UserInputError('Nie zmieniono danych. Wpisz wartość w przynajmniej jednym polu. Puste pola zachowują poprzednie wartości.');
    const previous = database.profile(guildId, userId);
    const prospective = { skill_tickets: 0, mount_keys: 0, hammers: 0, pets: 0, mounts: 0, ...previous, ...values };
    for (const key of ['skill_tickets', 'mount_keys', 'hammers', 'pets', 'mounts']) prospective[key] ??= 0;
    scoring.player(prospective, tech);
    return database.update(guildId, userId, name, values, now);
  }
}
