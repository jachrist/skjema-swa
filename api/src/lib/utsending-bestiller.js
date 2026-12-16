/**
 * Hvem får se og styre en utsending — admin, og den som bestilte den.
 *
 * Ønsket 16.12.2026: den som bestiller en masseutsending med et skjema, skal
 * kunne følge den, sende den med en gang og purre, uten admin-rollen. Bare
 * for utsendinger hen selv har startet.
 *
 * «Selv har startet» leses av radene, ikke av batch-id-en: utsendingssteget
 * skriver `OpprettetAv = steg:<skjematype>/<sak>/<steg>` (lib/utsending-steg.js),
 * og det er serveren som setter det. Bestilleren er innsenderen av den saken.
 * Batch-id-en har samme form, men den kan velges fritt ved `POST /api/utsending`
 * og beviser ingenting.
 *
 * Alle radene i batchen må ha samme `OpprettetAv`. En batch-id som også er
 * skrevet av noen andre, er ikke bestillerens alene.
 *
 * En som ikke får tilgang, får 404 — det samme som for en batch som ikke
 * finnes. Batch-id-ene har en form man kan gjette, og svaret skal ikke si
 * hvilke saker som har en utsending.
 *
 * Modulene leses som objekter, så en test kan bytte dem ut.
 */
const utsendingStorage = require('./utsending-storage');
const forekomstStorage = require('./skjema-forekomst-storage');
const auth = require('./auth');

const STEG_KILDE = /^steg:([^/]+)\/([^/]+)\/([^/]+)$/;

/** «steg:<skjematype>/<sak>/<steg>» → { skjematypeId, skjemaId, steg }, ellers null. */
function bestillingFra(opprettetAv) {
    const m = STEG_KILDE.exec(String(opprettetAv || ''));
    return m ? { skjematypeId: m[1], skjemaId: m[2], steg: m[3] } : null;
}

const IKKE_FUNNET = { ok: false, status: 404, melding: 'Fant ingen utsending du har tilgang til med denne id-en' };

/**
 * @returns {Promise<{ ok: true, admin: boolean, upn: string, rader: object[], bestilling: object|null }
 *                  | { ok: false, status: number, melding: string }>}
 */
async function batchTilgang(request, batchId) {
    const upn = String(auth.hentInnloggetUpn(request) || '').trim().toLowerCase();
    if (!upn) return { ok: false, status: 401, melding: 'Ikke innlogget' };
    const id = String(batchId || '').trim();
    if (!id) return { ok: false, status: 400, melding: 'Mangler batch-id' };

    const rader = await utsendingStorage.listBatch(id);
    const kilder = new Set(rader.map(r => String(r.OpprettetAv || '')));
    const bestilling = kilder.size === 1 ? bestillingFra([...kilder][0]) : null;

    if (auth.erAdmin(request)) return { ok: true, admin: true, upn, rader, bestilling };

    if (!bestilling) return IKKE_FUNNET;
    const sak = await forekomstStorage.hentSkjema(bestilling.skjemaId, bestilling.skjematypeId);
    const innsender = String(sak?.Innsender_Epost || sak?.Innsender_epost || '').trim().toLowerCase();
    if (!innsender || innsender !== upn) return IKKE_FUNNET;
    return { ok: true, admin: false, upn, rader, bestilling };
}

/**
 * En rad slik bestilleren ser den: hvem, når, om de har svart — ikke HVA.
 * Svar-id-en ville vært en vei inn i svaret, og token-id-en hører til lenka.
 * Admin ser radene som før.
 */
function radForBestiller(r) {
    return {
        Mottaker: r.Mottaker,
        KanalHint: r.KanalHint,
        Innlogging: r.Innlogging === true,
        Opprettet: r.Opprettet,
        Utsendingsdato: r.Utsendingsdato,
        Sendt: r.Sendt,
        Besvart: !!r.SvarSkjemaId,
        SvarTid: r.SvarTid,
        SistPurret: r.SistPurret,
        Purredato: r.Purredato,
        Avslutningsdato: r.Avslutningsdato
    };
}

/** Tallene øverst på begge sidene, regnet ett sted. */
function oppsummer(rader, nåIso = new Date().toISOString()) {
    const antall = rader.length;
    const besvart = rader.filter(r => r.SvarSkjemaId || r.Besvart).length;
    const sendt = rader.filter(r => utsendingStorage.erSendt(r)).length;
    const venter = rader.filter(r => !utsendingStorage.erSendt(r) && !(r.SvarSkjemaId || r.Besvart)
        && !utsendingStorage.erAvsluttet(r, nåIso)).length;
    const innlogget = rader.filter(r => r.Innlogging === true).length;
    return { antall, besvart, ubesvart: antall - besvart, sendt, venter, innlogget, ekstern: antall - innlogget };
}

module.exports = { batchTilgang, bestillingFra, radForBestiller, oppsummer };
