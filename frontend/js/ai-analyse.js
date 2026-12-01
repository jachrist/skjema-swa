/**
 * AI-importen: send fila, og hent svaret selv om gatewayen gir opp.
 *
 * SWA-gatewayen avbryter et kall til API-et etter ca. 45 s og svarer
 * «Backend call failure» — ren tekst, HTTP 500. API-et kjører analysen
 * ferdig likevel. Til 01.12.2026 var svaret da tapt, og editoren prøvde på
 * nytt: samme analyse to ganger, begge kastet. En PDF eksportert fra Word
 * feilet slik hver gang.
 *
 * Nå sendes en `jobbId` med. Kommer det ikke JSON tilbake fra API-et —
 * gatewayen ga opp, eller forbindelsen brøt — spør vi etter svaret på
 * `GET /api/ai/analyser-skjema/{jobbId}` til det er lagret. Analysen
 * startes aldri på nytt.
 *
 * Et JSON-svar fra API-et (også en feil) er svaret, og leveres som det er.
 */

const STI = '/api/ai/analyser-skjema';

/** Ny jobbId. Samme form som API-et godtar: små bokstaver, sifre og «-». */
export function nyJobbId() {
    if (globalThis.crypto?.randomUUID) return globalThis.crypto.randomUUID();
    return `j-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`;
}

/** JSON-svaret fra API-et, eller null hvis det ikke var vårt (gateway, nett). */
async function lesJson(res) {
    try {
        const tekst = await res.text();
        const svar = JSON.parse(tekst);
        return svar && typeof svar === 'object' && typeof svar.status === 'string' ? svar : null;
    } catch {
        return null;
    }
}

/**
 * @param {object} body  { filnavn, contentType, base64, jobbId }
 * @param {object} opt
 *   fetchFn      fetch (byttes i testene)
 *   vent         (ms) => Promise — ventetiden mellom hvert spørsmål
 *   visStatus    (tekst) => void
 *   intervallMs  mellom hvert spørsmål (standard 5 s)
 *   maksVentMs   hvor lenge vi spør (standard 5 min — Function App-ens grense)
 * @returns {Promise<{ httpStatus: number, svar: object, hentetEtterpaa: boolean }>}
 */
export async function analyserMedVenting(body, {
    fetchFn = (...a) => fetch(...a),
    vent = (ms) => new Promise(r => setTimeout(r, ms)),
    visStatus = () => {},
    intervallMs = 5000,
    maksVentMs = 5 * 60 * 1000
} = {}) {
    if (!body?.jobbId) throw new Error('analyserMedVenting: jobbId mangler');

    let res = null;
    try {
        res = await fetchFn(STI, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(body)
        });
    } catch {
        res = null; // forbindelsen brøt — svaret kan likevel komme
    }
    if (res) {
        const svar = await lesJson(res);
        if (svar) return { httpStatus: res.status, svar, hentetEtterpaa: false };
    }

    // Gatewayen ga opp. API-et jobber videre og lagrer svaret.
    visStatus('⏳ Analysen tar lang tid — venter på resultatet…');
    let ventet = 0;
    while (ventet < maksVentMs) {
        await vent(intervallMs);
        ventet += intervallMs;
        let r;
        try {
            r = await fetchFn(`${STI}/${encodeURIComponent(body.jobbId)}`, { method: 'GET' });
        } catch {
            continue;
        }
        const svar = await lesJson(r);
        if (!svar || svar.status === 'pågår') {
            visStatus(`⏳ Analysen tar lang tid — venter på resultatet (${Math.round(ventet / 1000)} s)…`);
            continue;
        }
        return { httpStatus: r.status, svar, hentetEtterpaa: true };
    }
    throw new Error(`Analysen ble ikke ferdig innen ${Math.round(maksVentMs / 60000)} minutter. `
        + 'Se Administrasjon → Hendelser (ai.analyser-skjema) for om den kom fram.');
}
