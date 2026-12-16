/**
 * Emneoppslagene i forhåndsutfyllingen (16.12.2026).
 *
 * En utsending kan fylle ut et felt hos mottakeren med et oppslag på emnet
 * bestillingen gjelder. To oppslag, og hvert gir sin egenskap på emneraden
 * (`radTilEmne` i emner-storage.js):
 *
 *   emnebeskrivelse → LU (læringsutbyttet)
 *   emnenavn        → EN (emnenavnet)
 *
 * Testen kjører den ekte modulen med emnelagringen stubbet, og leser emneraden
 * i den formen `radTilEmne` faktisk gir.
 *
 * Kjøres med:  node api/test/utsending-prefill.test.js
 */
let ok = 0, feil = 0;
function sjekk(navn, faktisk, forventet) {
    const a = JSON.stringify(faktisk), b = JSON.stringify(forventet);
    if (a === b) ok++;
    else { feil++; console.log(`FEIL  ${navn}\n      fikk      ${a}\n      forventet ${b}`); }
}

const emner = require('../src/lib/emner-storage');
const RAD = emner.radTilEmne({ partitionKey: '26H', rowKey: 'CBU1505-1', EK: 'CBU1505', VK: '1', EN: 'Ledelse i praksis', LU: 'Studenten kan lede.' });
const kall = [];
emner.hentEmne = async (termin, emneId) => {
    kall.push(`${termin}|${emneId}`);
    return emneId === 'CBU1505-1' ? RAD : null;
};
const prefill = require('../src/lib/utsending-prefill');

(async () => {
    sjekk('emneraden har navn og læringsutbytte', [RAD?.EN, RAD?.LU], ['Ledelse i praksis', 'Studenten kan lede.']);

    const ut = await prefill.resolverPrefilled({
        '1-01': { emnenavn: '26H|CBU1505-1' },
        '1-02': { emnebeskrivelse: '26H|CBU1505-1' },
        '1-03': ['fast']
    });
    sjekk('emnenavn gir EN, emnebeskrivelse gir LU, tekst røres ikke', ut,
        { '1-01': ['Ledelse i praksis'], '1-02': ['Studenten kan lede.'], '1-03': ['fast'] });
    sjekk('terminen og emnet slås opp hver for seg', kall[0], '26H|CBU1505-1');

    sjekk('begge er oppslag', [{ emnenavn: 'x' }, { emnebeskrivelse: 'x' }, { tekst: 'x' }, ['x']].map(prefill.erOppslag),
        [true, true, false, false]);

    const feilene = await prefill.validerOppslag({
        '1-01': { emnenavn: '$1-F01: Emne' },
        '1-02': { emnebeskrivelse: '26H|CBU1505-1' },
        '1-03': { emnenavn: '' }
    });
    sjekk('ukjent emne og tomt oppslag avvises, kjent godtas', feilene,
        ['1-01: fant ikke emne $1-F01: Emne', '1-03: emnenavn mangler emnekode']);

    console.log(`\n${ok} OK, ${feil} feil`);
    process.exit(feil ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
