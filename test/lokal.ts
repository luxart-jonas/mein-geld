// Zum Ausprobieren ohne Internet: node test/lokal.ts, dann http://localhost:8080 (E-Mail beliebig, Passwort mind. 12 Zeichen).
import { createServer } from "node:http";
import { readFileSync } from "node:fs";
import { extname } from "node:path";
import { neu, ANNA } from "./hilfe.ts";
import { bearbeiten } from "../supabase/functions/mein-geld/app.ts";
import { Fehler } from "../supabase/functions/mein-geld/typen.ts";
const a = await neu(), heute = new Date(), z: any[] = [];
let samen = 7; const zufall = (n: number) => (samen = (samen * 16807) % 2147483647) % n;
for (let m = 13; m >= 0; m--) {
  const tag = (t: number) => new Date(Date.UTC(heute.getFullYear(), heute.getMonth() - m, t)).toISOString().slice(0, 10);
  const dazu = (t: number, c: number, n: string, x = "") => { if (tag(t) <= heute.toISOString().slice(0, 10)) z.push([tag(t), c, n, x]); };
  dazu(1, 118000, "Musterfirma GmbH", "Ausbildungsverguetung"); dazu(1, -62000, "Hausverwaltung Sonnenhof", "Miete"); dazu(3, -4800, "Stadtwerke Musterstadt", "Abschlag Strom");
  dazu(12, m < 4 ? -1299 : -1099, "Spotify"); dazu(17, -899, "AMAZON PAYMENTS", "Amazon Prime"); dazu(9, -1250, "Nordlicht Verlag");
  for (const [n, von, k] of [["REWE Markt", 900, 6], ["LIDL", 700, 3], ["Cafe Mokka", 380, 4], ["Cinedom", 1100, 1], ["AMAZON EU", 900, 2], ["H&M", 1500, 1], ["Studio Regenbogen", 1200, 1], ["DB Vertrieb", 1290, 1]] as const)
    for (let i = 0; i < k; i++) dazu(1 + zufall(27), -(von + zufall(von * 3)), n);
}
await a.laden(z);
// Nachgestellte Bank: Freigabe mit http://localhost:8080/?code=c&state=<state aus der Datenbank, siehe /test-state>
let lieferung = 0;
const bank: any = async (url: string) => {
  if (url.includes("/aspsps")) return Response.json({ aspsps: [{ name: "Testbank" }, { name: "Sparkasse Musterstadt" }] });
  if (url.endsWith("/auth")) return Response.json({ url: "https://bank.invalid/" });
  if (url.endsWith("/sessions")) return Response.json({ session_id: "s", accounts: [{ uid: "u", account_id: { iban: "DE001234" }, name: "Giro" }] });
  const tag = heute.toISOString().slice(0, 10); lieferung++;
  return Response.json({ transactions: Array.from({ length: lieferung }, (_, i) => ({ status: "BOOK", booking_date: tag, credit_debit_indicator: "DBIT", creditor: { name: "ALDI" }, transaction_amount: { amount: String(10 + i) } })) });
};
const token = { access_token: "t", refresh_token: "r", expires_in: 3600 };
createServer(async (q, r) => {
  const u = new URL(q.url!, "http://localhost:8080"), teile: Buffer[] = [];
  for await (const t of q) teile.push(t as Buffer);
  const json = (d: unknown, s = 200) => r.writeHead(s, { "Content-Type": "application/json" }).end(JSON.stringify(d));
  if (u.pathname.startsWith("/server/login/")) {
    const d = JSON.parse(Buffer.concat(teile).toString() || "{}");
    return d.password === "falsch" ? json({ fehler: "E-Mail oder Passwort stimmt nicht." }, 400) : json(token);
  }
  if (u.pathname.startsWith("/server/")) {
    if (q.headers.authorization !== "Bearer t") return json({ fehler: "Bitte neu anmelden." }, 401);
    try {
      const req = new Request(u, { method: q.method, headers: { "content-type": q.headers["content-type"] || "" }, body: q.method === "POST" ? Buffer.concat(teile) : undefined });
      return json(await bearbeiten(req, u.pathname.slice(8), { db: a.db, user: ANNA, redirect: "https://luxart-jonas.github.io/mein-geld/", holen: bank }));
    } catch (e) { if (!(e instanceof Fehler)) console.error(e); return json({ fehler: (e as Error).message }, 400); }
  }
  if (u.pathname === "/test-state") return json((await a.db.query("select anfrage->>'state' as s from mein_geld.bankzugang"))[0]);
  if (u.pathname === "/test-alt") return json(await a.db.query("update mein_geld.bankzugang set sitzung = sitzung || jsonb_build_object('abruf', now() - interval '7 hours')"));
  const datei = u.pathname === "/" ? "/index.html" : u.pathname;
  if (datei === "/config.js") return r.writeHead(200, { "Content-Type": "text/javascript" }).end('window.MEIN_GELD = { server: "/server" };');
  try {
    if (!/^\/[\w-]+\.\w+$/.test(datei)) throw 0;
    let i: Buffer | string = readFileSync(new URL("../docs" + datei, import.meta.url));
    if (datei === "/index.html") i = i.toString().replace(/connect-src [^;]*/, "connect-src 'self'");
    r.writeHead(200, { "Content-Type": ({ ".html": "text/html; charset=utf-8", ".js": "text/javascript", ".css": "text/css", ".svg": "image/svg+xml", ".png": "image/png", ".json": "application/json" } as any)[extname(datei)] }).end(i);
  } catch { r.writeHead(404).end(); }
}).listen(8080, "127.0.0.1", () => console.log("bereit"));
