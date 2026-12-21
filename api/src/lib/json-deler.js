/**
 * JSON over flere egenskaper i Table Storage: `JSON`, `JSON2`, `JSON3` …
 *
 * Table Storage tillater 64 KB per egenskap, og en tekst er UTF-16, så det
 * er 32 768 tegn. En rad kan være 1 MB. Vi deler på 30 000 tegn, med margin.
 *
 * DEN ENE REGELEN for formen. Skjemadefinisjonene (skjema-storage.js) og
 * rapporttypene (rapport-storage.js) hadde hver sin kopi, og de utfylte
 * skjemaene (skjema-forekomst-storage.js) hadde ingen: der sto alt i `JSON`,
 * og et skjema over 32 768 tegn kunne ikke lagres. Et delskjema med 50
 * linjer (21.12.2026) kommer dit.
 *
 * Ubrukte deler settes til tom tekst, ikke fjernes. En `Merge` lar en
 * egenskap som ikke er med stå, og en gammel `JSON3` ville da blitt hengende
 * bak et kortere skjema og limt på ved neste lesing. Lesingen stopper ved
 * første tomme del.
 */
const DEL_TEGN = 30000;

function navn(i) { return i === 0 ? 'JSON' : `JSON${i + 1}`; }

/**
 * Teksten delt i egenskaper, alltid med alle `maksDeler` satt. Kaster når
 * teksten ikke får plass, med `for stor` i meldingen.
 */
function delJson(streng, maksDeler, hva = 'JSON-en') {
    const s = String(streng ?? '');
    const antall = Math.max(1, Math.ceil(s.length / DEL_TEGN));
    if (antall > maksDeler) {
        const e = new Error(`${hva} er for stor (${s.length} tegn, maks ${maksDeler * DEL_TEGN})`);
        e.forStor = true;
        throw e;
    }
    const ut = {};
    for (let i = 0; i < maksDeler; i++) ut[navn(i)] = s.slice(i * DEL_TEGN, (i + 1) * DEL_TEGN);
    return ut;
}

/** Delene limt sammen igjen. Tom tekst når raden ikke har JSON. */
function samleJson(entity, maksDeler) {
    if (!entity) return '';
    let s = '';
    for (let i = 0; i < maksDeler; i++) {
        const del = entity[navn(i)];
        if (del === undefined || del === null || del === '') break;
        s += String(del);
    }
    return s;
}

module.exports = { delJson, samleJson, DEL_TEGN };
