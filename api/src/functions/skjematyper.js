/**
 * Skjematype-endepunkter.
 *
 *   GET  /api/skjematyper           — mine skjematyper (filtrert på tilgang)
 *   GET  /api/skjematyper/:id       — hent én skjematype (må ha tilgang)
 *   POST /api/skjematyper           — opprett/oppdater (admin only)
 *   GET  /api/skjematyper/:id/kan-svare — har jeg svar igjen på denne?
 *   GET  /api/skjematyper/:id/diagnose  — hva vil feile når den brukes?
 *
 * Auth via SWA — bruker plukkes fra x-ms-client-principal-header.
 */
const { app } = require('@azure/functions');
const { hentInnloggetUpn, erAdmin } = require('../lib/auth');
const skjemaStorage = require('../lib/skjema-storage');
const { filtrerTyperPåTilgang, lagTilgangsCache } = require('../lib/tilgang');
const { hentOgSettFasteData } = require('../lib/faste-data');
const { fyllInnsenderdata } = require('../lib/innsenderdata');
const { hentDropdownVerdier } = require('../lib/oppslag');
const periode = require('../lib/periode');
const { erTilgjengeligNaa } = periode;
const rollerStorage = require('../lib/roller-storage');
const hendelser = require('../lib/hendelser-storage');
const pakke = require('../lib/skjematype-pakke');
const { miljonavn } = require('../lib/plattform');
const gevinstSjekk = require('../lib/gevinst-sjekk');
const forekomstStorage = require('../lib/skjema-forekomst-storage');
const utsendingSteg = require('../lib/utsending-steg');
const svarReparasjon = require('../lib/svar-reparasjon');
const svargrense = require('../lib/svargrense');
const diagnose = require('../lib/skjematype-diagnose');
const { kallDiagnoseFlyt, miljo } = require('../lib/flyt-kaller');
const { velgAuthvei, autentiserEkstern, eksternInnsenderUpn } = require('../lib/ekstern-auth');
// Modulobjekt, ikke destrukturert: testen bytter ut begge for aa slippe en
// ekte lagringskonto. Destrukturert ville stubben vaert virkningslos.
const behandling = require('../lib/behandling');

async function nesteSkjematypeId() {
    const alle = await skjemaStorage.hentAlleSkjematyper();
    let max = 0;
    for (const st of alle) {
        const n = parseInt(st.id, 10);
        if (!isNaN(n) && n > max) max = n;
    }
    return String(max + 1);
}

/**
 * Er brukeren behandler i dette ene skjemaet — på et hvilket som helst steg?
 *
 * Behandleren må få lese skjematypens definisjon for å kunne se skjemaet hun
 * skal behandle — men bare den definisjonen, og bare fordi hun har et konkret
 * skjema. Uten skjemaet i hånden gir dette ingen tilgang.
 *
 * SAMME REGEL SOM `hentSkjema` i skjemaer.js: `erBehandlerPaaNoeSteg`, ikke
 * en kopi. Til 03.11.2026 krevde denne et AKTIVT steg, mens `hentSkjema` siden
 * 05.10.2026 har godtatt ethvert steg. Behandlingssiden henter begge, så når
 * steget var avgjort — eller blokkert av en avhengighet — slapp skjemaet
 * gjennom og definisjonen ikke, og siden sa «Kunne ikke hente skjemaet:
 * Ingen tilgang» på lenka behandleren nettopp hadde fått.
 */
async function erBehandlerPaaSkjema(skjematypeId, skjemaId, upn) {
    try {
        const skjema = await forekomstStorage.hentSkjema(skjemaId, skjematypeId);
        if (!skjema) return false;
        return await behandling.erBehandlerPaaNoeSteg(skjema, upn);
    } catch (_) {
        // Et oppslag som feiler skal ikke gi tilgang.
        return false;
    }
}

async function harEierPåType(skjematypeId, upn, request) {
    if (erAdmin(request)) return true;
    const st = await skjemaStorage.hentSkjematype(skjematypeId);
    if (!st) return false;
    const treff = await filtrerTyperPåTilgang([st], upn, 'Eiere');
    return treff.length > 0;
}

/**
 * Mapping fra intern representasjon til frontend-vennlig format.
 * ErEier og KanFylle indikerer hvilke handlingsknapper som skal vises.
 * Ekstra felter kommer etter hvert (mellomlagrede, behandle-antall, m.m.).
 */
function tilKortformat(st, erEier, kanFylle, erOppfortSomEier = erEier) {
    const data = st.JSON || {};
    const iPeriode = erTilgjengeligNaa(periode.perioderFra(data));
    return {
        Skjematype_id: st.id,
        Skjema_navn: st.navn || data.Skjema_navn || '',
        Skjema_forklaring: data.Skjemaforklaring
            ? { Verdi: data.Skjemaforklaring.Innhold || '', Format: data.Skjemaforklaring.Format || 'Tekst' }
            : null,
        Logo_url: data.Logo_url || '',
        Fase: data.Fase || 'Produksjon',
        ErEier: erEier,
        // Står UPN-en faktisk i `Eiere` på denne skjematypen?
        //
        // `ErEier` svarer ikke på det: den er true for admin på ALT, fordi den
        // styrer hvilke knapper kortet får. Skjemaoversikten har en bryter for
        // «bare der jeg er eier», og med `ErEier` ville den vært uten virkning
        // for nettopp den som har flest kort å se gjennom.
        ErOppfortSomEier: erOppfortSomEier,
        // Utfylling blokkeres utenfor tilgjengelighetsperioden — eier ser kortet uansett
        // Et delskjema fylles bare ut som linjer i et annet skjema. Eieren
        // ser kortet for å redigere det, men ingen kan fylle det ut alene —
        // lagreSkjema avviser det uansett (skjemaer.js).
        KanFylle: kanFylle && iPeriode && data.Er_delskjema !== true,
        ErDelskjema: data.Er_delskjema === true,
        ErIPeriode: iPeriode,
        Tilgjengelighetsperioder: periode.perioderFra(data),
        AlleTilgang: data.Publikum?.AlleTilgang === true
    };
}

app.http('mineSkjematyper', {
    methods: ['GET'],
    authLevel: 'anonymous',
    route: 'skjematyper',
    handler: async (request, context) => {
        const upn = hentInnloggetUpn(request);
        if (!upn) return { status: 401, jsonBody: { status: 'feil', melding: 'Ikke innlogget' } };

        try {
            const alle = await skjemaStorage.hentAlleSkjematyper();

            // For admin: se alt som både eier og publikum. Ellers: filtrer på Eier/Publikum.
            //
            // `oppfortSomEier` er noe annet enn `eierIder`, og bare for admin:
            // admin SER alt, men er ikke dermed eier av noe. Oversikten har en
            // bryter for «bare der jeg er eier», og den spørsmålsstillingen kan
            // ikke besvares av et sett som inneholder alt.
            let eierIder, publikumsIder, aktuelle, oppfortSomEier;
            // Samme cache i alle passeringene — rollene går igjen på tvers av
            // skjematypene, og hver av dem koster en Table-spørring.
            const cache = lagTilgangsCache();
            if (erAdmin(request)) {
                aktuelle = alle;
                eierIder = new Set(alle.map(t => String(t.id)));
                publikumsIder = new Set(alle.map(t => String(t.id)));
                // Ett ekstra oppslag for admin. Publikum trengs ikke — admin er
                // publikum på alt uansett.
                oppfortSomEier = new Set(
                    (await filtrerTyperPåTilgang(alle, upn, 'Eiere', cache)).map(t => String(t.id)));
            } else {
                const [eiere, publikum] = await Promise.all([
                    filtrerTyperPåTilgang(alle, upn, 'Eiere', cache),
                    filtrerTyperPåTilgang(alle, upn, 'Publikum', cache)
                ]);
                eierIder = new Set(eiere.map(t => String(t.id)));
                publikumsIder = new Set(publikum.map(t => String(t.id)));
                // For alle andre enn admin er «ser som eier» og «er eier» det
                // samme.
                oppfortSomEier = eierIder;
                const map = new Map();
                [...eiere, ...publikum].forEach(t => map.set(String(t.id), t));
                aktuelle = [...map.values()];
            }

            // Fase-filter:
            //   Utvikling  — admin + eiere (skjult for vanlige publikum-brukere)
            //   Produksjon — alle med tilgang
            // Historisk 'Test'-fase behandles som Utvikling.
            const filtrertPåFase = aktuelle.filter(t => {
                const fase = t.JSON?.Fase || 'Produksjon';
                // Delskjemaer vises som Utvikling: bare for eiere og admin.
                if (fase === 'Produksjon' && t.JSON?.Er_delskjema !== true) return true;
                if (erAdmin(request)) return true;
                if (eierIder.has(String(t.id))) return true;
                return false;
            });

            const resultat = filtrertPåFase
                .map(t => tilKortformat(t, eierIder.has(String(t.id)), publikumsIder.has(String(t.id)),
                    oppfortSomEier.has(String(t.id))))
                .sort((a, b) => (a.Skjema_navn || '').localeCompare(b.Skjema_navn || '', 'nb'));

            // Plasser igjen, bare for skjematyper med en samlet grense — én
            // telling per slik type, ikke for alle. Et fullt skjema kan ikke
            // fylles ut fra kortet; eieren ser fortsatt kortet og registeret.
            await Promise.all(resultat.map(async (kort) => {
                const st = filtrertPåFase.find(t => String(t.id) === String(kort.Skjematype_id));
                const grense = svargrense.totalgrenseFor(st?.JSON || null);
                if (grense === 0) return;
                try {
                    const innsendt = await forekomstStorage.tellInnsendinger(kort.Skjematype_id);
                    const dom = svargrense.sjekkTotal({ grense, antallInnsendt: innsendt });
                    kort.MaksInnsendinger = grense;
                    kort.PlasserIgjen = dom.plasserIgjen;
                    if (!dom.ok) { kort.Fullt = true; kort.KanFylle = false; }
                } catch (e) {
                    // Tellingen er en opplysning; sperren står i lagreSkjema.
                    context.log(`skjematyper: kunne ikke telle innsendinger på ${kort.Skjematype_id} — ${e.message}`);
                }
            }));

            return { jsonBody: resultat };
        } catch (e) {
            context.log('skjematyper GET FEIL:', e.message, e.stack);
            return { status: 500, jsonBody: { status: 'feil', melding: e.message } };
        }
    }
});

/**
 * Anonymt endepunkt for ekstern-innsender-flyten. Returnerer skjematypen
 * KUN hvis EksternTilgang=true. Innhold beriket med FasteData som vanlig.
 * Ingen SWA-cookie kreves.
 */
app.http('hentSkjematypeEkstern', {
    methods: ['GET'],
    authLevel: 'anonymous',
    // Ruta het «skjematyper/{id}/publikum», men SWA godtar bare jokertegn på
    // SLUTTEN av en rute. «/api/skjematyper/*/publikum» fikk hele
    // staticwebapp.config.json avvist under validering, og da mistet vi alle
    // ruteregler — ikke bare denne. Derfor ligger id-en sist.
    route: 'publikum-skjematype/{id}',
    handler: async (request, context) => {
        try {
            const id = request.params.id;
            const st = await skjemaStorage.hentSkjematype(id);
            if (!st) return { status: 404, jsonBody: { status: 'feil', melding: 'Skjematype ikke funnet' } };
            if (!st.JSON?.EksternTilgang) {
                return { status: 403, jsonBody: { status: 'avvist', melding: 'Ikke tilgjengelig for eksterne' } };
            }
            const berikaSkjema = await hentOgSettFasteData(
                st.JSON,
                (dk, fb, fo, fv) => hentDropdownVerdier(dk, fb, fo, fv, (m) => context.log('oppslag: ' + m)),
                null,
                (m) => context.log('faste-data: ' + m)
            );
            // Ingen innlogget: Innsenderdata-feltene får en melding, ikke verdier.
            return { jsonBody: await fyllInnsenderdata(berikaSkjema, null) };
        } catch (e) {
            context.log('publikum-skjematype FEIL:', e.message, e.stack);
            return { status: 500, jsonBody: { status: 'feil', melding: e.message } };
        }
    }
});

/**
 * Hva vil feile når denne skjematypen brukes?
 *
 * Kjøres av editoren rett ETTER lagring, og av «Sjekk oppsettet»-knappen.
 *
 * Etter, ikke før: diagnosen skal aldri kunne hindre noen i å lagre. Den som
 * nettopp skrev et teamnavn feil, er også den som skal kunne lagre rettelsen
 * — og et oppslag som henger, ville tatt den muligheten fra hen.
 *
 * Eier eller admin. En skjematype-diagnose sier hvilke roller som er tomme og
 * hvilke lister som er satt opp; det er ikke noe alle skal kunne lese.
 */
app.http('skjematypeDiagnose', {
    methods: ['GET'],
    authLevel: 'anonymous',
    route: 'skjematyper/{id}/diagnose',
    handler: async (request, context) => {
        const upn = hentInnloggetUpn(request);
        if (!upn) return { status: 401, jsonBody: { status: 'feil', melding: 'Ikke innlogget' } };
        try {
            const skjematypeId = String(request.params.id || '');
            const st = await skjemaStorage.hentSkjematype(skjematypeId);
            if (!st) return { status: 404, jsonBody: { status: 'feil', melding: 'Skjematype ikke funnet' } };

            const tillatt = await harEierPåType(skjematypeId, upn, request);
            if (!tillatt) {
                return { status: 403, jsonBody: { status: 'avvist', melding: 'Kun eier eller admin' } };
            }

            const def = st.JSON || {};
            const res = await diagnose.diagnoser(def);

            // ---- fase 2: eksterne oppslag ----
            //
            // Regelsettet avgjør om det er noe å spørre om. Har skjematypen
            // ingen eksterne referanser — eller er flyten ikke satt opp —
            // gjøres ingen kall, og svaret ser ut som før.
            //
            // `?flyt=0` hopper over runden. Til feilsøking, og for å kunne
            // sammenligne svartiden med og uten.
            const flytPaa = request.query.get('flyt') !== '0';
            const referanser = diagnose.eksterneReferanser(def);
            if (flytPaa && referanser.length > 0) {
                const svar = await kallDiagnoseFlyt({
                    Handling: 'sjekkReferanser',
                    Skjematype_id: skjematypeId,
                    Skjema_navn: def.Skjema_navn || '',
                    Miljo: miljo(),
                    Tidspunkt: new Date().toISOString(),
                    Referanser: referanser
                }, (m) => context.log(m));

                res.flyt = { status: svar.status, ms: svar.ms ?? null, antallSendt: referanser.length };

                if (svar.status === 'ok') {
                    res.funn.push(...diagnose.flettFlytsvar(referanser, svar.respons, svar.raatekst));
                } else if (svar.status === 'tidsavbrudd' || svar.status === 'feil') {
                    // Ikke en feil ved SKJEMATYPEN. Den som leser lista skal
                    // ikke tro at oppsettet er galt fordi et oppslag ikke kom
                    // fram — men hen skal vite at det ikke ble sjekket.
                    res.funn.push({
                        alvor: 'info', kode: 'flyt.utilgjengelig', sted: 'Eksterne oppslag',
                        melding: `${referanser.length} referanse(r) ble ikke sjekket: `
                            + `${svar.melding || svar.status}.`
                    });
                }

                const rang = { feil: 0, advarsel: 1, info: 2 };
                res.funn.sort((a, b) => rang[a.alvor] - rang[b.alvor]);
                res.sammendrag = {
                    feil: res.funn.filter(f => f.alvor === 'feil').length,
                    advarsel: res.funn.filter(f => f.alvor === 'advarsel').length,
                    info: res.funn.filter(f => f.alvor === 'info').length
                };
            }

            return { jsonBody: res };
        } catch (e) {
            context.log('skjematype-diagnose FEIL:', e.message);
            return { status: 500, jsonBody: { status: 'feil', melding: 'Kunne ikke kjøre diagnosen' } };
        }
    }
});

/**
 * Kan denne personen fylle ut denne skjematypen nå?
 *
 * To grunner til nei, og endepunktet svarer på begge: skjemaet er stengt
 * (utenfor `Tilgjengelighetsperioder`), eller personen har brukt opp svarene
 * sine. Navnet er `kan-svare` fordi det er ruta grensesnittet alt kaller.
 *
 * Grensesnittet spør om dette FØR utfylling, slik at ingen fyller ut et helt
 * skjema for så å bli avvist ved innsending. Den ekte sperren ligger i
 * `lagreSkjema` — dette endepunktet er høflighet, ikke tilgangskontroll, og
 * den som kaller det direkte oppnår ingenting.
 *
 * Periodesjekken står FØRST, og før kravet om identitet: den gjelder
 * skjemaet, ikke personen, og svaret er det samme for en ekstern innsender
 * som for en innlogget bruker.
 *
 * Svarer for både innlogget bruker og ekstern OTP-innsender. Utsendings-token
 * har sin egen regel («denne lenken er allerede besvart») og trenger ikke
 * denne.
 *
 * Uten grense svarer det `{ grense: 0, kanSvare: true }` — kalleren slipper å
 * kjenne forskjell på «ingen grense» og «mange igjen».
 */
app.http('kanSvarePaaSkjematype', {
    methods: ['GET'],
    authLevel: 'anonymous',
    route: 'skjematyper/{id}/kan-svare',
    handler: async (request, context) => {
        try {
            const skjematypeId = String(request.params.id || '');
            const st = await skjemaStorage.hentSkjematype(skjematypeId);
            if (!st) return { status: 404, jsonBody: { status: 'feil', melding: 'Skjematype ikke funnet' } };

            // Stengt skjema: samme regel og samme melding som lagreSkjema,
            // fra lib/periode.js. Står den etter grensen, slipper et stengt
            // skjema uten svargrense rett igjennom — og det er nettopp
            // kombinasjonen folk har.
            const perioder = periode.perioderFra(st.JSON || null);
            const periodeDom = periode.sjekkPeriode(perioder);
            if (!periodeDom.ok) {
                return {
                    jsonBody: {
                        grense: 0, brukt: 0, kanSvare: false,
                        utenforPeriode: true, melding: periodeDom.melding
                    }
                };
            }

            // Plasser igjen (MaksInnsendinger). Samme regel og melding som
            // lagreSkjema. Skjemaet som åpnes (`unntatt`) holdes utenfor
            // tellingen: den som ser på sitt eget innsendte svar har sin plass,
            // og lagreSkjema slipper det igjennom (ingen ny innsending).
            const unntattSkjemaId = request.query.get('unntatt') || null;
            const totalgrense = svargrense.totalgrenseFor(st.JSON || null);
            let plasserIgjen = null;
            if (totalgrense > 0) {
                const innsendt = await forekomstStorage.tellInnsendinger(skjematypeId, { unntattSkjemaId });
                const totalDom = svargrense.sjekkTotal({ grense: totalgrense, antallInnsendt: innsendt });
                plasserIgjen = totalDom.plasserIgjen;
                if (!totalDom.ok) {
                    return {
                        jsonBody: {
                            grense: 0, brukt: 0, kanSvare: false, fullt: true,
                            plasserIgjen: 0, melding: totalDom.melding
                        }
                    };
                }
            }

            const grense = svargrense.grenseFor(st.JSON || null);
            if (grense === 0) return { jsonBody: { grense: 0, brukt: 0, kanSvare: true, plasserIgjen } };

            // Samme tre autentiseringsveier som resten av skjema-API-et, med
            // reglene fra ekstern-auth.js.
            const upn = hentInnloggetUpn(request);
            let innsenderId = upn;
            if (velgAuthvei(request, upn) === 'ekstern') {
                const forsøk = await autentiserEkstern(request, skjematypeId);
                if (forsøk.ok) innsenderId = eksternInnsenderUpn(forsøk.mottaker, forsøk.kanal);
            }
            if (!innsenderId) {
                return { status: 401, jsonBody: { status: 'feil', melding: 'Ikke innlogget' } };
            }

            // `unntatt` er skjemaet brukeren holder på med. Uten det ville
            // den som åpner sitt eget innsendte svar på nytt blitt avvist av
            // sin egen stemme — `lagreSkjema` slipper den gjennom (det er
            // ingen NY innsending), og de to må si det samme.
            const identiteter = svargrense.identiteterFor(innsenderId, process.env.HASH_SALT || '');
            const brukt = await forekomstStorage.tellSvarFraBruker(
                skjematypeId, identiteter, { unntattSkjemaId });
            const dom = svargrense.sjekkGrense({ grense, antallSvar: brukt });
            return {
                jsonBody: {
                    grense: dom.grense, brukt: dom.brukt,
                    kanSvare: dom.ok, melding: dom.melding || '', plasserIgjen
                }
            };
        } catch (e) {
            context.log('kan-svare FEIL:', e.message);
            // Feiler oppslaget, skal ikke skjemaet stenge. Den ekte sperren
            // står i lagreSkjema, og den svarer uansett.
            return { jsonBody: { grense: 0, brukt: 0, kanSvare: true, usikker: true } };
        }
    }
});

/**
 * Hvor mange skjemaer finnes allerede av denne typen?
 *
 * Editoren spør om dette for å kunne advare før et felt slettes eller flyttes.
 * Feltnummer tildeles etter posisjon, så en slik endring forskyver svarene i
 * skjemaer som alt er lagret — de havner under nabospørsmålet, og det ser
 * riktig ut. Nye skjemaer bærer feltets Id og tåler flyttingen; eldre gjør det
 * ikke, og det er dem advarselen gjelder.
 *
 * Leser bare metadatakolonner, ikke JSON — kallet skal være billig nok til å
 * gjøres hver gang editoren åpner en eksisterende skjematype.
 */
app.http('antallSkjemaerForType', {
    methods: ['GET'],
    authLevel: 'anonymous',
    route: 'skjematyper/{id}/antall-skjemaer',
    handler: async (request, context) => {
        const upn = hentInnloggetUpn(request);
        if (!upn) return { status: 401, jsonBody: { status: 'feil', melding: 'Ikke innlogget' } };

        try {
            const id = request.params.id;
            const rader = await forekomstStorage.hentMetadataForType(id);
            // Mellomlagrede (status 1) teller med: også de har svar som kan
            // forskyves, og eieren merker det først når skjemaet åpnes igjen.
            const innsendte = rader.filter(r => Number(r.Skjema_status) !== 1).length;
            return { jsonBody: { antall: rader.length, innsendte } };
        } catch (e) {
            context.log('skjematyper/antall-skjemaer FEIL:', e.message, e.stack);
            return { status: 500, jsonBody: { status: 'feil', melding: e.message } };
        }
    }
});

/**
 * Hva ville en lagring gjort med de eksisterende svarene?
 *
 * Editoren spør om dette rett før den lagrer, så brukeren kan få se antallet
 * og bestemme. Etter lagring er spørsmålet umulig å stille: da er den gamle
 * definisjonen overskrevet, og det finnes ikke lenger noe å sammenligne med.
 *
 * Endrer ingenting — body er den foreslåtte definisjonen, ikke en lagring.
 */
app.http('analyserFlytting', {
    methods: ['POST'],
    authLevel: 'anonymous',
    route: 'skjematyper/{id}/analyser-flytting',
    handler: async (request, context) => {
        const upn = hentInnloggetUpn(request);
        if (!upn) return { status: 401, jsonBody: { status: 'feil', melding: 'Ikke innlogget' } };

        try {
            const id = request.params.id;
            const tillatt = await harEierPåType(id, upn, request);
            if (!tillatt) return { status: 403, jsonBody: { status: 'avvist', melding: 'Kun eier eller admin' } };

            const forrige = await skjemaStorage.hentSkjematype(id);
            if (!forrige?.JSON) return { jsonBody: { flyttinger: 0, berørte: 0, fjernet: 0 } };

            const foreslått = await request.json();
            const kart = svarReparasjon.byggFlyttekart(forrige.JSON, foreslått);
            if (kart.flyttinger.length === 0) {
                return { jsonBody: { flyttinger: 0, berørte: 0, fjernet: kart.fjernet.length } };
            }

            const res = await svarReparasjon.reparerAlle({
                skjematypeId: id, flyttinger: kart.flyttinger, torrkjor: true
            }, { log: (m) => context.log(m) });

            return {
                jsonBody: {
                    flyttinger: kart.flyttinger.length,
                    fjernet: kart.fjernet.length,
                    berørte: res.berørte,
                    vurdert: res.vurdert
                }
            };
        } catch (e) {
            context.log('skjematyper/analyser-flytting FEIL:', e.message, e.stack);
            return { status: 500, jsonBody: { status: 'feil', melding: e.message } };
        }
    }
});

app.http('hentSkjematype', {
    methods: ['GET'],
    authLevel: 'anonymous',
    route: 'skjematyper/{id}',
    handler: async (request, context) => {
        const upn = hentInnloggetUpn(request);
        if (!upn) return { status: 401, jsonBody: { status: 'feil', melding: 'Ikke innlogget' } };

        try {
            const id = request.params.id;
            const st = await skjemaStorage.hentSkjematype(id);
            if (!st) return { status: 404, jsonBody: { status: 'feil', melding: 'Skjematype ikke funnet' } };

            // Tilgang: admin, eier, publikum — eller behandler på et konkret skjema.
            //
            // Behandleren er ikke nødvendigvis publikum. En anskaffelsesansvarlig
            // godkjenner skjemaer hun aldri fyller ut selv, og har derfor ingen
            // grunn til å stå i Publikum. Uten denne veien fikk hun «Ingen
            // tilgang» på behandlingssiden — som gjør to kall, ett for skjemaet
            // (der hun slipper inn) og ett for definisjonen (der hun ikke gjorde
            // det). Feilen så ut som om skjemaet var utilgjengelig.
            //
            // Adgangen er bundet til ett skjema, ikke til skjematypen: klienten
            // må oppgi hvilket, og serveren sjekker at hun faktisk er behandler
            // på et aktivt steg der. Definisjonen er uansett det hun trenger for
            // å kunne lese skjemaet hun skal behandle.
            if (!erAdmin(request)) {
                const cache = lagTilgangsCache();
                const [eier, publikum] = await Promise.all([
                    filtrerTyperPåTilgang([st], upn, 'Eiere', cache),
                    filtrerTyperPåTilgang([st], upn, 'Publikum', cache)
                ]);
                if (eier.length === 0 && publikum.length === 0) {
                    const forSkjema = request.query.get('skjema_id');
                    if (!forSkjema || !(await erBehandlerPaaSkjema(id, forSkjema, upn))) {
                        const melding = forSkjema
                            ? `Ingen tilgang til skjematype ${id}: du er verken eier, i publikum eller behandler på sak ${forSkjema}`
                            : `Ingen tilgang til skjematype ${id}: du er verken eier eller i publikum`;
                        await behandling.loggAvvistTilgang({
                            kall: 'skjematype', skjematypeId: id, skjemaId: forSkjema || '', upn, melding, log: (m) => context.log(m)
                        });
                        return { status: 403, jsonBody: { status: 'avvist', melding } };
                    }
                }
            }

            // Rå-modus (editor): returner definisjon uten FasteData-berikelse
            // så editor kan redigere selve datakilde/filter-oppsettet.
            if (request.query.get('rå') === '1' || request.query.get('raw') === '1') {
                return { jsonBody: st.JSON };
            }

            // Fyll Valg-arrays for felter med FasteData (masterdata-oppslag) — for utfylling
            const berikaSkjema = await hentOgSettFasteData(
                st.JSON,
                (dk, fb, fo, fv) => hentDropdownVerdier(dk, fb, fo, fv, (m) => context.log('oppslag: ' + m)),
                upn,
                (m) => context.log('faste-data: ' + m)
            );

            // Innsenderdata: opplysninger om den innloggede fra masterdata, så
            // hen ser dem før innsending. Lagringen slår opp på nytt.
            return { jsonBody: await fyllInnsenderdata(berikaSkjema, upn) };
        } catch (e) {
            context.log('skjematyper GET :id FEIL:', e.message, e.stack);
            return { status: 500, jsonBody: { status: 'feil', melding: e.message } };
        }
    }
});

app.http('lagreSkjematype', {
    methods: ['POST'],
    authLevel: 'anonymous',
    route: 'skjematyper',
    handler: async (request, context) => {
        const upn = hentInnloggetUpn(request);
        if (!upn) return { status: 401, jsonBody: { status: 'feil', melding: 'Ikke innlogget' } };

        try {
            const body = await request.json();

            // Ny skjematype: admin eller medlem av rollen "Skjemaskaper" kan opprette.
            // Oppretter legges automatisk som eier. Eksisterende: krev admin eller eier.
            let erNy = false;
            if (!body.Skjematype_id) {
                const admin = erAdmin(request);
                const skjemaskaper = admin || await rollerStorage.erMedlem('Skjemaskaper', upn);
                if (!skjemaskaper) {
                    return { status: 403, jsonBody: { status: 'avvist', melding: 'Krever admin eller rollen "Skjemaskaper" for å opprette ny skjematype' } };
                }
                body.Skjematype_id = await nesteSkjematypeId();
                erNy = true;
                // Sikre at oppretter blir eier (defensivt — frontend gjør dette allerede)
                if (!body.Eiere || typeof body.Eiere !== 'object') body.Eiere = { Personer: [], Roller: [], Team: [] };
                if (!Array.isArray(body.Eiere.Personer)) body.Eiere.Personer = [];
                const upnLower = upn.toLowerCase();
                const finnes = body.Eiere.Personer.some(p => String(p).toLowerCase() === upnLower);
                if (!finnes) body.Eiere.Personer.push(upn);
            } else {
                const tillatt = await harEierPåType(body.Skjematype_id, upn, request);
                if (!tillatt) return { status: 403, jsonBody: { status: 'avvist', melding: 'Kun eier eller admin kan endre denne skjematypen' } };
            }

            // Flyttekartet må regnes ut FØR lagring — etterpå er den gamle
            // definisjonen borte, og da finnes det ikke lenger noe å
            // sammenligne med. Selve reparasjonen skjer etter lagring, og bare
            // hvis klienten har bedt om den.
            let flyttinger = [];
            let forrigeDef = null;
            if (!erNy) {
                const forrige = await skjemaStorage.hentSkjematype(body.Skjematype_id);
                forrigeDef = forrige?.JSON || null;
                if (forrige?.JSON) {
                    flyttinger = svarReparasjon.byggFlyttekart(forrige.JSON, body).flyttinger;
                }
            }

            // Et utsendingssteg sender ut en ANNEN skjematype. Den som kobler
            // dem, må eie den også — se nyeUtsendingsmaal i utsending-steg.js.
            for (const maalId of utsendingSteg.nyeUtsendingsmaal(forrigeDef, body)) {
                if (!(await harEierPåType(maalId, upn, request))) {
                    return { status: 403, jsonBody: { status: 'avvist',
                        melding: `Et steg sender ut skjematype ${maalId}, og du er ikke eier av den. `
                            + 'Bare eieren av skjemaet som sendes ut, eller admin, kan koble et bestillingsskjema til det.' } };
                }
            }

            await skjemaStorage.lagreSkjematype(body);
            context.log(`skjematyper: ${upn} ${erNy ? 'opprettet' : 'oppdaterte'} skjematype ${body.Skjematype_id}`);
            hendelser.logg({
                Type: erNy ? 'skjematype.opprett' : 'skjematype.oppdater',
                Aktor: upn,
                ObjektType: 'skjematype', ObjektId: String(body.Skjematype_id),
                Melding: `${erNy ? 'Opprettet' : 'Oppdaterte'} skjematype "${body.Skjema_navn || ''}"`,
                Detaljer: { fase: body.Fase || '', krypteres: body.Krypteres || 'Nei', anonymiseres: !!body.Anonymiseres }
            });
            // Nullpunktsjekk ved produksjonssetting. Advarsel, ikke sperre:
            // eieren skal kunne gå videre, men ikke uten å vite at baseline
            // mangler. Feiler sjekken, lagres skjematypen likevel — en
            // påminnelse er ikke verdt å miste et lagret skjema for.
            let nullpunkt = null;
            if (String(body.Fase || '') === 'Produksjon') {
                try {
                    nullpunkt = await gevinstSjekk.nullpunktRegistrert(body.Skjematype_id);
                } catch (e) {
                    context.log('skjematyper: nullpunktsjekk feilet — ' + e.message);
                }
            }

            // Har feltnumre flyttet seg, teller vi hvor mange lagrede skjemaer
            // som er rammet — og reparerer dem hvis klienten ba om det.
            // Tørrkjøring er standard: en reparasjon som treffer feil er
            // vanskeligere å oppdage enn en som ikke ble kjørt.
            let reparasjon = null;
            if (flyttinger.length > 0) {
                try {
                    reparasjon = await svarReparasjon.reparerAlle({
                        skjematypeId: body.Skjematype_id,
                        flyttinger,
                        torrkjor: body.reparerSvar !== true
                    }, { log: (m) => context.log(m) });

                    if (!reparasjon.torrkjor) {
                        context.log(`skjematyper: ${upn} reparerte ${reparasjon.reparert} skjema(er) etter omnummerering av ${body.Skjematype_id}`);
                        hendelser.logg({
                            Type: 'skjematype.reparer-svar', Aktor: upn,
                            ObjektType: 'skjematype', ObjektId: String(body.Skjematype_id),
                            Melding: `Flyttet svar i ${reparasjon.reparert} skjema etter omnummerering`,
                            Detaljer: { berørte: reparasjon.berørte, feilet: reparasjon.feilet, flyttinger: flyttinger.length }
                        });
                    }
                } catch (e) {
                    context.log('skjematyper: svar-reparasjon feilet — ' + e.message);
                }
            }

            return {
                jsonBody: {
                    status: 'ok', Skjematype_id: body.Skjematype_id, erNy,
                    ...(reparasjon ? { reparasjon } : {}),
                    ...(nullpunkt && nullpunkt.sjekket && !nullpunkt.registrert
                        ? { advarsel: nullpunkt.melding }
                        : {})
                }
            };
        } catch (e) {
            context.log('skjematyper POST FEIL:', e.message, e.stack);
            return { status: 500, jsonBody: { status: 'feil', melding: e.message } };
        }
    }
});

app.http('slettSkjematype', {
    methods: ['DELETE'],
    authLevel: 'anonymous',
    route: 'skjematyper/{id}',
    handler: async (request, context) => {
        const upn = hentInnloggetUpn(request);
        if (!upn) return { status: 401, jsonBody: { status: 'feil', melding: 'Ikke innlogget' } };

        try {
            const id = request.params.id;
            const tillatt = await harEierPåType(id, upn, request);
            if (!tillatt) return { status: 403, jsonBody: { status: 'avvist', melding: 'Kun eier eller admin kan slette denne skjematypen' } };

            const slettet = await skjemaStorage.slettSkjematype(id);
            if (!slettet) return { status: 404, jsonBody: { status: 'feil', melding: 'Skjematype ikke funnet' } };

            context.log(`skjematyper DELETE: ${upn} slettet skjematype ${id}`);
            hendelser.logg({
                Type: 'skjematype.slett', Aktor: upn,
                ObjektType: 'skjematype', ObjektId: String(id),
                Melding: `Slettet skjematype ${id}`
            });
            return { jsonBody: { status: 'ok' } };
        } catch (e) {
            context.log('skjematyper DELETE FEIL:', e.message, e.stack);
            return { status: 500, jsonBody: { status: 'feil', melding: e.message } };
        }
    }
});

// Eksporteres for test. Dette er tilgangslogikk, og den skal ikke kunne
// utvides eller fjernes uten at noe sier fra.
module.exports = { _erBehandlerPaaSkjema: erBehandlerPaaSkjema };

// ==================== EKSPORT / IMPORT AV SKJEMATYPER ====================
//
// Laget for å fylle et nytt miljø med noen sentrale skjematyper fra et
// eksisterende. `scripts/migrer/` kopierer HELE tabeller mellom
// lagringskonti og kjøres lokalt med tilkoblingsstrenger; denne går gjennom
// admin-panelet, tar et utvalg, og krever ingen nøkler.
//
// **BEGGE KREVER ADMIN.** Eksporten gir ut hver definisjon i sin helhet —
// felter, behandlingssteg, eiere, varslingstekster — og importen skriver.
//
// Hva pakken IKKE inneholder (svar, krypteringsnøkler, rolletildelinger,
// oppslagslister) står i lib/skjematype-pakke.js, sammen med reglene.
//
// **RUTENE LIGGER UNDER `skjematyper/pakke/`, ikke `skjematyper/eksport`.**
// Den korte formen har nøyaktig samme form som `skjematyper/{id}`, og hvilken
// av dem verten velger avhenger av en presedensregel vi ikke har målt. Går
// den feil vei, blir `eksport` lest som en skjematype-ID og svaret en 404 som
// ikke forklarer noe. Med et ekstra ledd finnes det ingen mal å forveksle
// dem med: ingen rute heter `skjematyper/{id}/eksport`.

app.http('skjematyperEksport', {
    methods: ['GET'],
    authLevel: 'anonymous',
    route: 'skjematyper/pakke/eksport',
    handler: async (request, context) => {
        const upn = hentInnloggetUpn(request);
        if (!upn) return { status: 401, jsonBody: { status: 'feil', melding: 'Ikke innlogget' } };
        if (!erAdmin(request)) return { status: 403, jsonBody: { status: 'avvist', melding: 'Krever admin' } };

        try {
            const url = new URL(request.url);
            const bedtOm = String(url.searchParams.get('ider') || '')
                .split(',').map(s => s.trim()).filter(Boolean);

            const alle = await skjemaStorage.hentAlleSkjematyper();
            const valgte = bedtOm.length === 0
                ? alle
                : alle.filter(t => bedtOm.includes(String(t.id)));

            // EN ID SOM IKKE FINNES SKAL SIES FRA OM, ikke bare utelates.
            // En pakke med fire typer når du ba om fem, ser helt riktig ut
            // til den dagen den femte mangler i målmiljøet.
            const ukjente = bedtOm.filter(id => !alle.some(t => String(t.id) === id));

            const data = pakke.byggPakke(valgte, { fraMiljo: miljonavn() || 'ukjent', av: upn });
            context.log(`skjematyper/eksport: ${upn} eksporterte ${data.antall} skjematype(r)`);
            hendelser.logg({
                Type: 'skjematype.eksport', Aktor: upn,
                ObjektType: 'skjematype', ObjektId: '',
                Melding: `Eksporterte ${data.antall} skjematype(r)`,
                Detaljer: { ider: valgte.map(t => t.id), ukjente }
            });
            return { jsonBody: { ...data, ukjente } };
        } catch (e) {
            context.log('skjematyper/eksport FEIL:', e.message);
            return { status: 500, jsonBody: { status: 'feil', melding: e.message } };
        }
    }
});

app.http('skjematyperImport', {
    methods: ['POST'],
    authLevel: 'anonymous',
    route: 'skjematyper/pakke/import',
    handler: async (request, context) => {
        const upn = hentInnloggetUpn(request);
        if (!upn) return { status: 401, jsonBody: { status: 'feil', melding: 'Ikke innlogget' } };
        if (!erAdmin(request)) return { status: 403, jsonBody: { status: 'avvist', melding: 'Krever admin' } };

        try {
            const url = new URL(request.url);
            const torr = url.searchParams.get('tort') === '1';
            const overskriv = url.searchParams.get('overskriv') === '1';
            const kropp = await request.json().catch(() => null);

            const lest = pakke.lesPakke(kropp);
            if (!lest.ok) {
                return { status: 400, jsonBody: { status: 'feil', feil: lest.feil } };
            }

            const alle = await skjemaStorage.hentAlleSkjematyper();
            let lister = [];
            try {
                lister = (await require('../lib/oppslagsliste-storage')
                    .hentOppsett(() => {})).map(l => l.Navn);
            } catch (_) {
                // Oppslagslistene er en ADVARSEL, ikke en forutsetning.
                // Kan de ikke leses, skal importen gå videre — men da uten å
                // påstå at listene mangler.
                lister = null;
            }

            const planer = pakke.vurderImport({
                skjematyper: lest.skjematyper,
                finnesIder: alle.map(t => t.id),
                finnesLister: lister || [],
                overskriv
            });

            // Kunne vi ikke lese listene, fjernes advarselen om dem — en
            // advarsel vi ikke har grunnlag for er verre enn ingen.
            if (lister === null) {
                for (const p of planer) {
                    p.manglendeLister = [];
                    p.advarsler = p.advarsler.filter(a => !a.startsWith('Peker på oppslagsliste'));
                    p.advarsler.push('Kunne ikke lese oppslagslistene her — avhengigheter er ikke kontrollert.');
                }
            }

            if (torr) {
                return { jsonBody: { status: 'ok', 'tørrkjør': true, fraMiljo: kropp?.fraMiljo || '', planer } };
            }

            const skrevet = [];
            const feilet = [];
            for (const plan of planer) {
                if (plan.handling === 'hopper-over') continue;
                const def = lest.skjematyper.find(d => String(d.Skjematype_id) === plan.id);
                try {
                    await skjemaStorage.lagreSkjematype(def);
                    skrevet.push(plan.id);
                } catch (e) {
                    // Én type som feiler stopper ikke de andre — samme regel
                    // som i oppslagslistejobben, og av samme grunn.
                    feilet.push({ id: plan.id, navn: plan.navn, melding: e.message });
                }
            }

            context.log(`skjematyper/import: ${upn} importerte ${skrevet.length}, ${feilet.length} feilet`);
            hendelser.logg({
                Type: 'skjematype.import', Aktor: upn,
                ObjektType: 'skjematype', ObjektId: '',
                Melding: `Importerte ${skrevet.length} skjematype(r)`
                    + (feilet.length ? `, ${feilet.length} feilet` : '')
                    + (overskriv ? ' (med overskriving)' : ''),
                Detaljer: { skrevet, feilet: feilet.map(f => `${f.id}: ${f.melding}`), fraMiljo: kropp?.fraMiljo || '' }
            });

            // Delvis utfall gir 207, som oppslagslistene: jobben gjorde noe,
            // men ikke alt, og en 200 ville sett ut som at alt gikk inn.
            const status = feilet.length === 0 ? 200 : (skrevet.length > 0 ? 207 : 500);
            return {
                status,
                jsonBody: {
                    status: feilet.length ? 'delvis' : 'ok',
                    fraMiljo: kropp?.fraMiljo || '',
                    antallSkrevet: skrevet.length, skrevet, feilet, planer
                }
            };
        } catch (e) {
            context.log('skjematyper/import FEIL:', e.message, e.stack);
            return { status: 500, jsonBody: { status: 'feil', melding: e.message } };
        }
    }
});
