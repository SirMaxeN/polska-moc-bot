import { Navigation } from './Navigation.js';

export class PlayerHelp {
  /** What each switched-on Activity is for. Management learns about its own screen only. */
  static screens(links, manager) {
    const on = name => links.some(link => link.name === name);
    return [
      '**🏠 Wpisz /start** i kliknij przycisk. Ekran otworzy się w Discordzie, na komputerze i na telefonie.',
      on('dane') && '**✏️ Formularz: Twoje dane** (/activity-data)\nWszystko w jednym miejscu: bilety, klucze, młotki, zwierzaki, jajka, skorupki, fiolki, diamenty, monety i koszty przywołań. Wpisz liczby i zapisz. Zrób to zawsze, gdy coś wydasz albo zdobędziesz.',
      on('raporty') && '**📊 Raporty: cały klan w tabelach i na wykresach** (/activity-reports)\nSą tu zasoby, punkty na każdy dzień wojny, aktualizacje, wzniesienia, wyścig, ranking i lista wojenna. Kliknij nagłówek kolumny, aby posortować, albo wpisz nick w wyszukiwarkę. **Technologia klanu** jest w zakładce Dodatkowe informacje. Tu się tylko czyta.',
      on('raporty') && manager && '**⚔️ Raporty dla zarządu**\nW zakładce Wojna układasz walki i publikujesz niedzielną listę: po skanie czeka ona jako szkic i **nie opublikuje się sama**. Masz też zakładkę Podejrzani i wysyłanie list na wybrany kanał.',
      on('zarzad') && manager && '**👑 Zarząd** (/activity-management albo przycisk na kanale zarządu)\nRozkazy, brakujące aktualizacje, technologia i usuwanie graczy. Ustawienia bota zmienia tylko administrator serwera.',
      '**❓ Nie wiesz, co widzisz?** Każdy ekran ma własny przycisk pomocy z przykładami.',
    ].filter(Boolean).join('\n\n');
  }

  static panel(userId, links = [], manager = false) {
    const screens = links.length ? [{ title: '❓ Jak korzystać z bota?', description: PlayerHelp.screens(links, manager) }] : [];
    const main = links.some(link => link.name === 'dane') ? [Navigation.start(userId, links).components[0]] : Navigation.update(userId);
    return { embeds: [...screens, { title: screens.length ? '⌨️ Komendy' : '❓ Jak korzystać z bota?', description:
      '**🏠 Zacznij od /start**\nTo główna komenda: otwiera prywatne menu z przyciskami do wpisania danych, kosztów i wszystkich raportów.\n\n'
      + '**✏️ /update: wpisz zasoby**\nKomenda od razu otwiera formularz. Podaj bilety umiejętności, klucze wierzchowców, młotki, zwierzaki lub jajka do połączenia oraz już posiadane wierzchowce czekające na połączenie **bez 1 bazowego**. W polu **Zwierzaki lub jajka** wpisz łączną liczbę zwierzaków **bez 3 bazowych** i jajek do połączenia. Ich łączenie daje tyle samo punktów; nie licz tej samej sztuki dwa razy. Łączenie wierzchowców obejmuje posiadane sztuki oraz te, które możesz przyzwać za klucze.\n'
      + 'Format zasobów: **9550 = 9,55 = 9.55 = 9,55k = 9.55k**. Przecinek lub kropka oznacza tysiące. Puste pole zachowuje poprzednią wartość lub 0; wpisanie **0** zeruje zasób. Formularz przypomina zapisane wartości. Po wydaniu zasobów aktualizuj ich stan.\n\n'
      + '**🧮 Obliczenia we wszystkich polach zasobów i kosztów**\nMożesz wpisać zwykłą liczbę albo działanie: **3+5*3 = 18**, **(3+5)*5-2 = 38**, **(20-5)/3 = 5**. Wpisuj tylko lewą stronę, bez znaku =. Działają spacje, nawiasy i kolejność działań: najpierw mnożenie/dzielenie, potem dodawanie/odejmowanie. Wynik zasobów musi być całkowity i nieujemny; kosztów całkowity i dodatni. Dotychczasowy zapis tysięcy w zasobach działa też w działaniach: **9,55+5 = 9555**.\n\n'
      + '**🧪 /extra: dodatkowe informacje**\nWpisz zielone i czerwone fiolki, diamenty, skorupki i monety. Zielone fiolki i diamenty uwzględnia raport wyścigu klanu.\n\n'
      + '**🔑 /costs: koszty przywołań**\nOsobno koszt **5 umiejętności** i **1 wierzchowca**. Domyślnie **200 i 50**. Wpisuj dodatnie liczby całkowite lub działania dające taki wynik, np. **200-3*4 = 188**. Własne koszty zostają po resecie tygodniowym.\n\n'
      + '**📱 /import: wklej dane ze skanera**\nW skanerze wybierz Skopiuj komendę. Wklej komendę na serwerze Discord i uruchom /import, podając skopiowane dane w polu dane. Komenda zapisuje Twoje 5 zasobów i 2 koszty jednocześnie. Sprawdź liczby przed uruchomieniem. Tryb DEMO nie generuje komendy zapisującej dane.\n\n'
      + '**📊 Wybierz raport**\n**/report player**: Twój potencjał na 6 dni, zasoby i punkty za akcje.\n**/report clan**: suma potencjału zapisanych graczy na każdy dzień.\n**/report clan-details**: gracze osobno, data aktualizacji i sumy klanu.\n**/report missing**: kto nie wpisał zasobów w tym tygodniu lub nie zaktualizował ich dziś; dostępny dla wszystkich.\n**/report resources**: zasoby każdego gracza, koszty, aktualizacja i sumy klanu.\n**/report clan-ultra**: punkty każdego gracza rozpisane na akcje w każdym dniu.\n'
      + '**/report selected**: zaznacz graczy i dzień wojny; zobacz ich zasoby, punkty za każdy zasób w tym dniu oraz sumy. Wybór zostaje między stronami listy.\n**/report updated**: kto dziś wpisał lub zaktualizował zasoby, od resetu gry o 00:00 UTC.\nGracze są uporządkowani alfabetycznie po nickach w każdym dniu i na listach.\n'
      + 'Szczegóły klanu i Ultra szczegóły najpierw pozwalają wybrać dzień (domyślnie bieżący), kilka dni albo wszystkie. Raporty obejmują wszystkich wpisanych w tym tygodniu, niezależnie od dnia aktualizacji.\n'
      + 'Raporty widzisz tylko Ty. 🔴 Przekreślone dni już minęły, 🟢 to bieżący dzień z czasem do końca, ⚪ pozostałe dni. Wojna trwa od wtorku do poniedziałku **00:00 UTC: 01:00 zimą / 02:00 latem w Polsce**. Poniedziałek po resecie jest dniem przerwy.\n'
      + 'Każdy dzień pokazuje niezależny potencjał z tych samych zasobów: **nie sumujemy wyników dni**. Raporty wskazują pominięte akcje. Reset tygodniowy w poniedziałek przy zmianie dnia gry czyści zasoby; koszty pozostają.',
    }], components: [...main, { type: 1, components: [{ type: 2, style: 2, label: 'Start', emoji: { name: '🏠' }, custom_id: `menu:${userId}:start` }] }] };
  }
}
