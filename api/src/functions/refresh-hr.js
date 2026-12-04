/**
 * POST /api/refresh-hr — «Kjør nå» for HR-kopien (admin), og timeren.
 *
 * Kopierer ansatte og enheter fra FHSMasterdata. Se lib/refresh-hr-jobb.js.
 */
const { app } = require('@azure/functions');
const { hentInnloggetUpn, erAdmin } = require('../lib/auth');
const { stotterTimere } = require('../lib/plattform');
const { jobbForId, jobbSchedule, meldTimer } = require('../lib/jobber');
const { startBakgrunnsjobb, jobbSvar } = require('../lib/bakgrunn');

app.http('refreshHr', {
    methods: ['POST'],
    authLevel: 'anonymous',
    route: 'refresh-hr',
    handler: async (request, context) => {
        const upn = hentInnloggetUpn(request);
        if (!upn || !erAdmin(request)) {
            return { status: 403, jsonBody: { status: 'avvist', melding: 'Krever admin' } };
        }
        const { kjorRefreshHr } = require('../lib/refresh-hr-jobb');
        const startTid = new Date().toISOString();
        const jobbLog = (...a) => context.log(...a);
        const utfall = await startBakgrunnsjobb(
            () => kjorRefreshHr({ kilde: `admin:${upn}`, log: jobbLog }),
            { log: jobbLog, navn: 'refresh-hr' }
        );
        return jobbSvar(utfall, {
            startet: startTid,
            asynkronMelding: 'Jobben kjører asynkront. Se Jobber-fanen om et øyeblikk.',
            ferdigMelding: 'Jobben kjørte ferdig.'
        });
    }
});

if (stotterTimere()) {
    const jobb = jobbForId('refresh-hr');
    const valgt = jobbSchedule(jobb);
    if (valgt.avvist) console.warn(`refresh-hr-timer: avviste «${valgt.avvist}» — ${valgt.grunn}`);
    else if (valgt.kilde !== 'standard') console.log(`refresh-hr-timer: schedule fra ${valgt.kilde}: ${valgt.schedule}`);

    meldTimer('refresh-hr', 'refreshHrTimer', valgt.schedule);
    app.timer('refreshHrTimer', {
        schedule: valgt.schedule,
        handler: async (timer, context) => {
            const { kjorRefreshHr } = require('../lib/refresh-hr-jobb');
            const jobbLog = (...a) => context.log(...a);
            if (timer?.isPastDue) jobbLog('refresh-hr-timer: forsinket kjøring');
            await kjorRefreshHr({ kilde: 'timer', log: jobbLog });
        }
    });
}
