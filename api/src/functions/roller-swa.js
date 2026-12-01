/**
 * Rollekilde for Static Web Apps.
 *
 *   POST /api/roller-swa   →  { "roles": ["admin"] }
 *
 * SWA kaller dette endepunktet én gang ved innlogging, og legger rollene det
 * svarer med inn i brukerens principal. Det er DE rollene `allowedRoles` i
 * staticwebapp.config.json sjekker mot — ikke ADMIN_UPNS, og ikke rollene våre
 * i Rollemedlemskap-tabellen.
 *
 * Uten denne har ingen rollen «admin», og ruter som krever den er stengt for
 * alle. Det var nettopp det som skjedde da konfigurasjonen endelig trådte i
 * kraft 02.09.2026: /admin.html ble utilgjengelig også for administratorer.
 *
 * Kilden til sannhet er fortsatt ADMIN_UPNS, den samme env-varen `erAdmin()`
 * bruker i handlerne. Da kan de to lagene ikke komme i utakt.
 *
 * Kalles server-til-server av SWA-plattformen, ikke fra nettleseren, og må
 * derfor være anonym i ruteoppsettet. Payloaden er formet av plattformen:
 *   { identityProvider, userId, userDetails, claims: [{ typ, val }] }
 *
 * `claims` er grunnen til at endepunktet gjør én ting til enn å svare med
 * roller: det er det ENESTE stedet navnet på brukeren er tilgjengelig.
 * Client principal-headeren resten av API-et får, inneholder ikke claims
 * (verifisert på dev 16.09.2026). Se `lib/brukernavn-storage.js`.
 */
const { app } = require('@azure/functions');
const { erAdmin, navnFraClaims, entraRoller, ENTRA_ADMIN_ROLLE } = require('../lib/auth');
const brukernavn = require('../lib/brukernavn-storage');

/**
 * Navnet i payloaden fra SWA.
 *
 * Samme regel som `hentInnloggetNavn` i lib/auth.js — bokstavelig talt: begge
 * går gjennom `navnFraClaims`. Kilden er den eneste forskjellen. Her er det
 * JSON-kroppen av rollekallet, der er det principal-headeren.
 */
function navnFor(bruker) {
    return navnFraClaims(bruker?.claims) || '';
}

/**
 * Rollene en bruker skal ha, ut fra det SWA forteller om identiteten.
 *
 * Eksportert for test — dette er sikkerhetsrelevant logikk, og den skal ikke
 * kunne endres uten at noe sier fra.
 */
function rollerFor(bruker) {
    const upn = String(bruker?.userDetails || '').trim();
    if (!upn) return [];
    return erAdmin(upn) ? ['admin'] : [];
}

/**
 * Logglinja for ett rollekall.
 *
 * Fra 01.12.2026 sier den også hvilke app-roller Entra sendte, og om de er
 * enige med ADMIN_UPNS. Det er forarbeidet til å flytte admin-kilden til
 * Entra: før byttet skal loggen vise at `Skjema.Admin` faktisk kommer fram
 * for hver administrator — og ingen «AVVIK». Bare rollenavnene logges, ikke
 * claims ellers.
 */
function logglinje(bruker, roller) {
    const fraEntra = entraRoller(bruker?.claims);
    const iLista = roller.includes('admin');
    const harRollen = fraEntra.includes(ENTRA_ADMIN_ROLLE);
    const avvik = iLista === harRollen ? ''
        : (iLista
            ? ` — AVVIK: i ADMIN_UPNS, men mangler ${ENTRA_ADMIN_ROLLE} i Entra`
            : ` — AVVIK: har ${ENTRA_ADMIN_ROLLE} i Entra, men står ikke i ADMIN_UPNS`);
    return `roller-swa: ${bruker?.userDetails || '(ingen userDetails)'}`
        + ` → ${roller.length > 0 ? roller.join(', ') : 'ingen roller'}`
        + `; Entra-roller: ${fraEntra.length ? fraEntra.join(', ') : 'ingen'}`
        + avvik;
}

app.http('rollerSwa', {
    methods: ['POST'],
    authLevel: 'anonymous',
    route: 'roller-swa',
    handler: async (request, context) => {
        try {
            const bruker = await request.json();
            const roller = rollerFor(bruker);
            // Én linje per kall, også når svaret er tomt.
            //
            // Til 15.09.2026 ble bare treff logget. Da sto det ingenting i
            // loggen når noen ikke fikk rollen — og «ingen linje» kunne bety
            // både at kallet aldri kom fram og at det kom fram uten treff. Det
            // er to helt ulike feil: den ene ligger i konfigurasjonen, den
            // andre i ADMIN_UPNS.
            //
            // Kostnaden er én linje per innlogging. Den dagen rollen mangler,
            // er det denne linjen som sier hvilken av de to det er.
            // Fang navnet mens vi har claims. Dette er eneste anledning —
            // resten av API-et får aldri se dem.
            //
            // Etter loggingen og rett før svaret, med vilje: rollene er
            // avgjort uansett hva som skjer her. En feilende tabellskriving
            // skal ikke kunne stenge noen ute av administrasjonssidene, og
            // settNavn kaster derfor ikke — den returnerer false.
            const navn = navnFor(bruker);
            if (navn) {
                const lagret = await brukernavn.settNavn(bruker?.userDetails, navn);
                if (!lagret) context.log(`roller-swa: kunne ikke lagre navn for ${bruker?.userDetails}`);
            } else {
                context.log(`roller-swa: ingen navn-claim for ${bruker?.userDetails || '(ukjent)'}`);
            }

            context.log(logglinje(bruker, roller));
            return { jsonBody: { roles: roller } };
        } catch (e) {
            // Feiler dette, logger SWA brukeren inn uten ekstra roller. Det er
            // riktig retning å feile i: ingen får mer tilgang enn de skal.
            context.log('roller-swa FEIL:', e.message);
            return { jsonBody: { roles: [] } };
        }
    }
});

module.exports = { _rollerFor: rollerFor, _navnFor: navnFor, _logglinje: logglinje };
