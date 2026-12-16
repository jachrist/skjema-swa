/**
 * Opprett en utsendingsbatch — én sjekk og én skriving, for to innganger.
 *
 *   POST /api/utsending          (functions/utsending.js)  admin eller flyt-nøkkel
 *   utsendingssteget             (lib/utsending-steg.js)   et behandlingssteg med
 *                                                          `Utsending`-blokk
 *
 * Lå inline i ruta til 15.12.2026. Utsendingssteget skal treffe NØYAKTIG de
 * samme reglene — ekstern tilgang på skjematypen (når noen mottakere er
 * eksterne, se lib/utsending-mottakertype.js), datoenes rekkefølge,
 * oppslag som må finnes, maks 500 mottakere — og to kopier av dem ville
 * svart ulikt innen et kvartal.
 *
 * To funksjoner, fordi steget må kunne sjekke uten å skrive: et
 * bestillingsskjema skal avvises VED INNSENDING når utsendingen det bestiller
 * ikke lar seg gjennomføre, ikke oppdages når steget kjører.
 *
 * Modulene leses som objekter (`utsendingStorage.opprett`, ikke en
 * destrukturert kopi), så en test kan bytte dem ut.
 */
const crypto = require('crypto');
const utsendingStorage = require('./utsending-storage');
const utsendingToken = require('./utsending-token');
const skjemaStorage = require('./skjema-storage');
const prefill = require('./utsending-prefill');
const hendelser = require('./hendelser-storage');
const mottakertype = require('./utsending-mottakertype');

const MAKS_MOTTAKERE = 500;
const DATOER = [['utsendingsdato', false], ['purredato', false], ['avslutningsdato', true]];

/**
 * Sjekk en bestilling uten å skrive noe.
 *
 * @returns {{ feil: null | { melding, avviste? }, data: object|null }}
 *   `data` er den normaliserte bestillingen `opprettBatch` tar.
 */
async function validerBestilling(body) {
    const nei = (melding, ekstra = {}) => ({ feil: { melding, ...ekstra }, data: null });

    const skjematypeId = String(body?.skjematypeId || '').trim();
    const batchId = String(body?.batchId || '').trim() || `batch-${Date.now()}-${crypto.randomBytes(3).toString('hex')}`;
    const senderSkjemaId = String(body?.senderSkjemaId || '').trim();
    const kanalHint = String(body?.kanalHint || 'epost').trim();
    const purretekst = String(body?.purretekst || '').trim();
    const mottakere = Array.isArray(body?.mottakere) ? body.mottakere : [];

    if (!skjematypeId) return nei('Mangler skjematypeId');

    // Ekstern tilgang sjekkes nederst, når mottakerne er klassifisert: den
    // trengs bare når noen av dem svarer uten innlogging.
    const st = await skjemaStorage.hentSkjematype(skjematypeId);
    if (!st?.JSON) return nei('Fant ikke skjematypen');

    if (mottakere.length === 0) return nei('Mangler mottakere');
    if (mottakere.length > MAKS_MOTTAKERE) return nei(`Maks ${MAKS_MOTTAKERE} mottakere per batch`);

    // Datoene styrer når lenka går ut, når det purres og når den
    // stenges. En skrivefeil her ville ellers blitt lagret som «ingen
    // dato», og batchen ville oppført seg som om planen aldri fantes.
    const datoer = {};
    for (const [navn, slutten] of DATOER) {
        const normalisert = utsendingStorage.normaliserDato(body?.[navn], { slutten });
        if (normalisert === null) {
            return nei(`${navn} "${body[navn]}" er ikke en gyldig dato. Bruk "2026-09-01" eller full ISO-tid.`);
        }
        datoer[navn] = normalisert;
    }
    const { utsendingsdato: u, purredato: p, avslutningsdato: a } = datoer;
    if (a && u && a < u) return nei('avslutningsdato er før utsendingsdato — lenka ville vært stengt før den ble sendt');
    if (a && p && a < p) return nei('avslutningsdato er før purredato — purringen ville aldri gått ut');
    if (p && u && p < u) return nei('purredato er før utsendingsdato — det ville blitt purret før lenka gikk ut');

    // Oppslags-referanser (f.eks. { emnebeskrivelse: "26H|CBU1503-1" })
    // valideres FØR noe skrives. En skrivefeil i emnekoden skal stoppe
    // utsendingen her, ikke gi et tomt felt hos alle mottakerne.
    const oppslagsCache = new Map();
    for (const rå of mottakere) {
        if (!rå?.prefilled || typeof rå.prefilled !== 'object') continue;
        const feil = await prefill.validerOppslag(rå.prefilled, oppslagsCache);
        if (feil.length > 0) {
            return nei(`Ugyldig prefilled-oppslag for ${rå.mottaker || '(uten mottaker)'}: ${feil.join('; ')}`);
        }
    }

    // En mottaker uten brukbart `mottaker`-felt ble tidligere hoppet
    // stille over, og kalleren fikk 200 med tom lenke-liste. Den
    // vanligste årsaken er at lista er pakket i en ekstra array —
    // lett å få til i Power Automate, og umulig å se på svaret.
    const avviste = [];
    for (const [i, rå] of mottakere.entries()) {
        if (Array.isArray(rå)) {
            avviste.push(`mottakere[${i}] er en liste, ikke et objekt — er mottakerlista pakket i en ekstra array?`);
        } else if (!rå || typeof rå !== 'object') {
            avviste.push(`mottakere[${i}] er ${rå === null ? 'null' : typeof rå}, forventet objekt med { mottaker }`);
        } else if (!String(rå.mottaker || '').trim()) {
            avviste.push(`mottakere[${i}] mangler feltet "mottaker"`);
        }
    }
    if (avviste.length > 0) {
        return nei(`Ingen lenker opprettet — ${avviste.length} av ${mottakere.length} mottakere er ugyldige`,
            { avviste: avviste.slice(0, 20) });
    }

    // Hvem logger inn, og hvem svarer via lenka alene? (16.12.2026, se
    // lib/utsending-mottakertype.js.) Ekstern tilgang på skjematypen trengs
    // bare for de siste: lenka gir dem tilgang uten innlogging, og det er
    // et valg eieren av skjematypen skal ha tatt bevisst. En innlogget
    // mottaker må logge inn som seg selv for å svare.
    const klasser = await mottakertype.klassifiser(mottakere.map(m => m.mottaker));
    const merket = mottakere.map(m => ({
        ...m, innlogging: klasser.get(String(m.mottaker).trim().toLowerCase()) === true
    }));
    const eksterne = merket.filter(m => !m.innlogging);
    if (eksterne.length > 0) {
        const eksternOk = utsendingStorage.sjekkEksternUtsending(st.JSON);
        if (!eksternOk.ok) {
            const eksempler = eksterne.slice(0, 5).map(m => String(m.mottaker).trim().toLowerCase());
            return nei(`${eksternOk.melding} ${eksterne.length} av ${mottakere.length} mottakere finnes `
                + `verken blant de ansatte (HR) eller studentene (FS), og ville svart uten innlogging: `
                + `${eksempler.join(', ')}${eksterne.length > eksempler.length ? ' …' : ''}`);
        }
    }

    return {
        feil: null,
        data: { skjematypeId, batchId, senderSkjemaId, kanalHint, purretekst, mottakere: merket, datoer }
    };
}

/**
 * Skriv en bestilling `validerBestilling` har godkjent.
 *
 * @param {object} data        `data` fra validerBestilling
 * @param {string} opprettetAv UPN, 'flyt' eller 'steg:<skjematype>/<skjema>/<steg>'
 * @param {string} basisUrl    for lenkene i svaret
 */
async function opprettBatch(data, { opprettetAv, basisUrl }) {
    const { skjematypeId, batchId, senderSkjemaId, kanalHint, purretekst, mottakere, datoer } = data;
    const lenker = [];
    for (const rå of mottakere) {
        const mottaker = String(rå?.mottaker || '').trim().toLowerCase();
        if (!mottaker) continue;
        const prefilled = rå?.prefilled && typeof rå.prefilled === 'object' ? rå.prefilled : null;
        const jti = crypto.randomBytes(8).toString('hex');
        const token = utsendingToken.utsted({ batchId, mottaker, skjematypeId, jti });
        await utsendingStorage.opprett({
            batchId, mottaker, skjematypeId, jti, prefilled,
            kanalHint, senderSkjemaId, opprettetAv, purretekst,
            innlogging: rå.innlogging === true,
            ...datoer
        });
        lenker.push({
            mottaker,
            innlogging: rå.innlogging === true,
            url: `${basisUrl}/index.html?utsending=${encodeURIComponent(token)}`,
            utloper: utsendingToken.valider(token).utloper
        });
    }

    hendelser.logg({
        Type: 'utsending.opprett', Aktor: opprettetAv,
        ObjektType: 'utsending', ObjektId: batchId,
        Melding: `Opprettet ${lenker.length} utsendings-lenker for skjematype ${skjematypeId}`,
        Detaljer: { batchId, skjematypeId, antall: lenker.length, kanalHint, senderSkjemaId,
            innlogget: lenker.filter(l => l.innlogging).length }
    });

    // sendesAvAppen sier hvem som har ansvaret for å få lenka ut.
    // Er utsendingsdato satt, gjør cron-jobben det — da skal ikke
    // kalleren sende i tillegg, ellers får mottakeren to e-poster.
    return {
        batchId, lenker,
        sendesAvAppen: !!datoer.utsendingsdato,
        planlagt: {
            utsendingsdato: datoer.utsendingsdato || null,
            purredato: datoer.purredato || null,
            avslutningsdato: datoer.avslutningsdato || null
        }
    };
}

module.exports = { validerBestilling, opprettBatch, MAKS_MOTTAKERE };
