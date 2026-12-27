# Mein Geld

Web-App, die Kontoumsätze einordnet: Fixkosten, Abos, Essen, Freizeit, Shopping. Sie lernt aus Bestätigungen.

- `docs/` Oberfläche (GitHub Pages)
- `supabase/functions/mein-geld/` Server-Teil: Anmeldung, Bankabruf (Enable Banking, nur lesend), Erkennung
- `supabase/migrations/` Datenbank, abgeschottet im Schema `mein_geld`
- `npm test` Tests, `node test/lokal.ts` lokal ausprobieren auf http://localhost:8080

Hochladen des Server-Teils: `supabase functions deploy mein-geld --no-verify-jwt --use-api --project-ref <Projekt>`
Ein Zugang braucht einen Einmal-Code; in der Datenbank liegt davon nur eine Prüfsumme.
