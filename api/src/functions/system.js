/**
 * GET /api/system/info — admin-diagnostikk. Returnerer miljø-info uten
 * å eksponere secrets. Verdier som ikke er satt returneres som null.
 */
const { app } = require('@azure/functions');
const os = require('os');
const crypto = require('crypto');
const { hentInnloggetUpn, erAdmin } = require('../lib/auth');
const { lagringsvalg } = require('../lib/lagringsvalg');
const { flytAuthModus, sasIUrlTrossEntra } = require('../lib/flyt-auth');
// Miljønavnet og plattformens evner bor i lib-en, sammen med timer-vakten
// i postnumre.js. Samme type liste, samme dag de endres.
const {
    KJENTE_MILJOER, miljonavn, LØSER_KEYVAULT_REFERANSER
} = require('../lib/plattform');

// SWA-safe env-vars å vise. Aldri eksponer hemmeligheter — bare
// om de er satt eller ikke, evt. lengde/prefiks for identifisering.
const OFFENTLIGE_ENV = [
    'MILJO', 'SWA_URL', 'STORAGE_ACCOUNT_NAME', 'KEYVAULT_NAME',
    // VISES I SIN HELHET, med vilje. En clientId er en offentlig
    // identifikator, ikke en hemmelighet — og en managed identity har TRE
    // GUID-er som ligner. Å maskere den til «lengde: 36» ville skjult
    // nøyaktig verdien hvis forveksling koster mest tid (se 8g). Endepunktet
    // krever admin.
    'AZURE_CLIENT_ID',
    'FS_API_URL', 'FS_EIER_ORG_KODE', 'ADMIN_UPNS', 'ADMIN_VARSEL_EPOST',
    // Hvor FS-jobben henter fra, og kontoen til FHSMasterdata (steg C).
    'FS_KILDE', 'MASTERDATA_ACCOUNT_NAME',
    // Hvor backupen lastes opp. Ikke hemmelig, og det som oftest er feil
    // konfigurert når kopien ikke dukker opp der noen leter etter den.
    'BACKUP_SHAREPOINT_SITE', 'BACKUP_SHAREPOINT_BIBLIOTEK', 'BACKUP_SHAREPOINT_MAPPE',
    // Knapper med default i koden. De er ikke hemmelige, og de forklarer
    // oppførsel som ellers ser ut som en feil: et miljø der ingen varsler
    // sendes, eller der purringen har sluttet.
    'VARSLING_DEAKTIVERT', 'ANTHROPIC_MODELL', 'BACKUP_DEL_MAKS_MB',
    // Hvordan vi autentiserer oss mot flytene. Ikke hemmelig, og den forklarer
    // et symptom som ellers ser likt ut fra begge kanter: en 401 fra flyten
    // betyr noe helt annet når modusen er «sas» enn når den er «entra».
    'FLYT_AUTH',
    // E-post via Graph i stedet for varslingsflyten (lib/graph-epost.js).
    // Ikke hemmelige: en vei og en postboksadresse.
    'EPOST_VEI', 'EPOST_AVSENDER',
    'PURRE_MAKS_DAGER', 'PURRE_MIN_DAGER_MELLOM',
    // Overstyring av timer-schedulen (lib/jobber.js). Ikke hemmelig, og den
    // forklarer en jobb som kjører til et annet tidspunkt enn koden sier.
    // Verdien leses ved REGISTRERING, så en endring her og en kjørende timer
    // kan være uenige helt til appen starter på nytt — GET /api/jobber viser
    // hvilken som faktisk gjelder.
    'POSTNUMRE_SCHEDULE', 'REFRESH_FS_SCHEDULE', 'REFRESH_HR_SCHEDULE', 'LAND_SCHEDULE', 'OPPSLAGLISTER_SCHEDULE',
    'TEAM_SYNK_SCHEDULE', 'NOKKELSJEKK_SCHEDULE',
    'SEND_UTSENDINGER_SCHEDULE', 'PURRE_UTSENDINGER_SCHEDULE',
    'BACKUP_FULL_SCHEDULE', 'BACKUP_DELTA_SCHEDULE', 'BEHANDLINGSFRIST_SCHEDULE',
    'UBRUKT_VARSEL_SCHEDULE',
    // Bare dev: skriver om e-postene i HR-kopien (lib/hr-fra-masterdata.js).
    // Synlig her, så en omskrevet kopi ikke ser ut som HR-data.
    'HR_TESTDOMENE'
];
/**
 * Til 30.11.2026 viste helsesjekken også `AAD_CLIENT_ID` og
 * `AAD_CLIENT_SECRET`, med et unntak per miljø (`KUN_I_MILJO`). De leses av
 * plattformen fra SWA-ressursens innstillinger, ikke av koden — og i v3 er
 * API-et en egen Function App som ikke ser dem. En verdi der ville vært en
 * kopi ingen bruker. Innloggingen kontrolleres på SWA-en, ikke her.
 */
const HEMMELIGE_ENV = [
    'STORAGE_CONNECTION_STRING', 'TODO_STORAGE_CONNECTION_STRING',
    'HASH_SALT', 'OTP_HMAC_KEY', 'FLOW_CALLBACK_KEY',
    'FS_API_USER', 'FS_API_PASSWORD',
    'GRAPH_TENANT_ID', 'GRAPH_CLIENT_ID', 'GRAPH_CLIENT_SECRET',
    // Sertifikatet bærer PRIVATNØKKELEN. Står her, aldri blant de
    // offentlige: helsesjekken skal si at den er satt, aldri hva den er.
    'GRAPH_CLIENT_CERT_PEM',
    // UTSENDING_FLOW_URL og PURRE_FLOW_URL sto her til 10.09.2026. Ingen av
    // dem var satt i noe miljø, så helsesjekken meldte en mangel hver gang
    // uten at noen handlet på den — og en alarm ingen handler på slutter å
    // virke. Utsending og purring går nå gjennom VARSLING_FLOW_URL.
    // BACKUP_PASSPHRASE sto IKKE her til 12.10.2026, og det var den dyreste
    // utelatelsen: er den ikke satt, er hver backup ulesbar — og
    // helsesjekken sa ingenting. Den er nettopp en man vil oppdage før man
    // trenger backupen.
    'BACKUP_PASSPHRASE', 'ANTHROPIC_API_KEY',
    'VARSLING_FLOW_URL', 'OTP_FLOW_URL', 'SP_LISTE_FLOW_URL',
    'BACKUP_FLOW_URL', 'TEAM_SOK_EKSTERNT_FLOW_URL', 'TEAM_LAST_MEDLEMMER_FLOW_URL',
    // Samme to som manglet i inventaret og i keyvault-secrets.md. Tre lister,
    // samme hull — se api/test/env-inventar.test.js.
    'DIAGNOSE_FLOW_URL', 'TEAM_FLOW_URL'
];

/**
 * Hvorfor en Key Vault-referanse står uløst — og det avhenger av miljøet.
 *
 * Et ukjent miljønavn får BEGGE årsakene, ikke den ene gjettet: vi vet ikke
 * nok til å peke én vei, og et feil råd koster mer enn et vagt.
 */
function uloestReferanse() {
    const her = miljonavn();
    if (LØSER_KEYVAULT_REFERANSER.has(her)) {
        return 'Key Vault-referanse ble ikke løst. Plattformen her LØSER dem, så '
            + 'årsaken er en annen: secreten finnes ikke i vaulten, identiteten mangler '
            + 'Key Vault Secrets User, eller keyVaultReferenceIdentity er ikke satt på appen.';
    }
    if (KJENTE_MILJOER.has(her)) {
        // Det eneste kjente miljøet som ikke løser dem, er lokalt.
        return 'Key Vault-referanse i en lokal innstilling — `func start` løser dem ikke. '
            + 'Lim inn verdien i local.settings.json.';
    }
    return 'Key Vault-referanse ble ikke løst, og miljøet er ukjent. To mulige årsaker: '
        + 'verten løser dem ikke (lokalt), eller den gjør det og secreten eller tilgangen '
        + 'mangler (Function App). Sjekk også at MILJO er satt.';
}

/**
 * Hemmeligheter som må ha SAMME verdi i alle apper som deler lagringen.
 *
 * Disse tre er bundet til dataene eller til flytene, og
 * en ulik verdi feiler stille:
 *
 *   HASH_SALT          Pseudonymene i lagrede, anonymiserte svar. Ulikt salt
 *                      gir samme person to pseudonymer — svargrensen og
 *                      koblingen mellom innsendinger ryker.
 *   OTP_HMAC_KEY       Signerer utsendingslenkene, som er gyldige i 90 dager.
 *                      Ulik nøkkel: lenkene sendt fra den ene appen avvises
 *                      av den andre.
 *   FLOW_CALLBACK_KEY  Det flytene sender i `x-flow-key`. Flytene er felles,
 *                      så verdien må være den de har.
 *
 * Funnet 28.10.2026, før cutover: v3-prod har egen Key Vault, og ingenting
 * sa at disse tre måtte kopieres fra v2-prod i stedet for å lages på nytt.
 * Helsesjekken viste bare lengden, og to ulike verdier kan ha samme lengde.
 */
const DELES_MED_DATAENE = ['HASH_SALT', 'OTP_HMAC_KEY', 'FLOW_CALLBACK_KEY'];

/**
 * Et kort avtrykk av verdien: de første 8 heksetegnene av SHA-256.
 *
 * Nok til å se om to apper har samme verdi, uten å si noe om hva den er. Ikke
 * brukbart til å gjette verdien: 32 bit av en hash av en tilfeldig streng.
 */
function avtrykk(verdi) {
    return crypto.createHash('sha256').update(String(verdi)).digest('hex').slice(0, 8);
}

function maskLengde(verdi) {
    if (!verdi) return { satt: false };
    const s = String(verdi);
    // En Key Vault-referanse står igjen som selve referansestrengen. Da er
    // varen «satt», men verdien er ubrukelig — og symptomet er en 401 langt
    // unna årsaken.
    //
    // Meldingen ba tidligere om å «sjekke at SWA-ens managed identity har
    // Key Vault Secrets User». Det er en blindvei: SWA Managed Functions
    // løser IKKE @Microsoft.KeyVault-referanser i app settings, uansett
    // rolletildeling. Prøvd i pilot 12.10.2026 på TEAM_SOK_EKSTERNT_FLOW_URL:
    // appen fikk referansestrengen på 109 tegn.
    if (/^@Microsoft\.KeyVault\(/i.test(s.trim())) {
        return { satt: true, lengde: s.length, feil: uloestReferanse() };
    }
    return { satt: true, lengde: s.length };
}

/**
 * Flyt-URLer: vertsnavnet er ikke hemmelig, og er det som skiller en flyt i
 * riktig miljø fra en som fortsatt peker på dev. Signaturen ligger i
 * query-strengen og tas aldri med. En verdi som ikke lar seg parse som URL
 * er som regel en Key Vault-referanse som ikke ble løst.
 */
function maskFlytUrl(verdi) {
    const info = maskLengde(verdi);
    if (!info.satt) return info;
    try {
        const u = new URL(String(verdi));
        // Signaturen tas ALDRI med i svaret — men at den FINNES, er noe den
        // som leser helsesjekken må få vite når vi kjører på Entra. Se
        // sasIUrlTrossEntra i lib/flyt-auth.js.
        const advarsel = sasIUrlTrossEntra(verdi);
        return {
            ...info, vertsnavn: u.hostname, sti: u.pathname,
            ...(advarsel ? { advarsel } : {})
        };
    } catch (_) {
        return { ...info, vertsnavn: null, feil: 'ikke en gyldig URL — uløst Key Vault-referanse?' };
    }
}

app.http('systemInfo', {
    methods: ['GET'],
    authLevel: 'anonymous',
    route: 'system/info',
    handler: async (request, context) => {
        const upn = hentInnloggetUpn(request);
        if (!upn) return { status: 401, jsonBody: { status: 'feil', melding: 'Ikke innlogget' } };
        if (!erAdmin(request)) return { status: 403, jsonBody: { status: 'feil', melding: 'Krever admin' } };

        const offentlige = {};
        for (const k of OFFENTLIGE_ENV) offentlige[k] = process.env[k] || null;

        const hemmelige = {};
        for (const k of HEMMELIGE_ENV) {
            const info = k.endsWith('_FLOW_URL') ? maskFlytUrl(process.env[k]) : maskLengde(process.env[k]);
            // Alltid satt for de tre — null når det ikke finnes en brukbar
            // verdi. En uløst Key Vault-referanse har et avtrykk, men det er
            // avtrykket av referansestrengen, og det ville sett likt ut i to
            // apper som begge mangler verdien.
            if (DELES_MED_DATAENE.includes(k)) {
                info.avtrykk = info.satt && !info.feil ? avtrykk(process.env[k]) : null;
            }
            hemmelige[k] = info;
        }

        return {
            jsonBody: {
                aktør: { upn, erAdmin: true },
                miljø: {
                    MILJO: process.env.MILJO || 'ukjent',
                    // Hvilket miljø helsesjekken under REGNER dette som.
                    normalisert: miljonavn() || 'ukjent',
                    node: process.version,
                    plattform: `${os.type()} ${os.release()}`,
                    prosessorer: os.cpus().length,
                    minneMB: Math.round(os.totalmem() / 1024 / 1024),
                    uptime_sek: Math.round(process.uptime()),
                    servertid: new Date().toISOString()
                },
                offentligeEnv: offentlige,
                hemmeligeEnv: hemmelige,
                // HVILKEN VEI LAGRINGEN GÅR, fra regelen selv — ikke gjettet
                // ut av hvilke env-varer som er satt. To veier inn til samme
                // konto betyr at «storage svarer ikke» har to helt ulike
                // feilsøkinger, og den som leser helsesjekken skal ikke måtte
                // utlede hvilken. `lagringsvalg()` tar aldri med
                // tilkoblingsstrengen, så dette er trygt å vise.
                lagring: lagringsvalg(),
                // HVORDAN VI AUTENTISERER OSS MOT FLYTENE. En 401 fra en flyt
                // betyr noe helt annet i «sas» enn i «entra», og den som leser
                // helsesjekken skal ikke måtte utlede hvilken modus som
                // gjelder. `grunn` sier også fra når FLYT_AUTH er satt til noe
                // som ikke er en kjent verdi — da er den i praksis «sas», og
                // det er ikke åpenbart fra verdien alene.
                flytAuth: flytAuthModus(),
                // Hvilken vei e-posten går, fra regelen selv — ikke utledet
                // av hvilke env-varer som er satt.
                epostVei: require('../lib/graph-epost').epostVei(),
                request: {
                    host: request.headers.get('host') || null,
                    xForwardedHost: request.headers.get('x-forwarded-host') || null,
                    xForwardedProto: request.headers.get('x-forwarded-proto') || null
                }
            }
        };
    }
});

// Eksporteres for test.
module.exports = { _miljonavn: miljonavn,
    _maskLengde: maskLengde, _uloestReferanse: uloestReferanse,
    _DELES_MED_DATAENE: DELES_MED_DATAENE, _avtrykk: avtrykk,
    _LØSER_KEYVAULT_REFERANSER: LØSER_KEYVAULT_REFERANSER };
