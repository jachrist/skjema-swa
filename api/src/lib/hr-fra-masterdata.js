/**
 * HR-dataene fra FHSMasterdata: ansatte og enheter (steg G, 04.12.2026).
 *
 * Skjema henter aldri HR selv. FHSMasterdata importerer HR-filene, og Skjema
 * kopierer det det trenger inn i sine egne tabeller (`hr-storage.js`), slik
 * FS-dataene gjøres i `fs-fra-masterdata.js`.
 *
 * ## Bare det Skjema bruker
 *
 * Besluttet 04.12.2026: innloggede ser navn og e-post i et nedtrekk, ingen
 * anonyme. Avdelingen og treet trengs til filtrene, og lederens e-post til
 * «innsenders leder» som behandler. Avdeling, enhet, tjenestested og lederne
 * vises også i felttypen Innsenderdata (07.12.2026, `innsenderdata.js`).
 * Grad, stilling, ansattnummer og PersonId
 * leses ikke: det som ikke kopieres, kan ikke lekke herfra.
 *
 * ## Kontrakten
 *
 * `KOLONNER` er `SKJEMA_LESER.Ansatte` og `.Enheter` i FHSMasterdata sin
 * `api/src/lib/skjema-kontrakt.js`. `api/test/hr-fra-masterdata.test.js`
 * krever at koden her bare leser dem, og radene lagres med de SAMME navnene,
 * så punktnotasjonen (`{2-01}.AvdelingNavn`) kan bruke navnene i
 * datakatalogen der.
 *
 * ## Når det ikke er trygt
 *
 * Har FHSMasterdata ingen vellykket HR-import, eller ingen ansatte, kastes det
 * FØR noe skrives, og Skjema beholder det det har. Alderen sjekkes ikke, ulikt
 * FS: HR leverer når HR leverer (ikke nødvendigvis hver dag), og en kopi av
 * siste leveranse er det beste som finnes. Alderen står i resultatet.
 */
const { lagLeser } = require('./fs-fra-masterdata');

/** Tabellene og kolonnene som leses. Samme som SKJEMA_LESER i FHSMasterdata. */
const LEDERE = ['LinjeLeder', 'AutoriserendeLeder', 'AvdSeksjonsLeder', 'SikkerhetsLeder'];
const KOLONNER = {
    Ansatte: ['Epost', 'Fornavn', 'Etternavn', 'Navn', 'AvdelingObjid', 'AvdelingNavn', 'EnhetObjid', 'Tjenestested',
        ...LEDERE.flatMap(l => [`${l}Epost`, `${l}Navn`])],
    Enheter: ['Objid', 'Navn', 'KortBetegnelse', 'Nivaa', 'OverordnedeOrgLedd'],
    Importstatus: ['Start', 'Slutt', 'Status']
};

/** HR-importen i FHSMasterdata bokfører under denne kilden. */
const IMPORTKILDE = 'hr';
const PARTISJON_ANSATTE = 'ansatt';
const PARTISJON_ENHETER = 'enhet';

const tekst = v => (v === null || v === undefined ? '' : String(v));

/**
 * Testdomenet i dev (07.12.2026): `HR_TESTDOMENE=jccodevel.onmicrosoft.com`
 * bytter domenet i e-posten til de ansatte og lederne deres, så testbrukere
 * i dev-tenanten kan logge inn som en ansatt og se oppslagene virke.
 *
 * **Bare i dev.** Står den i et annet miljø, kaster `hent` før noe skrives:
 * en kopi der alle e-postene peker på feil tenant, er verre enn ingen kopi,
 * og jobben skal bli rød, ikke stille gjøre det.
 */
const TESTDOMENE_MILJO = 'dev';

function testdomene(env = process.env, miljo = require('./plattform').miljonavn()) {
    const d = String(env.HR_TESTDOMENE || '').trim().toLowerCase().replace(/^@/, '');
    if (!d) return null;
    if (miljo !== TESTDOMENE_MILJO) {
        throw new Error(`HR_TESTDOMENE er satt i «${miljo || '(ukjent)'}», men er bare lov i ${TESTDOMENE_MILJO}. Ingenting er kopiert.`);
    }
    if (!/^[a-z0-9-]+(\.[a-z0-9-]+)+$/.test(d)) throw new Error(`HR_TESTDOMENE «${d}» er ikke et domene`);
    return d;
}

/** Bytter domenet i en e-post. Tom inn gir tom ut. */
function medDomene(epost, domene) {
    const e = String(epost || '');
    if (!e || !domene) return e;
    const i = e.lastIndexOf('@');
    return `${i < 0 ? e : e.slice(0, i)}@${domene}`;
}

/** Ansattraden med testdomenet i e-posten til den ansatte og lederne. */
function medTestdomene(rad, domene) {
    if (!domene) return rad;
    const ut = { ...rad, Epost: medDomene(rad.Epost, domene) };
    for (const l of LEDERE) ut[`${l}Epost`] = medDomene(rad[`${l}Epost`], domene);
    return ut;
}

/** Kolonnene i lista, og bare dem. Tom streng for det som mangler. */
function plukk(rad, kolonner) {
    const ut = {};
    for (const k of kolonner) ut[k] = tekst(rad[k]);
    return ut;
}

/**
 * Raden slik Skjema lagrer den: nøkkelen er e-posten i små bokstaver, den
 * innloggingen og rollene sammenligner med. En ansatt uten e-post kan ikke
 * logge inn eller velges, og tas ikke med.
 */
function ansattRad(r) {
    const epost = tekst(r.Epost).trim().toLowerCase();
    if (!epost) return null;
    const ut = plukk(r, KOLONNER.Ansatte);
    ut.Epost = epost;
    for (const l of LEDERE) ut[`${l}Epost`] = ut[`${l}Epost`].trim().toLowerCase();
    return ut;
}

function enhetRad(r) {
    const objid = tekst(r.Objid).trim();
    if (!objid) return null;
    const ut = plukk(r, KOLONNER.Enheter);
    // Lista over overordnede er JSON i FHSMasterdata. Feil form gir en tom
    // liste her, så filteret «under enheten» heller bommer enn kaster.
    let over = [];
    try { const v = JSON.parse(ut.OverordnedeOrgLedd || '[]'); if (Array.isArray(v)) over = v.map(String); } catch (_) { /* tom */ }
    ut.OverordnedeOrgLedd = JSON.stringify(over);
    return ut;
}

/**
 * Henter ansatte og enheter.
 *
 * @returns {{ ansatte: object[], enheter: object[], importert: string, alderTimer: number, utenEpost: number }}
 */
async function hent({ leser = lagLeser(), naa = new Date(), log = () => {}, env = process.env, miljo } = {}) {
    // Før noe leses: et testdomene i feil miljø stopper jobben.
    const domene = testdomene(env, miljo);
    const status = await leser.status(IMPORTKILDE);
    if (!status) throw new Error('FHSMasterdata har ingen vellykket HR-import (Importstatus hr/siste-ok mangler)');
    if (status.Status !== 'ok') throw new Error(`Siste vellykkede HR-import i FHSMasterdata har status «${status.Status}»`);
    const slutt = Date.parse(status.Slutt);
    const alderTimer = Number.isFinite(slutt) ? Math.round((naa.getTime() - slutt) / 3600000) : null;
    log(`refresh-hr: kilde FHSMasterdata (${leser.konto || 'testleser'}), HR-importen der ferdig ${status.Slutt}`);

    const raaAnsatte = await leser.les('Ansatte', PARTISJON_ANSATTE);
    const raaEnheter = await leser.les('Enheter', PARTISJON_ENHETER);
    const ansatte = raaAnsatte.map(ansattRad).filter(Boolean).map(r => medTestdomene(r, domene));
    if (domene) log(`refresh-hr: HR_TESTDOMENE — e-postene til ${ansatte.length} ansatte og lederne deres er skrevet om til @${domene}`);
    const enheter = raaEnheter.map(enhetRad).filter(Boolean);
    if (ansatte.length === 0) throw new Error('FHSMasterdata har ingen ansatte med e-post. Dataene i Skjema beholdes.');
    if (enheter.length === 0) throw new Error('FHSMasterdata har ingen enheter. Dataene i Skjema beholdes.');

    // `testdomene` står alltid (null uten), så «ikke skrevet om» kan skilles
    // fra «koden er ikke deployet».
    return { ansatte, enheter, importert: status.Slutt, alderTimer, utenEpost: raaAnsatte.length - ansatte.length,
        testdomene: domene };
}

module.exports = { hent, ansattRad, enhetRad, testdomene, medTestdomene, KOLONNER, LEDERE, IMPORTKILDE };
