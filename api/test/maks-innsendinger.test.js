/**
 * Maks antall innsendinger totalt (`MaksInnsendinger`), 04.12.2026.
 *
 * For påmeldinger og invitasjoner med et begrenset antall plasser. Testen
 * krever:
 *   1. regelen i svargrense.js (grense, ny innsending, plasser igjen)
 *   2. åpningssjekken (`GET skjematyper/{id}/kan-svare`): fullt stenger,
 *      ellers plasser igjen — kjørt med den ekte handleren
 *   3. at innsendingen, kortene og sidene bruker regelen
 *
 * Kjøres med:  node api/test/maks-innsendinger.test.js
 */
const fs = require('fs');
const path = require('path');
const Module = require('module');
const { utenKommentarer } = require('../../scripts/test-kilde.js');

let ok = 0, feil = 0;
function sjekk(navn, faktisk, forventet) {
    const a = JSON.stringify(faktisk), b = JSON.stringify(forventet);
    if (a === b) ok++;
    else { feil++; console.log(`FEIL  ${navn}\n      fikk      ${a}\n      forventet ${b}`); }
}
const rot = path.join(__dirname, '..', '..');
const les = (...p) => fs.readFileSync(path.join(rot, ...p), 'utf8');
const g = require('../src/lib/svargrense');

// ---------- 1. regelen ----------
{
    sjekk('ingen innstilling = ubegrenset', g.totalgrenseFor({}), 0);
    sjekk('0 = ubegrenset', g.totalgrenseFor({ MaksInnsendinger: 0 }), 0);
    sjekk('30 plasser', g.totalgrenseFor({ MaksInnsendinger: 30 }), 30);
    sjekk('tekst tolkes', g.totalgrenseFor({ MaksInnsendinger: '12' }), 12);
    sjekk('negativt = ubegrenset', g.totalgrenseFor({ MaksInnsendinger: -5 }), 0);
    sjekk('absurd tall kappes', g.totalgrenseFor({ MaksInnsendinger: 1e12 }), g.MAKS_TOTAL);
    sjekk('per-person-grensen er uberørt', g.grenseFor({ MaksInnsendinger: 30 }), 0);

    sjekk('plass igjen', g.sjekkTotal({ grense: 30, antallInnsendt: 29 }), { ok: true, grense: 30, brukt: 29, plasserIgjen: 1 });
    const fullt = g.sjekkTotal({ grense: 30, antallInnsendt: 30 });
    sjekk('fullt stenger', [fullt.ok, fullt.plasserIgjen], [false, 0]);
    sjekk('og sier det', /fullt/.test(fullt.melding), true);
    sjekk('ubegrenset: plasserIgjen er null, ikke 0', g.sjekkTotal({ grense: 0, antallInnsendt: 99 }).plasserIgjen, null);

    sjekk('ny innsending prøves', g.maaSjekkeTotal({ grense: 5, nyStatus: 2, gammelStatus: 1 }), true);
    sjekk('mellomlagring prøves ikke', g.maaSjekkeTotal({ grense: 5, nyStatus: 1, gammelStatus: 0 }), false);
    sjekk('beslutning på innsendt prøves ikke', g.maaSjekkeTotal({ grense: 5, nyStatus: 5, gammelStatus: 2 }), false);
    sjekk('uten grense prøves ingenting', g.maaSjekkeTotal({ grense: 0, nyStatus: 2, gammelStatus: 0 }), false);
}

// ---------- 2. åpningssjekken, med den ekte handleren ----------
const ruter = {};
const ekte = Module._load;
Module._load = function (f, ...r) {
    if (f === '@azure/functions') return { app: { http(navn, def) { ruter[def.route] = def; }, timer() {} } };
    return ekte.call(this, f, ...r);
};
const handlere = {};
Module._load = function (f, ...r) {
    if (f === '@azure/functions') return { app: { http(navn, def) { ruter[def.route] = def; handlere[navn] = def; }, timer() {} } };
    return ekte.call(this, f, ...r);
};
let skjemaStorage, forekomst;
try {
    skjemaStorage = require('../src/lib/skjema-storage');
    forekomst = require('../src/lib/skjema-forekomst-storage');
    require('../src/functions/skjematyper');
    require('../src/functions/skjemaer');
} finally { Module._load = ekte; }

(async () => {
    const kanSvare = ruter['skjematyper/{id}/kan-svare'];
    sjekk('kan-svare-ruta finnes', !!kanSvare, true);
    let innsendt = 0;
    const tellekall = [];
    skjemaStorage.hentSkjematype = async () => ({ JSON: { MaksInnsendinger: 3 } });
    forekomst.tellInnsendinger = async (id, opt) => { tellekall.push(opt?.unntattSkjemaId ?? null); return innsendt; };
    const req = (unntatt) => ({
        params: { id: '9' },
        query: { get: (k) => (k === 'unntatt' ? unntatt : null) },
        headers: { get: () => null }
    });

    innsendt = 1;
    const r1 = (await kanSvare.handler(req(null), { log() {} })).jsonBody;
    sjekk('plass igjen: kan svare, med antallet', [r1.kanSvare, r1.plasserIgjen], [true, 2]);

    innsendt = 3;
    const r2 = (await kanSvare.handler(req(null), { log() {} })).jsonBody;
    sjekk('fullt: kan ikke svare', [r2.kanSvare, r2.fullt, r2.plasserIgjen], [false, true, 0]);
    sjekk('fullt: meldingen fra regelen', r2.melding, g.sjekkTotal({ grense: 3, antallInnsendt: 3 }).melding);

    tellekall.length = 0;
    await kanSvare.handler(req('77'), { log() {} });
    sjekk('skjemaet som åpnes holdes utenfor tellingen', tellekall, ['77']);

    skjemaStorage.hentSkjematype = async () => ({ JSON: {} });
    const r3 = (await kanSvare.handler(req(null), { log() {} })).jsonBody;
    sjekk('uten grense: ingen telling, plasserIgjen null', [r3.kanSvare, r3.plasserIgjen], [true, null]);

    // ---------- 3. innsendingen, med den ekte lagreSkjema ----------
    //
    // Et utkast (status 1) sendes inn (status 2) av en admin — admin trenger
    // ingen tilgangsoppslag. Lagringen er stubbet til å kaste et merke: kommer
    // kallet dit, slapp sperren det igjennom.
    {
        const lagre = handlere.lagreSkjema;
        sjekk('lagreSkjema finnes', !!lagre, true);
        skjemaStorage.hentSkjematype = async () => ({ JSON: { MaksInnsendinger: 2 } });
        forekomst.hentSkjema = async () => ({ Skjema_id: '5', Skjematype_id: '9', Skjema_status: 1, Innsender_Epost: 'a@x.no' });
        forekomst.tellSvarFraBruker = async () => 0;
        forekomst.lagreSkjema = async () => { throw new Error('NÅDDE_LAGRING'); };
        const principal = Buffer.from(JSON.stringify({ userDetails: 'a@x.no', userRoles: ['authenticated', 'admin'] })).toString('base64');
        const innsending = (status) => ({
            params: {}, query: { get: () => null },
            headers: { get: (h) => (h.toLowerCase() === 'x-ms-client-principal' ? principal : null) },
            json: async () => ({ Skjematype_id: '9', Skjema_id: '5', Skjema_status: status, Seksjoner: [] })
        });
        const unntatt = [];
        forekomst.tellInnsendinger = async (id, opt) => { unntatt.push(opt?.unntattSkjemaId); return innsendt; };

        innsendt = 2;
        const fullt = await lagre.handler(innsending(2), { log() {} });
        sjekk('fullt: 409', [fullt.status, fullt.jsonBody?.fullt], [409, true]);
        sjekk('og eget utkast holdes utenfor tellingen', unntatt.at(-1), '5');

        innsendt = 1;
        const plass = await lagre.handler(innsending(2), { log() {} });
        sjekk('plass igjen: når lagringen', plass.jsonBody?.melding, 'NÅDDE_LAGRING');

        innsendt = 2;
        const utkast = await lagre.handler(innsending(1), { log() {} });
        sjekk('mellomlagring når det er fullt: ikke avvist', utkast.jsonBody?.melding, 'NÅDDE_LAGRING');
    }

    // ---------- 4. koblet til der den gjelder ----------
    const sk = utenKommentarer(les('api', 'src', 'functions', 'skjemaer.js'));
    const lagring = sk.slice(sk.indexOf('const stGrense = await'), sk.indexOf('let navnFunn'));
    sjekk('lagreSkjema henter den samlede grensen', /svargrense\.totalgrenseFor\(/.test(lagring), true);
    sjekk('og prøver bare nye innsendinger', /svargrense\.maaSjekkeTotal\(\{/.test(lagring), true);
    sjekk('teller med eget skjema unntatt', /tellInnsendinger\(\s*skjematypeId, \{ unntattSkjemaId: skjemaId \}\)/.test(lagring), true);
    sjekk('avviser med 409 fullt', /status: 409[\s\S]{0,200}fullt: true/.test(lagring), true);
    sjekk('etter grensen per person', lagring.indexOf('sjekkGrense(') < lagring.indexOf('sjekkTotal('), true);

    const st = utenKommentarer(les('api', 'src', 'functions', 'skjematyper.js'));
    const kort = st.slice(st.indexOf("route: 'skjematyper',"), st.indexOf("route: 'skjematyper',") + 6000);
    sjekk('kortene: fullt stenger utfylling', /if \(!dom\.ok\) \{ kort\.Fullt = true; kort\.KanFylle = false; \}/.test(kort), true);

    const editor = les('frontend', 'editor.html');
    sjekk('editoren har feltet', /id="maks-innsendinger"[\s\S]{0,200}setMaksInnsendinger/.test(editor), true);
    sjekk('og lagrer MaksInnsendinger', /data\.MaksInnsendinger = /.test(editor), true);
    sjekk('forsiden viser fullt og plasser igjen', /t\.Fullt/.test(les('frontend', 'velgskjematype.html')) && /t\.PlasserIgjen/.test(les('frontend', 'velgskjematype.html')), true);
    sjekk('utfyllingssiden viser plasser igjen', /svar\?\.plasserIgjen/.test(les('frontend', 'index.html')), true);

    console.log(`\n${ok} OK, ${feil} feil`);
    process.exit(feil ? 1 : 0);
})().catch(e => { console.log('TESTEN KRASJET:', e.stack); process.exit(1); });
