/**
 * Oppslag i prefilled-verdier for utsendinger.
 *
 * En prefilled-verdi er normalt bare tekst:
 *
 *   { "1-01": ["CBU1503"] }
 *
 * Men den kan også være en referanse som slås opp når mottakeren åpner lenka:
 *
 *   { "1-02": { "emnebeskrivelse": "26H|CBU1503-1" } }   læringsutbyttet
 *   { "1-03": { "emnenavn": "26H|CBU1503-1" } }          emnenavnet
 *   { "1-04": { "emnekode": "26H|CBU1503-1" } }          «CBU1503-1 (26 høst)»
 *
 * Da lagres bare referansen i Utsendinger-tabellen — ikke teksten. Det holder
 * radene små (Prefilled har en grense på 30 000 tegn), slipper å duplisere en
 * lang beskrivelse for hver eneste mottaker i en batch, og gir alltid den
 * teksten som gjelder når skjemaet faktisk fylles ut.
 *
 * Referansene valideres når utsendingen opprettes, slik at en skrivefeil i
 * emnekoden oppdages der og da — ikke som et tomt felt hos 200 mottakere.
 */
const emnerStorage = require('./emner-storage');
const { terminTekst } = require('./terminer');

/**
 * Oppslagstypene, og hvilken egenskap på emneraden (`radTilEmne` i
 * emner-storage.js) hver av dem gir. Alle slår opp ett emne med verdien
 * «<termin>|<EK>-<VK>», som er det et Emne-felt lagrer.
 */
const EMNEFELT = {
    emnebeskrivelse: (e) => e.LU,
    emnenavn: (e) => e.EN,
    // Kode, versjon og termin — «BAING100-1 (26 høst)». Det er det svaret
    // lagres som, så terminen og versjonen skal ikke gå tapt (16.12.2026).
    emnekode: (e) => `${e.EK}-${e.VK}` + (e.Termin ? ` (${terminTekst(e.Termin)})` : '')
};
const OPPSLAGSTYPER = ['emnebeskrivelse', 'emnenavn', 'emnekode'];

/** Er verdien en oppslags-referanse og ikke en ferdig tekst? */
function erOppslag(verdi) {
    if (!verdi || typeof verdi !== 'object' || Array.isArray(verdi)) return false;
    return OPPSLAGSTYPER.some(t => typeof verdi[t] === 'string');
}

/** "26H|CBU1503-1" → { termin, emneId }. Regelen bor i emner-storage.js (delEmneverdi). */
const delEmneref = (ref) => emnerStorage.delEmneverdi(ref);

/**
 * Slår opp én referanse. Returnerer { tekst } ved treff, { feil } ellers.
 */
async function slaOpp(verdi) {
    const type = OPPSLAGSTYPER.find(t => typeof verdi[t] === 'string');
    if (!type) return { feil: 'ukjent oppslagstype' };
    const { termin, emneId } = delEmneref(verdi[type]);
    if (!emneId) return { feil: `${type} mangler emnekode` };
    const emne = await emnerStorage.hentEmne(termin, emneId);
    if (!emne) return { feil: `fant ikke emne ${emneId}${termin ? ' i termin ' + termin : ''}` };
    return { tekst: EMNEFELT[type](emne) || '' };
}

/**
 * Sjekk at alle referanser i et prefilled-objekt lar seg slå opp.
 * Returnerer en liste med feilmeldinger — tom liste betyr at alt er i orden.
 * Hver unik referanse slås opp én gang.
 */
async function validerOppslag(prefilled, cache = new Map()) {
    const feil = [];
    for (const [nokkel, verdi] of Object.entries(prefilled || {})) {
        if (!erOppslag(verdi)) continue;
        const memo = JSON.stringify(verdi);
        if (!cache.has(memo)) cache.set(memo, await slaOpp(verdi));
        const res = cache.get(memo);
        if (res.feil) feil.push(`${nokkel}: ${res.feil}`);
    }
    return feil;
}

/**
 * Bytt referanser med oppslått tekst. Verdier som allerede er tekst røres ikke.
 * Et oppslag som feiler gir tom tekst og logges — mottakeren skal få opp
 * skjemaet selv om beskrivelsen mangler.
 */
async function resolverPrefilled(prefilled, log = () => {}) {
    if (!prefilled || typeof prefilled !== 'object') return prefilled;
    const ut = {};
    const cache = new Map();
    for (const [nokkel, verdi] of Object.entries(prefilled)) {
        if (!erOppslag(verdi)) { ut[nokkel] = verdi; continue; }
        const memo = JSON.stringify(verdi);
        if (!cache.has(memo)) cache.set(memo, await slaOpp(verdi));
        const res = cache.get(memo);
        if (res.feil) {
            log(`utsending-prefill: ${nokkel} — ${res.feil}`);
            ut[nokkel] = [''];
        } else {
            ut[nokkel] = [res.tekst];
        }
    }
    return ut;
}

/**
 * Et forhåndsutfylt nedtrekk skal vise verdien sin, også når den ikke er
 * blant valgene mottakeren får.
 *
 * Valgene i et nedtrekk med FasteData slås opp for mottakeren — Emner med
 * filteret «Student = $upn» gir bare emnene hen tar. Nedtrekket forkaster en
 * verdi som ikke står i lista (felt-render.js, «Behold kun verdier som
 * fortsatt finnes»), og et låst felt sto da tomt med «(Ingen alternativer)»
 * (16.12.2026). Verdien er satt av bestilleren og tvinges inn igjen ved
 * innsending uansett, så den legges til som et valg.
 *
 * Teksten til et emne er den samme som datakilden Emner gir (`emneValg` i
 * oppslag.js). Andre verdier vises som de er.
 *
 * @param {object} skjematype  definisjonen, med valgene allerede fylt inn
 * @param {object} prefilled   { "1-01": ["26H|CBU1505-1"] }, etter resolverPrefilled
 * @returns {Promise<object>}  en ny definisjon; den gamle endres ikke
 */
async function sikreForhandsvalg(skjematype, prefilled) {
    if (!skjematype || !prefilled || typeof prefilled !== 'object') return skjematype;
    const { emneValg } = require('./oppslag');
    const seksjoner = [];
    for (const s of (skjematype.Seksjoner || [])) {
        const felter = [];
        for (const f of (s.Felter || [])) {
            const nokkel = `${s.Seksjon_nummer}-${String(f.Nummer).padStart(2, '0')}`;
            const sva = prefilled[nokkel];
            if (!Array.isArray(f.Valg) || sva === undefined || sva === null) { felter.push(f); continue; }
            const verdiAv = (v) => String(v.Verdi ?? v.Tekst);
            const valg = [...f.Valg];
            for (const v of (Array.isArray(sva) ? sva : [sva]).map(x => String(x ?? '')).filter(Boolean)) {
                if (valg.some(x => verdiAv(x) === v)) continue;
                let nytt = { Tekst: v, Verdi: v };
                if (f.FasteData_kilde === 'Emner') {
                    const { termin, emneId } = delEmneref(v);
                    const emne = emneId ? await emnerStorage.hentEmne(termin, emneId).catch(() => null) : null;
                    if (emne) nytt = { ...emneValg(emne), Verdi: v };
                }
                valg.push(nytt);
            }
            felter.push(valg.length === f.Valg.length ? f : { ...f, Valg: valg });
        }
        seksjoner.push({ ...s, Felter: felter });
    }
    return { ...skjematype, Seksjoner: seksjoner };
}

module.exports = { erOppslag, validerOppslag, resolverPrefilled, sikreForhandsvalg, delEmneref };
