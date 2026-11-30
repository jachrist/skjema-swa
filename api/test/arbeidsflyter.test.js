/**
 * Noen få ting arbeidsflytene må holde.
 *
 * Testen er her fordi `.github/workflows/` er det ene stedet i repoet der en
 * feil ikke gir seg til kjenne før den har fått en konsekvens i et ekte miljø.
 *
 * Reglene:
 *
 *   **Hver deploy kjører testene først.** `CLAUDE.md` sier det, og uten steget
 *   ruller en rød suite rett ut. Det er den eneste porten mellom en dårlig
 *   commit og et miljø med brukere i.
 *
 *   **Ingen deploy kan utløses av en push eller en PR.** SWA-actionen lager
 *   et preview-miljø per PR, og Azures egen genererte workflow HAR den
 *   triggeren: regenererer noen fila, kommer den tilbake av seg selv. Og en
 *   automatisk trigger på en prod-deploy gjør produksjon ett uhell unna.
 *
 *   **«Deploy v3» verifiserer at utrullingen landet** — frontend i
 *   `/js/config.js`, API i `/api/ping`. 12.10.2026 meldte kjøring #45
 *   suksess, og prod serverte fortsatt #44 sin build fra 7. oktober.
 *
 * Til 30.11.2026 var det tre deploy-arbeidsflyter for v2 og v3 (deploy-prod,
 * deploy-dev og deploy-funcapp-pilot), med egne regler her. De er slettet;
 * reglene som fortsatt gjelder, står nå mot deploy-v3.yml.
 *
 * Kjøres med:  node api/test/arbeidsflyter.test.js
 */
const fs = require('fs');
const path = require('path');

let ok = 0, feil = 0;
function sjekk(navn, faktisk, forventet) {
    const a = JSON.stringify(faktisk), b = JSON.stringify(forventet);
    if (a === b) ok++;
    else { feil++; console.log(`FEIL  ${navn}\n      fikk      ${a}\n      forventet ${b}`); }
}

const rot = path.join(__dirname, '..', '..');
const mappe = path.join(__dirname, '..', '..', '.github', 'workflows');
const les = (f) => fs.readFileSync(path.join(mappe, f), 'utf8');

/**
 * Hent `on:`-blokken uten en YAML-parser.
 *
 * Testene skal kunne kjøre uten `node_modules`, så js-yaml er ikke
 * tilgjengelig. Blokken er alt fra linja `on:` til neste linje uten innrykk.
 */
function triggere(kilde) {
    const linjer = kilde.split('\n');
    const start = linjer.findIndex(l => /^on:\s*$/.test(l));
    if (start === -1) return [];
    const ut = [];
    for (let i = start + 1; i < linjer.length; i++) {
        const l = linjer[i];
        if (/^\S/.test(l)) break;                       // ny toppnivå-nøkkel
        if (/^\s*#/.test(l) || !l.trim()) continue;     // kommentar eller tom
        const m = /^  ([a-z_]+):/.exec(l);              // nøyaktig to mellomrom
        if (m) ut.push(m[1]);
    }
    return ut;
}

const deployer = fs.readdirSync(mappe).filter(f => f.startsWith('deploy-'));
sjekk('fant deploy-arbeidsflyter', deployer.length >= 2, true);

for (const fil of deployer) {
    const kilde = les(fil);
    // Testene før utrullingen, ikke etter — rekkefølgen er hele poenget.
    sjekk(`${fil}: kjører testene`, /run: node scripts\/kjor-tester\.js/.test(kilde), true);
    sjekk(`${fil}: bare manuell`, triggere(kilde), ['workflow_dispatch']);

    // Hvilken action som gjør utrullingen varierer: SWA-appen deployes med
    // static-web-apps-deploy, et API på en egen Function App med
    // functions-action. Regelen er den samme, og den skal uttrykkes mot det
    // steget som faktisk ruller ut — ikke mot ett bestemt actionnavn.
    //
    // Sto navnet hardkodet, ville en ny arbeidsflyt med en annen action fått
    // indexOf === -1, og sammenligningen svart «testene kjøres ikke først» om
    // en fil der de gjør nøyaktig det.
    // `uses: `-linja, ikke navnet hvor som helst. 27.10.2026 fikk
    // en arbeidsflyt en kommentar øverst som nevner
    // `Azure/functions-action` for å forklare de to autentiseringsveiene —
    // og da fant indexOf den FØR «Kjør tester», i en fil der rekkefølgen var
    // uendret. En test som leter etter en kommando i prosa svarer på feil
    // spørsmål.
    // Markørene står uten eiernavn (`Azure/`), så `uses: ` + markør treffer
    // ikke — den ekte linja er `uses: Azure/functions-action@v1`. Regexen
    // hopper over eiernavnet, men krever fortsatt at det ER en uses-linje.
    const UTRULLING = ['static-web-apps-deploy', 'functions-action', 'azure/webapps-deploy'];
    const utrulling = UTRULLING
        .map(a => kilde.toLowerCase().search(new RegExp('uses:\\s*\\S*' + a.replace('/', '\\/'))))
        .filter(i => i !== -1);
    sjekk(`${fil}: har et utrullingssteg`, utrulling.length > 0, true);
    sjekk(`${fil}: testene kjøres før deployen`,
        utrulling.every(i => kilde.indexOf('kjor-tester.js') < i), true);
}

// ---------- ci ----------
{
    const t = triggere(les('ci.yml'));
    sjekk('ci: både PR og main', t.sort(), ['pull_request', 'push']);
    // Steget «som deploy» skal ha det deploy har: ingen pakker OG et MILJO.
    const somDeploy = les('ci.yml').split(/\n\s+- name: /).find(s => /^Kjør tester uten node_modules/.test(s)) || '';
    sjekk('ci: steget som deploy kjører uten pakker', /--uten-pakker/.test(somDeploy), true);
    sjekk('ci: og med MILJO satt, som deploy', /\n\s+env:\s*\n\s+MILJO: \w+/.test(somDeploy), true);
}

// ---------- 7. ingen peker på en arbeidsflyt som ikke finnes ----------
//
// `steg1-funcapp.ps1` ba deg kjøre «Deploy innhold til prøve-SWA (steg 1)».
// Den fulgte steg 1-forsøket 14.10.2026 og ble revet med det, mens
// henvisningen ble stående. 21.10.2026 lette noen etter den i Actions-fanen
// midt i en prod-gjennomkjøring.
//
// En henvisning til noe som ikke finnes er dyrere enn en manglende
// henvisning: den som leter, antar at feilen er hos dem selv.
{
    const navn = new Set(
        fs.readdirSync(mappe).filter(f => f.endsWith('.yml'))
            .map(f => /^name:\s*(.+)$/m.exec(fs.readFileSync(path.join(mappe, f), 'utf8')))
            .filter(Boolean).map(m => m[1].trim()));
    sjekk('fant navnene på arbeidsflytene', navn.size >= 3, true);

    // Navn som ER borte, og som nevnes med vilje som historikk. Lista er
    // kort og synlig — det er forskjellen på et dokumentert fravær og en
    // død henvisning.
    const HISTORISKE = new Set(['Deploy innhold til prøve-SWA (steg 1)',
        // Slettet 30.11.2026, nevnt som historikk der veien er beskrevet.
        'Deploy frontend til dev-SWA', 'Deploy prod eller pilot']);

    const kilder = [
        ...fs.readdirSync(path.join(rot, 'scripts')).filter(f => f.endsWith('.ps1'))
            .map(f => ['scripts/' + f, fs.readFileSync(path.join(rot, 'scripts', f), 'utf8')]),
        ['docs/KOKEBOK-PROD-V3.md',
            fs.readFileSync(path.join(rot, 'docs', 'KOKEBOK-PROD-V3.md'), 'utf8')],
        // Installasjonsveiledningen kjører arbeidsflytene med `gh workflow
        // run "<navn>"` — et navn som ikke finnes der, feiler først i Cloud Shell.
        ['docs/INSTALLASJONSVEILEDNING.md',
            fs.readFileSync(path.join(rot, 'docs', 'INSTALLASJONSVEILEDNING.md'), 'utf8')]
    ];

    // Bare navn som ser ut som en arbeidsflyt her: «Deploy …», «Refresh …»,
    // «Backup», «Synkroniser …». Ellers fanger regelen all sitert tekst.
    const SER_UT_SOM = /^(Deploy|Refresh|Backup|Send|Sjekk|Synkroniser|Oppdater|Purre|CI)\b/;
    const ukjente = [];
    for (const [fil, tekst] of kilder) {
        for (const m of tekst.matchAll(/«([^»]{3,60})»/g)) {
            const n = m[1].trim();
            if (!SER_UT_SOM.test(n)) continue;
            if (navn.has(n) || HISTORISKE.has(n)) continue;
            ukjente.push(`${fil}: ${n}`);
        }
        // Og navnet en kommando starter arbeidsflyten med. Det er ikke en
        // henvisning, men en kjøring: `gh` svarer «could not find any
        // workflows named …» midt i installasjonen.
        for (const m of tekst.matchAll(/gh workflow run "([^"]+)"/g)) {
            if (!navn.has(m[1])) ukjente.push(`${fil}: gh workflow run "${m[1]}"`);
        }
    }
    sjekk('alle arbeidsflyter det henvises til finnes', ukjente, []);
    sjekk('installasjonsveiledningen kjører arbeidsflyter ved navn',
        /gh workflow run "/.test(kilder.find(([f]) => f.endsWith('INSTALLASJONSVEILEDNING.md'))[1]), true);
}

// ---------- deploy-v3.yml: én utrulling for v3 ----------
//
// Laget 28.11.2026. Valgene er bare miljøet og om API-et skal med; token og
// Function App følger av miljøet. Det er hele poenget: et fritt appnavn og
// et fritt hemmelighetsnavn er to steder å skrive feil i produksjon.
{
    const w = les('deploy-v3.yml');
    sjekk('v3: bare manuell', triggere(w), ['workflow_dispatch']);
    sjekk('v3: miljøet er dev, prod eller preview, dev som standard',
        [/options: \[dev, prod, preview\]/.test(w), /miljo:[\s\S]*?default: 'dev'/.test(w)], [true, true]);
    sjekk('v3: API-et er en bryter', /deploy_api:\s*\n\s*description:[^\n]*\n\s*required: false\s*\n\s*default: true\s*\n\s*type: boolean/.test(w), true);
    sjekk('v3: ingen frie navn å skrive feil i', /appnavn:|swa_token_secret:/.test(w), false);
    sjekk('v3: GitHub-miljøet og konfigurasjonen følger valget',
        [/environment: \$\{\{ inputs\.miljo \}\}/.test(w), /build-config\.js \$\{\{ inputs\.miljo \}\}/.test(w)], [true, true]);
    sjekk('v3: tokenet følger miljøet',
        /SWA_TOKEN_NAVN: \$\{\{ inputs\.miljo == 'prod' && 'AZURE_STATIC_WEB_APPS_API_TOKEN_PROD_V3' \|\| inputs\.miljo == 'preview' && 'AZURE_STATIC_WEB_APPS_API_TOKEN_PREVIEW' \|\| 'AZURE_STATIC_WEB_APPS_API_TOKEN_DEV' \}\}/.test(w), true);
    // Preview og prod er to SWA-er i samme tenant: preview-frontenden på prod
    // slipper bare admin inn i produksjon. Tokenene sammenlignes begge veier.
    sjekk('v3: preview-tokenet sammenlignes med prod sitt, og omvendt',
        [/"\$MILJO" = "preview" \][^\n]*"\$SWA_TOKEN" = "\$PROD_TOKEN"/.test(w), /"\$MILJO" = "prod" \][^\n]*"\$SWA_TOKEN" = "\$PREVIEW_TOKEN"/.test(w)],
        [true, true]);
    sjekk('v3: preview som lander på prod, stopper', /\*kind-mud\*[^\n]*\)\s*\n\s*echo "::error::Preview-frontenden landet på PROD[\s\S]*?exit 1/.test(w), true);
    sjekk('v3: ikke v2-prod sitt token til utrullingen',
        /azure_static_web_apps_api_token: \$\{\{ secrets\[env\.SWA_TOKEN_NAVN\] \}\}/.test(w), true);
    sjekk('v3: prod-tokenet sammenlignes med v2-prod sitt', /"\$SWA_TOKEN" = "\$V2_TOKEN"/.test(w), true);
    sjekk('v3: Function App-en følger miljøet, og preview heter -we',
        /APPNAVN: \$\{\{ inputs\.miljo == 'preview' && 'fa-skjema-3-preview-we' \|\| format\('fa-skjema-3-\{0\}', inputs\.miljo\) \}\}/.test(w), true);
    // Den ødelagte appen fra 30.11.2026 skal aldri få en deploy.
    // Uten profil faller jobben tilbake på tjenestehovedobjektet, og feilen
    // «doesn't exist» peker da på feil ting. Advarselen skal navngi miljøet.
    sjekk('v3: manglende profil gir en advarsel med miljøet',
        /::warning::Ingen AZURE_FUNCAPP_PUBLISH_PROFILE i GitHub-miljøet «\$MILJO»/.test(w), true);
    sjekk('v3: den ødelagte fa-skjema-3-preview er ikke et mål', /fa-skjema-3-preview['"\s]/.test(w.replace(/^\s*#.*$/gm, '')), false);
    sjekk('v3: ingen Managed Functions på SWA-en', /api_location: ""/.test(w) && !/api_location: "api"/.test(w), true);

    // Hvert API-steg står bak bryteren — et steg uten `if:` ville kjørt
    // azure/login eller functions-action også når API-et ikke skal med.
    const steg = w.split(/\n      - (?=name:|uses:)/).slice(1);
    const apiSteg = steg.filter(s => /working-directory: api|id: auth|azure\/login|functions-action/.test(s));
    sjekk('v3: fire API-steg', apiSteg.length, 4);
    sjekk('v3: alle API-stegene står bak bryteren', apiSteg.every(s => /\n\s+if: inputs\.deploy_api\b/.test(s)), true);
    const i = (re) => steg.findIndex(s => re.test(s));
    sjekk('v3: testene før API-et, API-et før frontenden, frontenden før verifiseringen',
        i(/kjor-tester/) < i(/functions-action/) && i(/functions-action/) < i(/static-web-apps-deploy/)
            && i(/static-web-apps-deploy/) < i(/Verifiser at utrullingen landet/), true);

    const v = steg[i(/Verifiser at utrullingen landet/)] || '';
    sjekk('v3: verifiserer adressen fra opplastingen', /steps\.swa\.outputs\.static_web_app_url/.test(v), true);
    sjekk('v3: frontenden mot /js/config.js, API-et mot /api/ping',
        [/\/js\/config\.js/.test(v), /\/api\/ping/.test(v)], [true, true]);
    // 30.11.2026 meldte første prod-kjøring «(intet svar)» fra API-et tolv
    // ganger, og det var umulig å si hvorfor. Svaret skal si hva som kom.
    const apiFn = /api\(\) \{[\s\S]*?\n\s*\}\n/.exec(v)?.[0] || '';
    sjekk('v3: API-sjekken følger videresendinger', /curl -sSL/.test(apiFn), true);
    sjekk('v3: API-sjekken melder HTTP-koden når commit mangler', /http_code/.test(apiFn) && /HTTP \$kode/.test(apiFn), true);
    sjekk('v3: venter lenger når API-et er med', /if \[ "\$MED_API" = "true" \]; then ANTALL=\d+/.test(v), true);
    sjekk('v3: stopper hvis frontenden landet på gentle-dune', /\*gentle-dune\*\)[\s\S]*?exit 1/.test(v), true);

    // Kapittel 8 i kokeboka setter de samme hemmelighetene — kokebok.test.js
    // sjekker det mot denne fila.

    // ---- reglene fra de slettede arbeidsflytene (30.11.2026) ----
    //
    // Verifiseringen må FELLE kjøringen. Et steg som bare skriver avviket, er
    // «grønn deploy, gammel kode» igjen.
    sjekk('v3: frontenden leses i BUILD-blokken', /t\.find\('BUILD'\)/.test(v), true);
    sjekk('v3: og sammenlignes med commiten som ble rullet ut', /github\.sha/.test(v), true);
    sjekk('v3: avvik feller kjøringen med ::error::', /::error::Utrullingen ble rapportert vellykket[\s\S]{0,800}exit 1/.test(v), true);
    sjekk('v3: manglende adresse feller også', /\[ -z "\$MAAL" \][\s\S]{0,300}exit 1/.test(v), true);

    // To veier inn til Function App-en: publiseringsprofil (vinner) eller
    // tjenestehovedobjekt. Innloggingen må være betinget — med tom `creds`
    // feiler azure/login med en JSON-feil som peker mot hemmeligheten — og
    // valget leses fra et steg-utdata, ikke fra `env` i en `if:`.
    sjekk('v3: deploy-steget tar imot en publiseringsprofil',
        /publish-profile: \$\{\{ secrets\.AZURE_FUNCAPP_PUBLISH_PROFILE \}\}/.test(w), true);
    sjekk('v3: veien avgjøres av om profilen er satt',
        /HAR_PROFIL: \$\{\{ secrets\.AZURE_FUNCAPP_PUBLISH_PROFILE != '' \}\}/.test(w), true);
    sjekk('v3: innloggingen hoppes over når profilen finnes',
        /if: inputs\.deploy_api && steps\.auth\.outputs\.profil != 'true'\s*\n\s*uses: azure\/login@v2/.test(w), true);
    sjekk('v3: veien settes som steg-utdata, og ingen if leser env',
        [/echo "profil=\$HAR_PROFIL" >> "\$GITHUB_OUTPUT"/.test(w), /if: env\.HAR_PROFIL/.test(w)], [true, false]);
    sjekk('v3: sammendraget sier hvilken vei',
        /API-deploy: publiseringsprofil/.test(w) && /API-deploy: tjenestehovedobjekt/.test(w), true);

    // De slettede arbeidsflytene skal ikke komme tilbake ved et uhell.
    sjekk('de gamle deploy-arbeidsflytene er borte',
        ['deploy-prod.yml', 'deploy-dev.yml', 'deploy-funcapp-pilot.yml', 'deploy-pilot.yml']
            .filter(f => fs.existsSync(path.join(mappe, f))), []);
}

console.log(`\n${ok} OK, ${feil} feil  (${deployer.length} deploy-arbeidsflyter)`);
process.exit(feil ? 1 : 0);
