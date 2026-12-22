/**
 * PDF-utseendet (22.12.2026, lib/pdf-generator.js).
 *
 * Forslaget ba om mer luft og lettere lesing. Denne testen kjører den
 * ekte generatoren mot en falsk `pdf-lib` som skriver ned hver tekst den
 * får tegne, med posisjon, størrelse og skrift. Da kan den kjøre uten
 * node_modules, og den sjekker det som kan gå galt uten at noen ser det:
 *
 *   - tekst som havner utenfor margen eller under bunnteksten,
 *   - en verdi som kuttes i stedet for å brytes,
 *   - spørsmålet på én side og svaret på neste,
 *   - topp- og bunnteksten, og tidssonen i dem.
 *
 * Kjøres med:  node api/test/pdf-utseende.test.js
 */
const Module = require('module');

let ok = 0, feil = 0;
function sjekk(navn, faktisk, forventet) {
    const a = JSON.stringify(faktisk), b = JSON.stringify(forventet);
    if (a === b) ok++;
    else { feil++; console.log(`FEIL  ${navn}\n      fikk      ${a}\n      forventet ${b}`); }
}

// ---------- falsk pdf-lib ----------
const A4 = [595.28, 841.89];
const BREDDE = 0.5; // hvert tegn er en halv skriftstørrelse bred
function lagFont(navn) { return { navn, widthOfTextAtSize: (t, s) => String(t).length * s * BREDDE }; }
function lagSide(kopiert = false) {
    return { kopiert, tekster: [], drawText(t, o) { this.tekster.push({ t, ...o, font: o.font.navn }); },
        drawRectangle() {}, drawLine() {}, drawImage() {} };
}
const falsk = {
    rgb: (r, g, b) => ({ r, g, b }),
    StandardFonts: { Helvetica: 'H', HelveticaBold: 'HB', HelveticaOblique: 'HI' },
    PageSizes: { A4 },
    PDFDocument: {
        async create() {
            const sider = [];
            return {
                async embedFont(n) { return lagFont(n); },
                addPage(s) { const p = Array.isArray(s) ? lagSide() : s; sider.push(p); return p; },
                getPages: () => sider,
                async copyPages(_, idx) { return idx.map(() => lagSide(true)); },
                async embedPng() { throw new Error('ikke i testen'); },
                async embedJpg() { throw new Error('ikke i testen'); },
                async save() { return new Uint8Array([1]); },
                _sider: sider
            };
        },
        async load() { return { getPageIndices: () => [0, 1] }; }
    }
};
let sisteDok;
const ekteCreate = falsk.PDFDocument.create;
falsk.PDFDocument.create = async () => (sisteDok = await ekteCreate());
const ekteLast = Module._load;
Module._load = function (f, ...r) { return f === 'pdf-lib' ? falsk : ekteLast.call(this, f, ...r); };

const pdf = require('../src/lib/pdf-generator');
const { genererOppsummeringPdf, tidsstempel, bunnId, personTekst } = pdf;

const f = (n, t, s, typ) => ({ Nummer: n, Type: typ || 'Tekst', Tekst: { Verdi: t }, Svar: [].concat(s) });
const LANG = 'Ord '.repeat(120).trim();
const LENKE = 'https://eksempel.no/' + 'x'.repeat(200);

function lagSkjema(antallFelt = 4) {
    return {
        Skjema_id: '74', Skjematype_id: 6, Skjema_navn: 'Anmodning om innkjøpsordre',
        Innsender_Navn: 'Snorre Jensen', Innsender_Epost: 'snojensen@mil.no',
        Opprettet_dato: '2026-09-23T05:33:00Z',
        Behandling: [{ Steg: 1, Stegnavn: 'Produsere innkjøpsordre', Beslutning: 1,
            BehandletDato: '2026-09-23T05:35:00Z', BehandletAv: 'en.veldig.lang.adresse@' + 'eksempel'.repeat(12) + '.no' }],
        Seksjoner: [
            { Seksjon_nummer: 1, Seksjon_overskrift: 'Generell informasjon',
                Felter: Array.from({ length: antallFelt }, (_, i) => f(i + 1, `Spørsmål ${i + 1}`, `Svar ${i + 1}`)) },
            { Seksjon_nummer: 2, Seksjon_overskrift: 'Lang tekst',
                Felter: [f(1, 'Beskrivelse', LANG), f(2, 'Lenke', LENKE)] },
            { Seksjon_nummer: 3, Seksjon_overskrift: 'Deltakere',
                Felter: [{ Nummer: 1, Type: 'Delskjema', Tekst: { Verdi: 'Deltakere' }, Svar: ['a', 'b'], SvarTekst: ['Ola · Norge', 'Kari · Algerie'] },
                    { Nummer: 2, Type: 'Avkrysning', Tekst: { Verdi: 'Valg' }, Svar: ['Rød', 'Blå'] }] }
        ]
    };
}

(async () => {
    // ---------- hjelperne ----------
    sjekk('tidsstempel i norsk vintertid', tidsstempel(new Date('2026-12-15T10:20:00Z')), '2026-12-15 11:20');
    sjekk('tidsstempel i norsk sommertid', tidsstempel(new Date('2026-07-01T22:05:00Z')), '2026-07-02 00:05');
    sjekk('bunnId med type', bunnId(6, '74'), 'ID-6-74');
    sjekk('bunnId uten type', bunnId('', '74'), 'ID-74');
    sjekk('person med navn og e-post', personTekst('Ola', 'ola@x.no'), 'Ola (ola@x.no)');
    sjekk('person der navnet er e-posten', personTekst('ola@x.no', 'OLA@x.no'), 'ola@x.no');
    sjekk('person uten noe', personTekst('', ''), '-');

    // ---------- en ekte kjøring ----------
    await genererOppsummeringPdf(lagSkjema(), [], null, { naa: new Date('2026-12-15T10:20:00Z') });
    const sider = sisteDok._sider;
    const alle = sider.flatMap((s, i) => s.tekster.map(t => ({ ...t, side: i + 1 })));
    const tekst = (re) => alle.filter(t => re.test(t.t));

    sjekk('topptekst på hver side', sider.every(s => s.tekster.some(t => t.t === 'OPPRETTET 2026-12-15 11:20')), true);
    sjekk('bunntekst på side 1', tekst(/^ID-6-74 \| Side 1$/).length, 1);
    sjekk('bunntekst på hver side', sider.every((s, i) => s.tekster.some(t => t.t === `ID-6-74 | Side ${i + 1}`)), true);
    sjekk('tittel i 20 pt', tekst(/^Anmodning om innkj/)[0]?.size, 20);
    sjekk('skjematypen i kursiv', tekst(/^FSKJEMA ID 6$/)[0]?.font, 'HI');
    sjekk('innsender med navn og e-post', tekst(/^Snorre Jensen \(snojensen@mil\.no\)$/).length, 1);
    sjekk('Opprettet i norsk tid', tekst(/^23\. september 2026 kl\. 07:33$/).length, 1);

    // Alt innhold innenfor margene: 70 pt på sidene, og over bunnteksten.
    const utenfor = alle.filter(t => t.x < 70 - 0.01 || t.x + t.t.length * t.size * BREDDE > A4[0] - 70 + 0.01);
    sjekk('ingen tekst utenfor sidemargene', utenfor.map(t => t.t.slice(0, 30)), []);
    const forLavt = alle.filter(t => !/^ID-6-74 \| Side/.test(t.t) && t.y < 60 - 0.01);
    sjekk('ingen tekst under bunnmargen', forLavt.map(t => t.t.slice(0, 30)), []);

    // Ingenting kuttes: den lange adressen står i sin helhet, delt på linjer.
    const adresse = 'en.veldig.lang.adresse@' + 'eksempel'.repeat(12) + '.no';
    const statusTekst = alle.filter(t => t.side === 1 && t.y < tekst(/^Status:/)[0].y + 0.01 && t.y > tekst(/^1\. Spørsmål 1$/)[0].y)
        .map(t => t.t).join('');
    sjekk('statuslinja kuttes ikke', statusTekst.replace(/\s/g, '').includes(adresse), true);
    sjekk('lang tekst kommer med i sin helhet',
        alle.filter(t => /^Ord/.test(t.t)).map(t => t.t).join(' ').split(' ').length, 120);
    sjekk('lang lenke deles og kommer med', alle.filter(t => /^https|^x+$/.test(t.t)).map(t => t.t).join(''), LENKE);

    // Spørsmål over svar, samme spalte, og svaret rett under.
    const sp = tekst(/^1\. Spørsmål 1$/)[0], sv = tekst(/^Svar 1$/)[0];
    sjekk('spørsmålet i fet', sp?.font, 'HB');
    sjekk('svaret under spørsmålet, i samme spalte', [sv?.x === sp?.x, sv?.y < sp?.y, sv?.side === sp?.side], [true, true, true]);
    sjekk('svar i 10 pt', sv?.size, 10);
    sjekk('delskjemalinjer under hverandre', [tekst(/^Ola · Norge$/).length, tekst(/^Kari · Algerie$/).length], [1, 1]);
    sjekk('kryssbokser på én linje', tekst(/^Rød, Blå$/).length, 1);

    // ---------- sideskift ----------
    // Mange felt: et spørsmål står aldri alene nederst på en side.
    await genererOppsummeringPdf(lagSkjema(60), [], null);
    const s2 = sisteDok._sider;
    sjekk('mange felt gir flere sider', s2.length > 2, true);
    let alene = 0;
    for (const [i, side] of s2.entries()) {
        const innhold = side.tekster.filter(t => !/^OPPRETTET|^ID-6-74/.test(t.t));
        const sist = innhold.sort((a, b) => a.y - b.y)[0];
        if (sist && /^\d+\. Spørsmål/.test(sist.t)) alene++;
        if (i > 0) {
            const forst = innhold.sort((a, b) => b.y - a.y)[0];
            if (forst && /^Svar \d+$/.test(forst.t)) alene++;
        }
    }
    sjekk('spørsmål og svar deles ikke av sideskift', alene, 0);

    // ---------- vedlegg ----------
    // Et innflettet PDF-vedlegg får bunnteksten, men ikke toppteksten oppå
    // sitt eget innhold.
    await genererOppsummeringPdf(lagSkjema(1), [{ name: 'v.pdf', data: Buffer.from('x').toString('base64') }], null);
    const kopierte = sisteDok._sider.filter(s => s.kopiert);
    sjekk('vedlegget ble flettet inn', kopierte.length, 2);
    sjekk('ingen topptekst på vedleggssider', kopierte.some(s => s.tekster.some(t => /^OPPRETTET/.test(t.t))), false);
    sjekk('bunntekst på vedleggssider', kopierte.every(s => s.tekster.some(t => /^ID-6-74 \| Side \d+$/.test(t.t))), true);

    console.log(`\n${ok} OK, ${feil} feil`);
    process.exit(feil ? 1 : 0);
})().catch(e => { console.log('TESTEN KRASJET:', e.stack); process.exit(1); });
