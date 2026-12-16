/**
 * Innsenderens leder som behandler (besluttet 04.12.2026).
 *
 * Et steg med `InnsendersLeder: 'LinjeLeder'` (eller en av de andre lederne i
 * `LEDERE`) får lederens e-post fra HR-kopien (`hr-storage.js`) frosset inn i
 * `steg.Personer` ved innsending, slik `leggTilInnsenderSomBehandler` gjør
 * med innsenderen selv. Varsling, tilgang og beslutning leser `Personer`, og
 * trenger ikke kjenne flagget.
 *
 * ## Uten leder: «Ikke behandlet»
 *
 * Har innsenderen ingen slik leder — ikke i HR, ekstern, lederfeltet tomt,
 * eller hen er sin egen leder — merkes steget med `LederMangler` (grunnen).
 * **Blir et slikt steg aktivt uten noen annen behandler, avsluttes skjemaet**
 * (`Skjema_status = 5`) med `IkkeBehandlet` på skjemaet. Stegene som ikke ble
 * avgjort, står uten beslutning, og da viser registeret, uttrekket og
 * ferdigvarslingen «Ikke behandlet» — samme regel som før (`sisteBeslutning`
 * i datauttrekk.js gir ingen beslutning).
 *
 * «Blir aktivt», ikke «finnes»: et lederssteg bak et vilkår som aldri slår
 * til, skal ikke avslutte saken. Derfor kalles `avsluttHvisLederMangler`
 * både ved innsending (etter skip-logikken) og etter hver beslutning.
 *
 * Et oppslag som FEILER (lagringen svarer ikke) er ikke «ingen leder»: da
 * merkes ikke steget, og hendelsen sier at oppslaget feilet. En sak skal ikke
 * avsluttes fordi lagringen hikket.
 */
const { LEDERE } = require('./hr-fra-masterdata');
const { erEksternInnsender } = require('./innsendertype');

/** Lederen et steg ber om, eller null. Ukjente verdier gir null. */
function lederFor(steg) {
    const v = String(steg?.InnsendersLeder || '');
    return LEDERE.includes(v) ? v : null;
}

/**
 * Fryser lederens e-post inn i stegene som ber om den.
 *
 * @param {object} skjema endres in-place
 * @param {{ hentAnsatt: (epost: string) => Promise<object|null> }} [avh]
 * @returns {Promise<{ steg, leder, epost?: string, lagtTil: boolean, grunn?: string, feilet?: boolean }[]>}
 */
async function leggTilInnsendersLeder(skjema, { hentAnsatt = (e) => require('./hr-storage').hentAnsatt(e) } = {}) {
    const ut = [];
    const innsender = String(skjema?.Innsender_Epost || skjema?.Innsender_epost || '').trim().toLowerCase();
    const ekstern = erEksternInnsender(skjema);
    let ansatt; // slås opp én gang, selv med flere lederssteg
    for (const steg of (skjema?.Behandling || [])) {
        const leder = lederFor(steg);
        if (!leder) continue;
        const mangler = (grunn) => { steg.LederMangler = grunn; ut.push({ steg: steg.Steg, leder, lagtTil: false, grunn }); };
        if (!innsender) { mangler('skjemaet har ingen innsender'); continue; }
        if (ekstern) { mangler('innsenderen er ekstern og står ikke i HR'); continue; }
        if (ansatt === undefined) {
            // Kaster oppslaget, står `ansatt` fortsatt udefinert, og neste
            // lederssteg prøver på nytt.
            try { ansatt = await hentAnsatt(innsender); } catch (e) {
                ut.push({ steg: steg.Steg, leder, lagtTil: false, feilet: true, grunn: `HR-oppslaget feilet: ${e.message}` });
                continue;
            }
        }
        if (!ansatt) { mangler('innsenderen står ikke i HR'); continue; }
        const epost = String(ansatt[`${leder}Epost`] || '').trim().toLowerCase();
        if (!epost) { mangler(`innsenderen har ingen ${leder} i HR`); continue; }
        if (epost === innsender) { mangler(`innsenderen er sin egen ${leder}`); continue; }
        delete steg.LederMangler;
        const personer = Array.isArray(steg.Personer) ? steg.Personer : [];
        if (!personer.some(p => String(p).trim().toLowerCase() === epost)) steg.Personer = [...personer, epost];
        ut.push({ steg: steg.Steg, leder, epost, lagtTil: true });
    }
    return ut;
}

/** Har steget noen annen som kan behandle det? */
function harAndreBehandlere(steg) {
    return (steg?.Personer || []).length + (steg?.Roller || []).length + (steg?.Team || []).length > 0;
}

/**
 * Avslutter skjemaet som «Ikke behandlet» hvis et AKTIVT steg mangler leder
 * og ingen andre behandlere. Endrer skjemaet in-place.
 *
 * @param {object} skjema
 * @param {(skjema: object) => object[]} beregnAktiveSteg fra behandling.js
 * @returns {{ steg, grunn } | null} steget som avsluttet saken
 */
function avsluttHvisLederMangler(skjema, beregnAktiveSteg) {
    if (Number(skjema?.Skjema_status) !== 2) return null;
    const steg = beregnAktiveSteg(skjema).find(s => s.LederMangler && !harAndreBehandlere(s));
    if (!steg) return null;
    skjema.Skjema_status = 5;
    skjema.IkkeBehandlet = { Steg: steg.Steg, Grunn: String(steg.LederMangler), Dato: new Date().toISOString() };
    return { steg: steg.Steg, grunn: String(steg.LederMangler) };
}

module.exports = { leggTilInnsendersLeder, avsluttHvisLederMangler, lederFor, harAndreBehandlere, LEDERE };
