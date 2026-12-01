/**
 * Behandlelista på skjemaforsiden: rekkefølgen og hva hver rad viser.
 *
 * Til 01.12.2026 (punkt 113) sto sakene i den rekkefølgen tabellen ga dem —
 * etter saksnummer som tekst, så #10 kom før #3 — med «steg 1: Beslutt
 * tiltak» på hver rad og «Behandle» på hver knapp. Med 46 saker var det
 * vanskelig å finne den man skulle ha.
 *
 * Nå:
 *   - én rad per sak OG steg brukeren er behandler på; en sak med to aktive
 *     steg for samme person står under begge
 *   - gruppert på steg (steg 1 før steg 2), og innenfor hvert steg etter når
 *     saken ble opprettet, eldste først
 *   - knappen heter som steget («Beslutt tiltak»), så stegteksten forsvinner
 *     fra raden
 *   - raden viser svarene på feltene merket «Vis i registerlista»
 *     (`Visning` fra /api/mine-behandlinger), som i registeret
 */

/** Tidspunktet lista sorteres på: opprettet, ellers sist endret. */
function tidspunkt(b) {
    return String(b?.Opprettet || b?.Sist_endret || '');
}

/** Saksnummeret som tall når det er ett, så #3 kommer før #10. */
function nummer(b) {
    const n = Number(b?.Skjema_id);
    return Number.isFinite(n) ? n : Infinity;
}

/**
 * @param {object[]} mineBeh  radene for én skjematype fra /api/mine-behandlinger
 * @returns {{ sak: object, steg: number, stegnavn: string, nyttSteg: boolean }[]}
 *   `nyttSteg` er sann på første rad i hvert steg, så siden kan skille dem.
 */
export function behandleRader(mineBeh) {
    const rader = [];
    for (const sak of (mineBeh || [])) {
        for (const s of (sak?.Aktive_steg || [])) {
            const steg = Number(s?.Steg);
            rader.push({
                sak,
                steg: Number.isFinite(steg) ? steg : Infinity,
                stegnavn: String(s?.Stegnavn || `Steg ${s?.Steg ?? ''}`).trim()
            });
        }
    }
    rader.sort((a, b) =>
        (a.steg - b.steg)
        || tidspunkt(a.sak).localeCompare(tidspunkt(b.sak))
        || (nummer(a.sak) - nummer(b.sak))
        || String(a.sak?.Skjema_id).localeCompare(String(b.sak?.Skjema_id)));
    return rader.map((r, i) => ({ ...r, nyttSteg: i === 0 || r.steg !== rader[i - 1].steg }));
}

/** Teksten etter saksnummeret: visningsfeltene, skilt som i registeret. */
export function visningstekst(sak) {
    return (Array.isArray(sak?.Visning) ? sak.Visning : [])
        .map(v => String(v ?? '').trim()).filter(Boolean).join(' · ');
}
