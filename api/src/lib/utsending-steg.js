/**
 * Utsendingssteget — et behandlingssteg som sender ut et skjema.
 *
 * Ønsket 15.12.2026. Masseutsendingene (emneevalueringen er den første) ble
 * bestilt med et skjema og sendt av en spesialskrevet Power Automate-flyt.
 * Nå er bestillingen et vanlig skjema, og utsendingen et steg i behandlingen:
 *
 *   "Behandling": [
 *     { "Steg": 1, "Stegnavn": "Godkjenning", "Personer": [...] },        // valgfri
 *     { "Steg": 2, "Stegnavn": "Send ut", "AvhengigAv": 1,
 *       "Beslutningsvalg": [{ "Nummer": 1, "Tekst": "Sendt ut" }],
 *       "Utsending": {
 *         "Målskjematype_id": "71",
 *         "Mottakerfelt": "2-01",
 *         "Datoer": { "utsendingsdato": "1-03", "purredato": "1-04", "avslutningsdato": "1-05" },
 *         "Prefilled": { "1-01": { "fraFelt": "1-01" } },
 *         "Purretekst": "…"
 *       } }
 *   ]
 *
 * Kartleggingen fra bestillingen til utsendingen er `byggUtsending` i
 * utsending-oppsett.js, og reglene for selve batchen er utsending-opprett.js
 * — de samme som `POST /api/utsending`. Her er bare de to tidspunktene:
 *
 *   VED INNSENDING (`sjekkVedInnsending`)  Lar utsendingen seg ikke
 *     gjennomføre — mottakerfeltet er tomt, datoene står i feil rekkefølge,
 *     noen mottakere er eksterne og skjemaet som skal ut tillater ikke
 *     ekstern tilgang — avvises
 *     innsendingen med alle feilene. Den som bestiller, får vite det med én
 *     gang, ikke når et godkjenningssteg er passert dager senere.
 *
 *   NÅR STEGET BLIR AKTIVT (`utforUtsendingssteg`)  Batchen opprettes, og
 *     steget avgjøres av systemet med sitt første valg (ikke et ompuss-valg).
 *     Saken går videre som etter enhver beslutning.
 *
 * Steget har ingen behandlere og varsles ikke. Feiler utsendingen likevel
 * (lagringen er nede), blir steget stående aktivt, hendelsen
 * `utsending.steg.feil` sier hvorfor, og en admin kan kjøre det på nytt med
 * `POST /api/utsending/steg`.
 *
 * Batchen får en fast id per sak og steg. En ny kjøring av samme steg skriver
 * over de samme radene i stedet for å lage en batch til.
 */
const { byggUtsending } = require('./utsending-oppsett');
const utsendingOpprett = require('./utsending-opprett');
const hendelser = require('./hendelser-storage');
const { erOmpussValg, stegErFerdig } = require('./behandling');
const { normaliserDato } = require('./utsending-storage');

function erUtsendingssteg(steg) {
    return !!steg?.Utsending && typeof steg.Utsending === 'object' && !Array.isArray(steg.Utsending);
}

/**
 * Valget systemet avgjør steget med: det første som ikke er en ompuss. Et
 * ompuss-valg ville sendt saken tilbake til bestilleren etter at utsendingen
 * var gjort. `null` når steget ikke har noe brukbart valg.
 */
function utsendingsvalg(steg) {
    const v = (steg?.Beslutningsvalg || []).find(x => Number(x?.Nummer) > 0 && !erOmpussValg(x));
    return v ? Number(v.Nummer) : null;
}

function batchIdFor(skjema, steg) {
    return `steg-${skjema?.Skjematype_id}-${skjema?.Skjema_id}-${steg?.Steg}`;
}

function stegnavn(steg) {
    const navn = String(steg?.Stegnavn || '').trim();
    return `Steg ${steg?.Steg}${navn ? ` «${navn}»` : ''}`;
}

/**
 * Bestillingen steget vil sende, sjekket mot de samme reglene som
 * `POST /api/utsending`. Skriver ingenting.
 *
 * Uten utsendingsdato settes dagens dato: steget er hele bestillingen, og
 * ingen andre sender lenkene. Utsendingsjobben tar dem ved neste kjøring.
 *
 * @returns {{ feil: string[], advarsler: string[], data: object|null }}
 */
async function forbered(skjema, steg, { naa = Date.now() } = {}) {
    const { kropp, feil, advarsler } = byggUtsending(steg.Utsending, skjema);
    if (!kropp) return { feil, advarsler, data: null };

    if (!kropp.utsendingsdato) kropp.utsendingsdato = normaliserDato(new Date(naa).toISOString());
    kropp.batchId = batchIdFor(skjema, steg);

    const v = await utsendingOpprett.validerBestilling(kropp);
    if (v.feil) return { feil: [v.feil.melding, ...(v.feil.avviste || [])], advarsler, data: null };
    return { feil: [], advarsler, data: v.data };
}

/** Utsendingsstegene som skal kjøre i denne saken: ikke ferdige (hoppet over er ferdig). */
function ventendeUtsendingssteg(skjema) {
    return (skjema?.Behandling || []).filter(s => erUtsendingssteg(s) && !stegErFerdig(s));
}

/**
 * Ved innsending: lar hvert utsendingssteg seg gjennomføre?
 *
 * Kalles ETTER skip-logikken, så et steg som hoppes over på vilkår ikke
 * stopper innsendingen. Feilene er prefikset med steget.
 *
 * @returns {Promise<string[]>} tom når alt holder
 */
async function sjekkVedInnsending(skjema) {
    const ut = [];
    for (const steg of ventendeUtsendingssteg(skjema)) {
        if (utsendingsvalg(steg) === null) {
            ut.push(`${stegnavn(steg)}: steget har ingen beslutningsvalg å avslutte med (et ompuss-valg teller ikke)`);
        }
        const { feil } = await forbered(skjema, steg);
        for (const f of feil) ut.push(`${stegnavn(steg)}: ${f}`);
    }
    return ut;
}

/**
 * Utfør steget: opprett batchen og avgjør steget som systemet.
 *
 * @param {object}   a.skjema    saken, i fullt format
 * @param {object}   a.steg      utsendingssteget (fra saken)
 * @param {Function} a.avgjor    ({ skjematypeId, skjemaId, steg, beslutning, kommentar }) → svar fra beslutningsruten
 * @param {string}   a.basisUrl  bare for lenkene i svaret; utsendingsjobben bygger sine egne
 * @returns {Promise<{ ok: boolean, batchId?: string, antall?: number, feil: string[] }>}
 *   Kaster aldri.
 */
async function utforUtsendingssteg({ skjema, steg, avgjor, basisUrl = '', log = () => {}, naa = Date.now() }) {
    const hvor = `${skjema?.Skjematype_id}/${skjema?.Skjema_id} steg ${steg?.Steg}`;
    const feilet = (feil) => {
        log(`utsendingssteg ${hvor}: FEILET — ${feil.join('; ')}`);
        hendelser.logg({
            Type: 'utsending.steg.feil', Aktor: 'system',
            ObjektType: 'skjema', ObjektId: String(skjema?.Skjema_id || ''),
            Melding: `${stegnavn(steg)} sendte ikke ut: ${feil.join('; ')}`.slice(0, 500),
            Detaljer: { skjematypeId: skjema?.Skjematype_id, steg: steg?.Steg, feil }
        });
        return { ok: false, feil };
    };
    try {
        const valg = utsendingsvalg(steg);
        if (valg === null) return feilet(['steget har ingen beslutningsvalg å avslutte med']);

        const { feil, advarsler, data } = await forbered(skjema, steg, { naa });
        if (!data) return feilet(feil);

        const svar = await utsendingOpprett.opprettBatch(data, {
            opprettetAv: `steg:${skjema.Skjematype_id}/${skjema.Skjema_id}/${steg.Steg}`, basisUrl
        });
        const antall = svar.lenker.length;
        const p = svar.planlagt;
        const kommentar = `Sendt ut til ${antall} mottaker${antall === 1 ? '' : 'e'} (batch ${svar.batchId}). `
            + `Utsending ${p.utsendingsdato.slice(0, 10)}`
            + (p.purredato ? `, purring ${p.purredato.slice(0, 10)}` : '')
            + (p.avslutningsdato ? `, avsluttes ${p.avslutningsdato.slice(0, 10)}` : '') + '.'
            + (advarsler.length ? ` Merk: ${advarsler.join('; ')}` : '');

        const b = await avgjor({
            skjematypeId: skjema.Skjematype_id, skjemaId: skjema.Skjema_id,
            steg: steg.Steg, beslutning: valg, kommentar
        });
        if (b?.status && b.status !== 200) {
            return feilet([`batchen ${svar.batchId} er opprettet, men steget ble ikke avgjort: `
                + `${b.status} ${b.jsonBody?.melding || ''}`.trim()]);
        }
        log(`utsendingssteg ${hvor}: ${antall} mottakere, batch ${svar.batchId}`);
        return { ok: true, batchId: svar.batchId, antall, feil: [] };
    } catch (e) {
        return feilet([String(e.message || e)]);
    }
}

/**
 * Skjematypene en definisjon sender ut til, som ikke sto i forrige versjon.
 *
 * Den som kobler et bestillingsskjema til et skjema som skal sendes ut, må
 * eie begge: ellers kunne eieren av en hvilken som helst skjematype sende
 * andres skjema til hvem som helst, med verdier hen selv har valgt.
 * Lagringsruta krever eierskap til de NYE målene. Et mål som sto der fra før,
 * er godkjent av den som la det til, og en medeier av bestillingsskjemaet
 * skal kunne rette en skrivefeil uten å eie målet.
 */
function nyeUtsendingsmaal(forrigeDef, nyDef) {
    const maal = (def) => new Set((def?.Behandling || []).filter(erUtsendingssteg)
        .map(s => String(s.Utsending.Målskjematype_id || '').trim()).filter(Boolean));
    const før = maal(forrigeDef);
    return [...maal(nyDef)].filter(id => !før.has(id)).sort();
}

module.exports = {
    nyeUtsendingsmaal,
    erUtsendingssteg, utsendingsvalg, batchIdFor, forbered,
    sjekkVedInnsending, utforUtsendingssteg, ventendeUtsendingssteg
};
