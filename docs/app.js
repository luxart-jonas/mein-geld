"use strict";
const $ = (s) => document.querySelector(s);
const euro = (c) => (c / 100).toLocaleString("de-DE", { style: "currency", currency: "EUR" });
const euroRund = (c) => Math.round(c / 100).toLocaleString("de-DE") + " €";
const tag = (d) => new Date(d + "T12:00").toLocaleDateString("de-DE", { day: "numeric", month: "long", year: "numeric" });
const monatLang = (m) => new Date(m + "-15").toLocaleDateString("de-DE", { month: "long", year: "numeric" });
const monatKurz = (m) => new Date(m + "-15").toLocaleDateString("de-DE", { month: "short" }).replace(".", "");
const farbe = (g) => `var(--${g || "sonstiges"})`;

let stand, zeit, offenerBereich = null;

// Baut Elemente; Texte von der Bank landen nie als HTML in der Seite
function h(name, eigen = {}, ...kinder) {
  const [t, ...klassen] = name.split(".");
  const e = document.createElement(t);
  if (klassen.length) e.className = klassen.join(" ");
  for (const [k, v] of Object.entries(eigen)) {
    if (k.startsWith("on")) e.addEventListener(k.slice(2), v);
    else if (k === "farbe") e.style.background = v;
    else if (k === "hoehe") e.style.height = v;
    else if (k in e && k !== "list") e[k] = v;
    else e.setAttribute(k, v);
  }
  e.append(...kinder.flat().filter((x) => x !== null && x !== undefined && x !== false));
  return e;
}
function s(name, eigen = {}, ...kinder) {
  const e = document.createElementNS("http://www.w3.org/2000/svg", name);
  for (const [k, v] of Object.entries(eigen)) k.startsWith("on") ? e.addEventListener(k.slice(2), v) : e.setAttribute(k, v);
  e.append(...kinder);
  return e;
}

class Abgemeldet extends Error {}
async function api(pfad, daten) {
  const token = await Login.token();
  if (!token) throw new Abgemeldet("Bitte neu anmelden.");
  const o = { headers: { Authorization: "Bearer " + token } };
  if (daten) {
    o.method = "POST";
    if (daten instanceof FormData) o.body = daten;
    else { o.body = JSON.stringify(daten); o.headers["Content-Type"] = "application/json"; }
  }
  let r;
  try { r = await fetch(window.MEIN_GELD.server + "/" + pfad, o); }
  catch { throw new Error("Keine Verbindung. Bist du online?"); }
  const j = await r.json().catch(() => ({}));
  if (r.status === 401) { Login.verwerfen(); throw new Abgemeldet(j.fehler || "Bitte neu anmelden."); }
  if (!r.ok) throw Object.assign(new Error(j.fehler || "Das hat nicht geklappt. Bitte noch einmal versuchen."), { gesperrt: r.status === 403 });
  return j;
}
const herunterladen = (zeitraum) => tun(async () => {
  const { csv } = await api("export?zeitraum=" + zeitraum), a = h("a", { href: URL.createObjectURL(new Blob([csv], { type: "text/csv" })), download: `Umsaetze-${zeitraum}.csv` });
  a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 60000);
}, false);
let uhr;
function melden(text) {
  const m = $("#meldung");
  m.textContent = text; m.hidden = false;
  clearTimeout(uhr); uhr = setTimeout(() => (m.hidden = true), 6000);
}
// Führt eine Aktion aus, sperrt solange den Knopf und zeigt danach den neuen Stand
const tun = (fn, neu = true) => async (ev) => {
  const k = ev.currentTarget;
  k.disabled = true;
  try { const t = await fn(k); if (neu) await zeigen(true); if (t) melden(t); }
  catch (e) { e instanceof Abgemeldet ? zeigen() : melden(e.message); }
  finally { k.disabled = false; }
};
function tipp(ev, text) {
  const t = $("#tipp");
  t.textContent = text; t.hidden = false;
  t.style.left = Math.min(ev.clientX + 14, innerWidth - t.offsetWidth - 8) + "px";
  t.style.top = ev.clientY + 14 + "px";
}
const tippWeg = () => ($("#tipp").hidden = true);

function kategorieWahl(gewaehlt, onchange, beschriftung) {
  return h("select", { onchange, "aria-label": beschriftung },
    gewaehlt ? null : h("option", { value: "", selected: true }, "Kategorie wählen"),
    stand.gruppen.map((g) => h("optgroup", { label: g.name },
      stand.kategorien.filter((k) => k.gruppe === g.id).map((k) => h("option", { value: k.id, selected: k.id === gewaehlt }, k.name)))));
}
function zeitWahl(alle) {
  const jahre = [...new Set(stand.monate.map((m) => m.slice(0, 4)))];
  const o = (v, t) => h("option", { value: v, selected: v === zeit }, t);
  return h("select", { "aria-label": "Zeitraum", onchange: (e) => { zeit = e.target.value; zeigen(true); } },
    alle && o("alle", "Alles"), o("12m", "Letzte 12 Monate"), jahre.map((j) => o(j, "Jahr " + j)), stand.monate.map((m) => o(m, monatLang(m))));
}
const zeitName = () => zeit === "12m" ? "in den letzten 12 Monaten" : zeit.length === 4 ? "im Jahr " + zeit : "im " + monatLang(zeit);
const kopf = (titel, ...rechts) => h("div.kopf", {}, h("h1", {}, titel), h("div.reihe", {}, rechts));

function leer() {
  return h("section.karte", {}, h("h2", {}, "Noch keine Umsätze da"),
    h("p", {}, "Verbinde deine Bank oder lade eine CSV-Datei aus dem Online-Banking hoch. Danach siehst du hier, wofür dein Geld weggeht."),
    h("a.knopf", { href: "#konto" }, "Umsätze holen"));
}

// ---------------------------------------------------------------- Übersicht
function kuchen(d, gruppen, waehlen) {
  const summe = gruppen.reduce((a, g) => a + g.cent, 0), stuecke = [];
  let w = -Math.PI / 2;
  const p = (r, a) => `${(160 + r * Math.cos(a)).toFixed(2)} ${(160 + r * Math.sin(a)).toFixed(2)}`;
  for (const g of gruppen) {
    const breite = Math.min(g.cent / summe * 2 * Math.PI, 2 * Math.PI - 0.0001), e = w + breite, gross = breite > Math.PI ? 1 : 0;
    const text = `${g.name}: ${euro(g.cent)} (${Math.round(g.cent / summe * 100)} %)`;
    stuecke.push(s("path", { class: "stueck" + (offenerBereich === g.id ? " an" : ""), style: `fill:${farbe(g.id)}`,
      d: `M${p(152, w)}A152 152 0 ${gross} 1 ${p(152, e)}L${p(92, e)}A92 92 0 ${gross} 0 ${p(92, w)}Z`,
      onmousemove: (ev) => tipp(ev, text), onmouseleave: tippWeg, onclick: () => { tippWeg(); waehlen(g.id); } }));
    w = e;
  }
  return s("svg", { viewBox: "0 0 320 320", role: "img", "aria-label": "Kuchendiagramm der Ausgaben, Zahlen stehen in der Liste daneben" },
    ...stuecke, s("text", { x: 160, y: 160, class: "mitte" }, euroRund(d.ausgaben)), s("text", { x: 160, y: 182, class: "mitte-klein" }, "ausgegeben"));
}

async function uebersicht() {
  if (!stand.anzahl) return [kopf("Übersicht"), leer()];
  const d = await api("uebersicht?zeitraum=" + zeit);
  // Feste Reihenfolge und Farbe, damit jeder Bereich jeden Monat gleich aussieht
  const alle = stand.gruppen.filter((g) => g.id in d.gruppen).map((g) => ({ ...g, cent: d.gruppen[g.id] }));
  const imKuchen = alle.filter((g) => g.cent > 0), summe = imKuchen.reduce((a, g) => a + g.cent, 0);
  const waehlen = (id) => { offenerBereich = offenerBereich === id ? null : id; zeigen(true); };
  const rest = d.einnahmen - d.ausgaben;
  const zahl = (name, cent, klasse = "") => h("div", {}, h("span.leise.klein", {}, name), h("b" + klasse, {}, euro(cent)));
  const max = Math.max(1, ...d.verlauf.map((v) => v.ausgaben));

  return [
    kopf("Übersicht", zeitWahl()),
    stand.fragen ? h("p", {}, `${stand.fragen === 1 ? "Eine Zuordnung wartet" : stand.fragen + " Zuordnungen warten"} auf dein Okay. `, h("a", { href: "#fragen" }, "Jetzt ansehen")) : null,
    h("section.karte.kennzahlen", {}, zahl("Eingenommen", d.einnahmen), zahl("Ausgegeben", d.ausgaben),
      zahl("Fixkosten und Abos", (d.gruppen.fix || 0) + (d.gruppen.abo || 0)),
      zahl(rest < 0 ? "Zu viel ausgegeben" : "Übrig", Math.abs(rest), rest < 0 ? ".minus" : ".plus")),
    h("section.karte", {}, h("h2", {}, "Wofür dein Geld " + zeitName() + " weggeht"),
      summe ? h("div.kuchen", {}, kuchen(d, imKuchen, waehlen),
        h("div", {}, [...alle].sort((a, b) => b.cent - a.cent).map((g) => h("div.bereich", {},
          h("button" + (offenerBereich === g.id ? ".an" : ""), { "aria-expanded": String(offenerBereich === g.id), onclick: () => waehlen(g.id) },
            h("span.punkt", { farbe: farbe(g.id) }), h("span", {}, g.name), h("span.betrag", {}, euro(g.cent)),
            h("span.betrag.leise", {}, g.cent > 0 ? Math.round(g.cent / summe * 100) + " %" : "")),
          offenerBereich === g.id ? h("div.unter", {}, d.kategorien.filter((k) => k.gruppe === g.id).map((k) =>
            h("a", { href: `#umsaetze?kategorie=${k.id || "offen"}` }, h("span", {}, `${k.name} (${k.anzahl})`), h("span.betrag", {}, euro(-k.cent))))) : null))))
        : h("p.leise", {}, "In diesem Zeitraum gibt es keine Ausgaben.")),
    h("section.karte", {}, h("h2", {}, "Ausgaben pro Monat"),
      h("div.monate", {}, d.verlauf.map((v) => h("button" + (v.monat === zeit ? ".an" : ""), {
        "aria-label": `${monatLang(v.monat)}: ${euro(v.ausgaben)}`, onclick: () => { tippWeg(); zeit = v.monat; zeigen(true); },
        onmousemove: (ev) => tipp(ev, `${monatLang(v.monat)}: ${euro(v.ausgaben)}`), onmouseleave: tippWeg },
        h("i", { hoehe: Math.max(0, v.ausgaben / max * 100) + "%" })))),
      h("div.monatsnamen", { "aria-hidden": "true" }, d.verlauf.map((v) => h("span", {}, monatKurz(v.monat))))),
  ];
}

// ---------------------------------------------------------------- Umsätze
let suche = "";
async function umsaetze(param) {
  if (!stand.anzahl) return [kopf("Umsätze"), leer()];
  const q = new URLSearchParams({ zeitraum: zeit, suche });
  for (const n of ["kategorie", "schluessel"]) if (param.get(n)) q.set(n, param.get(n));
  if (param.get("schluessel")) q.set("zeitraum", "alle");
  const d = await api("umsaetze?" + q);
  const gefiltert = param.get("kategorie") || param.get("schluessel");
  const katName = param.get("kategorie") === "offen" ? "Noch offen" : stand.kategorien.find((k) => String(k.id) === param.get("kategorie"))?.name;
  const liste = [];
  let letzter = "";
  for (const u of d.liste) {
    if (u.datum !== letzter) liste.push(h("h2.tag", {}, tag(letzter = u.datum)));
    liste.push(umsatzZeile(u));
  }
  return [
    kopf("Umsätze", h("input", { type: "search", id: "suche", placeholder: "Suchen, z. B. Rewe", value: suche, "aria-label": "Umsätze durchsuchen",
      onchange: (e) => { suche = e.target.value.trim(); zeigen(true); } }), param.get("schluessel") ? null : zeitWahl(true),
      h("button", { onclick: herunterladen(param.get("schluessel") ? "alle" : zeit) }, "Herunterladen")),
    h("section.karte", {}, h("p.leise", {}, gefiltert ? h("b", {}, katName || d.liste[0]?.haendler || "", ": ") : null,
      `${d.anzahl} ${d.anzahl === 1 ? "Buchung" : "Buchungen"}, zusammen ${euro(d.summe)}`,
      d.anzahl > d.liste.length ? ` (die neuesten ${d.liste.length} werden gezeigt)` : "", gefiltert ? h("span", {}, " · ", h("a", { href: "#umsaetze" }, "Alle zeigen")) : null),
      d.anzahl ? liste : h("p", {}, "Dazu wurde nichts gefunden.")),
  ];
}
function umsatzZeile(u) {
  const box = h("div");
  const wahl = kategorieWahl(u.kategorie_id, () => {
    const id = Number(wahl.value);
    const setzen = (alle) => tun(async () => { await api("umsatz", { id: u.id, kategorie_id: id, alle }); return alle ? `Gemerkt: ${u.haendler}` : "Buchung geändert"; });
    box.replaceChildren(h("div.nachfrage.reihe", {}, "Gilt das immer?",
      h("button.haupt", { onclick: setzen(true) }, `Ja, immer bei ${u.haendler}`), h("button", { onclick: setzen(false) }, "Nur diese Buchung")));
  }, "Kategorie für " + u.haendler);
  return h("div", {}, h("div.zeile", { style: "padding:8px 0" },
    h("div.wer", {}, h("b", {}, u.haendler), h("small", { title: u.text }, u.text || u.gegenpartei)),
    h("div.wahl.reihe", {}, h("span.punkt", { farbe: farbe(u.gruppe) }), wahl),
    h("div.betrag" + (u.cent > 0 ? ".plus" : ""), {}, (u.cent > 0 ? "+" : "") + euro(u.cent))), box);
}

// ---------------------------------------------------------------- Zuordnen
async function fragen() {
  const [liste, regeln] = await Promise.all([api("fragen"), api("regeln")]);
  const offen = liste.filter((f) => !f.kategorie_id), vorschlag = liste.filter((f) => f.kategorie_id);
  const zeile = (f) => {
    const wahl = kategorieWahl(f.kategorie_id, () => { knopf.disabled = !wahl.value; }, "Kategorie für " + f.haendler);
    const knopf = h("button", { disabled: !f.kategorie_id, onclick: tun(async () => {
      await api("fragen", { schluessel: f.schluessel, alt: f.kategorie_id, kategorie_id: Number(wahl.value) });
      return `Gemerkt: ${f.haendler} ist ${wahl.selectedOptions[0].text}`;
    }) }, f.kategorie_id ? "Stimmt" : "Merken");
    return h("li", {}, h("div.zeile", {},
      h("div.wer", {}, h("a", { href: "#umsaetze?schluessel=" + encodeURIComponent(f.schluessel) }, h("b", {}, f.haendler)),
        h("small", { title: f.beispiel }, [`${f.anzahl} ${f.anzahl === 1 ? "Buchung" : "Buchungen"}`, f.grund || f.beispiel].filter(Boolean).join(" · "))),
      h("div.wahl.reihe", {}, wahl, knopf),
      h("div.betrag" + (f.cent > 0 ? ".plus" : ""), {}, euro(f.cent))));
  };
  return [
    kopf("Zuordnen"),
    h("p.leise", {}, "Einmal bestätigt, merkt sich die App den Händler und ordnet ihn künftig von selbst zu."),
    !liste.length ? h("section.karte", {}, h("h2", {}, stand.anzahl ? "Alles zugeordnet" : "Noch nichts zum Zuordnen"),
      h("p.leise", {}, stand.anzahl ? "Sobald ein neuer Händler auftaucht, fragt die App hier nach." : "Hol zuerst deine Umsätze unter „Konto“.")) : null,
    offen.length ? h("section.karte", {}, h("h2", {}, "Das kennt die App noch nicht"), h("ul.liste", {}, offen.map(zeile))) : null,
    vorschlag.length ? h("section.karte", {}, h("div.kopf", {}, h("h2", {}, "Vorschläge"),
      h("button.haupt", { onclick: tun(async () => `${(await api("fragen/alle", {})).anzahl} Vorschläge übernommen`) }, "Alle Vorschläge stimmen")),
      h("ul.liste", {}, vorschlag.map(zeile))) : null,
    regeln.length ? h("details.karte", {}, h("summary", {}, `Was die App gelernt hat (${regeln.length})`),
      h("ul.liste", {}, regeln.map((r) => h("li", {}, h("div.kopf", { style: "margin:0" },
        h("span", {}, h("b", {}, r.haendler), r.cent ? ` mit ${euro(r.cent)}` : "", ` ist ${r.kategorie}`),
        h("button.link", { onclick: tun(async () => { await api("regeln/loeschen", r); return "Vergessen: " + r.haendler; }) }, "Vergessen")))))) : null,
  ];
}

// ---------------------------------------------------------------- Fixkosten & Abos
async function fix() {
  if (!stand.anzahl) return [kopf("Fixkosten & Abos"), leer()];
  const alle = await api("regelmaessig");
  const sicher = (x) => ["fix", "abo"].includes(x.gruppe);
  const laufend = alle.filter((x) => x.aktiv && sicher(x) && x.monate), unklar = alle.filter((x) => sicher(x) && !x.monate);
  const verdacht = alle.filter((x) => x.aktiv && !sicher(x)), beendet = alle.filter((x) => !x.aktiv && sicher(x) && x.monate);
  const summe = (g) => laufend.filter((x) => x.gruppe === g).reduce((a, x) => a + x.pro_monat, 0);
  const wer = (x) => ({ schluessel: x.schluessel, cent_regel: x.cent_regel });
  const nein = (x) => h("button.link", { onclick: tun(async () => { await api("regelmaessig", { ...wer(x), monate: 0 }); return `${x.haendler} zählt nicht als regelmäßig`; }) }, "Nicht regelmäßig");

  const zeile = (x) => {
    const teile = [x.monate ? x.rhythmus : "Rhythmus unklar", x.kategorie, x.aktiv && x.monate ? "nächste Zahlung etwa " + tag(x.naechste) : "zuletzt " + tag(x.zuletzt)];
    const teurer = x.vorher && x.cent > x.vorher && x.monate;
    return h("li", {}, h("div.zeile", {},
      h("div.wer", {}, h("a", { href: "#umsaetze?schluessel=" + encodeURIComponent(x.schluessel) }, h("b", {}, x.haendler)), h("small", {}, teile.join(" · ")),
        teurer ? h("small.minus", {}, `Zuletzt teurer geworden: ${euro(x.vorher)} auf ${euro(x.cent)}`) : null),
      h("div.wahl.reihe", {}, !x.monate ? h("select", { "aria-label": "Rhythmus für " + x.haendler, onchange: async (e) => {
          try { await api("regelmaessig", { ...wer(x), monate: Number(e.target.value) }); await zeigen(true); } catch (f) { melden(f.message); } } },
        h("option", { value: "" }, "Wie oft?"), [[1, "Jeden Monat"], [3, "Alle 3 Monate"], [6, "Alle 6 Monate"], [12, "Einmal im Jahr"], [0, "Nur einmalig"]].map(([w, t]) => h("option", { value: w }, t))) : nein(x)),
      h("div.betrag", {}, euro(x.monate ? x.pro_monat : x.cent), x.monate > 1 ? h("small.leise", { style: "display:block" }, `${euro(x.cent)} je Zahlung`) : null)));
  };
  const frage = (x) => {
    const setzen = (name) => tun(async () => {
      await api("regelmaessig", { ...wer(x), monate: x.monate, kategorie_id: stand.kategorien.find((k) => k.name === name).id });
      return `Gemerkt: ${x.haendler}`;
    });
    return h("li", {}, h("div.zeile", {},
      h("div.wer", {}, h("b", {}, x.haendler), h("small", {}, `${x.rhythmus}, ${x.anzahl}-mal bisher`)),
      h("div.wahl.reihe", {}, h("button", { onclick: setzen("Sonstige Abos") }, "Abo"), h("button", { onclick: setzen("Sonstige Fixkosten") }, "Fixkosten"), nein(x)),
      h("div.betrag", {}, euro(x.cent))));
  };
  const block = (titel, text, liste, fn) => liste.length ? h("section.karte", {}, h("h2", {}, titel), text ? h("p.leise.klein", {}, text) : null, h("ul.liste", {}, liste.map(fn))) : null;
  return [
    kopf("Fixkosten & Abos"),
    h("section.karte.kennzahlen", {}, h("div", {}, h("span.leise.klein", {}, "Fixkosten im Monat"), h("b", {}, euro(summe("fix")))),
      h("div", {}, h("span.leise.klein", {}, "Abos im Monat"), h("b", {}, euro(summe("abo")))),
      h("div", {}, h("span.leise.klein", {}, "Zusammen im Monat"), h("b", {}, euro(summe("fix") + summe("abo")))),
      h("div", {}, h("span.leise.klein", {}, "Zusammen im Jahr"), h("b", {}, euro((summe("fix") + summe("abo")) * 12)))),
    block("Ist das ein Abo?", "Diese Beträge kommen regelmäßig. Sag der App, was es ist.", verdacht, frage),
    block("Wie oft kommt das?", "Hier reichen die Daten noch nicht. Diese Beträge fehlen oben in der Summe.", unklar, zeile),
    block("Fixkosten", "Umgerechnet auf den Monat.", laufend.filter((x) => x.gruppe === "fix"), zeile),
    block("Abos", null, laufend.filter((x) => x.gruppe === "abo"), zeile),
    block("Wohl beendet", "Hier kam zuletzt keine Zahlung mehr.", beendet, zeile),
    !alle.length ? h("section.karte", {}, h("p.leise", {}, "Noch nichts Regelmäßiges gefunden. Dafür braucht die App Umsätze aus mindestens drei Monaten.")) : null,
  ];
}

// ---------------------------------------------------------------- Konto
async function konto() {
  const b = stand.bank;
  const datei = (id, accept) => h("input", { type: "file", id, accept, "aria-label": "Datei auswählen" });
  const csv = datei("csv", ".csv,.txt"), pem = datei("pem", ".pem"), name = h("input", { type: "text", placeholder: "Name des Kontos", "aria-label": "Name des Kontos" });
  const formular = (eingabe, mehr = {}) => {
    if (!eingabe.files[0]) throw new Error("Bitte zuerst eine Datei auswählen.");
    const f = new FormData(); f.append("datei", eingabe.files[0]);
    for (const [k, v] of Object.entries(mehr)) f.append(k, v);
    return f;
  };
  const verbinden = async (bank) => {
    const { link } = await api("bank/verbinden", { bank });
    if (!/^https:\/\//.test(link)) throw new Error("Die Bank hat keine gültige Adresse geschickt.");
    location.href = link; // danach schickt die Bank wieder hierher
  };
  const bankliste = h("div");
  const bankenLaden = async () => {
    bankliste.replaceChildren(h("p.leise", {}, "Banken werden geladen …"));
    let liste;
    try { liste = await api("bank/banken"); } catch (e) { bankliste.replaceChildren(h("p.minus", {}, e.message), h("button", { onclick: bankenLaden }, "Noch einmal versuchen")); return; }
    const feld = h("input", { type: "text", placeholder: "Bank suchen", "aria-label": "Bank suchen", list: "banken" });
    feld.setAttribute("list", "banken");
    bankliste.replaceChildren(h("div.reihe", { style: "margin:12px 0" }, feld, h("datalist", { id: "banken" }, liste.map((n) => h("option", { value: n }))),
      h("button.haupt", { onclick: tun(() => verbinden(feld.value), false) }, "Verbinden")));
  };

  const gueltig = b.bank && b.tage > 0;
  if (b.schluessel && !b.bank) bankenLaden();
  pem.addEventListener("change", tun(async () => { await api("bank/schluessel", formular(pem)); return "Schlüssel gespeichert. Jetzt deine Bank auswählen."; }));
  return [
    kopf("Konto"),
    h("section.karte", {}, h("h2", {}, "Bank verbinden"),
      b.bank ? h("p", {}, h("b", {}, b.bank), `: ${b.konten.join(", ")}. `, gueltig ? `Neue Umsätze kommen beim Öffnen der App von selbst. Die Freigabe gilt noch ${b.tage} Tage.` : "Die Freigabe ist abgelaufen, bitte neu verbinden.")
        : h("p", {}, "Die App holt deine Umsätze direkt von der Bank. Sie kann nur lesen und nichts überweisen."),
      !b.schluessel ? [h("p", {}, "Einmal einrichten (für Privatleute kostenlos):"),
        h("ol.schritte", {}, h("li", {}, "Am Computer bei ", h("a", { href: "https://enablebanking.com/cp/applications", target: "_blank", rel: "noreferrer" }, "enablebanking.com"), " mit deiner E-Mail anmelden."),
          h("li", {}, "Eine Anwendung für „Production“ anlegen. Als Redirect-URL eintragen: ", h("code", {}, b.redirect), " ",
            h("button.link", { onclick: tun(async () => { await navigator.clipboard.writeText(b.redirect); return "Adresse kopiert"; }, false) }, "Kopieren"),
            h("br"), "Der Browser lädt dabei eine .pem-Datei herunter. Den Dateinamen nicht ändern und die Datei niemandem schicken."),
          h("li", {}, "Bei der Anwendung „Activate by linking accounts“ wählen und dein Bankkonto verknüpfen."),
          h("li", {}, "Die .pem-Datei hier auswählen. Sie wird verschlüsselt gespeichert: ", h("div.reihe", {}, pem))),
        h("p.leise", {}, "Du hast dort schon eine Anwendung mit verknüpftem Konto? Dann nur die Redirect-URL ergänzen und die vorhandene .pem-Datei auswählen.")]
        : [b.bank ? h("div.reihe", {}, gueltig ? h("button", { onclick: tun(async () => `${(await api("bank/abrufen", {})).neu} neue Umsätze geladen`) }, "Jetzt abrufen") : null,
            h(gueltig ? "button" : "button.haupt", { onclick: tun(() => verbinden(b.bank), false) }, "Freigabe erneuern"), h("button.link", { onclick: bankenLaden }, "Andere Bank")) : null, bankliste]),
    h("section.karte", {}, h("h2", {}, "Oder CSV-Datei hochladen"),
      h("p", {}, "Im Online-Banking bei den Umsätzen „Export“ oder „CSV“ wählen und die Datei hier hochladen. Doppelte Buchungen erkennt die App."),
      h("div.reihe", {}, csv, name, h("button", { onclick: tun(async () => {
        const r = await api("import", formular(csv, { konto: name.value }));
        return `${r.neu} neue Umsätze, ${r.doppelt} waren schon da.` + (r.unlesbar ? ` ${r.unlesbar} Zeilen waren nicht lesbar.` : "")
          + (r.nur_plus ? " Achtung: Die Datei enthält nur Einnahmen. Fehlt das Minus bei den Ausgaben?" : "");
      }) }, "Hochladen"))),
    stand.anzahl ? h("section.karte", {}, h("h2", {}, "Umsätze herunterladen"), h("p", {}, "Alle Umsätze mit Kategorien als Tabelle für Excel oder Numbers."),
      h("button", { onclick: herunterladen("alle") }, "Alles herunterladen")) : null,
    kategorien(),
    zugang(),
  ];
}
function zugang() {
  const pass = h("input", { type: "password", autocomplete: "new-password", placeholder: "Neues Passwort", "aria-label": "Neues Passwort" });
  const sicher = h("input", { type: "text", placeholder: "LÖSCHEN", "aria-label": "Zur Bestätigung LÖSCHEN eintippen", autocomplete: "off" });
  return [
    h("section.karte", {}, h("h2", {}, "Anmeldung"), h("div.reihe", {}, pass, h("button", { onclick: tun(async () => { await Login.passwort(pass.value); return "Passwort geändert"; }) }, "Passwort ändern"),
      h("button", { onclick: tun(async () => { await Login.abmelden(); location.hash = ""; }) }, "Abmelden"))),
    h("details.karte", {}, h("summary", {}, "Alle Daten löschen"), h("p", {}, "Löscht alle Umsätze, alles Gelernte und den Bankschlüssel. Das lässt sich nicht rückgängig machen. Tippe zur Bestätigung LÖSCHEN ein."),
      h("div.reihe", {}, sicher, h("button", { onclick: tun(async () => { await api("konto/loeschen", { sicher: sicher.value }); zeit = undefined; return "Alle Daten sind gelöscht"; }) }, "Endgültig löschen"))),
  ];
}
function kategorien() {
  const gruppen = (g) => stand.gruppen.map((x) => h("option", { value: x.id, selected: x.id === g }, x.name));
  const name = h("input", { type: "text", placeholder: "Neue Kategorie", "aria-label": "Name der neuen Kategorie" }), bereich = h("select", { "aria-label": "Bereich" }, gruppen("sonstiges"));
  return h("details.karte", {}, h("summary", {}, "Kategorien anpassen"),
    h("p.leise", {}, "Der Bereich bestimmt, zu welchem Kuchenstück eine Kategorie gehört."),
    h("div.reihe", {}, name, bereich, h("button", { onclick: tun(async () => { await api("kategorie", { name: name.value, gruppe: bereich.value }); return "Kategorie angelegt"; }) }, "Anlegen")),
    h("ul.liste", {}, stand.kategorien.map((k) => h("li", {}, h("div.kopf", { style: "margin:0" }, h("span", {}, k.name),
      h("select", { "aria-label": "Bereich für " + k.name, onchange: async (e) => {
        try { await api("kategorie", { id: k.id, name: k.name, gruppe: e.target.value }); melden(`${k.name} verschoben`); } catch (f) { melden(f.message); } } }, gruppen(k.gruppe)))))));
}

// ---------------------------------------------------------------- Rahmen
const seiten = { uebersicht, umsaetze, fragen, fix, konto };
let holt = false;
// Holt neue Umsätze im Hintergrund, sobald die App offen ist und der letzte Abruf eine Weile her ist
async function selbstAbrufen() {
  if (holt || !stand?.bank.faellig) return;
  holt = true;
  try {
    const { neu } = await api("bank/abrufen", { auto: true });
    if (neu) { melden(neu === 1 ? "1 neuer Umsatz geladen" : `${neu} neue Umsätze geladen`); if (!/^(INPUT|SELECT)$/.test(document.activeElement?.tagName)) await zeigen(true); }
  } catch (e) { if (!(e instanceof Abgemeldet)) melden("Umsätze konnten nicht geladen werden: " + e.message); }
  finally { holt = false; if (stand) stand.bank.faellig = false; }
}
document.addEventListener("visibilitychange", async () => {
  if (document.hidden || !stand?.bank.bank) return;
  try { stand.bank = (await api("stand")).bank; selbstAbrufen(); } catch { /* beim nächsten Öffnen */ }
});
let lauf = 0, rueckkehr = new URLSearchParams(location.search); // die Bank hängt code und state an die Adresse
async function zeigen(bleiben) {
  const meiner = ++lauf, [name, rest] = location.hash.slice(1).split("?");
  const seite = seiten[name] ? name : "uebersicht";
  document.body.classList.add("laedt");
  try {
    if (!(await Login.token())) throw new Abgemeldet();
    if (rueckkehr.get("state")) {
      const r = rueckkehr; rueckkehr = new URLSearchParams();
      history.replaceState(null, "", location.pathname + "#konto");
      try {
        await api("bank/abschliessen", { code: r.get("code") || "", state: r.get("state") });
        melden(`Bank verbunden, ${(await api("bank/abrufen", {})).neu} Umsätze geladen`);
        history.replaceState(null, "", "#uebersicht");
      } catch (e) { if (e instanceof Abgemeldet) { rueckkehr = r; throw e; } melden(e.message); }
      return zeigen();
    }
    stand = await api("stand");
    zeit ||= stand.monate[0] || "12m";
    if (seite === "uebersicht" && zeit === "alle") zeit = "12m";
    const inhalt = await seiten[seite](new URLSearchParams(rest));
    if (meiner !== lauf) return; // inzwischen wurde weitergeklickt
    const y = scrollY, auf = [...document.querySelectorAll("details")].map((d) => d.open);
    document.body.classList.remove("ohne-login");
    $("#inhalt").replaceChildren(...inhalt.flat(2).filter(Boolean));
    if (bleiben) { document.querySelectorAll("details").forEach((d, i) => (d.open = !!auf[i])); scrollTo(0, y); }
    else { scrollTo(0, 0); $("#inhalt").focus({ preventScroll: true }); }
  } catch (e) {
    if (meiner !== lauf) return;
    if (e instanceof Abgemeldet) {
      document.body.classList.add("ohne-login");
      zeit = undefined; stand = undefined;
      $("#inhalt").replaceChildren(Login.seite(h, () => zeigen()));
    } else $("#inhalt").replaceChildren(h("section.karte", {}, h("h2", {}, "Das hat nicht geklappt"), h("p", {}, e.message),
      e.gesperrt ? h("button", { onclick: tun(() => Login.abmelden()) }, "Abmelden") : h("button", { onclick: () => zeigen() }, "Noch einmal versuchen")));
    return;
  } finally { if (meiner === lauf) document.body.classList.remove("laedt"); }
  tippWeg();
  selbstAbrufen();
  $("#fragen-zahl").hidden = !stand.fragen;
  $("#fragen-zahl").textContent = stand.fragen;
  document.querySelectorAll("nav a").forEach((a) => a.hash === "#" + seite ? a.setAttribute("aria-current", "page") : a.removeAttribute("aria-current"));
}
addEventListener("hashchange", () => zeigen());
if (top !== self) document.body.replaceChildren(); // nicht in fremde Seiten einbetten lassen
else zeigen();
