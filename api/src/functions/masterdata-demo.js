/**
 * Demonstrator for masterdatakatalogen — bare admin.
 *
 *   GET  /api/masterdata-demo/katalog
 *     Katalogen (lib/masterdata-katalog.js) og klassene, til siden
 *     masterdata-demo.html. Med `feil`: det sjekkKatalog finner (tom = gyldig).
 *
 *   POST /api/masterdata-demo/finn
 *     Body: { type, filter?, mal?, bruker?, felt?: { ref: { verdi, type? } },
 *             seer?: 'admin'|'innlogget'|'anonym', maks? }
 *     Svarer { antall, poster: [{ verdi, visning, felt }], feil: [], ms }.
 *     `bruker` er hvem $bruker skal være — tom gir den innloggede admin-en.
 *     `seer` velger hvem som ser på: admin ser alt; innlogget og anonym viser
 *     hva et skjema for innloggede og et åpent skjema ville fått se.
 *
 * Leser bare; ingen eksisterende flyt bruker katalogen ennå. Se
 * docs/FORSLAG-MASTERDATAKATALOG.md.
 */
const { app } = require('@azure/functions');
const { hentInnloggetUpn, erAdmin } = require('../lib/auth');

const avvist = { status: 403, jsonBody: { status: 'avvist', melding: 'Krever admin' } };

app.http('masterdataDemoKatalog', {
    methods: ['GET'],
    authLevel: 'anonymous',
    route: 'masterdata-demo/katalog',
    handler: async (request) => {
        if (!hentInnloggetUpn(request) || !erAdmin(request)) return avvist;
        const kat = require('../lib/masterdata-katalog');
        return { status: 200, jsonBody: { katalog: kat.KATALOG, klasser: kat.KLASSER, feil: kat.sjekkKatalog() } };
    }
});

app.http('masterdataDemoFinn', {
    methods: ['POST'],
    authLevel: 'anonymous',
    route: 'masterdata-demo/finn',
    handler: async (request, context) => {
        const upn = hentInnloggetUpn(request);
        if (!upn || !erAdmin(request)) return avvist;
        let body;
        try { body = await request.json(); } catch { return { status: 400, jsonBody: { feil: ['Ugyldig JSON'] } }; }
        const kat = require('../lib/masterdata-katalog');
        const start = Date.now();
        try {
            const svar = await kat.finn({
                type: String(body?.type || ''),
                filter: String(body?.filter || ''),
                mal: body?.mal ? String(body.mal) : undefined,
                bruker: String(body?.bruker || upn),
                felt: body?.felt && typeof body.felt === 'object' ? body.felt : {},
                seer: ['admin', 'innlogget', 'anonym'].includes(body?.seer) ? body.seer : 'innlogget',
                maks: body?.maks
            });
            return { status: 200, jsonBody: { ...svar, ms: Date.now() - start } };
        } catch (e) {
            context.log(`masterdata-demo/finn: ${e.message}`);
            return { status: 500, jsonBody: { antall: 0, poster: [], feil: [`Lesingen feilet: ${e.message}`], ms: Date.now() - start } };
        }
    }
});
