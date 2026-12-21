/**
 * Storage-modul for Skjemadefinisjoner-tabellen.
 *
 * Tabellstruktur (samme som referanse-appen):
 *   Skjemadefinisjoner
 *     PartitionKey = "Def"
 *     RowKey       = <Skjematype_id>
 *     Egenskaper: Tittel, Oppdatert, JSON (hele definisjonen som string)
 *
 * Returnerer alltid struktur { id, navn, JSON: <parset objekt> } for kompatibilitet
 * med filtrerTyperPåTilgang og tilhørende logikk.
 */
const { tabellKlient, sikreTabell } = require('./storage');
const { delJson, samleJson } = require('./json-deler');

const TABELL = 'Skjemadefinisjoner';
const PK = 'Def';

// JSON-en deles over `JSON`, `JSON2` … — se lib/json-deler.js. 8 deler gir
// 240 000 tegn, mer enn nok for enhver realistisk skjematype.
const MAKS_CHUNKS = 8;

function entityTilSkjema(entity) {
    if (!entity) return null;
    let data = null;
    const streng = samleJson(entity, MAKS_CHUNKS);
    if (streng) {
        try { data = JSON.parse(streng); }
        catch (_) { data = null; }
    }
    if (data && !data.Fase) data.Fase = 'Produksjon';
    return data;
}

async function hentAlleSkjematyper() {
    // Sørg for at tabellen finnes (idempotent, cachet per prosess)
    const tabell = await sikreTabell(TABELL);

    const typer = [];
    for await (const entity of tabell.listEntities()) {
        const data = entityTilSkjema(entity);
        typer.push({
            id: entity.rowKey,
            navn: entity.Tittel || data?.Skjema_navn || '',
            JSON: data,
            // Radens tidsstempel: når skjematypen sist ble lagret. Brukt av
            // lib/ubrukt-varsel.js, så en skjematype noen jobber med ikke
            // får varsel om at den er ubrukt.
            endret: entity.timestamp || ''
        });
    }
    return typer;
}

async function hentSkjematype(skjematypeId) {
    const tabell = tabellKlient(TABELL);
    try {
        const entity = await tabell.getEntity(PK, String(skjematypeId));
        const data = entityTilSkjema(entity);
        return data ? { id: entity.rowKey, navn: entity.Tittel || data.Skjema_navn || '', JSON: data } : null;
    } catch (e) {
        if (e.statusCode === 404) return null;
        throw e;
    }
}

async function lagreSkjematype(skjemaData) {
    const tabell = await sikreTabell(TABELL);

    const skjematypeId = String(skjemaData.Skjematype_id || '');
    if (!skjematypeId) throw new Error('Skjematype_id mangler');

    const jsonStreng = JSON.stringify(skjemaData);
    let deler;
    try { deler = delJson(jsonStreng, MAKS_CHUNKS, 'Skjematypen'); }
    catch (e) {
        throw new Error(`${e.message}. Reduser Skjemaforklaring, felttekster eller antall behandlingssteg.`);
    }

    const entity = {
        partitionKey: PK,
        rowKey: skjematypeId,
        Tittel: skjemaData.Skjema_navn || '',
        Oppdatert: new Date().toISOString(),
        ...deler
    };
    await tabell.upsertEntity(entity, 'Replace');
}

async function slettSkjematype(skjematypeId) {
    const tabell = tabellKlient(TABELL);
    try {
        await tabell.deleteEntity(PK, String(skjematypeId));
        return true;
    } catch (e) {
        if (e.statusCode === 404) return false;
        throw e;
    }
}

module.exports = {
    hentAlleSkjematyper,
    hentSkjematype,
    lagreSkjematype,
    slettSkjematype
};
