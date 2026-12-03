/**
 * Emner med termin i verdien (03.12.2026).
 *
 * Nedtrekket fra datakilden Emner ga «EK-VK» som verdi. Samme emne finnes i
 * flere terminer, så 26V og 27V fikk lik verdi: valgte man 27V, sto 26V
 * igjen, og studentfilteret på emnet hentet begge terminene.
 *
 * Nå er verdien «Termin|EK-VK», formen studentfilteret er lagret med. Testen
 * kjører de ekte modulene med emnelagringen stubbet, og krever at:
 *
 *   1. delEmneverdi skiller emner fra klasse- og kullnøkler
 *   2. to terminer av samme emne får ulik verdi
 *   3. studentfilteret slår opp akkurat den valgte terminen
 *   4. rolleomfang og rapportens rollefilter fortsatt treffer emnet
 *
 * Kjøres med:  node api/test/emne-termin.test.js
 */
const fs = require('fs');
const path = require('path');

let ok = 0, feil = 0;
function sjekk(navn, faktisk, forventet) {
    const a = JSON.stringify(faktisk), b = JSON.stringify(forventet);
    if (a === b) ok++;
    else { feil++; console.log(`FEIL  ${navn}\n      fikk      ${a}\n      forventet ${b}`); }
}

const emner = require('../src/lib/emner-storage');

// ---------- stubb lagringen (samme modulobjekt som de andre bruker) ----------
const EMNER = [
    { EK: 'MILM2301', VK: '1', EN: 'Militærmakt', Termin: '26V', C: 'SKSK' },
    { EK: 'MILM2301', VK: '1', EN: 'Militærmakt', Termin: '27V', C: 'SKSK' },
    { EK: 'ING2308', VK: '1', EN: 'Ingeniør', Termin: '26H', C: 'SKSK' }
];
const studentkall = [];
emner.hentAlleEmner = async () => EMNER;
emner.hentEmnenokler = async () => Object.fromEntries(EMNER.map(e => [`${e.EK}-${e.VK}`, e.EK]));
emner.hentStudenterForFilter = async (fk, fv) => { studentkall.push(`${fk}:${fv}`); return [{ EP: `${fv}@x.no`, FN: 'A', EN: 'B' }]; };
emner.hentFilterMeta = async () => [];

const { hentDropdownVerdier } = require('../src/lib/oppslag');
const { hentOmfangsalias, finnOmfangsvarianter } = require('../src/lib/omfang');
const { delEmneref } = require('../src/lib/utsending-prefill');

(async () => {
    // ---------- 1. formen ----------
    const d = emner.delEmneverdi;
    sjekk('emne med termin', d('27V|MILM2301-1'), { termin: '27V', emneId: 'MILM2301-1' });
    sjekk('liten bokstav i terminen', d('27v|MILM2301-1').termin, '27V');
    sjekk('uten termin', d('MILM2301-1'), { termin: '', emneId: 'MILM2301-1' });
    sjekk('klassenøkkel er ikke et emne', d('EA|26H|EA 26').termin, '');
    sjekk('kullnøkkel er ikke et emne', d('EA|26H').termin, '');
    sjekk('utsendingsprefill bruker samme regel', delEmneref('26H|CBU1503-1'), d('26H|CBU1503-1'));

    // ---------- 2. to terminer, to verdier ----------
    const valg = await hentDropdownVerdier('Emner', '', '=', '');
    const verdier = valg.map(v => v.Verdi);
    sjekk('hver termin har sin verdi', verdier, ['26V|MILM2301-1', '27V|MILM2301-1', '26H|ING2308-1']);
    sjekk('ingen like verdier i nedtrekket', new Set(verdier).size, verdier.length);

    // ---------- 3. studentfilteret slår opp den valgte terminen ----------
    studentkall.length = 0;
    await hentDropdownVerdier('Studenter', 'Emne', '=', '27V|MILM2301-1');
    sjekk('Studenter{Emne}: bare 27V', studentkall, ['EK:27V|MILM2301-1']);
    studentkall.length = 0;
    await hentDropdownVerdier('Personer', 'EmneStudenter', '=', '27V|MILM2301-1');
    sjekk('Personer{EmneStudenter}: bare 27V', studentkall, ['EK:27V|MILM2301-1']);

    // ---------- 4. rolleomfang og rapportfilter ----------
    sjekk('rollealias: hele verdien, nøkkelen og emnekoden',
        await hentOmfangsalias('27V|MILM2301-1'), ['27V|MILM2301-1', 'MILM2301-1', 'MILM2301']);
    sjekk('uten termin som før', await hentOmfangsalias('MILM2301-1'), ['MILM2301-1', 'MILM2301']);
    const varianter = await finnOmfangsvarianter(['MILM2301']);
    sjekk('rollefilter treffer svaret med termin', varianter.includes('27V|MILM2301-1'), true);
    sjekk('også eldre terminer', varianter.includes('22H|MILM2301-1'), true);
    sjekk('og svaret uten termin', varianter.includes('MILM2301-1'), true);
    sjekk('ikke et annet emne', varianter.some(v => v.includes('ING2308')), false);
    const fraTermin = await finnOmfangsvarianter(['27V|MILM2301-1']);
    sjekk('omfang skrevet med termin finner emnet', fraTermin.includes('MILM2301'), true);

    // hentEmne leser terminen ut av verdien med den samme regelen.
    const kilde = fs.readFileSync(path.join(__dirname, '..', 'src', 'lib', 'emner-storage.js'), 'utf8');
    const hent = kilde.slice(kilde.indexOf('async function hentEmne'), kilde.indexOf('async function hentEmne') + 600);
    sjekk('hentEmne bruker delEmneverdi', /delEmneverdi\(emneId\)/.test(hent), true);

    console.log(`\n${ok} OK, ${feil} feil`);
    process.exit(feil ? 1 : 0);
})().catch(e => { console.log('TESTEN KRASJET:', e.stack); process.exit(1); });
