/**
 * HR-dataene fra FHSMasterdata (steg G, 04.12.2026).
 *
 *   1. hent: ingen, feilet eller tom import gir feil FØR noe skrives
 *   2. radene: e-post i små bokstaver, ansatte uten e-post droppes, og ingen
 *      kolonne utenfor KOLONNER kopieres (PersonId, ansattnummer o.l.)
 *   3. kontrakten: koden leser bare kolonnene i KOLONNER
 *   4. jobben: ikke aktivert, ok og feil — statusraden og hendelsen
 *   5. datakildene Ansatte og Enheter gjennom den ekte oppslag.js og
 *      hr-storage.js: filtrene, og at bare navn og e-post går ut
 *   6. bare for innloggede: FasteData uten upn, og POST /api/oppslag med en
 *      utsendingslenke, gir ingen ansatte
 *
 * Kjøres med:  node api/test/hr-fra-masterdata.test.js
 */
const fs = require('fs');
const path = require('path');
const Module = require('module');

let ok = 0, feil = 0;
function sjekk(navn, faktisk, forventet) {
    const a = JSON.stringify(faktisk), b = JSON.stringify(forventet);
    if (a === b) ok++;
    else { feil++; console.log(`FEIL  ${navn}\n      fikk      ${a}\n      forventet ${b}`); }
}
async function kaster(navn, fn, monster) {
    try { await fn(); feil++; console.log(`FEIL  ${navn}: kastet ikke`); }
    catch (e) {
        if (monster.test(e.message)) ok++;
        else { feil++; console.log(`FEIL  ${navn}: ${e.message}`); }
    }
}

// ---------- stubb tabellene FØR hr-storage lastes ----------
const storage = require('../src/lib/storage');
storage.odata = (deler, ...verdier) => deler.reduce((s, d, i) => s + d + (i < verdier.length ? `'${String(verdier[i]).replace(/'/g, "''")}'` : ''), '');
const tabeller = {};
function lagTabell() {
    const rader = new Map();
    return {
        rader,
        async submitTransaction(ops) {
            for (const [op, e] of ops) {
                const k = `${e.partitionKey}|${e.rowKey}`;
                if (op === 'delete') rader.delete(k); else rader.set(k, { ...e });
            }
        },
        async *listEntities(opts) {
            const m = /^PartitionKey eq '(.*)'$/.exec(opts?.queryOptions?.filter || '');
            for (const r of rader.values()) if (!m || r.partitionKey === m[1]) yield { ...r, etag: 'x', timestamp: 't' };
        },
        async getEntity(pk, rk) {
            const r = rader.get(`${pk}|${rk}`);
            if (!r) { const e = new Error('ikke funnet'); e.statusCode = 404; throw e; }
            return { ...r, etag: 'x' };
        },
        async upsertEntity(e) { rader.set(`${e.partitionKey}|${e.rowKey}`, { ...(rader.get(`${e.partitionKey}|${e.rowKey}`) || {}), ...e }); }
    };
}
storage.sikreTabell = async (navn) => (tabeller[navn] ||= lagTabell());
storage.tabellKlient = (navn) => (tabeller[navn] ||= lagTabell());

const hendelser = require('../src/lib/hendelser-storage');
const loggetHendelser = [];
hendelser.logg = (h) => { loggetHendelser.push(h); };

const md = require('../src/lib/hr-fra-masterdata');
const hrStorage = require('../src/lib/hr-storage');
const { kjorRefreshHr } = require('../src/lib/refresh-hr-jobb');

// ---------- radene slik FHSMasterdata lagrer dem (kilder/hr.js der) ----------
// Med kolonner Skjema IKKE skal kopiere: PersonId, Ansattnummer, Stilling.
const ansatt = (pid, fn, en, ep, avd, linjeleder = {}) => ({
    PersonId: pid, Ansattnummer: `A${pid}`, Stilling: 'Rådgiver',
    Fornavn: fn, Etternavn: en, Navn: `${fn} ${en}`, Epost: ep,
    AvdelingObjid: avd, AvdelingNavn: `Avdeling ${avd}`, EnhetObjid: avd,
    LinjeLederEpost: linjeleder.ep ?? null, LinjeLederNavn: linjeleder.navn ?? null
});
const RA_ANSATTE = [
    ansatt('1', 'Kari', 'Sjef', 'Kari.Sjef@FHS.mil.no', '100'),
    ansatt('2', 'Ola', 'Nordmann', 'ola@fhs.mil.no', '110', { ep: 'KARI.SJEF@fhs.mil.no', navn: 'Kari Sjef' }),
    ansatt('3', 'Per', 'Pedersen', 'per@fhs.mil.no', '110', { ep: 'kari.sjef@fhs.mil.no', navn: 'Kari Sjef' }),
    ansatt('4', 'Anne', 'Annet', 'anne@fhs.mil.no', '200'),
    ansatt('5', 'Uten', 'Epost', null, '110')
];
const RA_ENHETER = [
    { Objid: '100', Navn: 'Skolen', KortBetegnelse: 'FHS', Nivaa: 1, OverordnedeOrgLedd: '[]', Leder: 'x' },
    { Objid: '110', Navn: 'Seksjon A', KortBetegnelse: 'SA', Nivaa: 2, OverordnedeOrgLedd: '["100"]' },
    { Objid: '111', Navn: 'Gruppe A1', KortBetegnelse: 'Gruppe A1', Nivaa: 3, OverordnedeOrgLedd: '["110","100"]' },
    { Objid: '200', Navn: 'Annen', KortBetegnelse: '', Nivaa: 1, OverordnedeOrgLedd: 'ikke json' }
];
const OK = { Start: '2026-12-04T06:15:00Z', Slutt: '2026-12-04T06:16:00Z', Status: 'ok' };
const leser = ({ status = OK, ansatte = RA_ANSATTE, enheter = RA_ENHETER } = {}) => ({
    lest: [],
    async status(kilde) { this.lest.push(`status:${kilde}`); return status; },
    async les(tabell, partisjon) {
        this.lest.push(`${tabell}/${partisjon}`);
        return tabell === 'Ansatte' ? ansatte : tabell === 'Enheter' ? enheter : [];
    }
});

(async () => {
    const naa = new Date('2026-12-04T12:16:00Z');

    // ---------- 1. statussjekken ----------
    await kaster('ingen import', () => md.hent({ leser: leser({ status: null }), naa }), /ingen vellykket HR-import/);
    await kaster('feilet import', () => md.hent({ leser: leser({ status: { ...OK, Status: 'feil' } }), naa }), /status «feil»/);
    await kaster('ingen ansatte med e-post',
        () => md.hent({ leser: leser({ ansatte: [RA_ANSATTE[4]] }), naa }), /ingen ansatte med e-post/);
    await kaster('ingen enheter', () => md.hent({ leser: leser({ enheter: [] }), naa }), /ingen enheter/);

    const l = leser();
    const data = await md.hent({ leser: l, naa });
    sjekk('leser HR-kildens status og partisjonene', l.lest, ['status:hr', 'Ansatte/ansatt', 'Enheter/enhet']);
    sjekk('alderen står i resultatet, men stopper ikke', data.alderTimer, 6);
    sjekk('en ansatt uten e-post telles og droppes', [data.ansatte.length, data.utenEpost], [4, 1]);

    // ---------- 2. radene ----------
    const ola = data.ansatte.find(a => a.Fornavn === 'Ola');
    sjekk('e-posten i små bokstaver', data.ansatte[0].Epost, 'kari.sjef@fhs.mil.no');
    sjekk('lederens e-post i små bokstaver', ola.LinjeLederEpost, 'kari.sjef@fhs.mil.no');
    sjekk('bare kolonnene i kontrakten kopieres', Object.keys(ola).sort(), [...md.KOLONNER.Ansatte].sort());
    sjekk('ingen PersonId eller ansattnummer', ['PersonId', 'Ansattnummer', 'Stilling'].filter(k => k in ola), []);
    sjekk('manglende leder blir tom streng', data.ansatte[0].LinjeLederEpost, '');
    sjekk('enhetene: bare kontraktens kolonner', Object.keys(data.enheter[0]).sort(), [...md.KOLONNER.Enheter].sort());
    sjekk('overordnede som JSON-liste av strenger', data.enheter[2].OverordnedeOrgLedd, '["110","100"]');
    sjekk('ugyldig liste blir tom, ikke en feil', data.enheter[3].OverordnedeOrgLedd, '[]');

    // ---------- 2b. testdomenet i dev ----------
    sjekk('uten HR_TESTDOMENE: ingen omskriving, og feltet står', data.testdomene, null);
    const dev = await md.hent({ leser: leser(), naa, env: { HR_TESTDOMENE: '@JCcodevel.onmicrosoft.com' }, miljo: 'dev' });
    const devOla = dev.ansatte.find(a => a.Fornavn === 'Ola');
    sjekk('dev: den ansattes e-post', devOla.Epost, 'ola@jccodevel.onmicrosoft.com');
    sjekk('dev: lederens e-post', devOla.LinjeLederEpost, 'kari.sjef@jccodevel.onmicrosoft.com');
    sjekk('dev: tom leder forblir tom', dev.ansatte[0].LinjeLederEpost, '');
    sjekk('dev: domenet står i resultatet', dev.testdomene, 'jccodevel.onmicrosoft.com');
    sjekk('dev: navnet røres ikke', devOla.Navn, 'Ola Nordmann');
    for (const m of ['prod', 'preview', '']) {
        await kaster(`HR_TESTDOMENE i «${m}» stopper jobben`,
            () => md.hent({ leser: leser(), naa, env: { HR_TESTDOMENE: 'jccodevel.onmicrosoft.com' }, miljo: m }), /bare lov i dev/);
    }
    {
        const l2 = leser();
        await kaster('prod: stopper før noe leses',
            () => md.hent({ leser: l2, naa, env: { HR_TESTDOMENE: 'x.no' }, miljo: 'prod' }), /bare lov i dev/);
        sjekk('prod: ingenting lest', l2.lest, []);
    }
    await kaster('ugyldig domene', () => md.hent({ leser: leser(), naa, env: { HR_TESTDOMENE: 'ikke domene' }, miljo: 'dev' }), /ikke et domene/);

    // ---------- 3. kontrakten ----------
    const kilde = fs.readFileSync(path.join(__dirname, '..', 'src', 'lib', 'hr-fra-masterdata.js'), 'utf8')
        .split('\n').filter(x => !/^\s*(\/\/|\*|\/\*)/.test(x)).join('\n');
    const lestKolonne = new Set([...kilde.matchAll(/\b(?:r|status)\.([A-Z][A-Za-z]+)/g)].map(m => m[1]));
    const iKontrakt = new Set(Object.values(md.KOLONNER).flat());
    sjekk('koden leser bare kolonner i kontrakten', [...lestKolonne].filter(k => !iKontrakt.has(k)).sort(), []);
    sjekk('og lesingen ble funnet', ['Epost', 'Objid', 'Status', 'Slutt'].every(k => lestKolonne.has(k)), true);

    // ---------- 4. jobben ----------
    const status = () => tabeller.CacheMetadata.rader.get('Meta|Jobb-Refresh-HR');
    let skrevet = 0;
    const r0 = await kjorRefreshHr({ kilde: 'test', env: {}, hent: async () => { throw new Error('skal ikke kalles'); } });
    sjekk('uten MASTERDATA_ACCOUNT_NAME: ikke aktivert', [r0.status, status().Status], ['ikke-aktivert', 'ikke-aktivert']);

    const env = { MASTERDATA_ACCOUNT_NAME: 'stmasterdata' };
    const r1 = await kjorRefreshHr({ kilde: 'test', env, hent: async () => data });
    sjekk('ok: resultatet', [r1.status, r1.ansatte, r1.enheter], ['ok', 4, 4]);
    sjekk('ok: statusraden', [status().Status, status().Ansatte, status().HrAlderTimer], ['ok', 4, 6]);
    sjekk('ok: hendelsen', loggetHendelser.at(-1).Type, 'refresh-hr.oppdatert');

    const r2 = await kjorRefreshHr({ kilde: 'test', env, hent: async () => { throw new Error('nede'); }, skriv: async () => { skrevet++; } });
    sjekk('feil: kaster ikke, og skriver ikke', [r2.status, r2.melding, skrevet], ['feil', 'nede', 0]);
    sjekk('feil: statusraden og hendelsen', [status().Status, status().SistFeil, loggetHendelser.at(-1).Type], ['feil', 'nede', 'refresh-hr.feil']);
    sjekk('feil: de gamle radene står', (await hrStorage.hentAnsatte()).length, 4);

    // En ny kjøring der Per har sluttet: han forsvinner, resten står.
    await hrStorage.erstattAlt({ ansatte: data.ansatte.filter(a => a.Fornavn !== 'Per'), enheter: data.enheter }, 'g2');
    sjekk('erstatt: en som har sluttet slettes', (await hrStorage.hentAnsatte()).map(a => a.Fornavn).sort(), ['Anne', 'Kari', 'Ola']);
    sjekk('erstatt: ingen tekniske felter ut', Object.keys((await hrStorage.hentAnsatte())[0]).filter(k => ['G', 'etag', 'partitionKey', 'rowKey', 'timestamp'].includes(k)), []);
    await hrStorage.erstattAlt(data, 'g3');
    sjekk('hentAnsatt: store bokstaver skilles ikke', (await hrStorage.hentAnsatt('OLA@fhs.mil.no'))?.Fornavn, 'Ola');
    sjekk('hentAnsatt: ukjent gir null', await hrStorage.hentAnsatt('ingen@fhs.mil.no'), null);

    // ---------- 5. datakildene ----------
    const { hentDropdownVerdier } = require('../src/lib/oppslag');
    const verdier = async (kilde, filter, verdi) => (await hentDropdownVerdier(kilde, filter, '=', verdi)).map(v => v.Verdi);
    const alle = await hentDropdownVerdier('Ansatte', '', '=', '');
    sjekk('Ansatte: alle, med e-post som verdi', alle.map(v => v.Verdi).sort(),
        ['anne@fhs.mil.no', 'kari.sjef@fhs.mil.no', 'ola@fhs.mil.no', 'per@fhs.mil.no']);
    sjekk('Ansatte: bare navn og e-post ut', Object.keys(alle[0]).sort(), ['EN', 'EP', 'FN', 'Tekst', 'Verdi']);
    sjekk('Ansatte: teksten viser navnet', alle.find(v => v.Verdi === 'ola@fhs.mil.no').Tekst.includes('Nordmann'), true);
    sjekk('Avdeling', (await verdier('Ansatte', 'Avdeling', '110')).sort(), ['ola@fhs.mil.no', 'per@fhs.mil.no']);
    sjekk('Enhet: avdelingen og alt under', (await verdier('Ansatte', 'Enhet', '100')).sort(),
        ['kari.sjef@fhs.mil.no', 'ola@fhs.mil.no', 'per@fhs.mil.no']);
    sjekk('Enhet: en enhet uten noe under', await verdier('Ansatte', 'Enhet', '200'), ['anne@fhs.mil.no']);
    sjekk('SammeAvdeling', (await verdier('Ansatte', 'SammeAvdeling', 'PER@fhs.mil.no')).sort(), ['ola@fhs.mil.no', 'per@fhs.mil.no']);
    sjekk('SammeAvdeling: ukjent person gir ingenting, ikke alle', await verdier('Ansatte', 'SammeAvdeling', 'ukjent@x.no'), []);
    sjekk('SammeAvdeling: tom gir ingenting', await verdier('Ansatte', 'SammeAvdeling', ''), []);
    sjekk('Enheter: Under', (await verdier('Enheter', 'Under', '110')).sort(), ['110', '111']);
    const enh = await hentDropdownVerdier('Enheter', '', '=', '');
    sjekk('Enheter: teksten', enh.map(e => e.Tekst), ['Annen', 'Gruppe A1', 'Seksjon A (SA)', 'Skolen (FHS)']);

    // ---------- 6. bare for innloggede ----------
    const { hentOgSettFasteData } = require('../src/lib/faste-data');
    const skjema = () => ({
        Seksjoner: [{ Seksjon_nummer: 1, Felter: [{ Nummer: 1, Valg: [{ Tekst: 'urørt', Verdi: 'urørt' }], FasteData: { Datakilde: 'Ansatte', EllerAv: [] } }] }]
    });
    const valg = async (upn) => (await hentOgSettFasteData(skjema(), hentDropdownVerdier, upn)).Seksjoner[0].Felter[0].Valg.length;
    sjekk('FasteData: innlogget får de ansatte', await valg('ola@fhs.mil.no'), 4);
    sjekk('FasteData: uten innlogget bruker fylles ikke feltet', await valg(null), 1);

    // POST /api/oppslag: en utsendingslenke gir en mottaker, ikke en innlogging.
    let handler;
    const ekte = Module._load;
    Module._load = function (forespurt, ...r) {
        if (forespurt === '@azure/functions') return { app: { http(n, o) { if (n === 'oppslagDynamisk') handler = o.handler; } } };
        if (forespurt === '../lib/skjema-storage') return { hentSkjematype: async () => ({ JSON: skjema() }) };
        if (forespurt === '../lib/utsending-token') return { valider: () => ({ gyldig: true, mottaker: 'ekstern@x.no' }) };
        return ekte.call(this, forespurt, ...r);
    };
    try { require('../src/functions/oppslag'); } finally { Module._load = ekte; }
    const kall = (headere) => handler({
        headers: { get: (n) => headere[n.toLowerCase()] ?? null },
        json: async () => ({ skjematypeId: '1', seksjon: 1, felt: '01', feltSvar: {} })
    }, { log() {} });
    const principal = Buffer.from(JSON.stringify({ userDetails: 'ola@fhs.mil.no', userRoles: ['authenticated'] })).toString('base64');
    const svarInn = await kall({ "x-ms-client-principal": principal });
    sjekk("oppslag: innlogget får de ansatte", svarInn.jsonBody?.Valg?.length ?? svarInn, 4);
    sjekk('oppslag: utsendingslenke får ingen', (await kall({ 'x-utsending-token': 'tok' })).jsonBody.Valg, []);

    console.log(`\n${ok} OK, ${feil} feil`);
    process.exit(feil ? 1 : 0);
})().catch(e => { console.log('TESTEN KRASJET:', e.stack); process.exit(1); });
