import assert from "node:assert/strict";
import { createVerify, generateKeyPairSync } from "node:crypto";
import { test } from "node:test";
import { angemeldet, anmeldung, codeHash } from "../supabase/functions/mein-geld/anmeldung.ts";
import { umwandeln } from "../supabase/functions/mein-geld/bank.ts";
import { csvLesen } from "../supabase/functions/mein-geld/csv.ts";
import { ANNA, BEN, neu } from "./hilfe.ts";

const monatlich = (cent: number, wer: string, n = 6): any[] => Array.from({ length: n }, (_, i) => [`2026-0${i + 1}-05`, -cent, wer]);

test("schlägt Kategorien vor", async () => {
  const a = await neu(), faelle: [string, string, string | null][] = [["REWE Markt GmbH", "", "Lebensmittel"], ["", "REWE SAGT DANKE 4711 Koeln", "Lebensmittel"],
    ["PayPal Europe S.a.r.l.", "PP.1.PP . Spotify, Ihr Einkauf bei Spotify", "Streaming & Musik"], ["AMAZON EU S.A.R.L.", "Amazon Prime", "Streaming & Musik"], ["AMAZON EU S.A.R.L.", "302-1 AMZN", "Amazon"],
    ["", "PayPal (Europe) S.a.r.l. et Cie, S.C.A. 1034 AWV-Meldepflicht", "Online-Shopping"], ["", "PayPal Europe S.a.r.l. et Cie S.C.A 1049999999999/. REWE SAGT DANKE, Ihr Einkauf", "Lebensmittel"],
    ["Anna Schmidt", "Miete WG", "Miete & Wohnen"], ["Europcar Mietwagen", "", null], ["Lisa Müller", "Danke", null]];
  await a.laden(faelle.map(([n, t], i) => ["2026-01-01", -100 - i, n, t]));
  assert.deepEqual((await a.zeilen()).map((z: any) => z.kategorie), faelle.map((f) => f[2]));
});

test("lernt Händler, wendet es auf Neues an und kann vergessen", async () => {
  const a = await neu();
  await a.laden([["2026-01-01", -900, "Studio Regenbogen"]]);
  await a.ruf("POST", "fragen", { schluessel: "studio regenbogen", alt: null, kategorie_id: await a.kat("Fun-Projekte") });
  await a.laden([["2026-02-01", -1200, "STUDIO REGENBOGEN GmbH 12345"]]);
  assert.deepEqual((await a.zeilen()).map((z: any) => [z.kategorie, z.status]), [["Fun-Projekte", "gelernt"], ["Fun-Projekte", "gelernt"]]);
  await a.ruf("POST", "regeln/loeschen", { schluessel: "studio regenbogen", cent: 0 });
  assert.equal((await a.zeilen())[0].status, "offen");
});

test("dreimal gleich entschieden wird zur Regel", async () => {
  const a = await neu(), k = await a.kat("Technik");
  await a.laden([1, 9, 20, 23, 28].map((t) => [`2026-01-${String(t).padStart(2, "0")}`, -500 - t * 40, "Xenon Laden"]));
  const ids = (await a.zeilen()).map((z: any) => z.id);
  await a.ruf("POST", "umsatz", { id: ids[0], kategorie_id: k });
  assert.equal((await a.zeilen()).filter((z: any) => z.kategorie === "Technik").length, 1);
  await a.ruf("POST", "umsatz", { id: ids[1], kategorie_id: k });
  await a.ruf("POST", "umsatz", { id: ids[2], kategorie_id: k });
  assert.equal((await a.zeilen()).filter((z: any) => z.kategorie === "Technik").length, 5);
});

test("Personen, Erstattung und Gehalt", async () => {
  const a = await neu();
  await a.laden([["2026-01-01", -900, "Mara Test", "Kino"], ["2026-01-02", -30000, "Mara Test", "Miete Januar"], ["2026-01-01", -5000, "Amazon EU"], ["2026-01-05", 2000, "Amazon EU", "Erstattung"], ["2026-01-31", 90000, "REWE Markt", "Lohn Januar"]]);
  await a.ruf("POST", "fragen/alle", {});
  assert.deepEqual((await a.zeilen()).map((z: any) => z.kategorie), ["Kino, Konzert & Ausgehen", "Miete & Wohnen", "Amazon", "Amazon", "Gehalt & Ausbildung"]);
  const d = await a.ruf("GET", "uebersicht?zeitraum=2026-01");
  assert.deepEqual([d.einnahmen, d.ausgaben, d.gruppen.amazon], [90000, 33900, 3000]);
});

test("Abos und Fixkosten", async () => {
  const a = await neu();
  await a.laden([...monatlich(1250, "Nordlicht Verlag"), ...monatlich(2000, "REWE"), ...monatlich(799, "KLARNA"), ["2026-01-11", -3111, "KLARNA"], ["2026-01-25", -7020, "KLARNA"], ["2026-03-14", -1599, "KLARNA"],
    ["2024-03-01", -12000, "HUK-COBURG"], ["2025-03-01", -12000, "HUK-COBURG"], ["2026-03-02", -12600, "HUK-COBURG"], ["2026-05-01", -9900, "Allianz Versicherung"]]);
  let s = await a.serien();
  assert.deepEqual([...s.keys()].sort(), ["Allianz 9900", "HUK-Coburg 12600", "Klarna 799", "Nordlicht Verlag 1250"]);
  assert.deepEqual([s.get("HUK-Coburg 12600").pro_monat, s.get("HUK-Coburg 12600").vorher, s.get("Nordlicht Verlag 1250").naechste, s.get("Allianz 9900").monate], [1050, 12000, "2026-07-05", null]);
  await a.ruf("POST", "regelmaessig", { schluessel: "klarna", cent_regel: 799, monate: 1, kategorie_id: await a.kat("Sonstige Abos") });
  await a.ruf("POST", "regelmaessig", { schluessel: "allianz", cent_regel: 0, monate: 3 });
  await a.ruf("POST", "regelmaessig", { schluessel: "nordlicht verlag", cent_regel: 0, monate: 0 });
  s = await a.serien();
  assert.equal(s.get("Allianz 9900").pro_monat, 3300);
  assert.ok(!s.has("Nordlicht Verlag 1250"));
  assert.equal((await a.zeilen()).filter((z: any) => z.haendler === "Klarna" && z.kategorie === "Sonstige Abos").length, 6);
});

test("CSV-Formate", () => {
  const u16 = (t: string) => new Uint8Array([0xff, 0xfe, ...Buffer.from(t, "utf16le")]), u8 = (t: string) => new TextEncoder().encode(t);
  for (const f of [
    u8('"Konto";"x"\n\n"Buchungsdatum";"Wertstellung";"Status";"Zahlungspflichtige*r";"Zahlungsempfänger*in";"Verwendungszweck";"Umsatztyp";"IBAN";"Betrag (€)"\n"02.01.26";"02.01.26";"Gebucht";"Ich";"REWE";"Einkauf";"Ausgang";"DE1";"-1.234,56"\n"03.01.26";"";"Vorgemerkt";"Ich";"X";"";"";"";"-1"\n'),
    u8("Booking Date,Value Date,Partner Name,Partner Iban,Type,Payment Reference,Account Name,Amount (EUR)\r\n2026-01-02,2026-01-02,REWE,DE1,x,Einkauf,Main,-1234.56\r\n"),
    new Uint8Array(Buffer.from("Buchungstag;Valutadatum;Buchungstext;Verwendungszweck;Beguenstigter/Zahlungspflichtiger;Kontonummer/IBAN;Betrag;W\xe4hrung\n02.01.26;02.01.26;LS;Einkauf;REWE;DE1;-1234,56;EUR\n", "latin1")),
    u16("Buchungstag;Empfänger;Verwendungszweck;Soll;Haben\n02.01.2026;REWE;Einkauf;1.234,56;\n")]) {
    const r = csvLesen(f);
    assert.deepEqual([r.unlesbar, ...r.buchungen.map((b) => [b.datum, b.cent, b.gegenpartei, b.text])], [0, ["2026-01-02", -123456, "REWE", "Einkauf"]]);
  }
  assert.throws(() => csvLesen(u8("a;b\n1;2\n")), /Spalten/);
  assert.equal(csvLesen(u8("Datum;Betrag\n31.02.2026;-1\n01.02.2026;-1\n")).unlesbar, 1);
});

test("nichts doppelt, aber zwei gleiche Käufe bleiben; Export ist entschärft", async () => {
  const a = await neu(), k: any = ["2026-01-01", -350, "Cafe X", '=1+1'];
  assert.deepEqual([(await a.laden([k, k])).neu, (await a.laden([k, k])).neu, (await a.zeilen()).length], [2, 0, 2]);
  assert.match((await a.ruf("GET", "export?zeitraum=2026-01")).csv, /01\.01\.2026;-3,50;Cafe X;Restaurant & Café;Essen;'=1\+1/);
});

test("niemand sieht oder ändert Daten anderer", async () => {
  const a = await neu();
  await a.laden([["2026-01-01", -900, "Geheimer Laden"]], ANNA);
  const [z] = await a.zeilen(ANNA), katBen = await a.kat("Technik", BEN), katAnna = await a.kat("Technik", ANNA);
  assert.equal((await a.zeilen(BEN)).length, 0);
  for (const p of ["fragen", "regeln", "regelmaessig"]) assert.deepEqual(await a.ruf("GET", p, undefined, BEN), []);
  await assert.rejects(a.ruf("POST", "umsatz", { id: z.id, kategorie_id: katBen }, BEN), /gibt es nicht mehr/);
  await assert.rejects(a.ruf("POST", "umsatz", { id: z.id, kategorie_id: katAnna }, BEN), /Kategorie gibt es nicht/);
  await a.ruf("POST", "konto/loeschen", { sicher: "LÖSCHEN" }, BEN);
  assert.equal((await a.zeilen(ANNA)).length, 1);
  // Auch wer direkt an die Datenbank kommt, darf mit den API-Rollen nichts
  for (const rolle of ["anon", "authenticated"]) await assert.rejects(a.db.tx(async (t: any) => { await t.query("set local role " + rolle); await t.query("select * from mein_geld.umsaetze"); }), /permission denied/);
});

test("Bank: Schlüssel, Freigabe, Abruf, Löschen", async () => {
  const a = await neu(), { privateKey, publicKey } = generateKeyPairSync("rsa", { modulusLength: 2048 }), pem = privateKey.export({ type: "pkcs8", format: "pem" }) as string;
  const f = (name: string, inhalt: string) => { const d = new FormData(); d.append("datei", new File([inhalt], name)); return d; }, id = "12345678-1234-1234-1234-123456789abc";
  await assert.rejects(a.ruf("POST", "bank/schluessel", f(id + " (1).pem", pem)), /Dateiname/);
  await assert.rejects(a.ruf("POST", "bank/schluessel", f(id + ".pem", "quatsch")), /gültige/);
  await a.ruf("POST", "bank/schluessel", f(id + ".pem", pem)); await a.ruf("POST", "bank/schluessel", f(id + ".pem", pem));
  assert.equal((await a.db.query("select * from vault.secrets")).length, 1);

  let state = ""; const aufrufe: string[] = [];
  const t = (n: string) => ({ status: "BOOK", booking_date: "2026-01-02", credit_debit_indicator: "DBIT", creditor: { name: n }, transaction_amount: { amount: "19.99" } });
  const holen = async (url: string, o: any) => {
    const [k, p, s] = o.headers.Authorization.slice(7).split(".");
    assert.ok(createVerify("RSA-SHA256").update(k + "." + p).verify(publicKey, s, "base64url"));
    aufrufe.push(url);
    if (url.includes("/aspsps")) return Response.json({ aspsps: [{ name: "Testbank", maximum_consent_validity: 86400 * 90 }] });
    if (url.endsWith("/auth")) { state = JSON.parse(o.body).state; return Response.json({ url: "https://bank/" }); }
    if (url.endsWith("/sessions")) return Response.json({ session_id: "s", accounts: [{ uid: "u", account_id: { iban: "DE001234" }, name: "Giro" }], access: { valid_until: "2099-01-01T00:00:00Z" } });
    if (url.includes("date_from=202") && aufrufe.filter((x) => x.includes("/transactions")).length === 1) return new Response("lang", { status: 422 });
    return Response.json(url.includes("continuation_key") ? { transactions: [t("ALDI")] } : { transactions: [t("REWE"), { ...t("X"), status: "PDNG" }], continuation_key: "w" });
  };
  assert.deepEqual(await a.ruf("GET", "bank/banken", undefined, ANNA, holen), ["Testbank"]);
  await a.ruf("POST", "bank/verbinden", { bank: "Testbank" }, ANNA, holen);
  await assert.rejects(a.ruf("POST", "bank/abschliessen", { code: "c", state: "falsch" }, ANNA, holen), /gehört nicht/);
  await a.ruf("POST", "bank/abschliessen", { code: "c", state }, ANNA, holen);
  assert.equal((await a.ruf("POST", "bank/abrufen", {}, ANNA, holen)).neu, 2);
  assert.equal((await a.ruf("POST", "bank/abrufen", {}, ANNA, holen)).neu, 0);
  // Von selbst nur alle paar Stunden, sonst sperrt die Bank
  const abrufe = () => aufrufe.filter((x) => x.includes("/transactions")).length, vorher = abrufe(), alt = (std: number) => a.db.query("update mein_geld.bankzugang set sitzung = sitzung || jsonb_build_object('abruf', now() - $1::text::interval)", [std + " hours"]);
  assert.equal((await a.ruf("GET", "stand")).bank.faellig, false);
  assert.equal((await a.ruf("POST", "bank/abrufen", { auto: true }, ANNA, holen)).neu, 0); assert.equal(abrufe(), vorher);
  await alt(7); assert.equal((await a.ruf("GET", "stand")).bank.faellig, true);
  await a.ruf("POST", "bank/abrufen", { auto: true }, ANNA, holen); assert.ok(abrufe() > vorher);
  assert.equal((await a.ruf("GET", "stand")).bank.faellig, false);
  assert.equal((await a.ruf("POST", "bank/abrufen", { auto: true }, BEN, holen)).neu, 0);
  const st = await a.ruf("GET", "stand");
  assert.deepEqual([st.bank.bank, st.bank.konten], ["Testbank", ["Giro …1234"]]);
  assert.ok(!JSON.stringify(st).includes("PRIVATE") && !JSON.stringify(st).includes("DE001234"));
  await assert.rejects(a.ruf("POST", "bank/abrufen", {}, BEN, holen), /Schlüsseldatei/);
  await a.ruf("POST", "konto/loeschen", { sicher: "LÖSCHEN" });
  assert.equal((await a.db.query("select * from vault.secrets")).length, 0);
  assert.equal(umwandeln({ ...t("X"), status: "PDNG" }, { kennung: "k" }), null);
});

test("Anmeldung: Einmal-Code, Zulassung, neues Passwort", async () => {
  const a = await neu(), konten = new Map<string, { id: string; password: string }>();
  const holen: any = async (url: string, o: any) => {
    const u = new URL(url), d = o.body && JSON.parse(o.body), admin = o.headers.Authorization === "Bearer ADMIN", fehl = (c: string, s = 400) => Response.json({ error_code: c }, { status: s });
    if (u.pathname.includes("/admin/")) {
      assert.ok(admin);
      if (o.method === "PUT") { [...konten.values()].find((k) => url.endsWith(k.id))!.password = d.password; return Response.json({}); }
      if (konten.has(d.email)) return fehl("email_exists", 422);
      konten.set(d.email, { id: ANNA, password: d.password }); return Response.json({ id: ANNA });
    }
    assert.ok(!admin);
    if (u.pathname.endsWith("/token")) { const k = konten.get(d.email); return k?.password === d.password ? Response.json({ access_token: k!.id, refresh_token: "r", expires_in: 1, user: { id: k!.id } }) : fehl("invalid_credentials"); }
    const id = o.headers.Authorization.slice(7);
    return id.startsWith("0000") ? Response.json({ id }) : fehl("bad_jwt", 401);
  };
  const env = { db: a.db, url: "https://s", anon: "ANON", admin: "ADMIN", holen }, los = (w: string, e: any, k: string | null = null) => anmeldung(env, w, e, k) as Promise<any>;
  const code = (c: string, bis: string, id: string | null = null) => a.db.query("insert into mein_geld.einladungen values ($1, now() + $2::text::interval, $3)", [codeHash(c), bis, id]);
  const p = "ein langes passwort", email = "Anna@example.org";
  await code("ABCD-1234", "1 day"); await code("ALT", "-1 day");
  for (const c of ["", "ALT", "FALSCH"]) await assert.rejects(los("einrichten", { code: c, email, password: p }), /Code/);
  await assert.rejects(los("einrichten", { code: "ABCD-1234", email, password: "kurz" }), /12 Zeichen/);
  konten.set("anna@example.org", { id: BEN, password: "x" }); // Fehlschlag verbraucht den Code nicht
  await assert.rejects(los("einrichten", { code: "ABCD-1234", email, password: p }), /schon ein Konto/);
  await assert.rejects(los("anmelden", { email: "anna@example.org", password: "x" }), /stimmt nicht/); // richtiges Passwort, aber nicht zugelassen
  await assert.rejects(angemeldet(env, "Bearer " + BEN), /nicht freigeschaltet/);
  konten.clear();
  await los("einrichten", { code: "abcd 1234", email, password: p });
  await assert.rejects(los("einrichten", { code: "ABCD-1234", email: "b@example.org", password: p }), /Code/);
  assert.equal((await los("anmelden", { email: "anna@example.org", password: p })).access_token, ANNA);
  assert.equal(await angemeldet(env, "Bearer " + ANNA), ANNA);
  for (const k of [null, "Bearer ", "Bearer quatsch", "Bearer ANON"]) await assert.rejects(angemeldet(env, k), (e: any) => e.status === 401);
  await assert.rejects(los("passwort", { password: p }), (e: any) => e.status === 401);
  await code("NEU", "1 day", ANNA);
  await los("einrichten", { code: "NEU", email, password: "noch ein langes" });
  assert.equal(konten.get("anna@example.org")!.password, "noch ein langes");
});
