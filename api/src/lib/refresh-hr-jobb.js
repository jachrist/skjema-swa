/**
 * HR-kopien som JOBB: timer og «Kjør nå» skriver samme statusrad.
 *
 * Henter ansatte og enheter fra FHSMasterdata (`hr-fra-masterdata.js`) og
 * erstatter Skjemas kopi (`hr-storage.js`). Samme form som
 * `refresh-fs-jobb.js`.
 *
 * **Uten `MASTERDATA_ACCOUNT_NAME` gjør jobben ingenting**, med status
 * «ikke-aktivert». HR har ingen annen kilde, og i et miljø der FHSMasterdata
 * ikke finnes ennå (prod, 04.12.2026), skal jobben ikke bli rød hver natt.
 * Statusraden sier det, så «ikke aktivert» ikke ser ut som «aldri kjørt».
 */
const PK = 'Meta';
const RK = 'Jobb-Refresh-HR';

/** Er HR-kopien slått på? Samme app setting som FS fra FHSMasterdata leser. */
function aktivert(env = process.env) {
    return !!String(env.MASTERDATA_ACCOUNT_NAME || '').trim();
}

/** Kjør kopien og bokfør utfallet. Kaster aldri. */
async function kjorRefreshHr({ kilde, log = () => {}, env = process.env, hent, skriv } = {}) {
    const { tabellKlient } = require('./storage');
    const hendelser = require('./hendelser-storage');
    const settStatus = async (felter) => {
        try {
            await tabellKlient('CacheMetadata').upsertEntity({ partitionKey: PK, rowKey: RK, ...felter }, 'Merge');
        } catch (_) { /* statusraden er ikke kritisk */ }
    };

    const startet = new Date().toISOString();
    if (!aktivert(env)) {
        await settStatus({ Status: 'ikke-aktivert', Startet: startet, Ferdig: startet, Kilde: kilde,
            SistFeil: '', Melding: 'MASTERDATA_ACCOUNT_NAME er ikke satt: HR hentes bare fra FHSMasterdata' });
        log('refresh-hr: ikke aktivert (MASTERDATA_ACCOUNT_NAME mangler)');
        return { status: 'ikke-aktivert' };
    }

    await settStatus({ Status: 'kjører', Startet: startet, Kilde: kilde, SistFeil: '' });
    try {
        const data = await (hent || require('./hr-fra-masterdata').hent)({ log });
        const res = await (skriv || require('./hr-storage').erstattAlt)(data, startet);
        const ferdig = new Date().toISOString();
        const sammendrag = {
            ansatte: data.ansatte.length, enheter: data.enheter.length, utenEpost: data.utenEpost,
            importert: data.importert, alderTimer: data.alderTimer,
            slettet: (res.ansatte?.slettet || 0) + (res.enheter?.slettet || 0),
            testdomene: data.testdomene || ''
        };
        await settStatus({
            Status: 'ok', Ferdig: ferdig, SistFeil: '',
            Melding: data.testdomene ? `E-postene er skrevet om til @${data.testdomene} (HR_TESTDOMENE, bare dev)` : '',
            Ansatte: sammendrag.ansatte, Enheter: sammendrag.enheter,
            // Når HR-leveransen ble importert i FHSMasterdata, og hvor gammel
            // den var. Alderen stopper ikke jobben (se hr-fra-masterdata.js),
            // men den skal synes.
            HrImportert: String(data.importert || ''), HrAlderTimer: data.alderTimer ?? -1
        });
        hendelser.logg({
            Type: 'refresh-hr.oppdatert', Aktor: kilde, ObjektType: 'hr', ObjektId: 'HR',
            Melding: `Oppdaterte HR-data fra FHSMasterdata: ${sammendrag.ansatte} ansatte, ${sammendrag.enheter} enheter`
                + (data.alderTimer !== null ? ` (leveransen er ${data.alderTimer} timer gammel)` : '')
                + (data.testdomene ? `. E-postene er skrevet om til @${data.testdomene} (HR_TESTDOMENE)` : ''),
            Detaljer: sammendrag
        });
        return { status: 'ok', ...sammendrag };
    } catch (e) {
        const melding = String(e.message || e).slice(0, 500);
        log(`refresh-hr FEIL: ${melding}`);
        await settStatus({ Status: 'feil', Ferdig: new Date().toISOString(), SistFeil: melding });
        hendelser.logg({
            Type: 'refresh-hr.feil', Aktor: kilde, ObjektType: 'hr', ObjektId: 'HR',
            Melding: `HR-kopien feilet: ${melding}`
        });
        return { status: 'feil', melding };
    }
}

module.exports = { kjorRefreshHr, aktivert, PK, RK };
