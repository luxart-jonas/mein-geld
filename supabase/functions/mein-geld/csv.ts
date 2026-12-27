// Liest Umsatz-CSVs der üblichen deutschen Banken. Spalten werden am Namen erkannt.
import { normal } from "./erkennung.ts";
import { Fehler, type Buchung } from "./typen.ts";

const NAMEN = {
  datum: ["buchungstag", "buchungsdatum", "belegdatum", "booking date", "buchung", "datum", "date", "wertstellung", "valuta"],
  betrag: ["betrag", "betrag eur", "amount eur", "umsatz in eur", "amount", "umsatz", "brutto"],
  soll: ["soll", "belastung"], haben: ["haben", "gutschrift"],
  name: ["beguenstigter zahlungspflichtiger", "name zahlungsbeteiligter", "auftraggeber empfaenger", "partner name",
    "empfaenger 1", "empfaenger", "payee", "name", "auftraggeber beguenstigter", "beguenstigter auftraggeber"],
  zahler: ["zahlungspflichtige r"], empf: ["zahlungsempfaenger in"],
  text: ["verwendungszweck", "text verwendungszweck", "payment reference", "buchungstext", "beschreibung", "vorgang", "description"],
  iban: ["iban", "kontonummer iban", "iban zahlungsbeteiligter", "partner iban"],
  status: ["status", "info"],
};
type Feld = keyof typeof NAMEN;

function dekodieren(roh: Uint8Array): string {
  if (roh[0] === 0xff && roh[1] === 0xfe) return new TextDecoder("utf-16le").decode(roh);
  if (roh[0] === 0xfe && roh[1] === 0xff) return new TextDecoder("utf-16be").decode(roh);
  try { return new TextDecoder("utf-8", { fatal: true }).decode(roh); } catch { return new TextDecoder("windows-1252").decode(roh); }
}

function zerlegen(inhalt: string, trenner: string): string[][] {
  const zeilen: string[][] = [];
  let zeile: string[] = [], feld = "", zitat = false;
  const ende = () => { zeile.push(feld); zeilen.push(zeile); zeile = []; feld = ""; };
  for (let i = 0; i < inhalt.length; i++) {
    const c = inhalt[i];
    if (zitat) {
      if (c !== '"') feld += c;
      else if (inhalt[i + 1] === '"') { feld += c; i++; } else zitat = false;
    } else if (c === '"' && !feld) zitat = true;
    else if (c === trenner) { zeile.push(feld); feld = ""; }
    else if (c === "\n") ende();
    else if (c !== "\r") feld += c;
  }
  if (feld || zeile.length) ende();
  return zeilen;
}

export function betrag(wert: string): number | null {
  let w = wert.trim().replace(/[^\d,.\-+SH]/g, "");
  const minus = w.includes("-") || w.endsWith("S");
  w = w.replace(/[^\d,.]/g, "");
  if (!/\d/.test(w)) return null;
  if (w.includes(",") && w.includes(".")) {
    const d = Math.max(w.lastIndexOf(","), w.lastIndexOf("."));
    w = w.slice(0, d).replace(/[,.]/g, "") + "." + w.slice(d + 1);
  } else if (w.includes(",")) w = w.replace(/,/g, ".");
  else if (/^\d{1,3}(\.\d{3})+$/.test(w)) w = w.replace(/\./g, "");
  const cent = Math.round(Number(w) * 100);
  return !Number.isSafeInteger(cent) || cent > 2e9 ? null : minus ? -cent : cent;
}

export function datum(wert: string): string | null {
  const w = wert.trim().slice(0, 10);
  let m = /^(\d{4})-(\d\d)-(\d\d)$/.exec(w), t;
  if (m) t = [m[1], m[2], m[3]];
  else if ((m = /^(\d{1,2})[./](\d{1,2})[./](\d{4}|\d\d)$/.exec(w))) t = [m[3].length === 2 ? "20" + m[3] : m[3], m[2].padStart(2, "0"), m[1].padStart(2, "0")];
  else return null;
  const iso = t.join("-"), d = new Date(iso + "T00:00:00Z");
  return !isNaN(+d) && d.toISOString().startsWith(iso) ? iso : null;
}

export function csvLesen(roh: Uint8Array, konto = "CSV"): { buchungen: Buchung[]; unlesbar: number } {
  const inhalt = dekodieren(roh);
  const spalte = (kopf: string[], f: Feld) => { const n = NAMEN[f].find((x) => kopf.includes(x)); return n === undefined ? -1 : kopf.indexOf(n); };
  let bester: { kopf: string[]; zeilen: string[][] } | null = null;
  for (const trenner of [";", ",", "\t"]) {
    const zeilen = zerlegen(inhalt, trenner);
    const i = zeilen.slice(0, 40).findIndex((z) => { const k = z.map(normal); return spalte(k, "datum") >= 0 && (spalte(k, "betrag") >= 0 || spalte(k, "soll") >= 0); });
    if (i >= 0 && (!bester || zeilen[i].length > bester.kopf.length)) bester = { kopf: zeilen[i].map(normal), zeilen: zeilen.slice(i + 1) };
  }
  if (!bester) throw new Fehler("In der Datei fehlen Spalten für Datum und Betrag. Bitte beim Online-Banking „Umsätze als CSV“ exportieren.");
  const s = Object.fromEntries(Object.keys(NAMEN).map((f) => [f, spalte(bester!.kopf, f as Feld)])) as Record<Feld, number>;

  const buchungen: Buchung[] = [];
  let unlesbar = 0;
  for (const z of bester.zeilen) {
    if (!z.some((f) => f.trim())) continue;
    const wert = (f: Feld) => (z[s[f]] ?? "").trim();
    if (/vorgemerkt|pending|offen/i.test(wert("status"))) continue; // kommt später als echte Buchung noch einmal
    let cent = betrag(wert("betrag") || wert("soll") || wert("haben"));
    const tag = datum(wert("datum"));
    if (cent === null || !tag) { unlesbar++; continue; }
    if (!wert("betrag")) cent = wert("soll") ? -Math.abs(cent) : Math.abs(cent);
    buchungen.push({ datum: tag, cent, gegenpartei: wert("name") || wert(cent < 0 ? "empf" : "zahler"), text: wert("text").replace(/\s+/g, " "),
      gegen_iban: wert("iban"), konto, quelle: "csv" });
  }
  if (!buchungen.length) throw new Fehler("In der Datei wurde keine einzige Buchung gefunden.");
  return { buchungen, unlesbar };
}
