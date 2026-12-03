/**
 * Stegflyten (Flyt_url på et behandlingssteg), 03.12.2026.
 *
 * En skjemaeiers flyt — åpen for alle, med sig= i adressen — ble aldri
 * kjørt: med FLYT_AUTH=entra fikk kallet også et Bearer-token, og Power
 * Automate avviser et kall med begge. Avvisningen sto bare i Function
 * App-loggen, som skjemaeieren ikke ser.
 *
 * Testen kjører den ekte kallEksternFlyt mot en stubbet fetch og krever:
 *   - ingen Authorization når adressen har sig=, også med FLYT_AUTH=entra
 *   - utfallet under Hendelser, både ok og feil
 *   - aldri adressen (med signaturen) i hendelsen
 *
 * Kjøres med:  node api/test/ekstern-flyt-utfall.test.js
 */
let ok = 0, feil = 0;
function sjekk(navn, faktisk, forventet) {
    const a = JSON.stringify(faktisk), b = JSON.stringify(forventet);
    if (a === b) ok++;
    else { feil++; console.log(`FEIL  ${navn}\n      fikk      ${a}\n      forventet ${b}`); }
}

const { kallEksternFlyt } = require('../src/lib/ekstern-flyt');
const URL_SIG = 'https://prod-1.westeurope.logic.azure.com/workflows/abc/triggers/manual/paths/invoke?api-version=2016-06-01&sig=HEMMELIG-SIG';
const skjema = { Skjema_id: '31', Skjematype_id: '45' };
const steg = { Steg: 2, Stegnavn: 'Bestill', Beslutningsvalg: [] };

(async () => {
    const foer = { FLYT_AUTH: process.env.FLYT_AUTH, VARSLING_DEAKTIVERT: process.env.VARSLING_DEAKTIVERT };
    process.env.FLYT_AUTH = 'entra';
    delete process.env.VARSLING_DEAKTIVERT;
    const ekteFetch = globalThis.fetch;
    try {
        // ---------- ok ----------
        const kall = [];
        globalThis.fetch = async (url, opt) => { kall.push({ url, headere: opt.headers }); return { ok: true, status: 202, json: async () => ({}) }; };
        const hendelser = [];
        const deps = { hendelser: { logg: async (h) => { hendelser.push(h); } } };
        const r = await kallEksternFlyt(URL_SIG, skjema, steg, () => {}, deps);
        sjekk('ok: kallet gikk', r.status, 'ok');
        sjekk('ok: bare flyten ble kalt (ingen tokenhenting)', kall.length, 1);
        sjekk('ok: ingen Authorization med sig=', 'Authorization' in (kall[0]?.headere || {}), false);
        sjekk('ok: hendelse', hendelser.map(h => h.Type), ['flyt.steg.kalt']);

        // ---------- feil ----------
        hendelser.length = 0;
        globalThis.fetch = async () => ({ ok: false, status: 401, text: async () => 'DirectApiRequestHasMoreThanOneAuthorization' });
        const f = await kallEksternFlyt(URL_SIG, skjema, steg, () => {}, deps);
        sjekk('feil: status', f.status, 'feil');
        sjekk('feil: hendelse med årsaken', [hendelser[0]?.Type, /HTTP 401/.test(hendelser[0]?.Melding || '')], ['flyt.steg.feil', true]);
        sjekk('feil: saken og steget står i hendelsen', [hendelser[0]?.ObjektId, hendelser[0]?.Detaljer?.steg], ['31', 2]);
        sjekk('adressen og signaturen står ikke i hendelsen', /HEMMELIG-SIG|logic\.azure/.test(JSON.stringify(hendelser)), false);

        // ---------- nettverksfeil ----------
        hendelser.length = 0;
        globalThis.fetch = async () => { throw new Error('getaddrinfo ENOTFOUND'); };
        await kallEksternFlyt(URL_SIG, skjema, steg, () => {}, deps);
        sjekk('unntak: hendelse', hendelser.map(h => h.Type), ['flyt.steg.feil']);

        // ---------- en hendelseslogg som feiler, velter ikke kallet ----------
        globalThis.fetch = async () => ({ ok: true, status: 200, json: async () => ({}) });
        const r2 = await kallEksternFlyt(URL_SIG, skjema, steg, () => {}, { hendelser: { logg: async () => { throw new Error('nede'); } } });
        sjekk('feilende hendelseslogg: kallet er ok', r2.status, 'ok');
    } finally {
        globalThis.fetch = ekteFetch;
        for (const [k, v] of Object.entries(foer)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
    }
    console.log(`\n${ok} OK, ${feil} feil`);
    process.exit(feil ? 1 : 0);
})().catch(e => { console.log('TESTEN KRASJET:', e.stack); process.exit(1); });
