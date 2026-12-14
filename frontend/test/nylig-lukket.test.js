/**
 * «Nylig lukket» i oppgavelista: punkter lukket i løpet av de to siste
 * arbeidsdagene (js/arbeidsdager.js), vist med filteret i admin.html.
 *
 * Det som kan gå galt uten at noen ser det:
 *
 *   **Helgen og helligdagene telles som arbeidsdager.** Da viser «Nylig
 *   lukket» etter jul bare det som ble lukket 25. og 26. desember — ingenting.
 *
 *   **Påsken regnes feil.** Den flytter seg hvert år, og fem helligdager
 *   henger på den.
 *
 *   **Filteret tar med åpne punkter**, eller punkter som er gjenåpnet: da er
 *   `Ferdig` tømt, men det gamle tidspunktet kunne ha stått igjen.
 *
 * Kjøres med:  node frontend/test/nylig-lukket.test.js
 */
const fs = require('fs');
const path = require('path');
const { pathToFileURL } = require('url');

let ok = 0, feil = 0;
function sjekk(navn, faktisk, forventet) {
    const a = JSON.stringify(faktisk), b = JSON.stringify(forventet);
    if (a === b) ok++;
    else { feil++; console.log(`FEIL  ${navn}\n      fikk      ${a}\n      forventet ${b}`); }
}

const dag = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
const lokal = (s, t = 12) => { const [y, m, d] = s.split('-').map(Number); return new Date(y, m - 1, d, t); };

async function kjor() {
    const modul = pathToFileURL(path.join(__dirname, '..', 'js', 'arbeidsdager.js')).href;
    const { paaskedag, erArbeidsdag, nyligFra } = await import(modul);

    // ---------- påsken ----------
    // Kjente datoer for første påskedag.
    for (const [aar, fasit] of [[2024, [2, 31]], [2025, [3, 20]], [2026, [3, 5]], [2027, [2, 28]], [2038, [3, 25]]]) {
        sjekk(`påskedag ${aar}`, paaskedag(aar), fasit);
    }

    // ---------- arbeidsdager ----------
    const fridager = ['2027-01-01', '2027-03-25', '2027-03-26', '2027-03-28', '2027-03-29',
        '2027-05-01', '2027-05-17', '2027-05-06', '2027-05-16', '2027-05-17', '2026-12-25', '2026-12-26',
        // 2025: julen på torsdag og fredag, så 2. juledag faller på en hverdag.
        '2025-12-25', '2025-12-26',
        // Fredag 1. mai 2026: 1. mai 2027 er en lørdag og prøver ingenting.
        '2026-05-01',
        // 17. mai 2027 er også 2. pinsedag; 2028 er en vanlig onsdag.
        '2028-05-17',
        // 2. pinsedag 2026 (25. mai). I 2027 faller den på 17. mai.
        '2026-05-25'];
    sjekk('helligdagene er ikke arbeidsdager', fridager.filter(d => erArbeidsdag(lokal(d))), []);
    sjekk('lørdag og søndag er ikke arbeidsdager', [erArbeidsdag(lokal('2026-12-12')), erArbeidsdag(lokal('2026-12-13'))], [false, false]);
    sjekk('vanlige hverdager er arbeidsdager',
        ['2026-12-14', '2026-12-18', '2026-12-23', '2026-12-28', '2027-05-18'].map(d => erArbeidsdag(lokal(d))), [true, true, true, true, true]);

    // ---------- de to siste arbeidsdagene ----------
    sjekk('onsdag: tirsdag og onsdag', dag(nyligFra(lokal('2026-12-16'))), '2026-12-15');
    sjekk('mandag: fredag og mandag', dag(nyligFra(lokal('2026-12-14'))), '2026-12-11');
    sjekk('lørdag: torsdag og fredag', dag(nyligFra(lokal('2026-12-12'))), '2026-12-10');
    sjekk('etter jul (2. juledag er lørdag): onsdag og torsdag før', dag(nyligFra(lokal('2026-12-27'))), '2026-12-23');
    sjekk('mandag etter jul 2025: julaften (onsdag) og mandag', dag(nyligFra(lokal('2025-12-29'))), '2025-12-24');
    sjekk('tirsdag etter påske: onsdag før påske og tirsdag', dag(nyligFra(lokal('2027-03-30'))), '2027-03-24');
    sjekk('starter kl. 00', nyligFra(lokal('2026-12-16', 15)).getHours(), 0);

    // ---------- filteret i admin.html ----------
    const html = fs.readFileSync(path.join(__dirname, '..', 'admin.html'), 'utf8');
    sjekk('knappen finnes', /data-filter="nylig"[^>]*>Nylig lukket</.test(html), true);
    sjekk('importerer regelen, ingen egen kopi',
        html.includes("import { nyligFra } from './js/arbeidsdager.js';") && !/function nyligFra|function erArbeidsdag/.test(html), true);

    const start = html.indexOf('        function todoTegn() {');
    const slutt = html.indexOf('\n        }\n', start) + '\n        }\n'.length;
    const todoTegn = html.slice(start, slutt);

    function vis(punkter, naa) {
        const el = {};
        const hent = (id) => (el[id] ||= { innerHTML: '', textContent: '' });
        const document = { getElementById: hent, querySelectorAll: () => [] };
        const todoState = { punkter, lager: null, filter: 'nylig', sok: '', redigerer: null };
        const RealDate = Date;
        class FastDato extends RealDate { constructor(...a) { if (a.length) super(...a); else super(naa.getTime()); } }
        const fn = new Function('document', 'todoState', 'escHtml', 'nyligFra', 'todoRad', 'Date',
            `${todoTegn}; todoTegn();`);
        fn(document, todoState, (s) => String(s), nyligFra, (p) => `[${p.Nummer}]`, FastDato);
        return [...hent('todo-liste').innerHTML.matchAll(/\[(\d+)\]/g)].map(m => Number(m[1]));
    }
    const naa = lokal('2026-12-14', 15); // mandag
    const punkter = [
        { Nummer: 1, Status: 'ferdig', Ferdig: lokal('2026-12-14', 9).toISOString(), Kategori: 'A', Tekst: '', Notat: '' },
        { Nummer: 2, Status: 'ferdig', Ferdig: lokal('2026-12-11', 0).toISOString(), Kategori: 'A', Tekst: '', Notat: '' },
        { Nummer: 3, Status: 'ferdig', Ferdig: lokal('2026-12-10', 23).toISOString(), Kategori: 'A', Tekst: '', Notat: '' },
        { Nummer: 4, Status: 'åpen', Ferdig: lokal('2026-12-14', 9).toISOString(), Kategori: 'A', Tekst: '', Notat: '' },
        { Nummer: 5, Status: 'ferdig', Ferdig: null, Kategori: 'A', Tekst: '', Notat: '' },
        { Nummer: 6, Status: 'ferdig', Ferdig: lokal('2026-12-13', 10).toISOString(), Kategori: 'B', Tekst: '', Notat: '' }
    ];
    sjekk('mandag: lukket fredag, i helgen og i dag; ikke torsdag, ikke åpne', vis(punkter, naa), [1, 2, 6]);
}

kjor().then(() => {
    console.log(`\n${ok} OK, ${feil} feil`);
    process.exit(feil ? 1 : 0);
}).catch(e => { console.log('FEIL  ' + e.stack); process.exit(1); });
