/**
 * Utsendinger-tabell — track hvem som fikk lenke, om de har svart, og
 * når de eventuelt sist ble purret.
 *
 * PK = BatchId (streng, satt av kaller — f.eks. sender-skjema-id)
 * RK = Mottaker (lowercase upn eller epost)
 * Egenskaper:
 *   SkjematypeId, Jti, Opprettet, KanalHint,
 *   Prefilled (JSON-streng: { "sek-felt": [verdi(er)] }),
 *   SvarSkjemaId (tom hvis ubesvart), SvarTid (ISO),
 *   SistPurret (ISO), SenderSkjemaId, OpprettetAv,
 *   Purretekst (valgfri tilleggstekst som følger med til purre-flyten),
 *   Utsendingsdato, Purredato, Avslutningsdato, Sendt (alle ISO, alle valgfrie),
 *   Innlogging (bool: mottakeren er ansatt og må logge inn for å svare —
 *               se lib/utsending-mottakertype.js; false på rader fra før)
 *
 * De tre datoene styrer livsløpet til lenka:
 *
 *   Utsendingsdato  — appen sender lenka denne dagen (cron → VARSLING_FLOW_URL)
 *                     og setter Sendt. Er den tom, har kalleren sendt selv.
 *   Purredato       — én purring på denne dagen, i stedet for den rullerende
 *                     regelen. Er den tom, purres det etter PURRE_*-tersklene.
 *   Avslutningsdato — etter denne slutter lenka å virke, og det purres ikke mer.
 *
 * Alle tre er tomme for utsendinger opprettet uten dem, og da oppfører raden
 * seg nøyaktig som før feltene fantes.
 */
const { tabellKlient, sikreTabell, odata } = require('./storage');

const TABELL = 'Utsendinger';

async function tabell() {
    const t = await sikreTabell(TABELL);
    return t;
}

function rk(mottaker) {
    return String(mottaker || '').trim().toLowerCase();
}

// Table Storage tåler 32 KiB per egenskap. Prefilled ble tidligere kuttet med
// substring() ved denne grensa — det gir ugyldig JSON, og da faller HELE
// prefillen stille bort ved utlesing (tryParseJson returnerer null). Nå feiler
// vi i stedet med en melding som sier hvem og hvor mye.
const PREFILLED_MAKS = 30000;

// Purreteksten er ment som én setning i en e-post, ikke et brødtekstfelt.
// Taket hindrer at en innlimt HTML-blokk sprenger 32 KiB-grensa per egenskap.
const PURRETEKST_MAKS = 1000;

/**
 * Tillater skjematypen masseutsending?
 *
 * En utsending går til en identifisert person med en lenke som ikke krever
 * Entra-pålogging. Det er samme tillit som ekstern innsender, og styres derfor
 * av samme flagg: `EksternTilgang` på skjematypen.
 *
 * Sjekken hører hjemme ved OPPRETTELSEN av batchen, ikke ved utsendingen.
 *
 * Fra 16.12.2026 gjelder den bare når batchen har eksterne mottakere.
 * Ansatte og studenter klassifiseres ved opprettelsen
 * (lib/utsending-mottakertype.js), får `Innlogging` på raden og må logge inn
 * som seg selv for å svare. En batch med bare dem trenger ikke ekstern
 * tilgang.
 *
 * Konsekvensen: finnes en rad UTEN `Innlogging`, har skjematypen tillatt
 * ekstern innsending da batchen ble laget. Utsendings- og purreflyten kan
 * derfor alltid sende ut av organisasjonen uten å spørre om noe mer.
 */
function sjekkEksternUtsending(skjematypeJson) {
    if (!skjematypeJson) {
        return { ok: false, melding: 'Fant ikke skjematypen' };
    }
    if (skjematypeJson.EksternTilgang !== true) {
        return {
            ok: false,
            melding: 'Denne skjematypen er ikke tilgjengelig for ekstern utsendelse. '
                + 'Slå på «Tillat innsending fra eksterne via engangskode/engangstoken» '
                + 'på skjematypen først.'
        };
    }
    return { ok: true };
}

/**
 * "2026-09-01" eller full ISO-tid → ISO-streng. Ugyldig verdi gir null, så
 * kalleren kan skille «ikke satt» ('') fra «skrivefeil» (null) og avvise.
 *
 * En ren dato uten klokkeslett menes som hele dagen: en avslutningsdato skal
 * gjelde ut dagen, ikke fra midnatt. Grensene settes i UTC, så en frist er i
 * praksis gyldig et par timer inn i neste norske døgn — feil vei å bomme på
 * er å være raus med fristen, ikke streng.
 */
function normaliserDato(verdi, { slutten = false } = {}) {
    const s = String(verdi ?? '').trim();
    if (!s) return '';

    if (/^\d{4}-\d{2}-\d{2}$/.test(s)) {
        const d = new Date(`${s}T00:00:00.000Z`);
        // "2026-02-31" ruller over til 3. mars i JS. Datoen må komme tilbake
        // som den samme for å være ekte.
        if (isNaN(d.getTime()) || d.toISOString().slice(0, 10) !== s) return null;
        return slutten ? `${s}T23:59:59.999Z` : `${s}T00:00:00.000Z`;
    }

    // Bare streng ISO 8601 godtas videre. new Date() har en slapp fallback som
    // tolker nesten hva som helst — "1. september" blir 2001-09-01 uten et
    // pip, og som avslutningsdato ville det stengt lenka med det samme.
    if (!/^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:?\d{2})?$/.test(s)) return null;
    const d = new Date(s.replace(' ', 'T'));
    if (isNaN(d.getTime())) return null;
    return d.toISOString();
}

async function opprett({ batchId, mottaker, skjematypeId, jti, prefilled, kanalHint, senderSkjemaId, opprettetAv, purretekst, utsendingsdato, purredato, avslutningsdato, ikkePurr = false, innlogging = false }) {
    const t = await tabell();
    const prefilledJson = prefilled ? JSON.stringify(prefilled) : '';
    if (prefilledJson.length > PREFILLED_MAKS) {
        throw new Error(
            `Prefilled for ${mottaker} er ${prefilledJson.length} tegn — maks ${PREFILLED_MAKS}. ` +
            'Kort ned den lengste verdien (typisk en emnebeskrivelse).'
        );
    }
    await t.upsertEntity({
        partitionKey: String(batchId),
        rowKey: rk(mottaker),
        SkjematypeId: String(skjematypeId),
        Jti: String(jti),
        Opprettet: new Date().toISOString(),
        KanalHint: String(kanalHint || 'epost'),
        Prefilled: prefilledJson,
        SvarSkjemaId: '',
        SvarTid: '',
        SistPurret: '',
        SenderSkjemaId: String(senderSkjemaId || ''),
        OpprettetAv: String(opprettetAv || ''),
        Purretekst: String(purretekst || '').slice(0, PURRETEKST_MAKS),
        Utsendingsdato: normaliserDato(utsendingsdato) || '',
        Purredato: normaliserDato(purredato) || '',
        Avslutningsdato: normaliserDato(avslutningsdato, { slutten: true }) || '',
        Sendt: '',
        // Lenker som ikke er utsendinger: «for-meg» fra editoren og
        // gevinstlenkene admin lager. De skal ikke purres — se purresperre().
        IkkePurr: !!ikkePurr,
        Innlogging: innlogging === true
    }, 'Replace');
}

async function hent(batchId, mottaker) {
    const t = await tabell();
    try {
        const e = await t.getEntity(String(batchId), rk(mottaker));
        return {
            BatchId: e.partitionKey, Mottaker: e.rowKey,
            SkjematypeId: e.SkjematypeId, Jti: e.Jti, Opprettet: e.Opprettet,
            KanalHint: e.KanalHint,
            Prefilled: e.Prefilled ? tryParseJson(e.Prefilled) : null,
            SvarSkjemaId: e.SvarSkjemaId || '', SvarTid: e.SvarTid || '',
            SistPurret: e.SistPurret || '',
            SenderSkjemaId: e.SenderSkjemaId || '', OpprettetAv: e.OpprettetAv || '',
            ...datofelter(e)
        };
    } catch (e) {
        if (e.statusCode === 404) return null;
        throw e;
    }
}

// Datofeltene og mottakertypen følger hver rad ut, uansett hvilken liste.
function datofelter(e) {
    return {
        Utsendingsdato: e.Utsendingsdato || '',
        Purredato: e.Purredato || '',
        Avslutningsdato: e.Avslutningsdato || '',
        Sendt: e.Sendt || '',
        Innlogging: e.Innlogging === true
    };
}

/** Er fristen ute for denne raden? Samme regel overalt. */
function erAvsluttet(rad, nå = new Date().toISOString()) {
    const frist = rad?.Avslutningsdato || '';
    return !!frist && frist < nå;
}

/**
 * Når gikk lenka faktisk ut? Sendt hvis appen sendte den, ellers den planlagte
 * datoen, ellers opprettelsestidspunktet. Det siste er fallbacken for rader
 * laget før datofeltene fantes — de skal oppføre seg som før.
 */
function effektivUtsendingsdato(e) {
    return e.Sendt || e.Utsendingsdato || e.Opprettet;
}

async function markerBesvart(batchId, mottaker, svarSkjemaId) {
    const t = await tabell();
    try {
        await t.updateEntity({
            partitionKey: String(batchId),
            rowKey: rk(mottaker),
            SvarSkjemaId: String(svarSkjemaId),
            SvarTid: new Date().toISOString()
        }, 'Merge');
        return true;
    } catch (e) {
        if (e.statusCode === 404) return false;
        throw e;
    }
}

async function markerPurret(batchId, mottaker) {
    const t = await tabell();
    try {
        await t.updateEntity({
            partitionKey: String(batchId),
            rowKey: rk(mottaker),
            SistPurret: new Date().toISOString()
        }, 'Merge');
    } catch (_) { /* stille */ }
}

async function listBatch(batchId) {
    const t = await tabell();
    const ut = [];
    const filter = odata`PartitionKey eq ${String(batchId)}`;
    for await (const e of t.listEntities({ queryOptions: { filter } })) {
        ut.push({
            BatchId: e.partitionKey, Mottaker: e.rowKey,
            SkjematypeId: e.SkjematypeId, Jti: e.Jti, Opprettet: e.Opprettet,
            KanalHint: e.KanalHint,
            SvarSkjemaId: e.SvarSkjemaId || '', SvarTid: e.SvarTid || '',
            SistPurret: e.SistPurret || '',
            SenderSkjemaId: e.SenderSkjemaId || '', OpprettetAv: e.OpprettetAv || '',
            ...datofelter(e)
        });
    }
    return ut.sort((a, b) => a.Mottaker.localeCompare(b.Mottaker));
}

/**
 * List ubesvarte utsendinger som skal purres nå. Brukes av purre-cron.
 *
 * To regelsett, avhengig av om raden har sin egen purredato:
 *
 *   Med Purredato   — én purring, tidligst på den datoen. Er den først purret,
 *                     kommer det ikke flere. Batchen har sin egen plan.
 *   Uten Purredato  — den rullerende regelen som før: purr så lenge lenka er
 *                     under maksDagerSidenOpprettet gammel, med minst
 *                     minDagerSidenPurring mellom hver.
 *
 * Begge veier gjelder: ikke besvart, lenka faktisk sendt, og fristen ikke ute.
 * Alderen regnes fra den effektive utsendingsdatoen, ikke fra opprettelsen —
 * en lenke som ble laget i juni og sendt i august skal purres fra august.
 */
/**
 * Skal raden holdes utenfor den automatiske purringen?
 *
 * Besluttet 24.11.2026: «for-meg»-radene som editoren lager for
 * gevinstlenkene, ble purret som utsendinger — hvert tredje døgn til
 * gevinstskjemaet var sendt inn, uten tekst, og med perioden startet på nytt
 * hver gang editoren ble åpnet. En lenke i editoren er en snarvei, ikke en
 * utsending noen har bedt om. Admin purrer gevinstskjemaene manuelt fra
 * Skjematyper-oversikten i stedet.
 *
 * Nye rader har `IkkePurr`. Rader fra før kjennes igjen på formen
 * `utsending/for-meg` gir dem: opprettet av mottakeren selv, og batch-id-en
 * er «<suffiks>-<mottaker>-<skjematype>».
 */
function purresperre(e) {
    if (e.IkkePurr === true) return true;
    const mottaker = String(e.rowKey || '').toLowerCase();
    return !!mottaker
        && String(e.OpprettetAv || '').toLowerCase() === mottaker
        && String(e.partitionKey || '').toLowerCase().includes(`-${mottaker}-`);
}

async function listUbesvarte({ maksDagerSidenOpprettet = 14, minDagerSidenPurring = 3 } = {}) {
    const t = await tabell();
    const nå = Date.now();
    const nåIso = new Date(nå).toISOString();
    const aldersgrense = new Date(nå - maksDagerSidenOpprettet * 24 * 3600 * 1000).toISOString();
    const purreGrense = new Date(nå - minDagerSidenPurring * 24 * 3600 * 1000).toISOString();
    const ut = [];
    for await (const e of t.listEntities()) {
        if (e.SvarSkjemaId) continue;
        if (purresperre(e)) continue;                           // ikke en utsending
        if (erAvsluttet(e, nåIso)) continue;                    // fristen er ute
        if (effektivUtsendingsdato(e) > nåIso) continue;        // ikke sendt ennå

        if (e.Purredato) {
            if (e.Purredato > nåIso) continue;                  // for tidlig
            // Allerede purret på eller etter datoen. En manuell purring FØR
            // den (bestillersiden, 16.12.2026) skal ikke spise den planlagte.
            if (e.SistPurret && e.SistPurret >= e.Purredato) continue;
        } else {
            if (effektivUtsendingsdato(e) < aldersgrense) continue;   // for gammelt, gi opp
            if (e.SistPurret && e.SistPurret > purreGrense) continue; // purret nylig
        }

        ut.push({
            BatchId: e.partitionKey, Mottaker: e.rowKey,
            SkjematypeId: e.SkjematypeId, Jti: e.Jti, Opprettet: e.Opprettet,
            KanalHint: e.KanalHint,
            SenderSkjemaId: e.SenderSkjemaId || '', OpprettetAv: e.OpprettetAv || '',
            Purretekst: e.Purretekst || '',
            ...datofelter(e)
        });
    }
    return ut;
}

/**
 * List utsendinger som skal sendes ut nå: utsendingsdatoen er passert, lenka
 * er ikke sendt før, den er ubesvart, og fristen er ikke ute.
 *
 * Rader uten Utsendingsdato plukkes aldri opp. De ble sendt av kalleren selv
 * da batchen ble opprettet, og skal ikke sendes en gang til.
 */
async function listForfalteUtsendinger() {
    const t = await tabell();
    const nåIso = new Date().toISOString();
    const ut = [];
    for await (const e of t.listEntities()) {
        if (!e.Utsendingsdato) continue;
        if (e.Sendt) continue;
        if (e.SvarSkjemaId) continue;
        if (e.Utsendingsdato > nåIso) continue;
        if (erAvsluttet(e, nåIso)) continue;
        ut.push({
            BatchId: e.partitionKey, Mottaker: e.rowKey,
            SkjematypeId: e.SkjematypeId, Jti: e.Jti, Opprettet: e.Opprettet,
            KanalHint: e.KanalHint,
            SenderSkjemaId: e.SenderSkjemaId || '', OpprettetAv: e.OpprettetAv || '',
            Purretekst: e.Purretekst || '',
            ...datofelter(e)
        });
    }
    return ut;
}

/** Er lenka faktisk gått ut? Sendt av appen, eller sendt av kalleren selv (ingen dato). */
function erSendt(e) {
    return !!e.Sendt || !e.Utsendingsdato;
}

/**
 * Hvor lenge en manuell purring må vente på forrige purring. Knappen står
 * hos bestilleren, og et dobbeltklikk eller en utålmodig dag skal ikke gi
 * mottakerne tre e-poster.
 */
const MANUELL_PURRING_MIN_TIMER = 20;

/**
 * Ubesvarte i ÉN batch som kan purres nå, på oppfordring (admin eller
 * bestilleren via «Purr nå»). Planen gjelder ikke: purredatoen og
 * aldersgrensen er for timeren. Resten står: ikke besvart, ikke en
 * for-meg-lenke, lenka er faktisk sendt, fristen ikke ute, og ingen purring
 * de siste MANUELL_PURRING_MIN_TIMER timene.
 */
async function listPurrbareIBatch(batchId, { nå = Date.now() } = {}) {
    const t = await tabell();
    const nåIso = new Date(nå).toISOString();
    const grense = new Date(nå - MANUELL_PURRING_MIN_TIMER * 3600 * 1000).toISOString();
    const ut = [];
    const filter = odata`PartitionKey eq ${String(batchId)}`;
    for await (const e of t.listEntities({ queryOptions: { filter } })) {
        if (e.SvarSkjemaId) continue;
        if (purresperre(e)) continue;
        if (!erSendt(e)) continue;
        if (erAvsluttet(e, nåIso)) continue;
        if (e.SistPurret && e.SistPurret > grense) continue;
        ut.push({
            BatchId: e.partitionKey, Mottaker: e.rowKey,
            SkjematypeId: e.SkjematypeId, Jti: e.Jti, Opprettet: e.Opprettet,
            KanalHint: e.KanalHint,
            SenderSkjemaId: e.SenderSkjemaId || '', OpprettetAv: e.OpprettetAv || '',
            Purretekst: e.Purretekst || '',
            ...datofelter(e)
        });
    }
    return ut;
}

/**
 * «Send nå»: flytt utsendingsdatoen fram til nå for radene i batchen som
 * venter på en senere dato. Sender ingenting selv — det gjør utsendingsjobben
 * etterpå, med de vanlige reglene. Rader uten dato er sendt av kalleren og
 * røres ikke.
 *
 * @returns {Promise<number>} antall rader som ble flyttet
 */
async function fremskynd(batchId, { nå = Date.now() } = {}) {
    const t = await tabell();
    const nåIso = new Date(nå).toISOString();
    let antall = 0;
    const filter = odata`PartitionKey eq ${String(batchId)}`;
    for await (const e of t.listEntities({ queryOptions: { filter } })) {
        if (e.SvarSkjemaId || e.Sendt || !e.Utsendingsdato) continue;
        if (e.Utsendingsdato <= nåIso) continue;
        if (erAvsluttet(e, nåIso)) continue;
        await t.updateEntity({ partitionKey: e.partitionKey, rowKey: e.rowKey, Utsendingsdato: nåIso }, 'Merge');
        antall++;
    }
    return antall;
}

/** Merk at lenka er sendt. Settes bare når flyten faktisk tok imot den. */
async function markerSendt(batchId, mottaker) {
    const t = await tabell();
    try {
        await t.updateEntity({
            partitionKey: String(batchId),
            rowKey: rk(mottaker),
            Sendt: new Date().toISOString()
        }, 'Merge');
    } catch (_) { /* stille */ }
}

function tryParseJson(s) { try { return JSON.parse(s); } catch { return null; } }

module.exports = {
    opprett, hent, markerBesvart, markerPurret, markerSendt,
    listBatch, listUbesvarte, listForfalteUtsendinger, listPurrbareIBatch, fremskynd,
    normaliserDato, erAvsluttet, erSendt, sjekkEksternUtsending, purresperre,
    MANUELL_PURRING_MIN_TIMER
};
