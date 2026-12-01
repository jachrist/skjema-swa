/**
 * POST /api/skjemaer/{skjematypeId}/{skjemaId}/pdf
 *   Body (valgfritt): { format: 'base64' } — hvis satt, returneres JSON
 *   { filnavn, innhold(base64), contentType }, ellers binær application/pdf.
 *
 * Tilgang: samme regel som hentSkjema (admin, eier, innsender eller behandler).
 * Vedlegg hentes fra Blob og embeddes i PDF.
 *
 * MERK at tilgang til PDF-en ikke er det samme som tilgang til ALT i den.
 * `pdf-generator.js` skriver en egen «Intern dialog»-seksjon, og innsender
 * skal ikke se den. Til 18.09.2026 gjorde hen det: lesestien filtrerte,
 * denne gjorde ikke. Begge kaller nå `skjulInterneInnlegg`.
 */
const { app } = require('@azure/functions');
const { hentInnloggetUpn, erAdmin, utenSwaRoller } = require('../lib/auth');
const skjemaStorage = require('../lib/skjema-storage');
const forekomstStorage = require('../lib/skjema-forekomst-storage');
const vedleggStorage = require('../lib/vedlegg-storage');
const { filtrerTyperPåTilgang } = require('../lib/tilgang');
const { erBehandlerPaaNoeSteg } = require('../lib/behandling');
const { genererOppsummeringPdf } = require('../lib/pdf-generator');
const kryptering = require('../lib/kryptering');
const dialogTilgang = require('../lib/dialog-tilgang');
const samtaleStorage = require('../lib/samtale-storage');
const { velgAuthvei, autentiserSak } = require('../lib/ekstern-auth');
const nokkelStorage = require('../lib/nokkel-storage');

async function harTilgang(skjema, skjematypeId, upn, request) {
    if (erAdmin(request)) return true;
    const upnLower = String(upn).toLowerCase();
    if ((skjema?.Innsender_Epost || '').toLowerCase() === upnLower) return true;

    // Eier på skjematypen
    const st = await skjemaStorage.hentSkjematype(skjematypeId);
    if (st) {
        const treff = await filtrerTyperPåTilgang([st], upn, 'Eiere');
        if (treff.length > 0) return true;
    }

    // Behandler på et hvilket som helst steg — aktivt, ferdig eller blokkert.
    // Regelen bor i behandling.js; den fantes i tre varianter, og PDF-en var
    // den ene som godtok BehandletAv men ikke Beslutninger[].Aktor. Et «alle
    // må avgjøre»-steg har markøren «alle-behandlere» der, så deltakerne falt
    // utenfor.
    return await erBehandlerPaaNoeSteg(skjema, upn);
}

async function hentAlleVedlegg(skjematypeId, skjemaId, log) {
    const filer = await vedleggStorage.listVedlegg(skjematypeId, skjemaId);
    const out = [];
    for (const f of filer) {
        try {
            const stream = await vedleggStorage.hentVedleggStream(skjematypeId, skjemaId, f.filnavn);
            if (stream?.buffer) out.push({ name: f.filnavn, data: stream.buffer.toString('base64') });
        } catch (e) {
            log(`pdf: kunne ikke lese vedlegg "${f.filnavn}": ${e.message}`);
        }
    }
    return out;
}

function byggFilnavn(skjemaId) {
    const nu = new Date().toISOString().substring(0, 10);
    return `Oppsummering_${skjemaId || 'skjema'}_${nu}.pdf`;
}

app.http('genererPdf', {
    methods: ['POST', 'GET'],
    authLevel: 'anonymous',
    route: 'skjemaer/{skjematypeId}/{skjemaId}/pdf',
    handler: async (request, context) => {
        let upn = hentInnloggetUpn(request);
        if (!upn && !request.headers.get('x-sak-token')) {
            return { status: 401, jsonBody: { status: 'feil', melding: 'Ikke innlogget' } };
        }
        try {
            const { skjematypeId, skjemaId } = request.params;
            // `let`, ikke `const`: dekrypteringen under bytter ut hele objektet.
            //
            // Den sto som `const` til 18.09.2026. Tilordningen kastet
            // «Assignment to constant variable», og catch-en rett under
            // svelget feilen og logget den som en dekrypteringsfeil. PDF-en
            // ble laget likevel — med [Kryptert] i hvert eneste felt. Altså en
            // ubrukelig PDF, levert med status 200, for hver kryptert
            // skjematype.
            let skjema = await forekomstStorage.hentSkjema(skjemaId, skjematypeId);
            if (!skjema) return { status: 404, jsonBody: { status: 'feil', melding: 'Skjema ikke funnet' } };

            // Ekstern innsender med lenke fra e-posten: PDF-en lages som for
            // innsenderen innlogget — samme rolle, samme skjulte innlegg.
            // Den tilgangssjekkene ser — se utenSwaRoller i lib/auth.js.
            let tilgangsKilde = request;
            if (velgAuthvei(request, upn) === 'sak') {
                const sak = autentiserSak(request, skjematypeId, skjemaId, skjema);
                if (!sak.ok) return { status: sak.status, jsonBody: { status: 'feil', melding: sak.melding } };
                upn = sak.mottaker;
                tilgangsKilde = utenSwaRoller(request);
            }

            if (!(await harTilgang(skjema, skjematypeId, upn, tilgangsKilde))) {
                return { status: 403, jsonBody: { status: 'avvist', melding: 'Ingen tilgang' } };
            }

            // Bruk Skjema_navn fra definisjonen for header hvis skjemaet ikke har det
            let st;
            try {
                st = await skjemaStorage.hentSkjematype(skjematypeId);
                if (!skjema.Skjema_navn && !skjema.Overskrift && st?.JSON?.Skjema_navn) {
                    skjema.Skjema_navn = st.JSON.Skjema_navn;
                }
            } catch (_) { /* ikke kritisk */ }

            // Auto-dekryptering hvis skjemaet er kryptert
            const erKryptert = skjema?.Kryptert === true || (typeof skjema?.Kryptert === 'string' && skjema.Kryptert.length > 0);
            if (erKryptert) {
                try {
                    const nokkel = await nokkelStorage.hentNokkel(skjematypeId);
                    if (nokkel) {
                        skjema = kryptering.dekrypterSkjema(skjema, nokkel);
                        context.log(`pdf: dekrypterte skjema ${skjemaId}`);
                    } else {
                        context.log(`pdf: skjema ${skjemaId} er kryptert men nøkkel mangler — genererer med [Kryptert]-verdier`);
                    }
                } catch (e) {
                    context.log(`pdf: dekryptering feilet — ${e.message}`);
                }
            }

            // Etter dekrypteringen, før generatoren: interne innlegg skal ikke
            // ut til innsender. Rollen avgjøres av den samme funksjonen som
            // lesestien bruker — én regel, to kallsteder.
            const rolle = await dialogTilgang.tilgangsRolle(skjema, skjematypeId, upn, tilgangsKilde);
            dialogTilgang.skjulInterneInnlegg(skjema, rolle);

            // Samtalen ligger i egen tabell, ikke i skjemaet. Uten dette
            // oppslaget ville PDF-en vært tom der samtalen skulle stått — og
            // den er innsenderens eneste kopi etter at saken lukkes.
            //
            // Best-effort: en PDF uten samtale er bedre enn ingen PDF, men det
            // skal stå i loggen at den mangler.
            try {
                skjema.Samtale = await samtaleStorage.hentInnlegg(skjematypeId, skjemaId);
            } catch (e) {
                context.log(`pdf: kunne ikke hente samtalen — ${e.message}`);
            }

            const log = (m) => context.log(m);
            const vedlegg = await hentAlleVedlegg(skjematypeId, skjemaId, log);
            // Send skjematype-definisjonen som tredje arg — så PDF-generatoren
            // kan slå opp spm-tekst når skjemaet ikke har egen Tekst-egenskap
            // (innsendt fullt format har KUN Nummer/Type/Svar per felt).
            const buffer = await genererOppsummeringPdf(skjema, vedlegg, st?.JSON || null);
            const filnavn = byggFilnavn(skjemaId);

            // Query-param eller body kan overstyre format
            let format = null;
            try {
                if (request.method === 'POST') {
                    const body = await request.json().catch(() => ({}));
                    format = body?.format;
                }
            } catch (_) { /* ignorer */ }
            format = format || request.query.get('format');

            if (format === 'base64') {
                return { jsonBody: {
                    filnavn,
                    innhold: buffer.toString('base64'),
                    contentType: 'application/pdf'
                }};
            }

            return {
                status: 200,
                headers: {
                    'Content-Type': 'application/pdf',
                    'Content-Disposition': `attachment; filename="${filnavn}"`
                },
                body: buffer
            };
        } catch (e) {
            context.log('pdf FEIL:', e.message, e.stack);
            return { status: 500, jsonBody: { status: 'feil', melding: e.message } };
        }
    }
});
