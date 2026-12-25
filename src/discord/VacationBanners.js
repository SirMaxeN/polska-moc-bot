const holidayBanners = names => names.map(name => `holiday-${name}.jpg`);

export const seasonalVacationBanners = {
  winter: holidayBanners(['winter-kulig', 'winter-baltic', 'winter-zakopane']),
  spring: holidayBanners(['spring-crocus', 'spring-magnolia', 'spring-may-picnic']),
  summer: holidayBanners([
    'baltic', 'tatras', 'mazury', 'hel', 'bieszczady', 'sopot', 'pieniny', 'forest', 'cycling', 'pierogi',
    'summer-kayak', 'summer-amber', 'summer-market',
  ]),
  autumn: holidayBanners(['autumn-forest', 'autumn-tatras', 'autumn-park']),
};

const seasons = ['winter', 'spring', 'summer', 'autumn'];
export const vacationSeason = date => seasons[Math.floor((Number(date.slice(5, 7)) % 12) / 3)];

export const themedVacationBanners = new Map([
  ['holidays', 'Wyjazd wypoczynkowy'], ['family', 'Urlop rodzinny'], ['work-trip', 'Wyjazd służbowy'],
  ['personal', 'Sprawy osobiste'], ['party', 'Impreza'], ['work-study', 'Praca lub nauka'],
  ['moving', 'Przeprowadzka'], ['hospital', 'Szpital'], ['offline', 'Brak dostępu do internetu'],
  ['break', 'Przerwa od gry'], ['ski', 'Wyjazd na narty/góry'],
].map(([key, label]) => [key, { label, banner: `reason-${key}.jpg` }]));

const seasonalReasons = new Set(['holidays', 'family']);
export const seasonalReasonBanners = [...seasonalReasons].flatMap(reason =>
  seasons.filter(season => season !== 'summer').map(season => `reason-${reason}-${season}.jpg`));

export function themedVacationBanner(reason, start) {
  const season = vacationSeason(start);
  if (seasonalReasons.has(reason) && season !== 'summer') return `reason-${reason}-${season}.jpg`;
  return themedVacationBanners.get(reason)?.banner;
}
