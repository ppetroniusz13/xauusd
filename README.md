# XAU Setupy – aplikacja na iPhone (PWA)

Samodzielna aplikacja: notowania XAU/USD, wskaźniki M5/M15/H1, 256 konfiguracji testowanych walk-forward,
setupy z wejściem/SL/TP/lotami i prawdopodobieństwem TP, dziennik forward-testu. Wszystko liczy się w telefonie.

## Publikacja (raz, ok. 5 minut, można z iPhone'a)

**GitHub Pages (darmowe):**
1. Załóż konto na github.com, stuknij **+ → New repository**, nazwa np. `xau-setupy`, **Public**, Create.
2. **Add file → Upload files** i wybierz WSZYSTKIE pliki z tego folderu (rozpakuj zip w aplikacji Pliki). Commit changes.
3. **Settings → Pages → Branch: main / (root) → Save**. Po minucie aplikacja jest pod
   `https://TWOJA-NAZWA.github.io/xau-setupy/`.

Alternatywa: Netlify Drop (app.netlify.com/drop) albo Cloudflare Pages – wystarczy wrzucić folder.

## Instalacja na iPhonie
Otwórz adres w **Safari → Udostępnij → Do ekranu początkowego**. W Ustawieniach aplikacji wybierz źródło:
- **Twelve Data** – XAU/USD spot, darmowy klucz z twelvedata.com (zalecane),
- **PAXG/USDT** – bez klucza, token złota z Binance (przybliżenie ceny),
- **Demo** – dane syntetyczne.

## Ograniczenia iOS
iOS usypia aplikacje w tle – setupy są liczone, gdy aplikacja jest otwarta (opcja „Nie wygaszaj ekranu”),
po powrocie dane uzupełniają się od razu. Powiadomienia działają tylko po dodaniu do ekranu początkowego (iOS 16.4+).
Twelve Data free: 800 zapytań/dzień – aplikacja pyta raz na 5 minut (≈290/dzień).

Narzędzie analityczne, nie porada inwestycyjna.
