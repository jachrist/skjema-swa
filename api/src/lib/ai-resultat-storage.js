/**
 * Resultatet av en AI-analyse, lagret til nettleseren henter det.
 *
 * ## Hvorfor
 *
 * SWA-gatewayen gir opp et kall til den lenkede Function App-en etter ca.
 * 45 s og svarer «Backend call failure» (HTTP 500). En PDF eksportert fra
 * Word har både tekst og bilde på hver side, og analysen av den kan ta
 * lenger tid enn det. 01.12.2026 feilet en slik fil hver gang — mens
 * Function App-en kjørte analysen ferdig, betalte for tokenene og kastet
 * svaret, fordi ingen lenger ventet på det. Editoren prøvde dessuten på nytt
 * ved 500, så den samme analysen ble kjørt og kastet to ganger.
 *
 * Nå sender editoren en `jobbId` med. Når analysen er ferdig — uansett
 * utfall — lagres svaret her, og editoren henter det med
 * `GET /api/ai/analyser-skjema/{jobbId}` hvis gatewayen ga opp.
 *
 * ## Form
 *
 * Container `ai-analyser`, ett blob per analyse:
 * `<avtrykk av UPN>/<jobbId>.json`. UPN-en står ikke i klartekst i navnet, og
 * den som henter må være den samme som startet: en annen UPN gir et annet
 * avtrykk, og blobbet finnes ikke for dem.
 *
 * Innholdet er skjemadefinisjonen AI-en laget — ikke fila som ble lastet
 * opp. Det slettes når det er hentet, og det som aldri hentes (dialogen ble
 * lukket), ryddes når samme bruker lagrer neste gang.
 */
const crypto = require('crypto');
const { containerKlient } = require('./blob');

const CONTAINER = 'ai-analyser';
/** Lagrede svar eldre enn dette ryddes. */
const MAKS_ALDER_MS = 24 * 3600 * 1000;
/** Nettleseren lager ID-en (crypto.randomUUID). Alt annet avvises. */
const JOBBID = /^[a-z0-9-]{8,64}$/;

function gyldigJobbId(id) {
    return JOBBID.test(String(id || ''));
}

function prefiks(upn) {
    const avtrykk = crypto.createHash('sha256')
        .update(String(upn || '').trim().toLowerCase()).digest('hex').slice(0, 32);
    return `${avtrykk}/`;
}

function blobNavn(upn, jobbId) {
    if (!gyldigJobbId(jobbId)) throw new Error('ugyldig jobbId');
    return `${prefiks(upn)}${jobbId}.json`;
}

/** Containeren. `deps.container` erstatter Azure i testene. */
async function container(deps = {}) {
    if (deps.container) return deps.container;
    const c = containerKlient(CONTAINER);
    try { await c.createIfNotExists(); } catch (e) { if (e.statusCode !== 409) throw e; }
    return c;
}

/**
 * Lagre svaret. Rydder samme brukers gamle svar på veien.
 *
 * Kaster ved feil — kalleren avgjør om svaret til nettleseren skal gå
 * likevel (det skal det: den som fortsatt venter, skal ikke miste et ferdig
 * resultat fordi lagringen feilet).
 */
async function lagre(upn, jobbId, svar, deps = {}) {
    const c = await container(deps);
    const navn = blobNavn(upn, jobbId);
    const tekst = JSON.stringify({ ...svar, lagret: new Date().toISOString() });
    await c.getBlockBlobClient(navn).upload(tekst, Buffer.byteLength(tekst), {
        blobHTTPHeaders: { blobContentType: 'application/json; charset=utf-8' }
    });

    const naa = deps.naa ? deps.naa() : Date.now();
    for await (const b of c.listBlobsFlat({ prefix: prefiks(upn) })) {
        if (b.name === navn) continue;
        const endret = b.properties?.lastModified ? new Date(b.properties.lastModified).getTime() : naa;
        if (naa - endret > MAKS_ALDER_MS) {
            await c.getBlockBlobClient(b.name).deleteIfExists().catch(() => {});
        }
    }
}

/**
 * Hent svaret og slett det. `null` betyr «ikke ferdig ennå» (eller aldri
 * startet, eller en annen bruker) — de tre skal ikke kunne skilles utenfra.
 */
async function hent(upn, jobbId, deps = {}) {
    const c = await container(deps);
    const blob = c.getBlockBlobClient(blobNavn(upn, jobbId));
    let buffer;
    try {
        buffer = await blob.downloadToBuffer();
    } catch (e) {
        if (e.statusCode === 404) return null;
        throw e;
    }
    await blob.deleteIfExists().catch(() => {});
    return JSON.parse(buffer.toString('utf8'));
}

module.exports = { lagre, hent, gyldigJobbId, CONTAINER, MAKS_ALDER_MS, _blobNavn: blobNavn };
