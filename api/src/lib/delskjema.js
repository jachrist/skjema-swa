/**
 * Delskjema på serveren: lesing av linjene, for datauttrekket.
 *
 * TVILLING av `svarTilLinje`, `svarfelter` og `TEKSTER` i
 * `frontend/js/delskjema.js`, der formen er beskrevet. Sidene kan ikke
 * `require` herfra, så regelen står to steder, og
 * `api/test/delskjema-uttrekk.test.js` kjører begge og krever samme svar.
 *
 * Serveren tolker ikke linjene ellers: de lagres som andre svar.
 */

/** Nøkkelen for de valgte tekstene i en linje. */
const TEKSTER = '_t';

/** Lagret tekst → linje, eller `{ _rå: tekst }` for det som ikke er en linje. */
function svarTilLinje(s) {
    if (s && typeof s === 'object' && !Array.isArray(s)) return s;
    try {
        const v = JSON.parse(String(s));
        if (v && typeof v === 'object' && !Array.isArray(v)) return v;
    } catch { /* faller gjennom */ }
    return { _rå: String(s ?? '') };
}

/** Feltene som kan besvares, i rekkefølge. */
function svarfelter(felt) {
    return (felt?.Delskjema?.Felter || []).filter(f => f.Type !== 'Informasjon');
}

/**
 * Kolonnene for én linje: [{ nokkel, navn }]. Navnet er feltteksten; to
 * felt med samme tekst skilles med nøkkelen, så ingen kolonne skriver over
 * en annen.
 */
function linjeKolonner(felt) {
    const brukt = new Set();
    return svarfelter(felt).map(f => {
        let navn = String(f.Tekst?.Verdi || f.Nokkel);
        if (brukt.has(navn)) navn = `${navn} (${f.Nokkel})`;
        brukt.add(navn);
        return { nokkel: String(f.Nokkel), navn };
    });
}

/**
 * Én linje som et objekt { kolonnenavn: tekst }, med alle kolonnene.
 * Teksten er den lagrede (`_t`) når den finnes, ellers verdiene — samme
 * regel som `svarTilStreng` bruker for skjemaets egne felt, og med samme
 * skilletegn. En linje som ikke kan leses, gir teksten under `(tekst)`.
 */
function linjeObjekt(felt, s) {
    const linje = svarTilLinje(s);
    if (linje._rå !== undefined) return { '(tekst)': linje._rå };
    const ut = {};
    for (const { nokkel, navn } of linjeKolonner(felt)) {
        const v = linje[nokkel];
        const verdier = Array.isArray(v) ? v : (v == null ? [] : [v]);
        const tekster = Array.isArray(linje[TEKSTER]?.[nokkel]) ? linje[TEKSTER][nokkel] : null;
        ut[navn] = verdier
            .map((x, i) => (tekster && tekster[i]) ? String(tekster[i]) : x)
            .filter(x => x != null && x !== '')
            .map(String)
            .join('; ');
    }
    return ut;
}

module.exports = { TEKSTER, svarTilLinje, svarfelter, linjeKolonner, linjeObjekt };
