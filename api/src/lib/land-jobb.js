/**
 * Landlista som JOBB: timer og «Kjør nå» skriver samme statusrad.
 *
 * Henter lista fra SSB (`ssb-land.js`) og erstatter tabellen `Land`
 * (`land-storage.js`). Samme form som `refresh-hr-jobb.js`.
 */
const PK = 'Meta';
const RK = 'Jobb-Land';

/** Kjør oppdateringen og bokfør utfallet. Kaster aldri. */
async function kjorLandOppdatering({ kilde, log = () => {}, hent, skriv } = {}) {
    const { tabellKlient } = require('./storage');
    const hendelser = require('./hendelser-storage');
    const settStatus = async (felter) => {
        try {
            await tabellKlient('CacheMetadata').upsertEntity({ partitionKey: PK, rowKey: RK, ...felter }, 'Merge');
        } catch (_) { /* statusraden er ikke kritisk */ }
    };

    const startet = new Date().toISOString();
    await settStatus({ Status: 'kjører', Startet: startet, Kilde: kilde, SistFeil: '' });
    try {
        const land = await (hent || require('./ssb-land').hentLand)({ log });
        const res = await (skriv || require('./land-storage').erstattAlt)(land, startet);
        const ferdig = new Date().toISOString();
        await settStatus({
            Status: 'ok', SistOppdatert: ferdig, Ferdig: ferdig, SistFeil: '', Melding: '',
            AntallRader: res.skrevet, AntallSlettet: res.slettet
        });
        hendelser.logg({
            Type: 'land.oppdatert', Aktor: kilde, ObjektType: 'land', ObjektId: 'SSB',
            Melding: `Oppdaterte landlista fra SSB: ${res.skrevet} land, ${res.slettet} fjernet`,
            Detaljer: res
        });
        log(`land: ${res.skrevet} land, ${res.slettet} fjernet`);
        return { status: 'ok', ...res };
    } catch (e) {
        const melding = String(e.message || e).slice(0, 500);
        log(`land FEIL: ${melding}`);
        await settStatus({ Status: 'feil', Ferdig: new Date().toISOString(), SistFeil: melding });
        hendelser.logg({
            Type: 'land.feil', Aktor: kilde, ObjektType: 'land', ObjektId: 'SSB',
            Melding: `Landlista ble ikke oppdatert: ${melding}`
        });
        return { status: 'feil', melding };
    }
}

module.exports = { kjorLandOppdatering, PK, RK };
