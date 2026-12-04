/**
 * FS-dataene fra FHSMasterdata (steg C, 04.12.2026).
 *
 *   1. bryteren FS_KILDE: fs, masterdata, og feil på en skrivefeil
 *   2. statussjekken: ingen, feilet eller gammel import gir feil FØR noe skrives
 *   3. SAMME RADER: de samme dataene som FS-svar og som FHSMasterdata-rader
 *      gir de samme radene i Emner, EmneStudenter og FilterStudent, gjennom de
 *      ekte `transformer` og `transformerKlasser`. Avvikene er de valgte
 *      (første campus og program i sortert liste)
 *   4. wiringen: med FS_KILDE=masterdata kalles FS aldri, og resultatet sier
 *      hvor dataene kom fra
 *   5. kontrakten: koden leser bare kolonnene i KOLONNER, som er lista i
 *      FHSMasterdata (`skjema-kontrakt.js`)
 *
 * Kjøres med:  node api/test/fs-fra-masterdata.test.js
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

async function medStubber(modulSti, stubber, bruk) {
    const sti = require.resolve(modulSti);
    const ekte = Module._load;
    Module._load = function (forespurt, ...r) {
        if (Object.prototype.hasOwnProperty.call(stubber, forespurt)) return stubber[forespurt];
        return ekte.call(this, forespurt, ...r);
    };
    delete require.cache[sti];
    try { return await bruk(require(sti)); }
    finally { Module._load = ekte; delete require.cache[sti]; }
}

const md = require('../src/lib/fs-fra-masterdata');
const { transformer, transformerKlasser } = require('../src/lib/refresh-fs');

// ---------------------------------------------------------------------------
// Ett lite datasett, uttrykt to ganger: som FS svarer, og som FHSMasterdata
// lagrer det (formene fra kilder/fs-undervisning.js og fs-studieretter.js der).
// ---------------------------------------------------------------------------
const H26 = { arstall: 2026, betegnelse: 'HØST', kort: '26H' };
const V27 = { arstall: 2027, betegnelse: 'VÅR', kort: '27V' };
const person = (fn, en, ep) => ({ navn: { fornavn: fn, etternavn: en }, institusjonsEpost: ep });
const LU_FS = '<p>Studenten <bold>kan</bold></p><list listType="numbered"><listItem>a</listItem><listItem>b</listItem></list>';
const LU_MD = 'Studenten **kan**\n\n1. a\n2. b';   // det FHSMasterdata lagrer

const FS_ENHETER = [
    {
        termin: { arstall: 2026, betegnelse: { kode: 'HØST' } },
        emne: {
            kode: 'LED100', versjonskode: '1', navnAlleSprak: { nb: 'Ledelse 1' },
            campuser: [{ campus: { kode: 'BERGEN' } }],
            studieprogramkoblinger: [{ studieprogram: { kode: 'BA-LED', navnAlleSprak: { nb: 'Bachelor i ledelse' } } }],
            beskrivelsesavsnitt: { nodes: [{ innhold: LU_FS }] }
        },
        studieretter: { nodes: [{ student: { personProfil: person('Astrid', 'Knutsen', 'aknutsen@x.no') } }, { student: { personProfil: person('Knut', 'Lie', 'klie@x.no') } }] },
        personroller: { nodes: [{ fsRolle: { kode: 'HOVEDLÆRER' }, personProfil: person('Nora', 'Henriksen', 'nh@x.no') }, { fsRolle: { kode: 'LÆRER' }, personProfil: person('Even', 'Lie', 'el@x.no') }] }
    },
    {
        termin: { arstall: 2027, betegnelse: { kode: 'VÅR' } },
        emne: {
            kode: 'LED101', versjonskode: '2', navnAlleSprak: { nb: 'Ledelse 2' },
            campuser: [],
            studieprogramkoblinger: [{ studieprogram: { kode: 'BA-LED', navnAlleSprak: { nb: 'Bachelor i ledelse' } } }],
            beskrivelsesavsnitt: { nodes: [] }
        },
        studieretter: { nodes: [{ student: { personProfil: person('Astrid', 'Knutsen', 'aknutsen@x.no') } }] },
        personroller: { nodes: [] }
    }
];
const FS_KLASSER = [{
    kode: 'BA-LED-25H', navnAlleSprak: { und: 'Klasse BA-LED-25H' },
    kull: { navnAlleSprak: { no: 'BA-LED høst 2025' }, terminV2: { arstall: 2025, betegnelse: { kode: 'HØST' } } },
    studenterIKlasse: { nodes: [
        { programStudierett: { student: { personProfil: person('Astrid', 'Knutsen', 'aknutsen@x.no') }, studieprogram: { kode: 'BA-LED', navnAlleSprak: { nb: 'Bachelor i ledelse' } } } },
        { programStudierett: { student: { personProfil: person('Knut', 'Lie', 'klie@x.no') }, studieprogram: { kode: 'BA-LED', navnAlleSprak: { nb: 'Bachelor i ledelse' } } } }
    ] }
}];

const felles = (termin, kode, versjon, navn) => ({ EmneId: `${termin}|${kode}-${versjon}`, Termin: termin, Emnekode: kode, Versjonskode: versjon, EmneNavn: navn });
const MD = {
    Importstatus: { Start: '2026-12-04T04:00:00Z', Slutt: '2026-12-04T04:06:00Z', Status: 'ok' },
    Emner: {
        '26H': [{ ...felles('26H', 'LED100', '1', 'Ledelse 1'), CampusKode: 'BERGEN', EmnetsStudieprogramKode: 'BA-LED', EmnetsStudieprogramNavn: 'Bachelor i ledelse', Laeringsutbytte: LU_MD }],
        // Uten læringsutbytte: FHSMasterdata skriver ikke null (feltet mangler).
        '27V': [{ ...felles('27V', 'LED101', '2', 'Ledelse 2'), EmnetsStudieprogramKode: 'BA-LED', EmnetsStudieprogramNavn: 'Bachelor i ledelse' }]
    },
    Undervisning: {
        '26H': [
            { ...felles('26H', 'LED100', '1', 'Ledelse 1'), Fornavn: 'Astrid', Etternavn: 'Knutsen', Epost: 'aknutsen@x.no' },
            { ...felles('26H', 'LED100', '1', 'Ledelse 1'), Fornavn: 'Knut', Etternavn: 'Lie', Epost: 'klie@x.no' }
        ],
        '27V': [{ ...felles('27V', 'LED101', '2', 'Ledelse 2'), Fornavn: 'Astrid', Etternavn: 'Knutsen', Epost: 'aknutsen@x.no' }]
    },
    Laerere: {
        '26H': [
            { ...felles('26H', 'LED100', '1', 'Ledelse 1'), Rolle: 'HOVEDLÆRER', Fornavn: 'Nora', Etternavn: 'Henriksen', Epost: 'nh@x.no' },
            { ...felles('26H', 'LED100', '1', 'Ledelse 1'), Rolle: 'LÆRER', Fornavn: 'Even', Etternavn: 'Lie', Epost: 'el@x.no' }
        ],
        '27V': []
    },
    Studieretter: [
        { StudieprogramKode: 'BA-LED', StudieprogramNavn: 'Bachelor i ledelse', KullNavn: 'BA-LED høst 2025', KullStarttermin: '25H', KlasseKode: 'BA-LED-25H', KlasseNavn: 'Klasse BA-LED-25H', Fornavn: 'Astrid', Etternavn: 'Knutsen', Epost: 'aknutsen@x.no', ErAktiv: true },
        { StudieprogramKode: 'BA-LED', StudieprogramNavn: 'Bachelor i ledelse', KullNavn: 'BA-LED høst 2025', KullStarttermin: '25H', KlasseKode: 'BA-LED-25H', KlasseNavn: 'Klasse BA-LED-25H', Fornavn: 'Knut', Etternavn: 'Lie', Epost: 'klie@x.no', ErAktiv: true },
        // Uten klasse, og en som ikke er aktiv: ingen av dem skal i en klasse.
        { StudieprogramKode: 'ARS-LED', StudieprogramNavn: 'Årsstudium i ledelse', KullNavn: 'ARS', KullStarttermin: '26H', Fornavn: 'Tor', Etternavn: 'K', Epost: 'tk@x.no', ErAktiv: true },
        { StudieprogramKode: 'BA-LED', StudieprogramNavn: 'Bachelor i ledelse', KullStarttermin: '25H', KlasseKode: 'BA-LED-25H', Fornavn: 'Ute', Etternavn: 'Av', Epost: 'ute@x.no', ErAktiv: false }
    ]
};

function leser(data = MD, logg = []) {
    return {
        konto: 'stfhsmddatatest',
        async les(tabell, partisjon) {
            logg.push(`${tabell}/${partisjon}`);
            if (tabell === 'Studieretter') return partisjon === 'student' ? data.Studieretter : [];
            return (data[tabell] || {})[partisjon] || [];
        },
        async status() { return data.Importstatus; }
    };
}
const NAA = new Date('2026-12-04T05:00:00Z');

(async () => {
    // ---------- 1. bryteren ----------
    sjekk('tom er FS', md.fsKilde({}), 'fs');
    sjekk('fs er FS', md.fsKilde({ FS_KILDE: ' FS ' }), 'fs');
    sjekk('masterdata', md.fsKilde({ FS_KILDE: 'Masterdata' }), 'masterdata');
    await kaster('en skrivefeil gir ikke stille FS', () => md.fsKilde({ FS_KILDE: 'masterdat' }), /FS_KILDE må være/);
    await kaster('kontoen må være satt', () => md.masterdataKonto({ FS_KILDE: 'masterdata' }), /MASTERDATA_ACCOUNT_NAME/);
    sjekk('terminkoden tilbake', [md.fraKortKode('26H'), md.fraKortKode('27V'), md.fraKortKode('x')],
        [{ arstall: 2026, betegnelse: 'HØST' }, { arstall: 2027, betegnelse: 'VÅR' }, null]);

    // ---------- 2. statussjekken ----------
    await kaster('ingen import', () => md.hent({ aktive: [H26], leser: leser({ ...MD, Importstatus: null }), naa: NAA }), /ingen vellykket/);
    await kaster('feilet', () => md.hent({ aktive: [H26], leser: leser({ ...MD, Importstatus: { ...MD.Importstatus, Status: 'feil' } }), naa: NAA }), /status «feil»/);
    await kaster('uten sluttid', () => md.hent({ aktive: [H26], leser: leser({ ...MD, Importstatus: { Status: 'ok' } }), naa: NAA }), /ingen sluttid/);
    await kaster('for gammel', () => md.hent({ aktive: [H26], leser: leser(), naa: new Date('2026-12-05T07:00:00Z') }), /27 timer gammel.*beholdes/);
    sjekk('akkurat innenfor grensen', (await md.hent({ aktive: [H26], leser: leser(), naa: new Date('2026-12-05T06:00:00Z') })).importert, MD.Importstatus.Slutt);
    // Status leses før noe annet: ingenting er hentet når den feiler.
    const lest = [];
    await kaster('ingenting lest ved gammel import', () => md.hent({ aktive: [H26], leser: leser(MD, lest), naa: new Date('2027-01-01T00:00:00Z') }), /gammel/);
    sjekk('ingen tabeller lest', lest, []);
    await kaster('ingen emner i noen termin', () => md.hent({ aktive: [{ arstall: 2030, betegnelse: 'VÅR', kort: '30V' }], leser: leser(), naa: NAA }), /ingen emner for de aktive/);

    // ---------- 3. samme rader fra begge kildene ----------
    const fraMd = await md.hent({ aktive: [H26, V27], leser: leser(), naa: NAA });
    sjekk('ingen terminer mangler', fraMd.mangler, []);
    const a = transformer(FS_ENHETER, 'G');
    const b = transformer(fraMd.enheter, 'G');
    sjekk('Emner: samme rader', b.emneRader, a.emneRader);
    sjekk('EmneStudenter: samme rader', b.studentRader, a.studentRader);
    sjekk('FilterStudent fra emnene: samme rader', b.filterRader, a.filterRader);
    sjekk('læringsutbyttet kom gjennom', b.emneRader.map(r => r.LU), [LU_MD, '']);
    sjekk('hovedlæreren kom gjennom', JSON.parse(b.emneRader[0].Hovedlarere).map(l => l.EP), ['nh@x.no']);
    const ka = transformerKlasser(FS_KLASSER, 'G');
    const kb = transformerKlasser(fraMd.klasser, 'G');
    sjekk('FilterStudent fra klassene: samme rader', kb.filterRader, ka.filterRader);
    sjekk('klasse- og kullnedtrekkene: samme rader', kb.metaRader, ka.metaRader);
    sjekk('uten klasse og ikke aktiv: utenfor klassen', fraMd.klasser[0].studenterIKlasse.nodes.length, 2);

    // Avvikene som er valgt: første i den sorterte lista, og navnet på koden.
    const [flere] = md.enheterFor(H26, {
        emner: [{ ...felles('26H', 'X', '1', 'X'), CampusKode: 'BERGEN, OSLO', EmnetsStudieprogramKode: 'MA-MIL, MA-SIK', EmnetsStudieprogramNavn: 'Master i militære studier, Master i sikkerhetsstudier' }],
        undervisning: [], laerere: []
    }, new Map([['MA-MIL', 'Master i militære studier']]));
    sjekk('første campus', flere.emne.campuser[0].campus.kode, 'BERGEN');
    sjekk('første program, med navnet slått opp på koden', flere.emne.studieprogramkoblinger[0].studieprogram, { kode: 'MA-MIL', navnAlleSprak: { nb: 'Master i militære studier' } });
    const [ukjent] = md.enheterFor(H26, { emner: [{ ...felles('26H', 'X', '1', 'X'), EmnetsStudieprogramKode: 'A, B', EmnetsStudieprogramNavn: 'Bnavn, Anavn' }], undervisning: [], laerere: [] }, new Map());
    sjekk('flere program uten oppslag: ikke et gjettet navn', ukjent.emne.studieprogramkoblinger[0].studieprogram.navnAlleSprak.nb, '');

    // En termin FHSMasterdata ikke har, meldes, og de andre kommer.
    const delvis = await md.hent({ aktive: [H26, { arstall: 2030, betegnelse: 'VÅR', kort: '30V' }], leser: leser(), naa: NAA });
    sjekk('manglende termin meldes', delvis.mangler, ['30V']);
    sjekk('og de andre kommer', delvis.enheter.length, 1);

    // ---------- 4. wiringen ----------
    const kall = [];
    const sendtInn = {};
    const storeStub = {
        TABELL_EMNER: 'Emner', TABELL_STUDENTER: 'EmneStudenter', TABELL_FILTERSTUDENT: 'FilterStudent',
        filterPk: (fk, fv) => (fv ? `${fk}|${fv}` : fk), trygtNokkelledd: s => s,
        slettAlleIPartisjon: async () => {}, listPartisjoner: async () => [], slettGamleGenerasjoner: async () => 0,
        upsertBatch: async (navn, rader) => { sendtInn[navn] = (sendtInn[navn] || 0) + rader.length; return { lagret: rader.length }; },
        settMetadata: async () => {}
    };
    const fsStub = new Proxy({}, { get: (_, n) => async () => { kall.push(String(n)); throw new Error('FS skal ikke kalles'); } });
    const mdStub = { ...md, fsKilde: () => 'masterdata', hent: async (o) => md.hent({ ...o, leser: leser(), naa: NAA }) };
    const res = await medStubber('../src/lib/refresh-fs.js',
        { './emner-storage': storeStub, './fs-client': fsStub, './fs-fra-masterdata': mdStub, './terminer': { ...require('../src/lib/terminer'), aktiveTerminer: () => [H26, V27] } },
        async (mod) => mod.refreshFS(() => {}));
    sjekk('FS kalles aldri', kall, []);
    sjekk('resultatet sier kilden', res.kilde, 'masterdata');
    sjekk('emnene skrevet', sendtInn.Emner, 2);
    sjekk('klassene kom med i FilterStudent', res.antallKlasseRader, 8);

    // Med FS som kilde er det FS som kalles.
    const fsKall = [];
    const fsEkte = {
        hentTerminer: async (par) => { fsKall.push('hentTerminer'); return new Map(par.map(p => [`${p.arstall}-${p.betegnelse}`, `${p.arstall}-${p.betegnelse}`])); },
        hentUndervisningsenheter: async () => { fsKall.push('hentUndervisningsenheter'); return [FS_ENHETER[0]]; },
        hentKlasser: async () => { fsKall.push('hentKlasser'); return FS_KLASSER; }
    };
    const resFs = await medStubber('../src/lib/refresh-fs.js',
        { './emner-storage': storeStub, './fs-client': fsEkte, './fs-fra-masterdata': { ...md, fsKilde: () => 'fs', hent: async () => { throw new Error('masterdata skal ikke kalles'); } },
            './terminer': { ...require('../src/lib/terminer'), aktiveTerminer: () => [H26] } },
        async (mod) => mod.refreshFS(() => {}));
    sjekk('FS-veien: kilden', resFs.kilde, 'fs');
    sjekk('FS-veien: FS kalles', [...new Set(fsKall)], ['hentTerminer', 'hentUndervisningsenheter', 'hentKlasser']);

    // ---------- 5. kontrakten ----------
    // Hver kolonne koden leser (r.X / e.X / status.X med stor forbokstav),
    // står i KOLONNER. Leser koden en kolonne utenfor kontrakten, er den ikke
    // lovet av FHSMasterdata, og kan forsvinne uten at testen der blir rød.
    const kilde = fs.readFileSync(path.join(__dirname, '..', 'src', 'lib', 'fs-fra-masterdata.js'), 'utf8')
        .split('\n').filter(l => !/^\s*(\/\/|\*|\/\*)/.test(l)).join('\n');
    const lestKolonne = new Set([...kilde.matchAll(/\b(?:r|e|status)\.([A-Z][A-Za-z]+)/g)].map(m => m[1]));
    const iKontrakt = new Set(Object.values(md.KOLONNER).flat());
    sjekk('koden leser bare kolonner i kontrakten', [...lestKolonne].filter(k => !iKontrakt.has(k)).sort(), []);
    sjekk('og lesingen ble funnet', lestKolonne.size > 10, true);

    console.log(`\n${ok} OK, ${feil} feil`);
    process.exit(feil ? 1 : 0);
})().catch(e => {
    console.log('FEIL  testen kastet:', e.message);
    console.log(e.stack);
    process.exit(1);
});
