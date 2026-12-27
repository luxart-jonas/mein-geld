// Erkennt Händler, schlägt Kategorien vor, lernt dazu und findet Regelmäßiges.
//
// Reihenfolge, wenn eine Buchung eingeordnet wird:
//   1. Von Hand bestätigt      -> bleibt immer so
//   2. Gelernte Regel          -> einmal bestätigt, gilt für alle Buchungen des Händlers
//   3. Bekannte Marke / Wort   -> Vorschlag ("REWE -> Lebensmittel")
//   4. Ähnlich wie Bestätigtes -> Vorschlag
//   5. Kommt regelmäßig        -> Vorschlag Abo / Fixkosten
//   6. sonst                   -> offen, die App fragt nach
import { EINNAHMEN, FUELLWOERTER, MARKEN, WOERTER } from "./marken.ts";

export type Umsatz = {
  id: number; datum: string; cent: number; gegenpartei: string; text: string; gegen_iban: string; konto: string;
  quelle: string; haendler: string; schluessel: string; kategorie_id: number | null; status: string; grund: string;
};
export type Kategorie = { id: number; name: string; gruppe: string };
export type Regel = { schluessel: string; cent: number; kategorie_id: number };
export type Rhythmus = { schluessel: string; cent: number; monate: number };
export type Daten = { umsaetze: Umsatz[]; kategorien: Kategorie[]; regeln: Regel[]; rhythmus: Rhythmus[] };

const UMLAUTE: Record<string, string> = { "ä": "ae", "ö": "oe", "ü": "ue", "ß": "ss", "é": "e", "è": "e" };
export const normal = (t: string) =>
  (t || "").toLowerCase().replace(/[äöüßéè]/g, (z) => UMLAUTE[z]).replace(/[^a-z0-9]+/g, " ").trim();

function suche<T extends unknown[]>(liste: T[], text: string): T | undefined {
  const t = ` ${normal(text)} `;
  return liste.find((e) => (e[e.length - 1] as string[]).some((w) => t.includes(" " + w)));
}
const LANGE_MARKEN = MARKEN.map(([k, n, w]) => [k, n, w.filter((x) => x.length >= 6)] as [string, string, string[]]);
const MARKE_NACH_SCHLUESSEL = new Map(MARKEN.map((m) => [normal(m[1]), m]));

function paypalHaendler(gegenpartei: string, text: string): string | null {
  if (!normal(gegenpartei + " " + text.slice(0, 40)).includes("paypal")) return null;
  let m = /Einkauf\s*bei\s+(.+)/i.exec(text) || /PP\.\d+\.PP[^\p{L}\p{N}_]+(.+)/iu.exec(text);
  if (!m) {
    // Bezahlt im Laden: der Händler steht hinter PayPals Firmennamen und einer Nummer
    const rest = text.replace(/^\W*PayPal\W*(?:\(?Europe\)?)?\W*(?:S\W*[aà]\W*r\W*l\W*)?(?:et\s*Cie\W*)?(?:S\W*C\W*A\b\W*)?(?:\d+\b\W*)*(?:PP\W*\d+\W*PP\W*)?/i, "");
    m = /^((?:\p{L}[^\s\d]*\s*){1,4})/u.exec(rest);
    if (!m || /^(?:PP\b|AWV|Lastschrift|Mandat|Kundenref|EREF|Abbuchung|Zahlung)/i.test(rest)) return null;
  }
  const name = m[1].split(/\s*(?:,|\||\/|\bEREF\b|\bKUNDENREF|\bMANDATSREF|\bAWV)/i)[0].replace(/^[ .]+|[ .]+$/g, "");
  return !name || normal(name).startsWith("ihr einkauf") ? null : name;
}

/** [Anzeigename, Schlüssel]. Der Schlüssel ist für alle Filialen und Schreibweisen gleich. */
export function haendler(gegenpartei: string, text: string): [string, string] {
  const quelle = paypalHaendler(gegenpartei, text) || gegenpartei.trim();
  // Amazon bucht Prime unter demselben Namen ab wie Einkäufe, erst der Text verrät es.
  if (suche([[["amazon", "amzn"]]], quelle) && suche([[["prime", "amzn prime", "amazon prime"]]], text)) return ["Amazon Prime", "amazon prime"];
  let marke;
  if (quelle) marke = suche(MARKEN, quelle);
  else if (normal(text).startsWith("paypal")) marke = suche(MARKEN, "paypal"); // sonst zählt jedes Wort im langen Firmennamen
  // Manche Banken liefern nur einen langen Text. Der Händler steht vorne, weiter hinten zählen nur eindeutige Namen.
  else marke = suche(MARKEN, text.slice(0, 50)) || suche(LANGE_MARKEN, text);
  if (marke) return [marke[1], normal(marke[1])];

  const worte: string[] = [];
  for (const wort of (quelle || text).split(/[\s*/|,;]+/)) {
    const n = normal(wort);
    if (!n || FUELLWOERTER.has(n) || /\d{3,}/.test(n)) {
      if (worte.length && !quelle) break;
      continue;
    }
    worte.push(wort.replace(/^[.:\-+]+|[.:\-+]+$/g, ""));
    if (worte.length === 4) break;
  }
  let name = worte.join(" ") || quelle || text.slice(0, 30) || "Unbekannt";
  const gross = name.toUpperCase(), klein = name.toLowerCase();
  if (gross !== klein && (name === gross || name === klein)) {
    name = name.split(/\s+/).map((w) => w.length > 3 ? w[0].toUpperCase() + w.slice(1).toLowerCase() : w).join(" ");
  }
  return [name, normal(name) || "unbekannt"];
}

function vorschlag(u: Umsatz, schluessel: string): [string, string] | null {
  if (u.cent > 0) {
    const t = suche(EINNAHMEN, u.text + " " + u.gegenpartei);
    if (t) return [t[0], "Text klingt nach Einnahme"];
  }
  const marke = MARKE_NACH_SCHLUESSEL.get(schluessel);
  if (marke) return [marke[0], `${marke[1]} erkannt`];
  const t = suche(WOERTER, u.haendler) || suche(WOERTER, u.text);
  return t ? [t[0], "Passendes Wort im Text"] : null;
}

/** Lernt aus Bestätigtem: Welches Wort im Händlernamen gehört immer zu welcher Kategorie? */
function wortWissen(d: Daten): Map<string, number> {
  const stimmen = new Map<string, Map<number, Set<string>>>();
  const alle = [...d.regeln.filter((r) => !r.cent), ...d.umsaetze.filter((u) => u.status === "bestaetigt" && u.kategorie_id)];
  for (const r of alle) {
    for (const w of r.schluessel.split(" ")) {
      if (w.length <= 3) continue;
      const k = stimmen.get(w) || stimmen.set(w, new Map()).get(w)!;
      (k.get(r.kategorie_id!) || k.set(r.kategorie_id!, new Set()).get(r.kategorie_id!)!).add(r.schluessel);
    }
  }
  // Mindestens zwei verschiedene Händler und keine Gegenstimme
  const wissen = new Map<string, number>();
  for (const [w, k] of stimmen) if (k.size === 1) { const [[id, haendler]] = [...k]; if (haendler.size >= 2) wissen.set(w, id); }
  return wissen;
}

/** Betragsregeln dulden 3 %, damit Cent-Schwankungen (Währung) nicht stören. */
const regelPasst = (regel: number, cent: number) => Math.abs(Math.abs(cent) - regel) <= Math.max(1, regel * 0.03);

/** Ordnet alles neu ein, was nicht von Hand bestätigt ist. Ändert d und gibt die geänderten Buchungen zurück. */
export function neuEinordnen(d: Daten, eigeneIbans: string[], heute: string): Umsatz[] {
  const kats = new Map(d.kategorien.map((k) => [k.name, k.id])), gruppe = new Map(d.kategorien.map((k) => [k.id, k.gruppe]));
  const kat = (n: string) => kats.get(n) ?? null;
  const vorher = new Map(d.umsaetze.map((u) => [u.id, [u.haendler, u.schluessel, u.kategorie_id, u.status, u.grund].join("\u0000")]));
  const regeln = new Map<string, Regel[]>();
  for (const r of [...d.regeln].sort((a, b) => b.cent - a.cent)) regeln.set(r.schluessel, [...(regeln.get(r.schluessel) || []), r]);
  const wissen = wortWissen(d), ibans = new Set(eigeneIbans.filter(Boolean).map((i) => i.replace(/ /g, "")));

  for (const u of d.umsaetze) {
    const [name, ohnePlus] = haendler(u.gegenpartei, u.text);
    u.haendler = name;
    u.schluessel = (u.cent > 0 ? "+" : "") + ohnePlus; // Geld bekommen wird getrennt gelernt
    if (u.status === "bestaetigt") continue;
    let id: number | null = null, status = "offen", grund = "";
    const regel = regeln.get(u.schluessel)?.find((r) => !r.cent || regelPasst(r.cent, u.cent));
    const fund = vorschlag(u, ohnePlus);
    if (regel) [id, status, grund] = [regel.kategorie_id, "gelernt", "Von dir gelernt"];
    else if (u.gegen_iban && ibans.has(u.gegen_iban.replace(/ /g, ""))) [id, status, grund] = [kat("Eigene Umbuchung"), "vorschlag", "Dein eigenes Konto"];
    else if (u.cent > 0) {
      // Erstattung? Dann dieselbe Kategorie wie der Einkauf, sie wird gegengerechnet.
      const kauf = regeln.get(ohnePlus)?.find((r) => !r.cent && gruppe.get(r.kategorie_id) !== "einnahme");
      const einnahme = !!fund && ["einnahme", "neutral"].includes(gruppe.get(kat(fund[0])!) || "");
      if (kauf && !einnahme) [id, status, grund] = [kauf.kategorie_id, "gelernt", "Erstattung"];
      else if (fund && (einnahme || fund[1].endsWith("erkannt"))) [id, status, grund] = [kat(fund[0]), "vorschlag", einnahme ? fund[1] : "Erstattung"];
      else [id, status, grund] = [kat("Sonstige Einnahmen"), "vorschlag", "Geldeingang"];
    } else if (fund) [id, status, grund] = [kat(fund[0]), "vorschlag", fund[1]];
    else {
      const w = ohnePlus.split(" ").find((x) => wissen.has(x));
      if (w) [id, status, grund] = [wissen.get(w)!, "vorschlag", `Ähnlich wie andere mit „${w}“`];
    }
    if (id === null) [status, grund] = ["offen", ""];
    [u.kategorie_id, u.status, u.grund] = [id, status, grund];
  }
  // Offenes, das regelmäßig kommt, bekommt einen Abo-/Fixkosten-Vorschlag
  const nachId = new Map(d.umsaetze.map((u) => [u.id, u]));
  for (const s of regelmaessige(d, heute)) {
    if (!s.monate || s.status !== "offen") continue;
    const ziel = kat(s.cent < 6000 ? "Sonstige Abos" : "Sonstige Fixkosten");
    for (const i of s.ids) {
      const u = nachId.get(i)!;
      if (ziel && u.status === "offen") [u.kategorie_id, u.status, u.grund] = [ziel, "vorschlag", `Kommt ${s.rhythmus}`];
    }
  }
  return d.umsaetze.filter((u) => vorher.get(u.id) !== [u.haendler, u.schluessel, u.kategorie_id, u.status, u.grund].join("\u0000"));
}

const RHYTHMEN: [number, string, number, number, number][] = [[1, "monatlich", 26, 35, 3], [3, "vierteljährlich", 84, 98, 3],
  [6, "halbjährlich", 172, 193, 2], [12, "jährlich", 350, 380, 2]];
const tage = (a: string, b: string) => Math.round((Date.parse(b) - Date.parse(a)) / 864e5);

/** Monate zwischen den Zahlungen, oder null, wenn kein klares Muster da ist. */
function rhythmusFinden(liste: Umsatz[], streuung: number): number | null {
  if (liste.length < 2) return null;
  const abst = liste.slice(1).map((u, i) => tage(liste[i].datum, u.datum));
  const b = liste.map((u) => -u.cent).sort((x, y) => x - y), h = b.length >> 1;
  const mitte = b.length % 2 ? b[h] : (b[h - 1] + b[h]) / 2;
  if (b.some((x) => Math.abs(x - mitte) > mitte * streuung)) return null;
  for (const [monate, , von, bis, mindestens] of RHYTHMEN) {
    if (liste.length >= mindestens && Math.min(...abst) >= von * 0.75 && abst.filter((t) => von <= t && t <= bis).length >= 0.7 * abst.length) return monate;
  }
  return null;
}

function monateSpaeter(tag: string, monate: number): string {
  const [j, m, t] = tag.split("-").map(Number), n = j * 12 + m - 1 + monate;
  const letzter = new Date(Date.UTC(Math.floor(n / 12), n % 12 + 1, 0)).getUTCDate();
  return new Date(Date.UTC(Math.floor(n / 12), n % 12, Math.min(t, letzter))).toISOString().slice(0, 10);
}

/** Findet Abos und Fixkosten. Erst der ganze Händler, sonst gleiche Beträge innerhalb eines Händlers. */
export function regelmaessige(d: Daten, heute: string) {
  const wahl = new Map(d.rhythmus.map((r) => [r.schluessel + "\u0000" + r.cent, r.monate]));
  const kats = new Map(d.kategorien.map((k) => [k.id, k]));
  const gruppeVon = (u: Umsatz) => kats.get(u.kategorie_id!)?.gruppe ?? "";
  const nachTag = (a: Umsatz, b: Umsatz) => a.datum < b.datum ? -1 : a.datum > b.datum ? 1 : a.id - b.id;
  const gruppen = new Map<string, Umsatz[]>();
  let neuester = "";
  for (const u of [...d.umsaetze].sort(nachTag)) {
    if (u.datum > neuester) neuester = u.datum;
    if (u.cent < 0) (gruppen.get(u.schluessel) || gruppen.set(u.schluessel, []).get(u.schluessel)!).push(u);
  }
  const stand = neuester < heute ? neuester : heute; // Ohne frischen Abruf soll nichts als "beendet" gelten
  const ergebnis: ReturnType<typeof eintrag>[] = [];

  function eintrag(schluessel: string, centRegel: number, liste: Umsatz[], erkannt: number | null) {
    const letzte = liste[liste.length - 1], monate = wahl.get(schluessel + "\u0000" + centRegel) ?? erkannt, abstand = (monate || 1) * 30.5;
    const vorher = [...liste].reverse().find((u) => u.cent !== letzte.cent);
    return {
      schluessel, cent_regel: centRegel, haendler: letzte.haendler, cent: -letzte.cent, monate,
      rhythmus: RHYTHMEN.find((r) => r[0] === monate)?.[1] ?? "unklar", pro_monat: monate ? Math.round(-letzte.cent / monate) : null,
      vorher: vorher ? -vorher.cent : null, anzahl: liste.length, zuletzt: letzte.datum,
      naechste: monate ? monateSpaeter(letzte.datum, monate) : null, aktiv: tage(letzte.datum, stand) <= abstand * 1.5,
      kategorie_id: letzte.kategorie_id, kategorie: kats.get(letzte.kategorie_id!)?.name ?? null,
      gruppe: gruppeVon(letzte) || null, status: letzte.status, ids: liste.map((u) => u.id),
    };
  }

  for (const [schluessel, liste] of gruppen) {
    if (wahl.get(schluessel + "\u00000") === 0) continue;
    const vertrag = liste.filter((u) => ["fix", "abo"].includes(gruppeVon(u)));
    const rest = liste.filter((u) => !["fix", "abo", "essen", "neutral"].includes(gruppeVon(u)) && kats.get(u.kategorie_id!)?.name !== "Bargeld");
    if (vertrag.length + rest.length === liste.length) {
      const m = rhythmusFinden(liste, 0.3);
      if (m) { ergebnis.push(eintrag(schluessel, 0, liste, m)); continue; }
    }
    // nach Betrag bündeln
    const buendel: Umsatz[][] = [];
    for (const u of [...vertrag, ...rest].sort((a, b) => b.cent - a.cent)) {
      const b = buendel[buendel.length - 1];
      if (b && regelPasst(-b[0].cent, u.cent)) b.push(u); else buendel.push([u]);
    }
    const gefunden = new Set<number>();
    for (const b of buendel) {
      b.sort(nachTag);
      const m = rhythmusFinden(b, 0.05);
      // Nur gleiche Beträge zu haben reicht nicht: zwei zufällige Käufe im Jahr sind kein Abo
      if (!m || (b.length < 3 && !["fix", "abo"].includes(gruppeVon(b[0])))) continue;
      const cent = -b[b.length - 1].cent;
      const gemerkt = d.rhythmus.find((r) => r.schluessel === schluessel && r.cent && regelPasst(r.cent, cent))?.cent ?? cent;
      b.forEach((u) => gefunden.add(u.id));
      if (wahl.get(schluessel + "\u0000" + gemerkt) !== 0) ergebnis.push(eintrag(schluessel, gemerkt, b, m));
    }
    const offen = vertrag.filter((u) => !gefunden.has(u.id));
    if (offen.length) ergebnis.push(eintrag(schluessel, 0, offen, null)); // Rhythmus noch nicht sichtbar: nachfragen
  }
  return ergebnis.sort((a, b) => (b.pro_monat || 0) - (a.pro_monat || 0));
}
