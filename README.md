# Drops

Ein Soundboard im iPhone-Stil. Es spielt eigene Sounds und Sprachaufnahmen ab, während Spotify über die Box weiterläuft.

## Was Drops kann

- **Pads:** Kacheln antippen, und der Sound kommt über die Musik. Modi: Einmal, Halten, Schleife.
- **Aufnehmen:** Stimme aufnehmen. Stille am Anfang und Ende wird abgeschnitten.
- **Effekte:** Hall, Echo und Stimmen (Radio, Telefon, Megafon, Roboter, tief, hoch). Voreinstellungen wie Stadion oder Monster lassen sich antippen und sofort anhören. Das Original bleibt erhalten.
- **Kopien:** Gedrückt halten und „Duplizieren“ wählen, oder im Editor „Als neuen Sound sichern“. So hast du dieselbe Aufnahme mit und ohne Hall.
- **Gleich laut wie der Song:** Jeder Sound wird nach ITU-R BS.1770 gemessen und auf Spotifys Lautheit gebracht. Ein Begrenzer verhindert Übersteuern.
- **Musik bei Sounds:** Mit verbundenem Spotify läuft die Musik weiter, wird 20, 50 oder 80 % leiser oder pausiert. Das lässt sich auch für jeden Sound einzeln festlegen.
- **Backup:** Alle Sounds als eine Datei sichern und wieder laden.

Kein Login, kein Server, keine Kosten. Die Sounds bleiben auf dem iPhone.

## Kostenlos online stellen (GitHub Pages)

Du brauchst nur ein kostenloses GitHub-Konto.

1. Melde dich auf [github.com](https://github.com) an oder leg ein Konto an.
2. Oben rechts auf **+** und dann **New repository** tippen.
   - Name: `drops`
   - Sichtbarkeit: **Public** (Pages ist nur für öffentliche Repositorys gratis)
   - **Create repository** klicken.
3. Auf der leeren Seite auf **uploading an existing file** klicken. Den **Inhalt** des Ordners `Drops` ins Fenster ziehen, also `index.html`, `css`, `js`, `icons` und die übrigen Dateien, nicht den Ordner selbst. Danach **Commit changes**.
4. **Settings › Pages**:
   - Source: **Deploy from a branch**
   - Branch: **main**, Ordner **/ (root)**
   - **Save** klicken.
5. Nach etwa einer Minute ist die App erreichbar unter `https://DEIN-NAME.github.io/drops/`.

Alternativ mit Git, wenn das leere Repository schon existiert:

```powershell
.\veroeffentlichen.ps1 -RepoUrl https://github.com/DEIN-NAME/drops.git
```

**Was dabei öffentlich wird:** Nur der Programmcode. Deine Sounds und Aufnahmen bleiben auf deinem iPhone und werden nie hochgeladen.

## Auf dem iPhone installieren

1. Die Adresse in **Safari** öffnen.
2. Auf **Teilen** tippen und **Zum Home-Bildschirm** wählen.
3. „Als Web-App öffnen“ an lassen und auf **Hinzufügen** tippen.

Danach startet Drops vom Home-Bildschirm wie eine App, mit eigenem Symbol und ohne Safari-Leisten. Nach dem ersten Start läuft die App auch ohne Internet.

**Wichtig:** Der Stummmodus muss aus sein. iOS mischt Töne von Webseiten nur dann mit Spotify, wenn der Stummschalter aus ist.

## Spotify verbinden (optional)

Damit siehst du den laufenden Titel, und Drops kann die Musik während eines Sounds leiser stellen oder pausieren. Die Schritte stehen in der App unter **Einstellungen › Spotify verbinden**.

- Seit Februar 2026 verlangt Spotify für Entwickler-Apps ein Premium-Konto, und höchstens fünf Personen dürfen sie nutzen.
- **Leiser** geht nur, wenn das Gerät, auf dem Spotify spielt, eine Lautstärke von außen erlaubt, etwa ein Computer oder ein Spotify-Connect-Lautsprecher. Ein iPhone erlaubt das in der Regel nicht. Unter **Einstellungen › Musik bei Sounds** zeigt Drops an, ob es auf dem aktuellen Gerät klappt. **Pausieren** geht immer.
- Die Redirect-URI ist genau die Adresse der App, also `https://DEIN-NAME.github.io/drops/`.

## Aktualisieren

Dateien ersetzen und in `sw.js` die Zeile `VERSION` hochzählen, zum Beispiel `drops-1.0.1`. Beim nächsten Start lädt das iPhone die neue Version und zeigt „Neue Version installiert“.

## Lokal testen

```powershell
python -m http.server 8793
```

Dann `http://localhost:8793` öffnen.

Die Rechenteile (Lautheit nach BS.1770, Kürzen, Formate, Backup) testest du mit:

```powershell
node --test tests/dsp.test.mjs
```

## Aufbau

| Datei | Inhalt |
|---|---|
| `index.html` | Gerüst der drei Bereiche Pads, Aufnehmen und Einstellungen |
| `css/app.css` | iOS-Design: Systemfarben, Glas, Listen, Sheets, Hell und Dunkel |
| `js/app.js` | Bedienung, Editor, Aufnahme-Bildschirm, Einstellungen, Backup |
| `js/audio.js` | Abspielen über Web Audio im iOS-Modus „ambient“, Begrenzer und weiche Obergrenze |
| `sounds/` | 9 Party-Sounds als echte Aufnahmen (CC0 von Freesound, Quellen in `sounds/QUELLEN.md`) |
| `js/dsp.js` | Lautheitsmessung, Kürzen, Wellenform, Formate (ohne DOM, getestet) |
| `js/fx.js` | Effekte: Hall, Echo und Stimmen, vorab berechnet, das Original bleibt |
| `js/recorder.js` | Mikrofonaufnahme |
| `js/spotify.js` | Spotify-Anmeldung (PKCE) und Steuerung |
| `js/store.js` | Speicher auf dem Gerät (IndexedDB) |
| `js/ui.js` | Sheets, Aktionsblätter, Kontextmenüs, Schalter, Regler, Haptik |
| `js/icons.js` | Symbole |
| `sw.js` | Offline-Speicher |
