/**
 * Masterdatakatalogen — DEMONSTRATOR.
 *
 * Brukes bare av `functions/masterdata-demo.js` (admin). Ingen eksisterende
 * flyt leser herfra; FasteData, `POST /api/oppslag` og utsendingsprefill går
 * som før. Forslaget og de åpne spørsmålene står i
 * docs/FORSLAG-MASTERDATAKATALOG.md.
 *
 * Katalogen er DATA: én oppføring per masterdatatype, med felt, nøkkel,
 * koblinger til andre typer, tilgang og standardvisning. Det som i dag er en
 * case i `hentDropdownVerdier` og en egen notasjon per datakilde, blir her én
 * oppføring og ett uttrykksspråk (lib/masterdata-uttrykk.js).
 *
 * Feltklassene følger klassene i FHSMasterdata sin datakatalog
 * (`api/src/lib/datakatalog.js` der): ID og PERSON er personopplysninger, ORG
 * og ÅPEN er det ikke. PSEUDO og FNR leser Skjema aldri.
 *
 * Postene bygges av de samme lesefunksjonene som resten av appen bruker, med
 * deres lese-cache. Demonstratoren skriver ingenting.
 */
const uttrykk = require('./masterdata-uttrykk');

/** Hvem som ser på: et åpent skjema eller en innlogget. Demonstratoren har også `admin`, som ser alt. */
const SEERE = ['anonym', 'innlogget'];
const KLASSER = {
    ÅPEN: 'Ingen personopplysning, og ikke om en enhet.',
    ORG: 'Om enheter, ikke personer.',
    ID: 'Direkte identifiserende: navn, e-post.',
    PERSON: 'Opplysninger om en person, som enhet og leder.'
};

const f = (feltnavn, format, klasse, ekstra = {}) => ({ feltnavn, format, klasse, ...ekstra });

/**
 * Katalogen. `nokkel` er feltet som lagres som verdien i skjemaet, og det
 * `{ref}.Felt` slår opp på. `refererer` gjør at en sti kan følges videre:
 * person.AvdelingObjid.Navn. `liste: true` er et flerverdifelt.
 *
 * `tilgang` er hvilke feltklasser hver seer får se: `anonym` (åpne skjema
 * og utsendingslenker) og `innlogget`. Tom liste betyr at typen ikke vises i
 * det hele tatt. Person gir innloggede bare ID-feltene — navn og e-post, som
 * besluttet 04.12.2026 (`_hentAnsatte` i oppslag.js) — og anonyme ingenting,
 * som `KREVER_INNLOGGING` i faste-data.js. Filteret ser hele posten; det er
 * det som VISES som begrenses. `visning` er hvordan et skjemafelt bør vise
 * typen: 'nedtrekk' for korte lister, 'sok' for lange.
 */
const KATALOG = [
    {
        id: 'md-0001', navn: 'emne', visningsnavn: 'Emne',
        kilde: 'FS (via FHSMasterdata)', eier: 'Studieadministrasjonen',
        nokkel: 'EmneId', tilgang: { anonym: ['ÅPEN'], innlogget: ['ÅPEN', 'ID'] }, visning: 'nedtrekk',
        standardvisning: '{Emnekode}-{Versjonskode} {EmneNavn} ({Termin})',
        sortering: ['Termin', 'Emnekode'],
        felt: [
            f('EmneId', 'tekst', 'ÅPEN', { indeksert: true, tekst: 'Termin|Emnekode-Versjonskode, slik nedtrekket i dag lagrer emnet.' }),
            f('Emnekode', 'tekst', 'ÅPEN', { indeksert: true }),
            f('Versjonskode', 'tekst', 'ÅPEN'),
            f('EmneNavn', 'tekst', 'ÅPEN'),
            f('Termin', 'termin', 'ÅPEN', { indeksert: true }),
            f('EmnetsStudieprogramKode', 'tekst', 'ÅPEN'),
            f('EmnetsStudieprogramNavn', 'tekst', 'ÅPEN'),
            f('CampusKode', 'tekst', 'ÅPEN'),
            f('Laeringsutbytte', 'markdown', 'ÅPEN'),
            f('Laerere', 'tekst', 'ID', { liste: true, refererer: 'person', tekst: 'E-postene til lærerne. Hovedlærerne er også med her.' }),
            f('Hovedlaerere', 'tekst', 'ID', { liste: true, refererer: 'person' })
        ]
    },
    {
        id: 'md-0002', navn: 'person', visningsnavn: 'Ansatt',
        kilde: 'HR (via FHSMasterdata)', eier: 'HR',
        nokkel: 'Epost', tilgang: { anonym: [], innlogget: ['ID'] }, visning: 'sok',
        standardvisning: '{Etternavn}, {Fornavn} ({Epost})',
        sortering: ['Etternavn', 'Fornavn'],
        felt: [
            f('Epost', 'epost', 'ID', { indeksert: true }),
            f('Fornavn', 'tekst', 'ID'),
            f('Etternavn', 'tekst', 'ID'),
            f('Navn', 'tekst', 'ID'),
            f('AvdelingObjid', 'tekst', 'PERSON', { refererer: 'enhet' }),
            f('AvdelingNavn', 'tekst', 'PERSON'),
            f('EnhetObjid', 'tekst', 'PERSON', { refererer: 'enhet' }),
            f('Tjenestested', 'tekst', 'PERSON'),
            f('LinjeLederEpost', 'epost', 'PERSON', { refererer: 'person' }),
            f('LinjeLederNavn', 'tekst', 'PERSON'),
            f('AutoriserendeLederEpost', 'epost', 'PERSON', { refererer: 'person' }),
            f('AutoriserendeLederNavn', 'tekst', 'PERSON')
        ]
    },
    {
        id: 'md-0003', navn: 'enhet', visningsnavn: 'Enhet',
        kilde: 'HR (via FHSMasterdata)', eier: 'HR',
        nokkel: 'Objid', tilgang: { anonym: ['ORG'], innlogget: ['ORG'] }, visning: 'nedtrekk',
        standardvisning: '{Navn} ({KortBetegnelse})',
        sortering: ['Navn'],
        felt: [
            f('Objid', 'tekst', 'ORG', { indeksert: true }),
            f('Navn', 'tekst', 'ORG'),
            f('KortBetegnelse', 'tekst', 'ORG'),
            f('Nivaa', 'tall', 'ORG'),
            f('OverordnedeOrgLedd', 'tekst', 'ORG', { liste: true, refererer: 'enhet', tekst: 'Alle enhetene over, nærmeste først.' })
        ]
    },
    {
        id: 'md-0004', navn: 'student', visningsnavn: 'Student',
        kilde: 'FS (via FHSMasterdata)', eier: 'Studieadministrasjonen',
        nokkel: 'Epost', tilgang: { anonym: [], innlogget: ['ID'] }, visning: 'sok',
        standardvisning: '{Etternavn}, {Fornavn} ({Epost})',
        sortering: ['Etternavn', 'Fornavn'],
        felt: [
            f('Epost', 'epost', 'ID', { indeksert: true }),
            f('Fornavn', 'tekst', 'ID'),
            f('Etternavn', 'tekst', 'ID'),
            f('Emner', 'tekst', 'PERSON', { liste: true, refererer: 'emne', tekst: 'Emnene studenten tar, som EmneId.' })
        ]
    },
    {
        id: 'md-0005', navn: 'land', visningsnavn: 'Land',
        kilde: 'SSB', eier: 'SSB (Klass 552)',
        nokkel: 'Kode', tilgang: { anonym: ['ÅPEN'], innlogget: ['ÅPEN'] }, visning: 'nedtrekk',
        standardvisning: '{Navn}',
        sortering: ['Navn'],
        felt: [
            f('Kode', 'tekst', 'ÅPEN', { indeksert: true }),
            f('Navn', 'tekst', 'ÅPEN')
        ]
    }
];

function somKatalog(liste = KATALOG) {
    const typer = {};
    for (const t of liste) typer[t.navn] = t;
    return { typer, liste };
}

/**
 * Er katalogen i seg selv gyldig? Nøkkel og sortering må være felt, en
 * `refererer` må peke til en type som finnes, og standardvisningen kan bare
 * nevne felt typen har. Gir feilmeldinger; tom liste = gyldig.
 */
function sjekkKatalog(liste = KATALOG) {
    const kat = somKatalog(liste);
    const feil = [];
    const ider = new Set();
    for (const t of liste) {
        if (ider.has(t.id)) feil.push(`${t.navn}: id ${t.id} er brukt før`);
        ider.add(t.id);
        const har = (n) => t.felt.some(x => x.feltnavn === n);
        if (!har(t.nokkel)) feil.push(`${t.navn}: nøkkelen ${t.nokkel} er ikke et felt`);
        for (const s of t.sortering || []) if (!har(s)) feil.push(`${t.navn}: sorterer på ${s}, som ikke er et felt`);
        for (const seer of SEERE) {
            const kl = t.tilgang?.[seer];
            if (!Array.isArray(kl)) feil.push(`${t.navn}: tilgang.${seer} mangler`);
            else {
                for (const k of kl) if (!KLASSER[k]) feil.push(`${t.navn}: tilgang.${seer} har ukjent klasse ${k}`);
                // Verdien som lagres i skjemaet, må seeren få se — ellers
                // står det en verdi i nedtrekket ingen kan lese.
                const nk = t.felt.find(x => x.feltnavn === t.nokkel)?.klasse;
                if (kl.length && nk && !kl.includes(nk)) feil.push(`${t.navn}: nøkkelen ${t.nokkel} (${nk}) er skjult for ${seer}`);
            }
        }
        for (const x of t.felt) {
            if (!KLASSER[x.klasse]) feil.push(`${t.navn}.${x.feltnavn}: ukjent klasse ${x.klasse}`);
            if (x.refererer && !kat.typer[x.refererer]) feil.push(`${t.navn}.${x.feltnavn}: refererer ukjent type ${x.refererer}`);
        }
        feil.push(...malFeil(t.standardvisning, t.navn, kat).map(e => `${t.navn}.standardvisning: ${e}`));
    }
    return feil;
}

/** Feltene en mal nevner, sjekket mot katalogen som stiene i et filter. */
function malFeil(mal, type, kat) {
    const feil = [];
    for (const sti of uttrykk.malStier(mal)) {
        feil.push(...uttrykk.valider({ type: 'sml', op: '=', venstre: { type: 'felt', sti }, hoyre: { type: 'konst', verdi: '' } }, type, kat));
    }
    return feil;
}

// ── Lesere: fra radene appen har i dag, til katalogens poster ───────────

const tekst = (v) => (v === undefined || v === null ? '' : String(v));
const eposter = (arr) => (Array.isArray(arr) ? arr : []).map(p => tekst(p?.EP).toLowerCase()).filter(Boolean);
const somListe = (v) => {
    if (Array.isArray(v)) return v.map(String);
    try { const p = JSON.parse(v || '[]'); return Array.isArray(p) ? p.map(String) : []; } catch { return []; }
};

/** Emnerad (radTilEmne) → emnepost. */
function emnePost(e) {
    const hoved = eposter(e.Hovedlarere);
    return {
        EmneId: `${tekst(e.Termin)}|${tekst(e.EK)}-${tekst(e.VK)}`,
        Emnekode: tekst(e.EK), Versjonskode: tekst(e.VK), EmneNavn: tekst(e.EN),
        Termin: tekst(e.Termin), EmnetsStudieprogramKode: tekst(e.SK), EmnetsStudieprogramNavn: tekst(e.SN),
        CampusKode: tekst(e.C), Laeringsutbytte: tekst(e.LU),
        Laerere: [...new Set([...eposter(e.Larere), ...hoved])],
        Hovedlaerere: hoved
    };
}

/** HrAnsatte-rad → personpost. */
function personPost(a) {
    const p = {};
    for (const x of KATALOG.find(t => t.navn === 'person').felt) p[x.feltnavn] = tekst(a[x.feltnavn]);
    p.Epost = p.Epost.toLowerCase();
    p.LinjeLederEpost = p.LinjeLederEpost.toLowerCase();
    p.AutoriserendeLederEpost = p.AutoriserendeLederEpost.toLowerCase();
    return p;
}

/** HrEnheter-rad → enhetspost. */
function enhetPost(r) {
    return {
        Objid: tekst(r.Objid), Navn: tekst(r.Navn), KortBetegnelse: tekst(r.KortBetegnelse),
        Nivaa: r.Nivaa === undefined || r.Nivaa === null || r.Nivaa === '' ? '' : Number(r.Nivaa),
        OverordnedeOrgLedd: somListe(r.OverordnedeOrgLedd)
    };
}

/** Rader per student×emne (hentAlleStudenter) → én post per student. */
function studentPoster(rader) {
    const per = new Map();
    for (const r of rader) {
        const ep = tekst(r.EP).toLowerCase();
        if (!ep) continue;
        let s = per.get(ep);
        if (!s) { s = { Epost: ep, Fornavn: tekst(r.FN), Etternavn: tekst(r.EN), Emner: [] }; per.set(ep, s); }
        const id = `${tekst(r.Termin)}|${tekst(r.EmneId)}`;
        if (!s.Emner.includes(id)) s.Emner.push(id);
    }
    return [...per.values()];
}

function standardLesere() {
    return {
        emne: async () => (await require('./emner-storage').hentAlleEmnerCachet()).map(emnePost),
        person: async () => (await require('./hr-storage').hentAnsatte()).map(personPost),
        enhet: async () => (await require('./hr-storage').hentEnheter()).map(enhetPost),
        student: async () => studentPoster(await require('./emner-storage').hentAlleStudenter()),
        land: async () => (await require('./land-storage').hentAlle()).map(l => ({ Kode: tekst(l.Kode), Navn: tekst(l.Navn) }))
    };
}

// ── Spørring ────────────────────────────────────────────────────────────

function sorter(poster, def) {
    const felt = def.sortering || [];
    return poster.slice().sort((a, b) => {
        for (const s of felt) {
            // Samme sammenligning som filteret, så 26V kommer før 26H her også.
            const c = uttrykk.sammenlign(tekst(a[s]), tekst(b[s]));
            if (c) return c;
        }
        return 0;
    });
}

/**
 * Det seeren får se av posten: bare feltene med en klasse typen gir seeren —
 * ingen felt når typen ikke vises for seeren. `admin` ser alt (bare
 * demonstratoren).
 */
function synligPost(post, def, seer) {
    if (!post) return null;
    if (seer === 'admin') return post;
    const klasser = def.tilgang?.[seer] || [];
    const ut = {};
    for (const x of def.felt) if (klasser.includes(x.klasse)) ut[x.feltnavn] = post[x.feltnavn];
    return ut;
}

/**
 * Finn postene av `type` som passer `filter`.
 *
 *   { type, filter, mal?, bruker?, felt?: { ref: { verdi, type? } },
 *     seer = 'innlogget' | 'anonym' | 'admin', maks = 50 }
 *
 * Svarer { antall, poster: [{ verdi, visning, felt }], feil: [] }. En feil i
 * uttrykket gir `feil` og ingen poster — aldri en stille tom liste.
 */
async function finn(opts, { katalog = somKatalog(), lesere = standardLesere() } = {}) {
    const { type, filter = '', mal, bruker = '', felt = {}, seer = 'innlogget' } = opts || {};
    const maks = Math.max(1, Math.min(Number(opts?.maks) || 50, 500));
    const def = katalog.typer[type];
    if (!def) return { antall: 0, poster: [], feil: [`Ukjent type ${type}`] };
    if (seer !== 'admin' && !SEERE.includes(seer)) return { antall: 0, poster: [], feil: [`Ukjent seer ${seer}`] };
    if (seer !== 'admin' && !(def.tilgang?.[seer] || []).length) {
        return { antall: 0, poster: [], feil: [], tilgang: `Typen ${type} vises ikke for ${seer === 'anonym' ? 'et åpent skjema' : 'en innlogget'}.` };
    }

    let tre;
    try { tre = uttrykk.parse(filter); } catch (e) { return { antall: 0, poster: [], feil: [e.message] }; }
    const felttyper = {};
    for (const [ref, v] of Object.entries(felt || {})) felttyper[ref] = v?.type || null;
    const feil = [...uttrykk.valider(tre, type, katalog, { felttyper }), ...malFeil(mal, type, katalog).map(e => `Malen: ${e}`)];
    if (feil.length) return { antall: 0, poster: [], feil };

    const visMal = mal || def.standardvisning;
    const typer = uttrykk.brukteTyper(tre, type, katalog, { felttyper, stier: uttrykk.malStier(visMal) });
    const data = {};
    await Promise.all(typer.map(async (t) => {
        const poster = lesere[t] ? await lesere[t]() : [];
        const kart = new Map();
        for (const p of poster) kart.set(tekst(p[katalog.typer[t].nokkel]).toLowerCase(), p);
        data[t] = { poster, kart };
    }));
    const kontekst = {
        katalog,
        oppslag: (t, n) => data[t]?.kart.get(tekst(n).toLowerCase()) || null,
        bruker: tekst(bruker).trim(),
        felt
    };

    // Filteret er skrevet av den som lager skjemaet og kjøres på serveren, så
    // det ser hele posten. Det som VISES, går gjennom tilgangen, også når
    // malen følger en kobling til en annen type.
    const synlig = (t, p) => synligPost(p, katalog.typer[t], seer);
    const visKontekst = { ...kontekst, oppslag: (t, n) => synlig(t, kontekst.oppslag(t, n)) };

    const treff = data[type].poster.filter(p => uttrykk.evaluer(tre, p, type, kontekst));
    const poster = sorter(treff, def).slice(0, maks).map(p => ({
        verdi: p[def.nokkel],
        visning: uttrykk.fyllMal(visMal, synlig(type, p), type, visKontekst),
        felt: synlig(type, p)
    }));
    return { antall: treff.length, poster, feil: [] };
}

module.exports = {
    KATALOG, KLASSER, SEERE, somKatalog, sjekkKatalog, malFeil, finn,
    emnePost, personPost, enhetPost, studentPoster, synligPost, standardLesere
};
