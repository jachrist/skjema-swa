/**
 * Skjemas kopi av HR-dataene fra FHSMasterdata (steg G, 04.12.2026).
 *
 *   HrAnsatte  PK="ansatt", RK=e-post i små bokstaver
 *   HrEnheter  PK="enhet",  RK=Objid
 *
 * Kolonnene har navnene fra FHSMasterdata (`hr-fra-masterdata.js`), og `G` er
 * generasjonen som skrev raden. Skrives bare av HR-jobben, som erstatter alt:
 * nye rader først, så slettes de med en eldre generasjon. Går skrivingen galt
 * halvveis, står de gamle radene igjen — ikke et halvt tomt register.
 *
 * Ikke i backupen (`backup.js`), som `Emner`: en kopi hentes på nytt.
 */
const { sikreTabell, odata } = require('./storage');
const { trygtNokkelledd } = require('./emner-storage');

const TABELL_ANSATTE = 'HrAnsatte';
const TABELL_ENHETER = 'HrEnheter';
const PK_ANSATT = 'ansatt';
const PK_ENHET = 'enhet';

const LESE_CACHE_MS = 60 * 1000;
const cache = new Map();
function cachet(nokkel, hent) {
    const truffet = cache.get(nokkel);
    if (truffet && Date.now() - truffet.tid < LESE_CACHE_MS) return truffet.verdi;
    const verdi = hent().catch(e => { cache.delete(nokkel); throw e; });
    cache.set(nokkel, { tid: Date.now(), verdi });
    return verdi;
}
function tomCache() { cache.clear(); }

/** Nøkkelen til en ansatt: e-posten i små bokstaver, vasket for Table Storage. */
function ansattNokkel(epost) {
    return trygtNokkelledd(String(epost || '').trim().toLowerCase());
}

const tilEntitet = (pk, rk, rad, g) => ({ ...rad, partitionKey: pk, rowKey: rk, G: g });

async function erstatt(tabellNavn, pk, entiteter, g) {
    const t = await sikreTabell(tabellNavn);
    for (let i = 0; i < entiteter.length; i += 100) {
        await t.submitTransaction(entiteter.slice(i, i + 100).map(e => ['upsert', e, 'Replace']));
    }
    const gamle = [];
    for await (const r of t.listEntities({ queryOptions: { filter: odata`PartitionKey eq ${pk}`, select: ['RowKey', 'G'] } })) {
        if (r.G !== g) gamle.push({ partitionKey: pk, rowKey: r.rowKey });
    }
    for (let i = 0; i < gamle.length; i += 100) {
        await t.submitTransaction(gamle.slice(i, i + 100).map(e => ['delete', e]));
    }
    return { skrevet: entiteter.length, slettet: gamle.length };
}

/** Erstatter begge tabellene. `g` er generasjonen (jobbens starttid). */
async function erstattAlt({ ansatte, enheter }, g) {
    // Samme e-post to ganger: siste vinner, som i FS-skrivingen.
    const perEpost = new Map();
    for (const a of ansatte) perEpost.set(ansattNokkel(a.Epost), a);
    const a = await erstatt(TABELL_ANSATTE, PK_ANSATT,
        [...perEpost].map(([rk, rad]) => tilEntitet(PK_ANSATT, rk, rad, g)), g);
    const e = await erstatt(TABELL_ENHETER, PK_ENHET,
        enheter.map(rad => tilEntitet(PK_ENHET, trygtNokkelledd(rad.Objid), rad, g)), g);
    tomCache();
    return { ansatte: a, enheter: e };
}

function utenTeknisk(r) {
    const { partitionKey, rowKey, timestamp, etag, G, ...rest } = r; // eslint-disable-line no-unused-vars
    return rest;
}

async function alleI(tabellNavn, pk) {
    const t = await sikreTabell(tabellNavn);
    const ut = [];
    for await (const r of t.listEntities({ queryOptions: { filter: odata`PartitionKey eq ${pk}` } })) ut.push(utenTeknisk(r));
    return ut;
}

/** Alle ansatte (cachet ett minutt). */
function hentAnsatte() {
    return cachet('ansatte', () => alleI(TABELL_ANSATTE, PK_ANSATT));
}

/** Alle enheter (cachet ett minutt). */
function hentEnheter() {
    return cachet('enheter', () => alleI(TABELL_ENHETER, PK_ENHET));
}

/** Én ansatt på e-post, eller null. Store og små bokstaver skilles ikke. */
async function hentAnsatt(epost) {
    const rk = ansattNokkel(epost);
    if (!rk) return null;
    const t = await sikreTabell(TABELL_ANSATTE);
    try {
        return utenTeknisk(await t.getEntity(PK_ANSATT, rk));
    } catch (e) {
        if (e.statusCode === 404) return null;
        throw e;
    }
}

module.exports = {
    erstattAlt, hentAnsatte, hentEnheter, hentAnsatt, ansattNokkel, tomCache,
    TABELL_ANSATTE, TABELL_ENHETER
};
