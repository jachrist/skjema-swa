/**
 * POST /api/land/oppdater — «Kjør nå» for landlista (admin), og timeren.
 *
 * Henter SSBs landkoder og erstatter tabellen `Land`. Se lib/land-jobb.js og
 * docs/VURDERING-LAND.md.
 */
const { app } = require('@azure/functions');
const { hentInnloggetUpn, erAdmin } = require('../lib/auth');
const { stotterTimere } = require('../lib/plattform');
const { jobbForId, jobbSchedule, meldTimer } = require('../lib/jobber');
const { startBakgrunnsjobb, jobbSvar } = require('../lib/bakgrunn');

app.http('landOppdater', {
    methods: ['POST'],
    authLevel: 'anonymous',
    route: 'land/oppdater',
    handler: async (request, context) => {
        const upn = hentInnloggetUpn(request);
        if (!upn || !erAdmin(request)) {
            return { status: 403, jsonBody: { status: 'avvist', melding: 'Krever admin' } };
        }
        const { kjorLandOppdatering } = require('../lib/land-jobb');
        const startTid = new Date().toISOString();
        const jobbLog = (...a) => context.log(...a);
        const utfall = await startBakgrunnsjobb(
            () => kjorLandOppdatering({ kilde: `admin:${upn}`, log: jobbLog }),
            { log: jobbLog, navn: 'land/oppdater' }
        );
        return jobbSvar(utfall, {
            startet: startTid,
            asynkronMelding: 'Jobben kjører asynkront. Se Jobber-fanen om et øyeblikk.',
            ferdigMelding: 'Jobben kjørte ferdig.'
        });
    }
});

if (stotterTimere()) {
    const jobb = jobbForId('land-ssb');
    const valgt = jobbSchedule(jobb);
    if (valgt.avvist) console.warn(`land-timer: avviste «${valgt.avvist}» — ${valgt.grunn}`);
    else if (valgt.kilde !== 'standard') console.log(`land-timer: schedule fra ${valgt.kilde}: ${valgt.schedule}`);

    meldTimer('land-ssb', 'landTimer', valgt.schedule);
    app.timer('landTimer', {
        schedule: valgt.schedule,
        handler: async (timer, context) => {
            const { kjorLandOppdatering } = require('../lib/land-jobb');
            const jobbLog = (...a) => context.log(...a);
            if (timer?.isPastDue) jobbLog('land-timer: forsinket kjøring');
            await kjorLandOppdatering({ kilde: 'timer', log: jobbLog });
        }
    });
}
