/**
 * Skjema-forekomst-endepunkter.
 *
 *   POST /api/skjemaer                        — opprett/lagre skjema
 *   GET  /api/skjemaer/:skjematypeId/:skjemaId — hent én forekomst
 *
 * POST forventer body med:
 *   { Skjematype_id, Seksjoner: [...], Skjema_status?, Skjema_id? (kun ved oppdatering) }
 *
 * Innsender settes automatisk fra pålogget bruker (x-ms-client-principal).
 * Skjema_id genereres serverside for nye skjemaer.
 */
const { app } = require('@azure/functions');
const { hentInnloggetUpn, erAdmin, utenSwaRoller } = require('../lib/auth');
const skjemaStorage = require('../lib/skjema-storage');
const forekomstStorage = require('../lib/skjema-forekomst-storage');
const vedleggStorage = require('../lib/vedlegg-storage');
const { genererSkjemaId } = require('../lib/skjema-id');
const { filtrerTyperPåTilgang, lagTilgangsCache } = require('../lib/tilgang');
const { erKompaktFormat, komprimerSkjema } = require('../lib/skjema-kompakt');
// Hva slags beslutning et valg er (positiv, negativ, ompuss). Samme regel som
// fargen på utfallet — et avslag i «alle må avgjøre» skal være det samme
// avslaget som vises i rødt.
const { typeFor } = require('../lib/behandling-utfall');
const { beregnAktiveSteg, brukerErBehandler, brukerErBehandlerAsync, beregnAlleKrav, alleStegFerdig, stegErFerdig, skipStegSomIkkeSkalKjore, finnBeslutningsvalg, erOmpussValg, noenStegErBehandlet, skalVarsleInnsender, erBehandlerPaaNoeSteg, stempleAktiveSteg, aktiveOgVarslet, SYSTEMBESLUTNING, fristFor, STATUS_SENDT_TILBAKE, loggAvvistTilgang, mineAktiveSteg } = require('../lib/behandling');
const { skrivetilgang } = require('../lib/skrivetilgang');
const { startBakgrunnsjobb } = require('../lib/bakgrunn');
const { listekolonner, svarForFelter, listeVisning } = require('../lib/listekolonne');
const vilkar = require('../lib/vilkar');
const { sisteBeslutning } = require('../lib/datauttrekk');
const dynamiskRolle = require('../lib/dynamisk-rolle');
const feltperson = require('../lib/feltperson');
const innsendersLeder = require('../lib/innsenders-leder');
const innsenderdata = require('../lib/innsenderdata');
const varsling = require('../lib/varsling');
const { kallEksternFlyt } = require('../lib/ekstern-flyt');
const { oppdaterSPListe } = require('../lib/sp-liste');
const kryptering = require('../lib/kryptering');
const nokkelStorage = require('../lib/nokkel-storage');
const otpToken = require('../lib/otp-token');
const hendelser = require('../lib/hendelser-storage');
const utsendingToken = require('../lib/utsending-token');
const utsendingStorage = require('../lib/utsending-storage');
const brukernavn = require('../lib/brukernavn-storage');
const dialogTilgang = require('../lib/dialog-tilgang');
const { harOtpToken, velgAuthvei, autentiserEkstern, eksternInnsenderUpn, autentiserSak } = require('../lib/ekstern-auth');
const { erEksternInnsender } = require('../lib/innsendertype');
const prefill = require('../lib/utsending-prefill');
const utsendingSteg = require('../lib/utsending-steg');
const { baseUrl, kjorSendForfalte } = require('../lib/utsending-jobb');
const svargrense = require('../lib/svargrense');
const periode = require('../lib/periode');
const sakToken = require('../lib/sak-token');





/**
 * Dekrypter skjema hvis det er kryptert (Kryptert=true/string). Best-effort:
 * hvis nøkkel mangler eller dekryptering feiler, returneres skjemaet uendret
 * (frontend viser da rå kryptert data, men det er tryggere enn å blokkere).
 */
async function dekrypterHvisKryptert(skjema, skjematypeId, context) {
    if (!skjema?.Kryptert) return skjema;
    try {
        const nokkel = await nokkelStorage.hentNokkel(skjematypeId);
        if (!nokkel) {
            context?.log(`dekrypterHvisKryptert: mangler nøkkel for skjematype ${skjematypeId}`);
            return skjema;
        }
        return kryptering.dekrypterSkjema(skjema, nokkel);
    } catch (e) {
        context?.log(`dekrypterHvisKryptert: feilet — ${e.message}`);
        return skjema;
    }
}

async function harPublikumTilgang(skjematypeId, upn, request) {
    if (erAdmin(request)) return true;
    const st = await skjemaStorage.hentSkjematype(skjematypeId);
    if (!st) return false;
    const treff = await filtrerTyperPåTilgang([st], upn, 'Publikum');
    return treff.length > 0;
}

async function harEierTilgang(skjematypeId, upn, request) {
    if (erAdmin(request)) return true;
    const st = await skjemaStorage.hentSkjematype(skjematypeId);
    if (!st) return false;
    const treff = await filtrerTyperPåTilgang([st], upn, 'Eiere');
    return treff.length > 0;
}

/**
 * POST /api/skjemaer/:type/:id/komprimer — komprimer skjema til kompakt lagringsformat.
 * Reduserer JSON-størrelsen ved arkivering. Ekspanderes transparent ved henting.
 * Kun eier/admin. Kan gjøres når som helst (idempotent).
 */
/**
 * Hendelsen når en sak avsluttes som «Ikke behandlet» fordi innsenderens
 * leder mangler. Én funksjon, fordi både innsendingen og beslutningen kan
 * utløse det.
 */
function loggIkkeBehandlet(avsluttet, skjemaId, aktor) {
    if (!avsluttet) return;
    hendelser.logg({
        Type: 'behandling.ikke-behandlet', Aktor: aktor, ObjektType: 'skjema', ObjektId: skjemaId,
        Melding: `Avsluttet som «Ikke behandlet»: steg ${avsluttet.steg} har ingen behandler — ${avsluttet.grunn}`,
        Detaljer: avsluttet
    });
}

app.http('komprimerSkjema', {
    methods: ['POST'],
    authLevel: 'anonymous',
    route: 'skjemaer/{skjematypeId}/{skjemaId}/komprimer',
    handler: async (request, context) => {
        const upn = hentInnloggetUpn(request);
        if (!upn) return { status: 401, jsonBody: { status: 'feil', melding: 'Ikke innlogget' } };

        try {
            const { skjematypeId, skjemaId } = request.params;
            const skjema = await forekomstStorage.hentSkjema(skjemaId, skjematypeId);
            if (!skjema) return { status: 404, jsonBody: { status: 'feil', melding: 'Skjema ikke funnet' } };

            // Kun eier eller admin — innsender skal ikke kunne komprimere andres arkiv
            if (!erAdmin(request)) {
                const erEier = await harEierTilgang(skjematypeId, upn, request);
                if (!erEier) return { status: 403, jsonBody: { status: 'avvist', melding: 'Krever eier-tilgang' } };
            }

            if (erKompaktFormat(skjema)) {
                return { jsonBody: { status: 'ok', allerede_kompakt: true } };
            }

            const kompakt = komprimerSkjema(skjema);
            const førSt = JSON.stringify(skjema).length;
            const etterSt = JSON.stringify(kompakt).length;
            await forekomstStorage.lagreSkjema(kompakt, false);

            context.log(`komprimer: ${upn} komprimerte ${skjemaId} (${førSt} → ${etterSt} bytes)`);
            return { jsonBody: { status: 'ok', størrelse_før: førSt, størrelse_etter: etterSt } };
        } catch (e) {
            context.log('komprimerSkjema FEIL:', e.message, e.stack);
            return { status: 500, jsonBody: { status: 'feil', melding: e.message } };
        }
    }
});

/**
 * POST /api/skjemaer/:type/:id/beslutning
 * Body: { steg: <n>, beslutning: <n> }
 * Kun bruker som er behandler på steget kan gjøre beslutning.
 * Steget må være aktivt (ikke behandlet, ikke blokkert av avhengighet).
 */
/**
 * Beslutningen — som funksjon, så fristjobben kan treffe den SAMME.
 *
 * Tre veier inn: en innlogget behandler, en flyt-callback (bare steg med
 * Flyt_url), og systemet når forventet behandlingstid er ute (se
 * `SYSTEMBESLUTNING` i lib/behandling.js). Alt etter adgangssjekken er felles,
 * så neste steg, skip-logikk, avslutning, kryptering og varsling blir det
 * samme uansett hvem som avgjorde.
 */
/**
 * Beslutningsruten, kalt som systemet. Brukt av fristjobben
 * (functions/behandlingsfrist.js) og utsendingssteget. Merket
 * `SYSTEMBESLUTNING` kan ikke komme over HTTP.
 */
function avgjorSomSystem(context) {
    return async ({ skjematypeId, skjemaId, steg, beslutning, kommentar }) => {
        const request = {
            [SYSTEMBESLUTNING]: true,
            params: { skjematypeId: String(skjematypeId), skjemaId: String(skjemaId) },
            headers: { get: () => null },
            json: async () => ({ steg, beslutning, kommentar })
        };
        return await lagreBeslutning(request, context);
    };
}

/**
 * Utfør utsendingssteg som nettopp ble aktive — ett om gangen, fordi hvert
 * av dem avgjøres gjennom beslutningsruten, som leser saken fersk.
 */
async function kjorUtsendingssteg(skjema, steg, request, context) {
    const log = (m) => context.log(m);
    // Lenkene i svaret brukes ikke her; utsendingsjobben bygger sine egne.
    // Mangler både SWA_URL og en vert (et systemkall), er det ikke en feil.
    let basisUrl = '';
    try { basisUrl = baseUrl(request); } catch (_) { /* se over */ }
    // Er utsendingsdatoen nådd, sender steget lenkene selv — bare denne
    // batchen, gjennom samme jobb som timeren kjører.
    const send = (batchId) => kjorSendForfalte({ kilde: 'steg', batchFilter: batchId, request, log });
    const ut = [];
    for (const s of steg) {
        ut.push(await utsendingSteg.utforUtsendingssteg({ skjema, steg: s, avgjor: avgjorSomSystem(context), send, basisUrl, log }));
    }
    return ut;
}

async function lagreBeslutning(request, context) {
        // Systemet: nattjobben for forventet behandlingstid. Merket kan ikke
        // komme over HTTP — se SYSTEMBESLUTNING.
        const erSystem = request?.[SYSTEMBESLUTNING] === true;

        // Auth: enten SWA-innlogget bruker (som må være behandler), ELLER
        // ekstern flyt-callback via x-flow-key-header som matcher FLOW_CALLBACK_KEY.
        // Flyt-callback tillater å sette Beslutning på ekstern-flyt-steg uten
        // brukerkontekst (det er PA-flyten som sier "steget er fullført").
        const flowKey = erSystem ? null : request.headers.get('x-flow-key');
        const configuredFlowKey = process.env.FLOW_CALLBACK_KEY;
        const erFlowCallback = !!(flowKey && configuredFlowKey && flowKey === configuredFlowKey);

        // 'system' er en markør, ikke en person — den samme som skip-logikken
        // setter i BehandletAv.
        const upn = erSystem ? 'system' : hentInnloggetUpn(request);
        if (!erFlowCallback && !upn) return { status: 401, jsonBody: { status: 'feil', melding: 'Ikke innlogget' } };

        try {
            const { skjematypeId, skjemaId } = request.params;
            const body = await request.json();
            const stegNr = Number(body.steg);
            const beslutning = Number(body.beslutning);
            if (!stegNr || !beslutning) {
                return { status: 400, jsonBody: { status: 'feil', melding: 'Manglet steg eller beslutning' } };
            }

            const skjema = await forekomstStorage.hentSkjema(skjemaId, skjematypeId);
            if (!skjema) return { status: 404, jsonBody: { status: 'feil', melding: 'Skjema ikke funnet' } };

            const stegObj = (skjema.Behandling || []).find(s => Number(s.Steg) === stegNr);
            if (!stegObj) return { status: 404, jsonBody: { status: 'feil', melding: 'Behandlingssteg ikke funnet' } };

            // HVILKE STEG VAR AKTIVE FØR beslutningen. Må leses her, før noe
            // er endret — etterpå er svaret et annet, og det er nettopp
            // forskjellen varslingen skal bygge på.
            //
            // 26.10.2026: et steg med «alle må avgjøre» og to behandlere sendte
            // «Skjema til behandling» på nytt til BEGGE hver gang én av dem
            // avga sin beslutning — også til den som nettopp hadde avgjort.
            // Steget er fortsatt aktivt til begge har levert, og varslingen
            // gikk på «aktive steg» uten å spørre om de var aktive fra før.
            //
            // 14.12.2026: et VenterTil-steg som har åpnet seg av datoen uten å
            // ha fått varsel ennå (aapnetUtenVarsel), regnes IKKE som aktivt
            // fra før. Det varsles da her, og får AktivFra av stemplingen.
            const aktiveFor = aktiveOgVarslet(skjema);

            // Flow-callback får kun fullføre steg som faktisk har Flyt_url — så nøkkelen
            // ikke kan misbrukes til å avgjøre menneske-behandlede steg.
            if (erSystem) {
                // Fristjobben avgjør bare med valget skjemaskaperen har pekt
                // ut i stegets egen frist. Står noe annet i kallet, er det en
                // feil i jobben, ikke noe å gjennomføre.
                //
                // Utsendingssteget (15.12.2026) avgjøres av systemet når
                // utsendingen er opprettet, med stegets første valg som ikke
                // er en ompuss — se lib/utsending-steg.js.
                const frist = fristFor(stegObj);
                const fristOk = !!frist && frist.vedUtlop === 'avgjor' && frist.valg === beslutning;
                const utsendingOk = utsendingSteg.erUtsendingssteg(stegObj)
                    && utsendingSteg.utsendingsvalg(stegObj) === beslutning;
                if (!fristOk && !utsendingOk) {
                    return { status: 403, jsonBody: { status: 'avvist', melding: 'Systemet kan bare avgjøre med stegets fristvalg eller utsendingsvalg' } };
                }
            } else if (erFlowCallback) {
                if (!(stegObj.Flyt_url || '').trim()) {
                    return { status: 403, jsonBody: { status: 'avvist', melding: 'Flow-callback tillatt kun for steg med Flyt_url' } };
                }
            } else if (!(await brukerErBehandlerAsync(stegObj, upn))) {
                return { status: 403, jsonBody: { status: 'avvist', melding: 'Du er ikke behandler på dette steget' } };
            }
            // Tilstandssjekk: ikke allerede behandlet, ikke blokkert
            if (stegErFerdig(stegObj)) {
                return { status: 409, jsonBody: { status: 'feil', melding: 'Steget er allerede behandlet' } };
            }
            // I alle-modus: hindre at samme aktør avgir mer enn én gang uten at det er
            // en oppdatering av egen. Duplikat-håndteringen skjer i selve avgivelses-koden.
            const aktive = beregnAktiveSteg(skjema);
            if (!aktive.some(s => Number(s.Steg) === stegNr)) {
                return { status: 409, jsonBody: { status: 'feil', melding: 'Steget er ikke aktivt ennå' } };
            }

            // Valider beslutning mot Beslutningsvalg (eller 5 = hoppet over)
            const valgtValg = finnBeslutningsvalg(stegObj, beslutning);
            if (beslutning !== 5 && !valgtValg) {
                return { status: 400, jsonBody: { status: 'feil', melding: 'Ugyldig beslutning for dette steget' } };
            }

            const erOmpuss = erOmpussValg(valgtValg);

            // HVA SKJEDDE EGENTLIG. Settes i alle-modus under.
            //
            // 26.10.2026: en behandler trykket «Anbefalt» flere ganger og så
            // steget stå uendret. Svaret var `status: 'ok'` hver gang, og
            // siden rendret seg likt på nytt. «Ok» på noe som ikke flyttet
            // seg er like misvisende som en feilmelding som peker feil vei —
            // og her kostet det en runde med å lete etter en feil i koden.
            //
            // Settes ALLTID når alle-modus kjører, aldri utelatt: et felt som
            // kan mangle kan ikke feilsøkes.
            let utfall = null;
            let venterPaa = [];
            let levert = null;

            if (erOmpuss) {
                // Ompuss: skjemaet sendes tilbake til innsender for revidering.
                // Steget nullstilles så det kan re-behandles etter re-innsending.
                // Loggfør beslutningen som dialog-innlegg (så historikken bevares).
                const notat = valgtValg?.Tekst || 'Ompuss';
                if (!Array.isArray(skjema.Dialog)) skjema.Dialog = [];
                skjema.Dialog.push({
                    Type: 'ekstern',
                    Avsender: upn,
                    Tekst: `Sendt til revidering fra steg ${stegNr} (${stegObj.Stegnavn || ''}). Beslutning: ${notat}. Vennligst oppdater og send inn på nytt.`,
                    Dato: new Date().toISOString()
                });
                // «Alle må avgjøre»: svarene som er gitt, gjaldt versjonen som
                // nå sendes tilbake. Besluttet 18.11.2026: etter rettingen skal
                // ALLE svare på nytt, ikke bare de som ikke hadde svart. Svarene
                // flyttes til TidligereBeslutninger i stedet for å slettes — en
                // kommentar noen har skrevet, skal ikke forsvinne.
                if (Array.isArray(stegObj.Beslutninger) && stegObj.Beslutninger.length > 0) {
                    const nullstilt = new Date().toISOString();
                    stegObj.TidligereBeslutninger = [
                        ...(Array.isArray(stegObj.TidligereBeslutninger) ? stegObj.TidligereBeslutninger : []),
                        ...stegObj.Beslutninger.map(b => ({ ...b, Nullstilt: nullstilt }))
                    ];
                }
                delete stegObj.Beslutninger;
                delete stegObj.BeslutningKrav;
                // Nullstill steget (så det er "aktivt" igjen etter re-innsending)
                delete stegObj.Beslutning;
                stegObj.Beslutning = 0;
                delete stegObj.BehandletAv;
                delete stegObj.BehandletDato;
                // Fristen gjelder behandleren, ikke innsenderens retting.
                // Klokka starter på nytt når saken sendes inn igjen.
                delete stegObj.AktivFra;
                delete stegObj.SistPurret;
                // Skjemaet: status=3 (Til revidering)
                skjema.Skjema_status = STATUS_SENDT_TILBAKE;
                context.log(`beslutning: ${upn || 'ekstern-flyt'} sendte ${skjemaId} til revidering fra steg ${stegNr}`);
            } else {
                // "Alle må avgjøre"-modus: samle beslutninger, sett stegets sluttbeslutning
                // først når alle kravene er dekket. Kravene er konkrete Personer,
                // rollestrenger og team — se beregnAlleKrav. Ellers: normal
                // behandling (første behandler avgjør).
                const kreverAlle = stegObj.Beslutning_alle === true;
                const harKandidater = (stegObj.Personer || []).length
                    + (stegObj.Roller || []).length
                    + (stegObj.Team || []).length > 0;
                const aktor = upn ? String(upn).toLowerCase() : 'ekstern-flyt';

                // Fristen avgjør steget, også når alle skulle avgjort: de som
                // ikke svarte innen fristen, er nettopp grunnen til at den kom.
                if (kreverAlle && harKandidater && !erSystem) {
                    if (!Array.isArray(stegObj.Beslutninger)) stegObj.Beslutninger = [];
                    // Hindre duplikat fra samme aktør (idempotens ved retry)
                    const eksisterende = stegObj.Beslutninger.find(b => String(b.Aktor || '').toLowerCase() === aktor);
                    if (eksisterende) {
                        const likBeslutning = Number(eksisterende.Beslutning) === Number(beslutning);
                        const likKommentar = String(eksisterende.Kommentar || '') === String(body?.kommentar || '');
                        utfall = (likBeslutning && likKommentar) ? 'uendret' : 'oppdatert';
                        eksisterende.Beslutning = beslutning;
                        eksisterende.Dato = new Date().toISOString();
                        eksisterende.Kommentar = body?.kommentar || '';
                    } else {
                        utfall = 'registrert';
                        stegObj.Beslutninger.push({
                            Aktor: upn || 'ekstern-flyt',
                            Beslutning: beslutning,
                            Dato: new Date().toISOString(),
                            Kommentar: body?.kommentar || ''
                        });
                    }
                    // Sjekk om alle kravene er dekket. Statusen lagres på steget
                    // så evaluering.html kan vise «venter på» uten å slå opp
                    // rollemedlemskap i nettleseren.
                    const { krav, gjenstar, alleLevert } = await beregnAlleKrav(stegObj, lagTilgangsCache());
                    stegObj.BeslutningKrav = krav;
                    venterPaa = [...gjenstar];
                    levert = { av: krav.filter(k => k.dekket).length, av_totalt: krav.length };

                    // Et avslag avgjør steget med en gang. Besluttet 18.11.2026:
                    // før ble steget stående til alle hadde svart, og da ble det
                    // SISTE svaret stegets beslutning — et avslag fra én og en
                    // godkjenning fra en annen ga et utfall som hang på hvem som
                    // svarte sist. Nå kan steget bare ende positivt når alle har
                    // svart positivt.
                    const erAvslag = typeFor(valgtValg) === 'negativ';
                    if (alleLevert || erAvslag) {
                        stegObj.Beslutning = beslutning;
                        stegObj.BehandletAv = alleLevert ? 'alle-behandlere' : aktor;
                        if (!alleLevert) {
                            venterPaa = [];
                            context.log(`beslutning: ${aktor} avslo på steg ${stegNr} — steget er avgjort uten å vente på ${gjenstar.join(', ')}`);
                        }
                        stegObj.BehandletDato = new Date().toISOString();
                        const antallSkippet = skipStegSomIkkeSkalKjore(skjema);
                        if (antallSkippet > 0) context.log(`beslutning: skippet ${antallSkippet} steg med uoppfylt vilkår`);
                        if (alleStegFerdig(skjema)) skjema.Skjema_status = 5;
                    } else {
                        context.log(`beslutning: ${aktor} avga sin beslutning på steg ${stegNr}. Venter på: ${gjenstar.join(', ')}`);
                    }
                } else {
                    // Standard: første behandler avgjør
                    stegObj.Beslutning = beslutning;
                    stegObj.BehandletAv = upn || 'ekstern-flyt';
                    stegObj.BehandletDato = new Date().toISOString();
                    // Kommentaren ble aldri lagret her fram til 19.09.2026.
                    // Den ble sendt inn, brukt i $kommentar i varselet til
                    // innsenderen, og så kastet. Den som skrev en begrunnelse
                    // for et avslag kunne ikke finne den igjen noe sted —
                    // ikke i saken, ikke i PDF-en, ikke i uttrekket.
                    //
                    // «Alle må avgjøre»-grenen over har alltid lagret sin, i
                    // Beslutninger[]. Det er derfor feilen var usynlig i test:
                    // den modusen virket.
                    stegObj.Kommentar = body?.kommentar || '';
                    const antallSkippet = skipStegSomIkkeSkalKjore(skjema);
                    if (antallSkippet > 0) context.log(`beslutning: skippet ${antallSkippet} steg med uoppfylt vilkår`);
                    if (alleStegFerdig(skjema)) skjema.Skjema_status = 5;
                }
            }

            // Steg som ble aktive av denne beslutningen, får tidspunktet sitt
            // for forventet behandlingstid. Før krypteringen under, som bare
            // gjelder ferdige saker — og en ferdig sak har ingen aktive steg.
            //
            // Ble et steg uten innsenderens leder aktivt nå, avsluttes saken
            // som «Ikke behandlet» — se lib/innsenders-leder.js.
            loggIkkeBehandlet(innsendersLeder.avsluttHvisLederMangler(skjema, beregnAktiveSteg), skjemaId, upn || 'ekstern-flyt');
            stempleAktiveSteg(skjema);

            // Varslingene under skal ha skjemaet i klartekst. Krypteringen
            // returnerer en ny kopi, så denne referansen beholder svarene.
            // Uten den fikk varslingen ved siste beslutning et skjema uten
            // Seksjoner og uten innsender-epost i Alt-mode, og ble stille
            // hoppet over.
            const skjemaKlartekst = skjema;

            // Ved siste ferdig-status: anonymiser + krypter før lagring
            // (rekkefølge må være anonymiser → krypter, ellers krypteres den
            // ekte innsender-eposten i Alt-mode)
            if (skjema.Skjema_status === 5) {
                try {
                    const st = await skjemaStorage.hentSkjematype(skjematypeId);
                    const def = st?.JSON || {};
                    if (def.Anonymiseres) {
                        skjema = kryptering.anonymiserInnsender(skjema, process.env.HASH_SALT || '');
                        context.log(`beslutning: anonymiserte innsender for skjema ${skjemaId}`);
                    }
                    const omfang = def.Krypteres;
                    if (omfang === 'Svar' || omfang === 'Alt') {
                        const nokkel = await nokkelStorage.hentNokkel(skjematypeId);
                        if (nokkel) {
                            skjema = kryptering.krypterSkjema(skjema, nokkel, omfang);
                            // Bevar meta i klartekst for Svar-mode så register/liste fortsatt fungerer
                            context.log(`beslutning: krypterte skjema ${skjemaId} (${omfang})`);
                        } else {
                            context.log(`beslutning: Krypteres=${omfang} men mangler nøkkel for skjematype ${skjematypeId} — hoppes over`);
                        }
                    }
                } catch (e) {
                    // Ikke-blokkerende: lagre alt uansett i klartekst hvis kryptering feiler
                    context.log(`beslutning: kryptering/anonymisering feilet — ${e.message}`);
                }
            }

            await forekomstStorage.lagreSkjema(skjema, false);
            const systemkilde = utsendingSteg.erUtsendingssteg(stegObj) ? 'utsending' : 'frist';
            context.log(`beslutning: ${upn || 'ekstern-flyt'} satte steg ${stegNr}=${beslutning} på skjema ${skjemaId}`);
            hendelser.logg({
                Type: erSystem ? `skjema.beslutning.${systemkilde}` : (erFlowCallback ? 'skjema.beslutning.ekstern-flyt' : 'skjema.beslutning'),
                Aktor: upn || 'ekstern-flyt',
                ObjektType: 'skjema', ObjektId: skjemaId,
                Melding: `Steg ${stegNr}: beslutning ${beslutning}${valgtValg?.Tekst ? ' (' + valgtValg.Tekst + ')' : ''}${erFlowCallback ? ' (via ekstern-flyt)' : ''}`,
                Detaljer: { skjematypeId, steg: stegNr, beslutning, tekst: valgtValg?.Tekst || '', nyStatus: skjema.Skjema_status, kilde: erSystem ? systemkilde : (erFlowCallback ? 'ekstern-flyt' : 'bruker') }
            });

            // Varsling — kalles etter lagring, og ventes på der
            // plattformen krever det (se lib/bakgrunn.js).
            const st = await skjemaStorage.hentSkjematype(skjematypeId);
            const skjematype = st?.JSON || {};
            // Bare steg som BLE aktive av denne beslutningen. Et steg som var
            // aktivt fra før har allerede fått sitt varsel; å sende det på
            // nytt er enten støy eller — for den som nettopp avgjorde — en
            // beskjed om å gjøre noe hen allerede har gjort.
            //
            // Påminnelser til dem som ennå ikke har svart er en annen sak, og
            // har sin egen jobb (purre-utsendinger).
            const nyeAktive = beregnAktiveSteg(skjemaKlartekst)
                .filter(s => !aktiveFor.has(String(s.Steg)));
            const alleFerdig = alleStegFerdig(skjemaKlartekst);
            const beslutningTekst = valgtValg?.Tekst || '';
            const varslOpts = { log: (m) => context.log(m), request };
            const log = (m) => context.log(m);
            // Beslutningsvalget kan slå av meldingen til innsenderen — se
            // behandling.skalVarsleInnsender. Ompuss varsler alltid, uansett
            // hva som står i oppsettet.
            const varslinger = [];
            if (skalVarsleInnsender(valgtValg)) {
                varslinger.push(varsling.sendBeslutningVarsling(
                    skjemaKlartekst, skjematype, stegObj, beslutning, beslutningTekst,
                    body?.kommentar || '', varslOpts));
            } else {
                context.log(`beslutning: steg ${stegNr} «${beslutningTekst}» varsler ikke innsender (VarsleInnsender=false)`);
            }
            if (alleFerdig) {
                // Hele skjemaet er ferdig behandlet — varsle rollene skjematypen
                // har pekt ut. Feltreferanser løses opp mot klartekst-utgaven.
                varslinger.push(varsling.sendFerdigVarsling(skjemaKlartekst, skjematype, varslOpts));
            } else {
                // Utsendingssteg har ingen behandlere å varsle. De utføres
                // under, etter varslingene.
                const flytSteg = nyeAktive.filter(s => !utsendingSteg.erUtsendingssteg(s) && (s.Flyt_url || '').trim());
                const vanligeSteg = nyeAktive.filter(s => !utsendingSteg.erUtsendingssteg(s) && !(s.Flyt_url || '').trim());
                varslinger.push(varsling.sendVarslingAktiveSteg(skjemaKlartekst, skjematype, vanligeSteg, varslOpts));
                for (const s of flytSteg) varslinger.push(kallEksternFlyt(s.Flyt_url, skjemaKlartekst, s, log));
            }
            // allSettled i stedet for all: resultatene ble kastet før, så en
            // varsling som ble hoppet over etterlot seg ingen spor. Regelen
            // bor i varsling.js, fordi innsendingsveien hadde den IKKE — og
            // den forskjellen var usynlig helt til en flyt sluttet å bli kalt.
            // Venter der plattformen dreper det som ikke er ventet på — se
            // lib/bakgrunn.js. Løftene er ALLEREDE startet over, så i pilot
            // er dette ord for ord den gamle oppførselen; i dev og prod er
            // forskjellen at e-postene faktisk kommer fram.
            await startBakgrunnsjobb(
                () => varsling.loggVarslingsutfall(varslinger, log, 'beslutning'),
                { log, navn: 'varsling (beslutning)' }
            );
            const nyeUtsendinger = alleFerdig ? [] : nyeAktive.filter(utsendingSteg.erUtsendingssteg);
            if (nyeUtsendinger.length) {
                await startBakgrunnsjobb(
                    () => kjorUtsendingssteg(skjemaKlartekst, nyeUtsendinger, request, context),
                    { log, navn: 'utsendingssteg (beslutning)' }
                );
            }

            return {
                jsonBody: {
                    status: 'ok',
                    alleFerdig,
                    // Hvem beslutningen ble registrert PÅ. Testes det med to
                    // kontoer i samme nettleser, er det denne som avslører at
                    // begge klikkene havnet på den samme.
                    aktor: upn || 'ekstern-flyt',
                    utfall,
                    venterPaa,
                    levert,
                    nyeAktive: nyeAktive.map(s => ({ Steg: s.Steg, Stegnavn: s.Stegnavn }))
                }
            };
        } catch (e) {
            context.log('beslutning FEIL:', e.message, e.stack);
            return { status: 500, jsonBody: { status: 'feil', melding: e.message } };
        }
}

app.http('lagreBeslutning', {
    methods: ['POST'],
    authLevel: 'anonymous',
    route: 'skjemaer/{skjematypeId}/{skjemaId}/beslutning',
    handler: lagreBeslutning
});

/**
 * GET /api/mine-behandlinger — skjemaer der bruker er behandler på minst ett aktivt steg.
 * Returnerer { [skjematypeId]: [{ Skjema_id, Innsender_Epost, Opprettet,
 *   Sist_endret, Visning: ['…'], Aktive_steg: [...] }] }
 *
 * `Visning` er svarene på feltene merket «Vis i registerlista» (punkt 113,
 * 01.12.2026): med mange saker er saksnummeret ikke nok til å finne den man
 * leter etter. Samme felt og samme uttrekk som registeret
 * (lib/listekolonne.js). Krypterte saker dekrypteres for det — den som står
 * her, er behandler på saken og ser den uansett.
 *
 * Foreløpig full scan av Skjemaer med Skjemastatus=2. Optimeres senere.
 */
/**
 * POST /api/skjemaer/:type/:id/dialog — legg til dialog-innlegg
 * Body: { type: 'intern' | 'ekstern', tekst: '...' }
 *
 * Intern innlegg: krever behandler/eier/admin (ikke innsender)
 * Ekstern innlegg: alle med tilgang
 */
app.http('leggTilDialog', {
    methods: ['POST'],
    authLevel: 'anonymous',
    route: 'skjemaer/{skjematypeId}/{skjemaId}/dialog',
    handler: async (request, context) => {
        const upn = hentInnloggetUpn(request);
        if (!upn) return { status: 401, jsonBody: { status: 'feil', melding: 'Ikke innlogget' } };

        try {
            const { skjematypeId, skjemaId } = request.params;
            const body = await request.json();
            const type = String(body.type || '').toLowerCase();
            const tekst = String(body.tekst || '').trim();

            if (type !== 'intern' && type !== 'ekstern') {
                return { status: 400, jsonBody: { status: 'feil', melding: 'Type må være "intern" eller "ekstern"' } };
            }
            if (!tekst) {
                return { status: 400, jsonBody: { status: 'feil', melding: 'Tekst mangler' } };
            }

            const skjema = await forekomstStorage.hentSkjema(skjemaId, skjematypeId);
            if (!skjema) return { status: 404, jsonBody: { status: 'feil', melding: 'Skjema ikke funnet' } };

            const rolle = await dialogTilgang.tilgangsRolle(skjema, skjematypeId, upn, request);
            if (!rolle) return { status: 403, jsonBody: { status: 'avvist', melding: 'Ingen tilgang' } };
            if (type === 'intern' && rolle === 'innsender') {
                return { status: 403, jsonBody: { status: 'avvist', melding: 'Innsender kan ikke skrive interne innlegg' } };
            }

            if (!Array.isArray(skjema.Dialog)) skjema.Dialog = [];
            skjema.Dialog.push({
                Type: type,
                Avsender: upn,
                Tekst: tekst,
                Dato: new Date().toISOString()
            });

            await forekomstStorage.lagreSkjema(skjema, false);
            return { jsonBody: { status: 'ok', antallInnlegg: skjema.Dialog.length } };
        } catch (e) {
            context.log('dialog POST FEIL:', e.message, e.stack);
            return { status: 500, jsonBody: { status: 'feil', melding: e.message } };
        }
    }
});

/**
 * POST /api/skjemaer/:type/:id/videresend
 * Body: { steg: N, tilUpn: 'x@y.no', notat?: '...' }
 * Legger til ny behandler på steget. Beholder opprinnelig (pilot-forenkling).
 * Registreres som intern dialog-innlegg.
 */
app.http('videresend', {
    methods: ['POST'],
    authLevel: 'anonymous',
    route: 'skjemaer/{skjematypeId}/{skjemaId}/videresend',
    handler: async (request, context) => {
        const upn = hentInnloggetUpn(request);
        if (!upn) return { status: 401, jsonBody: { status: 'feil', melding: 'Ikke innlogget' } };

        try {
            const { skjematypeId, skjemaId } = request.params;
            const body = await request.json();
            const stegNr = Number(body.steg);
            const tilUpn = String(body.tilUpn || '').trim().toLowerCase();
            const notat = String(body.notat || '').trim();
            if (!stegNr || !tilUpn) {
                return { status: 400, jsonBody: { status: 'feil', melding: 'Manglet steg eller tilUpn' } };
            }
            if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(tilUpn)) {
                return { status: 400, jsonBody: { status: 'feil', melding: 'tilUpn er ikke en gyldig e-post' } };
            }

            const skjema = await forekomstStorage.hentSkjema(skjemaId, skjematypeId);
            if (!skjema) return { status: 404, jsonBody: { status: 'feil', melding: 'Skjema ikke funnet' } };

            const stegObj = (skjema.Behandling || []).find(s => Number(s.Steg) === stegNr);
            if (!stegObj) return { status: 404, jsonBody: { status: 'feil', melding: 'Behandlingssteg ikke funnet' } };
            if (!(await brukerErBehandlerAsync(stegObj, upn))) {
                return { status: 403, jsonBody: { status: 'avvist', melding: 'Du er ikke behandler på dette steget' } };
            }
            if (stegErFerdig(stegObj)) {
                return { status: 409, jsonBody: { status: 'feil', melding: 'Steget er allerede behandlet' } };
            }

            // Legg til ny person hvis ikke allerede der
            if (!Array.isArray(stegObj.Personer)) stegObj.Personer = [];
            const alleredeThere = stegObj.Personer.some(p => String(p).toLowerCase() === tilUpn);
            if (!alleredeThere) stegObj.Personer.push(tilUpn);

            // Loggfør som intern dialog
            if (!Array.isArray(skjema.Dialog)) skjema.Dialog = [];
            skjema.Dialog.push({
                Type: 'intern',
                Avsender: upn,
                Tekst: `Videresendt steg ${stegNr} til ${tilUpn}${notat ? '. Notat: ' + notat : ''}`,
                Dato: new Date().toISOString()
            });

            await forekomstStorage.lagreSkjema(skjema, false);
            context.log(`videresend: ${upn} → ${tilUpn} på steg ${stegNr} (${skjemaId})`);

            // Varsle den nye behandleren (fire-and-forget)
            // Bygg midlertidig steg-objekt med kun den nye mottakeren så mail ikke går til alle igjen
            const st = await skjemaStorage.hentSkjematype(skjematypeId);
            const skjematype = st?.JSON || {};
            const nyMottakerSteg = { ...stegObj, Personer: [tilUpn], Roller: [], Varsling: ['epost'] };
            const varslOpts = { log: (m) => context.log(m), request };
            await startBakgrunnsjobb(
                () => varsling.sendBehandlerVarsling(skjema, skjematype, nyMottakerSteg, varslOpts),
                { log: (m) => context.log(m), navn: 'varsling (videresend)' }
            );

            return { jsonBody: { status: 'ok', personerNa: stegObj.Personer } };
        } catch (e) {
            context.log('videresend FEIL:', e.message, e.stack);
            return { status: 500, jsonBody: { status: 'feil', melding: e.message } };
        }
    }
});

app.http('mineBehandlinger', {
    methods: ['GET'],
    authLevel: 'anonymous',
    route: 'mine-behandlinger',
    handler: async (request, context) => {
        const upn = hentInnloggetUpn(request);
        if (!upn) return { status: 401, jsonBody: { status: 'feil', melding: 'Ikke innlogget' } };

        try {
            const { odata } = require('@azure/data-tables');
            const { tabellKlient } = require('../lib/storage');
            const tabell = tabellKlient('Skjemaer');
            const iter = tabell.listEntities({
                queryOptions: { filter: odata`Skjemastatus eq ${2}` }
            });

            // Alle skjemaene deler de samme rollene og skjematypene. Uten memo
            // ble hver rolle og hver definisjon hentet på nytt per skjema.
            const cache = lagTilgangsCache();
            const defCache = new Map();
            const typeCache = new Map();   // skjematype-id → definisjon (for Visning)
            const nokkelCache = new Map(); // skjematype-id → krypteringsnøkkel
            const hentType = async (id) => {
                if (!typeCache.has(id)) typeCache.set(id, skjemaStorage.hentSkjematype(id).then(t => t?.JSON || null).catch(() => null));
                return typeCache.get(id);
            };
            const hentNokkel = async (id) => {
                if (!nokkelCache.has(id)) nokkelCache.set(id, nokkelStorage.hentNokkel(id).catch(() => null));
                return nokkelCache.get(id);
            };
            const gruppert = {};
            for await (const entity of iter) {
                const data = forekomstStorage.entityTilSkjema(entity);
                if (!data) continue;
                const skjema = await forekomstStorage.sikrFulltFormat(data, defCache);
                if (!Array.isArray(skjema?.Behandling)) continue;

                const aktive = beregnAktiveSteg(skjema);
                const mine = [];
                for (const s of aktive) {
                    if (await brukerErBehandlerAsync(s, upn, cache)) mine.push(s);
                }
                if (mine.length === 0) continue;

                const key = String(skjema.Skjematype_id || entity.partitionKey);
                if (!gruppert[key]) gruppert[key] = [];

                // Visningsfeltene. Feiler dekrypteringen, vises saken uten
                // dem — lista skal ikke miste en sak for det.
                let Visning = [];
                const def = await hentType(key);
                if (listekolonner(def).length > 0) {
                    let lesbar = skjema;
                    if (skjema.Kryptert) {
                        const nokkel = await hentNokkel(key);
                        try { lesbar = nokkel ? kryptering.dekrypterSkjema(skjema, nokkel) : null; }
                        catch (_) { lesbar = null; }
                    }
                    if (lesbar) Visning = listeVisning(lesbar, def);
                }

                gruppert[key].push({
                    Skjema_id: skjema.Skjema_id,
                    Skjematype_id: skjema.Skjematype_id,
                    Innsender_Epost: skjema.Innsender_Epost,
                    // Når saken ble opprettet — lista sorteres på den innenfor
                    // hvert steg. Faller tilbake på sist endret for saker som
                    // ble lagret før feltet fantes.
                    Opprettet: skjema.Opprettet || entity.Opprettet || '',
                    Sist_endret: skjema.Sist_endret || entity.Oppdatert || '',
                    Visning,
                    Aktive_steg: mine.map(s => ({ Steg: s.Steg, Stegnavn: s.Stegnavn || `Steg ${s.Steg}` }))
                });
            }
            return { jsonBody: gruppert };
        } catch (e) {
            context.log('mine-behandlinger FEIL:', e.message, e.stack);
            return { status: 500, jsonBody: { status: 'feil', melding: e.message } };
        }
    }
});

app.http('mineMellomlagrede', {
    methods: ['GET'],
    authLevel: 'anonymous',
    route: 'mine-mellomlagrede',
    handler: async (request, context) => {
        const upn = hentInnloggetUpn(request);
        if (!upn) return { status: 401, jsonBody: { status: 'feil', melding: 'Ikke innlogget' } };
        try {
            const mine = await forekomstStorage.hentMineMellomlagrede(upn);
            // Grupper per skjematype: { [skjematypeId]: [skjemaer] }
            const gruppert = {};
            for (const s of mine) {
                const key = String(s.Skjematype_id);
                if (!gruppert[key]) gruppert[key] = [];
                gruppert[key].push(s);
            }
            return { jsonBody: gruppert };
        } catch (e) {
            context.log('mine-mellomlagrede FEIL:', e.message, e.stack);
            return { status: 500, jsonBody: { status: 'feil', melding: e.message } };
        }
    }
});

app.http('nyttSkjemaId', {
    methods: ['GET'],
    authLevel: 'anonymous',
    route: 'ny-skjema-id/{skjematypeId}',
    handler: async (request, context) => {
        try {
            const skjematypeId = request.params.skjematypeId;
            const upn = hentInnloggetUpn(request);
            const utsendingHeader = request.headers.get('x-utsending-token');
            if (utsendingHeader) {
                const v = utsendingToken.valider(utsendingHeader);
                if (!v.gyldig || v.skjematypeId !== skjematypeId) {
                    return { status: 401, jsonBody: { status: 'feil', melding: v.melding || 'Ugyldig utsendings-token' } };
                }
            } else if (velgAuthvei(request, upn) === 'ekstern') {
                // Ekstern-flyt: krev gyldig OTP-token + EksternTilgang=true.
                // Tokenet går foran en eventuell SWA-cookie, men er det ugyldig
                // og brukeren likevel innlogget, faller vi tilbake til den
                // vanlige sjekken i stedet for å avvise.
                const eksternAuth = await autentiserEkstern(request, skjematypeId);
                if (!eksternAuth.ok) {
                    if (!upn) return { status: 401, jsonBody: { status: 'feil', melding: eksternAuth.melding || 'Ikke innlogget' } };
                    const tillatt = await harPublikumTilgang(skjematypeId, upn, request);
                    if (!tillatt) return { status: 403, jsonBody: { status: 'avvist', melding: 'Ingen tilgang' } };
                }
            } else {
                const tillatt = await harPublikumTilgang(skjematypeId, upn, request);
                if (!tillatt) return { status: 403, jsonBody: { status: 'avvist', melding: 'Ingen tilgang' } };
            }
            const skjemaId = await genererSkjemaId(skjematypeId);
            return { jsonBody: { Skjema_id: skjemaId } };
        } catch (e) {
            context.log('nyttSkjemaId FEIL:', e.message);
            return { status: 500, jsonBody: { status: 'feil', melding: e.message } };
        }
    }
});

app.http('lagreSkjema', {
    methods: ['POST'],
    authLevel: 'anonymous',
    route: 'skjemaer',
    handler: async (request, context) => {
        try {
            const body = await request.json();
            const skjematypeId = String(body.Skjematype_id || '');
            if (!skjematypeId) {
                return { status: 400, jsonBody: { status: 'feil', melding: 'Skjematype_id mangler' } };
            }

            // Auth: SWA-innlogget bruker, ekstern OTP, ELLER utsendings-token
            const upn = hentInnloggetUpn(request);
            let eksternAuth = null;
            let utsendingAuth = null; // { batchId, mottaker, prefilled }
            let sakAuth = null;       // { mottaker } — sak-token, se ekstern-auth.js
            let utenPublikum = false; // innlogget uten publikum-tilgang: bare eier/behandler på en sak som finnes
            const utsendingHeader = request.headers.get('x-utsending-token');
            if (utsendingHeader) {
                const v = utsendingToken.valider(utsendingHeader);
                if (!v.gyldig || v.skjematypeId !== skjematypeId) {
                    return { status: 401, jsonBody: { status: 'feil', melding: v.melding || 'Ugyldig utsendings-token' } };
                }
                const post = await utsendingStorage.hent(v.batchId, v.mottaker);
                if (!post || post.Jti !== v.jti) {
                    return { status: 401, jsonBody: { status: 'feil', melding: 'Utsending ikke funnet eller token erstattet' } };
                }
                // En ansatt eller student svarer som seg selv — samme regel som
                // valider-ruta (lib/utsending-token.js).
                const inne = utsendingToken.innloggetMottaker(post, upn);
                if (!inne.ok) return { status: inne.status, jsonBody: { status: 'feil', kreverInnlogging: true, melding: inne.melding } };
                if (post.SvarSkjemaId) {
                    return { status: 409, jsonBody: { status: 'feil', melding: 'Denne lenken er allerede besvart' } };
                }
                if (utsendingStorage.erAvsluttet(post)) {
                    return {
                        status: 410,
                        jsonBody: {
                            status: 'feil', avsluttet: true,
                            avslutningsdato: post.Avslutningsdato,
                            melding: 'Fristen for å svare på dette skjemaet er ute'
                        }
                    };
                }
                utsendingAuth = {
                    batchId: v.batchId, mottaker: v.mottaker, prefilled: post.Prefilled || null,
                    innlogget: post.Innlogging === true
                };
            } else if (velgAuthvei(request, upn) === 'sak') {
                // Lenka fra beslutningsvarselet ved ompuss: innsenderen retter
                // sin EGEN sak. Tokenet gir ingen ny innsending — uten
                // Skjema_id, eller med en annen, avvises kallet.
                const id = String(body.Skjema_id || '');
                const lagret = id ? await forekomstStorage.hentSkjema(id, skjematypeId) : null;
                const sak = autentiserSak(request, skjematypeId, id, lagret);
                if (!sak.ok) return { status: sak.status, jsonBody: { status: 'feil', melding: sak.melding } };
                // Bare en sak som er sendt TILBAKE (status 3) kan rettes med
                // lenka. Ellers ville kvitteringslenka vært en vei til å endre
                // svar etter innsending, forbi behandlerne.
                if (Number(lagret.Skjema_status) !== STATUS_SENDT_TILBAKE) {
                    return { status: 409, jsonBody: { status: 'feil', melding: 'Saken kan bare endres når den er sendt tilbake til deg' } };
                }
                sakAuth = sak;
            } else if (velgAuthvei(request, upn) === 'ekstern') {
                // OTP-tokenet går foran en eventuell SWA-cookie — se harOtpToken.
                const forsøk = await autentiserEkstern(request, skjematypeId);
                if (forsøk.ok) {
                    eksternAuth = forsøk;
                } else if (!upn) {
                    return { status: 401, jsonBody: { status: 'feil', melding: forsøk.melding || 'Ikke innlogget' } };
                } else {
                    // Ugyldig token, men innlogget: behandle som vanlig bruker.
                    utenPublikum = !(await harPublikumTilgang(skjematypeId, upn, request));
                }
            } else {
                // Innlogget: standard publikum/eier-sjekk
                // Uten publikum-tilgang kan hen fortsatt rette en sak hen eier
                // eller behandler — det avgjøres når skjemaet er hentet.
                utenPublikum = !(await harPublikumTilgang(skjematypeId, upn, request));
            }
            const innsenderId = utsendingAuth ? utsendingAuth.mottaker
                : sakAuth ? sakAuth.mottaker
                : (eksternAuth ? eksternInnsenderUpn(eksternAuth.mottaker, eksternAuth.kanal) : upn);

            // Hent eksisterende for å avgjøre erNytt og bevare metadata (Behandling, Dialog)
            let skjemaId = body.Skjema_id ? String(body.Skjema_id) : null;
            let eksisterende = null;
            if (skjemaId) {
                eksisterende = await forekomstStorage.hentSkjema(skjemaId, skjematypeId);
            }
            const erNytt = !eksisterende;
            // Et nytt skjema krever publikum-tilgang. Før id-en lages, så
            // en avvisning ikke bruker et løpenummer.
            if (utenPublikum && erNytt) {
                return { status: 403, jsonBody: { status: 'avvist', melding: 'Ingen tilgang til denne skjematypen' } };
            }
            if (!skjemaId) {
                skjemaId = await genererSkjemaId(skjematypeId);
            }

            // Ved nytt skjema: arv Behandling-struktur fra skjematypen
            let behandlingArvet = null;
            if (erNytt) {
                const st = await skjemaStorage.hentSkjematype(skjematypeId);
                if (Array.isArray(st?.JSON?.Behandling)) {
                    behandlingArvet = JSON.parse(JSON.stringify(st.JSON.Behandling)).map(steg => ({
                        ...steg,
                        Beslutning: 0
                    }));
                }
            }

            // Ved oppdatering: krev at innsender-ID matcher (ekstern kan bare
            // endre EGET mellomlagret skjema)
            if (eksisterende && eksternAuth) {
                const eksistInns = (eksisterende.Innsender_Epost || eksisterende.Innsender_epost || '').toLowerCase();
                if (eksistInns !== innsenderId.toLowerCase()) {
                    return { status: 403, jsonBody: { status: 'avvist', melding: 'Ikke ditt skjema' } };
                }
            }

            // Innlogget bruker på et skjema som finnes: hvem får endre det?
            // Før 21.12.2026 ble det ikke spurt — se lib/skrivetilgang.js.
            // Utsending, sak-token og ekstern er prøvd over.
            let skriverSom = null;
            if (eksisterende && !utsendingAuth && !sakAuth && !eksternAuth) {
                const t = await skrivetilgang({
                    eksisterende, upn,
                    erEier: () => harEierTilgang(skjematypeId, upn, request),
                    mineAktiveSteg: () => mineAktiveSteg(eksisterende, upn)
                });
                // Uten publikum er det eierskap eller saken som gir adgang —
                // ikke å ha sendt den inn.
                if (t.ok && utenPublikum && t.rolle === 'innsender') {
                    t.ok = false;
                    t.melding = 'Ingen tilgang til denne skjematypen';
                }
                if (!t.ok) {
                    await loggAvvistTilgang({
                        kall: 'lagre', skjematypeId, skjemaId, upn, skjema: eksisterende,
                        melding: t.melding, log: (m) => context.log(m)
                    });
                    return { status: 403, jsonBody: { status: 'avvist', melding: t.melding } };
                }
                skriverSom = t.rolle;
            }

            // Bygg skjemadata. Ved oppdatering: start med eksisterende (bevar Behandling,
            // Dialog, vedlegg-refs) og la body overstyre med nye svar/status.
            let skjemaData = {
                ...(eksisterende || {}),
                ...body,
                Skjema_id: skjemaId,
                Skjematype_id: skjematypeId,
                // Bevar original innsender ved oppdatering
                Innsender_Epost: eksisterende?.Innsender_Epost || innsenderId,
                Skjema_status: body.Skjema_status || eksisterende?.Skjema_status || 2
            };

            // Behandlingen eies av serveren: arvet fra skjematypen ved første
            // lagring, deretter endret bare av beslutningsruta. Klientens kopi
            // brukes aldri. Før 15.12.2026 gikk `...body` rett gjennom, og en
            // innsender kunne sette sine egne behandlere og flyt-URL-er — og
            // med utsendingssteget, sende e-post til hvem som helst.
            if (Array.isArray(eksisterende?.Behandling)) skjemaData.Behandling = eksisterende.Behandling;
            else delete skjemaData.Behandling;

            // En behandler retter svarene, ikke saken: statusen står som den
            // var, så en rettelse verken sender inn på nytt, avslutter eller
            // sender tilbake.
            if (skriverSom === 'behandler') {
                skjemaData.Skjema_status = eksisterende.Skjema_status;
                context.log(`lagreSkjema: ${upn} retter ${skjemaId} som behandler`);
            }

            // ---- Svargrense: hvor mange ganger kan én person svare? ----
            //
            // Sjekkes HER og ikke bare i grensesnittet. Et skjult skjema er
            // ingen sperre, og for en avstemning er det nettopp den som går
            // utenom grensesnittet man må stoppe.
            //
            // Bare ved overgangen fra ikke-innsendt til innsendt. En behandler
            // som registrerer en beslutning på et svar som alt er avgitt, skal
            // ikke møte en grense hen ikke har brutt.
            //
            // Forbehold, sagt høyt: to innsendinger som treffer akkurat
            // samtidig kan begge se «null svar fra før». Table Storage har
            // ingen transaksjon på tvers av rader å stoppe det med. For et
            // valg i denne størrelsen er det akseptabelt — men det er en
            // kappløpsluke, ikke en garanti, og den som teller opp et resultat
            // bør vite det.
            {
                const stGrense = await skjemaStorage.hentSkjematype(skjematypeId);

                // Et delskjema fylles bare ut som linjer i et annet skjema
                // (feltet «Delskjema», frontend/js/delskjema.js). Det har
                // ingen behandling og ingen egen innsending: et svar på det
                // alene ville blitt en sak ingen eier.
                if (stGrense?.JSON?.Er_delskjema === true) {
                    return { status: 400, jsonBody: { status: 'feil', melding: 'Et delskjema kan ikke sendes inn alene' } };
                }

                // Tilgjengelighetsperioden. Samme grunn som grensen under:
                // kortlista blokkerte utfylling utenfor perioden, men
                // utfyllingslenka gikk rett hit, og her ble det aldri spurt.
                // Et skjema som ikke lar seg ÅPNE fra oversikten, men som
                // tar imot et svar via lenka, er ikke stengt.
                //
                // Den står FØR grensen fordi den er gratis: ingen oppslag,
                // bare datoer fra skjematypen vi alt har hentet.
                const perioder = periode.perioderFra(stGrense?.JSON || null);
                if (periode.maaSjekkes({ perioder, gammelStatus: eksisterende?.Skjema_status })) {
                    const dom = periode.sjekkPeriode(perioder);
                    if (!dom.ok) {
                        context.log(`lagreSkjema: ${innsenderId} avvist utenfor periode på ${skjematypeId}`);
                        return {
                            status: 409,
                            jsonBody: {
                                status: 'avvist', utenforPeriode: true, melding: dom.melding
                            }
                        };
                    }
                }

                const grense = svargrense.grenseFor(stGrense?.JSON || null);
                if (svargrense.maaSjekkes({
                    grense,
                    nyStatus: skjemaData.Skjema_status,
                    gammelStatus: eksisterende?.Skjema_status
                })) {
                    const identiteter = svargrense.identiteterFor(innsenderId, process.env.HASH_SALT || '');
                    const brukt = await forekomstStorage.tellSvarFraBruker(
                        skjematypeId, identiteter, { unntattSkjemaId: skjemaId });
                    const dom = svargrense.sjekkGrense({ grense, antallSvar: brukt });
                    if (!dom.ok) {
                        context.log(`lagreSkjema: ${innsenderId} avvist av svargrense på ${skjematypeId} (${brukt}/${grense})`);
                        return {
                            status: 409,
                            jsonBody: {
                                status: 'avvist', svargrense: true,
                                grense: dom.grense, brukt: dom.brukt, melding: dom.melding
                            }
                        };
                    }
                }

                // Maks antall innsendinger totalt (påmeldinger med begrenset
                // antall plasser). Etter grensen per person: den som alt har
                // svart, skal få vite DET, ikke at det er fullt.
                const totalgrense = svargrense.totalgrenseFor(stGrense?.JSON || null);
                if (svargrense.maaSjekkeTotal({
                    grense: totalgrense,
                    nyStatus: skjemaData.Skjema_status,
                    gammelStatus: eksisterende?.Skjema_status
                })) {
                    const innsendt = await forekomstStorage.tellInnsendinger(
                        skjematypeId, { unntattSkjemaId: skjemaId });
                    const dom = svargrense.sjekkTotal({ grense: totalgrense, antallInnsendt: innsendt });
                    if (!dom.ok) {
                        context.log(`lagreSkjema: ${innsenderId} avvist, ${skjematypeId} er fullt (${innsendt}/${totalgrense})`);
                        return {
                            status: 409,
                            jsonBody: {
                                status: 'avvist', fullt: true,
                                grense: dom.grense, brukt: dom.brukt, melding: dom.melding
                            }
                        };
                    }
                }
            }

            // Innsenderens navn, én gang, ved lagring.
            //
            // Til 16.09.2026 ble feltet aldri skrevet noe sted. Alle leserne
            // fantes — $innsender_navn, SP-kolonnen, PDF-en, mottakernavnet i
            // varslingen — men ingen skriver. Plassholderen ble derfor byttet
            // ut med tom streng hver gang, og det så ut som en feil i
            // substitusjonen fordi $innsender ved siden av virket.
            //
            // Kilden er serversiden, ikke noe klienten sender: navnet står i
            // e-poster til behandlere, og skal ikke kunne settes av den som
            // fyller ut skjemaet.
            //
            // `losNavn` prøver claims først og faller tilbake på Brukernavn-
            // tabellen, som fylles ved innlogging. SWA sender nemlig ikke
            // claims videre til API-et — se lib/brukernavn-storage.js.
            //
            // Eksterne innsendere (OTP/utsending) er ikke innlogget og får
            // ingenting her. Det er riktig — vi kjenner bare e-posten eller
            // mobilnummeret deres. byggKontekst faller da tilbake til den.
            // En innlogget utsendingsmottaker er ingen ekstern: hen er logget
            // inn som mottakeren (sjekket over), og navnet slås opp som for
            // enhver annen innlogget innsender.
            const somEkstern = !!eksternAuth || !!sakAuth || (!!utsendingAuth && !utsendingAuth.innlogget);
            let navnFunn = { navn: '', kilde: null };
            if (!somEkstern) {
                try { navnFunn = await brukernavn.losNavn(request, innsenderId); }
                catch (_) { /* best-effort — et manglende navn skal ikke stoppe lagring */ }
            }
            // Settes ubetinget: `...body` over har allerede lagt inn det klienten
            // eventuelt sendte, og den verdien skal ikke overleve.
            skjemaData.Innsender_Navn = eksisterende?.Innsender_Navn || navnFunn.navn || '';
            if (!skjemaData.Innsender_Navn && !somEkstern) {
                // Innlogget, men uten navn noe sted. Da står det på oppsettet,
                // ikke på brukeren, og det skal være mulig å se i loggen.
                context.log(`skjemaer: fant ikke navn for ${innsenderId} — Innsender_Navn blir stående tom`);
            }
            if (eksternAuth) {
                skjemaData.EksternInnsender = true;
                skjemaData.Innsender_Kanal = eksternAuth.kanal;
            }
            // Merket som skiller en innlogget utsendingsmottaker fra en ekstern
            // (lib/innsendertype.js). Settes av serveren hver gang: `...body`
            // over kan ha lagt inn det klienten sendte.
            if (utsendingAuth?.innlogget || eksisterende?.Utsending_Innlogget === true) skjemaData.Utsending_Innlogget = true;
            else delete skjemaData.Utsending_Innlogget;
            if (utsendingAuth) {
                skjemaData.Utsending_BatchId = utsendingAuth.batchId;
                // Overstyr prefilled felter — bruker skal ikke kunne endre dem.
                // Prefilled er format { "sek-felt-padded": [verdi(er)] }.
                if (utsendingAuth.prefilled && Array.isArray(skjemaData.Seksjoner)) {
                    for (const [nokkel, sva] of Object.entries(utsendingAuth.prefilled)) {
                        // Oppslags-referanser (f.eks. { emnebeskrivelse: "..." }) fyller
                        // informasjonsfelt og har ingen svarverdi å låse. Se
                        // lib/utsending-prefill.js.
                        if (prefill.erOppslag(sva)) continue;
                        const m = /^(\d+)-(\d+)$/.exec(nokkel);
                        if (!m) continue;
                        const sekNr = Number(m[1]), feltNr = m[2].padStart(2, '0');
                        for (const s of skjemaData.Seksjoner) {
                            if (Number(s.Seksjon_nummer || s.Nummer) !== sekNr) continue;
                            for (const f of (s.Felter || [])) {
                                if (String(f.Nummer).padStart(2, '0') !== feltNr) continue;
                                f.Svar = Array.isArray(sva) ? sva : [sva];
                            }
                        }
                    }
                }
            }
            if (behandlingArvet) {
                skjemaData.Behandling = behandlingArvet;
            }

            // Innsenderdata er LÅST: serveren slår opp på nytt og skriver
            // svaret, uansett hva klienten sendte (lib/innsenderdata.js). Bare
            // mens innsenderen har skjemaet (utkast og innsending), og bare
            // for en innlogget innsender — en ekstern står ikke i HR eller FS.
            if (Array.isArray(body.Seksjoner) && [1, 2].includes(Number(skjemaData.Skjema_status))) {
                try {
                    const stDef = (await skjemaStorage.hentSkjematype(skjematypeId))?.JSON;
                    const ekstern = erEksternInnsender(skjemaData);
                    const frosset = await innsenderdata.frysInnsenderdata(skjemaData, stDef,
                        ekstern ? null : String(skjemaData.Innsender_Epost || ''));
                    for (const f of frosset) context.log(`innsenderdata: ${f.felt} ${f.opplysning} → ${f.antall} verdi(er)`);
                } catch (e) {
                    context.log(`innsenderdata: feilet — ${e.message}`);
                }
            }

            // Ved innsending: frys dynamiske rolleomfang («Klassesjef({2-01})» →
            // «Klassesjef(MILM23-1)») mens svarene ennå er i klartekst. Må skje
            // før krypteringen under, og før varslingen som leser steg.Roller.
            const erInnsending = skjemaData.Skjema_status === 2
                && (erNytt || (eksisterende?.Skjema_status || 0) !== 2);
            if (erInnsending && Array.isArray(skjemaData.Behandling)) {
                try {
                    const { ekspanderte, uloste } = await dynamiskRolle.ekspanderBehandling(skjemaData);
                    for (const e of ekspanderte) {
                        context.log(`dynamisk-rolle: steg ${e.steg} "${e.mal}" → ${e.roller.map(r => `"${r}"`).join(', ')}` +
                            (e.vurderte?.length > e.roller.length ? ` (vurderte: ${e.vurderte.join(', ')})` : ''));
                    }
                    for (const u of uloste) {
                        context.log(`dynamisk-rolle: steg ${u.steg} "${u.mal}" — feltet er ubesvart, malen beholdes`);
                    }
                    if (ekspanderte.length > 0 || uloste.length > 0) {
                        // Én mal kan gi flere roller når feltet er et flervalg,
                        // så begge tallene hører hjemme i loggen.
                        const antallRoller = ekspanderte.reduce((n, e) => n + e.roller.length, 0);
                        hendelser.logg({
                            Type: 'behandling.rolle.ekspandert', Aktor: innsenderId,
                            ObjektType: 'skjema', ObjektId: skjemaId,
                            Melding: `Løste opp ${ekspanderte.length} dynamisk${ekspanderte.length === 1 ? ' rolle' : 'e roller'}` +
                                (antallRoller > ekspanderte.length ? ` til ${antallRoller} behandlerroller` : '') +
                                (uloste.length ? `, ${uloste.length} uløst` : ''),
                            Detaljer: { ekspanderte, uloste }
                        });
                    }
                } catch (e) {
                    // Ekspansjon skal ikke velte en innsending — steget beholder
                    // malen og fanges opp av hendelsesloggen over.
                    context.log(`dynamisk-rolle: ekspansjon feilet — ${e.message}`);
                }
            }

            // Samme frysing for personreferanser: «{2-01}» → adressen
            // innsenderen skrev. Må skje FØR skip-logikken og sikreBehandler
            // under, som begge leser steg.Personer og ville telt en uløst
            // referanse som en behandler.
            if (erInnsending && Array.isArray(skjemaData.Behandling)) {
                try {
                    const endret = feltperson.ekspanderBehandlingPersoner(skjemaData);
                    for (const e of endret) {
                        context.log(`feltperson: steg ${e.steg} ${e.mal.map(m => `"${m}"`).join(', ')} → ` +
                            (e.personer.length ? e.personer.join(', ') : '(ingen adresser)'));
                        for (const u of e.uloste) context.log(`feltperson: steg ${e.steg} "${u.mal}" droppet — ${u.grunn}`);
                        for (const u of e.ugyldige) context.log(`feltperson: steg ${e.steg} "${u.mal}" ga "${u.verdi}", ikke en e-postadresse`);
                    }
                    // Bare det som gikk galt havner i hendelsesloggen. En
                    // referanse som løste seg er hverdagen; en som ikke gjorde
                    // det er grunnen til at noen aldri fikk skjemaet.
                    const problem = endret.filter(e => e.uloste.length || e.ugyldige.length);
                    if (problem.length > 0) {
                        hendelser.logg({
                            Type: 'behandling.person.ulost', Aktor: innsenderId,
                            ObjektType: 'skjema', ObjektId: skjemaId,
                            Melding: `${problem.length} steg fikk ikke løst en personreferanse`,
                            Detaljer: { steg: problem }
                        });
                    }
                } catch (e) {
                    context.log(`feltperson: ekspansjon feilet — ${e.message}`);
                }

                // «Innsender» som behandler. Etter feltreferansene, som kan
                // skrive om Personer, og før skip-logikken og sikreBehandler,
                // som leser den.
                try {
                    const innsenderSteg = feltperson.leggTilInnsenderSomBehandler(skjemaData);
                    for (const s of innsenderSteg) {
                        context.log(`innsender-behandler: steg ${s.steg} → ` +
                            (s.lagtTil ? s.innsender : `ikke lagt til (${s.grunn})`));
                    }
                    const ikke = innsenderSteg.filter(s => !s.lagtTil);
                    if (ikke.length > 0) {
                        hendelser.logg({
                            Type: 'behandling.innsender-ikke-behandler', Aktor: innsenderId,
                            ObjektType: 'skjema', ObjektId: skjemaId,
                            Melding: `Steg ${ikke.map(s => s.steg).join(', ')}: innsenderen skulle vært behandler, `
                                + `men ble ikke lagt til — ${ikke[0].grunn}`,
                            Detaljer: { steg: ikke }
                        });
                    }
                } catch (e) {
                    context.log(`innsender-behandler: feilet — ${e.message}`);
                }

                // Innsenderens leder fra HR. Samme sted og samme grunn som
                // innsenderen over. Uten leder merkes steget, og saken
                // avsluttes under hvis steget blir aktivt uten andre behandlere.
                try {
                    const lederSteg = await innsendersLeder.leggTilInnsendersLeder(skjemaData);
                    for (const s of lederSteg) {
                        context.log(`innsenders-leder: steg ${s.steg} (${s.leder}) → ` +
                            (s.lagtTil ? s.epost : `ikke lagt til (${s.grunn})`));
                    }
                    const ikke = lederSteg.filter(s => !s.lagtTil);
                    if (ikke.length > 0) {
                        hendelser.logg({
                            Type: ikke.some(s => s.feilet) ? 'behandling.leder-oppslag-feilet' : 'behandling.leder-mangler',
                            Aktor: innsenderId, ObjektType: 'skjema', ObjektId: skjemaId,
                            Melding: `Steg ${ikke.map(s => s.steg).join(', ')}: innsenderens leder skulle vært behandler, `
                                + `men ble ikke lagt til — ${ikke[0].grunn}`,
                            Detaljer: { steg: ikke }
                        });
                    }
                } catch (e) {
                    context.log(`innsenders-leder: feilet — ${e.message}`);
                }
            }

            // Ved innsending: kjør skip-logikk så steg som ikke oppfyller vilkår
            // markeres som "Hoppet over" med én gang, og skjemaet kan lukkes hvis alt skippes.
            // NB: alleStegFerdig() returnerer true for 0 steg — så skjematyper uten
            // Behandling får Skjema_status=5 ved innsending (går rett til avsluttet).
            if (skjemaData.Skjema_status === 2) {
                if (Array.isArray(skjemaData.Behandling)) {
                    skipStegSomIkkeSkalKjore(skjemaData);
                }
                if (alleStegFerdig(skjemaData)) {
                    skjemaData.Skjema_status = 5;
                }
                // Etter skip-logikken: et lederssteg som hoppes over på vilkår,
                // skal ikke avslutte saken.
                loggIkkeBehandlet(innsendersLeder.avsluttHvisLederMangler(skjemaData, beregnAktiveSteg), skjemaId, innsenderId);
                // Klokka for forventet behandlingstid starter for stegene som
                // er aktive nå. Etter skip-logikken: et steg som hoppes over,
                // skal ikke få en frist.
                stempleAktiveSteg(skjemaData);
            }

            // Et bestillingsskjema (et steg med `Utsending`) skal ikke kunne
            // sendes inn når utsendingen ikke lar seg gjennomføre. Den som
            // bestiller, får vite det nå — ikke når et godkjenningssteg er
            // passert. Etter skip-logikken: et steg som hoppes over, sjekkes
            // ikke. Ingenting er lagret ennå.
            if (erInnsending && Number(skjemaData.Skjema_status) === 2) {
                const utsendingsfeil = await utsendingSteg.sjekkVedInnsending(skjemaData);
                if (utsendingsfeil.length > 0) {
                    context.log(`utsendingssteg: avviste innsending av ${skjemaId} — ${utsendingsfeil.join('; ')}`);
                    return {
                        status: 400,
                        jsonBody: {
                            status: 'feil',
                            melding: `Utsendingen kan ikke gjennomføres: ${utsendingsfeil.join(' · ')}`,
                            feil: utsendingsfeil
                        }
                    };
                }
            }

            // Rollelista for klassesjefer vedlikeholdes manuelt — fang opp steg
            // som ellers ville blitt stående uten behandler. Etter skip-logikken,
            // så steg som uansett ikke skal kjøre ikke gir falsk alarm.
            if (erInnsending && Array.isArray(skjemaData.Behandling)) {
                try {
                    const { mangler, delvis } = await dynamiskRolle.sikreBehandler(skjemaData, (m) => context.log(m));
                    // Delvis dekket: steget HAR en behandler, men en eller
                    // flere av de ekspanderte rollene er tomme. Velger
                    // innsenderen tre emner og bare ett har en emneansvarlig,
                    // får to av emnene ingen behandling — og uten denne
                    // linja er det ingenting å finne når noen spør hvorfor.
                    for (const d of delvis) {
                        context.log(`dynamisk-rolle: steg ${d.steg} er bare delvis dekket — ` +
                            `uten innehavere: ${d.tomme.join(', ')}`);
                        hendelser.logg({
                            Type: 'behandling.rolle-uten-innehavere', Aktor: innsenderId,
                            ObjektType: 'skjema', ObjektId: skjemaId,
                            Melding: `Steg ${d.steg}: ${d.tomme.length} av ${d.roller.length} roller ` +
                                `har ingen innehavere (${d.tomme.join(', ')})`,
                            Detaljer: d
                        });
                    }
                    for (const m of mangler) {
                        context.log(`dynamisk-rolle: steg ${m.steg} har ingen innehavere (${m.roller.join(', ')})` +
                            (m.dekket ? ` — reserverolle "${m.reserverolle}" lagt til` : ' — INGEN reserverolle satt'));
                        hendelser.logg({
                            Type: 'behandling.uten-behandler', Aktor: innsenderId,
                            ObjektType: 'skjema', ObjektId: skjemaId,
                            Melding: `Steg ${m.steg} manglet behandler` +
                                (m.dekket ? ` — reserverolle "${m.reserverolle}" brukt` : ' — ingen reserverolle satt'),
                            Detaljer: m
                        });
                    }
                } catch (e) {
                    context.log(`dynamisk-rolle: behandler-sjekk feilet — ${e.message}`);
                }
            }

            // Varslingene under skal ha skjemaet i klartekst — krypteringen
            // returnerer en ny kopi, så denne referansen beholder svarene.
            const skjemaKlartekst = skjemaData;

            // Ved status=5 (avsluttet): anonymiser + krypter før lagring.
            // Trigges både for skjematyper uten behandling (direkte-arkivering)
            // og for de som ble ferdig etter siste beslutning.
            if (skjemaData.Skjema_status === 5) {
                try {
                    const st = await skjemaStorage.hentSkjematype(skjematypeId);
                    const def = st?.JSON || {};
                    if (def.Anonymiseres) {
                        skjemaData = kryptering.anonymiserInnsender(skjemaData, process.env.HASH_SALT || '');
                        context.log(`lagreSkjema: anonymiserte innsender for skjema ${skjemaId}`);
                    }
                    const omfang = def.Krypteres;
                    if (omfang === 'Svar' || omfang === 'Alt') {
                        const nokkel = await nokkelStorage.hentNokkel(skjematypeId);
                        if (nokkel) {
                            skjemaData = kryptering.krypterSkjema(skjemaData, nokkel, omfang);
                            context.log(`lagreSkjema: krypterte skjema ${skjemaId} (${omfang})`);
                        } else {
                            context.log(`lagreSkjema: Krypteres=${omfang} men mangler nøkkel for skjematype ${skjematypeId} — hoppes over`);
                        }
                    }
                } catch (e) {
                    context.log(`lagreSkjema: kryptering/anonymisering feilet — ${e.message}`);
                }
            }

            // DIAGNOSE, ikke håndheving.
            //
            // Valgt 22.10.2026: backend AVVISER ikke på valideringsregler.
            // Samme endepunkt lagrer utkast (`Skjema_status: 1`), som med
            // vilje er uten validering, og en regel lagt til i ettertid ville
            // gjort et gammelt utkast umulig å sende inn — brukeren ville
            // stått fast i en definisjon hen ikke rår over.
            //
            // Men veien forbi `valider()` finnes: `register.html` redigerer
            // svar og poster hit uten å validere. Den var ikke kjent da
            // reglene ble bygget. Derfor dette: se hva som faktisk skjer.
            //
            // Bare ved INNSENDING (status 2 og oppover). Et utkast som ikke
            // holder er helt normalt — det er halvveis utfylt.
            //
            // Linja skrives alltid med et ANTALL, også når det er null. En
            // logglinje som bare finnes når noe er galt, kan ikke skille
            // «ingen brudd» fra «koden er ikke deployet».
            if (Number(skjemaData.Skjema_status) >= 2) {
                try {
                    const stDiag = await skjemaStorage.hentSkjematype(skjematypeId);
                    const brudd = vilkar.bruddISkjema(
                        stDiag?.JSON || {}, skjemaData.Seksjoner || [], skjemaData.Behandling);
                    context.log(`validering: ${skjemaId} (type ${skjematypeId}) — ${brudd.length} brudd`
                        + (brudd.length ? `: ${brudd.map(b => `${b.ref} «${b.melding}»`).join('; ')}` : ''));
                } catch (e) {
                    // En diagnose skal aldri kunne stoppe en innsending.
                    context.log(`validering: diagnosen feilet for ${skjemaId} — ${e.message}`);
                }
            }

            await forekomstStorage.lagreSkjema(skjemaData, erNytt);
            context.log(`skjemaer: ${innsenderId}${eksternAuth ? ' (ekstern)' : ''} ${erNytt ? 'opprettet' : 'oppdaterte'} ${skjemaId} (type ${skjematypeId})`);
            hendelser.logg({
                Type: erNytt ? 'skjema.opprett' : (skjemaData.Skjema_status === 1 ? 'skjema.mellomlagre' : 'skjema.innsend'),
                Aktor: innsenderId,
                ObjektType: 'skjema', ObjektId: skjemaId,
                Melding: `${erNytt ? 'Opprettet' : 'Oppdaterte'} skjema (status ${skjemaData.Skjema_status})`,
                Detaljer: { skjematypeId, status: skjemaData.Skjema_status, ekstern: !!eksternAuth, utsending: utsendingAuth?.batchId || null }
            });

            // Marker utsending som besvart når skjemaet er sendt inn (status ≥ 2)
            if (utsendingAuth && skjemaData.Skjema_status >= 2) {
                try {
                    await utsendingStorage.markerBesvart(utsendingAuth.batchId, utsendingAuth.mottaker, skjemaId);
                } catch (e) {
                    context.log(`utsending: kunne ikke markere besvart — ${e.message}`);
                }
            }

            // Varsling ved innsending. Fire-and-forget så feil i SMTP ikke
            // feiler hovedhandlingen.
            //
            // `erInnsending` ble regnet ut før skip-logikken. Et skjema uten
            // behandlingssteg — eller der alle steg ble hoppet over — står her
            // med status 5, men er like fullt nettopp sendt inn og skal ha
            // kvittering. Fram til nå falt de ut av testen på status 2 og fikk
            // ingen varsling i det hele tatt.
            const gikkTilBehandling = skjemaKlartekst.Skjema_status === 2 && (erNytt || (eksisterende?.Skjema_status || 0) !== 2);
            const bleFerdigVedInnsending = erInnsending && skjemaKlartekst.Skjema_status === 5;
            if (gikkTilBehandling || bleFerdigVedInnsending) {
                const st = await skjemaStorage.hentSkjematype(skjematypeId);
                const skjematype = st?.JSON || {};
                const alleAktive = beregnAktiveSteg(skjemaKlartekst);
                // Utsendingssteg varsles ikke — de utføres etter varslingene.
                const utsendinger = alleAktive.filter(utsendingSteg.erUtsendingssteg);
                const aktive = alleAktive.filter(s => !utsendingSteg.erUtsendingssteg(s));
                const varslOpts = { log: (m) => context.log(m), request };

                // Splitt aktive: eksterne flyt-steg vs vanlige (som får varsling)
                const flytSteg = aktive.filter(s => (s.Flyt_url || '').trim());
                const vanligeSteg = aktive.filter(s => !(s.Flyt_url || '').trim());

                // Ferdigvarslingen sendes når skjemaet er ferdig i det det sendes
                // inn — alle steg hoppet over, eller ingen steg i det hele tatt.
                //
                // Fram til 26.11.2026 ble den holdt tilbake for skjematyper UTEN
                // steg, med kvitteringens Kopi som kanalen der. Editoren lot den
                // likevel slås på, uten å si fra, og den som hadde slått den på
                // fikk ingenting. Er den slått på, er det fordi noen vil ha den:
                // egne mottakere og egen tekst, ikke den samme e-posten to ganger.

                const log = (m) => context.log(m);
                log(`innsending: varsler ${vanligeSteg.length} aktive steg`
                    + `${flytSteg.length ? `, ${flytSteg.length} eksterne flyt-steg` : ''}`);
                const varslinger = [
                    varsling.sendInnsenderKvittering(skjemaKlartekst, skjematype, varslOpts),
                    ...(bleFerdigVedInnsending
                        ? [varsling.sendFerdigVarsling(skjemaKlartekst, skjematype, varslOpts)]
                        : []),
                    varsling.sendVarslingAktiveSteg(skjemaKlartekst, skjematype, vanligeSteg, varslOpts),
                    ...flytSteg.map(s => kallEksternFlyt(s.Flyt_url, skjemaKlartekst, s, log)),
                    oppdaterSPListe(skjemaKlartekst, skjematype, log)
                ];
                // Samme grunn som i beslutningsveien — se lib/bakgrunn.js.
                await startBakgrunnsjobb(
                    () => varsling.loggVarslingsutfall(varslinger, log, 'innsending'),
                    { log, navn: 'varsling (innsending)' }
                );
                if (utsendinger.length) {
                    await startBakgrunnsjobb(
                        () => kjorUtsendingssteg(skjemaKlartekst, utsendinger, request, context),
                        { log, navn: 'utsendingssteg (innsending)' }
                    );
                }
            } else {
                // DEN TAUSE TREDJE SAKEN. Et lagret skjema som ikke gikk til
                // behandling varsler ingen — og sa det ikke. «Jeg lagret, og
                // det kom ingen e-post» er da umulig å skille fra «kallet
                // feilet». Én linje, med begge statusene i seg.
                context.log(`lagring: ingen varsling — status ${skjemaKlartekst.Skjema_status}`
                    + `, var ${erNytt ? '(nytt)' : (eksisterende?.Skjema_status ?? '(ukjent)')}`
                    + `, innsending=${erInnsending}`);
            }

            // En ekstern som nettopp sendte inn, sendes videre til
            // kvitteringen — uten innlogging, og OTP-tokenet følger ikke med
            // til en ny side. Sak-tokenet gjør det: kvitteringen, samtalen og
            // «Se skjemaet» virker da med én gang, ikke først når e-posten
            // kommer. Samme token som e-posten bærer, se lib/sak-token.js.
            //
            // Feltet settes alltid: null betyr «innlogget, eller ikke
            // innsendt», ikke «koden er gammel».
            let sakTokenSvar = null;
            if ((eksternAuth || utsendingAuth || sakAuth) && Number(skjemaData.Skjema_status) >= 2) {
                try {
                    sakTokenSvar = sakToken.utsted({ skjematypeId, skjemaId, mottaker: skjemaData.Innsender_Epost });
                } catch (e) {
                    context.log(`skjemaer POST: kunne ikke lage sak-token for ${skjemaId} — ${e.message}`);
                }
            }

            return {
                jsonBody: {
                    status: 'ok',
                    Skjema_id: skjemaId,
                    Skjematype_id: skjematypeId,
                    SakToken: sakTokenSvar
                }
            };
        } catch (e) {
            context.log('skjemaer POST FEIL:', e.message, e.stack);
            return { status: 500, jsonBody: { status: 'feil', melding: e.message } };
        }
    }
});

app.http('listSkjemaer', {
    methods: ['GET'],
    authLevel: 'anonymous',
    route: 'skjema-liste/{skjematypeId}',
    handler: async (request, context) => {
        const upn = hentInnloggetUpn(request);
        if (!upn) return { status: 401, jsonBody: { status: 'feil', melding: 'Ikke innlogget' } };

        try {
            const skjematypeId = request.params.skjematypeId;

            // Kun eiere (eller admin) kan liste alle skjemaer for en type
            const erEier = await harEierTilgang(skjematypeId, upn, request);
            if (!erEier) return { status: 403, jsonBody: { status: 'avvist', melding: 'Krever eier-tilgang' } };

            // Hvilke felter trenger svar-verdi i lista?
            //
            // To grunner, og de er uavhengige: feltet er filtrerbart (register-
            // filtrene), eller det skal stå i oversiktskolonna. Begge hentes
            // ut i `FilterSvar`, så lista kan både filtrere og tegne.
            const st = await skjemaStorage.hentSkjematype(skjematypeId);
            const filterFelt = []; // [{sekNr, feltNrPadded}]
            for (const s of (st?.JSON?.Seksjoner || [])) {
                for (const f of (s.Felter || [])) {
                    if ((f.Filtrerbar || f.Filtrerbar_i_register) && f.Type !== 'Informasjon') {
                        filterFelt.push({
                            sekNr: String(s.Seksjon_nummer),
                            feltNrPadded: String(f.Nummer).padStart(2, '0')
                        });
                    }
                }
            }
            // Oversiktskolonna. Regelen bor i lib/listekolonne.js, med en kopi
            // i frontend/js — registeret må lese de samme feltene som serveren
            // sender, ellers tegner lista tomt uten å si fra.
            for (const k of listekolonner(st?.JSON)) {
                if (filterFelt.some(f => `${f.sekNr}-${f.feltNrPadded}` === k.nokkel)) continue;
                filterFelt.push({ sekNr: k.sekNr, feltNrPadded: k.feltNrPadded });
            }

            // Rask sti: hopper over JSON-parse + ekspandering + dekryptering og
            // returnerer bare metadata-kolonnene fra tabellen.
            //
            // Den kan BARE brukes når lista ikke trenger noe som ligger i
            // JSON-en. Behandlingssteg gjør at den gjør det: både
            // «under behandling» og utfallet på siste steg utledes av
            // `Behandling`, som metadata-raden ikke har. Til 06.10.2026 ble den
            // raske stien brukt likevel, og `UnderBehandling` kom aldri med —
            // et skjema midt i behandling sto som «Innsendt» i registeret, uten
            // at noe sa fra.
            //
            // Prisen er at skjematyper MED behandling alltid leser JSON for
            // lista. Det er en reell kostnad på en stor skjematype, og den tas
            // med vitende vilje: en status som er stille feil er verre enn en
            // liste som er tregere.
            const harBehandling = Array.isArray(st?.JSON?.Behandling) && st.JSON.Behandling.length > 0;
            if (filterFelt.length === 0 && !harBehandling) {
                const raskListe = await forekomstStorage.hentMetadataForType(skjematypeId);
                raskListe.sort((a, b) => (b.Sist_endret || '').localeCompare(a.Sist_endret || ''));
                return { jsonBody: raskListe };
            }

            // Full sti: filterFelt finnes → last JSON og ekspander + evt. dekrypter
            const alle = await forekomstStorage.hentAlleSkjemaerForType(skjematypeId);

            // Uttrekket bor i lib/listekolonne.js — behandlelista bruker det samme.
            const hentFilterSvar = (sk) => svarForFelter(sk, filterFelt);

            // Dekrypter kun hvis lista trenger FilterSvar (unngår kostnad når ingen filter-felt)
            // og bare for skjemaer som faktisk er krypterte.
            const trengerDekrypt = filterFelt.length > 0 && alle.some(s => s?.Kryptert);
            const nokkelForType = trengerDekrypt ? await nokkelStorage.hentNokkel(skjematypeId) : null;
            function dekrypterIList(s) {
                if (!s?.Kryptert || !nokkelForType) return s;
                try { return kryptering.dekrypterSkjema(s, nokkelForType); }
                catch (_) { return s; }
            }

            // Kompakt liste — feltene registeret trenger for kolonner + filter-svar
            const liste = alle.map(sRå => {
                const s = filterFelt.length > 0 ? dekrypterIList(sRå) : sRå;
                return {
                    Skjema_id: s.Skjema_id,
                    Skjematype_id: s.Skjematype_id,
                    Skjema_navn: s.Skjema_navn || '',
                    Innsender_Epost: s.Innsender_Epost || s.Innsender_epost || '',
                    Skjema_status: s.Skjema_status || 0,
                    // Lista er kompakt og bærer ikke Behandling, men registeret
                    // skal kunne skille «innsendt» fra «under behandling» — og
                    // det er nettopp i en oversikt den forskjellen betyr noe.
                    UnderBehandling: noenStegErBehandlet(s),
                    // Utfallet på siste avgjorte steg — det registeret filtrerer
                    // på. Samme funksjon som datauttrekket bruker; den kjenner
                    // både standardmodus og «alle må avgjøre», og leser teksten
                    // ut av Beslutningsvalg i stedet for å vise tallet.
                    //
                    // Bare tekst og stegnavn: `av`, `dato` og `kommentar` hører
                    // hjemme i detaljpanelet, og 270 rader skal ikke bære dem.
                    Beslutning: (() => {
                        const sb = sisteBeslutning(s);
                        return sb ? { tekst: sb.tekst, steg: sb.steg } : null;
                    })(),
                    Opprettet: s.Opprettet || s.OpprettetDato || '',
                    Sist_endret: s.Sist_endret || s.Oppdatert || '',
                    FilterSvar: filterFelt.length > 0 ? hentFilterSvar(s) : undefined
                };
            });

            // Nyeste først
            liste.sort((a, b) => (b.Sist_endret || '').localeCompare(a.Sist_endret || ''));

            return { jsonBody: liste };
        } catch (e) {
            context.log('skjemaer/liste FEIL:', e.message, e.stack);
            return { status: 500, jsonBody: { status: 'feil', melding: e.message } };
        }
    }
});

app.http('slettSkjema', {
    methods: ['DELETE'],
    authLevel: 'anonymous',
    route: 'skjemaer/{skjematypeId}/{skjemaId}',
    handler: async (request, context) => {
        const upn = hentInnloggetUpn(request);
        if (!upn) return { status: 401, jsonBody: { status: 'feil', melding: 'Ikke innlogget' } };

        try {
            const { skjematypeId, skjemaId } = request.params;
            const skjema = await forekomstStorage.hentSkjema(skjemaId, skjematypeId);
            if (!skjema) return { status: 404, jsonBody: { status: 'feil', melding: 'Skjema ikke funnet' } };

            // Kun eier, admin eller innsender selv kan slette
            const upnLower = upn.toLowerCase();
            const erInnsender = (skjema.Innsender_Epost || '').toLowerCase() === upnLower;
            if (!erInnsender && !erAdmin(request)) {
                const erEier = await harEierTilgang(skjematypeId, upn, request);
                if (!erEier) return { status: 403, jsonBody: { status: 'avvist', melding: 'Ingen tilgang' } };
            }

            const slettet = await forekomstStorage.slettSkjema(skjemaId, skjematypeId);
            if (!slettet) return { status: 404, jsonBody: { status: 'feil', melding: 'Skjema ikke funnet' } };

            // Slett også alle vedlegg for skjemaet (best-effort)
            try {
                const antall = await vedleggStorage.slettAlleVedleggForSkjema(skjematypeId, skjemaId);
                if (antall > 0) context.log(`skjemaer DELETE: ryddet ${antall} vedlegg for ${skjemaId}`);
            } catch (e) {
                context.log(`skjemaer DELETE: kunne ikke rydde vedlegg for ${skjemaId}: ${e.message}`);
            }

            context.log(`skjemaer DELETE: ${upn} slettet ${skjemaId} (type ${skjematypeId})`);
            hendelser.logg({
                Type: 'skjema.slett', Aktor: upn,
                ObjektType: 'skjema', ObjektId: skjemaId,
                Melding: `Slettet skjema`, Detaljer: { skjematypeId }
            });
            return { jsonBody: { status: 'ok' } };
        } catch (e) {
            context.log('skjemaer DELETE FEIL:', e.message, e.stack);
            return { status: 500, jsonBody: { status: 'feil', melding: e.message } };
        }
    }
});

app.http('hentSkjema', {
    methods: ['GET'],
    authLevel: 'anonymous',
    route: 'skjemaer/{skjematypeId}/{skjemaId}',
    handler: async (request, context) => {
        try {
            const { skjematypeId, skjemaId } = request.params;
            let skjema = await forekomstStorage.hentSkjema(skjemaId, skjematypeId);
            if (!skjema) return { status: 404, jsonBody: { status: 'feil', melding: 'Skjema ikke funnet' } };

            let upn = hentInnloggetUpn(request);
            // Den tilgangssjekkene ser. Byttes når identiteten kommer fra en
            // sak-lenke — se utenSwaRoller i lib/auth.js.
            let tilgangsKilde = request;

            // Ekstern innsender med lenke fra e-posten (sak-token). Tokenet er
            // bundet til denne saken og denne innsenderen, og sjekkes mot
            // saken. Er det gyldig, leses saken som innsenderen ville lest den
            // innlogget: samme vei videre, så dekryptering, skjulte interne
            // innlegg og behandlernavn kommer fra den samme koden.
            if (velgAuthvei(request, upn) === 'sak') {
                const sak = autentiserSak(request, skjematypeId, skjemaId, skjema);
                if (!sak.ok) return { status: sak.status, jsonBody: { status: 'feil', melding: sak.melding } };
                upn = sak.mottaker;
                tilgangsKilde = utenSwaRoller(request);
            }

            // Ekstern-tilgang via OTP-token. Tokenet går foran en eventuell
            // SWA-cookie — se harOtpToken.
            if (velgAuthvei(request, upn) === 'ekstern') {
                const eksternAuth = await autentiserEkstern(request, skjematypeId);
                if (!eksternAuth.ok && !upn) {
                    return { status: 401, jsonBody: { status: 'feil', melding: eksternAuth.melding || 'Ikke innlogget' } };
                }
                if (eksternAuth.ok) {
                    const innsenderId = eksternInnsenderUpn(eksternAuth.mottaker, eksternAuth.kanal);
                    const eksistInns = (skjema.Innsender_Epost || skjema.Innsender_epost || '').toLowerCase();
                    if (eksistInns === innsenderId.toLowerCase()) {
                        // Ekstern får skjemaet dekryptert (uten behandler-info-berikelse)
                        skjema = await dekrypterHvisKryptert(skjema, skjematypeId, context);
                        return { jsonBody: skjema };
                    }
                    // Ikke den eksternes eget skjema. Er brukeren også innlogget,
                    // avgjøres tilgangen av de vanlige reglene nedenfor.
                    if (!upn) {
                        return { status: 403, jsonBody: { status: 'avvist', melding: 'Ikke ditt skjema' } };
                    }
                }
            }

            // Tilgang: admin, eier, innsender selv, ELLER behandler på ET STEG
            //   — aktivt eller ikke.
            const upnLower = upn.toLowerCase();
            const erInnsender = (skjema.Innsender_Epost || '').toLowerCase() === upnLower;

            // Hvilke AKTIVE steg brukeren er behandler for. Dette er hva hen kan
            // handle på nå, og sendes med som `_mineStegNumre` så frontend
            // slipper rolle-oppslag på sin side. Samme funksjon avgjør hvem
            // som får rette svarene (lib/skrivetilgang.js).
            const mineStegNumre = await mineAktiveSteg(skjema, upn);

            // Tilgang er et videre spørsmål enn «kan handle nå».
            //
            // Fram til 05.10.2026 ga bare AKTIVE steg tilgang. Følgen var at en
            // behandler mistet saken i det den ble ferdig: hen kunne verken se
            // hva hen selv hadde bestemt, åpne lenka fra e-posten eller hente
            // PDF-en. Meldt fra testing — «Ingen tilgang» på et skjema
            // behandleren nettopp var satt på.
            //
            // Det gjelder også MELLOM steg: er steg 2 blokkert av en
            // avhengighet, sto behandleren der uten innsyn i saken hen snart
            // skal avgjøre.
            //
            // Å ha vært utpekt som behandler på et steg er nok for å LESE
            // saken. Hva hen kan gjøre med den, avgjøres fortsatt av
            // mineStegNumre og av beslutningsendepunktet.
            const erBehandlerPaNoeSteg = mineStegNumre.length > 0
                || (!erInnsender && !erAdmin(tilgangsKilde) && await erBehandlerPaaNoeSteg(skjema, upn));

            let erEier = false;
            if (!erInnsender && !erAdmin(tilgangsKilde) && !erBehandlerPaNoeSteg) {
                erEier = await harEierTilgang(skjematypeId, upn, tilgangsKilde);
                if (!erEier) {
                    const melding = `Ingen tilgang til sak ${skjemaId}: du er verken innsender, eier eller behandler`;
                    // `behandling.loggAvvistTilgang` sto her uten at `behandling` var
                    // importert: en avvist sak ga ReferenceError (500), og avvisningen
                    // ble aldri logget. Funnet med no-undef 01.12.2026.
                    await loggAvvistTilgang({
                        kall: 'sak', skjematypeId, skjemaId, upn, skjema, melding, log: (m) => context.log(m)
                    });
                    return { status: 403, jsonBody: { status: 'avvist', melding } };
                }
            }

            // Dekrypter for autorisert bruker (admin/eier/innsender/behandler)
            skjema = await dekrypterHvisKryptert(skjema, skjematypeId, context);

            // Filtrer interne dialog-innlegg for innsender (uten annen rolle).
            // Samme funksjon som PDF-endepunktet bruker — regelen skal finnes
            // ett sted, ellers får de to stiene ulik oppfatning av hva
            // innsender får se. Det var nettopp det som hadde skjedd.
            const minRolle = await dialogTilgang.tilgangsRolle(skjema, skjematypeId, upn, tilgangsKilde);
            dialogTilgang.skjulInterneInnlegg(skjema, minRolle);
            // Rollen sendes med så grensesnittet slipper å gjette. Uten den
            // tilbød evaluering.html «Intern (til andre behandlere)» også til
            // innsenderen — som standardvalg — og API-et avviste innlegget med
            // 403 etter at hen hadde skrevet det ferdig.
            //
            // `?? null` er ikke pynt: JSON.stringify DROPPER egenskaper med
            // verdien undefined, og en nøkkel som mangler er umulig å skille
            // fra gammel kode som aldri satte den. Det skillet kostet en time
            // 23.09.2026 — `_minRolle` manglet i et svar der `_mineStegNumre`
            // sto rett ved siden av, og begge forklaringene var i live.
            skjema._minRolle = minRolle ?? null;

            skjema._mineStegNumre = mineStegNumre;

            // Behandlerne per steg, med navn. Oppsummeringen leste
            // `steg.Personer` direkte og viste derfor ingenting for et steg
            // med rollebasert behandler — selv om e-posten gikk til rett
            // person. Beriket her fordi rolleoppslag hører hjemme på serveren,
            // og fordi svaret skal komme fra samme funksjon som varslingen.
            //
            // Best-effort: en feilet berikelse skal ikke gjøre skjemaet
            // uleselig. Da står oppsummeringen uten navn, som før.
            //
            // Feltet settes ALLTID, også når oppslaget feiler. En stille
            // catch som lot nøkkelen forsvinne gjorde «det gikk galt» umulig
            // å skille fra «koden er ikke deployet» — og bare den ene av dem
            // er noe jeg kan rette.
            try {
                skjema._behandlere = await varsling.behandlereForVisning(skjema.Behandling);
            } catch (e) {
                context.log(`skjemaer GET: kunne ikke berike behandlere — ${e.message}`);
                skjema._behandlere = { _feil: String(e.message || e) };
            }
            return { jsonBody: skjema };
        } catch (e) {
            context.log('skjemaer GET FEIL:', e.message, e.stack);
            return { status: 500, jsonBody: { status: 'feil', melding: e.message } };
        }
    }
});

// Eksporteres for test. Rekkefølgen mellom OTP-token og SWA-cookie er lett å
// snu ved en senere opprydding, og feilen den gir viser seg bare for den som
// tester fra en innlogget nettleser — derfor er den festet i test.
// Re-eksportert for test. Selve reglene bor i lib/ekstern-auth.js.
// `lagreBeslutning` eksporteres for fristjobben (functions/behandlingsfrist.js),
// som avgjør et steg når forventet behandlingstid er ute — gjennom den SAMME
// beslutningen som en behandler treffer.
module.exports = { _harOtpToken: harOtpToken, _velgAuthvei: velgAuthvei, lagreBeslutning, avgjorSomSystem, kjorUtsendingssteg };
