/**
 * Felttypen «Innsenderdata»: opplysninger om den som fyller ut, hentet fra
 * masterdata og LÅST (ønsket 07.12.2026).
 *
 * Eksempler: avdelingen, enheten, tjenestestedet eller lederen til en ansatt,
 * og emnene en student tar. Verdiene står i skjemaet som svar, så de kan
 * brukes i rapporter, uttrekk og visningen for behandlerne. Ser innsenderen
 * at noe er feil, skal det rettes i kilden (HR eller studieadministrasjonen),
 * ikke i skjemaet — derfor kan feltet ikke endres.
 *
 * ## Slik virker det
 *
 * - `fyllInnsenderdata` setter `felt.Innsenderdata = { Verdier, Kilde,
 *   Melding }` når skjematypen hentes for utfylling, så innsenderen ser
 *   verdiene før hen sender.
 * - `frysInnsenderdata` slår opp PÅ NYTT ved lagring og skriver svaret.
 *   Det klienten sendte, brukes aldri: verdien er låst fordi serveren setter
 *   den, ikke fordi feltet er grått.
 * - Uten innlogget bruker (åpent skjema, utsendingslenke, ekstern) er det
 *   ingen å slå opp. Feltet blir tomt, med en melding — aldri noen annens.
 *
 * `OPPLYSNINGER` er katalogen. Editoren har en tvilling
 * (`frontend/js/innsenderdata.js`), og `api/test/innsenderdata.test.js`
 * krever at de er like.
 */
const { LEDERE } = require('./hr-fra-masterdata');

const HR = 'HR';
const FS = 'FS';
const MELDING_HR = 'Hentet fra HR. Er noe feil, meld fra til HR, så det rettes der.';
const MELDING_FS = 'Hentet fra FS. Er noe feil, meld fra til studieadministrasjonen, så det rettes der.';

const tekst = v => String(v ?? '').trim();

/** Lederens navn og e-post, slik det står i skjemaet. */
function leder(a, l) {
    const navn = tekst(a[`${l}Navn`]);
    const epost = tekst(a[`${l}Epost`]);
    if (navn && epost) return [`${navn} (${epost})`];
    return navn || epost ? [navn || epost] : [];
}

/**
 * Katalogen: id → { navn, kilde, hent(upn, avh) → string[] }.
 * Rekkefølgen er den editoren viser.
 */
const OPPLYSNINGER = {
    Avdeling: { navn: 'Avdeling', kilde: HR, hent: async (upn, a) => {
        const ans = await a.ansatt(upn);
        return ans && tekst(ans.AvdelingNavn) ? [tekst(ans.AvdelingNavn)] : [];
    } },
    Enhet: { navn: 'Enhet', kilde: HR, hent: async (upn, a) => {
        const ans = await a.ansatt(upn);
        const id = tekst(ans?.EnhetObjid);
        if (!id) return [];
        const enhet = (await a.enheter()).find(e => tekst(e.Objid) === id);
        return enhet && tekst(enhet.Navn) ? [tekst(enhet.Navn)] : [];
    } },
    Tjenestested: { navn: 'Tjenestested', kilde: HR, hent: async (upn, a) => {
        const ans = await a.ansatt(upn);
        return ans && tekst(ans.Tjenestested) ? [tekst(ans.Tjenestested)] : [];
    } },
    ...Object.fromEntries(LEDERE.map(l => [l, {
        navn: { LinjeLeder: 'Nærmeste leder (linjeleder)', AutoriserendeLeder: 'Autoriserende leder',
            AvdSeksjonsLeder: 'Avdelings- eller seksjonsleder', SikkerhetsLeder: 'Sikkerhetsleder' }[l],
        kilde: HR,
        hent: async (upn, a) => { const ans = await a.ansatt(upn); return ans ? leder(ans, l) : []; }
    }])),
    Emner: { navn: 'Emnene studenten tar', kilde: FS, hent: async (upn, a) =>
        (await a.emner(upn)).map(e => tekst(e.Tekst)).filter(Boolean) }
};

/** Oppslagene, byttbare i testene. Ett oppslag av den ansatte per skjema. */
function lagAvh() {
    const hr = () => require('./hr-storage');
    const minne = new Map();
    return {
        ansatt: (upn) => {
            if (!minne.has(upn)) minne.set(upn, hr().hentAnsatt(upn));
            return minne.get(upn);
        },
        enheter: () => hr().hentEnheter(),
        emner: (upn) => require('./oppslag').hentDropdownVerdier('Emner', 'Student', '=', upn)
    };
}

/** Alle felt av typen i en definisjon: [{ seksjon, felt }]. */
function innsenderfelter(def) {
    const ut = [];
    for (const s of (def?.Seksjoner || [])) {
        for (const f of (s.Felter || [])) if (f?.Type === 'Innsenderdata') ut.push({ seksjon: s, felt: f });
    }
    return ut;
}

/**
 * Verdiene for én opplysning om én person. Kaster aldri: et feilet oppslag
 * gir tomme verdier og en melding som sier det, ikke et skjema som ikke åpner.
 *
 * @returns {Promise<{ Verdier: string[], Kilde: string, Melding: string }>}
 */
async function hent(opplysning, upn, avh = lagAvh()) {
    const o = OPPLYSNINGER[opplysning];
    if (!o) return { Verdier: [], Kilde: '', Melding: `Ukjent opplysning «${opplysning}»` };
    const melding = o.kilde === HR ? MELDING_HR : MELDING_FS;
    const person = tekst(upn).toLowerCase();
    if (!person) return { Verdier: [], Kilde: o.kilde, Melding: 'Fylles ut for innloggede brukere.' };
    try {
        const verdier = await o.hent(person, avh);
        return verdier.length
            ? { Verdier: verdier, Kilde: o.kilde, Melding: melding }
            : { Verdier: [], Kilde: o.kilde, Melding: `Fant ingen opplysning om deg i ${o.kilde}. ${melding.replace(/^Hentet fra \w+\. /, '')}` };
    } catch (e) {
        return { Verdier: [], Kilde: o.kilde, Melding: `Kunne ikke hente fra ${o.kilde} nå: ${e.message}` };
    }
}

/** Fyller `felt.Innsenderdata` i en kopi av definisjonen, for utfylling. */
async function fyllInnsenderdata(def, upn, avh = lagAvh()) {
    const felter = innsenderfelter(def);
    if (felter.length === 0) return def;
    const kopi = JSON.parse(JSON.stringify(def));
    for (const { felt } of innsenderfelter(kopi)) felt.Innsenderdata = await hent(felt.Opplysning, upn, avh);
    return kopi;
}

/**
 * Skriver de låste svarene i skjemaet ved lagring. Klientens verdi
 * overskrives alltid; feltet legges til hvis klienten utelot det.
 *
 * @param {object} skjema     det som lagres (endres in-place)
 * @param {object} def        skjematypens definisjon
 * @param {string|null} upn   innloggede innsender, eller null for eksterne
 * @returns {Promise<{ felt: string, opplysning: string, antall: number, melding: string }[]>}
 */
async function frysInnsenderdata(skjema, def, upn, avh = lagAvh()) {
    const ut = [];
    for (const { seksjon, felt } of innsenderfelter(def)) {
        const r = await hent(felt.Opplysning, upn, avh);
        const sekNr = Number(seksjon.Seksjon_nummer);
        const nr = String(felt.Nummer).padStart(2, '0');
        if (!Array.isArray(skjema.Seksjoner)) skjema.Seksjoner = [];
        let s = skjema.Seksjoner.find(x => Number(x.Seksjon_nummer ?? x.Nummer) === sekNr);
        if (!s) { s = { Seksjon_nummer: sekNr, Felter: [] }; skjema.Seksjoner.push(s); }
        if (!Array.isArray(s.Felter)) s.Felter = [];
        let f = s.Felter.find(x => String(x.Nummer).padStart(2, '0') === nr);
        if (!f) { f = { Id: felt.Id, Nummer: felt.Nummer, Type: felt.Type }; s.Felter.push(f); }
        f.Svar = r.Verdier;
        ut.push({ felt: `${sekNr}-${nr}`, opplysning: String(felt.Opplysning || ''), antall: r.Verdier.length, melding: r.Melding });
    }
    return ut;
}

module.exports = { OPPLYSNINGER, hent, fyllInnsenderdata, frysInnsenderdata, innsenderfelter, MELDING_HR, MELDING_FS };
