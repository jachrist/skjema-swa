/**
 * Miljønavnet, og det i helsesjekken som avhenger av det.
 *
 * Til 30.11.2026 handlet testen mest om unntak per miljø: `AAD_CLIENT_SECRET`
 * hørte hjemme i pilot, men ikke i prod, og `production` (v2-prod) skulle
 * leses som pilot. Pilot og v2-prod er lagt ned, og med dem aliaset og
 * unntakene. Det som står igjen:
 *
 *   - `MILJO` leses som det står, uten alias
 *   - rådet for en uløst Key Vault-referanse følger miljøet
 *   - lista over miljønavn i lib/plattform.js og scripts/build-config.js er lik
 *   - avtrykkene for hemmelighetene som deles med dataene
 *
 * Kjøres med:  node api/test/system-miljo.test.js
 */
// system.js gjoer `require('@azure/functions')` for aa registrere rutene.
// Testene skal kunne kjoere uten node_modules (se CLAUDE.md), saa pakken
// stubbes: `app.http()` registrerer bare handlere, og vi tester rene
// funksjoner ved siden av dem.
//
// Fram til 17.09.2026 sto det en try/catch her som hoppet over hele fila naar
// pakken manglet. Den manglet alltid — verken `npm test` lokalt eller deployen
// installerer avhengigheter foer testene — saa denne fila har aldri kjoert. En
// test som alltid hopper over er verre enn ingen test: den teller som groenn.
const Module = require('module');
// Rutene system.js registrerer, slik at testen kan kjøre den ekte handleren.
const ruter = {};
const origLoad = Module._load;
Module._load = function (forespurt, ...rest) {
    if (forespurt === '@azure/functions') return { app: { http(navn, def) { ruter[navn] = def; } } };
    return origLoad.call(this, forespurt, ...rest);
};

let modul = null;
try {
    modul = require('../src/functions/system');
} catch (e) {
    console.log('FEIL  kunne ikke laste system.js:', e.message);
    process.exit(1);
} finally {
    Module._load = origLoad;
}

let ok = 0, feil = 0;
function sjekk(navn, faktisk, forventet) {
    const a = JSON.stringify(faktisk), b = JSON.stringify(forventet);
    if (a === b) ok++;
    else { feil++; console.log(`FEIL  ${navn}\n      fikk      ${a}\n      forventet ${b}`); }
}

if (!modul?._miljonavn) {
    console.log('FEIL  system.js eksporterer ikke _miljonavn');
    process.exit(1);
}
const { _miljonavn: miljonavn } = modul;

const før = process.env.MILJO;

// ---------- MILJO leses som det står ----------
//
// Til 30.11.2026 ble `production` (v2-prod) lest som pilot, og helsesjekken
// hadde unntak per miljø for AAD_* (`KUN_I_MILJO`). Begge er borte med v2.
{
    process.env.MILJO = 'prod';
    sjekk('prod er prod', miljonavn(), 'prod');
    process.env.MILJO = 'dev';
    sjekk('dev er dev', miljonavn(), 'dev');
    process.env.MILJO = '  Prod \n';
    sjekk('store bokstaver og mellomrom teller ikke', miljonavn(), 'prod');
    // Ingen alias igjen: de gamle navnene er ukjente, ikke rutet om.
    for (const gammel of ['production', 'pilot', 'development']) {
        process.env.MILJO = gammel;
        sjekk(`${gammel} sendes uendret videre`, miljonavn(), gammel);
    }
    delete process.env.MILJO;
    sjekk('uten MILJO: tom streng', miljonavn(), '');
}

// ---------- helsesjekken viser ikke AAD_* lenger ----------
//
// De står på SWA-ressursen og leses av plattformen. I v3 er API-et en egen
// Function App, og en verdi der ville vært en kopi ingen bruker.
{
    const fs = require('fs');
    const path = require('path');
    const kilde = fs.readFileSync(path.join(__dirname, '..', 'src', 'functions', 'system.js'), 'utf8')
        .replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '');
    sjekk('ingen AAD_* i lista helsesjekken viser', /'AAD_CLIENT_(ID|SECRET)'/.test(kilde), false);
    sjekk('ingen unntak per miljø igjen', /KUN_I_MILJO|medForventning/.test(kilde), false);
}

// ---------- uløst Key Vault-referanse: ett symptom, to årsaker ----------
//
// En Function App løser referanser; lokalt (`func start`) gjør det ikke.
// Rådet må følge miljøet. Helsesjekken ga 16.10.2026 et aktivt feil råd i
// dev — «lim inn verdien som klartekst» — mens referansene der virket, og
// det samme gjaldt prod v3 til 30.11.2026.
{
    const uloest = modul._uloestReferanse;
    const maskLengde = modul._maskLengde;
    sjekk('system.js eksporterer det testen trenger',
        typeof uloest === 'function' && typeof maskLengde === 'function', true);

    for (const m of ['dev', 'prod']) {
        process.env.MILJO = m;
        const her = uloest();
        sjekk(`${m}: sier at plattformen LØSER dem`, /LØSER dem/.test(her), true);
        sjekk(`${m}: ber IKKE om klartekst eller SWA Configuration`, /klartekst|SWA Configuration/.test(her), false);
        sjekk(`${m}: navngir de tre mulige årsakene`,
            /secreten finnes ikke/.test(her) && /Key Vault Secrets User/.test(her)
                && /keyVaultReferenceIdentity/.test(her), true);
    }

    process.env.MILJO = 'lokal';
    sjekk('lokal: peker på local.settings.json', /local\.settings\.json/.test(uloest()), true);

    // Et ukjent miljø skal få BEGGE årsakene, ikke den ene gjettet.
    process.env.MILJO = 'staging';
    const ukjent = uloest();
    sjekk('ukjent miljø: nevner begge årsakene',
        /lokalt/.test(ukjent) && /Function App/.test(ukjent), true);

    // Og den ekte inngangen: maskLengde skal kjenne igjen referansestrengen.
    process.env.MILJO = 'dev';
    const ref = maskLengde('@Microsoft.KeyVault(SecretUri=https://kv.vault.azure.net/secrets/x/)');
    sjekk('referansestreng gir feilmelding', typeof ref.feil === 'string' && ref.feil.length > 0, true);
    sjekk('referansestreng rapporteres som satt', ref.satt, true);
    // En vanlig verdi skal IKKE få feilmeldingen.
    const vanlig = maskLengde('en-helt-vanlig-hemmelighet');
    sjekk('vanlig verdi har ingen feil', vanlig.feil, undefined);
    sjekk('vanlig verdi rapporterer lengde', vanlig.lengde, 26);
    // Tom verdi er «ikke satt», ikke en uløst referanse.
    sjekk('tom verdi er ikke satt', maskLengde(''), { satt: false });
}

// ---------- én regel, to filer ----------
//
// system.js og scripts/build-config.js har hver sin liste over miljønavn.
// De drev fra hverandre før: build-config rutet `development` til pilot mens
// KJENTE_MILJOER regnet det som et eget miljø. Denne testen leser BEGGE og
// krever likt svar — formen CLAUDE.md foreskriver for en regel som må finnes
// to steder.
{
    const fs = require('fs');
    const path = require('path');
    const rot = path.join(__dirname, '..', '..');
    // Miljønavnene flyttet fra functions/system.js til lib/plattform.js
    // 17.10.2026, sammen med plattformens evner — det er den samme typen
    // liste, og den endres på de samme dagene.
    const sysKilde = fs.readFileSync(path.join(rot, 'api', 'src', 'lib', 'plattform.js'), 'utf8');
    const byggKilde = fs.readFileSync(path.join(rot, 'scripts', 'build-config.js'), 'utf8');

    const navnFra = (kilde, m) => {
        const t = new RegExp(m).exec(kilde);
        if (!t) return null;
        return [...t[1].matchAll(/'([a-z]+)'/g)].map(x => x[1]).sort();
    };

    const kjente = navnFra(sysKilde, "KJENTE_MILJOER = new Set\\(\\[([^\\]]*)\\]");
    const godtatt = navnFra(byggKilde, "!\\[([^\\]]*)\\]\\.includes\\(miljo\\)");
    sjekk('fant KJENTE_MILJOER', Array.isArray(kjente), true);
    sjekk('fant lista i build-config', Array.isArray(godtatt), true);

    sjekk('samme miljønavn i system.js og build-config.js', godtatt, kjente);

    // Ingen byggnavn rutes om. `development` bygde pilot til 15.10.2026,
    // `production` gjorde det til 27.10.2026 — og var da navnet på v2-PROD.
    sjekk('development er borte fra build-config', /'development'/.test(byggKilde), false);
    sjekk('production er borte fra build-config', /'production'/.test(byggKilde), false);

    // Fila heter etter miljøet, og MILJO skal si det samme. env.pilot.json sa
    // `MILJO=production` til 27.10.2026, mens pilot faktisk svarte `pilot`.
    for (const m of ['dev', 'prod', 'preview']) {
        const verdi = JSON.parse(fs.readFileSync(path.join(rot, 'config', `env.${m}.json`), 'utf8')).MILJO?.value;
        sjekk(`env.${m}.json: MILJO er ${m}`, verdi, m);
    }
    sjekk('development er borte fra system.js', /'development'/.test(sysKilde), false);
    sjekk('pilot er borte fra begge', [/'pilot'/.test(sysKilde), /'pilot'/.test(byggKilde)], [false, false]);
}

// ---------- avtrykk for hemmelighetene som deles med dataene ----------
//
// HASH_SALT, OTP_HMAC_KEY og FLOW_CALLBACK_KEY må være like i alle apper som
// deler lagringen. Helsesjekken viste bare lengden, og to ulike verdier kan ha
// samme lengde. Funnet 28.10.2026, før cutover. Handleren kjøres ekte.
(async () => {
    const avtrykk = modul._avtrykk;
    sjekk('avtrykket er 8 heksetegn', /^[0-9a-f]{8}$/.test(avtrykk('en-verdi')), true);
    sjekk('samme verdi gir samme avtrykk', avtrykk('abc'), avtrykk('abc'));
    sjekk('ulik verdi gir ulikt avtrykk', avtrykk('abc') === avtrykk('abd'), false);
    sjekk('de tre står i lista', [...modul._DELES_MED_DATAENE].sort(),
        ['FLOW_CALLBACK_KEY', 'HASH_SALT', 'OTP_HMAC_KEY']);

    const handler = ruter.systemInfo && ruter.systemInfo.handler;
    sjekk('systemInfo-handleren ble fanget', typeof handler, 'function');
    if (typeof handler !== 'function') return;

    const lagret = {};
    const sett = (k, v) => { lagret[k] = process.env[k]; if (v === undefined) delete process.env[k]; else process.env[k] = v; };
    sett('ADMIN_UPNS', 'admin@test.no');
    sett('MILJO', 'prod');
    sett('HASH_SALT', 'et-hemmelig-salt');
    sett('OTP_HMAC_KEY', '@Microsoft.KeyVault(SecretUri=https://kv-fhsskjema-pilot.vault.azure.net/secrets/otp/)');
    sett('FLOW_CALLBACK_KEY', undefined);
    sett('SCHEDULER_KEY', 'skal-ikke-ha-avtrykk');
    const principal = Buffer.from(JSON.stringify({ userDetails: 'admin@test.no', userRoles: ['authenticated'] })).toString('base64');
    const request = { headers: { get: (h) => (h.toLowerCase() === 'x-ms-client-principal' ? principal : null) } };
    try {
        const svar = await handler(request, { log() {} });
        const h = (svar.jsonBody || {}).hemmeligeEnv || {};
        sjekk('satt verdi får avtrykk', h.HASH_SALT && h.HASH_SALT.avtrykk, avtrykk('et-hemmelig-salt'));
        sjekk('og verdien selv står ikke i svaret',
            JSON.stringify(svar.jsonBody).includes('et-hemmelig-salt'), false);
        // En referanse som ikke ble løst har ingen verdi å sammenligne.
        sjekk('uløst referanse får avtrykk null', h.OTP_HMAC_KEY && h.OTP_HMAC_KEY.avtrykk, null);
        // Alltid satt for de tre — null, ikke en manglende nøkkel.
        sjekk('ikke satt gir avtrykk null',
            h.FLOW_CALLBACK_KEY && 'avtrykk' in h.FLOW_CALLBACK_KEY ? h.FLOW_CALLBACK_KEY.avtrykk : 'mangler', null);
        // Per-app-nøkler skal IKKE ha avtrykk: de skal være ulike.
        sjekk('SCHEDULER_KEY har ikke avtrykk', h.SCHEDULER_KEY && 'avtrykk' in h.SCHEDULER_KEY, false);
    } catch (e) {
        sjekk('handleren kjørte uten å kaste', e.message, null);
    } finally {
        for (const [k, v] of Object.entries(lagret)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
    }
})().then(() => {
    if (før === undefined) delete process.env.MILJO; else process.env.MILJO = før;
    console.log(`\n${ok} OK, ${feil} feil`);
    process.exit(feil ? 1 : 0);
}).catch((e) => {
    console.log('FEIL  testen kastet:', e.message);
    process.exit(1);
});
