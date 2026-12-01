/**
 * Tester for rollekilden SWA kaller ved innlogging.
 *
 * Rollen «admin» i staticwebapp.config.json er en SWA-rolle. Den har ingenting
 * med ADMIN_UPNS å gjøre før dette endepunktet knytter dem sammen — og uten
 * det har ingen rollen, så ruter som krever den er stengt for alle. Det skjedde
 * 02.09.2026: da konfigurasjonen omsider trådte i kraft, ble /admin.html
 * utilgjengelig også for administratorene.
 *
 * Den motsatte feilen er verre: gir denne funksjonen «admin» til feil person,
 * åpnes admin-panelet for dem. Derfor testes begge retninger.
 *
 * Kjøres med:  node api/test/roller-swa.test.js
 */
// `@azure/functions` stubbes, som i de andre rutetestene. Til 01.12.2026
// hoppet testen over seg selv uten pakken — altså i deploy-steget, som kjører
// uten node_modules — og en sikkerhetstest som ikke kjører, beviser ingenting.
const Module = require('module');
const ekteLast = Module._load;
Module._load = function (forespurt, ...rest) {
    if (forespurt === '@azure/functions') return { app: { http() {} } };
    return ekteLast.call(this, forespurt, ...rest);
};
let modul = null;
try { modul = require('../src/functions/roller-swa'); } finally { Module._load = ekteLast; }

let ok = 0, feil = 0;
function sjekk(navn, faktisk, forventet) {
    const a = JSON.stringify(faktisk), b = JSON.stringify(forventet);
    if (a === b) ok++;
    else { feil++; console.log(`FEIL  ${navn}\n      fikk      ${a}\n      forventet ${b}`); }
}

const rollerFor = modul._rollerFor;

const før = process.env.ADMIN_UPNS;
process.env.ADMIN_UPNS = 'sjef@fhs.no, nestsjef@fhs.no';

// ---------- admin får rollen ----------
{
    sjekk('admin', rollerFor({ userDetails: 'sjef@fhs.no' }), ['admin']);
    sjekk('andre admin i lista', rollerFor({ userDetails: 'nestsjef@fhs.no' }), ['admin']);
    // erAdmin sammenligner i lowercase — innlogging kan gi hvilken som helst kasus.
    sjekk('ulik kasus', rollerFor({ userDetails: 'Sjef@FHS.no' }), ['admin']);
}

// ---------- alle andre får ingenting ----------
{
    sjekk('vanlig bruker', rollerFor({ userDetails: 'kari@fhs.no' }), []);
    sjekk('tom userDetails', rollerFor({ userDetails: '' }), []);
    sjekk('userDetails mangler', rollerFor({}), []);
    sjekk('ingen payload', rollerFor(null), []);
    sjekk('undefined', rollerFor(undefined), []);
}

// ---------- ingen snarveier inn ----------
{
    // Delstrenger og lignende adresser skal ikke treffe.
    sjekk('prefiks er ikke nok', rollerFor({ userDetails: 'sjef@fhs.no.example.com' }), []);
    sjekk('suffiks er ikke nok', rollerFor({ userDetails: 'ikke-sjef@fhs.no' }), []);
    sjekk('tom liste i env', (() => {
        const gammel = process.env.ADMIN_UPNS;
        process.env.ADMIN_UPNS = '';
        const r = rollerFor({ userDetails: 'sjef@fhs.no' });
        process.env.ADMIN_UPNS = gammel;
        return r;
    })(), []);
}

// ---------- klienten bestemmer ikke ----------
{
    // Payloaden kommer fra SWA-plattformen; ruta svarer 404 utenfra (målt i
    // prod 01.12.2026). Likevel: bare userDetails og den ENE app-rollen
    // `Skjema.Admin` teller — ikke felt som sier «roles», og ikke en
    // rolle som bare heter «admin».
    sjekk('oppgitte roller ignoreres',
        rollerFor({ userDetails: 'kari@fhs.no', roles: ['admin'], userRoles: ['admin'] }), []);
    sjekk('en rolle-claim som heter «admin» gir ingenting',
        rollerFor({ userDetails: 'kari@fhs.no', claims: [{ typ: 'roles', val: 'admin' }] }), []);
    sjekk('skjema.admin med feil kasus gir ingenting',
        rollerFor({ userDetails: 'kari@fhs.no', claims: [{ typ: 'roles', val: 'skjema.admin' }] }), []);
}

// ---------- Entra-rollen gir admin (01.12.2026) ----------
//
// Kilden flyttes fra ADMIN_UPNS til app-rollen `Skjema.Admin`. I overgangen
// gir begge admin; loggen sier AVVIK for den som BARE står i lista — det er
// den som mister tilgangen når lista tømmes.
{
    const { entraRoller, ENTRA_ADMIN_ROLLE } = require('../src/lib/auth');
    sjekk('rollenavnet', ENTRA_ADMIN_ROLLE, 'Skjema.Admin');
    const medRolle = [{ typ: 'name', val: 'Ola' }, { typ: 'roles', val: 'Skjema.Admin' }, { typ: 'roles', val: 'Annet' }];
    sjekk('rollene leses ut av claims', entraRoller(medRolle), ['Annet', 'Skjema.Admin']);
    sjekk('også URI-formen',
        entraRoller([{ typ: 'http://schemas.microsoft.com/ws/2008/06/identity/claims/role', val: 'Skjema.Admin' }]), ['Skjema.Admin']);
    sjekk('ingen claims: tom liste', entraRoller(undefined), []);

    sjekk('Entra-rollen gir admin', rollerFor({ userDetails: 'ukjent@fhs.no', claims: medRolle }), ['admin']);
    sjekk('også med tom ADMIN_UPNS', (() => {
        const gammel = process.env.ADMIN_UPNS;
        process.env.ADMIN_UPNS = '';
        try { return rollerFor({ userDetails: 'ukjent@fhs.no', claims: medRolle }); }
        finally { process.env.ADMIN_UPNS = gammel; }
    })(), ['admin']);
    sjekk('men ikke uten userDetails', rollerFor({ claims: medRolle }), []);

    const L = modul._logglinje;
    sjekk('begge kilder: ingen avvik',
        /AVVIK/.test(L({ userDetails: 'sjef@fhs.no', claims: medRolle }, ['admin'])), false);
    sjekk('rollen står i linja',
        /Entra-roller: Annet, Skjema\.Admin/.test(L({ userDetails: 'sjef@fhs.no', claims: medRolle }, ['admin'])), true);
    sjekk('bare i lista: avvik',
        /AVVIK: admin bare via ADMIN_UPNS, mangler Skjema\.Admin/.test(L({ userDetails: 'sjef@fhs.no', claims: [] }, ['admin'])), true);
    sjekk('bare Entra: ingen avvik — det er målet',
        /AVVIK/.test(L({ userDetails: 'x@fhs.no', claims: medRolle }, ['admin'])), false);
    sjekk('vanlig bruker uten rolle: ingen avvik',
        /AVVIK/.test(L({ userDetails: 'x@fhs.no', claims: [{ typ: 'name', val: 'X' }] }, [])), false);
    sjekk('andre claims logges ikke',
        /Ola/.test(L({ userDetails: 'sjef@fhs.no', claims: medRolle }, ['admin'])), false);
}

// ---------- erAdmin(request): rollen fra innloggingen, per forespørsel ----------
{
    const { erAdmin } = require('../src/lib/auth');
    const req = (upn, roller) => ({ headers: { get: (h) =>
        h.toLowerCase() === 'x-ms-client-principal'
            ? Buffer.from(JSON.stringify({ userDetails: upn, userRoles: roller })).toString('base64') : null } });
    sjekk('SWA-rollen admin gir admin', erAdmin(req('kari@fhs.no', ['authenticated', 'admin'])), true);
    sjekk('ADMIN_UPNS gir admin i overgangen', erAdmin(req('sjef@fhs.no', ['authenticated'])), true);
    sjekk('ingen av dem: nei', erAdmin(req('kari@fhs.no', ['authenticated'])), false);
    sjekk('uten principal: nei', erAdmin({ headers: { get: () => null } }), false);
    // Et glemt kall med UPN skal bli en tydelig feil, ikke et stille nei.
    const kast = (f) => { try { f(); return 'nei'; } catch (e) { return e instanceof TypeError ? 'TypeError' : 'annet'; } };
    sjekk('UPN i stedet for request kaster', kast(() => erAdmin('sjef@fhs.no')), 'TypeError');
    sjekk('undefined kaster', kast(() => erAdmin(undefined)), 'TypeError');
}

// ---------- ingen kaller erAdmin med noe annet enn forespørselen ----------
{
    const fs = require('fs');
    const path = require('path');
    const { utenKommentarer } = require('../../scripts/test-kilde.js');
    const rot = path.join(__dirname, '..', 'src');
    const filer = [];
    (function gå(d) {
        for (const e of fs.readdirSync(d, { withFileTypes: true })) {
            const p = path.join(d, e.name);
            if (e.isDirectory()) gå(p); else if (e.name.endsWith('.js')) filer.push(p);
        }
    })(rot);
    const feilKall = [];
    for (const f of filer) {
        const kode = utenKommentarer(fs.readFileSync(f, 'utf8'));
        for (const m of kode.matchAll(/(?<![\w.'"`])erAdmin\(([^)]*)\)/g)) {
            if (/function\s+erAdmin\s*$/.test(kode.slice(Math.max(0, m.index - 20), m.index))) continue;
            if (!['request', 'tilgangsKilde'].includes(m[1].trim())) feilKall.push(`${path.relative(rot, f)}: erAdmin(${m[1]})`);
        }
    }
    sjekk('alle kall til erAdmin tar request', feilKall, []);

    // Der identiteten byttes til mottakeren av en sak-lenke, skal
    // tilgangssjekkene se forespørselen UTEN SWA-roller. Ellers får en
    // innlogget administrator som åpner lenken, se saken som admin.
    const bytter = [];
    for (const f of filer) {
        const kode = utenKommentarer(fs.readFileSync(f, 'utf8'));
        for (const m of kode.matchAll(/upn = sak\.mottaker;([^\n]*\n[^\n]*)/g)) {
            bytter.push([path.relative(rot, f), /tilgangsKilde = utenSwaRoller\(request\);/.test(m[1])]);
        }
    }
    sjekk('fant stedene identiteten byttes', bytter.length >= 2, true);
    sjekk('alle bytter også tilgangskilden', bytter.filter(([, ok]) => !ok).map(([f]) => f), []);
}

// ---------- utenSwaRoller: lenke-identiteten er ikke admin ----------
{
    const { erAdmin, utenSwaRoller } = require('../src/lib/auth');
    const adminReq = { headers: { get: (h) => {
        const k = h.toLowerCase();
        if (k === 'x-ms-client-principal') return Buffer.from(JSON.stringify({ userDetails: 'sjef@fhs.no', userRoles: ['authenticated', 'admin'] })).toString('base64');
        if (k === 'x-sak-token') return 'tok';
        return null;
    } } };
    sjekk('innlogget admin er admin', erAdmin(adminReq), true);
    sjekk('men ikke via en sak-lenke', erAdmin(utenSwaRoller(adminReq)), false);
    sjekk('andre headere følger med', utenSwaRoller(adminReq).headers.get('x-sak-token'), 'tok');
}

if (før === undefined) delete process.env.ADMIN_UPNS; else process.env.ADMIN_UPNS = før;

console.log(`\n${ok} OK, ${feil} feil`);
process.exit(feil ? 1 : 0);
