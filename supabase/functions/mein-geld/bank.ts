// Bankabruf über Enable Banking. Kann nur lesen: Es werden ausschließlich Umsätze abgefragt.
import { createPrivateKey, createSign } from "node:crypto";
import { Buffer } from "node:buffer";
import { Fehler, type Buchung, type Db } from "./typen.ts";

const API = "https://api.enablebanking.com";
const HISTORIE_TAGE = 540;
const PAUSE_STUNDEN = 6; // viele Banken erlauben nur 4 Abrufe am Tag ohne Zutun des Kunden
type Konto = { uid: string; iban: string; kennung: string; name: string };
type Sitzung = { session_id: string; bank: string; konten: Konto[]; gueltig_bis: string; abruf?: string };
type Zugang = { app_id: string | null; pem: string | null; anfrage: { state: string; bank: string; gueltig_bis: string } | null; sitzung: Sitzung | null };

export async function zugangLaden(db: Db, user: string, mitSchluessel = false): Promise<Zugang> {
  const [z] = await db.query("select app_id, geheimnis_id, anfrage, sitzung from mein_geld.bankzugang where user_id = $1", [user]);
  if (!z) return { app_id: null, pem: null, anfrage: null, sitzung: null };
  const pem = mitSchluessel && z.geheimnis_id
    ? (await db.query("select decrypted_secret from vault.decrypted_secrets where id = $1", [z.geheimnis_id]))[0]?.decrypted_secret : null;
  return { app_id: z.app_id, pem, anfrage: z.anfrage, sitzung: z.sitzung };
}

export function zugangStatus(z: Zugang, jetzt = Date.now()) {
  const s = z.sitzung;
  return { schluessel: !!z.app_id, bank: s?.bank ?? null, konten: s?.konten.map((k) => k.name) ?? [],
    tage: s ? Math.max(0, Math.floor((Date.parse(s.gueltig_bis) - jetzt) / 864e5)) : null,
    abruf: s?.abruf ?? null, faellig: !!s && Date.parse(s.gueltig_bis) > jetzt && !(jetzt - Date.parse(s.abruf || "") < PAUSE_STUNDEN * 36e5) };
}

/** Merkt sich den Abruf. Von selbst höchstens alle paar Stunden, auch wenn zwei Geräte gleichzeitig offen sind. */
export async function abrufVormerken(db: Db, user: string, auto: boolean): Promise<boolean> {
  const r = await db.query(`update mein_geld.bankzugang set sitzung = sitzung || jsonb_build_object('abruf', now())
    where user_id = $1 and sitzung is not null and (not $2::text::boolean or sitzung->>'abruf' is null
      or (sitzung->>'abruf')::timestamptz <= now() - interval '${PAUSE_STUNDEN} hours') returning 1`, [user, String(auto)]);
  return r.length > 0;
}

export async function schluesselSpeichern(db: Db, user: string, dateiname: string, pem: string) {
  const id = /^([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})\.pem$/.exec(dateiname)?.[1];
  if (!id) throw new Fehler("Der Dateiname muss unverändert bleiben (lange Kennung und .pem am Ende). Auch ein angehängtes „(1)“ stört.");
  try { if (createPrivateKey(pem).asymmetricKeyType !== "rsa") throw 0; } catch { throw new Fehler("Das ist keine gültige Schlüsseldatei von Enable Banking."); }
  await db.query("delete from mein_geld.bankzugang where user_id = $1", [user]); // der alte Schlüssel verschwindet dabei aus dem Tresor
  const [{ geheimnis }] = await db.query("select vault.create_secret($1, $2) as geheimnis", [pem, `mein-geld-${user}-${crypto.randomUUID()}`]);
  await db.query("insert into mein_geld.bankzugang (user_id, app_id, geheimnis_id) values ($1, $2, $3)", [user, id, geheimnis]);
}

export function token(appId: string, pem: string, jetzt = Math.floor(Date.now() / 1000)): string {
  const teil = (o: unknown) => Buffer.from(JSON.stringify(o)).toString("base64url");
  const kopf = teil({ typ: "JWT", alg: "RS256", kid: appId }) + "." + teil({ iss: "enablebanking.com", aud: "api.enablebanking.com", iat: jetzt, exp: jetzt + 3600 });
  return kopf + "." + createSign("RSA-SHA256").update(kopf).sign(pem).toString("base64url");
}

export class Bank {
  private kopf: Record<string, string>;
  private holen: typeof fetch;
  constructor(z: Zugang, holen: typeof fetch = fetch) {
    if (!z.app_id || !z.pem) throw new Fehler("Es ist noch keine Schlüsseldatei hinterlegt.");
    this.kopf = { Authorization: "Bearer " + token(z.app_id, z.pem), "Content-Type": "application/json" };
    this.holen = holen;
  }
  private async anfrage(methode: string, pfad: string, body?: unknown): Promise<Response> {
    let r: Response;
    try { r = await this.holen(API + pfad, { method: methode, headers: this.kopf, body: body ? JSON.stringify(body) : undefined, signal: AbortSignal.timeout(60000) }); }
    catch { throw new Fehler("Enable Banking ist gerade nicht erreichbar. Bitte später noch einmal versuchen."); }
    if (r.status === 429) throw new Fehler("Die Bank lässt gerade keine weiteren Abrufe zu. Bitte später noch einmal versuchen.");
    return r;
  }
  // deno-lint-ignore no-explicit-any
  private async ok(r: Response): Promise<any> {
    if (!r.ok) throw new Fehler(`Enable Banking meldet Fehler ${r.status}: ${(await r.text()).slice(0, 300)}`);
    return r.json();
  }
  private async alleBanken() {
    return (await this.ok(await this.anfrage("GET", "/aspsps?country=DE"))).aspsps as { name: string; maximum_consent_validity?: number }[];
  }
  async banken() { return [...new Set((await this.alleBanken()).map((b) => b.name))].sort((a, b) => a.localeCompare(b, "de")); }

  async verbinden(db: Db, user: string, name: string, redirect: string): Promise<string> {
    const bank = (await this.alleBanken()).find((b) => b.name === name);
    if (!bank) throw new Fehler("Diese Bank steht nicht in der Liste.");
    const bis = new Date(Date.now() + Math.min(180 * 86400, bank.maximum_consent_validity || 90 * 86400) * 1000).toISOString();
    const state = crypto.randomUUID();
    const a = await this.ok(await this.anfrage("POST", "/auth", { access: { valid_until: bis }, aspsp: { name, country: "DE" }, state, redirect_url: redirect, psu_type: "personal" }));
    await db.query("update mein_geld.bankzugang set anfrage = $2::text::jsonb where user_id = $1", [user, JSON.stringify({ state, bank: name, gueltig_bis: bis })]);
    return a.url;
  }

  async abschliessen(db: Db, user: string, z: Zugang, code: string, state: string) {
    if (!z.anfrage || !state || state !== z.anfrage.state) throw new Fehler("Diese Antwort gehört nicht zur laufenden Freigabe. Bitte noch einmal neu starten.");
    if (!code) throw new Fehler("Die Bank hat die Freigabe abgelehnt oder sie wurde abgebrochen.");
    const s = await this.ok(await this.anfrage("POST", "/sessions", { code }));
    // deno-lint-ignore no-explicit-any
    const konten: Konto[] = (s.accounts || []).map((k: any) => {
      const iban = k.account_id?.iban || "";
      // uid wechselt bei jeder Freigabe, die Kennung nicht
      return { uid: k.uid, iban, kennung: iban || k.identification_hash || k.uid, name: (k.product || k.name || "Konto") + (iban ? " …" + iban.slice(-4) : "") };
    });
    if (!konten.length) throw new Fehler("Die Bank hat kein Konto freigegeben. Ist das Konto bei Enable Banking unter „Link accounts“ verknüpft?");
    const sitzung: Sitzung = { session_id: s.session_id, bank: z.anfrage.bank, konten, gueltig_bis: s.access?.valid_until || z.anfrage.gueltig_bis };
    await db.query("update mein_geld.bankzugang set anfrage = null, sitzung = $2::text::jsonb where user_id = $1", [user, JSON.stringify(sitzung)]);
  }

  private async umsaetze(uid: string, seit: string): Promise<Record<string, unknown>[]> {
    // Manche Banken lehnen lange Zeiträume ab, dann kürzer versuchen
    const kurz = vorTagen(89), fenster = [seit, ...(seit < kurz ? [kurz] : []), ""], alle: Record<string, unknown>[] = [];
    let weiter = "";
    for (let seite = 0; seite < 200;) {
      const q = new URLSearchParams();
      if (fenster[0]) q.set("date_from", fenster[0]);
      if (weiter) q.set("continuation_key", weiter);
      const r = await this.anfrage("GET", `/accounts/${encodeURIComponent(uid)}/transactions?${q}`);
      if (r.status === 401 || r.status === 403) throw new Fehler("Die Freigabe ist abgelaufen. Bitte die Bank neu verbinden.");
      if ((r.status === 400 || r.status === 422) && !weiter && fenster.length > 1) { fenster.shift(); continue; }
      const d = await this.ok(r);
      alle.push(...(d.transactions || []));
      weiter = d.continuation_key || "";
      if (!weiter) return alle;
      seite++;
    }
    throw new Fehler("Die Bank liefert zu viele Seiten. Bitte später noch einmal versuchen.");
  }

  async abrufen(z: Zugang, letzte: Map<string, string>): Promise<Buchung[]> {
    const s = z.sitzung;
    if (!s || Date.parse(s.gueltig_bis) < Date.now()) throw new Fehler("Die Bank ist noch nicht verbunden oder die Freigabe ist abgelaufen.");
    const buchungen: Buchung[] = [];
    for (const konto of s.konten) {
      const l = letzte.get(konto.kennung); // zwei Wochen Überlappung für Nachzügler
      const seit = l ? new Date(Date.parse(l) - 14 * 864e5).toISOString().slice(0, 10) : vorTagen(HISTORIE_TAGE);
      for (const t of await this.umsaetze(konto.uid, seit)) { const b = umwandeln(t, konto, s.bank); if (b) buchungen.push(b); }
    }
    return buchungen;
  }
}
const vorTagen = (n: number) => new Date(Date.now() - n * 864e5).toISOString().slice(0, 10);

// deno-lint-ignore no-explicit-any
export function umwandeln(t: any, konto: { kennung: string }, bank = ""): Buchung | null {
  if (t.status && t.status !== "BOOK") return null; // Vorgemerktes ändert sich noch und käme sonst doppelt
  const tag = t.booking_date || t.transaction_date || t.value_date;
  if (!tag) return null;
  const raus = t.credit_debit_indicator === "DBIT", seite = raus ? "creditor" : "debtor";
  const cent = Math.abs(Math.round(Number(t.transaction_amount.amount) * 100)), zweck = t.remittance_information || [];
  let text: string = Array.isArray(zweck) ? zweck.join(" ") : zweck;
  // Die HVB schiebt nach je 27 Zeichen ein Leerzeichen ein ("S abine")
  if (/hypovereinsbank|unicredit/i.test(bank)) text = [...text].filter((c, i) => !(c === " " && i >= 27 && (i - 27) % 28 === 0)).join("");
  return { datum: tag, cent: raus ? -cent : cent, gegenpartei: t[seite]?.name || "", gegen_iban: t[seite + "_account"]?.iban || "", text, konto: konto.kennung, quelle: "bank" };
}
