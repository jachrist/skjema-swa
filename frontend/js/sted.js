/**
 * Felttypen «Sted»: stedsnavn og posisjon (04.12.2026).
 *
 * Lagring — `Svar` er alltid fem strenger, i denne rekkefølgen:
 *
 *   [0] navn          stedsnavnet, slik det ble skrevet eller valgt
 *   [1] breddegrad    desimalgrader WGS84, fem desimaler («59.91273»)
 *   [2] lengdegrad    desimalgrader WGS84, fem desimaler («10.74609»)
 *   [3] nøyaktighet   meter, fra enheten («12»); tom ved manuell inntasting
 *   [4] mgrs          «32V NM 97641 42979», regnet ut av [1] og [2]
 *
 * Navnet står først med vilje: plassholdere ({2-01}), vilkår og alt annet
 * som leser «svaret» på et felt, leser element 0 — og for et sted er det
 * navnet. Koordinatene er tilleggsopplysninger.
 *
 * MGRS regnes ut HER, ved lagring, og lagres. PDF-en, registeret og
 * datauttrekket viser det som ble lagret, og trenger ingen kopi av
 * omregningen. `api/src/lib/sted-format.js` leser posisjonene og har en test
 * som krever at den er enig med `stedSvar` her.
 */

// ---------- MGRS ----------

const A = 6378137;                 // WGS84
const F = 1 / 298.257223563;
const K0 = 0.9996;
const BAND = 'CDEFGHJKLMNPQRSTUVWX';
const KOLONNER = ['ABCDEFGH', 'JKLMNPQR', 'STUVWXYZ'];
const RADER = 'ABCDEFGHJKLMNPQRSTUV';

/** UTM-sonen, med unntakene for Vestlandet (32V) og Svalbard (31X–37X). */
function sone(lat, lon) {
    let z = Math.floor((lon + 180) / 6) + 1;
    if (lat >= 56 && lat < 64 && lon >= 3 && lon < 12) z = 32;
    if (lat >= 72 && lat < 84) {
        if (lon >= 0 && lon < 9) z = 31;
        else if (lon >= 9 && lon < 21) z = 33;
        else if (lon >= 21 && lon < 33) z = 35;
        else if (lon >= 33 && lon < 42) z = 37;
    }
    return z;
}

/** WGS84 → UTM (Krügers serie, nøyaktig på millimeternivå innenfor sonen). */
function tilUtm(lat, lon, z) {
    const n = F / (2 - F);
    const AA = A / (1 + n) * (1 + n * n / 4 + n ** 4 / 64);
    const alfa = [n / 2 - 2 / 3 * n * n + 5 / 16 * n ** 3, 13 / 48 * n * n - 3 / 5 * n ** 3, 61 / 240 * n ** 3];
    const phi = lat * Math.PI / 180;
    const dl = (lon - ((z - 1) * 6 - 180 + 3)) * Math.PI / 180;
    const c = 2 * Math.sqrt(n) / (1 + n);
    const t = Math.sinh(Math.atanh(Math.sin(phi)) - c * Math.atanh(c * Math.sin(phi)));
    const xi = Math.atan(t / Math.cos(dl));
    const eta = Math.atanh(Math.sin(dl) / Math.sqrt(1 + t * t));
    let e = eta, nn = xi;
    for (let j = 1; j <= 3; j++) {
        e += alfa[j - 1] * Math.cos(2 * j * xi) * Math.sinh(2 * j * eta);
        nn += alfa[j - 1] * Math.sin(2 * j * xi) * Math.cosh(2 * j * eta);
    }
    return { ost: 500000 + K0 * AA * e, nord: (lat < 0 ? 10000000 : 0) + K0 * AA * nn };
}

/**
 * MGRS med én meters oppløsning: «32V NM 97641 42979». null utenfor
 * 80° S–84° N, der MGRS bruker et annet (polart) system.
 */
export function tilMgrs(lat, lon) {
    if (!Number.isFinite(lat) || !Number.isFinite(lon) || lat < -80 || lat >= 84 || lon < -180 || lon > 180) return null;
    const z = sone(lat, lon);
    const { ost, nord } = tilUtm(lat, lon, z);
    const band = BAND[Math.min(BAND.length - 1, Math.floor((lat + 80) / 8))];
    const sett = (z - 1) % 6;
    const kolonne = KOLONNER[sett % 3][Math.floor(ost / 100000) - 1];
    const rad = RADER[(Math.floor(nord / 100000) + (sett % 2 === 1 ? 5 : 0)) % 20];
    const fem = (v) => String(Math.floor(v % 100000)).padStart(5, '0');
    return `${String(z).padStart(2, '0')}${band} ${kolonne}${rad} ${fem(ost)} ${fem(nord)}`;
}

// ---------- koordinater inn ----------

/**
 * Koordinater skrevet for hånd → { lat, lon }, eller null.
 *
 * Godtar «59.91273, 10.74609», «59.91273 10.74609», «59,91273 10,74609» og
 * «59,91273; 10,74609» — desimalkomma er det nordmenn skriver. Breddegraden
 * først, som i Norgeskart og på telefonen.
 */
export function tolkKoordinater(tekst) {
    const s = String(tekst ?? '').trim().replace(/,\s+/g, ' ');
    const deler = s.split(/[\s;]+/).filter(Boolean).map(d => d.replace(',', '.'));
    if (deler.length !== 2) return null;
    if (!deler.every(d => /^-?\d+(\.\d+)?$/.test(d))) return null;
    const [lat, lon] = deler.map(Number);
    if (lat < -90 || lat > 90 || lon < -180 || lon > 180) return null;
    return { lat, lon };
}

// ---------- lagring og visning ----------

const fem = (v) => Number(v).toFixed(5);

/** Svaret som lagres. Uten posisjon: bare navnet, resten tomt. */
export function stedSvar({ navn = '', lat = null, lon = null, noyaktighet = null } = {}) {
    const n = String(navn ?? '').trim();
    if (!Number.isFinite(lat) || !Number.isFinite(lon)) return n ? [n, '', '', '', ''] : [];
    const acc = Number.isFinite(noyaktighet) && noyaktighet > 0 ? String(Math.round(noyaktighet)) : '';
    return [n, fem(lat), fem(lon), acc, tilMgrs(lat, lon) || ''];
}

/** Visningstekstene (SvarTekst), parallelt med Svar. PDF og register viser dem. */
export function stedTekst(svar) {
    if (!Array.isArray(svar) || svar.length === 0) return null;
    const [navn = '', lat = '', lon = '', acc = '', mgrs = ''] = svar;
    return [
        navn,
        lat && lon ? `${lat}, ${lon}` : '',
        '',
        acc ? `±${acc} m` : '',
        mgrs ? `MGRS ${mgrs}` : ''
    ];
}

/** Lenke til punktet i Norgeskart (desimalgrader; `sok` setter punktet). */
export function kartlenke(lat, lon) {
    // Tom streng er «ingen posisjon», ikke 0 — Number('') er 0, og ga en
    // lenke til et punkt i Guineabukta.
    if (String(lat ?? '').trim() === '' || String(lon ?? '').trim() === '') return '';
    const la = Number(lat), lo = Number(lon);
    if (!Number.isFinite(la) || !Number.isFinite(lo)) return '';
    const p = new URLSearchParams({ lat: fem(la), lon: fem(lo), zoom: '15', sok: `${fem(la)},${fem(lo)}` });
    return `https://norgeskart.no/?${p.toString()}`;
}
