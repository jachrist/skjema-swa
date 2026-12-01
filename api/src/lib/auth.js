/**
 * SWA-auth-helper.
 *
 * Static Web Apps injiserer x-ms-client-principal på autentiserte requests.
 * Headeren er base64-encoded JSON med { userDetails, claims, userRoles, ... }.
 *
 * Modulen er backward-kompatibel: hvis headeren mangler returnerer
 * hentInnloggetUpn null. Kalleren avgjør om det skal 401 eller behandles anonymt.
 */

const crypto = require('crypto');

function lesPrincipal(request) {
    if (!request?.headers?.get) return null;
    const header = request.headers.get('x-ms-client-principal');
    if (!header) return null;
    try {
        return JSON.parse(Buffer.from(header, 'base64').toString('utf8'));
    } catch (_) {
        return null;
    }
}

function hentInnloggetUpn(request) {
    const p = lesPrincipal(request);
    return p?.userDetails ? String(p.userDetails).toLowerCase() : null;
}

function hentBrukerRoller(request) {
    const p = lesPrincipal(request);
    return Array.isArray(p?.userRoles) ? p.userRoles : [];
}

/**
 * Navnet på den innloggede, fra claims i x-ms-client-principal.
 *
 * MERK: SWA sender ikke claims videre til managed functions — verifisert på
 * dev 16.09.2026. Denne returnerer derfor null i praksis, og navnet hentes
 * fra Brukernavn-tabellen i stedet. Se lib/brukernavn-storage.js. Den blir
 * stående: begynner plattformen å sende claims, er dette den ferskeste
 * kilden, og da virker den uten at noe må endres.
 *
 * Returnerer null når navnet ikke finnes — ikke UPN-en. «Vi vet ikke» og
 * «navnet er e-postadressen» er to ulike ting, og bare kalleren vet hvilken
 * av dem som skal lagres eller vises.
 *
 * Claim-navnene varierer med hvordan SWA er satt opp: en egendefinert
 * AAD-registrering sender claims videre slik de står i id-tokenet
 * (`name`, `given_name`, `family_name`), mens plattformens egne mappinger
 * bruker de lange URI-formene. Begge godtas.
 *
 * `http://schemas.xmlsoap.org/ws/2005/05/identity/claims/name` er med sist og
 * med forbehold: i AAD-mappingen inneholder den ofte `preferred_username`,
 * altså e-postadressen. Et «navn» som er en e-postadresse er ikke et navn, og
 * ville her blitt lagret som Innsender_Navn for all ettertid.
 */
const NAVN_CLAIMS = [
    'name',
    'http://schemas.microsoft.com/identity/claims/displayname'
];
const FORNAVN_CLAIMS = ['given_name', 'http://schemas.xmlsoap.org/ws/2005/05/identity/claims/givenname'];
const ETTERNAVN_CLAIMS = ['family_name', 'http://schemas.xmlsoap.org/ws/2005/05/identity/claims/surname'];
const NAVN_CLAIMS_USIKRE = ['http://schemas.xmlsoap.org/ws/2005/05/identity/claims/name'];

function claimVerdi(claims, typer) {
    for (const t of typer) {
        const treff = claims.find(c => String(c?.typ || c?.type || '').toLowerCase() === t);
        const val = String(treff?.val || treff?.value || '').trim();
        if (val) return val;
    }
    return '';
}

function erEpostlignende(s) {
    return /\S+@\S+/.test(s);
}

/**
 * Navnet ut av en claims-liste.
 *
 * Egen funksjon fordi claims når oss to veier: i principal-headeren (her) og
 * i JSON-kroppen SWA sender til rollekilden. Med to kopier av regelen ville en
 * bruker kunne få ett navn ved innlogging og et annet ved lagring.
 */
function navnFraClaims(claims) {
    const liste = Array.isArray(claims) ? claims : [];
    if (liste.length === 0) return null;

    const navn = claimVerdi(liste, NAVN_CLAIMS);
    if (navn && !erEpostlignende(navn)) return navn;

    const fornavn = claimVerdi(liste, FORNAVN_CLAIMS);
    const etternavn = claimVerdi(liste, ETTERNAVN_CLAIMS);
    if (fornavn || etternavn) return [fornavn, etternavn].filter(Boolean).join(' ');

    const usikkert = claimVerdi(liste, NAVN_CLAIMS_USIKRE);
    if (usikkert && !erEpostlignende(usikkert)) return usikkert;

    return null;
}

function hentInnloggetNavn(request) {
    return navnFraClaims(lesPrincipal(request)?.claims);
}

/**
 * App-rollen i Entra som gir admin. Opprettet på innloggingsappen
 * 01.12.2026, prøvd i dev samme dag. Leses ved innlogging i `roller-swa.js`
 * (`adminVedInnlogging`), aldri per forespørsel: claims når ikke fram til
 * API-et (verifisert 16.09.2026).
 */
const ENTRA_ADMIN_ROLLE = 'Skjema.Admin';

/**
 * Claim-typene app-rollene kan komme i. En egendefinert AAD-registrering
 * sender id-tokenets `roles`; plattformens mapping bruker URI-formen.
 */
const ROLLE_CLAIMS = ['roles', 'http://schemas.microsoft.com/ws/2008/06/identity/claims/role'];

/**
 * App-rollene i en claims-liste fra SWA, sortert og uten duplikater.
 * Tom liste når ingen rolle-claim finnes.
 */
function entraRoller(claims) {
    if (!Array.isArray(claims)) return [];
    const ut = new Set();
    for (const c of claims) {
        const typ = String(c?.typ || c?.type || '').toLowerCase();
        if (!ROLLE_CLAIMS.includes(typ)) continue;
        const val = String(c?.val || c?.value || '').trim();
        if (val) ut.add(val);
    }
    return [...ut].sort();
}

/**
 * Står UPN-en i ADMIN_UPNS (kommaseparert app setting)?
 *
 * Overgangskilden. Når ADMIN_UPNS er tom i alle miljøene, fjernes den — og
 * da kan ingen gjøre seg selv til admin ved å endre en app setting.
 */
function iAdminListen(upn) {
    if (!upn) return false;
    const liste = String(process.env.ADMIN_UPNS || '')
        .toLowerCase()
        .split(',')
        .map(s => s.trim())
        .filter(Boolean);
    return liste.includes(String(upn).toLowerCase());
}

/**
 * Skal denne brukeren få SWA-rollen «admin» ved innlogging?
 *
 * DEN ENE REGELEN for hvem som er admin. Kalles av `roller-swa.js`, som
 * SWA spør ved innlogging; svaret legges i brukerens principal og leses av
 * `erAdmin(request)` på hver forespørsel.
 *
 *   Entra-rollen `Skjema.Admin`  — kilden fra 01.12.2026
 *   ADMIN_UPNS                   — overgangen; tømmes per miljø
 */
function adminVedInnlogging(bruker) {
    const upn = String(bruker?.userDetails || '').trim();
    if (!upn) return false;
    return entraRoller(bruker?.claims).includes(ENTRA_ADMIN_ROLLE) || iAdminListen(upn);
}

/**
 * Er den innloggede bak DENNE forespørselen admin?
 *
 * Tar forespørselen, ikke UPN-en. Admin avgjøres ved innlogging
 * (`adminVedInnlogging`) og står som rollen «admin» i
 * `x-ms-client-principal`, som bare SWA kan sette: Function App-en svarer
 * 401 på kall som ikke kommer gjennom SWA (målt i prod 01.12.2026).
 *
 * ADMIN_UPNS leses også her i overgangen, så den som LEGGES TIL i lista blir
 * admin uten å logge inn på nytt. Det motsatte gjelder ikke: rollen fra
 * innloggingen står i SWA-sesjonen, og den som FJERNES — fra lista eller fra
 * Entra-rollen — er admin til neste innlogging. Haster det, må brukerens
 * innlogging trekkes tilbake i Entra (revoke sessions). Forsvinner med
 * lista.
 *
 * Til 01.12.2026 tok den UPN-en. En UPN alene kan ikke bære Entra-rollen,
 * og et kall med en streng kaster derfor — et glemt sted skal bli en tydelig
 * 500, ikke en stille «nei» for alle Entra-administratorer.
 */
/**
 * Forespørselen slik tilgangssjekkene skal se den når identiteten kommer fra
 * en lenke (sak-token), ikke fra innloggingen.
 *
 * `velgAuthvei` lar tokenet gå foran en eventuell innlogging: saken skal
 * vises slik MOTTAKEREN ser den. Da `erAdmin` tok UPN-en, ble mottakerens
 * UPN sjekket. Nå leser den SWA-rollene i forespørselen — og uten denne ville
 * en innlogget administrator som åpner en sak-lenke, fått se den som admin,
 * med interne innlegg, i en visning som skal være innsenderens.
 *
 * Bare `headers.get` finnes på objektet: det er alt tilgangssjekkene leser.
 */
function utenSwaRoller(request) {
    return {
        headers: {
            get: (h) => (String(h).toLowerCase() === 'x-ms-client-principal'
                ? null : (request?.headers?.get?.(h) ?? null))
        }
    };
}

function erAdmin(request) {
    if (!request || typeof request !== 'object' || !request.headers) {
        throw new TypeError('erAdmin() tar forespørselen (request), ikke UPN-en');
    }
    if (hentBrukerRoller(request).includes('admin')) return true;
    return iAdminListen(hentInnloggetUpn(request));
}

/**
 * Gyldig `x-flow-key` fra en Power Automate-flyt?
 *
 * Flytene har ingen Entra-identitet, så en delt nøkkel i en header er det de
 * har. Nøkkelen hashes før sammenligningen: da er lengdene alltid like, og
 * `timingSafeEqual` kan brukes uten å kreve at nøklene er like lange på
 * forhånd — og svartiden røper ikke lengden på den riktige nøkkelen.
 *
 * Den innkommende trimmes. Power Automate legger lett på et linjeskift når
 * verdien kommer fra en variabel eller en Compose.
 *
 * `grunn` er til logg og feilmelding, og sier aldri noe om den forventede
 * verdien utover om den er satt.
 */
function harFlytNokkel(request) {
    const konfigurert = String(process.env.FLOW_CALLBACK_KEY || '').trim();
    if (!konfigurert) return { ok: false, grunn: 'FLOW_CALLBACK_KEY er ikke satt på serveren' };

    const gitt = String(request?.headers?.get?.('x-flow-key') || '').trim();
    if (!gitt) return { ok: false, grunn: 'x-flow-key-header mangler eller er tom' };

    const a = crypto.createHash('sha256').update(gitt).digest();
    const b = crypto.createHash('sha256').update(konfigurert).digest();
    return crypto.timingSafeEqual(a, b)
        ? { ok: true }
        : { ok: false, grunn: 'x-flow-key matcher ikke' };
}

module.exports = {
    hentInnloggetUpn, hentInnloggetNavn, navnFraClaims, hentBrukerRoller, erAdmin, harFlytNokkel,
    entraRoller, ENTRA_ADMIN_ROLLE, iAdminListen, adminVedInnlogging, utenSwaRoller
};
