# Drops – Konzept

Ausgefüllte und geprüfte Fassung der App-Vorlage.

## Rolle und Ziel

Senior Full-Stack-Entwickler und UI/UX-Designer. Gebaut wird **Drops**, eine Web-App fürs iPhone, die man auf den Home-Bildschirm legt und die sich dann wie eine normale App öffnet.

- **Für wen:** Leute, die über Spotify und eine Bluetooth-Box (zum Beispiel die JBL PartyBox Stage 320) Musik machen und dabei eigene Effekte und Durchsagen einwerfen wollen.
- **Problem:** Die Effekt-Tasten der JBL-App sind fest vorgegeben. Eigene Sounds oder die eigene Stimme lassen sich nicht über laufende Musik legen.

## Geprüft und verbessert gegenüber der Vorlage

| Vorlage | Entscheidung | Grund |
|---|---|---|
| Nutzer-Login | **Kein Login** | Die Sounds bleiben auf dem iPhone. Ohne Server gibt es keine Kosten, und die App läuft auch offline auf der Party. |
| Supabase / Backend | **Kein Backend** | Es gibt keine Daten, die geteilt werden müssen. Für ein Backend müsste man Hosting bezahlen oder sich ein Konto anlegen. |
| React, Tailwind | **HTML, CSS, JavaScript ohne Build-Schritt** | Die App lädt schnell, braucht nichts aus dem Netz und hängt von keinen Paketen ab. |
| Hauptfarbe frei wählbar | **System-Pink `#FF2D55`** (dunkel `#FF375F`) | Das ist eine Apple-Systemfarbe. Die Kacheln nutzen die übrigen iOS-Systemfarben. |
| Hell- oder Dunkelmodus | **Beides, folgt dem iPhone** | So verhalten sich auch Apples eigene Apps. |

## Hauptfunktionen

1. **Pads:** Ein Raster aus Kacheln wie in der Kurzbefehle-App. Tippen spielt den Sound, und die Spotify-Musik läuft weiter. Es gibt drei Modi:
   - **Einmal:** Erneutes Tippen startet von vorn.
   - **Halten:** Spielt, solange der Finger drauf ist.
   - **Schleife:** Antippen startet, nochmal Antippen stoppt.
2. **Aufnehmen:** Bedienung wie in Sprachmemos mit Live-Wellenform. Stille am Anfang und Ende wird automatisch abgeschnitten.
3. **Editor:** Kürzen an der Wellenform mit gelben Griffen. Dazu Name, Farbe, Symbol, Modus, Lautstärke, weiches Ein- und Ausblenden und „Spotify pausieren“ für Durchsagen.
4. **Spotify-Abstimmung:**
   - **Lautstärke-Abgleich:** Jeder Sound wird nach ITU-R BS.1770 gemessen und auf Spotifys Lautheit gebracht. „Normal“ ist −14 LUFS, „Laut“ −11 LUFS, „Leise“ −19 LUFS. So ist ein Drop nicht leiser oder lauter als der Song.
   - **Optionale Spotify-Verbindung (Premium):** Zeigt den laufenden Titel mit Cover, hat Tasten für Play, Pause und Weiter und pausiert die Musik bei Durchsagen.
5. **Backup:** Alle Sounds als eine Datei über das iPhone-Teilen-Menü sichern und wieder laden.

## Screens

1. **Willkommen** (beim ersten Start): Drei Punkte im Stil von „Neu in iOS“ und die Anleitung „Zum Home-Bildschirm“.
2. **Pads:** Großer Titel, Kachel-Raster und ein schwebender Tab-Balken aus Glas. Darüber die Spotify-Leiste und, solange etwas spielt, „Alle stoppen“.
3. **Aufnehmen:** Wellenform, große Zeitanzeige und roter Aufnahmeknopf.
4. **Sound-Editor** (Sheet): Vorschau-Kachel, Wellenform zum Kürzen und gruppierte Einstellungen.
5. **Einstellungen:** Gruppierte Liste mit Spotify, Wiedergabe, Bedienung, Daten und Hilfe.

## Daten und Regeln

- **Gespeichert in IndexedDB auf dem iPhone:** pro Sound die Audiodaten, der Name, die Farbe, das Symbol, der Modus, die Lautstärke, die Kürzung, die gemessene Lautheit und der Spitzenpegel. Dazu Reihenfolge und Erstellzeitpunkt.
- **Einstellungen und Spotify-Token** liegen im lokalen Speicher und verlassen das Gerät nicht. Ausnahme ist der Token-Austausch direkt mit Spotify.
- **Regeln:**
  - Löschen fragt immer nach.
  - Der Name darf nicht leer sein, sonst heißt der Sound „Sound“.
  - Gekürzt wird nie unter 0,05 s.
  - Die Lautstärke-Anhebung ist begrenzt, damit nichts übersteuert. Am Ende sitzt ein Limiter.

## Design

- **Apple Human Interface Guidelines mit iOS 26 „Liquid Glass“:**
  - Systemschrift (SF Pro auf dem iPhone).
  - Große Titel mit 34 pt.
  - Zeilen mit mindestens 44 pt Höhe.
  - Gruppierte Listen.
  - Schwebende Glasleisten.
  - Sheets mit zurückweichendem Hintergrund.
  - Kontextmenü bei langem Drücken.
  - Bearbeiten-Modus mit Wackeln und Umsortieren wie auf dem Home-Bildschirm.
- **Native iOS-Bedienelemente**, wo es geht: Schalter, Auswahllisten und das Teilen-Menü.
- **Mobile first.** Auf dem iPad und am Desktop wird das Raster breiter.

## Technik

- Statische Web-App mit Manifest und Service Worker. Nach dem ersten Laden läuft sie offline.
- Audio über die Web Audio API im iOS-Modus „ambient“. So mischt sich der Ton mit Spotify, statt die Musik zu stoppen.
- Spotify-Anmeldung per OAuth mit PKCE direkt aus dem Browser, ohne Server.
- Hosting kostenlos über GitHub Pages.
