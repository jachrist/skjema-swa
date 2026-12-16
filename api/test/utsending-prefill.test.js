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
        '1-03': ['fast'],
        '1-04': { emnekode: '26H|CBU1505-1' }
    });
    sjekk('emnenavn gir EN, emnebeskrivelse LU, emnekode EK; tekst røres ikke', ut,
        { '1-01': ['Ledelse i praksis'], '1-02': ['Studenten kan lede.'], '1-03': ['fast'], '1-04': ['CBU1505-1 (26 høst)'] });
    const { terminTekst } = require('../src/lib/terminer');
    sjekk('terminen som tekst', ['26H', '27v', ' 26V ', 'H26', '', null].map(terminTekst),
        ['26 høst', '27 vår', '26 vår', 'H26', '', '']);
    sjekk('terminen og emnet slås opp hver for seg', kall[0], '26H|CBU1505-1');

    sjekk('alle tre er oppslag', [{ emnenavn: 'x' }, { emnebeskrivelse: 'x' }, { emnekode: 'x' }, { tekst: 'x' }, ['x']].map(prefill.erOppslag),
        [true, true, true, false, false]);

    const feilene = await prefill.validerOppslag({
        '1-01': { emnenavn: '$1-F01: Emne' },
        '1-02': { emnebeskrivelse: '26H|CBU1505-1' },
        '1-03': { emnenavn: '' }
    });
    sjekk('ukjent emne og tomt oppslag avvises, kjent godtas', feilene,
        ['1-01: fant ikke emne $1-F01: Emne', '1-03: emnenavn mangler emnekode']);

    // ---------- forhåndsutfylt nedtrekk: verdien står blant valgene ----------
    // Emner med «Student = $upn» ga ingen valg for mottakeren, og nedtrekket
    // forkastet verdien: feltet sto tomt og låst (16.12.2026).
    {
        const def = { Seksjoner: [{ Seksjon_nummer: 1, Felter: [
            { Nummer: 1, Type: 'Nedtrekk', Valg: [], FasteData: '', FasteData_kilde: 'Emner' },
            { Nummer: 2, Type: 'Nedtrekk', Valg: [{ Tekst: 'Ja', Verdi: 'ja' }] },
            { Nummer: 3, Type: 'Nedtrekk', Valg: [{ Tekst: 'Annet' }] },
            { Nummer: 4, Type: 'Informasjon', Tekst: { Verdi: 'x' } }
        ] }, { Seksjon_nummer: 2, Felter: [
            { Nummer: 10, Type: 'Nedtrekk', Valg: [], FasteData_kilde: 'Emner' }
        ] }] };
        const kopi = JSON.stringify(def);
        const ut = await prefill.sikreForhandsvalg(def, {
            '1-01': ['26H|CBU1505-1'], '1-02': ['ja'], '1-03': ['Fritt'], '1-04': ['tekst'], '2-10': ['26H|FINNES-IKKE']
        });
        const f = (s, n) => ut.Seksjoner[s].Felter[n];
        const { emneValg } = require('../src/lib/oppslag');
        sjekk('emnet legges til med samme tekst som datakilden', f(0, 0).Valg, [{ ...emneValg(RAD), Verdi: '26H|CBU1505-1' }]);
        sjekk('og teksten er emnets', f(0, 0).Valg[0].Tekst, 'CBU1505 — Ledelse i praksis (26H)');
        sjekk('en verdi som finnes, legges ikke til igjen', f(0, 1).Valg, [{ Tekst: 'Ja', Verdi: 'ja' }]);
        sjekk('annen verdi: vises som den er', f(0, 2).Valg, [{ Tekst: 'Annet' }, { Tekst: 'Fritt', Verdi: 'Fritt' }]);
        sjekk('felt uten valg røres ikke', f(0, 3), def.Seksjoner[0].Felter[3]);
        sjekk('ukjent emne: verdien likevel', f(1, 0).Valg, [{ Tekst: '26H|FINNES-IKKE', Verdi: '26H|FINNES-IKKE' }]);
        // Uten termin finner hentEmne nyeste versjon, men verdien må være den
        // som tvinges inn ved innsending — ellers forkaster nedtrekket den igjen.
        const utenTermin = await prefill.sikreForhandsvalg(def, { '2-10': ['CBU1505-1'] });
        sjekk('uten termin: emnets tekst, verdien som den står', [utenTermin.Seksjoner[1].Felter[0].Valg[0].Tekst, utenTermin.Seksjoner[1].Felter[0].Valg[0].Verdi],
            ['CBU1505 — Ledelse i praksis (26H)', 'CBU1505-1']);
        sjekk('definisjonen endres ikke', JSON.stringify(def), kopi);
        sjekk('uten prefilled: som før', await prefill.sikreForhandsvalg(def, null), def);

        // Valider-ruta bruker den, med de oppslåtte verdiene, og returnerer dem.
        const rute = require('fs').readFileSync(require('path').join(__dirname, '..', 'src', 'functions', 'utsending.js'), 'utf8');
        const valider = rute.slice(rute.indexOf("app.http('utsendingValider'"), rute.indexOf("app.http('utsendingPurre'"));
        sjekk('valider-ruta legger valgene til', /skjematype = await prefill\.sikreForhandsvalg\(skjematype, prefilled\)/.test(valider), true);
        sjekk('… med de samme verdiene den sender', /prefilled = await prefill\.resolverPrefilled\(/.test(valider) && /\n\s*prefilled,\n/.test(valider), true);
    }

    console.log(`\n${ok} OK, ${feil} feil`);
    process.exit(feil ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
