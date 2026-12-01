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
    // Payloaden kommer fra SWA-plattformen, men skulle den bli manipulert,
    // er det bare userDetails som teller — ikke noe felt som sier «roles».
    sjekk('oppgitte roller ignoreres',
        rollerFor({ userDetails: 'kari@fhs.no', roles: ['admin'], userRoles: ['admin'] }), []);
    sjekk('claims ignoreres',
        rollerFor({ userDetails: 'kari@fhs.no', claims: [{ typ: 'roles', val: 'admin' }] }), []);
}

// ---------- Entra-rollen logges, men gir ingenting (01.12.2026) ----------
//
// Forarbeidet til å flytte admin-kilden til Entra: loggen skal vise rollen
// og et avvik mot ADMIN_UPNS. Tilgangen skal IKKE endres av den ennå.
{
    const { entraRoller, ENTRA_ADMIN_ROLLE } = require('../src/lib/auth');
    sjekk('rollenavnet', ENTRA_ADMIN_ROLLE, 'Skjema.Admin');
    const medRolle = [{ typ: 'name', val: 'Ola' }, { typ: 'roles', val: 'Skjema.Admin' }, { typ: 'roles', val: 'Annet' }];
    sjekk('rollene leses ut av claims', entraRoller(medRolle), ['Annet', 'Skjema.Admin']);
    sjekk('også URI-formen',
        entraRoller([{ typ: 'http://schemas.microsoft.com/ws/2008/06/identity/claims/role', val: 'Skjema.Admin' }]), ['Skjema.Admin']);
    sjekk('ingen claims: tom liste', entraRoller(undefined), []);

    // Rollen alene gir IKKE admin før byttet.
    sjekk('Entra-rollen gir ikke admin ennå',
        rollerFor({ userDetails: 'ukjent@fhs.no', claims: medRolle }), []);

    const L = modul._logglinje;
    sjekk('enige: ingen avvik',
        /AVVIK/.test(L({ userDetails: 'sjef@fhs.no', claims: medRolle }, ['admin'])), false);
    sjekk('enige: rollen står i linja',
        /Entra-roller: Annet, Skjema\.Admin/.test(L({ userDetails: 'sjef@fhs.no', claims: medRolle }, ['admin'])), true);
    sjekk('i lista uten rolle: avvik',
        /AVVIK: i ADMIN_UPNS, men mangler Skjema\.Admin/.test(L({ userDetails: 'sjef@fhs.no', claims: [] }, ['admin'])), true);
    sjekk('rolle uten å stå i lista: avvik',
        /AVVIK: har Skjema\.Admin i Entra, men står ikke i ADMIN_UPNS/.test(L({ userDetails: 'x@fhs.no', claims: medRolle }, [])), true);
    sjekk('vanlig bruker uten rolle: ingen avvik',
        /AVVIK/.test(L({ userDetails: 'x@fhs.no', claims: [{ typ: 'name', val: 'X' }] }, [])), false);
    sjekk('andre claims logges ikke',
        /Ola/.test(L({ userDetails: 'sjef@fhs.no', claims: medRolle }, ['admin'])), false);
}

if (før === undefined) delete process.env.ADMIN_UPNS; else process.env.ADMIN_UPNS = før;

console.log(`\n${ok} OK, ${feil} feil`);
process.exit(feil ? 1 : 0);
