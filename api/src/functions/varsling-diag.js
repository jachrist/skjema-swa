/**
 * GET /api/varsling/diag
 *
 * Diagnose for varsling-oppsett. Krever admin.
 * Viser hva base_url + eksempellenke ville blitt for et gitt skjema.
 */
const { app } = require('@azure/functions');
const { hentInnloggetUpn, erAdmin } = require('../lib/auth');
const { baseUrl, varslingAv } = require('../lib/flyt-kaller');
const graphEpost = require('../lib/graph-epost');
const skjemaStorage = require('../lib/skjema-storage');
const forekomstStorage = require('../lib/skjema-forekomst-storage');
const varsling = require('../lib/varsling');
const { alleStegFerdig, stegErFerdig, beregnAktiveSteg, beregnAlleKrav } = require('../lib/behandling');
const { lagTilgangsCache } = require('../lib/tilgang');

app.http('varslingDiag', {
    methods: ['GET'],
    authLevel: 'anonymous',
    route: 'varsling/diag',
    handler: async (request, context) => {
        const upn = hentInnloggetUpn(request);
        if (!upn || !erAdmin(request)) {
            return { status: 403, jsonBody: { status: 'avvist', melding: 'Krever admin' } };
        }
        const base = baseUrl(request);
        return {
            jsonBody: {
                SWA_URL_env: process.env.SWA_URL || null,
                base_url_utledet: base,
                x_forwarded_host: request.headers.get('x-forwarded-host') || null,
                x_forwarded_proto: request.headers.get('x-forwarded-proto') || null,
                host: request.headers.get('host') || null,
                VARSLING_FLOW_URL_satt: !!process.env.VARSLING_FLOW_URL,
                VARSLING_DEAKTIVERT: process.env.VARSLING_DEAKTIVERT || null,
                // Den avgjorte sannheten, ikke raaverdien: banneret i admin
                // skal ikke tolke strengen paa nytt og risikere aa svare noe
                // annet enn kallene gjoer.
                varsling_av: varslingAv(),
                // Med e-post via Graph går e-posten uten flyt. Da sender
                // miljøet, selv om VARSLING_FLOW_URL mangler — det er bare
                // Teams og Planner som uteblir.
                sender_ikke: varslingAv() || (!process.env.VARSLING_FLOW_URL && graphEpost.epostVei().vei !== 'graph'),
                epost: graphEpost.epostVei(),
                eksempel_lenke: base ? `${base}/evaluering.html?skjematype_id=108&skjema_id=1` : '(base_url tom!)'
            }
        };
    }
});

/**
 * GET /api/varsling/diag/{skjematypeId}/{skjemaId}
 *
 * Tørrkjøring av ferdigvarslingen for ett konkret skjema. Sender ingenting.
 *
 * Svarer på de tre spørsmålene som ellers ikke er mulige å skille fra
 * hverandre når det ikke kom noen e-post:
 *   1. Er skjemaet i det hele tatt ferdig behandlet? Et steg med
 *      «alle må avgjøre» er ikke ferdig før én per rolle har svart.
 *   2. Er Ferdigvarsling slått på for skjematypen?
 *   3. Løser mottakerrollene seg opp til noen som faktisk finnes i rollelista?
 */
app.http('varslingDiagSkjema', {
    methods: ['GET'],
    authLevel: 'anonymous',
    route: 'varsling/diag/{skjematypeId}/{skjemaId}',
    handler: async (request, context) => {
        const upn = hentInnloggetUpn(request);
        if (!upn || !erAdmin(request)) {
            return { status: 403, jsonBody: { status: 'avvist', melding: 'Krever admin' } };
        }
        try {
            const { skjematypeId, skjemaId } = request.params;
            const skjema = await forekomstStorage.hentSkjema(skjemaId, skjematypeId);
            if (!skjema) return { status: 404, jsonBody: { status: 'feil', melding: 'Skjema ikke funnet' } };

            const st = await skjemaStorage.hentSkjematype(skjematypeId);
            const skjematype = st?.JSON || {};
            const logg = [];
            const log = (m) => logg.push(m);

            // 1. Er skjemaet ferdig?
            const behandling = skjema.Behandling || [];
            const cache = lagTilgangsCache();
            const steg = [];
            for (const s of behandling) {
                const rad = {
                    steg: s.Steg,
                    stegnavn: s.Stegnavn || '',
                    beslutning: Number(s.Beslutning || 0),
                    ferdig: stegErFerdig(s),
                    alleMaaAvgjore: s.Beslutning_alle === true,
                    roller: s.Roller || [],
                    personer: s.Personer || [],
                    avgitteBeslutninger: (s.Beslutninger || []).map(b => b.Aktor)
                };
                if (s.Beslutning_alle === true && !rad.ferdig) {
                    const k = await beregnAlleKrav(s, cache);
                    rad.krav = k.krav;
                    rad.venterPaa = k.gjenstar;
                }
                steg.push(rad);
            }

            // 2. og 3. Ferdigvarslingen — oppsett og oppløste mottakere.
            const fv = skjematype.Ferdigvarsling || null;
            const ferdigMottakere = fv?.Mottakere
                ? await varsling.løsMottakere(fv.Mottakere, skjema, log)
                : [];
            const ferdigForklaring = fv?.Mottakere ? await varsling.forklarMottakere(fv.Mottakere, skjema) : null;
            const kopiOppsett = skjematype.Innsenderkvittering?.Kopi || null;
            const kopiMottakere = kopiOppsett
                ? await varsling.løsMottakere(kopiOppsett, skjema, log)
                : [];
            const kopiForklaring = kopiOppsett ? await varsling.forklarMottakere(kopiOppsett, skjema) : null;

            const alleFerdig = alleStegFerdig(skjema);
            const aktive = beregnAktiveSteg(skjema);

            // 4. Behandlervarslingen — den som går ut ved innsending.
            //
            // sendBehandlerVarsling hopper over i stillhet på to steder: ingen
            // aktive kanaler, eller ingen mottakere. Begge logger, men loggen
            // er ikke der man leter når «flyten trigges ikke». Her stilles de
            // samme spørsmålene, uten å sende noe.
            //
            // Mottakerkravet gjelder ALLE kanaler, også Planner alene: en
            // oppgave uten ansvarlig er ikke noe vi lager. Det er ikke
            // åpenbart fra grensesnittet, og er den vanligste grunnen til at
            // en Planner-oppgave uteblir.
            const aktiveNumre = new Set(aktive.map(s => Number(s.Steg)));
            const behandlerSteg = [];
            for (const s of behandling) {
                const kanaler = varsling.aktiveKanaler(s);
                const mottakere = await varsling.samleBehandlerMottakere(s);
                const erAktiv = aktiveNumre.has(Number(s.Steg));

                let grunn = null;
                if (!erAktiv) grunn = 'steget er ikke aktivt — varsles først når det blir det';
                else if (kanaler.length === 0) grunn = 'ingen kanaler er valgt på steget';
                else if (mottakere.length === 0) grunn = 'ingen mottakere — rollene har ingen innehavere';

                behandlerSteg.push({
                    steg: s.Steg,
                    stegnavn: s.Stegnavn || '',
                    aktivNaa: erAktiv,
                    kanaler,
                    antallMottakere: mottakere.length,
                    mottakere: mottakere.map(m => m.epost),
                    forklaring: await varsling.forklarMottakere(
                        { Personer: s.Personer || [], Roller: s.Roller || [] }, skjema),
                    villeSendt: grunn === null,
                    grunn
                });
            }

            return {
                jsonBody: {
                    skjema: {
                        Skjema_id: skjema.Skjema_id,
                        Skjematype_id: skjema.Skjematype_id,
                        Skjema_status: skjema.Skjema_status,
                        // Innsenderen er mottaker av kvitteringen og av
                        // beslutningsvarselet, og begge lenker til
                        // visning.html. Uten adressen her er «hvem fikk den
                        // lenka?» et gjettespørsmål — og det kostet en runde
                        // 05.10.2026.
                        Innsender_Epost: skjema.Innsender_Epost || skjema.Innsender_epost || '',
                        alleStegFerdig: alleFerdig,
                        aktiveSteg: aktive.map(s => ({ steg: s.Steg, stegnavn: s.Stegnavn || '' })),
                        steg
                    },
                    ferdigvarsling: {
                        konfigurert: !!fv,
                        aktiv: fv?.Aktiv === true,
                        mottakerOppsett: fv?.Mottakere || null,
                        oppløsteMottakere: ferdigMottakere,
                        forklaring: ferdigForklaring,
                        villeSendt: alleFerdig && fv?.Aktiv === true && ferdigMottakere.length > 0
                    },
                    kvitteringKopi: {
                        konfigurert: !!kopiOppsett,
                        mottakerOppsett: kopiOppsett,
                        oppløsteMottakere: kopiMottakere,
                        forklaring: kopiForklaring
                    },
                    behandlervarsling: {
                        // Gjelder alle kanaler. Er denne false, kalles flyten
                        // ikke i det hele tatt — uansett hvor riktig adressen er.
                        //
                        // SVARET KOMMER FRA `varslingAv()`, ikke fra en egen
                        // tolkning av env-varen. Her sto det en kopi til
                        // 16.10.2026, og den manglet `.trim()`: en verdi med
                        // et mellomrom rundt — som er lett å få med fra
                        // portalen — ga «flytKalles: true» mens kallene
                        // tørrkjørte. En diagnose som svarer noe annet enn
                        // koden den skal forklare, er verre enn ingen.
                        flytKalles: !!process.env.VARSLING_FLOW_URL && !varslingAv(),
                        VARSLING_FLOW_URL_satt: !!process.env.VARSLING_FLOW_URL,
                        VARSLING_DEAKTIVERT: process.env.VARSLING_DEAKTIVERT || null,
                        steg: behandlerSteg
                    },
                    logg
                }
            };
        } catch (e) {
            context.log('varsling/diag/skjema FEIL:', e.message, e.stack);
            return { status: 500, jsonBody: { status: 'feil', melding: e.message } };
        }
    }
});

/**
 * POST /api/varsling/graph-test — admin.
 *
 * Sender ÉN e-post via Graph til admin selv, for å prøve oppsettet før noen
 * varsling går den veien: at identiteten får et token, at den har Mail.Send,
 * og at avsenderpostboksen finnes.
 *
 * Mottakeren er alltid den innloggede. En diagnose som sender til en adresse
 * fra kallet, er en åpen e-postsender med systemets avsender.
 *
 * Sender også når EPOST_VEI ikke er satt, så oppsettet kan prøves FØR det slås
 * på — men da må EPOST_AVSENDER være satt. VARSLING_DEAKTIVERT gjelder ikke:
 * dette er en eksplisitt prøve, ikke en varsling.
 */
app.http('varslingGraphTest', {
    methods: ['POST'],
    authLevel: 'anonymous',
    route: 'varsling/graph-test',
    handler: async (request) => {
        const upn = hentInnloggetUpn(request);
        if (!upn || !erAdmin(request)) {
            return { status: 403, jsonBody: { status: 'avvist', melding: 'Krever admin' } };
        }
        const vei = graphEpost.epostVei({ ...process.env, EPOST_VEI: 'graph' });
        const svar = { mottaker: upn, avsender: vei.avsender || null, epostVei: graphEpost.epostVei() };
        if (!vei.gyldig) {
            return { status: 400, jsonBody: { ...svar, status: 'feil', melding: 'EPOST_AVSENDER må være satt til postboksen det skal sendes fra' } };
        }
        try {
            await graphEpost.graphToken();
            svar.token = { ok: true };
        } catch (e) {
            return { jsonBody: { ...svar, status: 'feil', token: { ok: false, feil: e.message } } };
        }
        const tid = new Date().toISOString();
        const r = await graphEpost.sendEnEpost({
            til: [{ epost: upn }],
            emne: 'Prøve: e-post via Graph fra FHS Skjema',
            html: `<p>Denne e-posten er sendt fra FHS Skjema via Microsoft Graph, som en prøve av oppsettet.</p>`
                + `<p>Sendt ${tid} fra ${vei.avsender}, miljø ${process.env.MILJO || 'ukjent'}.</p>`
        }, { avsender: vei.avsender });
        return { jsonBody: { ...svar, status: r.status, sending: r } };
    }
});
