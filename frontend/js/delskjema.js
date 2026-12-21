/**
 * Delskjema (21.12.2026): et sett felt som gjentas, én linje per deltaker,
 * kjøretøy eller post. Reglene for formen bor her; feltrenderen
 * (felt-render.js) tegner dem, og editoren fryser definisjonen.
 *
 * DEFINISJONEN, på feltet i hovedskjemaet:
 *
 *   { Type: 'Delskjema', Min_linjer?, Maks_linjer?,
 *     Delskjema: { Skjematype_id, Navn, Hentet,
 *                  Felter: [{ ...feltet fra delskjemaet, Nokkel: '1' }] } }
 *
 *   Feltene er en FROSSET kopi av delskjemaets felt, tatt i editoren. Et
 *   delskjema som endres etterpå, endrer ikke skjema som alt er fylt ut —
 *   de leses med kopien de ble fylt ut med. «Hent felt på nytt» i editoren
 *   tar en ny kopi, og `frysFelter` beholder nøklene til felt som fortsatt
 *   finnes (på Id), så gamle linjer peker på riktig felt.
 *
 * SVARET: én tekst per linje, som JSON: `{"1":["Ola"],"2":["2026-03-01"]}`.
 *   Nøkkelen er `Nokkel` (kort, så 50 linjer får plass), og verdien er
 *   feltets svar slik det ellers lagres (alltid en liste). Ved siden av
 *   lagres `SvarTekst` med én lesbar tekst per linje — den er det PDF og
 *   register viser.
 *
 *   Felt med valgliste har også teksten som ble valgt, under `_t`:
 *   `{"3":["DZ"],"_t":{"3":["Algerie"]}}` — samme grunn som `SvarTekst` på
 *   skjemaets egne felt: lista er ferskvare, og uttrekket skal vise det
 *   innsenderen valgte. Datauttrekket leser linjene med en tvilling,
 *   `api/src/lib/delskjema.js`, og gir én rad eller ett objekt per linje.
 */

import { erFeltreferanse } from './faste-data-ref.js';

/** Felttypene et delskjema kan ha i første versjon. */
export const TILLATTE_TYPER = [
    'Informasjon', 'Tekst', 'Tall', 'Valuta', 'E-post', 'Fodselsnummer', 'Kontonummer',
    'Postnummer', 'Dato', 'Tidspunkt', 'Skala', 'Flervalg-knapper', 'Flervalg-dropdown'
];

/** Øvre grense, uansett hva skjemaskaperen setter. */
export const MAKS_LINJER = 50;

/** Grensene for feltet: { min, maks }. */
export function grenser(felt) {
    const maks = Math.min(MAKS_LINJER, Math.max(1, Number(felt?.Maks_linjer) || MAKS_LINJER));
    const min = Math.min(maks, Math.max(0, Number(felt?.Min_linjer) || 0));
    return { min, maks };
}

/**
 * Hvorfor et felt fra delskjemaet ikke kan tas med, eller null.
 *
 * Valg fra en datakilde (FasteData) går: kopien har bare oppsettet, og
 * serveren slår opp lista hver gang skjemaet hentes (`fyllDelskjemaer` i
 * api/src/lib/faste-data.js). Et filter som viser til et annet felt, går
 * ikke — en linje har ingen logikk, så lista ville stått tom.
 */
export function avvisFelt(felt) {
    if (!TILLATTE_TYPER.includes(felt?.Type)) return `felttypen ${felt?.Type} kan ikke brukes i et delskjema`;
    if (filterverdier(felt.FasteData).some(erFeltreferanse)) {
        return 'datakildefilteret viser til et annet felt, og det kan ikke brukes i et delskjema';
    }
    return null;
}

/**
 * Verdiene i et datakildefilter, i alle formene FasteData kan ha: DNF
 * (`EllerAv`/`OgAv`), den gamle (`Filterverdi`) og pipe-teksten
 * «Datakilde|Kolonne|Op|Verdi» (se parseFasteData i api/src/lib/faste-data.js).
 */
function filterverdier(fd) {
    if (!fd) return [];
    if (typeof fd === 'string') return [fd.split('|')[3]].filter(v => v !== undefined).map(v => v.trim());
    const ut = [];
    for (const g of (Array.isArray(fd.EllerAv) ? fd.EllerAv : [])) {
        for (const b of (Array.isArray(g?.OgAv) ? g.OgAv : [])) ut.push(b?.Verdi);
    }
    if (fd.Filterverdi !== undefined) ut.push(fd.Filterverdi);
    return ut;
}

/**
 * En frossen kopi av delskjemaets felt.
 *
 * `delskjema` er definisjonen (som editoren henter), `forrige` den kopien
 * feltet hadde, om noen. Nøkler beholdes på Id; nye felt får neste ledige.
 * Gir { delskjema, utelatt: [{ tekst, grunn }] }.
 */
export function frysFelter(delskjema, forrige = null) {
    const gamle = new Map();
    let hoyeste = 0;
    for (const f of (forrige?.Felter || [])) {
        if (f.Id) gamle.set(f.Id, f.Nokkel);
        hoyeste = Math.max(hoyeste, Number(f.Nokkel) || 0);
    }
    const felter = [];
    const utelatt = [];
    for (const seksjon of (delskjema?.Seksjoner || [])) {
        for (const f of (seksjon.Felter || [])) {
            const grunn = avvisFelt(f);
            if (grunn) { utelatt.push({ tekst: f.Tekst?.Verdi || f.Type, grunn }); continue; }
            const kopi = JSON.parse(JSON.stringify(f));
            // Vilkår viser til felt med nummer i delskjemaet, og de numrene
            // betyr noe annet i hovedskjemaet. Første versjon har ingen
            // logikk i delskjemaet (besluttet 21.12.2026).
            for (const k of ['Vises', 'ObligatoriskHvis', 'Validering', 'Listekolonne',
                'Filtrerbar', 'Filtrerbar_i_register', 'SPListefelt']) delete kopi[k];
            kopi.Nokkel = (f.Id && gamle.get(f.Id)) || String(++hoyeste);
            felter.push(kopi);
        }
    }
    return {
        delskjema: {
            Skjematype_id: String(delskjema?.Skjematype_id ?? ''),
            Navn: forrige?.Navn || '',
            Hentet: new Date().toISOString(),
            Felter: felter
        },
        utelatt
    };
}

/** Feltene som kan besvares, i rekkefølge. */
export function svarfelter(felt) {
    return (felt?.Delskjema?.Felter || []).filter(f => f.Type !== 'Informasjon');
}

/**
 * Linje → lagret tekst. Tomme felt tas ikke med. En linje som ikke kunne
 * leses (`_rå`, se under), lagres tilbake slik den sto.
 */
export function linjeTilSvar(linje) {
    if (linje?._rå !== undefined) return linje._rå;
    const ut = {};
    for (const [k, v] of Object.entries(linje || {})) {
        if (k === TEKSTER) continue;
        const liste = (Array.isArray(v) ? v : [v]).map(x => (x == null ? '' : String(x)));
        if (liste.some(x => x !== '')) ut[k] = liste;
    }
    // Tekstene bare for felt som fortsatt har et svar.
    const t = {};
    for (const [k, v] of Object.entries(linje?.[TEKSTER] || {})) {
        if (ut[k] && Array.isArray(v)) t[k] = v.map(x => (x == null ? '' : String(x)));
    }
    if (Object.keys(t).length) ut[TEKSTER] = t;
    return JSON.stringify(ut);
}

/** Nøkkelen for de valgte tekstene i en linje. */
export const TEKSTER = '_t';

/**
 * Lagret tekst → linje. Tåler det som ikke er en linje (et kryptert svar,
 * en tekst fra før feltet var et delskjema): gir da `{ _rå: tekst }`, så
 * ingenting forsvinner i stillhet.
 */
export function svarTilLinje(s) {
    if (s && typeof s === 'object' && !Array.isArray(s)) return s;
    try {
        const v = JSON.parse(String(s));
        if (v && typeof v === 'object' && !Array.isArray(v)) return v;
    } catch { /* faller gjennom */ }
    return { _rå: String(s ?? '') };
}

/**
 * Lesbar tekst for én linje: «Navn: Ola Nordmann; Dato: 01.03.2026».
 * `formater(felt, svar)` gir teksten for ett felt; den kommer fra
 * feltrenderen, så delskjemaet viser verdier som resten av skjemaet.
 */
export function linjeTekst(felt, linje, formater) {
    if (linje?._rå !== undefined) return linje._rå;
    const deler = [];
    for (const f of svarfelter(felt)) {
        const tekst = feltTekst(f, linje, formater);
        if (tekst) deler.push(`${f.Tekst?.Verdi || f.Nokkel}: ${tekst}`);
    }
    return deler.join('; ');
}

/**
 * Teksten for ett felt i en linje: den lagrede teksten (`_t`) når den
 * finnes, ellers `formater(felt, svar)`. Tom tekst når feltet ikke er
 * besvart.
 */
export function feltTekst(f, linje, formater) {
    const v = linje?.[f.Nokkel];
    const liste = Array.isArray(v) ? v : (v == null ? [] : [v]);
    if (!liste.some(x => x !== '' && x != null)) return '';
    const lagret = linje?.[TEKSTER]?.[f.Nokkel];
    if (Array.isArray(lagret) && lagret.some(x => x)) return lagret.filter(x => x).join(', ');
    return formater(f, liste) || '';
}
