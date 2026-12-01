/**
 * Hvilke felt skal stå i registerlistas oversiktskolonne?
 *
 * Lista viste `#123 — innsender@mil.no` for hver rad. For saker er det
 * riktig — der ER innsenderen og saksnummeret det man leter etter. For en
 * skjematype som brukes som register over masterdata (270 informasjonstyper,
 * ett skjema per datapunkt) er det ubrukelig: man leter etter
 * `epost_privat`, ikke etter sak 123.
 *
 * Skjemaskaperen krysser av «Vis i registerlista» på feltene som skal stå
 * der. Ingen avkrysning gir oppførselen fra før.
 *
 * MERK: den samme funksjonen finnes i `frontend/js/listekolonne.js`, fordi
 * sidene ikke kan `require` fra `api/`. `api/test/listekolonne.test.js`
 * kjører BEGGE mot de samme tilfellene og krever samme svar.
 *
 * Nøkkelen `${sekNr}-${feltNrPadded}` er den samme som `FilterSvar` i
 * `/api/skjema-liste` bruker. Det er ikke tilfeldig: serveren tar med disse
 * feltene i FilterSvar nettopp for at lista skal kunne tegne dem.
 */

/** @returns {{sekNr: string, feltNrPadded: string, nokkel: string, Tekst: string}[]} */
function listekolonner(skjematype) {
    const ut = [];
    for (const s of (skjematype?.Seksjoner || [])) {
        for (const f of (s?.Felter || [])) {
            if (f?.Listekolonne !== true) continue;
            // Et informasjonsfelt har ingen svar å vise. Uten dette ville en
            // avkrysning der gitt en tom kolonne og ingen forklaring.
            if (f.Type === 'Informasjon') continue;
            const sekNr = String(s.Seksjon_nummer ?? s.Nummer ?? '');
            const feltNrPadded = String(f.Nummer ?? '').padStart(2, '0');
            // `Tekst` er en streng på vanlige felt, men et objekt
            // ({ Verdi, Format }) på informasjonsfelt. De er filtrert bort
            // over, men formen leses defensivt: en «[object Object]» i en
            // etikett er den slags feil ingen melder, bare lever med.
            const tekst = typeof f.Tekst === 'object' && f.Tekst ? (f.Tekst.Verdi ?? '') : (f.Tekst ?? '');
            ut.push({ sekNr, feltNrPadded, nokkel: `${sekNr}-${feltNrPadded}`, Tekst: String(tekst) });
        }
    }
    return ut;
}

/**
 * Svarene på bestemte felt i ett skjema, som `{ '1-02': ['…'], … }`.
 *
 * Leser både fullt format (`Seksjoner[].Felter[].Svar`) og kompakt
 * (`Svar[]` med `sek`/`spm`/`sva`). Et felt uten svar får `[]`, aldri
 * `undefined` — en nøkkel som kan forsvinne kan ikke skilles fra en som
 * aldri ble spurt etter.
 *
 * Lå inne i registerlista (`/api/skjema-liste`) til 01.12.2026. Behandlelista
 * på forsiden (`/api/mine-behandlinger`) trenger det samme, og to uttrekk av
 * «hva svarte de på felt 1-02» er to som kan svare ulikt.
 *
 * @param {object} sk     skjemaet, dekryptert
 * @param {{sekNr: string, feltNrPadded: string}[]} felter
 */
function svarForFelter(sk, felter) {
    const ut = {};
    for (const { sekNr, feltNrPadded } of felter) {
        const nokkel = `${sekNr}-${feltNrPadded}`;
        if (Array.isArray(sk?.Seksjoner)) {
            for (const s of sk.Seksjoner) {
                if (String(s.Seksjon_nummer || s.Nummer || '') !== sekNr) continue;
                for (const f of (s.Felter || [])) {
                    if (String(f.Nummer).padStart(2, '0') !== feltNrPadded) continue;
                    ut[nokkel] = Array.isArray(f.Svar) ? f.Svar : [];
                }
            }
        }
        if (ut[nokkel] === undefined && Array.isArray(sk?.Svar)) {
            for (const s of sk.Svar) {
                if (String(s.sek) !== sekNr) continue;
                if (String(s.spm).padStart(2, '0') !== feltNrPadded) continue;
                ut[nokkel] = Array.isArray(s.sva) ? s.sva : [];
            }
        }
        if (ut[nokkel] === undefined) ut[nokkel] = [];
    }
    return ut;
}

/**
 * Teksten fra «Vis i registerlista»-feltene for ett skjema: én streng per
 * felt som har svar, flere svar i samme felt skilt med komma. Tom liste når
 * ingen av feltene er fylt ut — da viser kalleren saksnummeret alene.
 *
 * Samme sammensetning som `listeTittel` i register.html, som leser de samme
 * svarene fra `FilterSvar`.
 */
function listeVisning(sk, skjematype) {
    const kolonner = listekolonner(skjematype);
    if (kolonner.length === 0) return [];
    const svar = svarForFelter(sk, kolonner);
    return kolonner
        .map(k => (svar[k.nokkel] || []).filter(v => String(v ?? '').trim()).join(', '))
        .filter(Boolean);
}

module.exports = { listekolonner, svarForFelter, listeVisning };
