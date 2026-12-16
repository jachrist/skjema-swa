/**
 * Utsending — mass-utsending av utfyllings-lenker fra PA-flyt.
 *
 *   POST /api/utsending
 *     Auth: x-flow-key (FLOW_CALLBACK_KEY) — kalles fra PA-flyt som behandlingssteg,
 *           eller autentisert admin.
 *     Body: {
 *       skjematypeId: "42",
 *       batchId: "SKJ-2026-011" | "custom-id",   // gruppe-nøkkel for status/purring
 *       senderSkjemaId?: "SKJ-2026-011",         // sporing: skjemaet som utløste utsendingen
 *       kanalHint?: "epost" | "sms",
 *       purretekst?: "...",                      // følger batchen til purre-flyten
 *       utsendingsdato?: "2026-09-01",           // appen sender denne dagen
 *       purredato?: "2026-09-08",                // én purring denne dagen
 *       avslutningsdato?: "2026-09-15",          // lenka stenges etter denne
 *       mottakere: [
 *         { mottaker: "nn@mil.no", prefilled?: { "1-01": ["Verdi"], "2-03": ["4"] } },
 *         ...
 *       ]
 *     }
 *     En prefilled-verdi kan også være en oppslags-referanse i stedet for tekst:
 *       { "1-02": { "emnebeskrivelse": "26H|CBU1503-1" } }
 *     Da lagres bare referansen, og teksten slås opp når mottakeren åpner lenka.
 *     Referansene valideres her — ukjent emne gir 400. Se lib/utsending-prefill.js.
 *     Returnerer: { batchId, lenker: [{ mottaker, url, utloper }], sendesAvAppen, planlagt }
 *
 *     Datoene er valgfrie, og uten dem oppfører batchen seg som før: kalleren
 *     sender selv, purringen følger PURRE_*-tersklene, og lenka lever til
 *     tokenet utløper. Settes `utsendingsdato`, tar cron-jobben over
 *     sendingen — da skal ikke kalleren sende i tillegg.
 *
 *   POST /api/utsending/send-forfalte
 *     Auth: admin. Sender lenker med forfalt
 *     utsendingsdato. Se handleren nederst.
 *     Med `batchId`: admin ELLER bestilleren av batchen
 *     (lib/utsending-bestiller.js). `fremskynd: true` flytter først
 *     utsendingsdatoen fram til nå — «Send nå».
 *
 *   POST /api/utsending/purre
 *     Auth: admin. Purrer ubesvarte lenker.
 *     Med `batchId`: admin eller bestilleren, og purringen er manuell — se
 *     `listPurrbareIBatch` i lib/utsending-storage.js.
 *
 *     Begge kaller varslingsflyten med samme payload, og skiller seg bare på
 *     `handling` ('sendUtsendinger' / 'purreUtsendinger'). Flyten må forgrene
 *     på det feltet. Se kallUtsendingsflyt().
 *
 *   GET /api/utsending/valider?t=TOKEN
 *     Anonymt. Verifiserer HMAC + slår opp i Utsendinger.
 *     Returnerer: { skjematypeId, mottaker, prefilled, alleredeBesvart, svarSkjemaId? }
 *
 *   GET /api/utsending/batch/{batchId}
 *     Admin eller bestilleren. Viser status per mottaker. Bestilleren ser
 *     om hver mottaker har svart, ikke svar-id-en.
 */
const { app } = require('@azure/functions');
const crypto = require('crypto');
const { hentInnloggetUpn, erAdmin, harFlytNokkel } = require('../lib/auth');
const utsendingStorage = require('../lib/utsending-storage');
const utsendingToken = require('../lib/utsending-token');
const skjemaStorage = require('../lib/skjema-storage');
const { hentOgSettFasteData } = require('../lib/faste-data');
const { fyllInnsenderdata } = require('../lib/innsenderdata');
const { hentDropdownVerdier } = require('../lib/oppslag');
const hendelser = require('../lib/hendelser-storage');
const prefill = require('../lib/utsending-prefill');
const bestiller = require('../lib/utsending-bestiller');
const utsendingOpprett = require('../lib/utsending-opprett');

// Mottakerbyggingen, flyt-kallet og `baseUrl` lå her til 17.10.2026. De bor
// nå i `lib/utsending-jobb.js`, sammen med de to døgnjobbene som bruker dem —
// en lib kan ikke importere fra `functions/`, og `baseUrl` måtte dessuten få
// en HARD SPERRE for timer-veien: uten `SWA_URL` og uten en request finnes
// ingen adresse, og e-posten ville båret døde lenker til ekte mottakere.
const {
    baseUrl, kjorSendForfalte, kjorPurring, BESKRIVELSE_MAKS
} = require('../lib/utsending-jobb');
const { stotterTimere } = require('../lib/plattform');
const { jobbForId, jobbSchedule, meldTimer } = require('../lib/jobber');

app.http('utsendingOpprett', {
    methods: ['POST'],
    authLevel: 'anonymous',
    route: 'utsending',
    handler: async (request, context) => {
        // Auth: enten flyt-nøkkel eller admin.
        //
        // Flyt-nøkkelen ble stengt 14.09.2026, i den tro at ingen flyt kalte
        // endepunktet — frontend har ingen kaller, og kjøreloggen for
        // varslingsflyten viste bare cron-jobben. Det var å lese feil logg:
        // gevinst-batchene (`gevinst-…-<skjematypeId>`) opprettes av en flyt,
        // og har `OpprettetAv: 'flyt'` på hver rad i Utsendinger. Stengingen
        // ble reversert samme dag.
        //
        // Vil noen stenge den igjen: sjekk
        // `GET /api/hendelser?type=utsending.opprett` og se på Aktor. Står det
        // `flyt` der, er endepunktet i bruk — og utfallet av å ta feil er at
        // utsendinger slutter å bli opprettet, uten at noe sier fra.
        const upn = hentInnloggetUpn(request);
        const flyt = harFlytNokkel(request);
        if (!flyt.ok && !(upn && erAdmin(request))) {
            // Manglende nøkkel på serveren er en driftsfeil, ikke et avvist
            // kall — den må være synlig i loggen. Resten av årsakene gjelder
            // kalleren og går bare i svaret.
            if (!String(process.env.FLOW_CALLBACK_KEY || '').trim()) {
                context.log('utsending: FLOW_CALLBACK_KEY env-var er ikke satt');
            }
            return {
                status: 401,
                jsonBody: {
                    status: 'feil',
                    melding: upn
                        ? `Krever admin eller gyldig x-flow-key. Innlogget som ${upn} (ikke admin). Flyt-nøkkel: ${flyt.grunn}`
                        : `Krever gyldig x-flow-key eller admin-innlogging. Flyt-nøkkel: ${flyt.grunn}`
                }
            };
        }

        try {
            const body = await request.json();
            const opprettetAv = upn || 'flyt';

            // Reglene og skrivingen bor i lib/utsending-opprett.js, sammen med
            // utsendingssteget som bruker de samme (15.12.2026).
            const { feil, data } = await utsendingOpprett.validerBestilling(body);
            if (feil) return { status: 400, jsonBody: { status: 'feil', ...feil } };

            const svar = await utsendingOpprett.opprettBatch(data, { opprettetAv, basisUrl: baseUrl(request) });
            return { jsonBody: { status: 'ok', ...svar } };
        } catch (e) {
            context.log('utsending POST FEIL:', e.message, e.stack);
            return { status: 500, jsonBody: { status: 'feil', melding: e.message } };
        }
    }
});

/**
 * POST /api/utsending/steg
 * Auth: admin. Body: { skjematypeId, skjemaId, steg }
 *
 * Kjør et utsendingssteg på nytt, når det sto igjen aktivt fordi utsendingen
 * feilet (hendelsen `utsending.steg.feil` sier hvorfor). Steget må være
 * aktivt — et steg som er utført, kjøres ikke en gang til. Se
 * lib/utsending-steg.js.
 */
app.http('utsendingStegPaaNytt', {
    methods: ['POST'],
    authLevel: 'anonymous',
    route: 'utsending/steg',
    handler: async (request, context) => {
        const upn = hentInnloggetUpn(request);
        if (!upn || !erAdmin(request)) return { status: 403, jsonBody: { status: 'avvist', melding: 'Krever admin' } };
        try {
            const body = await request.json();
            const skjematypeId = String(body?.skjematypeId || '').trim();
            const skjemaId = String(body?.skjemaId || '').trim();
            const stegNr = Number(body?.steg);
            if (!skjematypeId || !skjemaId || !stegNr) {
                return { status: 400, jsonBody: { status: 'feil', melding: 'Mangler skjematypeId, skjemaId eller steg' } };
            }
            const forekomst = require('../lib/skjema-forekomst-storage');
            const { beregnAktiveSteg } = require('../lib/behandling');
            const utsendingSteg = require('../lib/utsending-steg');
            const skjema = await forekomst.hentSkjema(skjemaId, skjematypeId);
            if (!skjema) return { status: 404, jsonBody: { status: 'feil', melding: 'Fant ikke saken' } };
            const steg = beregnAktiveSteg(skjema).find(x => Number(x.Steg) === stegNr);
            if (!steg) return { status: 409, jsonBody: { status: 'feil', melding: `Steg ${stegNr} er ikke aktivt i saken` } };
            if (!utsendingSteg.erUtsendingssteg(steg)) {
                return { status: 409, jsonBody: { status: 'feil', melding: `Steg ${stegNr} er ikke et utsendingssteg` } };
            }
            const { kjorUtsendingssteg } = require('./skjemaer');
            const [res] = await kjorUtsendingssteg(skjema, [steg], request, context);
            hendelser.logg({
                Type: 'utsending.steg.paa-nytt', Aktor: upn, ObjektType: 'skjema', ObjektId: skjemaId,
                Melding: `Kjørte steg ${stegNr} på nytt: ${res.ok ? `${res.antall} mottakere` : res.feil.join('; ')}`.slice(0, 500),
                Detaljer: { skjematypeId, steg: stegNr, ...res }
            });
            return { status: res.ok ? 200 : 422, jsonBody: { status: res.ok ? 'ok' : 'feil', ...res } };
        } catch (e) {
            context.log('utsending/steg FEIL:', e.message);
            return { status: 500, jsonBody: { status: 'feil', melding: e.message } };
        }
    }
});

/**
 * POST /api/utsending/for-meg
 * Auth: authenticated. Aksepterer kun oppretting av token der mottaker = innlogget bruker.
 * Brukbart for editor/gevinstoppfølging der vi trenger prefylt lenke til pålogget bruker
 * uten å kreve admin/x-flow-key.
 *
 * Body: { skjematypeId, batchId?, prefilled? }
 * Returnerer: { batchId, mottaker, url, utloper }
 */
app.http('utsendingForMeg', {
    methods: ['POST'],
    authLevel: 'anonymous',
    route: 'utsending/for-meg',
    handler: async (request, context) => {
        const upn = hentInnloggetUpn(request);
        if (!upn) return { status: 401, jsonBody: { status: 'feil', melding: 'Ikke innlogget' } };

        try {
            const body = await request.json();
            const skjematypeId = String(body.skjematypeId || '').trim();
            if (!skjematypeId) return { status: 400, jsonBody: { status: 'feil', melding: 'Mangler skjematypeId' } };
            const prefilled = body?.prefilled && typeof body.prefilled === 'object' ? body.prefilled : null;
            if (prefilled) {
                const feil = await prefill.validerOppslag(prefilled);
                if (feil.length > 0) {
                    return { status: 400, jsonBody: { status: 'feil', melding: `Ugyldig prefilled-oppslag: ${feil.join('; ')}` } };
                }
            }
            // Idempotent batchId per (upn, skjematypeId, evt. custom-suffix) så vi ikke
            // fyller storage med duplikater ved gjentatte editor-loads.
            const suffix = String(body.batchId || 'for-meg').trim();
            const batchId = `${suffix}-${upn}-${skjematypeId}`.toLowerCase();
            // Idempotent: gjenbruk jti hvis raden finnes, ellers generer ny.
            // Da forblir URL stabil på tvers av editor-loads.
            const eksist = await utsendingStorage.hent(batchId, upn);
            let jti;
            if (eksist && !eksist.SvarSkjemaId) {
                jti = eksist.Jti;
                // Oppdater prefilled hvis endret
                await utsendingStorage.opprett({
                    batchId, mottaker: upn, skjematypeId, jti, prefilled,
                    kanalHint: 'epost', senderSkjemaId: '', opprettetAv: upn,
                    // En lenke i editoren, ikke en utsending — purres ikke.
                    ikkePurr: true
                });
            } else {
                jti = crypto.randomBytes(8).toString('hex');
                await utsendingStorage.opprett({
                    batchId, mottaker: upn, skjematypeId, jti, prefilled,
                    kanalHint: 'epost', senderSkjemaId: '', opprettetAv: upn,
                    // En lenke i editoren, ikke en utsending — purres ikke.
                    ikkePurr: true
                });
            }
            const token = utsendingToken.utsted({ batchId, mottaker: upn, skjematypeId, jti });
            const b = baseUrl(request);
            const url = `${b}/index.html?utsending=${encodeURIComponent(token)}`;
            const v = utsendingToken.valider(token);
            return { jsonBody: { status: 'ok', batchId, mottaker: upn, url, utloper: v.utloper } };
        } catch (e) {
            context.log('utsending/for-meg FEIL:', e.message);
            return { status: 500, jsonBody: { status: 'feil', melding: e.message } };
        }
    }
});

app.http('utsendingValider', {
    methods: ['GET'],
    authLevel: 'anonymous',
    route: 'utsending/valider',
    handler: async (request, context) => {
        try {
            const url = new URL(request.url);
            const token = url.searchParams.get('t') || '';
            const v = utsendingToken.valider(token);
            if (!v.gyldig) return { status: 401, jsonBody: { status: 'feil', melding: v.melding } };

            const post = await utsendingStorage.hent(v.batchId, v.mottaker);
            if (!post) return { status: 404, jsonBody: { status: 'feil', melding: 'Utsending ikke funnet' } };
            if (post.Jti !== v.jti) return { status: 401, jsonBody: { status: 'feil', melding: 'Token matcher ikke lagret jti (kan være erstattet)' } };

            // En mottaker som er ansatt eller student, svarer som seg selv
            // (lib/utsending-mottakertype.js). Lenka alene er ikke nok: uten
            // innlogging sender 401 nettleseren til innloggingen og tilbake
            // hit (js/api-client.js). Før noe annet, også før «allerede
            // besvart», så en videresendt lenke ikke sier noe om saken.
            const innlogget = utsendingToken.innloggetMottaker(post, hentInnloggetUpn(request));
            if (!innlogget.ok) return { status: innlogget.status, jsonBody: { status: 'feil', kreverInnlogging: true, melding: innlogget.melding } };
            const upn = post.Innlogging === true ? innlogget.upn : null;

            // Fristen er ute. 410 Gone framfor 401 — lenka var gyldig, den
            // gjelder bare ikke lenger, og frontend skal vise fristen.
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

            // Beriker med skjematype (samme berikning som publikum-endepunktet)
            // så frontend slipper ekstra kall og trenger ikke EksternTilgang=true.
            let skjematype = null;
            try {
                const st = await skjemaStorage.hentSkjematype(post.SkjematypeId);
                if (st?.JSON) {
                    skjematype = await hentOgSettFasteData(
                        st.JSON,
                        (dk, fb, fo, fv) => hentDropdownVerdier(dk, fb, fo, fv, (m) => context.log('oppslag: ' + m)),
                        upn,
                        (m) => context.log('faste-data: ' + m)
                    );
                    // En ekstern mottaker er ingen innlogging: ingen
                    // opplysninger. En innlogget får sine egne.
                    skjematype = await fyllInnsenderdata(skjematype, upn);
                }
            } catch (e) {
                context.log('utsending/valider: kunne ikke hente skjematype — ' + e.message);
            }

            // Referanser slås opp her, når skjemaet faktisk åpnes — se
            // lib/utsending-prefill.js. Et forhåndsutfylt nedtrekk får
            // verdien sin blant valgene, ellers står det tomt.
            const prefilled = await prefill.resolverPrefilled(post.Prefilled || null, (m) => context.log(m));
            try {
                skjematype = await prefill.sikreForhandsvalg(skjematype, prefilled);
            } catch (e) {
                context.log('utsending/valider: forhåndsvalgene kunne ikke legges til — ' + e.message);
            }

            return {
                jsonBody: {
                    status: 'ok',
                    skjematypeId: post.SkjematypeId,
                    mottaker: post.Mottaker,
                    innlogging: post.Innlogging === true,
                    prefilled,
                    alleredeBesvart: !!post.SvarSkjemaId,
                    svarSkjemaId: post.SvarSkjemaId || null,
                    utloper: v.utloper,
                    skjematype
                }
            };
        } catch (e) {
            context.log('utsending/valider FEIL:', e.message, e.stack);
            return { status: 500, jsonBody: { status: 'feil', melding: e.message } };
        }
    }
});

/**
 * POST /api/utsending/purre — kalles av timeren (samme jobb) eller admin.
 * Auth: admin.
 *
 * Går gjennom alle ubesvarte utsendinger som ikke ble purret nylig, kaller
 * flyten med batch av mottakere, og markerer hver som purret. Ruta VENTER på
 * jobben (den har alltid gjort det), men en feil i PA feiler den ikke:
 * mottakerne markeres likevel, så vi ikke purrer på nytt dagen etter.
 *
 * Body (valgfritt):
 *   { batchId?: "...",      // hvis satt: purr KUN denne batchen (manuell trigger)
 *     purretekst?: "..." }  // overstyrer teksten batchen ble opprettet med
 *
 * Payload til PA-flyten — ett kall per kjøring, flyten løkker selv:
 *   {
 *     handling: 'purreUtsendinger',
 *     mottakere: [{
 *       mottaker, url, batchId, skjematypeId,
 *       skjemanavn,                 // slått opp nå, ikke frosset ved utsending
 *       skjemabeskrivelse,          // Skjemaforklaring, kuttet ved 1000 tegn
 *       skjemabeskrivelseFormat,    // "Tekst" | "HTML"
 *       purretekst,                 // '' hvis ingen er satt
 *       avslutningsdato,            // '' hvis batchen ikke har frist
 *       kanal, dagerSiden
 *     }]
 *   }
 *
 * Utsendingsjobben sender nøyaktig samme form, bare med
 * handling: 'sendUtsendinger'.
 *
 * Returnerer: { antallPurret, antallHoppetOver, feil? }
 */
app.http('utsendingPurre', {
    methods: ['POST'],
    authLevel: 'anonymous',
    route: 'utsending/purre',
    handler: async (request, context) => {
        // Uten batch: bare admin («Kjør nå») — timeren kaller jobben direkte.
        // Med batch: admin eller bestilleren, og purringen er manuell.
        const upn = hentInnloggetUpn(request);
        const body = await request.json().catch(() => ({}));
        const batchFilter = String(body?.batchId || '').trim();
        if (batchFilter) {
            const t = await bestiller.batchTilgang(request, batchFilter);
            if (!t.ok) return { status: t.status, jsonBody: { status: 'feil', melding: t.melding } };
        } else if (!(upn && erAdmin(request))) {
            return { status: 401, jsonBody: { status: 'feil', melding: 'Krever admin' } };
        }

        // Overstyrer batchens egen purretekst — nyttig sammen med batchId
        // når én bestemt gruppe skal purres med en annen ordlyd.
        const tekstOverstyring = String(body?.purretekst || '').trim().slice(0, BESKRIVELSE_MAKS);

        // Bokføringen bor i jobbmodulen, slik at timeren i dev og denne veien
        // gir admin-panelet SAMME bilde av samme kjøring.
        const res = await kjorPurring({
            kilde: upn, batchFilter, tekstOverstyring, manuell: !!batchFilter, request,
            log: (m) => context.log(m)
        });

        // Utfall → HTTP-status, ett sted. 502 når kallet aldri nådde fram er
        // ikke kosmetikk: cron-jobben blir rød, og en purring som ikke ble
        // sendt skal ikke se ut som en vellykket kjøring.
        const { utfall, ...kropp } = res;
        // Bryteren står: 200, men ikke «ok» — panelet og cron-loggen skal se
        // at ingenting gikk ut.
        if (utfall === 'deaktivert') return { jsonBody: { status: 'deaktivert', ...kropp } };
        if (utfall === 'kom-ikke-fram') return { status: 502, jsonBody: { status: 'feil', ...kropp } };
        if (utfall === 'feil') return { status: 500, jsonBody: { status: 'feil', ...kropp } };
        return { jsonBody: { status: 'ok', ...kropp } };
    }
});

app.http('utsendingBatchStatus', {
    methods: ['GET'],
    authLevel: 'anonymous',
    route: 'utsending/batch/{batchId}',
    handler: async (request, context) => {
        try {
            const batchId = request.params.batchId;
            const t = await bestiller.batchTilgang(request, batchId);
            if (!t.ok) return { status: t.status, jsonBody: { status: 'feil', melding: t.melding } };
            return {
                jsonBody: {
                    status: 'ok',
                    batchId,
                    ...bestiller.oppsummer(t.rader),
                    bestilling: t.bestilling,
                    admin: t.admin,
                    rader: t.admin ? t.rader : t.rader.map(bestiller.radForBestiller)
                }
            };
        } catch (e) {
            context.log('utsending/batch FEIL:', e.message, e.stack);
            return { status: 500, jsonBody: { status: 'feil', melding: e.message } };
        }
    }
});

/**
 * POST /api/utsending/send-forfalte — kalles av timeren (samme jobb) eller
 * admin. Auth: admin.
 *
 * Sender ut lenker for batcher der utsendingsdatoen er passert, og markerer
 * dem som sendt. Speiler purre-jobben, med én forskjell: purringen markerer
 * som purret også når flyten kom fram og så feilet, for å slippe å spamme
 * dagen etter. Her ville det samme betydd at mottakeren aldri fikk lenka.
 * Derfor settes Sendt bare når flyten faktisk tok imot kallet — feiler den,
 * prøves de samme radene på nytt neste døgn.
 *
 * Nådde kallet ALDRI fram, markerer ingen av dem noe. Se lib/flyt-utfall.js.
 *
 * Payload til VARSLING_FLOW_URL:
 *   { handling: 'sendUtsendinger', mottakere: [ ...samme form som purringen ] }
 *
 * Returnerer: { antallSendt, antallKandidater, feil? }
 */
app.http('utsendingSendForfalte', {
    methods: ['POST'],
    authLevel: 'anonymous',
    route: 'utsending/send-forfalte',
    handler: async (request, context) => {
        // Uten batch: bare admin («Kjør nå») — timeren kaller jobben direkte.
        // Med batch: admin eller bestilleren.
        const upn = hentInnloggetUpn(request);
        const body = await request.json().catch(() => ({}));
        const batchFilter = String(body?.batchId || '').trim();
        if (batchFilter) {
            const t = await bestiller.batchTilgang(request, batchFilter);
            if (!t.ok) return { status: t.status, jsonBody: { status: 'feil', melding: t.melding } };
        } else if (!(upn && erAdmin(request))) {
            return { status: 401, jsonBody: { status: 'feil', melding: 'Krever admin' } };
        }
        // «Send nå»: bare for én batch, og bare fram i tid — se fremskynd().
        let fremskyndet = 0;
        if (batchFilter && body?.fremskynd === true) {
            fremskyndet = await utsendingStorage.fremskynd(batchFilter);
            if (fremskyndet) {
                hendelser.logg({
                    Type: 'utsending.fremskynd', Aktor: upn,
                    ObjektType: 'utsending', ObjektId: batchFilter,
                    Melding: `Utsendingsdatoen flyttet til nå for ${fremskyndet} mottaker${fremskyndet === 1 ? '' : 'e'}`,
                    Detaljer: { batchId: batchFilter, antall: fremskyndet }
                });
            }
        }

        const res = await kjorSendForfalte({
            kilde: upn, batchFilter, request, log: (m) => context.log(m)
        });

        // Samme kart som purringen, med én ekstra: 503 når flyt-adressen
        // mangler. Den skiller «vi klarte ikke å sende» fra «vi er ikke satt
        // opp til å sende», og de to krever ulik handling.
        const { utfall, ...kropp } = { ...res, fremskyndet };
        if (utfall === 'deaktivert') return { jsonBody: { status: 'deaktivert', ...kropp } };
        if (utfall === 'mangler-flyt') return { status: 503, jsonBody: { status: 'feil', ...kropp } };
        if (utfall === 'flyt-feilet') return { status: 502, jsonBody: { status: 'feil', ...kropp } };
        if (utfall === 'feil') return { status: 500, jsonBody: { status: 'feil', ...kropp } };
        return { jsonBody: { status: 'ok', ...kropp } };
    }
});

// ==================== TIMER-TRIGGERE (steg 5) ====================
//
// To jobber, to registreringer, samme vakt som alle de andre. Tidspunktene
// står i lib/jobber.js.
//
// **DISSE SENDER TIL EKSTERNE MOTTAKERE**, og timeren har ingen request. Uten
// `SWA_URL` kaster `baseUrl()` FØR noe sendes — se sperren i
// lib/utsending-jobb.js. Utfallet blir da «feil» med årsaken i statusraden,
// og ingen e-post med døde lenker går ut.
if (stotterTimere()) {
    const sendJobb = jobbForId('send-utsendinger');
    const sendValgt = jobbSchedule(sendJobb);
    if (sendValgt.avvist) console.warn(`send-utsendinger-timer: avviste «${sendValgt.avvist}» — ${sendValgt.grunn}`);
    else if (sendValgt.kilde !== 'standard') console.log(`send-utsendinger-timer: schedule fra ${sendValgt.kilde}: ${sendValgt.schedule}`);

    meldTimer('send-utsendinger', 'sendUtsendingerTimer', sendValgt.schedule);
    app.timer('sendUtsendingerTimer', {
        schedule: sendValgt.schedule,
        handler: async (timer, context) => {
            const log = (m) => context.log(m);
            if (timer?.isPastDue) log('send-utsendinger-timer: forsinket kjøring');
            await kjorSendForfalte({ kilde: 'timer', log });
        }
    });

    const purreJobb = jobbForId('purre-utsendinger');
    const purreValgt = jobbSchedule(purreJobb);
    if (purreValgt.avvist) console.warn(`purre-utsendinger-timer: avviste «${purreValgt.avvist}» — ${purreValgt.grunn}`);
    else if (purreValgt.kilde !== 'standard') console.log(`purre-utsendinger-timer: schedule fra ${purreValgt.kilde}: ${purreValgt.schedule}`);

    meldTimer('purre-utsendinger', 'purreUtsendingerTimer', purreValgt.schedule);
    app.timer('purreUtsendingerTimer', {
        schedule: purreValgt.schedule,
        handler: async (timer, context) => {
            const log = (m) => context.log(m);
            if (timer?.isPastDue) log('purre-utsendinger-timer: forsinket kjøring');
            await kjorPurring({ kilde: 'timer', log });
        }
    });
}
