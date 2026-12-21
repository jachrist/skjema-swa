/**
 * Delskjema (21.12.2026): et sett felt som gjentas, én linje per deltaker.
 *
 * Testen kjører de EKTE modulene — js/delskjema.js og js/felt-render.js
 * lastes som ES-moduler — og holder fast:
 *
 *   **Linjeformen.** Én JSON-tekst per linje, nøklet på `Nokkel`, med tomme
 *   felt utelatt. Det som ikke er en linje, gis tilbake som `_rå`, så et
 *   kryptert svar eller en eldre tekst aldri forsvinner i stillhet.
 *
 *   **Frysingen.** Editoren tar en kopi av delskjemaets felt. Nøklene skal
 *   holde når kopien hentes på nytt — ellers peker gamle linjer på feil
 *   felt — og vilkår og felt som ikke kan brukes, tas ikke med.
 *
 *   **Grensene.** Høyst 50 linjer uansett, og min aldri over maks.
 *
 *   **Kontrollen og teksten** i felt-render: antall linjer, hvert felt i
 *   hver linje, og én lesbar `SvarTekst` per linje (den er det PDF,
 *   datauttrekk og register viser).
 *
 *   **Koblingene** i editoren, lest i kilden.
 *
 * Kjøres med:  node frontend/test/delskjema.test.js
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

const rot = path.join(__dirname, '..', '..');
const les = (...p) => fs.readFileSync(path.join(rot, ...p), 'utf8');
const modul = (...p) => import(pathToFileURL(path.join(rot, ...p)).href);

// Et delskjema slik editoren henter det (`?rå=1` gir skjematypens JSON).
const DEFINISJON = {
    Seksjoner: [
        {
            Felter: [
                { Id: 'a', Type: 'Informasjon', Tekst: { Verdi: 'Om deltakeren' } },
                { Id: 'b', Type: 'Tekst', Tekst: { Verdi: 'Navn' }, Obligatorisk: true, Listekolonne: true },
                { Id: 'c', Type: 'Dato', Tekst: { Verdi: 'Fødselsdato' }, Vises: [[{ x: 1 }]], Validering: [{ y: 1 }] }
            ]
        },
        {
            Felter: [
                { Id: 'd', Type: 'Tall', Tekst: { Verdi: 'Alder' }, Min_verdi: 0, Max_verdi: 120 },
                { Id: 'e', Type: 'Vedlegg', Tekst: { Verdi: 'Pass' } },
                { Id: 'f', Type: 'Flervalg-dropdown', Tekst: { Verdi: 'Enhet' },
                    FasteData: { Datakilde: 'Enheter', EllerAv: [{ OgAv: [{ Kolonne: 'Avdeling', Operator: '=', Verdi: '{1-02}' }] }] } },
                { Id: 'g', Type: 'Skala', Tekst: { Verdi: 'Kost' }, Valg: [{ Valg_nr: 1, Tekst: 'Vanlig' }, { Valg_nr: 2, Tekst: 'Vegetar' }] },
                { Id: 'h', Type: 'Flervalg-dropdown', Tekst: { Verdi: 'Land' }, FasteData: { Datakilde: 'Land' } }
            ]
        }
    ]
};

(async () => {
    const d = await modul('frontend', 'js', 'delskjema.js');
    const fr = await modul('frontend', 'js', 'felt-render.js');

    // ---------- 1. grensene ----------
    {
        sjekk('uten grenser: 0–50', d.grenser({}), { min: 0, maks: 50 });
        sjekk('maks over 50 kuttes', d.grenser({ Maks_linjer: 200 }).maks, 50);
        sjekk('maks satt', d.grenser({ Maks_linjer: 5 }).maks, 5);
        sjekk('min over maks kuttes til maks', d.grenser({ Min_linjer: 9, Maks_linjer: 3 }), { min: 3, maks: 3 });
        sjekk('negativ min blir 0', d.grenser({ Min_linjer: -2 }).min, 0);
        sjekk('maks 0 betyr uten grense, ikke ingen linjer', d.grenser({ Maks_linjer: 0 }).maks, 50);
        sjekk('MAKS_LINJER er 50', d.MAKS_LINJER, 50);
    }

    // ---------- 2. hvilke felt som kan være med ----------
    {
        sjekk('tekst går', d.avvisFelt({ Type: 'Tekst' }), null);
        sjekk('vedlegg går ikke', /Vedlegg/.test(d.avvisFelt({ Type: 'Vedlegg' }) || ''), true);
        sjekk('et delskjema i et delskjema går ikke', !!d.avvisFelt({ Type: 'Delskjema' }), true);
        // Datakilder går (21.12.2026): serveren slår opp lista når skjemaet
        // hentes. Et filter som viser til et annet felt, går ikke — en linje
        // har ingen logikk. Alle tre formene FasteData kan ha, prøves.
        const dd = (FasteData) => d.avvisFelt({ Type: 'Flervalg-dropdown', FasteData });
        sjekk('datakilde uten filter går', dd({ Datakilde: 'Land' }), null);
        sjekk('datakilde med fast filter går',
            dd({ Datakilde: 'Postnumre', EllerAv: [{ OgAv: [{ Kolonne: 'Kommune', Verdi: 'Oslo' }] }] }), null);
        sjekk('$upn går', dd({ Datakilde: 'Enheter', EllerAv: [{ OgAv: [{ Kolonne: 'Leder', Verdi: '$upn' }] }] }), null);
        sjekk('filter mot et felt går ikke (DNF)',
            /annet felt/.test(dd({ Datakilde: 'Studenter', EllerAv: [{ OgAv: [{ Kolonne: 'Emne', Verdi: '{2-01}' }] }] }) || ''), true);
        sjekk('også i en senere gruppe', !!dd({ Datakilde: 'Studenter', EllerAv: [
            { OgAv: [{ Kolonne: 'Emne', Verdi: 'X' }] },
            { OgAv: [{ Kolonne: 'Emne', Verdi: '{f-abcd-ef12}' }] }] }), true);
        sjekk('filter mot et felt går ikke (gammel form)',
            !!dd({ Datakilde: 'Studenter', Filterbegrep: 'Emne', Filterverdi: '{2-01}' }), true);
        sjekk('filter mot et felt går ikke (pipe-tekst)', !!dd('Studenter|Emne|=|{2-01}'), true);
        sjekk('pipe-tekst med fast verdi går', dd('Postnumre|Kommune|=|Oslo'), null);
        // Felttypene må finnes i feltrenderen; ellers tegnes de som «ikke støttet».
        sjekk('alle tillatte typer er felttyper', d.TILLATTE_TYPER.filter(t => !fr.FELTTYPER.includes(t)), []);
        sjekk('og Delskjema er en felttype', fr.FELTTYPER.includes('Delskjema'), true);
    }

    // ---------- 3. frysingen ----------
    {
        const { delskjema, utelatt } = d.frysFelter({ ...DEFINISJON, Skjematype_id: 42 });
        sjekk('id som tekst', delskjema.Skjematype_id, '42');
        sjekk('feltene fra alle seksjoner, uten de avviste',
            delskjema.Felter.map(f => f.Id), ['a', 'b', 'c', 'd', 'g', 'h']);
        sjekk('nøkler i rekkefølge', delskjema.Felter.map(f => f.Nokkel), ['1', '2', '3', '4', '5', '6']);
        sjekk('utelatt med grunn', utelatt.map(u => u.tekst), ['Pass', 'Enhet']);
        const c = delskjema.Felter.find(f => f.Id === 'c');
        sjekk('datakildeoppsettet følger med', delskjema.Felter.find(f => f.Id === 'h').FasteData, { Datakilde: 'Land' });
        sjekk('vilkår og validering tas ikke med', [c.Vises, c.Validering], [undefined, undefined]);
        sjekk('listekolonne tas ikke med', delskjema.Felter.find(f => f.Id === 'b').Listekolonne, undefined);
        sjekk('obligatorisk beholdes', delskjema.Felter.find(f => f.Id === 'b').Obligatorisk, true);
        sjekk('tidspunktet står', typeof delskjema.Hentet, 'string');
        sjekk('originalen er urørt', DEFINISJON.Seksjoner[0].Felter[2].Vises.length, 1);

        // Hent på nytt: Navn er fjernet, et nytt felt er lagt til foran.
        const forrige = { ...delskjema, Navn: 'deltaker' };
        const ny = {
            Skjematype_id: 42,
            Seksjoner: [{ Felter: [
                { Id: 'z', Type: 'E-post', Tekst: { Verdi: 'E-post' } },
                { Id: 'c', Type: 'Dato', Tekst: { Verdi: 'Fødselsdato' } },
                { Id: 'd', Type: 'Tall', Tekst: { Verdi: 'Alder' } }
            ] }]
        };
        const igjen = d.frysFelter(ny, forrige).delskjema;
        sjekk('nøkler beholdes på Id', igjen.Felter.map(f => [f.Id, f.Nokkel]), [['z', '7'], ['c', '3'], ['d', '4']]);
        sjekk('en fjernet nøkkel brukes ikke om igjen', igjen.Felter.some(f => f.Nokkel === '2'), false);
        sjekk('linjenavnet beholdes', igjen.Navn, 'deltaker');
    }

    // ---------- 4. linjeformen ----------
    {
        sjekk('tomme felt utelates', d.linjeTilSvar({ 1: ['Ola'], 2: [''], 3: [] }), '{"1":["Ola"]}');
        sjekk('en verdi blir en liste', d.linjeTilSvar({ 1: 'Ola', 2: 5 }), '{"1":["Ola"],"2":["5"]}');
        sjekk('null blir tomt', d.linjeTilSvar({ 1: [null] }), '{}');
        sjekk('fram og tilbake', d.svarTilLinje(d.linjeTilSvar({ 1: ['Ola'], 4: ['7'] })), { 1: ['Ola'], 4: ['7'] });
        sjekk('et objekt slippes gjennom', d.svarTilLinje({ 1: ['x'] }), { 1: ['x'] });
        sjekk('ikke-JSON blir _rå', d.svarTilLinje('ENC:abc'), { _rå: 'ENC:abc' });
        sjekk('en JSON-liste er ingen linje', d.svarTilLinje('["a"]'), { _rå: '["a"]' });
        sjekk('null blir tom _rå', d.svarTilLinje(null), { _rå: '' });
        // Ompuss og redigering i registeret leser linjene og skriver dem
        // tilbake. En linje som ikke kunne leses, skal stå urørt etterpå —
        // ikke som {"_rå":[…]}.
        sjekk('_rå skrives tilbake urørt', d.linjeTilSvar(d.svarTilLinje('ENC:abc')), 'ENC:abc');
    }

    // ---------- 5. tekst og kontroll i feltrenderen ----------
    const felt = {
        Type: 'Delskjema', Min_linjer: 1, Maks_linjer: 3,
        Delskjema: d.frysFelter({ ...DEFINISJON, Skjematype_id: 42 }).delskjema
    };
    {
        sjekk('svarfelter hopper over Informasjon', d.svarfelter(felt).map(f => f.Nokkel), ['2', '3', '4', '5', '6']);

        const linjer = [
            d.linjeTilSvar({ 2: ['Ola'], 3: ['2001-03-04'], 5: ['2'] }),
            d.linjeTilSvar({ 2: ['Kari'], 4: ['30'] }),
            'gammel tekst'
        ];
        sjekk('SvarTekst: én lesbar tekst per linje', fr.svarTekstFor(felt, linjer), [
            '1. Navn: Ola; Fødselsdato: 04.03.2001; Kost: Vegetar',
            '2. Navn: Kari; Alder: 30',
            '3. gammel tekst'
        ]);
        sjekk('SvarTekst for ingen linjer er null', fr.svarTekstFor(felt, []), null);
        // Postnummer lagres som [nummer, sted, …] og vises som «0150 Oslo»,
        // ikke som en liste.
        const post = { Type: 'Delskjema', Delskjema: { Felter: [{ Type: 'Postnummer', Nokkel: '1', Tekst: { Verdi: 'Post' } }] } };
        // Et datakildefelt lagrer koden og viser teksten fra lista serveren
        // fylte (FasteData → Valg med Tekst/Verdi).
        const land = { Type: 'Delskjema', Delskjema: { Felter: [{ Type: 'Flervalg-dropdown', Nokkel: '1', Tekst: { Verdi: 'Land' },
            FasteData: '', Valg: [{ Tekst: 'Sverige', Verdi: 'SE' }, { Tekst: 'Norge', Verdi: 'NO' }] }] } };
        sjekk('datakildefelt vises med teksten', fr.svarTekstFor(land, [d.linjeTilSvar({ 1: ['SE'] })]), ['1. Land: Sverige']);
        sjekk('postnummer vises med sted', fr.svarTekstFor(post, [d.linjeTilSvar({ 1: ['0150', 'Oslo', 'x'] })]), ['1. Post: 0150 Oslo']);

        sjekk('gyldige linjer går', fr.valider(felt, linjer.slice(0, 2)), { ok: true });
        sjekk('ingen linjer når minst én kreves',
            fr.valider(felt, []), { ok: false, feilmelding: 'Legg til minst 1' });
        sjekk('ingen linjer uten min går', fr.valider({ ...felt, Min_linjer: 0 }, []), { ok: true });
        const fire = [linjer[0], linjer[0], linjer[0], linjer[0]];
        sjekk('for mange linjer', fr.valider(felt, fire), { ok: false, feilmelding: 'Høyst 3 linjer (4 nå)' });
        sjekk('for få linjer', fr.valider({ ...felt, Min_linjer: 2 }, [linjer[0]]),
            { ok: false, feilmelding: 'Legg til minst 2 (1 nå)' });
        sjekk('et obligatorisk felt mangler, med linje og felt',
            fr.valider(felt, [linjer[0], d.linjeTilSvar({ 4: ['30'] })]),
            { ok: false, feilmelding: 'Linje 2, Navn: Dette feltet er obligatorisk' });
        sjekk('feltets egen regel gjelder i linja',
            fr.valider(felt, [d.linjeTilSvar({ 2: ['Ola'], 4: ['200'] })]),
            { ok: false, feilmelding: 'Linje 1, Alder: Må være maks 120' });
        sjekk('en _rå-linje stopper ikke innsendingen', fr.valider(felt, ['ENC:abc']), { ok: true });
        sjekk('obligatorisk delskjema uten linjer',
            fr.valider({ ...felt, Min_linjer: 0, Obligatorisk: true }, []),
            { ok: false, feilmelding: 'Dette feltet er obligatorisk' });
    }

    // ---------- 6. koblet til der den gjelder ----------
    {
        const editor = les('frontend', 'editor.html');
        sjekk('editoren importerer frysingen fra delskjema.js',
            /import \{[^}]*frysFelter as frysDelskjemaFelter[^}]*\} from '\.\/js\/delskjema\.js'/.test(editor), true);
        sjekk('og bruker den', /frysDelskjemaFelter\(\{ \.\.\.def, Skjematype_id: id \}, forrige\)/.test(editor), true);
        sjekk('feltet har sin konfigurasjon', /case 'Delskjema':\s*typeConfig = delskjemaConfigHtml\(/.test(editor), true);
        sjekk('lista er bare egne delskjemaer', /t\.ErEier && t\.ErDelskjema/.test(editor), true);
        sjekk('skjematypen kan merkes som delskjema', /onchange="setErDelskjema\(this\.checked\)"/.test(editor), true);
        sjekk('og merket lagres', /data\.Er_delskjema = true/.test(editor), true);

        const fr2 = les('frontend', 'js', 'felt-render.js');
        sjekk('feltrenderen tegner feltet', /case 'Delskjema': return _lagDelskjema\(/.test(fr2), true);
        sjekk('og viser det', /felt\.Type === 'Delskjema'\) return _delskjemaVisning\(/.test(fr2), true);
        sjekk('og leser det ut', /type === 'Delskjema'[\s\S]{0,200}linjeTilSvar/.test(fr2), true);
        // Dialogen lagrer valgteksten per felt (_t), som uttrekket viser.
        sjekk('dialogen lagrer valgteksten', /const t = svarTekstFor\(f, svar\);\s*if \(t\) tekster\[f\.Nokkel\] = t;[\s\S]{0,40}ut\[delskjema\.TEKSTER\] = tekster;/.test(fr2), true);
        sjekk('tabellene bruker feltTekst', (fr2.match(/delskjema\.feltTekst\(f, linje, _delskjemaFeltTekst\)/g) || []).length, 2);

        const forside = les('frontend', 'velgskjematype.html');
        sjekk('forsiden gir et delskjema bare Rediger', /t\.ErEier && t\.ErDelskjema/.test(forside), true);
    }

    console.log(`\n${ok} OK, ${feil} feil`);
    process.exit(feil ? 1 : 0);
})().catch(e => { console.log('TESTEN KRASJET:', e.stack); process.exit(1); });
