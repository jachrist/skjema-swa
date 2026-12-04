/**
 * Lagringsformen til felttypen «Sted», for API-siden.
 *
 * Formen bestemmes av `stedSvar` i frontend/js/sted.js — der lagres den.
 * Datauttrekket trenger å lese koordinatene ut som egne kolonner, og leser
 * posisjonene herfra. `api/test/sted.test.js` kjører `stedSvar` og krever at
 * `stedKolonner` finner verdiene der denne sier de står.
 */
const POS = { navn: 0, breddegrad: 1, lengdegrad: 2, noyaktighet: 3, mgrs: 4 };

/** Kolonnene et Sted-svar gir i datauttrekket, med navnet først. */
function stedKolonner(tekst, svar) {
    const s = Array.isArray(svar) ? svar : [];
    const v = (i) => String(s[i] ?? '');
    return {
        [tekst]: v(POS.navn),
        [`${tekst} (breddegrad)`]: v(POS.breddegrad),
        [`${tekst} (lengdegrad)`]: v(POS.lengdegrad),
        [`${tekst} (MGRS)`]: v(POS.mgrs),
        [`${tekst} (nøyaktighet m)`]: v(POS.noyaktighet)
    };
}

module.exports = { POS, stedKolonner };
