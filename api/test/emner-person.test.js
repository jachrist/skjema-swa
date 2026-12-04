/**
 * Emner filtrert på en person, typisk den som fyller ut (04.12.2026):
 *
 *   Emner{Student=$upn}      emnene hen tar
 *   Emner{Larer=$upn}        emnene hen er lærer ELLER hovedlærer på
 *   Emner{Hovedlarer=$upn}   bare hovedlærer
 *
 * Kjører de ekte modulene — faste-data.js, oppslag.js og emner-storage.js —
 * med bare tabellklienten stubbet, så både radformen fra refresh-fs.js og
 * spørringen mot `EmneStudenter` er med i det som testes.
 *
 * Kjøres med:  node api/test/emner-person.test.js
 */
const fs = require('fs');
const path = require('path');

let ok = 0, feil = 0;
function sjekk(navn, faktisk, forventet) {
    const a = JSON.stringify(faktisk), b = JSON.stringify(forventet);
    if (a === b) ok++;
    else { feil++; console.log(`FEIL  ${navn}\n      fikk      ${a}\n      forventet ${b}`); }
}

// ---------- stubb tabellene FØR emner-storage lastes ----------
//
// Radene bygges av den ekte `transformer` i refresh-fs.js, så formen er den
// FS-jobben skriver — ikke en form funnet opp her.
const storage = require('../src/lib/storage');
const sporringer = [];
// odata-hjelperen uten SDK-en: samme tekst som den ekte for enkle strenger.
storage.odata = (deler, ...verdier) => deler.reduce((s, d, i) => s + d + (i < verdier.length ? `'${String(verdier[i]).replace(/'/g, "''")}'` : ''), '');

function lagTabell(rader) {
    return {
        async *listEntities(opts) {
            const filter = opts?.queryOptions?.filter || '';
            sporringer.push(filter);
            const m = /^(RowKey|PartitionKey) eq '(.*)'$/.exec(filter);
            if (filter && !m) throw new Error(`ukjent filter i testen: ${filter}`);
            for (const r of rader) {
                const felt = m && (m[1] === 'RowKey' ? r.rowKey : r.partitionKey);
                if (m && felt !== m[2].replace(/''/g, "'")) continue;
                yield r;
            }
        }
    };
}
const tabeller = {};
storage.sikreTabell = async (navn) => {
    if (!tabeller[navn]) throw new Error(`testen har ingen tabell ${navn}`);
    return tabeller[navn];
};

// refresh-fs.js lastes ETTER stubben: den henter emner-storage, som
// plukker sikreTabell ut av storage ved lasting.
const { transformer } = require('../src/lib/refresh-fs');
const person = (fornavn, etternavn, epost) => ({ navn: { fornavn, etternavn }, institusjonsEpost: epost });
const enhet = (arstall, betegnelse, kode, studenter, roller) => ({
    termin: { arstall, betegnelse: { kode: betegnelse } },
    emne: { kode, versjonskode: '1', navnAlleSprak: { nb: `Emnet ${kode}` }, campuser: [], studieprogramkoblinger: [], LU: '' },
    studieretter: { nodes: studenter.map(p => ({ student: { personProfil: p } })) },
    personroller: { nodes: roller.map(([kode, p]) => ({ fsRolle: { kode }, personProfil: p })) }
});
const ANNE = person('Anne', 'Student', 'Anne.Student@fhs.mil.no');
const BO = person('Bo', 'Student', 'bo@fhs.mil.no');
const LARS = person('Lars', 'Lærer', 'lars@fhs.mil.no');
const HEGE = person('Hege', 'Hoved', 'hege@fhs.mil.no');
const { emneRader, studentRader } = transformer([
    enhet(2026, 'HØST', 'A100', [ANNE, BO], [['LÆRER', LARS], ['HOVEDLÆRER', HEGE]]),
    enhet(2026, 'HØST', 'B200', [BO], [['HOVEDLÆRER', LARS]]),
    enhet(2027, 'VÅR', 'A100', [ANNE], [['LÆRER', HEGE]])
], 'g1');

tabeller.Emner = lagTabell(emneRader);
tabeller.EmneStudenter = lagTabell(studentRader);

const { hentDropdownVerdier } = require('../src/lib/oppslag');
const { hentOgSettFasteData } = require('../src/lib/faste-data');

const verdier = async (filter, verdi) => (await hentDropdownVerdier('Emner', filter, '=', verdi)).map(v => v.Verdi);

(async () => {
    // ---------- 1. filtrene ----------
    sjekk('Student: emnene Anne tar, i begge terminer',
        (await verdier('Student', 'Anne.Student@fhs.mil.no')).sort(), ['26H|A100-1', '27V|A100-1']);
    sjekk('Student: store bokstaver i UPN-en spiller ingen rolle',
        (await verdier('Student', 'ANNE.STUDENT@FHS.MIL.NO')).sort(), ['26H|A100-1', '27V|A100-1']);
    sjekk('Student: Bo', (await verdier('Student', 'bo@fhs.mil.no')).sort(), ['26H|A100-1', '26H|B200-1']);
    sjekk('Student: spørringen leser studentens rader, ikke hele tabellen',
        sporringer.includes("RowKey eq 'bo@fhs.mil.no'"), true);
    sjekk('Student: en lærer tar ingen emner', await verdier('Student', 'lars@fhs.mil.no'), []);

    sjekk('Larer: lærer og hovedlærer teller begge',
        (await verdier('Larer', 'lars@fhs.mil.no')).sort(), ['26H|A100-1', '26H|B200-1']);
    sjekk('Larer: Hege', (await verdier('Larer', 'hege@fhs.mil.no')).sort(), ['26H|A100-1', '27V|A100-1']);
    sjekk('Hovedlarer: bare hovedlærer', await verdier('Hovedlarer', 'lars@fhs.mil.no'), ['26H|B200-1']);
    sjekk('Hovedlarer: Hege', await verdier('Hovedlarer', 'HEGE@fhs.mil.no'), ['26H|A100-1']);
    sjekk('Larer: en student er ikke lærer', await verdier('Larer', 'bo@fhs.mil.no'), []);

    // Et tomt personfilter er IKKE «alle emner». For Student skal det heller
    // ikke bli en spørring: `RowKey eq ''` leser hele EmneStudenter.
    const forTom = sporringer.length;
    await verdier('Student', '');
    sjekk('Student uten verdi: ingen spørring mot tabellen', sporringer.slice(forTom), []);
    for (const f of ['Student', 'Larer', 'Hovedlarer']) {
        sjekk(`${f} uten verdi: ingenting`, await verdier(f, ''), []);
    }
    // Verdien er den samme som det vanlige nedtrekket gir, så en ELLER/OG
    // med Termin og Studenter{Emne} bruker samme nøkkel.
    const alle = await verdier('', '');
    sjekk('samme verdiform som uten filter',
        (await verdier('Larer', 'lars@fhs.mil.no')).every(v => alle.includes(v)), true);

    // ---------- 2. gjennom FasteData, med den innloggede ----------
    const skjema = (ogAv) => ({
        Seksjoner: [{ Seksjon_nummer: 1, Felter: [{ Nummer: 1, Valg: [{ Tekst: 'urørt', Verdi: 'urørt' }], FasteData: { Datakilde: 'Emner', EllerAv: [{ OgAv: ogAv }] } }] }]
    });
    const hent = (dk, fb, fo, fv) => hentDropdownVerdier(dk, fb, fo, fv);
    const valgFor = async (def, upn) => (await hentOgSettFasteData(def, hent, upn)).Seksjoner[0].Felter[0].Valg.map(v => v.Verdi);

    sjekk('$upn: Annes emner når Anne åpner skjemaet',
        (await valgFor(skjema([{ Kolonne: 'Student', Operator: '=', Verdi: '$upn' }]), 'anne.student@fhs.mil.no')).sort(),
        ['26H|A100-1', '27V|A100-1']);
    sjekk('$upn sammen med Termin: bare 26H',
        await valgFor(skjema([
            { Kolonne: 'Student', Operator: '=', Verdi: '$upn' },
            { Kolonne: 'Termin', Operator: '=', Verdi: '26H' }
        ]), 'anne.student@fhs.mil.no'),
        ['26H|A100-1']);
    // Uten innlogget bruker (publikum, utsending) kan $upn ikke løses. Da
    // fylles ikke feltet — det får ikke ALLE emnene.
    const utenBruker = await hentOgSettFasteData(skjema([{ Kolonne: 'Student', Operator: '=', Verdi: '$upn' }]), hent, null);
    sjekk('uten innlogget bruker: feltet fylles ikke', utenBruker.Seksjoner[0].Felter[0].Valg.map(v => v.Verdi), ['urørt']);

    // ---------- 3. editoren tilbyr filtrene, og de er personfiltre ----------
    const rot = path.join(__dirname, '..', '..');
    const editor = fs.readFileSync(path.join(rot, 'frontend', 'editor.html'), 'utf8');
    const emneBlokk = editor.slice(editor.indexOf("navn: 'Emner',"), editor.indexOf("navn: 'Studenter',"));
    const personfiltre = [...emneBlokk.matchAll(/\{ navn: '([^']+)', beskrivelse: '[^']*', person: true \}/g)].map(m => m[1]);
    const oppslagKilde = fs.readFileSync(path.join(rot, 'api', 'src', 'lib', 'oppslag.js'), 'utf8');
    const iApi = JSON.parse((/EMNE_PERSONFILTRE = (\[[^\]]*\])/.exec(oppslagKilde) || [])[1].replace(/'/g, '"'));
    sjekk('editorens personfiltre er API-ets', personfiltre, iApi);

    console.log(`\n${ok} OK, ${feil} feil`);
    process.exit(feil ? 1 : 0);
})().catch(e => { console.log('TESTEN KRASJET:', e.stack); process.exit(1); });
