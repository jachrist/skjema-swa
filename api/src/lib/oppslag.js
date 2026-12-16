/**
 * Oppslag-dispatcher for masterdata-lookups brukt av FasteData på skjemafelter.
 *
 * hentDropdownVerdier(datakilde, filterbegrep, filteroperasjon, filterverdi) → Promise<Array>
 * Returnerer alltid array av { Tekst, Verdi, ... } objekter.
 *
 * Datakilder implementert:
 *   - Postnumre        (postnumre-storage)
 *   - Skjematyper      (skjema-storage)
 *   - Roller, Personer (roller-storage + team-storage)
 *   - Team             (team-storage)
 *   - Emner, Studenter, Klasser, Kull, Studieprogrammer (emner-storage / FS)
 *   - Skjemasvar      (oppslagsliste-storage) — svar fra innsendte skjemaer
 *   - Ansatte, Enheter (hr-storage) — HR fra FHSMasterdata. Ansatte krever
 *                      innlogging: se KREVER_INNLOGGING i faste-data.js
 *   - Land             (land-storage) — SSBs landkoder, åpen for alle
 *
 * `Skjemasvar` leser en FERDIGBYGGET liste, ikke skjemaforekomstene. To
 * grunner, begge i `faste-data.js`:
 *
 *   FasteData løses opp ved hver `GET /api/skjematyper/{id}`, altså hver gang
 *   noen åpner skjemaet. En direkte kilde ville skannet og dekryptert alle
 *   forekomstene av kildeskjematypen på den kritiske veien inn i et skjema.
 *
 *   `hentForOgGruppe` (faste-data.js:195) kaller oppslaget ÉN GANG PER
 *   betingelse i en OG-gruppe og snitter på `Verdi`. En kilde som trenger to
 *   parametre samtidig — hvilken skjematype OG hvilket felt — ville fått dem i
 *   to kall, hvert uten den andre, og snittet ville gitt en tom liste uten en
 *   feilmelding. En ferdigbygget liste trenger bare ETT filter (`Liste`), så
 *   den formen kan ikke oppstå.
 *
 * Datakilder som ikke er implementert — returnerer tom liste + log:
 *   - Avdelinger
 *
 * Omfang matches mot alle formene en klasse kan ha i rollelista — hele
 * FS-nøkkelen, klassenavnet eller klassekoden. Se omfang.js.
 */
const postnumreStorage = require('./postnumre-storage');
const skjemaStorage = require('./skjema-storage');
const rollerStorage = require('./roller-storage');
const emnerStorage = require('./emner-storage');
const teamStorage = require('./team-storage');
const { hentOmfangsalias } = require('./omfang');
const terminer = require('./terminer');
const hrStorage = require('./hr-storage');
const landStorage = require('./land-storage');

const IKKE_IMPLEMENTERT = new Set([
    'Avdelinger'
]);

/**
 * Datakilder dispatcheren fortsatt svarer på, men som editoren ikke lenger
 * TILBYR i nedtrekket for FasteData.
 *
 * `Postnumre` er en egen felttype (`Type: 'Postnummer'`) med egen widget og
 * eget søkeendepunkt — med egne regler for format og validering. Den samme
 * dataen som en generisk valgliste er en dårligere vei til det samme, og
 * verdiene blir ikke validert som postnumre.
 *
 * Case-en blir likevel STÅENDE. Fjernes den, får en skjematype som allerede
 * har `FasteData: Postnumre{...}` et tomt nedtrekk — uten at noe sier fra, og
 * uten at noen har rørt definisjonen. Et oppsett som virker skal ikke slutte
 * å virke fordi vi sluttet å anbefale det.
 *
 * `datakilder-paritet.test.js` leser dette settet: en kilde som BARE finnes i
 * dispatcheren må stå her, med en grunn.
 */
const IKKE_TILBUDT = new Set([
    'Postnumre'
]);

/**
 * Hovedinngang for dropdown-oppslag. Signaturen matcher referanse-appens
 * hentDropdownVerdier så FasteData-modul kan brukes uendret.
 */
async function hentDropdownVerdier(datakilde, filterbegrep, filteroperasjon, filterverdi, log = () => {}) {
    switch (datakilde) {
        case 'Postnumre':
            return await _hentPostnumre(filterbegrep, filterverdi);
        case 'Skjematyper':
            return await _hentSkjematyper(filterbegrep, filterverdi);
        case 'Roller':
            return await _hentRolleGrupper(filterbegrep, filterverdi);
        case 'Personer':
            return await _hentPersoner(filterbegrep, filterverdi, log);
        case 'Emner':
            return await _hentEmner(filterbegrep, filterverdi);
        case 'Studenter':
            return await _hentStudenter(filterbegrep, filterverdi);
        case 'Team':
            return await _hentTeam();
        case 'Klasser':
            return await _hentKlasser();
        case 'Kull':
            return await _hentKull();
        case 'Studieprogrammer':
            return await _hentStudieprogrammer();
        case 'Skjemasvar':
            return await _hentSkjemasvar(filterbegrep, filterverdi, log);
        case 'Ansatte':
            return await _hentAnsatte(filterbegrep, filterverdi);
        case 'Enheter':
            return await _hentEnheter(filterbegrep, filterverdi);
        case 'Land':
            return await _hentLand();
        default:
            if (IKKE_IMPLEMENTERT.has(datakilde)) {
                log(`oppslag: datakilde "${datakilde}" kommer med masterdata-modul (fase 5)`);
                return [];
            }
            log(`oppslag: ukjent datakilde "${datakilde}"`);
            return [];
    }
}

/**
 * Innehavere for en rollestreng, med alias-fallback på omfanget.
 *
 * Kommer omfanget fra et Klasser-/Kull-felt, er det FS-nøkkelen
 * ("FHSBA|22H|A") mens rollelista gjerne har klassenavnet admin så i
 * nedtrekket. Vi prøver formene i tur og returnerer første treff.
 */
async function hentInnehavereForRolle(rolleStreng) {
    const s = String(rolleStreng || '').trim();
    const m = /^(.+?)\((.+)\)$/.exec(s);
    if (!m) return await rollerStorage.hentInnehavere(s);

    const navn = m[1].trim();
    for (const omfang of await hentOmfangsalias(m[2])) {
        const innehavere = await rollerStorage.hentInnehavere(`${navn}(${omfang})`);
        if (innehavere.length > 0) return innehavere;
    }
    return [];
}

/**
 * Verdier fra en ferdigbygget oppslagsliste.
 *
 * `Liste=<navn>` er PÅKREVD. Uten den vet vi ikke hvilken liste det er, og en
 * tom liste i nedtrekket er umulig å skille fra «ingen vurderinger er
 * godkjent ennå». Loggen sier derfor hva som manglet OG hvilke lister som
 * finnes — samme diagnostikk som importskriptet, av samme grunn: feilmeldingen
 * skal peke på rettelsen, ikke bare på at noe er galt.
 */
async function _hentSkjemasvar(filterbegrep, filterverdi, log = () => {}) {
    const oppslagsliste = require('./oppslagsliste-storage');
    const navn = String(filterverdi || '').trim();

    if (filterbegrep !== 'Liste' || !navn) {
        const definerte = await oppslagsliste.hentOppsett(log).catch(() => []);
        log(`oppslag: Skjemasvar krever filteret Liste=<navn>`
            + (filterbegrep ? ` (fikk "${filterbegrep}")` : ' (fikk ingen filter)')
            + `. Definerte lister: ${definerte.map(l => `"${l.Navn}"`).join(', ') || '(ingen)'}`);
        return [];
    }

    const rader = await oppslagsliste.hentListe(navn);
    if (rader.length === 0) {
        // Tom liste har to helt ulike årsaker, og de skal kunne skilles.
        const definerte = await oppslagsliste.hentOppsett(log).catch(() => []);
        const finnes = definerte.some(l => String(l.Navn).trim().toLowerCase() === navn.toLowerCase());
        log(finnes
            ? `oppslag: oppslagslista "${navn}" er definert men tom — har døgnjobben kjørt? Se /api/oppslaglister`
            : `oppslag: ingen oppslagsliste heter "${navn}". Definerte: `
                + (definerte.map(l => `"${l.Navn}"`).join(', ') || '(ingen)'));
    }
    // Visning (Markdown) bare når lista har en mal: nedtrekket viser den,
    // alt annet leser Tekst og Verdi som før.
    return rader.map(r => (r.Visning ? { Tekst: r.Tekst, Verdi: r.Verdi, Visning: r.Visning } : { Tekst: r.Tekst, Verdi: r.Verdi }));
}

async function _hentRolleGrupper(filterbegrep, filterverdi) {
    // Returnerer distinkte (Rolle, Omfang) — for dropdown "velg en rolle"
    const alle = await rollerStorage.hentAlleGrupper();
    let filtrerte = alle;
    if (filterbegrep === 'Omfang' && filterverdi) {
        // Matcher mot alle formene omfanget kan ha i rollelista: hele
        // FS-nøkkelen, klassenavnet, eller klassekoden alene.
        const alias = new Set((await hentOmfangsalias(filterverdi)).map(a => a.toLowerCase()));
        filtrerte = alle.filter(g => alias.has(String(g.Omfang || '').trim().toLowerCase()));
    }
    if (filterbegrep === 'Rolle' && filterverdi) {
        // Omfang alene er ikke entydig — samme klasse kan ha flere roller.
        const sok = String(filterverdi).trim().toLowerCase();
        filtrerte = filtrerte.filter(g => String(g.Rolle || '').trim().toLowerCase() === sok);
    }
    return filtrerte.map(g => ({
        Tekst: g.Omfang ? `${g.Rolle} (${g.Omfang})` : g.Rolle,
        Verdi: g.Omfang ? `${g.Rolle}(${g.Omfang})` : g.Rolle,
        Rolle: g.Rolle,
        Omfang: g.Omfang
    }));
}

/**
 * «Etternavn, Fornavn (e-post)» — eller «Visningsnavn (e-post)» når bare
 * displayName finnes, eller bare e-posten når vi ikke har noe navn.
 * Alle Personer-grenene bruker denne, så en person ser lik ut uansett
 * hvilket filter som hentet vedkommende.
 */
function _personVisning(EN, FN, EP, Navn = '') {
    const delt = [EN, FN].map(s => String(s || '').trim()).filter(Boolean).join(', ');
    const navn = delt || String(Navn || '').trim();
    return navn ? `${navn} (${EP})` : String(EP || '');
}

async function _hentPersoner(filterbegrep, filterverdi, log) {
    if (filterbegrep === 'Rolle') {
        if (!filterverdi) return [];
        const innehavere = await hentInnehavereForRolle(filterverdi);
        return innehavere.map(p => ({
            Tekst: _personVisning(p.EN, p.FN, p.EP),
            Verdi: p.EP,
            FN: p.FN, EN: p.EN, EP: p.EP, Omfang: p.Omfang
        }));
    }
    if (filterbegrep === 'EmneLarere' || filterbegrep === 'EmneHovedlarere') {
        if (!filterverdi) return [];
        const emne = await emnerStorage.hentEmne(null, filterverdi);
        if (!emne) return [];
        const kilde = filterbegrep === 'EmneLarere' ? emne.Larere : emne.Hovedlarere;
        return (kilde || []).map(p => ({
            Tekst: _personVisning(p.EN, p.FN, p.EP),
            Verdi: p.EP,
            FN: p.FN, EN: p.EN, EP: p.EP
        }));
    }
    if (filterbegrep === 'EmneStudenter') {
        if (!filterverdi) return [];
        const studenter = await _studenterForEmne(String(filterverdi));
        return studenter.map(s => ({
            Tekst: _personVisning(s.EN, s.FN, s.EP),
            Verdi: s.EP,
            FN: s.FN, EN: s.EN, EP: s.EP, Termin: s.Termin
        }));
    }
    if (filterbegrep === 'Team') {
        if (!filterverdi) return [];
        return await _personerFraTeam(await teamStorage.hentMedlemmerDetaljert(String(filterverdi)));
    }
    if (!filterbegrep) {
        // Uten filter: alle kjente teammedlemmer. Ett av teamene inneholder
        // samtlige FHS-brukere, så unionen er i praksis «alle personer».
        // Erstattes av et Entra-oppslag når løsningen utvides til flere
        // enheter i Forsvaret.
        return await _personerFraTeam(await teamStorage.hentAlleMedlemmer());
    }
    log(`oppslag: Personer med filterbegrep "${filterbegrep}" er ikke implementert ennå`);
    return [];
}

/**
 * Gjør teammedlemmer om til dropdown-verdier.
 *
 * Teammedlemskap er den primære navnekilden — teamet «Ansatte og studenter
 * ved FHS» er dynamisk og dekker alle interne, og cachen lagrer FN, EN og
 * Navn sammen med UPN.
 *
 * Rollemedlemskap er reserven, for dem teamet ikke dekker: rolleinnehavere
 * utenfor FHS, og rader lagret før teamcachen begynte å ta imot navn. Uten
 * treff der vises UPN alene.
 */
async function _personerFraTeam(medlemmer) {
    if (!medlemmer || medlemmer.length === 0) return [];

    const manglerNavn = medlemmer.some(m => !m.FN && !m.EN && !m.Navn);
    let reserve = new Map();
    if (manglerNavn) {
        try {
            reserve = await rollerStorage.hentNavnekart();
        } catch (_) {
            // Navn er pynt — en feil her skal ikke tømme lista
        }
    }

    return medlemmer
        .map(m => {
            const r = (!m.FN && !m.EN && !m.Navn) ? reserve.get(m.EP) : null;
            const FN = m.FN || r?.FN || '';
            const EN = m.EN || r?.EN || '';
            return {
                Tekst: _personVisning(EN, FN, m.EP, m.Navn),
                Verdi: m.EP,
                FN, EN, EP: m.EP
            };
        })
        .sort((a, b) => a.Tekst.localeCompare(b.Tekst, 'no'));
}

async function _hentTeam() {
    const navn = await teamStorage.hentAlleTeamNavn();
    return navn.map(n => ({ Tekst: n, Verdi: n }));
}

/**
 * Emne-filtrene som tar en PERSON som verdi, typisk `$upn` (den som fyller
 * ut): emnene hen tar, eller er lærer eller hovedlærer på (04.12.2026).
 * Uten verdi gir de ingenting, ikke alle emner: et tomt filter på en person
 * skal ikke bli til hele lista.
 */
const EMNE_PERSONFILTRE = ['Student', 'Larer', 'Hovedlarer'];

function _emneValg(e) {
    // Terminen er med i verdien (03.12.2026). Samme emne finnes i flere
    // terminer, og med bare «EK-VK» fikk 26V og 27V samme verdi: valgte
    // man 27V, sto 26V igjen, og studentfilteret hentet begge. Formen
    // er den studentfilteret er lagret med — se delEmneverdi i
    // emner-storage.js.
    const emneId = `${e.EK}-${e.VK}`;
    return {
        Tekst: `${e.EK} — ${e.EN} (${e.Termin})`,
        Verdi: e.Termin ? `${e.Termin}|${emneId}` : emneId,
        EK: e.EK, VK: e.VK, EN: e.EN,
        SK: e.SK, SN: e.SN, C: e.C,
        Termin: e.Termin
    };
}

async function _hentEmner(filterbegrep, filterverdi) {
    // Filter: Termin=X (26H/26V/25H), Campus=X, Student/Larer/Hovedlarer=UPN,
    // eller ingen filter
    if (EMNE_PERSONFILTRE.includes(filterbegrep)) {
        // Uten verdi gir lagringsfunksjonene tom liste.
        if (filterbegrep === 'Student') {
            const mine = new Set(await emnerStorage.hentEmneverdierForStudent(String(filterverdi)));
            if (mine.size === 0) return [];
            return (await emnerStorage.hentAlleEmnerCachet()).map(_emneValg).filter(v => mine.has(v.Verdi));
        }
        const emner = await emnerStorage.hentEmnerForLarer(String(filterverdi), { bareHoved: filterbegrep === 'Hovedlarer' });
        return emner.map(_emneValg);
    }
    const opts = {};
    if (filterbegrep === 'Termin' && filterverdi) opts.termin = String(filterverdi);
    if (filterbegrep === 'Campus' && filterverdi) opts.campus = String(filterverdi);
    const alle = await emnerStorage.hentAlleEmner(opts);
    return alle.map(_emneValg);
}

// Filterbegrep i skjemadefinisjonene → filterkategori i FilterStudent-tabellen
const STUDENT_FILTERKATEGORI = {
    Emne: 'EK',
    Klasse: 'KL',
    Kull: 'KU',
    Studieprogram: 'SP'
};

/**
 * Studenter for ett emne. Verdien kan være "{Termin}|{EK}-{VK}" eller bare
 * "{EK}-{VK}" — sistnevnte er formatet eldre skjemadefinisjoner bruker, og
 * kan ikke slås opp direkte fordi terminen er en del av partisjonsnøkkelen.
 * Da spørres de aktive terminene i stedet (tre partisjonsspørringer).
 */
async function _studenterForEmne(verdi) {
    if (verdi.includes('|')) {
        return await emnerStorage.hentStudenterForFilter('EK', verdi);
    }
    const aktive = terminer.aktiveTerminer();
    const treff = await Promise.all(
        aktive.map(t => emnerStorage.hentStudenterForFilter('EK', `${t.kort}|${verdi}`))
    );
    return treff.flat();
}

async function _hentStudenter(filterbegrep, filterverdi) {
    // Filtre: Emne, Klasse, Kull, Studieprogram. Uten filter: alle studenter.
    let studenter;
    const fk = STUDENT_FILTERKATEGORI[filterbegrep];

    if (fk === 'EK' && filterverdi) {
        studenter = await _studenterForEmne(String(filterverdi));
    } else if (fk && filterverdi) {
        studenter = await emnerStorage.hentStudenterForFilter(fk, String(filterverdi));
    } else {
        studenter = await emnerStorage.hentStudenterForFilter('ALLE', '');
    }

    // Dedupliser: samme student kan ligge under flere terminer/emner
    const dedup = new Map();
    for (const s of studenter) {
        const nokkel = String(s.EP || '').toLowerCase();
        if (!nokkel || dedup.has(nokkel)) continue;
        dedup.set(nokkel, s);
    }
    return [...dedup.values()]
        .map(s => ({
            Tekst: `${s.EN}, ${s.FN} (${s.EP})`.replace(/^, /, '').replace(/^ \(/, '('),
            Verdi: s.EP,
            FN: s.FN, EN: s.EN, EP: s.EP, Termin: s.Termin
        }))
        .sort((a, b) => a.Tekst.localeCompare(b.Tekst, 'nb'));
}

async function _hentKlasser() {
    const alle = await emnerStorage.hentFilterMeta('KLASSE');
    // Teksten lagres på skjemaet som visningstekst (SvarTekst), så den skal
    // være klassens navn alene. Antallet er øyeblikksdata og hører ikke hjemme
    // i et arkivert svar — det følger med som eget felt for den som vil bruke det.
    return alle
        .map(k => ({ Tekst: k.Navn, Verdi: k.Verdi, SP: k.SP, Termin: k.Termin, Antall: k.Antall }))
        .sort((a, b) => a.Tekst.localeCompare(b.Tekst, 'nb'));
}

async function _hentKull() {
    const alle = await emnerStorage.hentFilterMeta('KULL');
    return alle
        .map(k => ({ Tekst: k.Navn, Verdi: k.Verdi, SP: k.SP, Termin: k.Termin }))
        .sort((a, b) => a.Tekst.localeCompare(b.Tekst, 'nb'));
}

async function _hentStudieprogrammer() {
    const alle = await emnerStorage.hentAlleStudieprogrammer();
    return alle.map(s => ({ Tekst: `${s.SK} — ${s.SN}`, Verdi: s.SK, SK: s.SK, SN: s.SN }));
}

// ---------------- HR (FHSMasterdata) ----------------

/**
 * Enheten og alle under den: et sett med Objid. Treet står som lista over
 * overordnede på hver enhet (`OverordnedeOrgLedd`), så det trengs ingen
 * rekursjon — samme form som i FHSMasterdata.
 */
async function _enhetOgUnder(objid) {
    const id = String(objid || '').trim();
    if (!id) return new Set();
    const ut = new Set([id]);
    for (const e of await hrStorage.hentEnheter()) {
        let over = [];
        try { over = JSON.parse(e.OverordnedeOrgLedd || '[]'); } catch (_) { /* tom */ }
        if (Array.isArray(over) && over.map(String).includes(id)) ut.add(String(e.Objid));
    }
    return ut;
}

/**
 * Filtrene på Ansatte. `SammeAvdeling` tar en person (typisk `$upn`): de som
 * er i samme avdeling som hen. Ukjent person gir ingenting, ikke alle.
 */
const ANSATT_PERSONFILTRE = ['SammeAvdeling'];

/**
 * Ansatte, med BARE navn og e-post ut (besluttet 04.12.2026: det er det en
 * innlogget skal se). Avdeling, ledere og resten blir i tabellen.
 */
async function _hentAnsatte(filterbegrep, filterverdi) {
    let ansatte = await hrStorage.hentAnsatte();
    const v = String(filterverdi || '').trim();
    if (filterbegrep === 'Avdeling') {
        ansatte = ansatte.filter(a => String(a.AvdelingObjid) === v);
    } else if (filterbegrep === 'Enhet') {
        const under = await _enhetOgUnder(v);
        ansatte = ansatte.filter(a => under.has(String(a.AvdelingObjid)));
    } else if (filterbegrep === 'SammeAvdeling') {
        const meg = v ? await hrStorage.hentAnsatt(v) : null;
        ansatte = meg ? ansatte.filter(a => String(a.AvdelingObjid) === String(meg.AvdelingObjid)) : [];
    }
    return ansatte
        .map(a => ({
            Tekst: _personVisning(a.Etternavn, a.Fornavn, a.Epost, a.Navn),
            Verdi: a.Epost,
            FN: a.Fornavn, EN: a.Etternavn, EP: a.Epost
        }))
        .sort((a, b) => a.Tekst.localeCompare(b.Tekst, 'nb'));
}

/** Enhetene. Verdien er Objid, som filtrene på Ansatte tar imot. */
async function _hentEnheter(filterbegrep, filterverdi) {
    let enheter = await hrStorage.hentEnheter();
    if (filterbegrep === 'Under') {
        const under = await _enhetOgUnder(filterverdi);
        enheter = enheter.filter(e => under.has(String(e.Objid)));
    }
    return enheter
        .map(e => ({
            Tekst: e.KortBetegnelse && e.KortBetegnelse !== e.Navn ? `${e.Navn} (${e.KortBetegnelse})` : String(e.Navn || e.Objid),
            Verdi: String(e.Objid)
        }))
        .sort((a, b) => a.Tekst.localeCompare(b.Tekst, 'nb'));
}

/**
 * Landene, sortert på norsk: Østerrike og Åland sist, ikke under O og A.
 *
 * `Verdi` er NAVNET, ikke koden: skjemasvaret skal bare lagre landnavnet
 * (besluttet 14.12.2026, docs/VURDERING-LAND.md). Navnene er unike — jobben
 * nekter å skrive en liste der to land heter det samme (`ssb-land.js`).
 * Koden står ved siden av, for den som trenger den senere.
 */
async function _hentLand() {
    return (await landStorage.hentAlle())
        .map(l => ({ Tekst: l.Navn, Verdi: l.Navn, Kode: l.Kode }))
        .sort((a, b) => a.Tekst.localeCompare(b.Tekst, 'nb'));
}

async function _hentPostnumre(filterbegrep, filterverdi) {
    // Uten filter: returnerer alle 25 seed-postnumre (praktisk for demo)
    if (!filterbegrep || !filterverdi) {
        const alle = await postnumreStorage.sokPostnumre('', 100);
        return alle.map(p => ({ Tekst: `${p.Postnr} ${p.Poststed}`, Verdi: p.Postnr }));
    }
    // Filter Kommune=X: bare postnumre i den kommunen
    if (filterbegrep === 'Kommune') {
        const alle = await postnumreStorage.sokPostnumre('', 500);
        const filtrert = alle.filter(p => (p.Kommune || '').toLowerCase() === String(filterverdi).toLowerCase());
        return filtrert.map(p => ({ Tekst: `${p.Postnr} ${p.Poststed}`, Verdi: p.Postnr }));
    }
    // Filter Poststed-prefiks
    if (filterbegrep === 'Poststed') {
        const treff = await postnumreStorage.sokPostnumre(filterverdi, 100);
        return treff.map(p => ({ Tekst: `${p.Postnr} ${p.Poststed}`, Verdi: p.Postnr }));
    }
    return [];
}

async function _hentSkjematyper(filterbegrep, filterverdi) {
    const alle = await skjemaStorage.hentAlleSkjematyper();
    let filtrerte = alle;
    if (filterbegrep === 'Fase' && filterverdi) {
        filtrerte = alle.filter(t => (t.JSON?.Fase || 'Produksjon') === String(filterverdi));
    }
    return filtrerte.map(t => ({ Tekst: t.navn || t.id, Verdi: t.id }));
}

module.exports = {
    IKKE_TILBUDT, ANSATT_PERSONFILTRE, hentDropdownVerdier, emneValg: _emneValg };
