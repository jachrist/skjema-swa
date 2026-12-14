/**
 * Tabellen `Land`: landlista fra SSB (`ssb-land.js`), skrevet av land-jobben.
 *
 *   PartitionKey = 'land'
 *   RowKey       = alfa-2-koden (NO, SE, …)
 *   Navn         = norsk navn
 *   G            = generasjonen: jobbens starttid
 *
 * Erstatningen skjer med generasjon, som i `hr-storage.js`: de nye radene
 * skrives først, og først deretter slettes de som ikke ble skrevet i denne
 * kjøringen. Feiler jobben midt i, står den gamle lista fortsatt — aldri en
 * tom.
 *
 * Tabellen er ikke med i backupen: den bygges opp igjen fra SSB med ett
 * trykk på «Kjør nå».
 */
// Via modulobjektet, ikke destrukturert: da kan testene bytte ut lagringen.
const storage = require('./storage');

const TABELL = 'Land';
const PK = 'land';

const LESE_CACHE_MS = 10 * 60 * 1000;
let cache = null;
function tomCache() { cache = null; }

async function erstattAlt(land, g) {
    const t = await storage.sikreTabell(TABELL);
    const entiteter = land.map(l => ({ partitionKey: PK, rowKey: l.Kode, Navn: l.Navn, G: g }));
    for (let i = 0; i < entiteter.length; i += 100) {
        await t.submitTransaction(entiteter.slice(i, i + 100).map(e => ['upsert', e, 'Replace']));
    }
    const gamle = [];
    for await (const r of t.listEntities({ queryOptions: { filter: storage.odata`PartitionKey eq ${PK}`, select: ['RowKey', 'G'] } })) {
        if (r.G !== g) gamle.push({ partitionKey: PK, rowKey: r.rowKey });
    }
    for (let i = 0; i < gamle.length; i += 100) {
        await t.submitTransaction(gamle.slice(i, i + 100).map(e => ['delete', e]));
    }
    tomCache();
    return { skrevet: entiteter.length, slettet: gamle.length };
}

/** Alle land, `[{ Kode, Navn }]` (cachet ti minutter). */
function hentAlle() {
    if (cache && Date.now() - cache.tid < LESE_CACHE_MS) return cache.verdi;
    const verdi = (async () => {
        const t = await storage.sikreTabell(TABELL);
        const ut = [];
        for await (const r of t.listEntities({ queryOptions: { filter: storage.odata`PartitionKey eq ${PK}` } })) {
            ut.push({ Kode: r.rowKey, Navn: r.Navn || r.rowKey });
        }
        return ut;
    })().catch(e => { cache = null; throw e; });
    cache = { tid: Date.now(), verdi };
    return verdi;
}

module.exports = { erstattAlt, hentAlle, tomCache, TABELL };
