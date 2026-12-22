/**
 * PDF-generator for oppsummering av innsendt skjema.
 * Bygger på pdf-lib. Portert fra legacy azure-function-skjema/src/pdf-generator.js.
 *
 * Innhold:
 *   - Header + metadata (skjema-navn, id, innsender, datoer)
 *   - Behandlingshistorikk (steg med Beslutning != 0)
 *   - Seksjoner + spørsmål/svar (to-kolonne rad-layout)
 *   - Tidligere dialog (ekstern + intern), fra før Samtale fantes
 *   - Vedlegg: forside per fil, PNG/JPG embeddes, PDF-vedlegg merges
 *   - Footer: skjema-ID venstre, sidenummer høyre
 */

const { PDFDocument, StandardFonts, rgb, PageSizes } = require('pdf-lib');
const { kommentarerFor } = require('./behandling-kommentar');
const utfall = require('./behandling-utfall');

// Fargene i forslaget fra 22.12.2026.
const MORKBLAA = rgb(0.12, 0.31, 0.47); // streker, vedleggsforsider
const AKSENT = rgb(0.18, 0.42, 0.55);   // «FSKJEMA ID», «OPPRETTET»
const LYSBLAA = rgb(0.87, 0.92, 0.97);  // seksjonsstripa
const TEKST = rgb(0.13, 0.13, 0.13);
const MUTED = rgb(0.42, 0.42, 0.42);

// Størrelser i punkt. Samlet her, så «mer luft» er én endring, ikke tjue.
const LAYOUT = {
    sidemarg: 70, toppmarg: 60, bunnmarg: 60,
    tittel: 20, overskrift: 12, tekst: 10, liten: 9,
    linjehoyde: 1.3,       // linjeavstand som andel av skriftstørrelsen
    felt: 9,               // luft mellom to spørsmål
    foranOverskrift: 22    // luft over en overskrift
};

// Flere svar i samme felt: kryssbokser på én linje, delskjemalinjer under
// hverandre.
const SVARSKILLE = { Delskjema: '\n' };

// Saniter tekst for WinAnsi (StandardFonts). Bruker \uXXXX-escape overalt
// for å unngå at redigerings-verktøy normaliserer usynlige tegn og lager
// utilsiktede regex-ranges (tidligere versjon fikk NBSP → SPACE ved kopiering,
// noe som gjorde [0x20-0x200B] og fanget alle ASCII-tegn).
function san(s) {
    if (s === null || s === undefined) return '';
    return String(s)
        .replace(/\r\n?/g, '\n')
        // Diverse streker/minus -> bindestrek (U+2010..U+2015, U+2212)
        .replace(/[\u2010-\u2015\u2212]/g, '-')
        // Smarte enkle anfoerselstegn + prime (U+2018,2019,201A,201B,2032)
        .replace(/[\u2018\u2019\u201a\u201b\u2032]/g, "'")
        // Smarte doble anfoerselstegn + double-prime (U+201C..U+201F,2033)
        .replace(/[\u201c-\u201f\u2033]/g, '"')
        // Ellipsis (U+2026)
        .replace(/\u2026/g, '...')
        // NBSP + Unicode-mellomrom -> vanlig space
        .replace(/[\u00a0\u2000-\u200a\u202f\u205f\u3000]/g, ' ')
        // Zero-width space / word joiner / BOM/ZWNBSP -> fjern
        .replace(/[\u200b\u2060\ufeff]/g, '')
        // Line/paragraph separator -> space
        .replace(/[\u2028\u2029]/g, ' ')
        // Punktmarkoerer -> bindestrek (U+2022,2023,25E6,2043)
        .replace(/[\u2022\u2023\u25e6\u2043]/g, '-')
        .replace(/\u2122/g, '(TM)')
        .replace(/[\u00ae\u00a9]/g, '')
        // Kontroll-tegn unntatt LF (0x0A)
        .replace(/[\x00-\x09\x0B-\x1F\x7F-\x9F]/g, '')
        // Alt annet utenfor WinAnsi (LF + 0x20-0x7E + 0xA1-0xFF) -> '?'
        .replace(/[^\x0A\x20-\x7E\xA1-\xFF]/g, '?');
}

function flatLinje(s) { return san(s).replace(/\n+/g, ' ').trim(); }

// Norsk tid. Uten tidssonen skrev serveren (UTC) klokkeslettene en eller to
// timer for tidlig.
const SONE = 'Europe/Oslo';

function formatDato(iso) {
    if (!iso) return '-';
    try {
        return new Date(iso).toLocaleDateString('no-NO', {
            day: 'numeric', month: 'long', year: 'numeric',
            hour: '2-digit', minute: '2-digit', timeZone: SONE
        });
    } catch { return String(iso); }
}
function formatKortDato(iso) {
    if (!iso) return '';
    try {
        return new Date(iso).toLocaleDateString('no-NO', {
            day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', timeZone: SONE
        });
    } catch { return String(iso); }
}

/** «2026-12-15 11:20» i norsk tid — toppteksten. */
function tidsstempel(dato) {
    const d = Object.fromEntries(new Intl.DateTimeFormat('en-GB', {
        timeZone: SONE, year: 'numeric', month: '2-digit', day: '2-digit',
        hour: '2-digit', minute: '2-digit', hourCycle: 'h23'
    }).formatToParts(dato).map(p => [p.type, p.value]));
    return `${d.year}-${d.month}-${d.day} ${d.hour}:${d.minute}`;
}

/** «ID-6-74», eller «ID-74» uten skjematype. */
function bunnId(typeId, skjemaId) {
    return ['ID', typeId, skjemaId || '-'].filter(v => v !== '' && v !== null && v !== undefined).join('-');
}

/** «Navn (e-post)», eller det som finnes. */
function personTekst(navn, epost) {
    const n = String(navn || '').trim(), e = String(epost || '').trim();
    if (n && e && n.toLowerCase() !== e.toLowerCase()) return `${n} (${e})`;
    return n || e || '-';
}

function utledFerdigDato(skjema) {
    const b = skjema?.Behandling;
    if (!Array.isArray(b) || b.length === 0) return '';
    let siste = '';
    for (const s of b) {
        if (!Number(s?.Beslutning || 0)) return '';
        const d = s?.BehandletDato || '';
        if (d > siste) siste = d;
    }
    return siste;
}

/**
 * Slå opp spm-tekst fra skjematype-definisjon når skjemaet ikke har egen Tekst.
 */
function byggTekstMap(skjematype) {
    const map = {};
    if (!skjematype) return map;
    for (const s of (skjematype.Seksjoner || [])) {
        const sekNr = String(s.Seksjon_nummer);
        for (const f of (s.Felter || [])) {
            const nokkel = `${sekNr}-${String(f.Nummer).padStart(2, '0')}`;
            map[nokkel] = f.Tekst?.Verdi || '';
        }
    }
    return map;
}

/**
 * Generer oppsummerings-PDF.
 *
 * Utseendet følger forslaget fra 22.12.2026 («mer luft, lettere å lese»):
 * tittel med strek under, skjematypen i kursiv, metadata i 10 pt,
 * behandlingshistorikk med strek under overskriften, seksjoner med lys
 * blå stripe, og spørsmål over svar i stedet for to spalter. «Opprettet»
 * øverst til høyre er når PDF-en ble laget; bunnteksten er
 * «ID-<skjematype>-<skjema> | Side N».
 *
 * @param {Object} skjema - fullt format med Seksjoner/Felter/Svar + Behandling + Dialog
 * @param {Array}  vedleggData - [{ name, data (base64) }]
 * @param {Object} [skjematype] - definisjon for oppslag av spm-tekst
 * @param {{ naa?: Date }} [valg] - tidspunktet i toppteksten (testbart)
 * @returns {Promise<Buffer>}
 */
async function genererOppsummeringPdf(skjema, vedleggData = [], skjematype = null, { naa = new Date() } = {}) {
    const doc = await PDFDocument.create();
    const font = await doc.embedFont(StandardFonts.Helvetica);
    const fontBold = await doc.embedFont(StandardFonts.HelveticaBold);
    const fontKursiv = await doc.embedFont(StandardFonts.HelveticaOblique);

    const pageW = PageSizes.A4[0];
    const pageH = PageSizes.A4[1];
    const margin = LAYOUT.sidemarg;
    const contentW = pageW - 2 * margin;
    const topp = pageH - LAYOUT.toppmarg;
    const bunn = LAYOUT.bunnmarg;

    // Sidene vi tegner selv. Innflettede PDF-vedlegg får bunnteksten, men
    // ikke toppteksten — den kunne lagt seg oppå vedleggets eget innhold.
    const egneSider = new Set();
    function nySide() {
        page = doc.addPage(PageSizes.A4);
        egneSider.add(page);
        y = topp;
    }
    let page, y;
    nySide();

    const tekstMap = byggTekstMap(skjematype);

    /** Flytter ned. Får ikke `plass` plass på siden, begynner en ny først. */
    function sikrePlass(plass) {
        if (y - plass < bunn) nySide();
    }

    function skrivTekst(tekst, størrelse, skrifttype, farge, x) {
        page.drawText(flatLinje(tekst), {
            x: x || margin, y, size: størrelse, font: skrifttype, color: farge || TEKST
        });
    }

    /**
     * «Etikett: verdi», etiketten i fet. Verdien brytes; linjene etter den
     * første står under etiketten. Ingenting kuttes.
     */
    function skrivEtikett(etikett, verdi, størrelse, x = margin) {
        const lh = størrelse * LAYOUT.linjehoyde;
        const e = flatLinje(etikett) + ' ';
        const ex = fontBold.widthOfTextAtSize(e, størrelse);
        const [forste = '', ...resten] = wrapTekst(verdi, størrelse, font, contentW - (x - margin) - ex);
        sikrePlass(lh);
        y -= størrelse;
        page.drawText(e, { x, y, size: størrelse, font: fontBold, color: TEKST });
        page.drawText(forste, { x: x + ex, y, size: størrelse, font, color: TEKST });
        y -= lh - størrelse;
        if (resten.length) skrivLinjer(wrapTekst(resten.join(' '), størrelse, font, contentW - (x - margin)), størrelse, font, TEKST, x);
    }

    function wrapTekst(tekst, størrelse, skrifttype, maxBredde) {
        const bredde = (t) => skrifttype.widthOfTextAtSize(t, størrelse);
        const sanitert = san(tekst);
        const allLinjer = [];
        for (const orgLinje of sanitert.split('\n')) {
            if (orgLinje === '') { allLinjer.push(''); continue; }
            let linje = '';
            for (let o of orgLinje.split(' ')) {
                // Et ord som er bredere enn linja (en lang lenke) deles,
                // ellers renner det ut over kanten.
                while (bredde(o) > maxBredde && o.length > 1) {
                    if (linje) { allLinjer.push(linje); linje = ''; }
                    let n = o.length - 1;
                    while (n > 1 && bredde(o.slice(0, n)) > maxBredde) n--;
                    allLinjer.push(o.slice(0, n));
                    o = o.slice(n);
                }
                const test = linje ? linje + ' ' + o : o;
                if (bredde(test) > maxBredde && linje) {
                    allLinjer.push(linje);
                    linje = o;
                } else {
                    linje = test;
                }
            }
            if (linje) allLinjer.push(linje);
        }
        return allLinjer;
    }

    /** Linjer med fast linjeavstand, med sideskift mellom linjene ved behov. */
    function skrivLinjer(linjer, størrelse, skrifttype, farge, x = margin) {
        const lh = størrelse * LAYOUT.linjehoyde;
        for (const l of linjer) {
            sikrePlass(lh);
            y -= størrelse;
            skrivTekst(l, størrelse, skrifttype, farge, x);
            y -= lh - størrelse;
        }
    }

    /**
     * Overskrift. `stripe` er seksjonenes lyse blå bånd; uten er det bare en
     * strek under (behandlingshistorikk, samtale). Overskriften flyttes til
     * neste side hvis den ellers blir stående alene nederst.
     */
    function overskrift(tekst, { stripe = false } = {}) {
        const h = LAYOUT.overskrift + 10;
        sikrePlass(LAYOUT.foranOverskrift + h + LAYOUT.felt * 3);
        if (y !== topp) y -= LAYOUT.foranOverskrift;
        if (stripe) page.drawRectangle({ x: margin, y: y - h, width: contentW, height: h, color: LYSBLAA });
        page.drawText(flatLinje(tekst), {
            x: margin + 2, y: y - h + 6, size: LAYOUT.overskrift, font: fontBold, color: TEKST
        });
        page.drawLine({ start: { x: margin, y: y - h }, end: { x: margin + contentW, y: y - h }, thickness: 1, color: MORKBLAA });
        y -= h + 10;
    }

    // === TOPP ===
    const typeId = skjema.Skjematype_id ?? skjematype?.Skjematype_id ?? '';
    const tittel = skjema.Overskrift || skjema.Skjema_navn || 'Oppsummering';
    for (const l of wrapTekst(tittel, LAYOUT.tittel, font, contentW)) {
        y -= LAYOUT.tittel;
        skrivTekst(l, LAYOUT.tittel, font, TEKST);
        y -= 4;
    }
    y -= 2;
    page.drawLine({ start: { x: margin, y }, end: { x: margin + contentW, y }, thickness: 1, color: MORKBLAA });
    y -= 6;
    if (typeId !== '') {
        y -= 12;
        skrivTekst(`FSKJEMA ID ${typeId}`, 12, fontKursiv, AKSENT);
        y -= 8;
    }
    y -= 6;

    const ferdigDato = utledFerdigDato(skjema);
    const opprettetDato = skjema.Opprettet_dato || skjema.Opprettet || skjema.Innsendt_dato || '';
    const meta = [
        ['Skjemanummer:', skjema.Skjema_id || '-'],
        ['Innsender:', personTekst(skjema.Innsender_Navn || skjema.Innsender, skjema.Innsender_Epost || skjema.Innsender_epost)],
        ['Opprettet:', formatDato(opprettetDato)],
        ['Ferdigbehandlet:', ferdigDato ? formatDato(ferdigDato) : '-']
    ];
    for (const [nøkkel, verdi] of meta) skrivEtikett(nøkkel, verdi, LAYOUT.tekst);
    y -= 14;

    // === BEHANDLINGSHISTORIKK ===
    // Avgjorte steg, og steg med svar fra før en retting — et steg som venter
    // på ny behandling etter ompuss, har en historikk selv om det er uavgjort.
    const behandling = (skjema.Behandling || []).filter(b =>
        (b.Beslutning && b.Beslutning !== 0) || utfall.tidligereRunder(b).length > 0);
    if (behandling.length > 0) {
        overskrift('Behandlingshistorikk');
        const inn = margin + 12;
        const smal = LAYOUT.liten;
        for (const b of behandling) {
            // Utfallet kommer fra behandling-utfall.js — samme regel som
            // evaluering.html og visning.html. Linja leste `b.Beslutning`
            // alene, og i alle-modus er det den SISTE avgivelsen: to
            // behandlere med ulike anbefalinger ga én linje i utskriften,
            // og den andre vurderingen fantes bare i dataene.
            const samlet = utfall.samletUtfall(b);
            const avgjort = Number(b.Beslutning || 0) !== 0;
            const beslTekst = samlet.tekst || (Number(b.Beslutning) === 5 ? 'Hoppet over' : String(b.Beslutning));
            const dato = formatKortDato(b.BehandletDato || b.Tidspunkt);
            sikrePlass(LAYOUT.tekst * LAYOUT.linjehoyde * 2);
            skrivLinjer(wrapTekst(`${b.Steg}: ${b.Stegnavn || ''}.`, LAYOUT.tekst, fontBold, contentW), LAYOUT.tekst, fontBold, TEKST);
            const status = avgjort
                ? [beslTekst, dato, b.BehandletAv || b.Epost || ''].filter(Boolean).join(' / ')
                : 'Venter på ny behandling etter retting';
            skrivEtikett('Status:', status, LAYOUT.tekst, inn);
            // Hver behandlers eget svar, når det er flere. Står det «Ulike
            // vurderinger» over, er det denne linja som bærer innholdet.
            const enkelt = utfall.enkeltutfall(b);
            if (enkelt.length > 1) {
                for (const e of enkelt) {
                    skrivLinjer(wrapTekst(`${e.aktor}: ${e.tekst}`, smal, font, contentW - 24), smal, font, TEKST, inn + 12);
                }
            }
            // Kommentaren ligger i steg.Kommentar i standardmodus og i
            // Beslutninger[] når alle må avgjøre. PDF-en leste bare den
            // første, så en kommentar fra en kollegial behandling sto ikke
            // i arkivet i det hele tatt.
            for (const k of kommentarerFor(b)) {
                const merket = kommentarerFor(b).length > 1 && k.aktor
                    ? `Kommentar (${k.aktor}): ${k.kommentar}`
                    : `Kommentar: ${k.kommentar}`;
                skrivLinjer(wrapTekst(merket, smal, font, contentW - 12), smal, font, MUTED, inn);
            }
            // Svar fra før en retting (ompuss i «alle må avgjøre»). De teller
            // ikke lenger, men de er en del av saken — og kommentarene i dem
            // finnes ikke noe annet sted i arkivet.
            for (const r of utfall.tidligereRunder(b)) {
                skrivLinjer([`Før retting (sendt tilbake ${formatKortDato(r.nullstilt)}):`], smal, font, MUTED, inn);
                for (const e of r.utfall) {
                    const linje = `${e.aktor}: ${e.tekst}` + (e.kommentar ? ` - ${e.kommentar}` : '');
                    skrivLinjer(wrapTekst(linje, smal, font, contentW - 24), smal, font, MUTED, inn + 12);
                }
            }
            y -= 6;
        }
    }

    // === SEKSJONER ===
    for (const seksjon of (skjema.Seksjoner || [])) {
        const felter = (seksjon.Felter || []).filter(f => f.Type !== 'Informasjon');
        const harSvar = felter.some(f =>
            Array.isArray(f.Svar) && f.Svar.length > 0 && f.Svar.some(s => s !== '')
        );
        if (!harSvar) continue;

        const sekNr = String(seksjon.Seksjon_nummer || seksjon.Nummer || '');
        overskrift(seksjon.Seksjon_overskrift || seksjon.Overskrift || 'Seksjon ' + sekNr, { stripe: true });

        let visningsTeller = 0;
        for (const felt of felter) {
            visningsTeller++;
            // Par verdi med lagret visningstekst FØR tomme lukes bort, ellers
            // forskyves tekstene i forhold til verdiene.
            const lagretTekst = Array.isArray(felt.SvarTekst) ? felt.SvarTekst : null;
            const svar = (Array.isArray(felt.Svar) ? felt.Svar : [])
                .map((v, i) => (lagretTekst && lagretTekst[i]) ? String(lagretTekst[i]) : v)
                .filter(s => s !== '');
            if (svar.length === 0) continue;

            const nokkel = `${sekNr}-${String(felt.Nummer).padStart(2, '0')}`;
            const spørsmål = felt.Tekst?.Verdi || tekstMap[nokkel] || 'Felt ' + visningsTeller;
            const svarTekst = svar.join(SVARSKILLE[felt.Type] || ', ');

            const spLinjer = wrapTekst(visningsTeller + '. ' + spørsmål, LAYOUT.tekst, fontBold, contentW);
            const svLinjer = wrapTekst(svarTekst, LAYOUT.tekst, font, contentW);
            // Spørsmålet og første svarlinje holdes sammen på samme side.
            sikrePlass((spLinjer.length + 1) * LAYOUT.tekst * LAYOUT.linjehoyde);
            skrivLinjer(spLinjer, LAYOUT.tekst, fontBold, TEKST);
            skrivLinjer(svLinjer, LAYOUT.tekst, font, TEKST);
            y -= LAYOUT.felt;
        }
    }

    // === SAMTALE ===
    //
    // Deaktiveres lenken når saken lukkes, er denne PDF-en innsenderens eneste
    // kopi av samtalen. Da må den være her.
    //
    // Ingen filtrering: samtalen har ingen interne innlegg. Alt som står der,
    // har alle deltakerne allerede sett. Det er nettopp derfor den er trygg å
    // skrive ut i sin helhet — i motsetning til Dialog under, som må filtreres
    // av kalleren før den kommer hit.
    const samtale = Array.isArray(skjema.Samtale) ? skjema.Samtale : [];
    if (samtale.length > 0) {
        overskrift('Samtale');
        skrivInnlegg(samtale);
    }

    function skrivInnlegg(innlegg) {
        for (const i of innlegg) {
            const dato = formatKortDato(i.Dato || i.Tidspunkt);
            sikrePlass(LAYOUT.liten * LAYOUT.linjehoyde + LAYOUT.tekst * LAYOUT.linjehoyde);
            skrivLinjer([`${i.AvsenderNavn || i.Avsender || '-'} - ${dato}`], LAYOUT.liten, fontBold, MUTED);
            skrivLinjer(wrapTekst(i.Tekst || '', LAYOUT.tekst, font, contentW), LAYOUT.tekst, font, TEKST);
            y -= LAYOUT.felt;
        }
    }

    // === TIDLIGERE DIALOG (før Samtale) ===
    const dialog = Array.isArray(skjema.Dialog) ? skjema.Dialog : [];
    if (dialog.length > 0) {
        const ekstern = dialog.filter(i => (i.Type || i.DialogType) === 'ekstern');
        const intern = dialog.filter(i => (i.Type || i.DialogType) === 'intern');
        // «Ekstern dialog» het slik da det var den eneste veien til
        // innsenderen. Nå er det Samtale, og disse er historikk — navnene
        // følger grensesnittet, så en PDF og en skjerm sier det samme.
        for (const [tittel, innlegg] of [['Tidligere meldinger', ekstern], ['Intern dialog (kun saksbehandlere)', intern]]) {
            if (innlegg.length === 0) continue;
            overskrift(tittel);
            skrivInnlegg(innlegg);
        }
    }

    // === VEDLEGG ===
    if (vedleggData && vedleggData.length > 0) {
        for (let vi = 0; vi < vedleggData.length; vi++) {
            const v = vedleggData[vi];
            const ext = (v.name || '').split('.').pop().toLowerCase();
            const buffer = Buffer.from(v.data, 'base64');

            nySide();
            y = pageH / 2 + 20;
            const tittelBredde = fontBold.widthOfTextAtSize(`Vedlegg ${vi + 1}`, 28);
            page.drawText(`Vedlegg ${vi + 1}`, {
                x: pageW / 2 - tittelBredde / 2, y, size: 28, font: fontBold, color: MORKBLAA
            });
            y -= 30;
            const filnavnSafe = flatLinje(v.name);
            const navnBredde = font.widthOfTextAtSize(filnavnSafe, 14);
            page.drawText(filnavnSafe, {
                x: pageW / 2 - navnBredde / 2, y, size: 14, font, color: TEKST
            });

            if (['png', 'jpg', 'jpeg'].includes(ext)) {
                try {
                    const img = ext === 'png' ? await doc.embedPng(buffer) : await doc.embedJpg(buffer);
                    const dims = img.scaleToFit(contentW, topp - bunn - 20);
                    nySide();
                    page.drawImage(img, {
                        x: margin, y: topp - dims.height - 10,
                        width: dims.width, height: dims.height
                    });
                } catch (_) { /* ikke embed-bar */ }
            } else if (ext === 'pdf') {
                try {
                    const vedleggPdf = await PDFDocument.load(buffer);
                    const sider = await doc.copyPages(vedleggPdf, vedleggPdf.getPageIndices());
                    for (const s of sider) doc.addPage(s);
                } catch (e) {
                    nySide();
                    page.drawText(flatLinje('Kunne ikke embedde PDF-vedlegg: ' + (e.message || '')), {
                        x: margin, y: topp - 20, size: 8, font, color: MUTED
                    });
                }
            }
        }
    }

    // === TOPP- OG BUNNTEKST ===
    const opprettet = `OPPRETTET ${tidsstempel(naa)}`;
    const id = bunnId(typeId, skjema.Skjema_id);
    const sider = doc.getPages();
    for (let i = 0; i < sider.length; i++) {
        const s = sider[i];
        if (egneSider.has(s)) {
            const t = flatLinje(opprettet);
            s.drawText(t, {
                x: pageW - margin - fontBold.widthOfTextAtSize(t, 8), y: pageH - 38, size: 8, font: fontBold, color: AKSENT
            });
        }
        const b = flatLinje(`${id} | Side ${i + 1}`);
        s.drawText(b, {
            x: pageW - margin - font.widthOfTextAtSize(b, 9), y: 30, size: 9, font, color: TEKST
        });
    }

    return Buffer.from(await doc.save());
}

module.exports = { genererOppsummeringPdf, tidsstempel, bunnId, personTekst };
