/**
 * PowerShell skiller ikke på store og små bokstaver i variabelnavn.
 *
 * `$rt` og `$RT` er SAMME variabel. 30.11.2026 lagde oppsettlista for preview
 * argumentlista i `$rt` og `$fa`, og overskrev navnene `$RT` (lagringskontoen)
 * og `$FA` (Function App-en) som var satt i trinnet før. Lagringskontoen ble
 * opprettet, men Function App-en fikk en liste der navnet skulle stå, og hver
 * kommando etterpå feilet med `unrecognized arguments`.
 *
 * Testen leser PowerShell-blokkene i hvert dokument under docs/ og krever at
 * ingen variabel tilordnes med to ulike skrivemåter i samme dokument.
 *
 * Kjøres med:  node api/test/powershell-variabler.test.js
 */
const fs = require('fs');
const path = require('path');

let ok = 0, feil = 0;
function sjekk(navn, faktisk, forventet) {
    const a = JSON.stringify(faktisk), b = JSON.stringify(forventet);
    if (a === b) ok++;
    else { feil++; console.log(`FEIL  ${navn}\n      fikk      ${a}\n      forventet ${b}`); }
}

/** Variablene som tilordnes i PowerShell-blokkene: `$navn = …` på linjestart. */
function tilordnede(tekst) {
    const ut = [];
    for (const blokk of tekst.matchAll(/```powershell\n([\s\S]*?)```/g)) {
        for (const m of blokk[1].matchAll(/^\s*\$([A-Za-z_][A-Za-z0-9_]*)\s*=(?!=)/gm)) ut.push(m[1]);
    }
    return ut;
}

/** Navn som finnes med mer enn én skrivemåte, f.eks. ['rt/RT']. */
function kollisjoner(navn) {
    const perNavn = new Map();
    for (const n of navn) {
        const k = n.toLowerCase();
        if (!perNavn.has(k)) perNavn.set(k, new Set());
        perNavn.get(k).add(n);
    }
    return [...perNavn.values()].filter(s => s.size > 1).map(s => [...s].sort().join('/'));
}

// Regelen selv, på feilen som skjedde.
sjekk('fanger $rt og $RT', kollisjoner(tilordnede("```powershell\n$RT = 'x'\n$rt = @('a')\n```")), ['RT/rt']);
sjekk('samme skrivemåte to ganger er greit', kollisjoner(tilordnede("```powershell\n$arg = 1\n$arg = 2\n```")), []);
sjekk('sammenligning er ikke tilordning', tilordnede("```powershell\nif ($x -eq 1) {}\n$y == 2\n```"), []);

const mappe = path.join(__dirname, '..', '..', 'docs');
const dokumenter = fs.readdirSync(mappe).filter(f => f.endsWith('.md'));
let medPowershell = 0;
for (const f of dokumenter) {
    const navn = tilordnede(fs.readFileSync(path.join(mappe, f), 'utf8'));
    if (navn.length) medPowershell++;
    sjekk(`${f}: ingen variabel med to skrivemåter`, kollisjoner(navn), []);
}
sjekk('det finnes dokumenter med PowerShell å lese', medPowershell >= 2, true);

console.log(`\n${ok} OK, ${feil} feil`);
process.exit(feil ? 1 : 0);
