/**
 * Feltreferanser i datakildefiltre (FasteData), 03.12.2026.
 *
 * «Studenter på emnet som er valgt i et tidligere felt» lagres som
 * `{ Kolonne: 'Emne', Verdi: '{<felt>}' }`. To steder må være enige om hva en
 * referanse er:
 *
 *   api/src/lib/faste-data.js   løser den når lista hentes (POST /api/oppslag)
 *   frontend/js/faste-data-ref.js   utfyllingssiden avgjør hvilke felt som
 *                                   skal hente lista på nytt; editoren
 *                                   avgjør om verdien vises som et felt
 *
 * Til nå kjente utfyllingssiden bare `{2-01}`. API-et godtok også felt-Id —
 * og den editoren lager — men lista ble aldri hentet på nytt.
 *
 * Kjøres med:  node api/test/faste-data-ref.test.js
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

const api = require('../src/lib/faste-data');
const rot = path.join(__dirname, '..', '..');

(async () => {
    const fe = await import(pathToFileURL(path.join(rot, 'frontend', 'js', 'faste-data-ref.js')).href);

    // ---------- 1. tvillingene svarer likt ----------
    const tilfeller = [
        '{2-01}', '2-01', ' {2-1} ', '{ 3-12 }', '{f-abc12-xyz9}', 'f-abc12-xyz9',
        '{11111111-2222-3333-4444-555555555555}', '{F-ABC-DEF}',
        'MILM2301-1', '26V|MILM2301-1', '$upn', '', '{}', '{2-}', '{a-b}', '2-01-3',
        null, undefined, 42, { Felt: '2-01' }
    ];
    for (const t of tilfeller) {
        sjekk(`erFeltreferanse(${JSON.stringify(t)}) likt`, fe.erFeltreferanse(t), api.erFeltreferanse(t));
        sjekk(`avkleFeltref(${JSON.stringify(t)}) likt`, fe.avkleFeltref(t), api.avkleFeltref(t));
    }
    // «Den som fyller ut»: editoren lagrer den, API-et løser den.
    sjekk('INNLOGGET er lik på begge sider', fe.INNLOGGET, api.INNLOGGET);
    sjekk('og API-et bytter den med UPN-en',
        api.resolverBetingelse({ Kolonne: 'Student', Operator: '=', Verdi: fe.INNLOGGET }, 'a@b.no')?.Verdi, 'a@b.no');
    sjekk('uten innlogget bruker: kan ikke løses',
        api.resolverBetingelse({ Kolonne: 'Student', Operator: '=', Verdi: fe.INNLOGGET }, null), null);
    sjekk('og den er ikke en feltreferanse', [fe.erFeltreferanse(fe.INNLOGGET), api.erFeltreferanse(api.INNLOGGET)], [false, false]);
    // En emnekode skal ALDRI leses som et felt, selv om den har bindestrek.
    sjekk('emnekode er ikke en referanse', [fe.erFeltreferanse('MILM2301-1'), api.erFeltreferanse('MILM2301-1')], [false, false]);

    // ---------- 2. nøklene utfyllingssiden sender, løses av API-et ----------
    //
    // Utfyllingssiden bygger feltSvar med `2-01`, `2-1` og felt-Id, og
    // re-henter når en av svarNokler() endrer seg. Det er bare riktig hvis
    // API-et løser referansen med en av de samme nøklene.
    for (const ref of ['{2-01}', '{2-1}', '{f-abc12-xyz9}', '{11111111-2222-3333-4444-555555555555}']) {
        const nokler = fe.svarNokler(ref);
        sjekk(`${ref}: har nøkler`, nokler.length > 0, true);
        // feltSvar slik utfyllingssiden sender det: nummeret med og uten
        // ledende null, og Id-en — alle nøklene svarNokler() peker på.
        const feltSvar = Object.fromEntries(nokler.map(n => [n, ['MILM2301-1']]));
        const løst = api.resolverBetingelse({ Kolonne: 'Emne', Operator: '=', Verdi: ref }, null, feltSvar);
        sjekk(`${ref}: API-et løser den`, løst?.Verdi, 'MILM2301-1');
        // Og ikke via en nøkkel utfyllingssiden ikke følger med på: da ville
        // lista bli hentet med et svar som ikke utløser ny henting.
        const fremmed = api.resolverBetingelse({ Kolonne: 'Emne', Operator: '=', Verdi: ref }, null, { '9-99': ['x'] });
        sjekk(`${ref}: ingen treff på et annet felt`, fremmed, null);
    }
    sjekk('ikke en referanse: ingen nøkler', fe.svarNokler('MILM2301-1'), []);
    sjekk('somFeltref gir en referanse begge godtar',
        [fe.erFeltreferanse(fe.somFeltref('f-abc-def')), api.erFeltreferanse(fe.somFeltref('f-abc-def'))], [true, true]);

    // ---------- 3. utfyllingssiden og editoren bruker modulen ----------
    const utfylling = fs.readFileSync(path.join(rot, 'frontend', 'index.html'), 'utf8');
    sjekk('utfyllingssiden importerer regelen', /import \{ svarNokler \} from '\.\/js\/faste-data-ref\.js'/.test(utfylling), true);
    const fange = utfylling.slice(utfylling.indexOf('function fangeFeltref'), utfylling.indexOf('function reRenderEttFelt'));
    sjekk('fangeFeltref bruker svarNokler', /svarNokler\(v\)/.test(fange), true);
    sjekk('og har ikke sin egen regex', /\\d\+-\\d\+/.test(fange), false);
    const editor = fs.readFileSync(path.join(rot, 'frontend', 'editor.html'), 'utf8');
    const fd = editor.slice(editor.indexOf("modus: 'faste-data'"), editor.indexOf("modus: 'faste-data'") + 600);
    sjekk('editoren gir datakildefilteret feltene over', /feltOptions: samleFelterFør\(sIdx, fIdx\)/.test(fd), true);

    console.log(`\n${ok} OK, ${feil} feil`);
    process.exit(feil ? 1 : 0);
})().catch(e => { console.log('TESTEN KRASJET:', e.stack); process.exit(1); });
