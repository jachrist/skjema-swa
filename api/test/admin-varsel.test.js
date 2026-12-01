/**
 * Hvem nøkkelkalenderens varsler går til (01.12.2026).
 *
 * Til nå gikk de til ADMIN_UPNS — samme liste som ga admin-tilgang. Admin
 * flyttes til Entra-rollen Skjema.Admin, og lista skal tømmes. Varslene må
 * da ha sin egen mottakerliste, ellers stopper de den dagen lista tømmes.
 *
 * Kjøres med:  node api/test/admin-varsel.test.js
 */
let ok = 0, feil = 0;
function sjekk(navn, faktisk, forventet) {
    const a = JSON.stringify(faktisk), b = JSON.stringify(forventet);
    if (a === b) ok++;
    else { feil++; console.log(`FEIL  ${navn}\n      fikk      ${a}\n      forventet ${b}`); }
}

const { varselMottakere } = require('../src/lib/nokkelkalender-jobb');

sjekk('egen liste brukes',
    varselMottakere({ ADMIN_VARSEL_EPOST: 'a@x.no, b@x.no', ADMIN_UPNS: 'c@x.no' }),
    { kilde: 'ADMIN_VARSEL_EPOST', adresser: ['a@x.no', 'b@x.no'] });
sjekk('uten egen liste: ADMIN_UPNS i overgangen',
    varselMottakere({ ADMIN_UPNS: 'c@x.no' }), { kilde: 'ADMIN_UPNS', adresser: ['c@x.no'] });
sjekk('tom egen liste teller ikke',
    varselMottakere({ ADMIN_VARSEL_EPOST: ' , ', ADMIN_UPNS: 'c@x.no' }).kilde, 'ADMIN_UPNS');
sjekk('ingen av dem: ingen mottakere, og kilden er null',
    varselMottakere({}), { kilde: null, adresser: [] });
// Den dagen ADMIN_UPNS tømmes, skal varslene fortsatt gå.
sjekk('tømt ADMIN_UPNS: varslene går til den egne lista',
    varselMottakere({ ADMIN_VARSEL_EPOST: 'a@x.no', ADMIN_UPNS: '' }).adresser, ['a@x.no']);

// Jobben bruker regelen — ikke en egen lesing av ADMIN_UPNS.
const fs = require('fs');
const path = require('path');
const { utenKommentarer } = require('../../scripts/test-kilde.js');
const jobb = utenKommentarer(fs.readFileSync(path.join(__dirname, '..', 'src', 'lib', 'nokkelkalender-jobb.js'), 'utf8'));
const iJobben = jobb.slice(jobb.indexOf('async function kjorNokkelsjekk'), jobb.indexOf('function varselMottakere'));
sjekk('jobben spør regelen', /varselMottakere\(\)/.test(iJobben), true);
sjekk('og leser ikke ADMIN_UPNS selv', /ADMIN_UPNS/.test(iJobben.replace(/'[^']*'/g, "''")), false);

console.log(`\n${ok} OK, ${feil} feil`);
process.exit(feil ? 1 : 0);
