/**
 * `lib/utsending-opprett.js` — reglene for en utsendingsbatch, og skrivingen.
 *
 * Trukket ut av `POST /api/utsending` 15.12.2026, så utsendingssteget kan
 * bruke de samme reglene. Testene holder fast ved at uttrekket ikke endret
 * noe: hver regel avviser fortsatt med sin melding, og INGENTING skrives før
 * alle reglene har sluppet bestillingen gjennom.
 *
 * Kjøres med:  node api/test/utsending-opprett.test.js
 */
const fs = require('fs');
const path = require('path');

let ok = 0, feil = 0;
function sjekk(navn, faktisk, forventet) {
    const a = JSON.stringify(faktisk), b = JSON.stringify(forventet);
    if (a === b) ok++;
    else { feil++; console.log(`FEIL  ${navn}\n      fikk      ${a}\n      forventet ${b}`); }
}

const skjemaStorage = require('../src/lib/skjema-storage');
const utsendingStorage = require('../src/lib/utsending-storage');
const prefill = require('../src/lib/utsending-prefill');
const hendelser = require('../src/lib/hendelser-storage');
const utsendingToken = require('../src/lib/utsending-token');

const TYPER = { '71': { JSON: { EksternTilgang: true } }, '72': { JSON: {} } };
skjemaStorage.hentSkjematype = async (id) => TYPER[id] || null;
const skrevet = [];
utsendingStorage.opprett = async (rad) => { skrevet.push(rad); };
prefill.validerOppslag = async (p) => (p?.['1-02']?.emnebeskrivelse === 'FINNES-IKKE' ? ['ukjent emne'] : []);
const logget = [];
hendelser.logg = (h) => { logget.push(h); };
process.env.OTP_HMAC_KEY = process.env.OTP_HMAC_KEY || 'test-hemmelighet-som-er-lang-nok-1234567890';
// HR og FS: én ansatt og én student. Alle andre er eksterne.
const mottakertype = require('../src/lib/utsending-mottakertype');
mottakertype.KILDER.ansatte = async () => new Set(['ansatt@fhs.no']);
mottakertype.KILDER.studenter = async () => new Set(['student@fhs.no']);

const uo = require('../src/lib/utsending-opprett');

(async () => {
    const god = (ekstra = {}) => ({
        skjematypeId: '71', batchId: 'b-1', senderSkjemaId: '412',
        mottakere: [{ mottaker: 'A@x.no', prefilled: { '1-01': ['CBU'] } }, { mottaker: 'b@x.no' }],
        utsendingsdato: '2027-01-10', purredato: '2027-01-17', avslutningsdato: '2027-01-24',
        ...ekstra
    });
    const melding = async (body) => (await uo.validerBestilling(body)).feil?.melding || null;

    // ---------- reglene ----------
    sjekk('god bestilling slipper gjennom', (await uo.validerBestilling(god())).feil, null);
    sjekk('mangler skjematype', await melding(god({ skjematypeId: '' })), 'Mangler skjematypeId');
    sjekk('uten ekstern tilgang', /ikke tilgjengelig for ekstern utsendelse/.test(await melding(god({ skjematypeId: '72' }))), true);
    sjekk('ukjent skjematype', await melding(god({ skjematypeId: '99' })), 'Fant ikke skjematypen');
    sjekk('ingen mottakere', await melding(god({ mottakere: [] })), 'Mangler mottakere');
    sjekk('over 500', await melding(god({ mottakere: Array.from({ length: 501 }, (_, i) => ({ mottaker: `m${i}@x.no` })) })), 'Maks 500 mottakere per batch');
    sjekk('ugyldig dato', /utsendingsdato "x" er ikke en gyldig dato/.test(await melding(god({ utsendingsdato: 'x' }))), true);
    sjekk('avslutning før utsending', /avslutningsdato er før utsendingsdato/.test(await melding(god({ avslutningsdato: '2027-01-01', purredato: '' }))), true);
    sjekk('avslutning før purring', /avslutningsdato er før purredato/.test(await melding(god({ avslutningsdato: '2027-01-12' }))), true);
    sjekk('purring før utsending', /purredato er før utsendingsdato/.test(await melding(god({ purredato: '2027-01-05' }))), true);
    sjekk('ukjent oppslag', /Ugyldig prefilled-oppslag for a@x.no: ukjent emne/i.test(
        await melding(god({ mottakere: [{ mottaker: 'a@x.no', prefilled: { '1-02': { emnebeskrivelse: 'FINNES-IKKE' } } }] }))), true);
    const pakket = await uo.validerBestilling(god({ mottakere: [[{ mottaker: 'a@x.no' }]] }));
    sjekk('mottakerlista i ekstra array', [pakket.feil?.melding, /ekstra array/.test(pakket.feil?.avviste?.[0])],
        ['Ingen lenker opprettet — 1 av 1 mottakere er ugyldige', true]);
    sjekk('ingenting skrevet av de avviste', skrevet.length, 0);

    // ---------- innloggede og eksterne i samme batch (16.12.2026) ----------
    {
        const blandet = [{ mottaker: 'Ansatt@FHS.no' }, { mottaker: 'student@fhs.no' }, { mottaker: 'ola@gmail.com' }];
        const inne = await uo.validerBestilling(god({ skjematypeId: '72', mottakere: blandet.slice(0, 2) }));
        sjekk('bare innloggede: ekstern tilgang trengs ikke', inne.feil, null);
        sjekk('… og begge er merket innlogget', inne.data?.mottakere.map(m => m.innlogging), [true, true]);

        const m = await melding(god({ skjematypeId: '72', mottakere: blandet }));
        sjekk('én ekstern uten ekstern tilgang: avvist, med antall og adresse',
            [/ikke tilgjengelig for ekstern utsendelse/.test(m), /1 av 3 mottakere/.test(m), /ola@gmail\.com/.test(m), /ansatt@fhs/.test(m)],
            [true, true, true, false]);

        const begge = await uo.validerBestilling(god({ mottakere: blandet }));
        sjekk('med ekstern tilgang: blandet batch slipper gjennom', begge.feil, null);
        sjekk('… merket per mottaker', begge.data.mottakere.map(x => x.innlogging), [true, true, false]);
        const før = skrevet.length;
        const s = await uo.opprettBatch(begge.data, { opprettetAv: 'steg:70/9/2', basisUrl: 'https://dev.example' });
        sjekk('merket lagres på raden', skrevet.slice(før).map(r => [r.mottaker, r.innlogging]),
            [['ansatt@fhs.no', true], ['student@fhs.no', true], ['ola@gmail.com', false]]);
        sjekk('… og står i svaret', s.lenker.map(l => l.innlogging), [true, true, false]);
        sjekk('hendelsen teller de innloggede', logget[logget.length - 1]?.Detaljer?.innlogget, 2);
        skrevet.length = før;
        logget.length = 0;

        const tidligere = mottakertype.KILDER.ansatte;
        mottakertype.KILDER.ansatte = async () => { throw new Error('HR svarer ikke'); };
        let kastet = null;
        try { await uo.validerBestilling(god({ mottakere: blandet })); } catch (e) { kastet = e.message; }
        sjekk('et feilet HR-oppslag gjør ingen til eksterne i stillhet', kastet, 'HR svarer ikke');
        mottakertype.KILDER.ansatte = tidligere;
    }

    // ---------- skrivingen ----------
    const { data } = await uo.validerBestilling(god());
    const svar = await uo.opprettBatch(data, { opprettetAv: 'steg:70/412/2', basisUrl: 'https://dev.example' });
    sjekk('to rader', skrevet.map(r => r.mottaker), ['a@x.no', 'b@x.no']);
    sjekk('med opprettetAv og datoene', [skrevet[0].opprettetAv, skrevet[0].utsendingsdato, skrevet[0].senderSkjemaId],
        ['steg:70/412/2', data.datoer.utsendingsdato, '412']);
    sjekk('prefilled bare der den sto', [skrevet[0].prefilled, skrevet[1].prefilled], [{ '1-01': ['CBU'] }, null]);
    sjekk('lenker med token', svar.lenker.every(l => l.url.startsWith('https://dev.example/index.html?utsending=')), true);
    sjekk('tokenet er gyldig for mottakeren', utsendingToken.valider(decodeURIComponent(svar.lenker[0].url.split('=')[1]))?.mottaker, 'a@x.no');
    sjekk('appen sender når utsendingsdato er satt', svar.sendesAvAppen, true);
    sjekk('hendelse logget', [logget[0]?.Type, logget[0]?.Aktor], ['utsending.opprett', 'steg:70/412/2']);

    // ---------- ruta bruker lib-en, og har ingen egen kopi ----------
    const rute = fs.readFileSync(path.join(__dirname, '..', 'src', 'functions', 'utsending.js'), 'utf8');
    sjekk('ruta kaller validerBestilling', /utsendingOpprett\.validerBestilling\(body\)/.test(rute), true);
    sjekk('og opprettBatch', /utsendingOpprett\.opprettBatch\(/.test(rute), true);
    // «for-meg» skriver selv (én lenke til den innloggede). Sjekken gjelder
    // handleren til POST /api/utsending.
    const opprettRute = rute.slice(rute.indexOf("app.http('utsendingOpprett'"), rute.indexOf("app.http('utsendingForMeg'"));
    sjekk('fant handleren', opprettRute.length > 100, true);
    sjekk('og den skriver ikke selv', /utsendingStorage\.opprett\(/.test(opprettRute), false);

    console.log(`\n${ok} OK, ${feil} feil`);
    process.exit(feil ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
