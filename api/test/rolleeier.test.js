/**
 * Rolleeiere (10.12.2026, docs/VURDERING-ROLLEEIERE.md).
 *
 *   1. regelen: eideRoller og forvalterSom, med rollene som ikke kan delegeres
 *   2. rutene i functions/roller.js, gjennom de ekte handlerne:
 *      leggtil, fjern, slett, import og mine
 *   3. vakten: hver skrivende rute spør forvalterSom eller erAdmin
 *   4. beskrivRoller: omfang, Team og «brukes i»
 *   5. omdøping flytter eierskapet
 *   6. diagnosen: Rolleeier gir ikke tilgang i en skjematype
 *
 * Kjøres med:  node api/test/rolleeier.test.js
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

delete process.env.ADMIN_UPNS;

// ---------- rollene, i minnet, i formen roller-storage gir dem ----------
let RADER;
const nullstill = () => {
    RADER = [
        { Rolle: 'Rolleeier', Omfang: 'Veileder', UPN: 'eier@fhs.no', Kilde: 'manuell' },
        { Rolle: 'Rolleeier', Omfang: 'Skjemaskaper', UPN: 'eier@fhs.no', Kilde: 'manuell' },
        { Rolle: 'Rolleeier', Omfang: 'Rolleeier', UPN: 'eier@fhs.no', Kilde: 'manuell' },
        { Rolle: 'Veileder', Omfang: 'A', UPN: 'v1@fhs.no', Kilde: 'manuell' },
        { Rolle: 'Veileder', Omfang: 'B', UPN: 'v2@fhs.no', Kilde: 'import' },
        { Rolle: 'Sjef', Omfang: 'Cyber', UPN: 's@fhs.no', Kilde: 'import' }
    ];
};
nullstill();
const skrevet = [];
const rs = require('../src/lib/roller-storage');
rs.hentInnehavere = async (streng) => {
    const { rolle, omfang } = rs.delRolleStreng(streng);
    return RADER.filter(r => r.Rolle === rolle && (!omfang || r.Omfang === omfang));
};
rs.hentAlle = async () => RADER.map(r => ({ ...r }));
// Samme regel som den ekte: UPN uten hensyn til store bokstaver, tomt omfang tas ikke med.
rs.hentOmfangForBruker = async (rolle, upn) => [...new Set(RADER
    .filter(r => r.Rolle === rolle && r.UPN === String(upn).toLowerCase() && r.Omfang).map(r => r.Omfang))];
rs.leggTilInnehaver = async (r) => { skrevet.push({ op: 'leggtil', ...r }); };
rs.fjernInnehaver = async (r) => { skrevet.push({ op: 'fjern', ...r }); return true; };
rs.slettRolle = async (r) => { skrevet.push({ op: 'slett', ...r }); return { slettet: 1 }; };
rs.utforBatch = async (b) => { skrevet.push({ op: 'batch', antall: b.skriv.length + b.slett.length }); return { transaksjoner: 1 }; };
const hendelser = require('../src/lib/hendelser-storage');
const logget = [];
hendelser.logg = (h) => { logget.push(h); };

const re = require('../src/lib/rolleeier');

// ---------- handlerne, med @azure/functions stubbet ----------
const handlere = {};
{
    const ekte = Module._load;
    Module._load = function (forespurt, ...r) {
        if (forespurt === '@azure/functions') return { app: { http(n, o) { handlere[n] = o.handler; } } };
        return ekte.call(this, forespurt, ...r);
    };
    try { require('../src/functions/roller'); } finally { Module._load = ekte; }
}
const principal = (upn, roller = ['authenticated']) =>
    Buffer.from(JSON.stringify({ userDetails: upn, userRoles: roller })).toString('base64');
const forespørsel = (upn, { body, query = {}, roller, formData } = {}) => ({
    headers: { get: (n) => (n.toLowerCase() === 'x-ms-client-principal' && upn ? principal(upn, roller) : null) },
    query: { get: (n) => query[n] ?? null },
    json: async () => body,
    formData: async () => formData
});
const kall = async (navn, upn, opt) => {
    skrevet.length = 0;
    const svar = await handlere[navn](forespørsel(upn, opt), { log() {} });
    return { status: svar.status || 200, body: svar.jsonBody };
};
const ADMIN = { roller: ['authenticated', 'admin'] };
const fil = (tekst, navn = 'roller.csv') => ({
    get: (n) => (n === 'fil' ? { name: navn, arrayBuffer: async () => Buffer.from(tekst, 'utf8') } : null)
});

(async () => {
    // ---------- 1. regelen ----------
    sjekk('eideRoller: uten Rolleeier og Skjemaskaper', await re.eideRoller('eier@fhs.no'), ['Veileder']);
    sjekk('eideRoller: store bokstaver i UPN-en', await re.eideRoller('EIER@fhs.no'), ['Veileder']);
    sjekk('eideRoller: ingen', await re.eideRoller('annen@fhs.no'), []);
    const som = (upn, rolle, opt) => re.forvalterSom(forespørsel(upn, opt), rolle);
    sjekk('forvalterSom: eier', await som('eier@fhs.no', 'Veileder'), 'eier');
    sjekk('forvalterSom: ikke eier', await som('eier@fhs.no', 'Sjef'), null);
    sjekk('forvalterSom: Skjemaskaper kan ikke delegeres', await som('eier@fhs.no', 'Skjemaskaper'), null);
    sjekk('forvalterSom: Rolleeier kan ikke delegeres', await som('eier@fhs.no', 'Rolleeier'), null);
    sjekk('forvalterSom: admin, også Rolleeier', await som('admin@fhs.no', 'Rolleeier', ADMIN), 'admin');
    sjekk('forvalterSom: ikke innlogget', await som(null, 'Veileder'), null);
    sjekk('forvalterSom: tom rolle', await som('eier@fhs.no', ''), null);

    // ---------- 2. rutene ----------
    // leggtil
    let r = await kall('rollerLeggTil', 'eier@fhs.no', { body: { Rolle: 'Veileder', Omfang: 'C', UPN: 'ny@fhs.no', Kilde: 'import' } });
    sjekk('leggtil: eier i egen rolle, nytt omfang', r.status, 200);
    sjekk('leggtil: eieren skriver alltid manuell', skrevet[0]?.Kilde, 'manuell');
    sjekk('leggtil: hendelsen sier at det var en eier', logget.at(-1)?.Detaljer?.somEier, true);
    r = await kall('rollerLeggTil', 'eier@fhs.no', { body: { Rolle: 'Sjef', Omfang: 'Cyber', UPN: 'ny@fhs.no' } });
    sjekk('leggtil: annen rolle avvises, og ingenting skrives', [r.status, skrevet.length], [403, 0]);
    r = await kall('rollerLeggTil', 'eier@fhs.no', { body: { Rolle: 'Rolleeier', Omfang: 'Sjef', UPN: 'eier@fhs.no' } });
    sjekk('leggtil: eieren kan ikke gjøre seg til eier av mer', [r.status, skrevet.length], [403, 0]);
    r = await kall('rollerLeggTil', 'eier@fhs.no', { body: { Rolle: 'Skjemaskaper', UPN: 'ny@fhs.no' } });
    sjekk('leggtil: Skjemaskaper avvises selv med eierrad', [r.status, skrevet.length], [403, 0]);
    r = await kall('rollerLeggTil', 'admin@fhs.no', { ...ADMIN, body: { Rolle: 'Rolleeier', Omfang: 'Sjef', UPN: 'eier@fhs.no' } });
    sjekk('leggtil: admin utnevner eiere', [r.status, skrevet[0]?.Rolle, logget.at(-1)?.Detaljer?.somEier], [200, 'Rolleeier', false]);
    r = await kall('rollerLeggTil', null, { body: { Rolle: 'Veileder', UPN: 'x@fhs.no' } });
    sjekk('leggtil: ikke innlogget', r.status, 401);

    // fjern
    r = await kall('rollerFjern', 'eier@fhs.no', { body: { Rolle: 'Veileder', Omfang: 'A', UPN: 'v1@fhs.no' } });
    sjekk('fjern: eier', [r.status, skrevet[0]?.op], [200, 'fjern']);
    r = await kall('rollerFjern', 'eier@fhs.no', { body: { Rolle: 'Sjef', Omfang: 'Cyber', UPN: 's@fhs.no' } });
    sjekk('fjern: annen rolle avvises', [r.status, skrevet.length], [403, 0]);

    // slett
    r = await kall('rollerSlett', 'eier@fhs.no', { body: { Rolle: 'Veileder', Omfang: 'A' } });
    sjekk('slett: eier sletter ett omfang', [r.status, skrevet[0]?.Omfang], [200, 'A']);
    r = await kall('rollerSlett', 'eier@fhs.no', { body: { Rolle: 'Veileder', Omfang: '' } });
    sjekk('slett: tomt omfang er ett omfang', r.status, 200);
    r = await kall('rollerSlett', 'eier@fhs.no', { body: { Rolle: 'Veileder' } });
    sjekk('slett: eier kan ikke slette hele rollen', [r.status, skrevet.length], [403, 0]);
    r = await kall('rollerSlett', 'eier@fhs.no', { body: { Rolle: 'Sjef', Omfang: 'Cyber' } });
    sjekk('slett: annen rolle avvises', [r.status, skrevet.length], [403, 0]);
    r = await kall('rollerSlett', 'admin@fhs.no', { ...ADMIN, body: { Rolle: 'Veileder' } });
    sjekk('slett: admin sletter hele rollen', [r.status, skrevet[0]?.Omfang], [200, null]);

    // import
    const egen = 'Rolle;Omfang;UPN\nVeileder;A;v1@fhs.no\nVeileder;C;ny@fhs.no\n';
    r = await kall('rollerImport', 'eier@fhs.no', { formData: fil(egen) });
    sjekk('import: eier, egne roller, forhåndsvisning', [r.status, r.body?.status, r.body?.sammendrag?.leggTil], [200, 'forhandsvisning', 1]);
    r = await kall('rollerImport', 'eier@fhs.no', { formData: { get: (n) => (n === 'bekreft' ? 'true' : fil(egen).get(n)) } });
    sjekk('import: eier, bekreftet', [r.status, skrevet[0]?.op, logget.at(-1)?.Detaljer?.somEier], [200, 'batch', true]);
    const blandet = 'Rolle;Omfang;UPN\nVeileder;A;v1@fhs.no\nSjef;Cyber;x@fhs.no\n';
    r = await kall('rollerImport', 'eier@fhs.no', { formData: { get: (n) => (n === 'bekreft' ? 'true' : fil(blandet).get(n)) } });
    sjekk('import: én rad utenfor eierskapet stopper hele fila', [r.status, r.body?.roller, skrevet.length], [403, ['Sjef'], 0]);
    const eierskap = 'Rolle;Omfang;UPN\nRolleeier;Sjef;eier@fhs.no\n';
    r = await kall('rollerImport', 'eier@fhs.no', { formData: fil(eierskap) });
    sjekk('import: eier kan ikke importere eierskap', r.status, 403);
    r = await kall('rollerImport', 'annen@fhs.no', { formData: fil(egen) });
    sjekk('import: verken admin eller eier', [r.status, r.body?.melding], [403, 'Krever admin eller rolleeier']);
    r = await kall('rollerImport', 'admin@fhs.no', { ...ADMIN, formData: fil(blandet) });
    sjekk('import: admin importerer alt', [r.status, r.body?.status], [200, 'forhandsvisning']);

    // mine
    r = await kall('rollerMine', 'eier@fhs.no', { query: { kort: 'true' } });
    sjekk('mine kort: bare navnene', r.body?.roller, [{ Rolle: 'Veileder' }]);
    r = await kall('rollerMine', 'annen@fhs.no');
    sjekk('mine: ingen roller', r.body?.roller, []);
    r = await kall('rollerMine', null);
    sjekk('mine: ikke innlogget', r.status, 401);

    // ---------- 3. vakten ----------
    // Hver rute som ikke er GET, må spørre forvalterSom eller erAdmin før den
    // skriver. Neste rute som legges til, kan ikke glippe uten at dette blir rødt.
    const kilde = fs.readFileSync(path.join(__dirname, '..', 'src', 'functions', 'roller.js'), 'utf8');
    const ruter = kilde.split(/\napp\.http\('/).slice(1).map(b => ({ navn: b.slice(0, b.indexOf("'")), kropp: b }));
    const uvoktet = ruter.filter(r => !/methods: \['GET'\]/.test(r.kropp))
        .filter(r => !/rolleeier\.forvalterSom\(|erAdmin\(request\)/.test(r.kropp)).map(r => r.navn);
    sjekk('vakten: alle skrivende ruter spør', uvoktet, []);
    sjekk('vakten: fant de skrivende rutene', ruter.filter(r => !/methods: \['GET'\]/.test(r.kropp)).length >= 6, true);

    // ---------- 4. beskrivRoller ----------
    const beskrevet = await re.beskrivRoller(['Veileder'], {
        grupper: { hentAlle: async () => [{ Rolle: 'Veileder', Omfang: 'A', Team: 'team-1' }, { Rolle: 'Veileder', Omfang: 'B', Team: '' }, { Rolle: 'Sjef', Omfang: 'Cyber', Team: 'team-2' }] },
        skjematyper: { hentAlleSkjematyper: async () => [
            { id: '1', navn: 'Søknad', JSON: { Behandling: [{ Roller: ['Veileder(A)'] }] } },
            { id: '2', navn: 'Annet', JSON: { Behandling: [{ Roller: ['Sjef'] }] } }
        ] },
        rapporter: { hentAlleRapporttyper: async () => [{ id: 'r1', navn: 'Oversikt', JSON: { Tilgang: { Roller: ['Veileder'] } } }] }
    });
    sjekk('beskriv: omfangene', beskrevet[0].Omfang.map(o => `${o.Omfang}:${o.Innehavere.length}`), ['A:1', 'B:1']);
    sjekk('beskriv: kilden følger med', beskrevet[0].Omfang[1].Innehavere[0].Kilde, 'import');
    sjekk('beskriv: Team-koblingen', beskrevet[0].Team, [{ Omfang: 'A', Team: 'team-1' }]);
    sjekk('beskriv: brukes i', beskrevet[0].BrukesI.map(b => `${b.Type}:${b.Navn}`), ['skjematype:Søknad', 'rapport:Oversikt']);

    // ---------- 5. omdøping ----------
    const om = require('../src/lib/rolle-omdoping');
    sjekk('omdøping: Rolleeier er reservert', om.RESERVERTE.includes('Rolleeier'), true);
    sjekk('omdøping: Rolleeier kan ikke gis nytt navn', !!om.valider({ type: 'navn', fra: 'Rolleeier', til: 'Eier' }), true);
    nullstill();
    const plan = om.planMedlemskap(RADER, { type: 'navn', fra: 'Veileder', til: 'Rettleder' });
    sjekk('omdøping: eierskapet følger med',
        plan.skriv.filter(r => r.Rolle === 'Rolleeier').map(r => `${r.Omfang}|${r.UPN}`), ['Rettleder|eier@fhs.no']);
    sjekk('omdøping: det gamle eierskapet slettes',
        plan.slett.some(r => r.Rolle === 'Rolleeier' && r.Omfang === 'Veileder'), true);
    sjekk('omdøping: andre eierskap røres ikke',
        plan.slett.some(r => r.Rolle === 'Rolleeier' && r.Omfang !== 'Veileder'), false);
    const omfangsplan = om.planMedlemskap(RADER, { type: 'omfang', rolle: 'Veileder', fra: 'A', til: 'X' });
    sjekk('omdøping av omfang rører ikke eierskapet', omfangsplan.slett.some(r => r.Rolle === 'Rolleeier'), false);

    // ---------- 6. diagnosen ----------
    const { diagnoser } = require('../src/lib/skjematype-diagnose');
    const koder = async (def) => (await diagnoser(def, { antallInnehavere: async () => 1 })).funn
        .filter(f => f.kode === 'rolle.rolleeier').length;
    sjekk('diagnose: Rolleeier i publikum er feil', await koder({ Publikum: { Roller: ['Rolleeier(Veileder)'] } }), 1);
    sjekk('diagnose: Rolleeier som behandler er feil', await koder({ Behandling: [{ Steg: 1, Roller: ['Rolleeier'] }] }), 1);
    sjekk('diagnose: en vanlig rolle er greit', await koder({ Publikum: { Roller: ['Veileder'] } }), 0);

    console.log(`\n${ok} OK, ${feil} feil`);
    process.exit(feil ? 1 : 0);
})().catch(e => { console.log('TESTEN KRASJET:', e.stack); process.exit(1); });
