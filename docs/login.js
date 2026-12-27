"use strict";
// Anmeldung über die eigene Server-Funktion. Nach außen: Login.token(), Login.abmelden(), Login.passwort(), Login.seite()
const Login = (() => {
  const ORT = "mein-geld-login";
  let sitzung = null, laeuft = null;
  try { sitzung = JSON.parse(localStorage.getItem(ORT)); } catch { /* dann eben neu anmelden */ }

  function merken(s) {
    sitzung = s && { access_token: s.access_token, refresh_token: s.refresh_token, bis: Date.now() + (s.expires_in || 3600) * 1000 };
    sitzung ? localStorage.setItem(ORT, JSON.stringify(sitzung)) : localStorage.removeItem(ORT);
  }
  // Eine andere offene Seite kann inzwischen verlängert oder abgemeldet haben
  addEventListener("storage", (e) => { if (e.key === ORT) { sitzung = e.newValue ? JSON.parse(e.newValue) : null; if (!sitzung) location.reload(); } });

  async function auth(aktion, daten, token) {
    let r;
    try {
      r = await fetch(window.MEIN_GELD.server + "/login/" + aktion, { method: "POST", body: JSON.stringify(daten || {}),
        headers: { "Content-Type": "application/json", ...(token ? { Authorization: "Bearer " + token } : {}) } });
    } catch { throw new Error("Keine Verbindung. Bist du online?"); }
    const j = await r.json().catch(() => ({}));
    if (r.ok) return j;
    throw Object.assign(new Error(j.fehler || "Das hat nicht geklappt. Bitte noch einmal versuchen."), { status: r.status });
  }
  async function token() {
    if (!sitzung) return null;
    if (Date.now() < sitzung.bis - 60000) return sitzung.access_token;
    laeuft ||= auth("verlaengern", { refresh_token: sitzung.refresh_token }).then(merken, (e) => {
      if (e.status === 401) merken(null); else throw e;
    }).finally(() => (laeuft = null));
    await laeuft;
    return sitzung?.access_token ?? null;
  }
  /** Baut die Anmeldeseite; fertig() wird nach dem Anmelden gerufen. */
  function seite(h, fertig) {
    let neu = false;
    const karte = h("section.karte.anmeldung");
    function zeichnen() {
      const code = h("input", { type: "text", name: "code", required: true, autocomplete: "one-time-code", autocapitalize: "characters", spellcheck: false });
      const mail = h("input", { type: "email", name: "email", autocomplete: "username", required: true });
      const pass = h("input", { type: "password", name: "password", autocomplete: neu ? "new-password" : "current-password", required: true });
      const meldung = h("p.minus", { role: "status" }), knopf = h("button.haupt", { type: "submit" }, neu ? "Einrichten" : "Anmelden");
      const absenden = async (ev) => {
        ev.preventDefault(); knopf.disabled = true; meldung.textContent = "";
        const daten = { email: mail.value.trim(), password: pass.value };
        try {
          if (neu) await auth("einrichten", { ...daten, code: code.value });
          merken(await auth("anmelden", daten));
          fertig();
        } catch (e) { meldung.textContent = e.message; } finally { knopf.disabled = false; }
      };
      karte.replaceChildren(h("h1", {}, neu ? "Zugang einrichten" : "Mein Geld"),
        neu ? h("p.leise", {}, "Mit dem Code, den du bekommen hast. Er gilt einmal und geht auch, wenn du dein Passwort vergessen hast.") : "",
        h("form", { onsubmit: absenden }, neu ? h("label", {}, "Code", code) : null, h("label", {}, "E-Mail", mail),
          h("label", {}, neu ? "Neues Passwort (mindestens 12 Zeichen)" : "Passwort", pass), meldung, knopf),
        h("button.link", { type: "button", onclick: () => { neu = !neu; zeichnen(); } }, neu ? "Zurück zur Anmeldung" : "Ich habe einen Code"));
    }
    zeichnen();
    return karte;
  }
  return {
    token, seite, verwerfen: () => merken(null),
    async abmelden() { const t = await token().catch(() => null); if (t) await auth("abmelden", {}, t).catch(() => {}); merken(null); },
    async passwort(p) { await auth("passwort", { password: p }, await token()); },
  };
})();
