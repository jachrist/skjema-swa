/**
 * GET /api/sted/navn?lat=59.91273&lon=10.74609
 *
 * Stedsnavn nær punktet, til felttypen «Sted» — se lib/stedsnavn.js.
 * Krever innlogging. Svarer alltid 200 med `{ forslag, feil }` for et gyldig
 * punkt: et forslag som ikke kommer, skal ikke stoppe utfyllingen, men
 * årsaken skal stå i svaret.
 */
const { app } = require('@azure/functions');
const { hentInnloggetUpn } = require('../lib/auth');
const { stedsnavnNaer, gyldigPunkt } = require('../lib/stedsnavn');

app.http('stedsnavn', {
    methods: ['GET'],
    authLevel: 'anonymous',
    route: 'sted/navn',
    handler: async (request, context) => {
        if (!hentInnloggetUpn(request)) return { status: 401, jsonBody: { status: 'feil', melding: 'Ikke innlogget' } };
        const lat = Number(request.query.get('lat'));
        const lon = Number(request.query.get('lon'));
        if (!gyldigPunkt(lat, lon)) return { status: 400, jsonBody: { status: 'feil', melding: 'lat og lon må være gyldige desimalgrader' } };
        const svar = await stedsnavnNaer(lat, lon);
        if (svar.feil) context.log(`sted/navn: ${svar.feil}`);
        return { jsonBody: svar };
    }
});
