/**
 * Delskjema på serveren (21.12.2026).
 *
 * Et delskjema er en skjematype merket `Er_delskjema`. Det fylles bare ut
 * som linjer i et annet skjema (felttypen Delskjema), og har ingen
 * behandling og ingen innsending av sitt eget. To ting holdes fast, med de
 * ekte handlerne:
 *
 *   **lagreSkjema avviser det.** Lenka /index.html?skjematype_id=… finnes
 *   for alle skjematyper, og et skjult kort er ingen sperre.
 *
 *   **Kortet kan ikke fylles ut**, og det sier at det er et delskjema —
 *   editoren lister delskjemaene på det merket.
 *
 * Linjene selv tolkes ikke av serveren: de lagres som andre svar, og
 * lagringen over flere egenskaper står i json-deler.test.js.
 *
 * Kjøres med:  node api/test/delskjema-server.test.js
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

const handlere = {};
const ekte = Module._load;
Module._load = function (f, ...r) {
    if (f === '@azure/functions') return { app: { http(navn, def) { handlere[navn] = def; }, timer() {} } };
    return ekte.call(this, f, ...r);
};
let skjemaStorage, forekomst;
try {
    skjemaStorage = require('../src/lib/skjema-storage');
    forekomst = require('../src/lib/skjema-forekomst-storage');
    require('../src/functions/skjematyper');
    require('../src/functions/skjemaer');
} finally { Module._load = ekte; }

const principal = Buffer.from(JSON.stringify({ userDetails: 'a@x.no', userRoles: ['authenticated', 'admin'] })).toString('base64');
const headere = { get: (h) => (h.toLowerCase() === 'x-ms-client-principal' ? principal : null) };

(async () => {
    // ---------- 1. lagreSkjema ----------
    {
        const lagre = handlere.lagreSkjema;
        sjekk('lagreSkjema finnes', !!lagre, true);
        let type = { JSON: { Er_delskjema: true } };
        skjemaStorage.hentSkjematype = async () => type;
        forekomst.hentSkjema = async () => null;
        forekomst.tellSvarFraBruker = async () => 0;
        forekomst.tellInnsendinger = async () => 0;
        forekomst.lagreSkjema = async () => { throw new Error('NÅDDE_LAGRING'); };
        const innsending = (status) => ({
            params: {}, query: { get: () => null }, headers: headere,
            json: async () => ({ Skjematype_id: '9', Skjema_id: '5', Skjema_status: status, Seksjoner: [] })
        });

        const r = await lagre.handler(innsending(2), { log() {} });
        sjekk('innsending av et delskjema: 400', r.status, 400);
        sjekk('med en melding som sier hvorfor', /delskjema/i.test(r.jsonBody?.melding || ''), true);
        const u = await lagre.handler(innsending(1), { log() {} });
        sjekk('mellomlagring avvises også', u.status, 400);

        type = { JSON: {} };
        const vanlig = await lagre.handler(innsending(2), { log() {} });
        sjekk('en vanlig skjematype når lagringen', vanlig.jsonBody?.melding, 'NÅDDE_LAGRING');
        type = { JSON: { Er_delskjema: 'ja' } };
        const tekst = await lagre.handler(innsending(2), { log() {} });
        sjekk('bare true teller', tekst.jsonBody?.melding, 'NÅDDE_LAGRING');
    }

    // ---------- 2. kortene ----------
    {
        const liste = handlere.mineSkjematyper;
        sjekk('mineSkjematyper finnes', !!liste, true);
        skjemaStorage.hentAlleSkjematyper = async () => [
            { id: '1', navn: 'Reise', JSON: {} },
            { id: '2', navn: 'Deltaker', JSON: { Er_delskjema: true } }
        ];
        const r = await liste.handler({ params: {}, query: { get: () => null }, headers: headere }, { log() {} });
        const kort = Object.fromEntries((r.jsonBody || []).map(k => [k.Skjematype_id, k]));
        sjekk('admin ser delskjemaet', !!kort['2'], true);
        sjekk('det kan ikke fylles ut', kort['2']?.KanFylle, false);
        sjekk('og er merket', kort['2']?.ErDelskjema, true);
        sjekk('et vanlig skjema kan fylles ut', [kort['1']?.KanFylle, kort['1']?.ErDelskjema], [true, false]);
    }

    // ---------- 3. vanlige brukere ser det ikke ----------
    //
    // Filteret for ikke-admin går gjennom rolleoppslag som ikke kan kjøres
    // her; det leses i kilden. Delskjemaet behandles som fasen Utvikling.
    {
        const st = utenKommentarer(fs.readFileSync(path.join(__dirname, '..', 'src', 'functions', 'skjematyper.js'), 'utf8'));
        sjekk('fasefilteret slipper ikke delskjema gjennom som Produksjon',
            /if \(fase === 'Produksjon' && t\.JSON\?\.Er_delskjema !== true\) return true;/.test(st), true);
    }

    // ---------- 4. datakilder i delskjemaets felt ----------
    //
    // Kopien i hovedskjemaet har bare oppsettet. Lista slås opp når skjemaet
    // hentes, med samme regel som for skjemaets egne felt.
    {
        const { hentOgSettFasteData } = require('../src/lib/faste-data');
        const kall = [];
        const hent = async (dk, kol, op, verdi) => {
            kall.push([dk, kol, verdi]);
            if (dk === 'Land') return [{ Tekst: 'Sverige', Verdi: 'SE' }, { Tekst: 'Norge', Verdi: 'NO' }];
            if (dk === 'Ansatte') return [{ Tekst: 'Ola', Verdi: 'ola@x.no' }];
            return [{ Tekst: `${dk}:${verdi}`, Verdi: '1' }];
        };
        const def = { Seksjoner: [{ Seksjon_nummer: '1', Felter: [
            { Nummer: '1', Type: 'Flervalg-dropdown', FasteData: { Datakilde: 'Land' } },
            { Nummer: '2', Type: 'Delskjema', Delskjema: { Navn: 'deltaker', Felter: [
                { Nokkel: '1', Type: 'Tekst' },
                { Nokkel: '3', Type: 'Flervalg-dropdown', FasteData: { Datakilde: 'Land' } },
                { Nokkel: '4', Type: 'Flervalg-dropdown', FasteData: { Datakilde: 'Enheter', EllerAv: [{ OgAv: [{ Kolonne: 'Leder', Verdi: '$upn' }] }] } },
                { Nokkel: '5', Type: 'Flervalg-dropdown', FasteData: { Datakilde: 'Studenter', EllerAv: [{ OgAv: [{ Kolonne: 'Emne', Verdi: '{1-01}' }] }] } },
                { Nokkel: '6', Type: 'Flervalg-dropdown', FasteData: { Datakilde: 'Ansatte' } }
            ] } }
        ] }] };
        const ut = await hentOgSettFasteData(def, hent, 'a@x.no', () => {}, { '1-1': ['SE'] });
        const linje = ut.Seksjoner[0].Felter[1].Delskjema.Felter;
        const f = (n) => linje.find(x => x.Nokkel === n);
        sjekk('hovedskjemaets felt fylles som før', ut.Seksjoner[0].Felter[0].Valg.map(v => v.Verdi), ['SE', 'NO']);
        sjekk('delskjemaets datakildefelt fylles', f('3').Valg.map(v => v.Tekst), ['Sverige', 'Norge']);
        sjekk('og merkes som fylt', [f('3').FasteData, f('3').FasteData_kilde], ['', 'Land']);
        sjekk('$upn løses også i en linje', f('4').Valg.map(v => v.Tekst), ['Enheter:a@x.no']);
        sjekk('et filter mot et felt løses ikke i en linje, selv med svar på feltet',
            [f('5').Valg, kall.some(k => k[0] === 'Studenter')], [undefined, false]);
        sjekk('linjefeltene får ikke et feltnummer', linje.some(x => 'Nummer' in x), false);
        sjekk('resten av delskjemaet står', [ut.Seksjoner[0].Felter[1].Delskjema.Navn, f('1').Type], ['deltaker', 'Tekst']);
        sjekk('originalen er urørt', def.Seksjoner[0].Felter[1].Delskjema.Felter[1].Valg, undefined);

        // Et felt som har byttet type i editoren, kan ha det gamle
        // `Delskjema` liggende. Det skal ikke slås opp for.
        kall.length = 0;
        await hentOgSettFasteData({ Seksjoner: [{ Seksjon_nummer: '1', Felter: [
            { Nummer: '1', Type: 'Tekst', Delskjema: { Felter: [{ Nokkel: '1', Type: 'Flervalg-dropdown', FasteData: { Datakilde: 'Land' } }] } }
        ] }] }, hent, 'a@x.no', () => {});
        sjekk('et gammelt Delskjema på et annet felt slås ikke opp', kall, []);

        // Uten innlogging: Ansatte fylles ikke, i en linje heller.
        const anonym = await hentOgSettFasteData(def, hent, null, () => {});
        const a = anonym.Seksjoner[0].Felter[1].Delskjema.Felter;
        sjekk('Ansatte fylles for innlogget', f('6').Valg.length, 1);
        sjekk('men ikke uten innlogging', a.find(x => x.Nokkel === '6').Valg, undefined);
        sjekk('Land fylles også uten innlogging', a.find(x => x.Nokkel === '3').Valg.length, 2);
    }

    console.log(`\n${ok} OK, ${feil} feil`);
    process.exit(feil ? 1 : 0);
})().catch(e => { console.log('TESTEN KRASJET:', e.stack); process.exit(1); });
