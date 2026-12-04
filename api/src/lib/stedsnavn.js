/**
 * Stedsnavn nær et punkt, fra Kartverkets stedsnavn-API (04.12.2026).
 *
 * Felttypen «Sted» foreslår navn når posisjonen er hentet eller skrevet inn.
 * API-et er åpent (ingen nøkkel), og det eneste som går ut er koordinatene —
 * ingen navn, ingen skjemadata, ingen identitet.
 *
 *   GET https://api.kartverket.no/stedsnavn/v1/punkt
 *       ?nord=<lat>&ost=<lon>&koordsys=4258&radius=<m>&utkoordsys=4258
 *       &treffPerSide=<n>&side=1
 *
 * Svaret (målt 04.12.2026): `navn[]` med `stedsnavn[].skrivemåte`,
 * `meterFraPunkt` og `navneobjekttype`. Treffene kommer IKKE sortert på
 * avstand — i Oslo sentrum lå et treff 396 m unna først og et 1 m unna som
 * nummer to — så vi henter flere enn vi viser og sorterer selv.
 *
 * Svarer alltid med `{ forslag, feil }`: `feil` er null når oppslaget gikk,
 * ellers årsaken. Et tomt `forslag` skal kunne skilles fra «Kartverket svarte
 * ikke».
 */
const URL_PUNKT = 'https://api.kartverket.no/stedsnavn/v1/punkt';
const RADIUS_M = 500;       // API-ets standard; maks 5000
const HENT = 100;           // hentes, så de nærmeste ikke faller utenfor siden
const VIS = 6;              // forslag til brukeren
const TIDSAVBRUDD_MS = 6000;

/** Gyldig punkt? Samme grenser som tolkKoordinater i frontend/js/sted.js. */
function gyldigPunkt(lat, lon) {
    return Number.isFinite(lat) && Number.isFinite(lon) && lat >= -90 && lat <= 90 && lon >= -180 && lon <= 180;
}

/**
 * Forslagene ut av API-svaret: navnet (første skrivemåte), typen og
 * avstanden, nærmeste først, uten like navn to ganger.
 */
function tilForslag(data, maks = VIS) {
    const treff = Array.isArray(data?.navn) ? data.navn : [];
    const sett = new Set();
    return treff
        .map(t => ({
            navn: String(t?.stedsnavn?.[0]?.['skrivemåte'] ?? '').trim(),
            type: String(t?.navneobjekttype ?? ''),
            meter: Number.isFinite(Number(t?.meterFraPunkt)) ? Number(t.meterFraPunkt) : null
        }))
        .filter(f => f.navn)
        .sort((a, b) => (a.meter ?? Infinity) - (b.meter ?? Infinity))
        .filter(f => { const k = f.navn.toLowerCase(); if (sett.has(k)) return false; sett.add(k); return true; })
        .slice(0, maks);
}

async function stedsnavnNaer(lat, lon, { fetchFn = fetch } = {}) {
    if (!gyldigPunkt(lat, lon)) return { forslag: [], feil: 'Ugyldig punkt' };
    const p = new URLSearchParams({
        nord: String(lat), ost: String(lon), koordsys: '4258', radius: String(RADIUS_M),
        utkoordsys: '4258', treffPerSide: String(HENT), side: '1'
    });
    const kontroll = new AbortController();
    const tid = setTimeout(() => kontroll.abort(), TIDSAVBRUDD_MS);
    try {
        const res = await fetchFn(`${URL_PUNKT}?${p}`, { headers: { Accept: 'application/json' }, signal: kontroll.signal });
        if (!res.ok) return { forslag: [], feil: `Kartverket svarte HTTP ${res.status}` };
        return { forslag: tilForslag(await res.json()), feil: null };
    } catch (e) {
        return { forslag: [], feil: e.name === 'AbortError' ? 'Kartverket svarte ikke i tide' : `Kunne ikke nå Kartverket: ${e.message}` };
    } finally {
        clearTimeout(tid);
    }
}

module.exports = { stedsnavnNaer, tilForslag, gyldigPunkt, URL_PUNKT };
