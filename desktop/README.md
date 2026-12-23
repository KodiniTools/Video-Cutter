# Video Cutter als Windows-Anwendung

Dieser Ordner baut aus dem Repository ein Windows-Programm: Oberfläche,
Server (derselbe Code wie auf dem VPS) und FFmpeg stecken in einem Paket.
Das Programm startet den Server im Hintergrund auf `127.0.0.1` und zeigt die
Oberfläche in einem eigenen Fenster (Electron). Es braucht kein Internet,
außer für die KI-Funktionen.

## Voraussetzungen

- Windows 10 oder 11, 64 Bit
- [Node.js](https://nodejs.org/) 22 oder neuer (LTS), mit npm
- [Git](https://git-scm.com/download/win)
- Etwa 3 GB freier Platz für den Bau

## Bauen

In PowerShell oder der Eingabeaufforderung:

```powershell
git clone https://github.com/KodiniTools/Video-Cutter.git
cd Video-Cutter\desktop
npm install
npm run ffmpeg
npm run dist
```

Was die Schritte tun:

| Befehl           | Wirkung                                                                                             |
| ---------------- | --------------------------------------------------------------------------------------------------- |
| `npm install`    | Lädt Electron und electron-builder (nur für den Bau).                                               |
| `npm run ffmpeg` | Lädt FFmpeg 8.1 für Windows (BtbN-Build, GPL) nach `desktop\ffmpeg\`. Nur einmal nötig.             |
| `npm run dist`   | Baut das Frontend nach `desktop\stage\web`, den Server nach `desktop\stage\server` und packt alles. |

Ergebnis in `desktop\release\`:

- `Video-Cutter-Setup-1.0.0.exe`: Installer (Installationsordner wählbar, Verknüpfung auf dem Desktop)
- `Video-Cutter-1.0.0-x64.zip`: dasselbe ohne Installation, entpacken und `Video Cutter.exe` starten
- `win-unpacked\`: der entpackte Programmordner

Der Bau ruft im Repository-Wurzelordner `npm ci` und `npm run build` (Frontend)
sowie in `server\` `npm ci` und `npm run build` auf. Er schreibt nur in
`desktop\stage\` und `desktop\release\`; das Frontend für den VPS (`dist\`)
bleibt unberührt.

Eine andere FFmpeg-Version: `set FFMPEG_ZIP_URL=<Adresse einer Zip mit bin\ffmpeg.exe>`
vor `npm run ffmpeg`, oder `ffmpeg.exe` und `ffprobe.exe` selbst nach
`desktop\ffmpeg\` legen.

Nur den Programmordner ohne Installer bauen (schneller): `npm run dist:dir`.

Zum Ausprobieren ohne Paket: einmal `npm run prepare-app`, danach `npm start`.
Ohne `desktop\ffmpeg\` nimmt das Programm dann `ffmpeg` aus dem PATH.

Die exe ist nicht signiert. Windows SmartScreen meldet deshalb beim ersten
Start „Der Computer wurde durch Windows geschützt“: „Weitere Informationen“,
dann „Trotzdem ausführen“.

## Wo die Daten liegen

| Was                                                     | Ort                            |
| ------------------------------------------------------- | ------------------------------ |
| Projekte, KI-Galerie, Ton-Bibliothek, Sicherungen       | `%USERPROFILE%\.video-cutter\` |
| Hochgeladene Medien, Vorschau-Zwischenspeicher, Exporte | `%APPDATA%\Video Cutter\work\` |
| Eigene Einstellungen                                    | `%APPDATA%\Video Cutter\.env`  |
| Browserdaten (Text-/Video-Standard, Spinner-Werte)      | `%APPDATA%\Video Cutter\`      |

Medien im Arbeitsordner verfallen wie auf dem Server nach einiger Zeit;
gespeicherte Projekte bleiben.

## Einstellungen und KI

Die Datei `%APPDATA%\Video Cutter\.env` (von Hand anlegen) nimmt dieselben
Variablen wie die `.env` des Servers, zum Beispiel:

```ini
ANTHROPIC_API_KEY=sk-ant-...
GEMINI_API_KEY=...
WHISPER_CLI=C:\whisper\whisper-cli.exe
WHISPER_MODEL=C:\whisper\ggml-large-v3-turbo.bin
```

- Claude-Funktionen (Schnittvorschläge, Texte, Kapitel) brauchen `ANTHROPIC_API_KEY`.
- KI-Bilder und -Videos brauchen `GEMINI_API_KEY`.
- Transkription und Untertitel brauchen whisper.cpp (`whisper-cli.exe`) und ein
  GGML-Modell; ohne bleiben diese Knöpfe aus.

Nach einer Änderung das Programm neu starten.

## Technik

- `main.cjs`: startet den Server mit `utilityProcess` (Port 39015, sonst der
  nächste freie), wartet auf `/api/health`, öffnet das Fenster und beendet den
  Server beim Schließen. Der Port bleibt fest, weil Einstellungen im Browser
  je Adresse gespeichert werden.
- Der Server liefert die Oberfläche selbst aus, wenn `STATIC_DIR` gesetzt ist
  (auf dem VPS nicht gesetzt, dort bleibt Nginx zuständig).
- `scripts/prepare.mjs`: baut Frontend (`VITE_BASE=/`, `VITE_API_BASE=`) und
  Server, kopiert Server-Schriften und die eigenen Schriften aus
  `src/assets/fonts`.
- `scripts/get-ffmpeg.mjs`: lädt und entpackt FFmpeg.

## Lizenz von FFmpeg

Das mitgelieferte FFmpeg ist ein GPL-Build. Wer das Programm weitergibt, muss
die GPL beachten (Lizenztext liegt nach `npm run ffmpeg` in
`desktop\ffmpeg\LICENSE.txt`, die Herkunft in `QUELLE.txt`).
