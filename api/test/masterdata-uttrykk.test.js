/**
 * Uttrykksspråket i masterdatademonstratoren (lib/masterdata-uttrykk.js).
 *
 * Kjøres mot den ekte katalogen (lib/masterdata-katalog.js), med poster i den
 * formen leserne der lager dem.
 *
 * Kjøres med:  node api/test/masterdata-uttrykk.test.js
 */
let ok = 0, feil = 0;
function sjekk(navn, faktisk, forventet) {
    const a = JSON.stringify(faktisk), b = JSON.stringify(forventet);
    if (a === b) ok++;
    else { feil++; console.log(`FEIL  ${navn}\n      fikk      ${a}\n      forventet ${b}`); }
}
function kaster(navn, fn, monster) {
    try { fn(); feil++; console.log(`FEIL  ${navn}: kastet ikke`); }
    catch (e) {
        if (monster.test(e.message)) ok++;
        else { feil++; console.log(`FEIL  ${navn}: feil melding «${e.message}»`); }
    }
}

const u = require('../src/lib/masterdata-uttrykk');
const kat = require('../src/lib/masterdata-katalog');
const katalog = kat.somKatalog();

const EMNE = kat.emnePost({ Termin: '26H', EK: 'BAING100', VK: '1', EN: 'Ingeniørfag', SK: 'BAING', SN: 'Bachelor ingeniør', C: 'KS', LU: '',
    Larere: [{ EP: 'Ola@mil.no' }], Hovedlarere: [{ EP: 'kari@mil.no' }] });
const PERSONER = {
    'ola@mil.no': kat.personPost({ Epost: 'ola@mil.no', Fornavn: 'Ola', Etternavn: 'Nordmann', AvdelingObjid: '100', LinjeLederEpost: 'kari@mil.no' }),
    'kari@mil.no': kat.personPost({ Epost: 'kari@mil.no', Fornavn: 'Kari', Etternavn: 'Leder', AvdelingObjid: '200' })
};
const ENHETER = {
    100: kat.enhetPost({ Objid: '100', Navn: 'Krigsskolen', KortBetegnelse: 'KS', Nivaa: 3, OverordnedeOrgLedd: '["1"]' }),
    200: kat.enhetPost({ Objid: '200', Navn: 'Sjøkrigsskolen', KortBetegnelse: 'SKSK', Nivaa: 3, OverordnedeOrgLedd: '["1"]' }),
    1: kat.enhetPost({ Objid: '1', Navn: 'Forsvarets høgskole', KortBetegnelse: 'FHS', Nivaa: 1, OverordnedeOrgLedd: '[]' })
};
const EMNER = { [EMNE.EmneId.toLowerCase()]: EMNE };
const k = (ekstra = {}) => ({
    katalog,
    oppslag: (t, n) => ({ person: PERSONER, enhet: ENHETER, emne: EMNER }[t] || {})[String(n).toLowerCase()] || null,
    ...ekstra
});
const sann = (uttr, post, type, ekstra) => u.evaluer(u.parse(uttr), post, type, k(ekstra));

// ── Syntaks ──
sjekk('tomt uttrykk er ingen filter', u.parse('  '), null);
sjekk('og binder sterkere enn eller', u.parse('A = 1 eller B = 2 og C = 3').type, 'eller');
sjekk('… parenteser overstyrer', u.parse('(A = 1 eller B = 2) og C = 3').type, 'og');
sjekk('nøkkelordene er uavhengige av store bokstaver', u.parse('A = 1 OG ikke B INNEHOLDER "x"').ledd[1].type, 'ikke');
sjekk('{ref}.Felt', u.parse('{1-01}.EmneNavn = "x"').venstre, { type: 'ref', ref: '1-01', sti: ['EmneNavn'], pos: 0 });
sjekk('$bruker.Felt', u.parse('$bruker.AvdelingObjid = "1"').venstre.sti, ['AvdelingObjid']);
sjekk('tall', u.parse('Nivaa <= 3').hoyre, { type: 'konst', verdi: 3 });
sjekk('tekst med escape', u.parse('Navn = "a \\"b\\""').hoyre.verdi, 'a "b"');
kaster('tekst uten slutt', () => u.parse('Navn = "abc'), /anførselstegn/);
kaster('operator mangler', () => u.parse('Navn "abc"'), /Ventet op/);
kaster('rester etter uttrykket', () => u.parse('A = 1 B = 2'), /Uventet «B»/);
kaster('ukjent variabel', () => u.parse('$meg = 1'), /Ukjent variabel/);
kaster('tomt skjemafelt', () => u.parse('{} = 1'), /Tomt skjemafelt/);
kaster('ulukket parentes', () => u.parse('(A = 1'), /Ventet \)/);

// ── Validering mot katalogen ──
const v = (uttr, type, felttyper) => u.valider(u.parse(uttr), type, katalog, { felttyper });
sjekk('kjent felt', v('Emnekode = "x"', 'emne'), []);
sjekk('typenavn foran feltet', v('emne.Emnekode = "x"', 'emne'), []);
sjekk('ukjent felt', v('Emnekod = "x"', 'emne'), ['Emnekod: typen emne har ikke feltet Emnekod']);
sjekk('sti gjennom kobling', v('AvdelingObjid.Navn = "x"', 'person'), []);
sjekk('sti forbi felt uten kobling', v('Fornavn.Navn = "x"', 'person'), ['Fornavn.Navn: person.Fornavn peker ikke til en annen type']);
sjekk('$bruker valideres som person', v('Laerere = $bruker.Epst', 'emne'), ['$bruker.Epst: typen person har ikke feltet Epst']);
sjekk('{ref}.Felt uten type', v('{1-01}.EmneNavn = "x"', 'land'), ['{1-01}.EmneNavn: skjemafeltet har ingen masterdatatype']);
sjekk('{ref}.Felt med type', v('{1-01}.EmneNavn = "x"', 'land', { '1-01': 'emne' }), []);
sjekk('{ref} alene trenger ingen type', v('Kode = {1-01}', 'land'), []);
sjekk('ukjent type', v('A = 1', 'kontoplan'), ['Ukjent type kontoplan']);

// ── Evaluering ──
sjekk('likhet uten store bokstaver', sann('Emnekode = "baing100"', EMNE, 'emne'), true);
sjekk('!= er ikke (=)', sann('Emnekode != "baing100"', EMNE, 'emne'), false);
sjekk('liste: ett element holder', sann('Laerere = "ola@mil.no"', EMNE, 'emne'), true);
sjekk('hovedlærer er også lærer', sann('Laerere = "kari@mil.no"', EMNE, 'emne'), true);
sjekk('… men lærer er ikke hovedlærer', sann('Hovedlaerere = "ola@mil.no"', EMNE, 'emne'), false);
sjekk('$bruker alene er e-posten', sann('Laerere = $bruker', EMNE, 'emne', { bruker: 'ola@mil.no' }), true);
sjekk('uten bruker: usann', sann('Laerere = $bruker', EMNE, 'emne', { bruker: '' }), false);
sjekk('$bruker.Felt følger personposten', sann('AvdelingObjid = $bruker.AvdelingObjid', PERSONER['ola@mil.no'], 'person', { bruker: 'ola@mil.no' }), true);
sjekk('… og gir usann for en annen avdeling', sann('AvdelingObjid = $bruker.AvdelingObjid', PERSONER['kari@mil.no'], 'person', { bruker: 'ola@mil.no' }), false);
sjekk('sti gjennom kobling', sann('AvdelingObjid.Navn inneholder "krigs"', PERSONER['ola@mil.no'], 'person'), true);
sjekk('to ledd gjennom koblinger', sann('LinjeLederEpost.AvdelingObjid.KortBetegnelse = "SKSK"', PERSONER['ola@mil.no'], 'person'), true);
sjekk('liste gjennom kobling', sann('Laerere.Etternavn = "Leder"', EMNE, 'emne'), true);
sjekk('liste av koblinger', sann('OverordnedeOrgLedd.KortBetegnelse = "FHS"', ENHETER[100], 'enhet'), true);
sjekk('starter', sann('Navn starter "sjø"', ENHETER[200], 'enhet'), true);
sjekk('starter er ikke inneholder', sann('Navn starter "krigs"', ENHETER[200], 'enhet'), false);
sjekk('tall sammenlignes som tall', sann('Nivaa < 10', ENHETER[100], 'enhet'), true);
sjekk('… også motsatt', sann('Nivaa > 10', ENHETER[100], 'enhet'), false);
sjekk('termin: vår før høst', sann('Termin > "26V"', EMNE, 'emne'), true);
sjekk('termin: år først', sann('Termin < "27V"', EMNE, 'emne'), true);
sjekk('termin: lik', sann('Termin >= "26h"', EMNE, 'emne'), true);
sjekk('tekst: <', sann('Emnekode < "C"', EMNE, 'emne'), true);
sjekk('{ref} alene', sann('EmneId = {1-01}', EMNE, 'emne', { felt: { '1-01': { verdi: '26H|BAING100-1' } } }), true);
sjekk('{ref} som rå verdi', sann('EmneId = {1-01}', EMNE, 'emne', { felt: { '1-01': '26H|BAING100-1' } }), true);
sjekk('{ref}.Felt følger feltets type', sann('Emnekode = {1-01}.Emnekode', EMNE, 'emne', { felt: { '1-01': { verdi: '26H|BAING100-1', type: 'emne' } } }), true);
sjekk('{ref}.Felt uten type: usann', sann('Emnekode = {1-01}.Emnekode', EMNE, 'emne', { felt: { '1-01': { verdi: '26H|BAING100-1' } } }), false);
sjekk('tomt skjemafelt: usann', sann('EmneId = {1-01}', EMNE, 'emne', { felt: {} }), false);
sjekk('tomt skjemafelt: != er sann', sann('EmneId != {1-01}', EMNE, 'emne', { felt: {} }), true);
sjekk('flervalg i skjemafeltet', sann('EmneId = {1-01}', EMNE, 'emne', { felt: { '1-01': { verdi: ['x', '26H|BAING100-1'] } } }), true);
sjekk('og', sann('Emnekode = "BAING100" og CampusKode = "X"', EMNE, 'emne'), false);
sjekk('eller', sann('Emnekode = "Y" eller CampusKode = "KS"', EMNE, 'emne'), true);
sjekk('ikke', sann('ikke CampusKode = "KS"', EMNE, 'emne'), false);
sjekk('og før eller: (usann og sann) eller sann', sann('CampusKode = "X" og Emnekode = "BAING100" eller Termin = "26H"', EMNE, 'emne'), true);
sjekk('typenavn foran feltet ved kjøring', sann('emne.Emnekode = "BAING100"', EMNE, 'emne'), true);
sjekk('{ref}.Felt uten type følger ikke verdien selv', sann('EmneId = {1-01}.EmneId', EMNE, 'emne', { felt: { '1-01': { verdi: '26H|BAING100-1' } } }), false);
sjekk('ingen filter er sann', u.evaluer(null, EMNE, 'emne', k()), true);

// ── Maler ──
const mal = (m, p, t) => u.fyllMal(m, p, t, k());
sjekk('standardvisning for emne', mal(katalog.typer.emne.standardvisning, EMNE, 'emne'), 'BAING100-1 Ingeniørfag (26H)');
sjekk('tomme parenteser ryddes', mal('{Navn} ({KortBetegnelse})', { ...ENHETER[1], KortBetegnelse: '' }, 'enhet'), 'Forsvarets høgskole');
sjekk('sti gjennom kobling i mal', mal('{Fornavn} – {AvdelingObjid.Navn}', PERSONER['ola@mil.no'], 'person'), 'Ola – Krigsskolen');
sjekk('lister med komma', mal('{Laerere}', EMNE, 'emne'), 'ola@mil.no, kari@mil.no');
sjekk('typenavn foran feltet i mal', mal('{person.Fornavn}', PERSONER['ola@mil.no'], 'person'), 'Ola');
sjekk('tom bakerst ryddes', mal('{Fornavn} - {Tjenestested}', PERSONER['ola@mil.no'], 'person'), 'Ola');

console.log(`\n${ok} OK, ${feil} feil`);
process.exit(feil ? 1 : 0);
