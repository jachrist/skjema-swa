/**
 * Faste data-modul.
 *
 * Fyller Valg-arrays på skjemafelter fra masterdata via oppslag-dispatcher.
 * Kalles ved henting av skjematype (server-side) slik at frontend ser vanlige Valg.
 *
 * FasteData-format på et felt:
 *   FasteData: {
 *     Datakilde: "Postnumre",
 *     EllerAv: [
 *       { OgAv: [{ Kolonne: "Kommune", Operator: "=", Verdi: "Oslo" }] }
 *     ]
 *   }
 *
 * Legacy format { Datakilde, Filterbegrep, Filteroperasjon, Filterverdi }
 * konverteres automatisk til DNF.
 *
 * Pilot-begrensninger:
 *   - $upn resolves; feltreferanser (UUID, S-FF) hoppes over (tomt = ikke oppfylt).
 *     Dynamisk oppfrisking ved klient-endring kommer i fase 5.
 */

/**
 * Verdien som betyr «den som fyller ut»: byttes med den innloggedes UPN. Uten
 * innlogget bruker (publikum, utsending) kan betingelsen ikke løses. Editoren
 * har en tvilling i `frontend/js/faste-data-ref.js`.
 */
const INNLOGGET = '$upn';

/**
 * Datakilder som bare fylles for en INNLOGGET bruker (SWA-innlogging), aldri
 * for en anonym eller en ekstern med utsendingslenke.
 *
 * Besluttet 04.12.2026 for HR: innloggede ser navn og e-post på ansatte,
 * ingen anonyme. Regelen står her, og leses av `hentOgSettFasteData` (åpne
 * skjemaer og utsending gir `upn = null`) og av `POST /api/oppslag`, der en
 * utsendingslenke ellers ville gitt en mottaker utenfra lista.
 */
const KREVER_INNLOGGING = new Set(['Ansatte']);
function kreverInnlogging(datakilde) {
    return KREVER_INNLOGGING.has(String(datakilde || ''));
}

// Feltets Id: en UUID, eller `f-xxxx-xxxx` fra papirskjema-importen (se
// api/test/felt-id.test.js — samme mønster alle steder).
const UUID_RE = /^(?:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}|f-[a-z0-9]+-[a-z0-9]+)$/i;

/**
 * Parse FasteData til DNF-format. Aksepterer:
 *   - DNF-objekt (returneres normalisert)
 *   - Legacy { Datakilde, Filterbegrep, Filteroperasjon, Filterverdi }
 *   - Pipe-streng "Datakilde|Kolonne|Op|Verdi"
 */
function parseFasteData(verdi) {
    if (!verdi) return null;

    if (typeof verdi === 'object') {
        if (!verdi.Datakilde) return null;
        if (Array.isArray(verdi.EllerAv)) {
            return {
                Datakilde: verdi.Datakilde,
                EllerAv: verdi.EllerAv.map(g => ({
                    OgAv: Array.isArray(g?.OgAv) ? g.OgAv.map(b => ({
                        Kolonne: String(b.Kolonne || ''),
                        Operator: String(b.Operator || '='),
                        Verdi: b.Verdi === undefined || b.Verdi === null ? '' : String(b.Verdi)
                    })) : []
                }))
            };
        }
        const dnf = { Datakilde: verdi.Datakilde, EllerAv: [] };
        if (verdi.Filterbegrep) {
            dnf.EllerAv.push({
                OgAv: [{
                    Kolonne: String(verdi.Filterbegrep),
                    Operator: String(verdi.Filteroperasjon || '='),
                    Verdi: verdi.Filterverdi === undefined || verdi.Filterverdi === null ? '' : String(verdi.Filterverdi)
                }]
            });
        }
        return dnf;
    }

    if (typeof verdi !== 'string' || !verdi.trim()) return null;
    const deler = verdi.split('|').map(d => d.trim());
    const dnf = { Datakilde: deler[0], EllerAv: [] };
    if (deler[1]) {
        dnf.EllerAv.push({
            OgAv: [{ Kolonne: deler[1], Operator: deler[2] || '=', Verdi: deler[3] || '' }]
        });
    }
    return dnf;
}

/**
 * Fjern krøllparenteser rundt en feltreferanse. Den kompakte legacy-notasjonen
 * skriver dem med ({2-03}), og editoren lagrer verdien ordrett — uten dette
 * ville "{2-03}" blitt tolket som en litteral tekstverdi, og filteret ville
 * stille gitt null treff.
 */
function avkleFeltref(v) {
    if (typeof v !== 'string') return v;
    const t = v.trim();
    return t.startsWith('{') && t.endsWith('}') ? t.slice(1, -1).trim() : t;
}

function erFeltreferanse(v) {
    if (typeof v !== 'string') return false;
    const b = avkleFeltref(v);
    return UUID_RE.test(b) || /^\d+-\d+$/.test(b);
}

/**
 * Resolver $upn og feltreferanser i en betingelses Verdi.
 * Returnerer null hvis Verdi ikke kan resolves (upn mangler, eller feltref
 * peker på et felt som ikke har svar ennå).
 *
 * @param {object} betingelse
 * @param {string} upn
 * @param {object} [feltSvar]  — map fra "sek-felt" (unpadded) og UUID → svar-array
 */
function resolverBetingelse(betingelse, upn, feltSvar) {
    const v = betingelse.Verdi;
    if (v === '' || v === null || v === undefined) {
        return { ...betingelse, Verdi: '' };
    }
    if (v === INNLOGGET) {
        if (!upn) return null;
        return { ...betingelse, Verdi: String(upn) };
    }
    if (erFeltreferanse(v)) {
        if (!feltSvar) return null;
        // Prøv både rå og normalisert (fjern ledende nuller i felt-del)
        const rå = avkleFeltref(v);
        const kandidater = [rå];
        const m = /^(\d+)-(\d+)$/.exec(rå);
        if (m) kandidater.push(`${Number(m[1])}-${Number(m[2])}`);
        for (const k of kandidater) {
            if (feltSvar[k] !== undefined) {
                const svar = Array.isArray(feltSvar[k]) ? feltSvar[k] : [feltSvar[k]];
                if (svar.length === 0 || svar[0] === '' || svar[0] == null) return null;
                return { ...betingelse, Verdi: String(svar[0]) };
            }
        }
        return null;
    }
    return { ...betingelse, Verdi: String(v) };
}

/**
 * Skann seksjoner og bygg liste over felt som skal ha Valg-array fylt fra masterdata.
 * Returnerer bare de forespørslene som kan resolves med bare $upn.
 */
function hentFasteDataForespørsler(seksjoner, upn, feltSvar) {
    const resultat = [];
    for (const seksjon of (seksjoner || [])) {
        for (const felt of (seksjon.Felter || [])) {
            const dnf = parseFasteData(felt.FasteData);
            if (!dnf || !dnf.Datakilde) continue;

            const resolverte = [];
            for (const gruppe of (dnf.EllerAv || [])) {
                const og = Array.isArray(gruppe?.OgAv) ? gruppe.OgAv : [];
                const løste = [];
                let ok = true;
                for (const b of og) {
                    const r = resolverBetingelse(b, upn, feltSvar);
                    if (!r) { ok = false; break; }
                    løste.push(r);
                }
                if (ok) resolverte.push({ OgAv: løste });
            }

            // Ingen filter = hent alle. Alle filtre ikke-resolvbare = hopp over.
            if ((dnf.EllerAv || []).length > 0 && resolverte.length === 0) continue;

            resultat.push({
                Seksjon: seksjon.Seksjon_nummer,
                Felt: felt.Nummer,
                FasteData: { Datakilde: dnf.Datakilde, EllerAv: resolverte }
            });
        }
    }
    return resultat;
}

/**
 * Erstatt Valg-arrayen for felt som matcher Seksjon+Felt i resultater.
 * Tømmer FasteData-feltet etter vellykket erstatning (så frontend ikke re-fyller).
 */
function settFasteDataISkjema(skjemadefinisjon, resultater) {
    const nyeSeksjoner = (skjemadefinisjon.Seksjoner || []).map(seksjon => ({
        ...seksjon,
        Felter: (seksjon.Felter || []).map(felt => {
            const treff = resultater.find(r =>
                String(r.Seksjon) === String(seksjon.Seksjon_nummer) &&
                String(r.Felt) === String(felt.Nummer)
            );
            if (treff && Array.isArray(treff.Valg)) {
                // `FasteData` tømmes så frontend ikke fyller på nytt — men da
                // er datakilden borte, og det INNSENDTE skjemaet er det eneste
                // ekspansjonen får se. `feltperson.js` må vite om valgene kom
                // fra en persondatakilde for å tillate feltet som behandler,
                // så navnet beholdes som et eget merke.
                //
                // Hentet fra `treff`, ikke fra feltet: den som faktisk ble
                // slått opp. Leses med `datakildenTil()` i feltperson.js.
                const ut = { ...felt, Valg: treff.Valg, FasteData: '' };
                if (treff.Datakilde) ut.FasteData_kilde = String(treff.Datakilde);
                return ut;
            }
            return felt;
        })
    }));
    return { ...skjemadefinisjon, Seksjoner: nyeSeksjoner };
}

function normaliserValg(verdier) {
    if (!Array.isArray(verdier)) return [];
    return verdier.map(v => {
        if (typeof v === 'string') return { Tekst: v };
        if (v.Tekst) return v;
        if (v.tekst) return { Tekst: v.tekst };
        return { Tekst: String(v) };
    });
}

async function hentForOgGruppe(datakilde, ogAv, hentDropdownVerdier, log) {
    if (!ogAv || ogAv.length === 0) {
        return await hentDropdownVerdier(datakilde, '', '', '', log);
    }
    if (ogAv.length === 1) {
        const b = ogAv[0];
        return await hentDropdownVerdier(datakilde, b.Kolonne || '', b.Operator || '=', b.Verdi || '', log);
    }
    // Flere filter i samme OG: intersect på Verdi (eller Tekst) — pilot-forenklet
    const delresultater = await Promise.all(ogAv.map(b =>
        hentDropdownVerdier(datakilde, b.Kolonne || '', b.Operator || '=', b.Verdi || '', log)
    ));
    const ikkeArr = delresultater.find(r => !Array.isArray(r));
    if (ikkeArr) return [];
    const nokkel = r => String(r?.Verdi ?? r?.Tekst ?? '');
    const tillatte = delresultater.slice(1).map(liste => new Set(liste.map(nokkel)));
    return delresultater[0].filter(rad => tillatte.every(sett => sett.has(nokkel(rad))));
}

function unionDedup(lister) {
    const sett = new Set();
    const resultat = [];
    for (const liste of lister) {
        if (!Array.isArray(liste)) continue;
        for (const rad of liste) {
            const n = String(rad?.Verdi ?? rad?.Tekst ?? '');
            if (sett.has(n)) continue;
            sett.add(n);
            resultat.push(rad);
        }
    }
    return resultat;
}

/**
 * Hovedfunksjon: gå gjennom skjematype, hent alle FasteData-verdier og sett
 * inn i Valg-arrayer. Returnerer ny (immutabel) skjemadefinisjon.
 */
async function hentOgSettFasteData(skjemadefinisjon, hentDropdownVerdier, upn, log = () => {}, feltSvar) {
    const medDelskjema = await fyllDelskjemaer(skjemadefinisjon, hentDropdownVerdier, upn, log);
    return fyllFelter(medDelskjema, hentDropdownVerdier, upn, log, feltSvar);
}

/**
 * Feltene i et delskjema (felttypen Delskjema, 21.12.2026) får valgene sine
 * på samme måte som feltene i skjemaet: hver liste slås opp når skjemaet
 * hentes, så den er fersk, selv om feltene ellers er en frossen kopi.
 *
 * Feltene kjøres gjennom `fyllFelter` som en egen seksjon, med `Nokkel` som
 * feltnummer — samme regel, ikke en kopi av den. Uten `feltSvar`: en linje
 * har ingen logikk, så et filter som viser til et annet felt, kan ikke løses
 * og lista står tom (editoren slipper ikke slike felt inn, se
 * frontend/js/delskjema.js).
 */
async function fyllDelskjemaer(skjemadefinisjon, hentDropdownVerdier, upn, log) {
    if (!Array.isArray(skjemadefinisjon?.Seksjoner)) return skjemadefinisjon;
    const Seksjoner = await Promise.all(skjemadefinisjon.Seksjoner.map(async seksjon => ({
        ...seksjon,
        Felter: await Promise.all((seksjon.Felter || []).map(async felt => {
            if (felt.Type !== 'Delskjema' || !Array.isArray(felt.Delskjema?.Felter)) return felt;
            const linje = { Seksjoner: [{
                Seksjon_nummer: 'delskjema',
                Felter: felt.Delskjema.Felter.map(f => ({ ...f, Nummer: f.Nokkel }))
            }] };
            const fylt = await fyllFelter(linje, hentDropdownVerdier, upn,
                (m) => log(`delskjema i felt ${seksjon.Seksjon_nummer}-${felt.Nummer}: ${m}`));
            const Felter = fylt.Seksjoner[0].Felter.map(({ Nummer, ...f }) => f);
            return { ...felt, Delskjema: { ...felt.Delskjema, Felter } };
        }))
    })));
    return { ...skjemadefinisjon, Seksjoner };
}

async function fyllFelter(skjemadefinisjon, hentDropdownVerdier, upn, log, feltSvar) {
    const forespørsler = hentFasteDataForespørsler(skjemadefinisjon?.Seksjoner || [], upn, feltSvar)
        .filter(f => {
            if (upn || !kreverInnlogging(f.FasteData.Datakilde)) return true;
            log(`faste-data: ${f.FasteData.Datakilde} i felt ${f.Seksjon}-${f.Felt} fylles ikke uten innlogget bruker`);
            return false;
        });
    if (forespørsler.length === 0) return skjemadefinisjon;

    const resultater = await Promise.all(forespørsler.map(async f => {
        const dnf = f.FasteData;
        let rådata;
        if (!dnf.EllerAv || dnf.EllerAv.length === 0) {
            rådata = await hentForOgGruppe(dnf.Datakilde, [], hentDropdownVerdier, log);
        } else if (dnf.EllerAv.length === 1) {
            rådata = await hentForOgGruppe(dnf.Datakilde, dnf.EllerAv[0].OgAv, hentDropdownVerdier, log);
        } else {
            const grupperesultater = await Promise.all(dnf.EllerAv.map(g =>
                hentForOgGruppe(dnf.Datakilde, g.OgAv, hentDropdownVerdier, log)
            ));
            rådata = unionDedup(grupperesultater);
        }
        // Datakilden følger med resultatet: settFasteDataISkjema merker feltet
        // med den, slik at ekspansjonen ved innsending vet om valgene kom fra
        // en persondatakilde. Se datakildenTil() i feltperson.js.
        return { Seksjon: f.Seksjon, Felt: f.Felt, Valg: normaliserValg(rådata), Datakilde: dnf.Datakilde };
    }));

    return settFasteDataISkjema(skjemadefinisjon, resultater);
}

module.exports = {
    parseFasteData,
    hentFasteDataForespørsler,
    settFasteDataISkjema,
    hentOgSettFasteData,
    avkleFeltref,
    erFeltreferanse,
    INNLOGGET,
    kreverInnlogging,
    // Deles med POST /api/oppslag, som gjør den samme resolvingen mot
    // feltverdier fra klienten. Egne kopier der har drevet fra hverandre før.
    resolverBetingelse,
    hentForOgGruppe,
    unionDedup
};
