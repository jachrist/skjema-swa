/**
 * Landlista fra SSB: «Standard for landkoder (alfa-2)», klassifikasjon 100 i
 * KLASS. Vurderingen står i docs/VURDERING-LAND.md.
 *
 * SSB, ikke ISO eller FN, fordi bare SSB har norske navn. Lista er ISO 3166-1
 * tilpasset SSB, og er merket `copyrighted: false` i KLASS.
 *
 * `codesAt` gir lista som gjelder på én dato. Land som ikke finnes lenger
 * (Jugoslavia, Sovjetunionen), er derfor ikke med — besluttet 14.12.2026.
 *
 * Denne modulen er den rene delen: URL-en og tolkningen av svaret. Hentingen
 * tar `fetch` som parameter, så testene kan gi den et oppdiktet svar.
 */

const KLASSIFIKASJON = 100;

/**
 * Færre land enn dette, og svaret regnes som feil. Lista hadde 252 land
 * 14.12.2026, og endrer seg med et par land i tiåret. Et halvt svar som
 * erstatter en hel liste, ville gitt nedtrekk som mangler land uten at noe
 * sier fra — derfor stopper jobben i stedet.
 */
const MIN_ANTALL = 200;

function ssbUrl(dato) {
    return `https://data.ssb.no/api/klass/v1/classifications/${KLASSIFIKASJON}`
        + `/codesAt.json?date=${dato}&language=nb`;
}

/**
 * SSB-svaret → `[{ Kode, Navn }]`, sortert på norsk.
 *
 * Bare ekte alfa-2-koder (to store bokstaver) tas med. Lista har også
 * SSB-koden «97» («Land og territorier som ikke er spesifisert»), som ikke er
 * et land noen kan velge.
 *
 * **Kaster** på et svar som ikke kan stemme: for få land, eller samme navn på
 * to land. Skjemasvaret lagrer navnet, ikke koden (besluttet 14.12.2026), så
 * to land med samme navn kan ikke skilles fra hverandre i et svar.
 */
function tolkSsbSvar(json) {
    const koder = Array.isArray(json?.codes) ? json.codes : null;
    if (!koder) throw new Error('SSB-svaret mangler «codes»');

    const land = koder
        .filter(k => /^[A-Z]{2}$/.test(String(k.code || '')))
        .map(k => ({ Kode: String(k.code), Navn: String(k.name || '').trim() }))
        .filter(l => l.Navn);

    if (land.length < MIN_ANTALL) {
        throw new Error(`SSB svarte med ${land.length} land, færre enn ${MIN_ANTALL}. Lista er ikke skrevet.`);
    }
    const sett = new Map();
    for (const l of land) {
        if (sett.has(l.Navn)) {
            throw new Error(`To land heter «${l.Navn}» (${sett.get(l.Navn)} og ${l.Kode}). Lista er ikke skrevet.`);
        }
        sett.set(l.Navn, l.Kode);
    }
    return land.sort((a, b) => a.Navn.localeCompare(b.Navn, 'nb'));
}

/** Hent og tolk lista som gjelder i dag. */
async function hentLand({ log = () => {}, fetchFn = fetch, dato = new Date().toISOString().slice(0, 10) } = {}) {
    const url = ssbUrl(dato);
    log(`ssb-land: henter ${url}`);
    const svar = await fetchFn(url, { headers: { Accept: 'application/json' } });
    if (!svar.ok) throw new Error(`SSB svarte HTTP ${svar.status}`);
    return tolkSsbSvar(await svar.json());
}

module.exports = { hentLand, tolkSsbSvar, ssbUrl, KLASSIFIKASJON, MIN_ANTALL };
