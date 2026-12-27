# Mein Geld: Anleitung

**Adresse:** https://luxart-jonas.github.io/mein-geld/

## Zum ersten Mal anmelden
1. Seite am Handy öffnen und „Ich habe einen Code“ antippen.
2. Einmal-Code, eigene E-Mail und ein eigenes Passwort (mindestens 12 Zeichen) eingeben.
3. Als Symbol auf den Startbildschirm legen: im Browser „Teilen“ bzw. das Menü öffnen, dann „Zum Home-Bildschirm“.

Passwort vergessen: Es gibt keine Mail zum Zurücksetzen. Der Verwalter erstellt einen neuen Einmal-Code.

## Umsätze holen
- **CSV-Datei** aus dem Online-Banking unter „Konto“ hochladen. Das geht sofort.
- **Direkt von der Bank:** Unter „Konto“ stehen die Schritte. Nötig ist ein eigener Zugang bei Enable Banking,
  für Privatleute kostenlos. Dort als Redirect-URL eintragen: `https://luxart-jonas.github.io/mein-geld/`
  Am Computer geht das leichter. Danach holst du neue Umsätze
  mit „Konto aktualisieren“ auf der Übersicht. Von selbst ruft die App nichts ab. Die Freigabe läuft nach einigen Monaten ab, dann unter „Konto“ auf „Freigabe erneuern“ tippen.

## Wie die App lernt
- Bekannte Händler schlägt sie selbst vor (REWE ist Lebensmittel, Netflix ist ein Abo).
- Unter „Zuordnen“ einmal bestätigt, gilt es für alle Buchungen dieses Händlers, auch künftige.
- Was in gleichem Abstand und ähnlicher Höhe kommt, erkennt sie als Abo oder Fixkosten.
- Gelerntes lässt sich unter „Zuordnen“ ganz unten wieder vergessen.

## Wo die Daten liegen
In einem abgetrennten Bereich einer Supabase-Datenbank. Die App zeigt jedem nur die eigenen Daten.
Wer das Supabase-Projekt verwaltet, kann sie technisch einsehen. Der Bankzugang kann nur lesen, nichts überweisen.
Unter „Konto“ kann man alles herunterladen oder löschen.
Auf fremden Geräten nach dem Benutzen abmelden.
