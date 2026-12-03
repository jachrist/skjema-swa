/**
 * Omfangsalias for roller.
 *
 * Rolle-lista vedlikeholdes for hånd, og admin skriver inn omfanget slik hen
 * ser klassen i nedtrekket: «KS Kull Rønneberg 22-25». FasteData-kildene
 * Klasser og Kull leverer derimot FS' egen naturlige nøkkel som verdi:
 *
 *     "FHSBA|22H|A"        {studieprogram}|{kullets start-termin}|{klassekode}
 *
 * De tre leddene er ikke utbyttbare:
 *   - Hele nøkkelen er unik og stabil. Terminen er kullets START-termin, ikke
 *     inneværende, så nøkkelen står uendret så lenge klassen finnes.
 *   - Klassekoden alene er IKKE unik — i et uttrekk på ti klasser gikk "A" igjen
 *     fem ganger (FILTERSTUDENT-SPEC.md §6 funn 1). Den kan bare brukes som
 *     alias for den klassen oppslaget faktisk gjelder.
 *   - Klassenavnet ("KS Kull Rønneberg 22-25") ligger i FilterStudent-metadata
 *     under `Navn`, sammen med studieprogram og termin i parentes.
 *
 * hentOmfangsalias() slår derfor opp klassen og returnerer alle formene admin
 * rimeligvis kan ha skrevet, i prioritert rekkefølge. Kallere som skal treffe
 * ÉN rolle (rolleoppslag, dynamisk behandler) prøver dem i tur; kallere som
 * filtrerer en liste kan matche mot hele settet.
 */
const emnerStorage = require('./emner-storage');

/** Siste ledd etter «|» — klassekoden i en sammensatt nøkkel. */
function normaliserOmfang(verdi) {
    const s = String(verdi ?? '').trim();
    const i = s.lastIndexOf('|');
    return (i >= 0 ? s.slice(i + 1) : s).trim();
}

function erSammensatt(verdi) {
    return String(verdi ?? '').includes('|');
}

/**
 * Metadatas `Navn` er "{klassenavn} ({SP}, {termin})" for klasser og
 * "{kullnavn} ({termin})" for kull. Vi har SP og Termin på raden, så halen
 * fjernes eksakt i stedet for med et gjettet mønster.
 */
function navnUtenHale(rad) {
    const navn = String(rad?.Navn || '').trim();
    for (const hale of [` (${rad?.SP}, ${rad?.Termin})`, ` (${rad?.Termin})`]) {
        if (rad?.Termin && navn.endsWith(hale)) return navn.slice(0, -hale.length).trim();
    }
    return navn;
}

async function finnMetaRad(verdi) {
    for (const partisjon of ['KLASSE', 'KULL']) {
        let rader;
        try {
            rader = await emnerStorage.hentFilterMeta(partisjon);
        } catch (_) {
            continue; // Manglende FS-data skal ikke velte et rolleoppslag
        }
        const treff = rader.find(r => String(r.Verdi || '') === String(verdi));
        if (treff) return treff;
    }
    return null;
}

/**
 * Alle omfangsformene som kan svare til `verdi`, mest spesifikke først:
 *   1. verdien selv (hele nøkkelen — unik og stabil)
 *   2. klasse-/kullnavnet slik det vises i nedtrekket
 *   3. klassekoden alene (siste ledd) — minst spesifikk, se §6 funn 1
 *
 * En verdi uten «|» er allerede ren tekst og returneres alene.
 */
/**
 * Emnekoden bak en emnenøkkel, eller null hvis verdien ikke er et emne.
 *
 * Formen alene kan ikke avgjøre dette: klassekoden «MILM23-1» ser akkurat ut
 * som emnenøkkelen «ING2308-1», og bare den siste skal kunne kortes ned. Derfor
 * slås det opp i Emner-tabellen i stedet for å gjettes med et mønster.
 */
async function emnekodeFor(verdi) {
    try {
        const kart = await emnerStorage.hentEmnenokler();
        return kart[verdi] || null;
    } catch (_) {
        return null; // Manglende FS-data skal ikke velte et rolleoppslag
    }
}

async function hentOmfangsalias(verdi) {
    const start = String(verdi ?? '').trim();
    if (!start) return [];

    // Emne med termin («26V|MILM2301-1», fra datakilden Emner fra
    // 03.12.2026). Rollene står på emnet, ikke på terminen: hele verdien,
    // nøkkelen uten termin og emnekoden, mest spesifikk først. Bare når
    // nøkkelen faktisk er et emne — ellers videre som klasse/kull.
    const emne = emnerStorage.delEmneverdi(start);
    if (emne.termin) {
        const ek = await emnekodeFor(emne.emneId);
        if (ek) return [...new Set([start, emne.emneId, ek])];
    }

    if (!erSammensatt(start)) {
        // Emner fra FS har nøkkelen "{emnekode}-{versjonskode}" (refresh-fs.js).
        // Rollelista vedlikeholdes på emnet, ikke på versjonen: «Emneansvarlig
        // for ING2308» skal ikke slutte å gjelde når emnet får versjon 2.
        // Emnekoden legges derfor til som mindre spesifikt alias — en rolle
        // registrert på hele nøkkelen vinner fortsatt, siden kallerne tar den
        // første formen som har innehavere.
        const ek = await emnekodeFor(start);
        return ek && ek !== start ? [start, ek] : [start];
    }

    const alias = [start];
    const rad = await finnMetaRad(start);
    const navn = rad ? navnUtenHale(rad) : '';
    if (navn && !alias.includes(navn)) alias.push(navn);

    const kode = normaliserOmfang(start);
    if (kode && !alias.includes(kode)) alias.push(kode);
    return alias;
}

/**
 * Terminkodene et emnesvar kan ha: 20V til to år fram, vår og høst. Bredt
 * med vilje — et rollefilter i en rapport over gamle saker skal treffe
 * svaret slik det ble lagret, og formene koster bare en sammenligning hver.
 */
function terminspenn(naa = new Date()) {
    const ut = [];
    for (let aar = 2020; aar <= naa.getFullYear() + 2; aar++) {
        const aa = String(aar).slice(-2);
        ut.push(`${aa}V`, `${aa}H`);
    }
    return ut;
}

/**
 * Alle formene et sett med omfang kan ha i et skjemasvar.
 *
 * `hentOmfangsalias` går fra FS-nøkkelen og utover. Denne går motsatt vei:
 * rollelista har omfanget slik admin skrev det inn — klassenavnet, eller bare
 * klassekoden — mens svaret i skjemaet er FS' sammensatte nøkkel. Et rollefilter
 * på klasse ville aldri truffet uten denne oversettelsen.
 *
 * Treffer et omfang en rad i FilterMeta, tas alle radens former med. Omfang som
 * ikke finnes i FS (manuelt vedlikeholdte klasser, emnekoder) blir stående som
 * de er — de er allerede den formen svaret har.
 */
async function finnOmfangsvarianter(omfangListe) {
    const ut = [];
    const leggTil = (v) => {
        const s = String(v ?? '').trim();
        if (s && !ut.some(x => x.toLowerCase() === s.toLowerCase())) ut.push(s);
    };
    for (const o of (omfangListe || [])) leggTil(o);
    if (ut.length === 0) return [];

    const sokte = new Set(ut.map(s => s.toLowerCase()));

    // Emner: rollelista har gjerne bare emnekoden, mens svaret i skjemaet er
    // "{emnekode}-{versjonskode}". Begge formene må med, ellers treffer ikke
    // et rollefilter på emne.
    //
    // Fra 03.12.2026 har svaret også terminen foran («26V|MILM2301-1»).
    // Formene med termin legges til for alle terminer i TERMINSPENN, så en
    // rapport over eldre saker treffer også — Emner-tabellen har bare de
    // aktive terminene. Et omfang admin har skrevet MED termin, søkes på
    // nøkkelen uten.
    for (const o of [...sokte]) {
        const { termin, emneId } = emnerStorage.delEmneverdi(o);
        if (termin) sokte.add(emneId.toLowerCase());
    }
    try {
        const emnekart = await emnerStorage.hentEmnenokler();
        const terminer = terminspenn();
        for (const [nokkel, ek] of Object.entries(emnekart)) {
            if (!sokte.has(nokkel.toLowerCase()) && !sokte.has(String(ek).toLowerCase())) continue;
            leggTil(nokkel);
            leggTil(ek);
            for (const t of terminer) leggTil(`${t}|${nokkel}`);
        }
    } catch (_) {
        // Manglende FS-data skal ikke velte en rapportkjøring
    }

    for (const partisjon of ['KLASSE', 'KULL']) {
        let rader;
        try {
            rader = await emnerStorage.hentFilterMeta(partisjon);
        } catch (_) {
            continue; // Manglende FS-data skal ikke velte en rapportkjøring
        }
        for (const rad of rader) {
            const former = [String(rad.Verdi || ''), navnUtenHale(rad), normaliserOmfang(rad.Verdi)]
                .map(s => String(s || '').trim())
                .filter(Boolean);
            if (!former.some(f => sokte.has(f.toLowerCase()))) continue;
            for (const f of former) leggTil(f);
        }
    }
    return ut;
}

module.exports = { normaliserOmfang, erSammensatt, hentOmfangsalias, finnOmfangsvarianter };
