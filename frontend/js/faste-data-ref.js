/**
 * Feltreferanser i et datakildefilter (FasteData): når er en verdi et annet
 * felt, og hvilke svar-nøkler peker den på?
 *
 * Et filter som «Studenter, Emne = {2-01}» henter studentene på emnet som er
 * valgt i felt 2-01. Verdien lagres som tekst med krøllparenteser, og kan
 * peke på feltet med nummer (`{2-01}`) eller med Id (`{f-xxxx-xxxx}` eller en
 * UUID).
 *
 * TVILLING av `erFeltreferanse`/`avkleFeltref` i `api/src/lib/faste-data.js`,
 * som løser referansen når lista hentes. Sidene kan ikke `require` fra
 * `api/`, så regelen finnes to steder, og `api/test/faste-data-ref.test.js`
 * kjører begge og krever samme svar.
 *
 * Til 03.12.2026 kjente utfyllingssiden bare `{2-01}`. En referanse med Id —
 * den editoren lager — ble godtatt av API-et, men lista ble aldri hentet på
 * nytt når feltet endret seg.
 */

/**
 * Verdien som betyr «den som fyller ut» (04.12.2026): API-et bytter den med
 * den innloggedes UPN når lista hentes. TVILLING av `INNLOGGET` i
 * `api/src/lib/faste-data.js`.
 */
export const INNLOGGET = '$upn';

// Samme mønster som Id-en i vilkar.js og api/src/lib/faste-data.js.
const ID_RE = /^(?:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}|f-[a-z0-9]+-[a-z0-9]+)$/i;
const NUMMER_RE = /^(\d+)-(\d+)$/;

/** Verdien uten krøllparenteser, eller som den er. */
export function avkleFeltref(v) {
    if (typeof v !== 'string') return v;
    const t = v.trim();
    return t.startsWith('{') && t.endsWith('}') ? t.slice(1, -1).trim() : t;
}

/** Er verdien en referanse til et felt? */
export function erFeltreferanse(v) {
    if (typeof v !== 'string') return false;
    const b = avkleFeltref(v);
    return ID_RE.test(b) || NUMMER_RE.test(b);
}

/**
 * Nøklene i svar-kartet referansen kan treffe: Id-en som den er, eller
 * nummeret både med og uten ledende null. Tom liste når verdien ikke er en
 * referanse.
 */
export function svarNokler(v) {
    if (!erFeltreferanse(v)) return [];
    const b = avkleFeltref(v);
    const m = NUMMER_RE.exec(b);
    if (!m) return [b];
    return [`${Number(m[1])}-${Number(m[2])}`, `${Number(m[1])}-${String(m[2]).padStart(2, '0')}`];
}

/** Verdien slik et filter lagrer en referanse til feltet med denne ref-en. */
export function somFeltref(ref) {
    return `{${String(ref || '').trim()}}`;
}
