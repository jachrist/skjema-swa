/**
 * Felttypen Innsenderdata: opplysninger om den som fyller ut, fra HR og FS,
 * låst (07.12.2026).
 *
 *   1. katalogen: editorens tvilling (frontend/js/innsenderdata.js) er lik
 *   2. oppslagene: hver opplysning, og tom/feil/uten innlogging gir melding
 *   3. fylling for utfylling endrer ikke definisjonen, og setter verdiene
 *   4. frysing ved lagring: klientens verdi overskrives alltid
 *   5. wiringen: GET, publikum, utsending og lagringen
 *   6. diagnosen
 *
 * Kjøres med:  node api/test/innsenderdata.test.js
 */
const fs = require('fs');
const path = require('path');

let ok = 0, feil = 0;
function sjekk(navn, faktisk, forventet) {
    const a = JSON.stringify(faktisk), b = JSON.stringify(forventet);
    if (a === b) ok++;
    else { feil++; console.log(`FEIL  ${navn}\n      fikk      ${a}\n      forventet ${b}`); }
}

const id = require('../src/lib/innsenderdata');
const { diagnoser } = require('../src/lib/skjematype-diagnose');
const { KOLONNER } = require('../src/lib/hr-fra-masterdata');
const rot = path.join(__dirname, '..', '..');
const les = (...p) => fs.readFileSync(path.join(rot, ...p), 'utf8');

// HR-radene i formen hr-fra-masterdata.js lagrer, emnene som oppslag.js gir dem.
const ANSATTE = {
    'ola@fhs.mil.no': {
        Epost: 'ola@fhs.mil.no', AvdelingNavn: 'Seksjon A', EnhetObjid: '111', Tjenestested: 'Oslo',
        LinjeLederNavn: 'Kari Sjef', LinjeLederEpost: 'kari@fhs.mil.no',
        SikkerhetsLederNavn: 'Sikker Sjef', SikkerhetsLederEpost: '',
        AutoriserendeLederNavn: '', AutoriserendeLederEpost: ''
    }
};
const oppslag = [];
const avh = (over = {}) => ({
    ansatt: async (u) => { oppslag.push(u); return ANSATTE[u] || null; },
    enheter: async () => [{ Objid: '110', Navn: 'Seksjon A' }, { Objid: '111', Navn: 'Gruppe A1' }],
    emner: async (u) => (u === 'anne@fhs.mil.no'
        ? [{ Tekst: 'A100 Ledelse (26H)', Verdi: '26H|A100-1' }, { Tekst: 'B200 Etikk (27V)', Verdi: '27V|B200-1' }] : []),
    ...over
});

(async () => {
    // ---------- 1. katalogen ----------
    const kilde = les('frontend', 'js', 'innsenderdata.js');
    const iEditor = [...kilde.matchAll(/\{ id: '([^']+)', navn: '([^']+)', kilde: '([^']+)' \}/g)].map(m => [m[1], m[2], m[3]]);
    const iApi = Object.entries(id.OPPLYSNINGER).map(([k, o]) => [k, o.navn, o.kilde]);
    sjekk('editorens opplysninger er API-ets', iEditor, iApi);
    sjekk('felttypen finnes i felt-render', /FELTTYPER = \[[^\]]*'Innsenderdata'/.test(les('frontend', 'js', 'felt-render.js')), true);
    sjekk('Tjenestested kopieres fra HR', KOLONNER.Ansatte.includes('Tjenestested'), true);

    // ---------- 2. oppslagene ----------
    const v = async (o, upn, a = avh()) => (await id.hent(o, upn, a)).Verdier;
    sjekk('Avdeling', await v('Avdeling', 'ola@fhs.mil.no'), ['Seksjon A']);
    sjekk('Enhet: navnet på enheten, ikke id-en', await v('Enhet', 'ola@fhs.mil.no'), ['Gruppe A1']);
    sjekk('Tjenestested', await v('Tjenestested', 'ola@fhs.mil.no'), ['Oslo']);
    sjekk('leder: navn og e-post', await v('LinjeLeder', 'ola@fhs.mil.no'), ['Kari Sjef (kari@fhs.mil.no)']);
    sjekk('leder: bare navn', await v('SikkerhetsLeder', 'ola@fhs.mil.no'), ['Sikker Sjef']);
    sjekk('leder: ingen', await v('AutoriserendeLeder', 'ola@fhs.mil.no'), []);
    sjekk('store bokstaver i UPN-en', await v('Avdeling', 'OLA@fhs.mil.no'), ['Seksjon A']);
    sjekk('Emner: én verdi per emne, med teksten', await v('Emner', 'anne@fhs.mil.no'), ['A100 Ledelse (26H)', 'B200 Etikk (27V)']);

    const r = await id.hent('Avdeling', 'ola@fhs.mil.no', avh());
    sjekk('meldingen sier hvor feil meldes', [r.Kilde, r.Melding], ['HR', id.MELDING_HR]);
    sjekk('FS-meldingen nevner studieadministrasjonen', (await id.hent('Emner', 'anne@fhs.mil.no', avh())).Melding, id.MELDING_FS);
    const ukjent = await id.hent('Avdeling', 'ukjent@x.no', avh());
    sjekk('ikke i HR: tomt, og sier det', [ukjent.Verdier, /Fant ingen opplysning om deg i HR/.test(ukjent.Melding)], [[], true]);
    const anonym = await id.hent('Avdeling', null, avh());
    sjekk('uten innlogging: tomt, ingen oppslag', [anonym.Verdier, /innloggede/.test(anonym.Melding)], [[], true]);
    const nede = await id.hent('Avdeling', 'ola@fhs.mil.no', avh({ ansatt: async () => { throw new Error('nede'); } }));
    sjekk('feilet oppslag kaster ikke', [nede.Verdier, nede.Melding], [[], 'Kunne ikke hente fra HR nå: nede']);
    sjekk('ukjent opplysning', (await id.hent('Lonn', 'ola@fhs.mil.no', avh())).Melding, 'Ukjent opplysning «Lonn»');

    // ---------- 3. fylling for utfylling ----------
    const def = () => ({
        Seksjoner: [{ Seksjon_nummer: 1, Felter: [
            { Nummer: 1, Id: 'a', Type: 'Innsenderdata', Opplysning: 'Avdeling' },
            { Nummer: 2, Id: 'b', Type: 'Tekst' },
            { Nummer: 3, Id: 'c', Type: 'Innsenderdata', Opplysning: 'LinjeLeder' }
        ] }]
    });
    const original = def();
    const fylt = await id.fyllInnsenderdata(original, 'ola@fhs.mil.no', avh());
    sjekk('fyll: verdiene på feltet', fylt.Seksjoner[0].Felter[0].Innsenderdata.Verdier, ['Seksjon A']);
    sjekk('fyll: definisjonen endres ikke', original.Seksjoner[0].Felter[0].Innsenderdata, undefined);
    sjekk('fyll: andre felt røres ikke', fylt.Seksjoner[0].Felter[1].Innsenderdata, undefined);

    // ---------- 4. frysing ved lagring ----------
    {
        const skjema = { Seksjoner: [{ Seksjon_nummer: 1, Felter: [
            { Nummer: 1, Svar: ['Jukset avdeling'] },
            { Nummer: 2, Svar: ['fritekst'] }
        ] }] };
        const r2 = await id.frysInnsenderdata(skjema, def(), 'ola@fhs.mil.no', avh());
        const svar = (nr) => skjema.Seksjoner[0].Felter.find(f => Number(f.Nummer) === nr)?.Svar;
        sjekk('frys: klientens verdi overskrives', svar(1), ['Seksjon A']);
        sjekk('frys: et felt klienten utelot, legges til', svar(3), ['Kari Sjef (kari@fhs.mil.no)']);
        sjekk('frys: andre svar røres ikke', svar(2), ['fritekst']);
        sjekk('frys: resultatet', r2.map(x => `${x.felt}:${x.antall}`), ['1-01:1', '1-03:1']);
    }
    {
        const skjema = { Seksjoner: [{ Seksjon_nummer: 1, Felter: [{ Nummer: 1, Svar: ['Jukset'] }] }] };
        await id.frysInnsenderdata(skjema, def(), null, avh());
        sjekk('frys uten innlogget (ekstern): tomt, ikke klientens', skjema.Seksjoner[0].Felter[0].Svar, []);
    }
    {
        const skjema = {};
        await id.frysInnsenderdata(skjema, def(), 'ola@fhs.mil.no', avh());
        sjekk('frys: seksjonen legges til når den mangler', skjema.Seksjoner[0].Felter.length, 2);
    }

    // ---------- 5. wiringen ----------
    const st = les('api', 'src', 'functions', 'skjematyper.js');
    sjekk('GET: fylles med den innlogget', /fyllInnsenderdata\(berikaSkjema, upn\)/.test(st), true);
    sjekk('publikum: fylles uten bruker', /fyllInnsenderdata\(berikaSkjema, null\)/.test(st), true);
    // Utsendingslenka: uten bruker for en ekstern mottaker, med mottakeren
    // selv for en innlogget (16.12.2026). `upn` er bare satt når raden krever
    // innlogging OG den innloggede er mottakeren — se innloggetMottaker().
    const ut = les('api', 'src', 'functions', 'utsending.js');
    sjekk('utsending: fylles med upn-en innloggetMottaker ga', /fyllInnsenderdata\(skjematype, upn\)/.test(ut), true);
    sjekk('utsending: upn er null for en ekstern rad',
        /const upn = post\.Innlogging === true \? innlogget\.upn : null;/.test(ut), true);
    const sk = les('api', 'src', 'functions', 'skjemaer.js');
    const iFrys = sk.indexOf('innsenderdata.frysInnsenderdata(skjemaData');
    sjekk('lagring: frysingen finnes', iFrys > 0, true);
    sjekk('lagring: før de dynamiske rollene og krypteringen', iFrys < sk.indexOf('dynamiskRolle.ekspanderBehandling(skjemaData)')
        && iFrys < sk.indexOf('if (skjemaData.Skjema_status === 5) {'), true);
    sjekk('lagring: innsenderen, og ingen for eksterne',
        /ekstern \? null : String\(skjemaData\.Innsender_Epost/.test(sk), true);

    // Plassholdere og uttrekk: alle emnene, ikke bare det første — men typen
    // er ikke et flervalg (ikke mottaker- eller personfelt).
    const ph = require('../src/lib/placeholder');
    sjekk('plassholder: alle verdiene', ph.alleSvarIFelt({ Type: 'Innsenderdata', Svar: ['A', 'B'] }), ['A', 'B']);
    sjekk('ikke et flervalg', ph.FLERVALGSTYPER.has('Innsenderdata'), false);
    const ed = les('frontend', 'editor.html');
    sjekk('editoren: ingen «Obligatorisk» for typen', /felt\.Type === 'Innsenderdata' \? '' : `<label[^`]*setFeltObligatorisk/.test(ed), true);

    // ---------- 6. diagnosen ----------
    const koder = async (d) => (await diagnoser(d, { antallInnehavere: async () => 1 })).funn
        .filter(f => f.kode.startsWith('felt.innsenderdata')).map(f => `${f.kode}:${f.alvor}`);
    const enFelt = (felt, ekstra = {}) => ({ Seksjoner: [{ Seksjon_nummer: 1, Felter: [{ Nummer: 1, Type: 'Innsenderdata', ...felt }] }], ...ekstra });
    sjekk('diagnose: gyldig', await koder(enFelt({ Opplysning: 'Enhet' })), []);
    sjekk('diagnose: mangler opplysning', await koder(enFelt({})), ['felt.innsenderdata-opplysning:feil']);
    sjekk('diagnose: ukjent opplysning', await koder(enFelt({ Opplysning: 'Lonn' })), ['felt.innsenderdata-opplysning:feil']);
    sjekk('diagnose: eksterne', await koder(enFelt({ Opplysning: 'Enhet' }, { EksternTilgang: true })), ['felt.innsenderdata-ekstern:advarsel']);

    console.log(`\n${ok} OK, ${feil} feil`);
    process.exit(feil ? 1 : 0);
})().catch(e => { console.log('TESTEN KRASJET:', e.stack); process.exit(1); });
