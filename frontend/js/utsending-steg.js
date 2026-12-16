/**
 * utsending-steg.js — editorens del av utsendingssteget.
 *
 * Et behandlingssteg med en `Utsending`-blokk sender ut et skjema når det
 * blir aktivt, og avgjøres av systemet (api/src/lib/utsending-steg.js).
 * Her er reglene editoren trenger for å vise og endre blokka; selve
 * gjennomføringen og sjekkene bor i backend.
 *
 * To regler finnes også der, og en test kjører begge og krever likt svar
 * (frontend/test/utsending-steg.test.js):
 *
 *   erUtsendingssteg   samme som i api/src/lib/utsending-steg.js
 *   FLERVALGSTYPER     samme som i api/src/lib/placeholder.js — bare de kan
 *                      være mottakerfelt, fordi bare de gir mer enn ett svar
 *   batchIdFor         samme som i api/src/lib/utsending-steg.js — saksvisningen
 *                      viser batch-ID-en, og den må være den batchen fikk
 */

/** Har steget en utsending? Et objekt, ikke en liste. */
export function erUtsendingssteg(steg) {
    const u = steg?.Utsending;
    return !!u && typeof u === 'object' && !Array.isArray(u);
}

/**
 * Batch-ID-en steget gir batchen sin: `steg-<skjematype>-<sak>-<steg>`.
 * Fast per sak og steg, så en ny kjøring av samme steg treffer samme batch.
 */
export function batchIdFor(skjema, steg) {
    return `steg-${skjema?.Skjematype_id}-${skjema?.Skjema_id}-${steg?.Steg}`;
}

export const FLERVALGSTYPER = new Set(['Flervalg-dropdown', 'Flervalg-knapper']);

export const DATOER = [
    ['utsendingsdato', 'Utsendingsdato', 'tomt = med en gang steget blir aktivt'],
    ['purredato', 'Purredato', 'tomt = ingen purring'],
    ['avslutningsdato', 'Avslutningsdato', 'tomt = lenka står åpen']
];

/**
 * Formene en forhåndsutfylling kan ha — de samme som `byggPrefillVerdi` i
 * api/src/lib/utsending-oppsett.js tar imot.
 */
export const PREFILL_MODUS = [
    ['', '(ikke utfylt)'],
    ['fraFelt', 'Svaret i feltet …'],
    ['tekst', 'Fast tekst'],
    ['emnebeskrivelse', 'Emnebeskrivelse (oppslag)']
];

/** Hvilken form en lagret forhåndsutfylling har. */
export function prefillModus(verdi) {
    if (typeof verdi === 'string') return 'tekst';
    if (!verdi || typeof verdi !== 'object') return '';
    for (const [m] of PREFILL_MODUS) if (m && typeof verdi[m] === 'string') return m;
    return '';
}

/** Teksten i en forhåndsutfylling, uansett form. */
export function prefillVerdi(verdi) {
    if (typeof verdi === 'string') return verdi;
    const m = prefillModus(verdi);
    return m ? verdi[m] : '';
}

/**
 * Feltene i skjemaet som sendes ut, med nøkkelen forhåndsutfyllingen bruker.
 *
 * Nøkkelen er POSISJONEN («1-02»), ikke feltets Id: mottakersiden
 * (index.html) og lagringen leser bare posisjonen. Opplasting kan ikke
 * fylles ut; Informasjon kan — teksten byttes.
 */
export function maalFelter(def) {
    const ut = [];
    for (const s of (def?.Seksjoner || [])) {
        for (const f of (s.Felter || [])) {
            if (f.Type === 'Opplasting') continue;
            ut.push({
                nokkel: `${s.Seksjon_nummer}-${String(f.Nummer).padStart(2, '0')}`,
                type: f.Type || '',
                tekst: `S${s.Seksjon_nummer}-F${f.Nummer}: ${String(f.Tekst?.Verdi || '(uten tekst)').split('\n')[0].slice(0, 50)}`
            });
        }
    }
    return ut;
}

/**
 * Gjør et steg om til et utsendingssteg.
 *
 * Behandlere, frist, flyt og «kan utføres når» brukes ikke av et steg som
 * avgjøres av systemet, og diagnosen melder dem. De fjernes, så det som står
 * i definisjonen er det som skjer.
 */
export function slaPaUtsending(steg) {
    steg.Utsending = steg.Utsending && typeof steg.Utsending === 'object'
        ? steg.Utsending
        : { Målskjematype_id: '', Mottakerfelt: '', Datoer: {}, Prefilled: {}, Purretekst: '' };
    steg.Beslutningsvalg = [{ Nummer: 1, Tekst: 'Sendt ut' }];
    steg.Personer = [];
    steg.Roller = [];
    steg.Team = [];
    for (const k of ['InnsenderBehandler', 'InnsendersLeder', 'Reserverolle', 'Beslutning_alle',
        'Frist', 'VenterTil', 'Flyt_url', 'Flyt_parametere']) delete steg[k];
    if (!String(steg.Stegnavn || '').trim()) steg.Stegnavn = 'Utsending';
    return steg;
}

/** Tilbake til et vanlig steg, med de samme valgene som et nytt steg får. */
export function slaAvUtsending(steg) {
    delete steg.Utsending;
    steg.Beslutningsvalg = [{ Nummer: 1, Tekst: 'Godkjent' }, { Nummer: 2, Tekst: 'Avslått' }];
    return steg;
}

/** Har steget noe som går tapt når det gjøres om til et utsendingssteg? */
export function harBehandleroppsett(steg) {
    return (steg?.Personer || []).length > 0 || (steg?.Roller || []).length > 0 || (steg?.Team || []).length > 0
        || steg?.InnsenderBehandler === true || !!steg?.InnsendersLeder
        || !!String(steg?.Flyt_url || '').trim() || !!steg?.Frist || !!steg?.VenterTil;
}
