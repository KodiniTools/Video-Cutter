/**
 * Englische Fassung der deutschen Fehlermeldungen von Server und Browser-Code.
 *
 * Der Server meldet Fehler als deutschen Text. Die Meldung bleibt intern
 * unverändert und wird erst hier, kurz vor der Anzeige, übersetzt. Unbekannte
 * Texte kommen unverändert zurück.
 *
 * Neue Servermeldung? Hier eintragen: `tests/errorText.spec.ts` prüft, dass
 * jede Meldung aus `server/src` eine Übersetzung hat.
 */
import { i18n } from '@/i18n'

/** Feste Meldungen (ohne veränderliche Teile). */
export const ERROR_TEXT_EN: Readonly<Record<string, string>> = {
  'Origin nicht erlaubt.': 'Origin not allowed.',
  'Nicht gefunden.': 'Not found.',
  'Interner Serverfehler.': 'Internal server error.',
  'Anzahl der Übergänge passt nicht zur Anzahl der Clips.':
    'The number of transitions does not match the number of clips.',
  'Der Standbild-Ordner ist voll. Bitte nicht mehr benötigte Bilder löschen.':
    'The snapshot folder is full. Please delete images you no longer need.',
  'Der Ton-Ordner ist voll. Bitte nicht mehr benötigte Dateien löschen.':
    'The audio folder is full. Please delete files you no longer need.',
  'Zeitlimit überschritten.': 'Time limit exceeded.',
  'Diese KI-Funktion ist auf dem Server nicht richtig eingerichtet.':
    'This AI feature is not set up correctly on the server.',
  'Der Claude-API-Key hat keinen Zugriff auf dieses Modell.':
    'This AI model is not available on the server.',
  'Claude ist gerade ausgelastet (Rate-Limit). Bitte gleich erneut versuchen.':
    'Claude is busy right now. Please try again in a moment.',
  'Claude ist nicht erreichbar (Netzwerk).': 'Claude cannot be reached (network).',
  'Unbekannter Fehler bei Claude.': 'Unknown error at Claude.',
  'Claude hat die Anfrage abgelehnt.': 'Claude declined the request.',
  'Das Video ist zu lang für einen Durchgang (Antwort abgeschnitten).':
    'The video is too long for one pass (answer cut off).',
  'Claude lieferte kein gültiges JSON.': 'Claude returned an invalid answer.',
  'Claude hat keinen Text geliefert.': 'Claude returned no text.',
  'Claude hat keinen Prompt geliefert.': 'Claude returned no prompt.',
  'Das ElevenLabs-Kontingent (Zeichen) ist aufgebraucht.':
    'The ElevenLabs character quota is used up.',
  'Dem ElevenLabs-API-Key fehlt eine Berechtigung (Text to Speech und Voices: Lesen erlauben).':
    'The AI voice-over is not set up correctly on the server.',
  'Der KI-Sprecher ist auf dem Server nicht richtig eingerichtet.':
    'The AI voice-over is not set up correctly on the server.',
  'Der ElevenLabs-API-Key hat keinen Zugriff darauf.': 'This voice is not available on the server.',
  'Diese Stimme gibt es bei ElevenLabs nicht (mehr).': 'This voice no longer exists at ElevenLabs.',
  'ElevenLabs ist ausgelastet oder das Kontingent ist aufgebraucht (429).':
    'ElevenLabs is busy or the quota is used up (429).',
  'ElevenLabs hat zu lange nicht geantwortet.': 'ElevenLabs took too long to answer.',
  'ElevenLabs ist nicht erreichbar (Netzwerk).': 'ElevenLabs cannot be reached (network).',
  'Die Antwort von ElevenLabs ist abgebrochen.': 'The answer from ElevenLabs was cut off.',
  'ElevenLabs hat keine Tondatei geliefert.': 'ElevenLabs returned no audio file.',
  'Zeitlimit überschritten – Job abgebrochen.': 'Time limit exceeded, job cancelled.',
  'Ungültige Schriftdatei.': 'Invalid font file.',
  'Unbekanntes Schriftformat.': 'Unknown font format.',
  'Bildformat nicht unterstützt.': 'Image format not supported.',
  'Die Galerie ist voll. Bitte alte Bilder löschen.':
    'The gallery is full. Please delete old images.',
  'Gemini hat den Prompt abgelehnt (Sicherheitsfilter). Bitte umformulieren.':
    'Gemini declined the prompt (safety filter). Please rephrase it.',
  'Gemini hat das Bild abgelehnt (Sicherheitsfilter). Bitte umformulieren.':
    'Gemini declined the image (safety filter). Please rephrase the prompt.',
  'Gemini hat kein Bild geliefert.': 'Gemini returned no image.',
  'Die Bilderzeugung ist auf dem Server nicht richtig eingerichtet.':
    'Image generation is not set up correctly on the server.',
  'Der Gemini-API-Key hat keinen Zugriff auf das Bildmodell.':
    'This image model is not available on the server.',
  'Gemini ist ausgelastet oder das Kontingent ist aufgebraucht (429).':
    'Gemini is busy or the quota is used up (429).',
  'Gemini hat zu lange nicht geantwortet.': 'Gemini took too long to answer.',
  'Gemini ist nicht erreichbar (Netzwerk).': 'Gemini cannot be reached (network).',
  'Gemini hat kein Video geliefert (evtl. Sicherheitsfilter). Bitte den Prompt umformulieren.':
    'Gemini returned no video (possibly the safety filter). Please rephrase the prompt.',
  'Die Videoerzeugung ist auf dem Server nicht richtig eingerichtet.':
    'Video generation is not set up correctly on the server.',
  'Gemini hat zu lange nicht geantwortet (Zeitlimit für Videos).':
    'Gemini took too long to answer (time limit for videos).',
  'Gemini konnte die Videodatei nicht bereitstellen.': 'Gemini could not provide the video file.',
  'Gemini lieferte einen unbekannten Video-Verweis.': 'Gemini returned an unknown video reference.',
  'Gemini lieferte eine leere Videodatei.': 'Gemini returned an empty video file.',
  'Ungültige Grafikliste.': 'Invalid list of graphics.',
  'Die Grafiken sind zusammen zu groß.': 'The graphics are too large in total.',
  'Auflösung des Videos unbekannt.': 'The resolution of the video is unknown.',
  'Speicher auf dem Server ist voll. Bitte nicht mehr benötigte Videos löschen.':
    'Storage on the server is full. Please delete videos you no longer need.',
  'ffprobe lieferte ungültige Daten.': 'The file could not be analysed.',
  'Video konnte nicht analysiert werden.': 'The video could not be analysed.',
  'Einige Videos sind nicht mehr auf dem Server.': 'Some videos are no longer on the server.',
  'Projekt nicht gefunden.': 'Project not found.',
  'Projektspeicher auf dem Server ist voll. Bitte alte Projekte löschen.':
    'Project storage on the server is full. Please delete old projects.',
  'Bitte einen Projektnamen angeben.': 'Please enter a project name.',
  'Ungültige Projekt-ID.': 'Invalid project ID.',
  'Bearbeitungsstand fehlt.': 'The editing state is missing.',
  'Ungültige Videoliste.': 'Invalid list of videos.',
  'Ungültige Video-ID.': 'Invalid video ID.',
  'Ungültige Dateiliste.': 'Invalid list of files.',
  'Ungültige Datei im Projekt.': 'Invalid file in the project.',
  'Datei gehört nicht zum Projekt.': 'The file does not belong to the project.',
  'Datei größer als angemeldet.': 'The file is larger than announced.',
  'Datei beschädigt (Prüfsumme stimmt nicht).': 'The file is damaged (checksum mismatch).',
  'Der Abschnitt ist leer.': 'The section is empty.',
  'Für Texte fehlen ASS-Datei oder Schriftordner.':
    'Texts cannot be rendered on the server right now.',
  'Die Grafik ist zu groß.': 'The graphic is too large.',
  'Die Grafik ist kein PNG-Bild.': 'The graphic is not a PNG image.',
  'Messung ohne Ergebnis.': 'The measurement returned no result.',
  'Der Speicher für geteilte Videos ist voll. Bitte nicht mehr benötigte Links löschen.':
    'Storage for shared videos is full. Please delete links you no longer need.',
  'Schrift ist auf dem Server nicht vorhanden.': 'The font is not available on the server.',
  'Ungültige Textliste.': 'Invalid list of texts.',
  'Keine Texte angegeben.': 'No texts given.',
  'Ungültiger Bildausschnitt.': 'Invalid crop.',
  'Ungültige Größe des Bildausschnitts.': 'Invalid crop size.',
  'Bildausschnitt liegt außerhalb des Bildes.': 'The crop lies outside the picture.',
  'Ungültige Segment-Liste.': 'Invalid list of segments.',
  'Kein Ausschnitt ausgewählt.': 'No section selected.',
  'Ungültiger Startwert.': 'Invalid start value.',
  'Ungültige Dauer.': 'Invalid duration.',
  'Ungültiger Modus (erlaubt: copy, reencode).': 'Invalid mode.',
  'Ungültige Gesamtdauer.': 'Invalid total duration.',
  'Ungültiges Ausgabeformat.': 'Invalid output format.',
  'Ungültiger Füllmodus.': 'Invalid fill mode.',
  'Ungültige Übergänge je Nahtstelle.': 'Invalid transitions.',
  'Unbekannter Übergang an einer Nahtstelle.': 'Unknown transition between two clips.',
  'Ungültige Angaben zu den angehängten Videos.': 'Invalid details for the appended videos.',
  'Angaben passen nicht zu den angehängten Videos.':
    'The details do not match the appended videos.',
  'Ungültiger Startwert eines angehängten Videos.': 'Invalid start value of an appended video.',
  'Ungültige Länge eines angehängten Videos.': 'Invalid length of an appended video.',
  'Ungültige Position eines angehängten Videos.': 'Invalid position of an appended video.',
  'Ungültige Einfügestelle eines angehängten Videos.':
    'Invalid insert position of an appended video.',
  'Startwert liegt hinter dem Ende des angehängten Videos.':
    'The start value is after the end of the appended video.',
  'Gekürztes angehängtes Video ist zu kurz.': 'The trimmed appended video is too short.',
  'Unbekannte Kurve für das Ein-/Ausblenden.': 'Unknown fade curve.',
  'Whisper lieferte ungültige Daten.': 'Speech recognition returned invalid data.',
  'Zeitlimit der Transkription überschritten.':
    'The time limit for the transcription was exceeded.',
  'Kein Video angegeben.': 'No video given.',
  'Video nicht (mehr) auf dem Server vorhanden.': 'The video is no longer on the server.',
  'Bitte das Video zuerst transkribieren.': 'Please transcribe the video first.',
  'Diese KI-Funktion ist auf dem Server nicht eingerichtet.':
    'This AI feature is not set up on the server.',
  'Die KI ist gerade beschäftigt. Bitte gleich erneut versuchen.':
    'The AI is busy right now. Please try again in a moment.',
  'Das Tageslimit für KI-Funktionen ist erreicht. Bitte morgen erneut versuchen.':
    'The daily limit for AI features is reached. Please try again tomorrow.',
  'Die Spracherkennung ist auf dem Server nicht eingerichtet.':
    'Speech recognition is not set up on the server.',
  'Das Video hat keine Tonspur.': 'The video has no audio track.',
  'Der Bereich ist zu kurz für Highlights.': 'The range is too short for highlights.',
  'Keine Abschnitte mit Ton angegeben.': 'No sections with sound given.',
  'Die Bilderzeugung ist auf dem Server nicht eingerichtet.':
    'Image generation is not set up on the server.',
  'Unbekanntes oder unpassendes Gemini-Modell.': 'Unknown or unsuitable Gemini model.',
  'Ungültige Bildgröße.': 'Invalid image size.',
  'Bitte Stichworte eingeben oder Nachbarclips einbeziehen.':
    'Please enter keywords or include neighbouring clips.',
  'Bitte einen Prompt eingeben.': 'Please enter a prompt.',
  'Das Video konnte nicht in der Galerie gespeichert werden.':
    'The video could not be saved to the gallery.',
  'Gemini lieferte keine gültige Videodatei.': 'Gemini returned no valid video file.',
  'Das Bild konnte nicht in der Galerie gespeichert werden.':
    'The image could not be saved to the gallery.',
  'Bild nicht in der Galerie.': 'The image is not in the gallery.',
  'Video nicht in der Galerie.': 'The video is not in the gallery.',
  'Dieser Eintrag ist kein Video.': 'This entry is not a video.',
  'Bild nicht (mehr) vorhanden. Bitte neu erzeugen.':
    'The image no longer exists. Please generate it again.',
  'Unbekannte Sprache.': 'Unknown language.',
  'Bitte zuerst einen Text eingeben.': 'Please enter a text first.',
  'Unbekannte Aktion.': 'Unknown action.',
  'Bitte beschreiben, worum es gehen soll.': 'Please describe what it should be about.',
  'Der KI-Sprecher ist auf dem Server nicht eingerichtet.':
    'The AI voice-over is not set up on the server.',
  'Bitte eine Stimme wählen.': 'Please choose a voice.',
  'ElevenLabs lieferte keine gültige Tondatei.': 'ElevenLabs returned no valid audio file.',
  'Ungültiges Timeline-Dokument.': 'Invalid timeline document.',
  'Kein Ton-Clip markiert.': 'No audio clip selected.',
  'Die Datei des Clips liegt nicht mehr auf dem Server.':
    'The file of the clip is no longer on the server.',
  'Dieser Clip hat keinen Ton.': 'This clip has no sound.',
  'Server ausgelastet. Bitte gleich erneut versuchen.':
    'The server is busy. Please try again in a moment.',
  'Datei nicht im Ton-Ordner.': 'The file is not in the audio folder.',
  'Bild nicht im Standbild-Ordner.': 'The image is not in the snapshot folder.',
  'Nur Video- (bzw. für Musik Audio-)Dateien werden akzeptiert.':
    'Only video files (and audio files for music) are accepted.',
  'Ungültige Liste gespeicherter Videos.': 'Invalid list of stored videos.',
  'Ton- und Bilddateien lassen sich nur im Timeline-Editor verwenden.':
    'Audio and image files can only be used in the timeline editor.',
  'Keine Videodatei empfangen.': 'No video file received.',
  'Angehängte Videos entweder hochladen oder per ID angeben.':
    'Appended videos must be either uploaded or given by ID.',
  'Die Vorschau gibt es nur beim Zusammenfügen.': 'The preview is only available when joining.',
  'Tempo ändern geht nur für ein einzelnes Video ohne weitere Bearbeitung.':
    'Changing the speed only works for a single video without further editing.',
  'Die Musikdatei enthält keine Tonspur.': 'The music file contains no audio track.',
  'Die Übergänge passen nicht zur Anzahl der Clips.':
    'The transitions do not match the number of clips.',
  'Ergebnis nicht verfügbar.': 'The result is not available.',
  'Nur Video-, Ton- und Bilddateien werden akzeptiert.':
    'Only video, audio and image files are accepted.',
  'Bild zu groß (höchstens 30 MB).': 'The image is too large (at most 30 MB).',
  'Bild kann nicht gelesen werden.': 'The image cannot be read.',
  'Bild zu groß (höchstens 12000 px Kantenlänge).':
    'The image is too large (at most 12000 px per side).',
  'Nur PNG-, JPEG- oder WebP-Bilder werden akzeptiert.':
    'Only PNG, JPEG or WebP images are accepted.',
  'Dauer des Videos unbekannt.': 'The duration of the video is unknown.',
  'Die Datei enthält weder Bild noch Ton.': 'The file contains neither picture nor sound.',
  'Kein Bild empfangen.': 'No image received.',
  'Server ist ausgelastet. Bitte gleich erneut versuchen.':
    'The server is busy. Please try again in a moment.',
  'Video nicht gefunden.': 'Video not found.',
  'Noch nicht vorhanden.': 'Not available yet.',
  'Der Takt konnte nicht erkannt werden.': 'The beat could not be detected.',
  'Die Szenenwechsel konnten nicht erkannt werden.': 'The scene changes could not be detected.',
  'Die Gesichter konnten nicht erkannt werden.': 'The faces could not be detected.',
  'Gesichts-Kaskade ist ungültig.': 'The face cascade is invalid.',
  'Ein verwendetes Video liegt nicht mehr auf dem Server. Bitte erneut hochladen.':
    'A video in use is no longer on the server. Please upload it again.',
  'Ein Bild liegt auf einer Video- oder Ton-Spur.': 'An image is on a video or audio track.',
  'Eine Tondatei liegt auf einer Video-Spur.': 'An audio file is on a video track.',
  'Unbekannter Abschnitt.': 'Unknown section.',
  'Vorschau konnte nicht gerendert werden.': 'The preview could not be rendered.',
  'Die Timeline ist leer.': 'The timeline is empty.',
  'Der Ton konnte nicht gemessen werden.': 'The sound could not be measured.',
  'Eine Grafik liegt nicht mehr auf dem Server. Bitte erneut versuchen.':
    'A graphic is no longer on the server. Please try again.',
  'Das Ergebnis liegt nicht mehr auf dem Server (schon heruntergeladen?). Bitte neu exportieren.':
    'The result is no longer on the server (already downloaded?). Please export again.',
  'Keine Texte oder Grafiken angegeben.': 'No texts or graphics given.',
  'Tondateien lassen sich nur im Timeline-Editor verwenden.':
    'Audio files can only be used in the timeline editor.',
  'Abgebrochen.': 'Cancelled.',
  'Ungültiges Ergebnis der Übersetzung.': 'Invalid translation result.',
  'Ungültiges Ergebnis (kein Prompt).': 'Invalid result (no prompt).',
  'Ungültiges Ergebnis (keine Bilder).': 'Invalid result (no images).',
  'Ungültige Serverantwort.': 'Invalid answer from the server.',
  'Ungültige Serverantwort (keine ID).': 'Invalid answer from the server.',
  'Ungültige Serverantwort (keine jobId).': 'Invalid answer from the server.',
  'Ungültige Serverantwort (Projekt).': 'Invalid answer from the server.',
  'Ungültiges Ergebnis.': 'Invalid result from the server.',
  'KI-Auftrag fehlgeschlagen.': 'The AI job failed.',
  'Verbindung zum Server unterbrochen.': 'The connection to the server was lost.',
  'Upload fehlgeschlagen (Netzwerkfehler).': 'Upload failed (network error).',
  'Upload fehlgeschlagen.': 'Upload failed.',
  'Serverseitiger Schnitt fehlgeschlagen.': 'Cutting on the server failed.',
  'Export fehlgeschlagen.': 'Export failed.',
  'Canvas nicht verfügbar.': 'Drawing is not available in this browser.',
  'Bild konnte nicht erzeugt werden.': 'The image could not be created.',
  'Ungültiger Projektstand.': 'Invalid project state.',
  'Prüfsumme nicht möglich (unsicherer Kontext).': 'Checksum not possible (insecure context).',
  'Angehängtes Video ohne Datei.': 'Appended video without a file.',
  'Es läuft bereits ein KI-Auftrag.': 'An AI job is already running.',
  'Video nicht mehr vorhanden.': 'The video no longer exists.',
  'Bitte warten …': 'Please wait …',
  'Clip nicht gefunden.': 'Clip not found.',
  'Der Clip wurde inzwischen entfernt.': 'The clip has been removed in the meantime.',
  'Die Untertitel konnten nicht eingefügt werden.': 'The subtitles could not be inserted.',
  'Die Bereiche konnten nicht herausgeschnitten werden.': 'The ranges could not be cut out.',
  'Die Texte konnten nicht ersetzt werden.': 'The texts could not be replaced.',
  'Der kurze Clip konnte nicht erstellt werden.': 'The short clip could not be created.',
  'Die Kapitel konnten nicht als Marker gesetzt werden.':
    'The chapters could not be set as markers.',
  'Es werden bereits Zwischenbilder erzeugt.': 'B-roll images are already being generated.',
  'Die Zwischenbilder konnten nicht eingefügt werden.': 'The B-roll images could not be inserted.',
  'Vorschau-Abschnitt konnte nicht gelesen werden.': 'A preview section could not be read.',
}

/** Meldungen mit veränderlichen Teilen: `{0}`, `{1}` … stehen für die Gruppen des Musters. */
export const ERROR_PATTERNS_EN: ReadonlyArray<readonly [RegExp, string]> = [
  [/^Upload-Fehler: (.*?)$/s, 'Upload error: {0}'],
  [/^Ungültige Textfarben \((.*?)\)\.$/s, 'Invalid text colours ({0}).'],
  [/^Unbekannter Füllmodus: (.*?)$/s, 'Unknown fill mode: {0}'],
  [
    /^FFmpeg konnte nicht gestartet werden: (.*?)$/s,
    'The video could not be processed on the server.',
  ],
  [/^FFmpeg-Fehler \(Code (.*?)\)\. (.*?)$/s, 'The video could not be processed (code {0}).'],
  [/^Claude-Fehler \((.*?)\): (.*?)$/s, 'Claude error ({0}).'],
  [/^FFmpeg-Fehler \(Code (.*?)\)\. (.*?)$/s, 'The video could not be processed (code {0}).'],
  [
    /^Gemini-Bildmodell „(.*?)“ nicht gefunden\. Bitte ein anderes Modell wählen\.$/s,
    'Gemini image model “{0}” not found. Please choose another model.',
  ],
  [
    /^Gemini hat das Video nicht fertiggestellt \(Status „(.*?)“\)\.$/s,
    'Gemini did not finish the video (status “{0}”).',
  ],
  [
    /^Gemini-Videomodell „(.*?)“ nicht gefunden\. Bitte ein anderes Modell wählen\.$/s,
    'Gemini video model “{0}” not found. Please choose another model.',
  ],
  [/^Ungültiger Wert für (.*?)\.$/s, 'Invalid value for {0}.'],
  [/^Grafik (.*?) ist ungültig\.$/s, 'Graphic {0} is invalid.'],
  [/^Grafik (.*?) ist zu groß\.$/s, 'Graphic {0} is too large.'],
  [/^Grafik (.*?) ist kein PNG-Bild\.$/s, 'Graphic {0} is not a PNG image.'],
  [/^Maximal (.*?) Grafiken pro Video\.$/s, 'At most {0} graphics per video.'],
  [
    /^Grafik (.*?): Ende muss nach dem Start liegen \(im Video\)\.$/s,
    'Graphic {0}: the end must be after the start (within the video).',
  ],
  [/^Ungültige Animation von Grafik (.*?)\.$/s, 'Invalid animation of graphic {0}.'],
  [
    /^Ungültige Dauer-Animation von Grafik (.*?)\.$/s,
    'Invalid continuous animation of graphic {0}.',
  ],
  [/^Unbekannte Animation: (.*?)$/s, 'Unknown animation: {0}'],
  [/^Unbekannte Ausblend-Animation: (.*?)$/s, 'Unknown exit animation: {0}'],
  [/^Unbekannte Dauer-Animation: (.*?)$/s, 'Unknown continuous animation: {0}'],
  [/^Quelle für Medium (.*?) fehlt\.$/s, 'The source of a media file is missing.'],
  [/^FFmpeg-Fehler \(Code (.*?)\)\. (.*?)$/s, 'The video could not be processed (code {0}).'],
  [
    /^Dauer muss zwischen (.*?) und (.*?) Sekunden liegen\.$/s,
    'The duration must be between {0} and {1} seconds.',
  ],
  [
    /^(.*?) muss zwischen (.*?) und (.*?) Pixeln liegen\.$/s,
    '{0} must be between {1} and {2} pixels.',
  ],
  [
    /^Bildrate muss zwischen (.*?) und (.*?) liegen\.$/s,
    'The frame rate must be between {0} and {1}.',
  ],
  [/^Ungültige Auswahl für (.*?)\.$/s, 'Invalid choice for {0}.'],
  [/^Ungültige Farbe für (.*?)\.$/s, 'Invalid colour for {0}.'],
  [
    /^Schrift von Text (.*?) ist auf dem Server nicht vorhanden\.$/s,
    'The font of text {0} is not available on the server.',
  ],
  [/^Maximal (.*?) Texte pro Video\.$/s, 'At most {0} texts per video.'],
  [/^Text (.*?) ist ungültig\.$/s, 'Text {0} is invalid.'],
  [/^Text (.*?) ist leer\.$/s, 'Text {0} is empty.'],
  [
    /^Text (.*?) ist zu lang \(max\. (.*?) Zeichen\)\.$/s,
    'Text {0} is too long (max. {1} characters).',
  ],
  [
    /^Text (.*?) hat zu viele Zeilen \(max\. (.*?)\)\.$/s,
    'Text {0} has too many lines (max. {1}).',
  ],
  [
    /^Text (.*?): Ende muss nach dem Start liegen \(im Video\)\.$/s,
    'Text {0}: the end must be after the start (within the video).',
  ],
  [/^Unbekannter Stil: (.*?)$/s, 'Unknown style: {0}'],
  [/^Unbekannte Ausblend-Animation: (.*?)$/s, 'Unknown exit animation: {0}'],
  [/^Dauer überschreitet das Limit von (.*?)s\.$/s, 'The duration exceeds the limit of {0} s.'],
  [/^Ungültige (.*?) \(erlaubt: 0–1\)\.$/s, 'Invalid {0} (allowed: 0–1).'],
  [
    /^Ungültiges Standbild (.*?) \(erlaubt: 0–(.*?) s\)\.$/s,
    'Invalid freeze frame {0} (allowed: 0–{1} s).',
  ],
  [
    /^Ungültige Geschwindigkeit (.*?) \(erlaubt: (.*?)–(.*?)\)\.$/s,
    'Invalid speed {0} (allowed: {1}–{2}).',
  ],
  [/^Ungültige (.*?) \(erlaubt: 0–(.*?) s\)\.$/s, 'Invalid {0} (allowed: 0–{1} s).'],
  [/^Tonspur konnte nicht gelesen werden\. (.*?)$/s, 'The audio track could not be read.'],
  [/^Whisper-Fehler \(Code (.*?)\)\. (.*?)$/s, 'Speech recognition failed (code {0}).'],
  [/^Whisper lieferte kein Ergebnis\. (.*?)$/s, 'Speech recognition returned no result.'],
  [/^Maximal (.*?) Abschnitte\.$/s, 'At most {0} sections.'],
  [/^Abschnitt (.*?) ist ungültig\.$/s, 'Section {0} is invalid.'],
  [/^Abschnitt (.*?): Tempo ungültig\.$/s, 'Section {0}: invalid speed.'],
  [/^Maximal (.*?) Texte\.$/s, 'At most {0} texts.'],
  [/^Text (.*?) ist leer\.$/s, 'Text {0} is empty.'],
  [/^Text (.*?) ist zu lang\.$/s, 'Text {0} is too long.'],
  [
    /^Die Stichworte sind zu lang \(max\. (.*?) Zeichen\)\.$/s,
    'The keywords are too long (max. {0} characters).',
  ],
  [
    /^Der Prompt ist zu lang \(max\. (.*?) Zeichen\)\.$/s,
    'The prompt is too long (max. {0} characters).',
  ],
  [
    /^Der Text ist zu lang \(max\. (.*?) Zeichen\)\.$/s,
    'The text is too long (max. {0} characters).',
  ],
  [
    /^Die Beschreibung ist zu lang \(max\. (.*?) Zeichen\)\.$/s,
    'The description is too long (max. {0} characters).',
  ],
  [/^Der Clip überschreitet das Limit von (.*?)s\.$/s, 'The clip exceeds the limit of {0} s.'],
  [/^Maximal (.*?) angehängte Videos\.$/s, 'At most {0} appended videos.'],
  [
    /^Dauer des angehängten Videos „(.*?)" unbekannt\.$/s,
    'The duration of the appended video “{0}" is unknown.',
  ],
  [
    /^Angehängtes Video überschreitet das Limit von (.*?)s\.$/s,
    'An appended video exceeds the limit of {0} s.',
  ],
  [
    /^Die Timeline überschreitet das Limit von (.*?)s\.$/s,
    'The timeline exceeds the limit of {0} s.',
  ],
  [
    /^Zu viele Anfragen in kurzer Zeit\. Bitte in (\d+) Sekunden? erneut versuchen\.$/s,
    'Too many requests in a short time. Please try again in {0} s.',
  ],
  [
    /^Zu viele Anfragen in kurzer Zeit\. Bitte in (\d+) Minuten? erneut versuchen\.$/s,
    'Too many requests in a short time. Please try again in {0} min.',
  ],
  [
    /^Zu viele Anfragen in kurzer Zeit\. Bitte ein paar Minuten warten und erneut versuchen\.$/s,
    'Too many requests in a short time. Please wait a few minutes and try again.',
  ],
  [
    /^Zu viele Anfragen in kurzer Zeit\. Bitte in (.*?) erneut versuchen\.$/s,
    'Too many requests in a short time. Please try again in {0}.',
  ],
  [/^Serverfehler \((\d+)\)\.$/s, 'Server error ({0}).'],
  [/^ElevenLabs-Fehler \((\d+)\)/s, 'ElevenLabs error ({0}).'],
  [/^Gemini-Fehler \((\d+)\)/s, 'Gemini error ({0}).'],
  [/^Gemini konnte das Video nicht erzeugen/s, 'Gemini could not generate the video.'],
  [
    /^Der Gemini-API-Key hat keinen Zugriff auf das Videomodell/s,
    'This video model is not available on the server.',
  ],
  [
    /^\S+ konnte nicht gestartet werden: /s,
    'Speech recognition could not be started on the server.',
  ],
  [/^Claude-Fehler \(([^)]*)\)/s, 'Claude error ({0}).'],
  [
    / Das Video liegt in der Galerie\.$/s,
    'The video could not be added to the list. It is in the gallery.',
  ],
  [/^Ungültige Lautstärke-Kurve\.$/s, 'Invalid volume curve.'],
]

/**
 * Übersetzt eine deutsche Fehlermeldung ins Englische.
 * @param message Meldung, wie sie Server oder Browser-Code liefern.
 * @param locale  Zielsprache; `de` und unbekannte Sprachen lassen den Text unverändert.
 */
export function translateError(message: string, locale: string): string {
  if (locale !== 'en' || !message) return message
  const fixed = ERROR_TEXT_EN[message]
  if (fixed !== undefined) return fixed
  for (const [pattern, template] of ERROR_PATTERNS_EN) {
    const m = pattern.exec(message)
    if (m) return template.replace(/\{(\d+)\}/g, (_, i: string) => m[Number(i) + 1] ?? '')
  }
  return message
}

/** Wie {@link translateError}, in der gerade gewählten Sprache der Oberfläche. */
export function localizeError(message: string): string {
  return translateError(message, i18n.global.locale.value)
}
