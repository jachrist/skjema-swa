/**
 * Delskjema i datauttrekket (21.12.2026).
 *
 * Linjene i et delskjema lagres som én JSON-tekst per linje. Uttrekket viste
 * dem som én lang tekst («1. Land: Algerie; Antall: 3; 2. Land: …»). Nå:
 *
 *   - JSON: en liste med ett objekt per linje, { felttekst: tekst }.
 *   - Excel: én rad per linje, med hovedskjemaets svar og metadata gjentatt
 *     (denormalisert), og kolonnene «Deltakere – nr», «Deltakere – Land», …
 *   - CSV (langform): én rad per linje.
 *   - Power BI: uendret, én tekst — den bruker `trekkUtSvar` uten valg.
 *
 * Valgtekstene («Algerie», ikke «DZ») står i linja under `_t`, lagret ved
 * utfylling som `SvarTekst` for skjemaets egne felt.
 *
 * Lesingen av linjene finnes to steder — `frontend/js/delskjema.js` og
 * `api/src/lib/delskjema.js` — og testen kjører BEGGE og krever samme svar.
 *
 * Kjøres med:  node api/test/delskjema-uttrekk.test.js
 */
const path = require('path');
const Module = require('module');
const { pathToFileURL } = require('url');

let ok = 0, feil = 0;
function sjekk(navn, faktisk, forventet) {
    const a = JSON.stringify(faktisk), b = JSON.stringify(forventet);
    if (a === b) ok++;
    else { feil++; console.log(`FEIL  ${navn}\n      fikk      ${a}\n      forventet ${b}`); }
}

// xlsx stubbes: testen skal kjøre uten node_modules, og det er radene inn
// til regnearket som er interessante.
let arkRader = null;
const ekte = Module._load;
Module._load = function (f, ...r) {
    if (f === 'xlsx') return {
        utils: {
            book_new: () => ({}),
            json_to_sheet: (rader) => { arkRader = rader; return {}; },
            aoa_to_sheet: () => ({}),
            book_append_sheet: () => {}
        },
        write: () => Buffer.from('')
    };
    return ekte.call(this, f, ...r);
};
const uttrekk = require('../src/lib/datauttrekk');
const back = require('../src/lib/delskjema');

const DS = {
    Nummer: 2, Type: 'Delskjema', Tekst: { Verdi: 'Deltakere' },
    Delskjema: { Felter: [
        { Nokkel: '1', Type: 'Informasjon', Tekst: { Verdi: 'Om' } },
        { Nokkel: '2', Type: 'Flervalg-dropdown', Tekst: { Verdi: 'Land' } },
        { Nokkel: '3', Type: 'Tall', Tekst: { Verdi: 'Antall' } }
    ] }
};
const DEF = { Skjema_navn: 'Reise', Seksjoner: [{ Seksjon_nummer: '1', Felter: [
    { Nummer: 1, Type: 'Tekst', Tekst: { Verdi: 'Anledning' } },
    DS
] }] };

(async () => {
    const front = await import(pathToFileURL(path.join(__dirname, '..', '..', 'frontend', 'js', 'delskjema.js')).href);

    // Linjene slik utfyllingen lagrer dem — laget med frontendens egen funksjon.
    const l1 = front.linjeTilSvar({ 2: ['DZ'], 3: ['3'], _t: { 2: ['Algerie'] } });
    const l2 = front.linjeTilSvar({ 2: ['NO'], 3: ['2'], _t: { 2: ['Norge'] } });
    const gammel = front.linjeTilSvar({ 2: ['RU'], 3: ['30'] }); // før _t fantes
    const skjema = (id, svar, svt) => ({ Skjema_id: id, Skjema_status: 5, Seksjoner: [{ Seksjon_nummer: '1', Felter: [
        { Nummer: 1, Svar: ['Moro'] },
        { Nummer: 2, Svar: svar, SvarTekst: svt }
    ] }] });
    const S1 = skjema('2', [l1, l2, gammel], ['1. Land: Algerie; Antall: 3', '2. Land: Norge; Antall: 2', '3. Land: RU; Antall: 30']);
    const S2 = skjema('3', [], undefined);

    // ---------- 1. tvillingen ----------
    {
        const tilfeller = [l1, gammel, '{}', 'ENC:abc', '["a"]', '', null, '{"2":["x"],"_t":{"2":["y"]}}'];
        for (const t of tilfeller) {
            sjekk(`svarTilLinje likt: ${JSON.stringify(t)}`, back.svarTilLinje(t), front.svarTilLinje(t));
        }
        sjekk('svarfelter likt', back.svarfelter(DS).map(f => f.Nokkel), front.svarfelter(DS).map(f => f.Nokkel));
        sjekk('TEKSTER likt', back.TEKSTER, front.TEKSTER);
    }

    // ---------- 2. linja med tekster ----------
    {
        sjekk('_t lagres', JSON.parse(l1), { 2: ['DZ'], 3: ['3'], _t: { 2: ['Algerie'] } });
        sjekk('_t for et tomt felt lagres ikke',
            JSON.parse(front.linjeTilSvar({ 2: [''], 3: ['1'], _t: { 2: ['Algerie'] } })), { 3: ['1'] });
        sjekk('tomme _t gir ingen _t', JSON.parse(front.linjeTilSvar({ 3: ['1'], _t: {} })), { 3: ['1'] });
        sjekk('objekt med tekst', back.linjeObjekt(DS, l1), { Land: 'Algerie', Antall: '3' });
        sjekk('uten _t: verdien', back.linjeObjekt(DS, gammel), { Land: 'RU', Antall: '30' });
        sjekk('alle kolonnene, også tomme', back.linjeObjekt(DS, '{"3":["1"]}'), { Land: '', Antall: '1' });
        sjekk('ulesbar linje', back.linjeObjekt(DS, 'ENC:abc'), { '(tekst)': 'ENC:abc' });
        const like = { Delskjema: { Felter: [
            { Nokkel: '1', Type: 'Tekst', Tekst: { Verdi: 'Navn' } },
            { Nokkel: '2', Type: 'Tekst', Tekst: { Verdi: 'Navn' } }] } };
        sjekk('to felt med samme tekst skilles', back.linjeKolonner(like).map(k => k.navn), ['Navn', 'Navn (2)']);
        // Visningen i appen bruker også _t (feltTekst i frontend).
        sjekk('feltTekst bruker _t', front.feltTekst(DS.Delskjema.Felter[1], JSON.parse(l1), () => 'FEIL'), 'Algerie');
        sjekk('feltTekst uten _t formaterer', front.feltTekst(DS.Delskjema.Felter[1], JSON.parse(gammel), (f, v) => `<${v}>`), '<RU>');
        sjekk('feltTekst for tomt felt', front.feltTekst(DS.Delskjema.Felter[1], {}, () => 'FEIL'), '');
    }

    // ---------- 3. Power BI og standard: én tekst, uendret ----------
    {
        const rad = uttrekk.trekkUtSvar(S1, DEF);
        sjekk('uten valg: SvarTekst som før', rad.Deltakere, '1. Land: Algerie; Antall: 3; 2. Land: Norge; Antall: 2; 3. Land: RU; Antall: 30');
    }

    // ---------- 4. JSON: en liste ----------
    {
        const fil = uttrekk.bygg([S1, S2], DEF, [], 'json');
        const data = JSON.parse(Buffer.from(fil.innhold, 'base64').toString('utf8'));
        sjekk('linjene som liste', data[0].Deltakere, [
            { Land: 'Algerie', Antall: '3' }, { Land: 'Norge', Antall: '2' }, { Land: 'RU', Antall: '30' }]);
        sjekk('resten av raden som før', [data[0].Anledning, data[0].Status], ['Moro', 'Avsluttet']);
        sjekk('uten linjer: tom liste', data[1].Deltakere, []);
        // Et skjema som ikke har svart på feltet i det hele tatt, eller har
        // det tomme svaret [''], får også en tom liste — ikke en tekst.
        const uten = { Skjema_id: '4', Seksjoner: [{ Seksjon_nummer: '1', Felter: [{ Nummer: 1, Svar: ['x'] }] }] };
        const tomt = { Skjema_id: '5', Seksjoner: [{ Seksjon_nummer: '1', Felter: [{ Nummer: 2, Svar: [''] }] }] };
        const d2 = JSON.parse(Buffer.from(uttrekk.bygg([uten, tomt], DEF, [], 'json').innhold, 'base64').toString('utf8'));
        sjekk('feltet ubesvart: tom liste', d2[0].Deltakere, []);
        sjekk('tomt svar: tom liste', d2[1].Deltakere, []);
    }

    // ---------- 5. Excel: én rad per linje ----------
    {
        uttrekk.bygg([S1, S2], DEF, [], 'xlsx');
        sjekk('tre linjer + ett tomt skjema = fire rader', arkRader.length, 4);
        sjekk('hovedskjemaet gjentas', arkRader.map(r => [r.SkjemaNr, r.Anledning]),
            [['2', 'Moro'], ['2', 'Moro'], ['2', 'Moro'], ['3', 'Moro']]);
        sjekk('linjekolonnene', arkRader.slice(0, 3).map(r => [r['Deltakere – nr'], r['Deltakere – Land'], r['Deltakere – Antall']]),
            [[1, 'Algerie', '3'], [2, 'Norge', '2'], [3, 'RU', '30']]);
        sjekk('skjema uten linjer: tomme kolonner', [arkRader[3]['Deltakere – nr'], arkRader[3]['Deltakere – Land']], ['', '']);
        sjekk('kolonnene står der feltet sto', Object.keys(arkRader[0]).slice(-4),
            ['Anledning', 'Deltakere – nr', 'Deltakere – Land', 'Deltakere – Antall']);
        sjekk('ingen kolonne med lista', 'Deltakere' in arkRader[0], false);

        // To delskjemafelt: side om side, ikke krysset.
        const DS2 = { ...DS, Nummer: 3, Tekst: { Verdi: 'Biler' } };
        const def2 = { Seksjoner: [{ Seksjon_nummer: '1', Felter: [DS, DS2] }] };
        const rad2 = uttrekk.trekkUtSvar({ Seksjoner: [{ Seksjon_nummer: '1', Felter: [
            { Nummer: 2, Svar: [l1, l2] }, { Nummer: 3, Svar: [gammel] }] }] }, def2, { linjer: true });
        const flat = uttrekk.flatUtLinjer([rad2], def2);
        sjekk('lengste avgjør', flat.length, 2);
        sjekk('side om side', flat.map(r => [r['Deltakere – Land'], r['Biler – Land'], r['Biler – nr']]),
            [['Algerie', 'RU', 1], ['Norge', '', '']]);

        // Kryptert svar (ikke en liste): i første kolonne, én rad.
        const kr = uttrekk.flatUtLinjer([{ SkjemaNr: '9', Deltakere: '[Kryptert]' }], DEF);
        sjekk('kryptert i første kolonne', [kr.length, kr[0]['Deltakere – Land'], kr[0]['Deltakere – nr']], [1, '[Kryptert]', '']);
        // Ulesbar linje.
        const ul = uttrekk.flatUtLinjer([{ SkjemaNr: '9', Deltakere: [{ '(tekst)': 'gammel tekst' }] }], DEF);
        sjekk('ulesbar linje i første kolonne', [ul[0]['Deltakere – nr'], ul[0]['Deltakere – Land']], [1, 'gammel tekst']);
        sjekk('uten delskjema: radene som de er', uttrekk.flatUtLinjer([{ a: 1 }], { Seksjoner: [] }), [{ a: 1 }]);
    }

    // ---------- 6. CSV: én rad per linje ----------
    {
        const fil = uttrekk.bygg([S1], DEF, [], 'csv');
        const linjer = Buffer.from(fil.innhold, 'base64').toString('utf8').split('\r\n');
        sjekk('en rad per linje', linjer.filter(l => l.startsWith('2;Deltakere')), [
            '2;Deltakere 1;Land: Algerie, Antall: 3',
            '2;Deltakere 2;Land: Norge, Antall: 2',
            '2;Deltakere 3;Land: RU, Antall: 30'
        ]);
        sjekk('andre svar som før', linjer.includes('2;Anledning;Moro'), true);
        const halv = uttrekk.bygg([skjema('6', ['{"3":["1"]}'])], DEF, [], 'csv');
        sjekk('tomme felt utelates i CSV-linja',
            Buffer.from(halv.innhold, 'base64').toString('utf8').split('\r\n').includes('6;Deltakere 1;Antall: 1'), true);
    }

    console.log(`\n${ok} OK, ${feil} feil`);
    process.exit(feil ? 1 : 0);
})().catch(e => { console.log('TESTEN KRASJET:', e.stack); process.exit(1); });
