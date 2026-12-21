/**
 * Hvem får endre et skjema som alt finnes? (21.12.2026)
 *
 * `lagreSkjema` sjekket bare at en innlogget bruker hadde publikum-tilgang
 * til skjematypen — ikke at skjemaet var hens eget. Med en Skjema_id kunne
 * hvem som helst med tilgang til skjematypen overskrive en annens svar og
 * status. Bare eksterne (OTP) ble prøvd mot innsenderen. Funnet da
 * behandlere skulle få rette saken i registeret ($registerlenke).
 *
 * Regelen, for en innlogget bruker:
 *
 *   - et nytt skjema                       → hvem som helst med tilgang
 *   - innsenderen selv                     → som før
 *   - eier av skjematypen, eller admin     → registeret, som før
 *   - behandler på et AKTIVT steg, mens saken er under behandling (status 2)
 *                                          → kan rette svarene, ikke status
 *
 * Behandleren får bare rette mens hen har saken: ikke etter at steget er
 * avgjort, ikke på et steg som venter, og ikke på en sak som er sendt
 * tilbake (status 3 — da er det innsenderen som retter). Det er samme
 * spørsmål som `_mineStegNumre` i GET-ruta svarer på, og samme funksjon:
 * `mineAktiveSteg` i behandling.js.
 *
 * Utsendingslenker, sak-token (ompuss) og eksterne har egne veier inn og
 * prøves der; denne regelen gjelder innloggede.
 *
 * Avgjørelsen er ren: oppslagene sendes inn som funksjoner, så regelen kan
 * prøves uten lagring, og hvert oppslag gjøres bare når det trengs.
 */

const STATUS_UNDER_BEHANDLING = 2;

/**
 * @param {object} a
 * @param {object|null} a.eksisterende  skjemaet slik det er lagret, eller null
 * @param {string} a.upn
 * @param {() => Promise<boolean>} a.erEier          admin eller eier
 * @param {() => Promise<number[]>} a.mineAktiveSteg stegene hen kan avgjøre nå
 * @returns {Promise<{ ok: boolean, rolle?: string, melding?: string }>}
 */
async function skrivetilgang({ eksisterende, upn, erEier, mineAktiveSteg }) {
    if (!eksisterende) return { ok: true, rolle: 'ny' };
    const innsender = String(eksisterende.Innsender_Epost || eksisterende.Innsender_epost || '').toLowerCase();
    if (innsender && innsender === String(upn || '').toLowerCase()) return { ok: true, rolle: 'innsender' };
    if (await erEier()) return { ok: true, rolle: 'eier' };
    if (Number(eksisterende.Skjema_status) === STATUS_UNDER_BEHANDLING
        && (await mineAktiveSteg()).length > 0) {
        return { ok: true, rolle: 'behandler' };
    }
    return {
        ok: false,
        melding: Number(eksisterende.Skjema_status) === STATUS_UNDER_BEHANDLING
            ? 'Du kan bare endre saken mens du er behandler på et aktivt steg'
            : 'Ikke ditt skjema'
    };
}

module.exports = { skrivetilgang };
