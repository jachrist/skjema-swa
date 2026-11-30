/**
 * Preview: en egen stabel i prod-tenanten mot de ekte dataene, der bare admin
 * kommer inn (docs/FORSLAG-PREVIEW-MILJO.md, besluttet 30.11.2026).
 *
 * Det som må holde, fordi feilen ellers rammer produksjonen:
 *
 *   - **Ingen timere.** Preview leser og skriver prod-dataene. Med timere ville
 *     utsending, purring, frister og backup gått to ganger — også til
 *     eksterne mottakere.
 *   - **Den venter på jobbene.** Preview er en Function App; fire-and-forget
 *     blir aldri ferdig der (27.10.2026).
 *   - **Bare admin slipper inn**, og flytene som kaller tilbake slipper
 *     fortsatt inn. Konfigurasjonen avledes av prod sin, så ingen rute kan
 *     mangle i preview uten at den også mangler i prod.
 *
 * Kjøres med:  node api/test/preview-miljo.test.js
 */
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');

let ok = 0, feil = 0;
function sjekk(navn, faktisk, forventet) {
    const a = JSON.stringify(faktisk), b = JSON.stringify(forventet);
    if (a === b) ok++;
    else { feil++; console.log(`FEIL  ${navn}\n      fikk      ${a}\n      forventet ${b}`); }
}

const rot = path.join(__dirname, '..', '..');
const plattform = require('../src/lib/plattform');

const iMiljo = (navn, fn) => {
    const foer = process.env.MILJO;
    process.env.MILJO = navn;
    try { return fn(); } finally {
        if (foer === undefined) delete process.env.MILJO; else process.env.MILJO = foer;
    }
};

// ---------- 1. plattformen ----------
sjekk('preview er et kjent miljø', plattform.KJENTE_MILJOER.has('preview'), true);
sjekk('preview kjører INGEN timere', iMiljo('preview', plattform.stotterTimere), false);
sjekk('preview står ikke i KJORER_TIMERE', plattform.KJORER_TIMERE.has('preview'), false);
sjekk('preview venter på bakgrunnsjobbene', iMiljo('preview', plattform.maaVentePaaBakgrunnsarbeid), true);
sjekk('preview løser Key Vault-referanser', plattform.LØSER_KEYVAULT_REFERANSER.has('preview'), true);
{
    const { jobbOversikt } = require('../src/lib/jobber');
    const o = iMiljo('preview', jobbOversikt);
    sjekk('Jobber-fanen i preview: ingen trigger, «Kjør nå» gjelder', [...new Set(o.map(j => j.trigger))], ['ingen']);
}

// ---------- 2. SWA-konfigurasjonen ----------
const { previewKonfig } = require('../../scripts/preview-swa-config');
const prod = JSON.parse(fs.readFileSync(path.join(rot, 'staticwebapp.config.prod.json'), 'utf8'));
const pv = previewKonfig(prod);
const rute = (k, navn) => (k.routes || []).find(r => r.route === navn);
{
    // Samme innlogging, samme hoder, samme reserveside: preview SKAL se ut som prod.
    for (const felt of ['auth', 'globalHeaders', 'responseOverrides', 'navigationFallback']) {
        sjekk(`${felt} er som i prod`, pv[felt], prod[felt]);
    }
    sjekk('prod-fila er ikke endret', JSON.stringify(prod).includes('"/*"'), false);

    // Hver rute i prod finnes i preview — og de anonyme er fortsatt anonyme.
    // Flytene som kaller tilbake har ingen innlogging; en lukket rute her er
    // en kvittering som aldri kommer fram.
    const mangler = prod.routes.filter(r => !rute(pv, r.route)).map(r => r.route);
    sjekk('alle prod-rutene finnes i preview', mangler, []);
    const anonymeProd = prod.routes.filter(r => (r.allowedRoles || []).includes('anonymous')).map(r => r.route);
    sjekk('de anonyme rutene er fortsatt anonyme',
        anonymeProd.filter(n => !(rute(pv, n)?.allowedRoles || []).includes('anonymous')), []);
    sjekk('plattformens rolleoppslag er åpent', rute(pv, '/api/roller-swa')?.allowedRoles, ['anonymous']);

    // Bare admin.
    const innlogget = pv.routes.filter(r => (r.allowedRoles || []).includes('authenticated')).map(r => r.route);
    sjekk('ingen rute nøyer seg med innlogging, bortsett fra avvisningsloggen', innlogget, ['/api/tilgang-avvist']);
    sjekk('API-et krever admin', rute(pv, '/api/*')?.allowedRoles, ['admin']);
    sjekk('forsiden krever admin', rute(pv, '/')?.allowedRoles, ['admin']);
    sjekk('editoren krever admin', rute(pv, '/editor.html')?.allowedRoles, ['admin']);
    const siste = pv.routes[pv.routes.length - 1];
    sjekk('alt annet krever admin — siste regel er /*', siste, { route: '/*', allowedRoles: ['admin'] });

    // Den som ikke slipper inn, må se hvorfor. Siden for avvist tilgang må stå
    // FØR /*, ellers treffes den aldri.
    const i = (n) => pv.routes.findIndex(r => r.route === n);
    sjekk('siden for avvist tilgang er åpen', rute(pv, '/ingen-tilgang.html')?.allowedRoles, ['anonymous']);
    sjekk('og står før /*', i('/ingen-tilgang.html') < i('/*'), true);
    sjekk('innlogging og utlogging står før /*', [i('/login') < i('/*'), i('/logout') < i('/*')], [true, true]);
    sjekk('/js/* står før /* (siden for avvist tilgang laster skript derfra)', i('/js/*') < i('/*'), true);
    sjekk('ingen rute står to ganger', new Set(pv.routes.map(r => r.route)).size, pv.routes.length);
}

// ---------- 3. byggeskriptet bruker regelen ----------
{
    const bygg = (m) => execFileSync('node', [path.join(rot, 'scripts', 'build-config.js'), m], { cwd: rot, stdio: 'pipe' });
    bygg('preview');
    const skrevet = JSON.parse(fs.readFileSync(path.join(rot, 'frontend', 'staticwebapp.config.json'), 'utf8'));
    sjekk('build-config preview skriver den avledede konfigurasjonen', skrevet, pv);
    const config = fs.readFileSync(path.join(rot, 'frontend', 'js', 'config.js'), 'utf8');
    sjekk('og MILJO er preview i frontenden', /"MILJO": "preview"/.test(config), true);
    sjekk('det finnes ingen egen preview-fil å drive fra prod',
        fs.existsSync(path.join(rot, 'staticwebapp.config.preview.json')), false);
    bygg('dev');
}

// ---------- 4. inventaret ----------
{
    const inv = JSON.parse(fs.readFileSync(path.join(rot, 'config', 'env.preview.json'), 'utf8'));
    sjekk('MILJO er preview', inv.MILJO?.value, 'preview');
    sjekk('SWA_URL settes til preview-adressen, ikke prod sin', [!!inv.SWA_URL?.settes_direkte, inv.SWA_URL?.value], [true, undefined]);
    const flyt = Object.keys(inv).filter(n => n.endsWith('_FLOW_URL'));
    sjekk('flyt-URL-ene settes for preview', flyt.filter(n => !inv[n].settes_direkte), []);
    const tidsplaner = Object.keys(inv).filter(n => n.endsWith('_SCHEDULE'));
    sjekk('hver tidsplan sier at den ikke virker her',
        tidsplaner.filter(n => !/Ingen virkning/.test(inv[n].merknad || '')), []);
    sjekk('ADMIN_UPNS sier at den styrer hvem som kommer inn', /HVEM SOM KOMMER INN/.test(inv.ADMIN_UPNS?.merknad || ''), true);
}

console.log(`\n${ok} OK, ${feil} feil`);
process.exit(feil ? 1 : 0);
