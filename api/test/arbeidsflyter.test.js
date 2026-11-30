/**
 * Noen få ting arbeidsflytene må holde.
 *
 * Testen er her fordi `.github/workflows/` er det ene stedet i repoet der en
 * feil ikke gir seg til kjenne før den har fått en konsekvens i et ekte miljø.
 *
 * Fem regler:
 *
 *   **Hver deploy kjører testene først.** `CLAUDE.md` sier det, og uten steget
 *   ruller en rød suite rett ut. Det er den eneste porten mellom en dårlig
 *   commit og et miljø med brukere i.
 *
 *   **Deploy-workflowen har ingen pull_request-trigger.** SWA-actionen lager et
 *   preview-miljø per PR, og ingen åpner dem — arbeidsflyten er å merge og
 *   teste på pilot. Regelen står her fordi Azures egen genererte workflow HAR
 *   den triggeren: regenererer noen fila, kommer den tilbake av seg selv.
 *
 *   **deploy-prod kjøres bare manuelt.** Den skal aldri kunne utløses av en
 *   push. Får den en automatisk trigger, er produksjon ett uhell unna.
 *
 *   **deploy-prod verifiserer at deployen landet** — i preview like mye som
 *   i produksjon. 12.10.2026 meldte kjøring
 *   #45 suksess, og prod serverte fortsatt #44 sin build fra 7. oktober. Det
 *   ble oppdaget 19.10, etter en formiddag med feilsøking i kode som ikke var
 *   deployet. `CLAUDE.md` har regelen — «ikke anta at deployet kode er
 *   gjeldende» — og steget håndhever den i stedet for å be noen huske den.
 *
 *   **API-deployen til Function App gjør det samme.** Den deployer dev, og
 *   manglet steget til 20.10.2026 — da en backup gikk stille feil vei fordi
 *   Function App-en kjørte eldre kode enn app-settingene forutsatte.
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

    // Hvilken action som gjør utrullingen varierer: SWA-appen deployes med
    // static-web-apps-deploy, et API på en egen Function App med
    // functions-action. Regelen er den samme, og den skal uttrykkes mot det
    // steget som faktisk ruller ut — ikke mot ett bestemt actionnavn.
    //
    // Sto navnet hardkodet, ville en ny arbeidsflyt med en annen action fått
    // indexOf === -1, og sammenligningen svart «testene kjøres ikke først» om
    // en fil der de gjør nøyaktig det.
    // `uses: `-linja, ikke navnet hvor som helst. 27.10.2026 fikk
    // deploy-funcapp-pilot.yml en kommentar øverst som nevner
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

// ---------- pilot og prod er én arbeidsflyt ----------
//
// Slått sammen 22.10.2026. De to filene skilte seg i fem konstanter —
// environment, config-miljø, token-hemmelighet, bekreftelsesord og om
// API-et rulles ut — og var ellers like. To filer som skiller seg i
// konstanter er duplisering: den ene ville før eller siden fått en
// rettelse den andre ikke fikk.
{
    const w = les('deploy-prod.yml');

    sjekk('deploy-pilot.yml finnes ikke lenger',
        fs.existsSync(path.join(mappe, 'deploy-pilot.yml')), false);

    const t = triggere(w);
    sjekk('kun manuell', t.sort(), ['workflow_dispatch']);
    sjekk('ingen preview per PR', t.includes('pull_request'), false);

    // Close-jobben har ingen hendelse å kjøre på uten triggeren, og en jobb
    // som aldri kan kjøre ser ut som en sikkerhetsmekanisme som finnes.
    sjekk('ingen død close-jobb', /close_pull_request_job:/.test(w), false);

    // BEKREFTELSEN MÅ STEMME MED MÅLET.
    //
    // Før sammenslåingen beskyttet ordet mot å kjøre prod-workflowen ved et
    // uhell. Med et nedtrekk beskytter det i tillegg mot å ha valgt feil i
    // nedtrekket — strengere enn før, ikke svakere. Forsvinner den
    // koblingen, er et feilklikk i nedtrekket nok til å treffe prod.
    sjekk('målet er et valg', /miljo:\n\s*description:/.test(w), true);
    sjekk('med begge tenantene', /options: \[pilot, prod\]/.test(w), true);
    sjekk('og pilot er standard — det minst farlige',
        /default: 'pilot'/.test(w), true);
    sjekk('bekreftelsen utledes AV målet',
        /VENTET="DEPLOY-\$\(echo "\$MILJO" \| tr/.test(w), true);
    sjekk('og en som ikke stemmer stopper',
        /if \[ "\$BEKREFT" != "\$VENTET" \]/.test(w), true);

    // Miljøet følger valget, ellers går en pilot-kjøring mot prod sine
    // hemmeligheter og godkjenning.
    sjekk('GitHub-miljøet følger valget',
        /environment: \$\{\{ inputs\.miljo \}\}/.test(w), true);
    sjekk('og konfigurasjonen bygges for samme miljø',
        /build-config\.js \$\{\{ inputs\.miljo \}\}/.test(w), true);

    // Tokenet må ha en standard PER MILJØ. Uten den ville en pilot-kjøring
    // uten eget valg brukt prod-tokenet — og truffet prod.
    sjekk('tokenet har en standard per miljø',
        /inputs\.miljo == 'prod' &&[\s\S]{0,160}ASHY_MEADOW/.test(w), true);

    // ----- navnet på hemmeligheten, og sammendraget som skal bære det -----
    //
    // Kjøring #50 (22.10.2026) meldte «SWA-token fra hemmeligheten ``» —
    // tomt, fordi linja skrev ut `inputs.swa_token_secret` og kjøringen
    // brukte miljøets standard. Linja finnes for å svare på HVILKEN SWA som
    // ble truffet, og svarte ikke på det.
    //
    // Navnet står nå ett sted (SWA_TOKEN_NAVN), og verdien slås opp der den
    // trengs. Blir det to lister igjen, kan de skille lag.
    sjekk('navnet på hemmeligheten står ett sted',
        (w.match(/SWA_TOKEN_NAVN:/g) || []).length, 1);
    sjekk('og ingen slår opp en fast hemmelighet utenom',
        /secrets\.AZURE_STATIC_WEB_APPS/.test(w), false);
    sjekk('vakten slår opp verdien via navnet',
        /SWA_TOKEN: \$\{\{ secrets\[env\.SWA_TOKEN_NAVN\] \}\}/.test(w), true);
    sjekk('og utrullingen bruker samme oppslag',
        /azure_static_web_apps_api_token: \$\{\{ secrets\[env\.SWA_TOKEN_NAVN\] \}\}/.test(w), true);
    sjekk('sammendraget navngir hemmeligheten som FAKTISK ble brukt',
        /SWA-token fra hemmeligheten \\`\$SWA_TOKEN_NAVN\\`/.test(w), true);
    sjekk('ikke valget, som er tomt i normaltilfellet',
        /hemmeligheten \\`\$\{\{ inputs\.swa_token_secret \}\}/.test(w), false);

    // ----- verifiseringen må navngi DET MILJØET den sjekket -----
    //
    // Etter sammenslåingen sto HVA fast på «prod», og en PILOT-deploy meldte
    // «Deploy verifisert: prod kjører <sha>» (kjøring #50). Sjekken traff
    // pilot; det var merkelappen som løy. Et sammendrag som sier at prod er
    // oppdatert når prod ikke er rørt, er verre enn ingen verifisering —
    // ingen har grunn til å mistro det.
    const verifiser = w.slice(w.indexOf('Verifiser at deployen faktisk landet'));
    sjekk('verifiseringen vet hvilket miljø den kjører mot',
        /MILJO: \$\{\{ inputs\.miljo \}\}/.test(verifiser), true);
    sjekk('og merkelappen utledes av det',
        /HVA="\$STOR"/.test(verifiser), true);
    sjekk('ikke en fast «prod»',
        /HVA="prod"/.test(verifiser), false);
    sjekk('preview-merkelappen sier også hvilket miljø',
        /HVA="preview «\$PREVIEW» i \$STOR"/.test(verifiser), true);
    // ----- og den må sjekke SWA-EN SOM FAKTISK BLE DEPLOYET -----
    //
    // Adressen sto i vars.SWA_URL fram til 26.10.2026, og den peker på
    // PILOT. Kjøring #49 rullet ut til prod-SWA-en og verifiserte mot pilot;
    // den ble grønn bare fordi pilot tilfeldigvis bar samme commit den
    // formiddagen. Det er nøyaktig den stille feilen steget finnes for.
    //
    // `static_web_app_url` følger TOKENET, ikke miljønavnet — og det er
    // avgjørende, for `miljo` har to verdier mens prod har to SWA-er (v2 og
    // v3) som velges med swa_token_secret. Én variabel per miljø kan ikke
    // være riktig for begge.
    sjekk('adressen kommer fra deploy-steget selv',
        /DEPLOYET_URL: \$\{\{ steps\.builddeploy\.outputs\.static_web_app_url \}\}/.test(verifiser), true);
    sjekk('og ikke fra en variabel som kan peke på en annen SWA',
        /vars\.SWA_URL/.test(verifiser), false);
    // En reserve som kan peke feil er verre enn ingen reserve: det var
    // nettopp reserven som ga det grønne svaret i #49.
    sjekk('ingen reserveadresse å falle tilbake på',
        /MAAL="\$MILJO_URL"|MAAL="\$\{MILJO_URL/.test(verifiser), false);

    // Skråstrek bakerst ga «…net//api/ping». Det gikk, men en adresse i en
    // logg skal kunne limes rett inn.
    sjekk('skråstrek bakerst fjernes før adressen settes sammen',
        /MAAL="\$\{DEPLOYET_URL%\/\}"/.test(verifiser), true);
}

// ---------- prod ----------
{
    const t = triggere(les('deploy-prod.yml'));
    sjekk('prod: bare manuell', t, ['workflow_dispatch']);
    const kilde = les('deploy-prod.yml');
    // Bekreftelsen er det som skiller «kjør denne» fra «kjør denne mot
    // produksjon».
    sjekk('prod: krever bekreftelse', /DEPLOY-PROD/.test(kilde), true);
    // Det navngitte preview-miljøet er en bevisst mulighet, ikke en rest.
    sjekk('prod: preview-valget finnes', /preview:/.test(kilde), true);
}

// ---------- ci ----------
{
    const t = triggere(les('ci.yml'));
    sjekk('ci: både PR og main', t.sort(), ['pull_request', 'push']);
}

// ---------- 4. prod-deployen verifiserer seg selv ----------
//
// En grønn workflow beviser at FILENE ble lastet opp, ikke at de serveres.
// Steget leser byggstempelet og sammenligner med commiten som ble deployet.
//
// MOT /js/config.js, IKKE /api/ping. Denne jobben ruller ut FRONTEND. På v2
// lå API-et på samme SWA og bar samme SHA, så /api/ping virket. På v3 er
// API-et en lenket Function App med sin egen deploy og sin egen SHA, og
// frontend-deployen kunne aldri bli grønn: 27.10.2026 feilet den tolv
// forsøk på rad mens prod kjørte nøyaktig den commiten som ble rullet ut.
//
// `build-config.js` skriver stempelet to steder nettopp fordi «en av dem kan
// bli hengende, og da vil man vite hvilken». Hver jobb må lese SITT.
{
    const prod = fs.readFileSync(path.join(mappe, 'deploy-prod.yml'), 'utf8');

    // Lest fra KOMMANDOEN. Første utgave av denne testen spurte bare om
    // «/api/ping» fantes et sted i fila — og da feilmeldingen fikk en
    // parentes om at API-et har sin egen SHA i /api/ping, besto den fortsatt
    // mens steget hadde byttet til config.js. En test som leter i prosa
    // etter en kommando svarer på feil spørsmål.
    sjekk('deploy-prod henter byggstempelet fra frontend',
        /curl [^\n]*"\$MAAL\/js\/config\.js"/.test(prod), true);
    sjekk('og ikke fra API-ets eget stempel',
        /curl [^\n]*\/api\/ping/.test(prod), false);
    sjekk('og leser BUILD-blokken, ikke en annen commit-nøkkel',
        /t\.find\('BUILD'\)/.test(prod), true);
    sjekk('og sammenligner med commit-SHA-en som ble deployet',
        /github\.sha/.test(prod), true);

    // Et steg som bare SKRIVER avviket er ingenting. Det må felle kjøringen,
    // ellers er vi tilbake til «grønn deploy, gammel kode».
    const steget = prod.slice(prod.indexOf('Verifiser at deployen faktisk landet'));
    sjekk('verifiseringssteget finnes', steget.length > 0, true);
    sjekk('og avviksgrenen feller kjøringen',
        /Deployen ble rapportert vellykket[\s\S]{0,600}exit 1/.test(steget), true);
    sjekk('og sier fra med ::error::', /::error::/.test(steget), true);

    // Mangler adressen, kan ingenting verifiseres — og da skal steget si fra,
    // ikke hoppe stille over. En sjekk som kan slå seg selv av er ingen sjekk.
    //
    // Adressen kom fra vars.SWA_URL fram til 26.10.2026; nå kommer den fra
    // deploy-steget selv. Testen spør derfor etter REGELEN — tom adresse,
    // ingen verifisering, exit 1 — og ikke etter den gamle ordlyden.
    sjekk('manglende adresse feller steget i stedet for å hoppe over',
        /ingen URL, så det er ingenting å verifisere mot[\s\S]{0,500}exit 1/.test(steget), true);

    // Preview skal verifiseres også. En preview-deploy som ikke landet er
    // like villedende som en prod-deploy som ikke landet — og preview er
    // nettopp der man tester før man tør røre produksjon.
    sjekk('steget gjelder preview også — ingen if-betingelse',
        /- name: Verifiser at deployen faktisk landet\n\s+env:/.test(prod), true);
    sjekk('og henter preview-adressen fra deploy-steget',
        /steps\.builddeploy\.outputs\.static_web_app_url/.test(prod), true);

    // Azure gir ikke alltid preview-URL-en tilbake. Da kan ingenting
    // verifiseres — og det skal SIES, ikke hoppes stille over. En advarsel
    // som bare står i loggen er lett å overse, så den skal i sammendraget
    // også, med hva man gjør i stedet.
    const utenUrl = steget.slice(steget.indexOf('returnerte ingen URL'));
    sjekk('manglende preview-URL gir en ::warning::',
        /::warning::[\s\S]{0,600}returnerte ingen URL/.test(steget), true);
    sjekk('og sier hva man skal gjøre i stedet', /api\/ping/.test(utenUrl), true);
    sjekk('og havner i kjøringssammendraget',
        /GITHUB_STEP_SUMMARY/.test(utenUrl), true);

    // Men bare for preview. Mangler produksjonens adresse, skal det felle.
    sjekk('den milde grenen gjelder bare preview',
        /\[ -z "\$MAAL" \] && \[ -n "\$PREVIEW" \]/.test(steget), true);
}

// ---------- 5. API-deployen til Function App verifiserer seg også ----------
//
// deploy-prod.yml fikk verifiseringen 19.10.2026. Denne workflowen deployer
// dev sitt API og hadde den ikke — og 20.10 kostet nettopp det en runde:
// sertifikatet var satt opp, GRAPH_CLIENT_SECRET fjernet, men Function
// App-en kjørte kode fra før sertifikatstøtten. erKonfigurert() ble usann,
// backupen gikk stille via PA-flyten, og feilsøkingen gikk mot flyten.
{
    const fa = fs.readFileSync(path.join(mappe, 'deploy-funcapp-pilot.yml'), 'utf8');

    sjekk('API-deployen leser /api/ping', /\/api\/ping/.test(fa), true);
    sjekk('og sammenligner med commit-SHA-en', /github\.sha/.test(fa), true);

    const steget = fa.slice(fa.indexOf('Verifiser at deployen faktisk landet'));
    sjekk('verifiseringssteget finnes', steget.length > 0, true);
    sjekk('og avviksgrenen feller kjøringen',
        /Deployen ble rapportert vellykket[\s\S]{0,600}exit 1/.test(steget), true);

    // Adressen er et EKSPLISITT input. `vars.SWA_URL` faller tilbake til
    // repo-nivå når miljøet ikke har sin egen, og da ville sjekken lest et
    // annet miljø og meldt et falskt avvik. En sjekk som kan ta feil slik er
    // verre enn ingen.
    sjekk('adressen kommer fra et eget input', /inputs\.verifiser_url/.test(fa), true);
    sjekk('og ikke fra vars.SWA_URL', /\$\{\{\s*vars\.SWA_URL/.test(fa), false);

    // Uten adresse kan ingenting verifiseres. Da skal det SIES, ikke hoppes
    // stille over — men det skal ikke felle en deploy som kanskje er fin.
    sjekk('manglende adresse gir en ::warning::',
        /::warning::[\s\S]{0,300}IKKE verifisert/.test(steget), true);
    sjekk('og havner i kjøringssammendraget',
        /IKKE verifisert[\s\S]{0,200}GITHUB_STEP_SUMMARY/.test(steget), true);
}

// ---------- 6. dev-frontenden kan peke på en annen SWA ----------
//
// Dev-tenanten kan ha mer enn én SWA: gjennomkjøringen av kokeboka oppretter
// en v3-SWA ved siden av den eksisterende, og den har sin egen deployment
// token. Alternativet var å bytte verdien på den faste hemmeligheten fram og
// tilbake — og den som glemmer å bytte tilbake, deployer neste rettelse til
// prøveoppsettet.
//
// Det viktigste her er at STANDARDEN er uendret: en kjøring uten valg skal
// treffe samme SWA som før.
{
    const dev = fs.readFileSync(path.join(mappe, 'deploy-dev.yml'), 'utf8');

    sjekk('det finnes et valg for hemmeligheten', /swa_token_secret:/.test(dev), true);
    sjekk('og standarden er den som har vært brukt hele tiden',
        /default: 'AZURE_STATIC_WEB_APPS_API_TOKEN_DEV'/.test(dev), true);
    sjekk('valget er ikke paakrevd', /swa_token_secret:[\s\S]{0,200}required: false/.test(dev), true);

    // Oppslaget maa ha samme fallback i uttrykket ogsaa. Kjoeres workflowen
    // fra et API-kall uten inputs, er `inputs.swa_token_secret` tom, og da
    // ville `secrets['']` gitt en tom token — altsaa den feilen vakten under
    // skal fange, i en kjoering som ikke ba om noe uvanlig.
    sjekk('uttrykket har samme standard',
        /secrets\[inputs\.swa_token_secret \|\| 'AZURE_STATIC_WEB_APPS_API_TOKEN_DEV'\]/.test(dev), true);

    // En hemmelighet som ikke finnes blir en TOM STRENG, ikke en feil.
    // SWA-actionen svarer «deployment token is invalid», som ser ut som en
    // utloept token og sender feilsoekingen mot Azure-portalen.
    sjekk('tomt token stopper kjoeringen med en egen melding',
        /if \[ -z "\$SWA_TOKEN" \][\s\S]{0,400}exit 1/.test(dev), true);
    sjekk('og meldingen navngir hemmeligheten som mangler',
        /::error::Hemmeligheten/.test(dev), true);

    // Vakten maa staa FOER deployen. Etterpaa er den uten verdi.
    //
    // `indexOf` gir -1 for noe som ikke finnes, og -1 er mindre enn hva som
    // helst — en sjekk som BESTAAR naar vakten er borte, er ingen sjekk.
    // Derfor kreves det foerst at den finnes.
    const iVakt = dev.indexOf('Sjekk at tokenet finnes');
    sjekk('vakten finnes', iVakt > -1, true);
    sjekk('og kommer foer opplastingen',
        iVakt > -1 && iVakt < dev.indexOf('static-web-apps-deploy'), true);

    // Og ingen hardkodet token igjen — en glemt forekomst ville gjort valget
    // til pynt.
    sjekk('ingen hardkodet token igjen',
        /secrets\.AZURE_STATIC_WEB_APPS_API_TOKEN_DEV\s*\}\}/.test(dev), false);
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
    sjekk('fant navnene på arbeidsflytene', navn.size > 5, true);

    // Navn som ER borte, og som nevnes med vilje som historikk. Lista er
    // kort og synlig — det er forskjellen på et dokumentert fravær og en
    // død henvisning.
    const HISTORISKE = new Set(['Deploy innhold til prøve-SWA (steg 1)']);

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

// ---------- 7b. v3 får ikke managed functions ved et uhell ----------
//
// Boksen «Rull ut API-et som SWA Managed Functions» står på som standard,
// fordi v2 trenger den. Den ble glemt mot v3 22.10 og 04.11.2026. Vakten i
// valider-jobben stopper kjøringen når en egen token-hemmelighet er valgt og
// boksen er på. Regelen kjøres her med bash, slik den står i fila.
{
    const { execFileSync } = require('child_process');
    const w = fs.readFileSync(path.join(mappe, 'deploy-prod.yml'), 'utf8');
    const fra = w.indexOf('- name: Sjekk API-valget mot målet');
    sjekk('vakten finnes', fra > -1, true);
    sjekk('og ligger i valider-jobben, før utrullingen',
        fra > w.indexOf('  valider:') && fra < w.indexOf('  build_and_deploy_job:'), true);
    // Linjene under `run: |` så lenge innrykket holder — blokka slutter der
    // neste nøkkel eller kommentar begynner på et lavere nivå.
    const etter = w.slice(fra).split('\n');
    const iRun = etter.findIndex(l => /^\s*run: \|\s*$/.test(l));
    const innrykk = (etter[iRun + 1] || '').match(/^ */)[0].length;
    const skriptLinjer = [];
    for (const l of etter.slice(iRun + 1)) {
        if (l.trim() && l.match(/^ */)[0].length < innrykk) break;
        skriptLinjer.push(l);
    }
    const skript = skriptLinjer.join('\n');
    sjekk('fant skriptet', /exit 1/.test(skript) && !/Vis mål/.test(skript), true);
    const kjør = (TOKEN_VALG, DEPLOY_API) => {
        try { execFileSync('bash', ['-c', skript], { env: { TOKEN_VALG, DEPLOY_API }, stdio: 'ignore' }); return 'videre'; }
        catch { return 'stopp'; }
    };
    sjekk('v3 med API: stopp', kjør('AZURE_STATIC_WEB_APPS_API_TOKEN_PROD_V3', 'true'), 'stopp');
    sjekk('v3 uten API: videre', kjør('AZURE_STATIC_WEB_APPS_API_TOKEN_PROD_V3', 'false'), 'videre');
    sjekk('v2/pilot med API: videre', kjør('', 'true'), 'videre');
    // 16.11.2026: en deploy uten haken med standardtokenet fjernet API-et
    // fra v2-prod. Begge retningene stopper nå.
    sjekk('v2/pilot uten API: stopp', kjør('', 'false'), 'stopp');

    // Verifiseringen følger videresendinger. Med `www` som standarddomene på
    // v2-prod svarte gentle-dune 301, og uten -L meldte steget «(intet svar)»
    // på en deploy som hadde landet.
    const verif = w.slice(w.indexOf('- name: Verifiser at deployen faktisk landet'));
    sjekk('verifiseringen følger videresendinger', /curl -sSL\b/.test(verif), true);
    sjekk('og skriver ut HTTP-status', /%\{http_code\}/.test(verif), true);
}

// ---------- 8. frontend-deployene kan velge SWA-ressurs ----------
//
// Både dev og prod får en NY SWA ved siden av den gamle: dev under
// gjennomkjøringen av kokeboka, prod som v3. En hardkodet token-hemmelighet
// gir da to veier, og begge er gale — deploye den nye med den gamles token,
// eller bytte verdien på hemmeligheten og sende neste deploy av det GAMLE
// miljøet til det nye. I prod rammer det produksjon.
//
// Pilot står utenfor med vilje: der finnes ingen andre SWA, og et valg
// ingen bruker er en bryter som ikke er prøvd.
{
    for (const fil of ['deploy-dev.yml', 'deploy-prod.yml']) {
        const w = fs.readFileSync(path.join(mappe, fil), 'utf8');

        sjekk(`${fil}: har et valg for hemmeligheten`, /swa_token_secret:/.test(w), true);

        const iVakt = w.indexOf('Sjekk at tokenet finnes');
        sjekk(`${fil}: vakten finnes`, iVakt > -1, true);
        sjekk(`${fil}: og kommer før opplastingen`,
            iVakt > -1 && iVakt < w.indexOf('static-web-apps-deploy'), true);

        if (fil === 'deploy-dev.yml') {
            // Ett miljø, én standard: den kan stå som `default:`.
            const standard = 'AZURE_STATIC_WEB_APPS_API_TOKEN_DEV';
            sjekk(`${fil}: standarden er den som har vært brukt`,
                w.includes(`default: '${standard}'`), true);
            sjekk(`${fil}: uttrykket har samme standard`,
                w.includes(`secrets[inputs.swa_token_secret || '${standard}']`), true);
            sjekk(`${fil}: ingen hardkodet token igjen`,
                new RegExp(`secrets\\.${standard}\\s*\\}\\}`).test(w), false);
            continue;
        }

        // TO miljøer, og standarden må følge valget.
        //
        // Et `default:` på inputen kan bare ha ÉN verdi. Sto prod-tokenet
        // der, ville en pilot-kjøring uten eget valg truffet PROD — og det
        // er ikke en feil man oppdager før etterpå. Derfor ligger
        // standarden i uttrykket, der den kan avhenge av miljøet.
        sjekk(`${fil}: ingen fast standard på inputen`,
            /swa_token_secret:[\s\S]{0,200}?default:/.test(w), false);
        //
        // Uttrykket bærer NAVNET, ikke verdien: verdien slås opp der den
        // trengs, med `secrets[env.SWA_TOKEN_NAVN]`. Testen spør derfor
        // etter navnene i uttrykket, ikke etter `secrets.`-oppslag — den
        // regelen som skal holde er at standarden følger miljøet, ikke
        // hvordan oppslaget staves.
        sjekk(`${fil}: standarden avhenger av miljøet`,
            /inputs\.miljo == 'prod' &&\s*'AZURE_STATIC_WEB_APPS_API_TOKEN_PROD'/.test(w), true);
        sjekk(`${fil}: og pilot får sin egen`,
            /\|\|\s*'AZURE_STATIC_WEB_APPS_API_TOKEN_ASHY_MEADOW/.test(w), true);
        sjekk(`${fil}: valget overstyrer begge`,
            /SWA_TOKEN_NAVN: \$\{\{ inputs\.swa_token_secret \|\|/.test(w), true);
    }
}

// ---------- api_location bestemmer ARKITEKTUR, og må være et valg ----------
//
// 22.10.2026: v3-SWA-en ble rullet ut med «Deploy prod», som har
// `api_location: "api"` fordi v2 kjører API-et PÅ SWA-en. v3 har
// arkitekturen fra dev — API-et i en lenket Function App — så kopien som
// havnet på SWA-en svarte på /api/* med SWA-ressursens app settings, uten
// lagringsoppsettet.
//
// Symptomet pekte feil vei: «Lagring er ikke konfigurert» leses som at
// Function App-en mangler verdier. Function App-en var ikke involvert.
//
// Og en SWA kan ikke ha både managed functions og en lenket backend, så
// kopien stenger kapittel 5.3.
{
    const dev = fs.readFileSync(path.join(mappe, 'deploy-dev.yml'), 'utf8');
    const prod = fs.readFileSync(path.join(mappe, 'deploy-prod.yml'), 'utf8');

    // Dev er frontend-alene, og begrunnelsen må stå der — ellers ser den tomme
    // verdien ut som en forglemmelse noen «retter».
    sjekk('deploy-dev ruller ikke ut API-et',
        /api_location:\s*""/.test(dev), true);
    sjekk('og sier at det ikke er en forglemmelse',
        /ikke en forglemmelse/.test(dev), true);

    // Prod må kunne gjøre begge deler, og valget må være et input.
    sjekk('deploy-prod har api_location som et valg',
        /api_location:\s*\$\{\{/.test(prod), true);
    sjekk('og det er et deklarert input',
        /deploy_api:\s*\n\s*description:/.test(prod), true);

    // Standarden skal være v2 sin, ellers endrer dette oppførselen for
    // miljøet som virker.
    const inp = /deploy_api:[\s\S]{0,300}?default:\s*(\S+)/.exec(prod);
    sjekk('fant standardverdien', !!inp, true);
    sjekk('og den er v2 sin oppførsel', inp && inp[1], 'true');

    // Uttrykket må gi 'api' når valget er på, og tom streng når det er av.
    sjekk('uttrykket velger mellom api og tom streng',
        /inputs\.deploy_api\s*&&\s*'api'\s*\|\|\s*''/.test(prod), true);

    // Og kokeboka må si hva v3 skal velge, der deployen kjøres.
    const kokebok = fs.readFileSync(
        path.join(rot, 'docs', 'KOKEBOK-PROD-V3.md'), 'utf8');
    const fra = kokebok.indexOf('### 5.2');
    const kap = kokebok.slice(fra, kokebok.indexOf('### 5.3', fra));
    sjekk('kokeboka 5.2 krever deploy_api = false for v3',
        /`deploy_api`[\s\S]{0,60}`false`/.test(kap), true);
    sjekk('og sier hvorfor det betyr noe',
        /Lagring er ikke konfigurert/.test(kap), true);
    sjekk('og at lenkingen da er stengt',
        /5\.3 stengt|stengt/.test(kap), true);
    // Og at en ny utrulling ER nok. Uten dette står neste kjøring med samme
    // ubesvarte spørsmål: må kopien rives på en egen måte? Målt 22.10.2026.
    sjekk('og at en ny utrulling fjerner kopien',
        /M\u00e5lt 22\.10\.2026: det er nok/.test(kap), true);
}

// ---------- «doesn't exist» betyr to ting ----------
//
// 22.10.2026 ble `Skjema-3-dev` oppgitt som appnavn — visningsnavnet på
// SWA-en ved siden av. `Azure/functions-action` svarte «Resource
// Skjema-3-dev of type Microsoft.Web/Sites doesn't exist», og den
// meldingen dekker BEGGE: feil navn, og en tjenestehovedstol som ikke ser
// ressursen (kapittel 8 i kokeboka sier at oppslaget kan trenge bredere
// leserett).
//
// Vakten skiller dem ved å liste det den FAKTISK ser.
{
    const wf = fs.readFileSync(path.join(mappe, 'deploy-funcapp-pilot.yml'), 'utf8');

    sjekk('workflowen sjekker at appen finnes f\u00f8r deploy',
        /name: Finnes appen\?/.test(wf), true);

    // Rekkefølgen er hele poenget: etter innlogging, før deploy.
    const iLogin = wf.indexOf('azure/login');
    const iSjekk = wf.indexOf('name: Finnes appen?');
    // `uses:`, ikke bare navnet: vaktens egen kommentar nevner handlingen,
    // og et søk på navnet alene traff den i stedet for steget.
    const iDeploy = wf.indexOf('uses: Azure/functions-action');
    sjekk('og den st\u00e5r etter innlogging', iLogin < iSjekk, true);
    sjekk('og f\u00f8r deployen', iSjekk < iDeploy, true);

    // Den må LISTE det den ser — ellers er den bare en annen formulering
    // av samme tvetydige melding.
    sjekk('vakten lister de synlige appene',
        /functionapp list --query "\[\]\.name"/.test(wf), true);
    sjekk('og skiller tomt oppslag fra feil navn',
        /elif \[ -z "\$SYNLIGE" \]/.test(wf), true);
    sjekk('og peker p\u00e5 leserett i det tilfellet',
        /LESERETT som mangler/.test(wf), true);

    // Et tomt oppslag skal ikke STOPPE kjøringen: manglende leserett
    // hindrer ikke nødvendigvis deployen, og en vakt som stopper noe som
    // ville gått, er verre enn ingen.
    const blokk = wf.slice(iSjekk, iDeploy);
    const iTomt = blokk.indexOf('elif [ -z "$SYNLIGE" ]');
    const iElse = blokk.indexOf('else', iTomt);
    sjekk('tomt oppslag advarer, men stopper ikke',
        /::warning::/.test(blokk.slice(iTomt, iElse)), true);
    sjekk('mens feil navn stopper', /exit 1/.test(blokk.slice(iElse)), true);

    // Og navnekonvensjonen må stå i input-beskrivelsen, der den skrives inn.
    sjekk('appnavn-feltet viser formen',
        /description: '[^']*fa-skjema-3-dev/.test(wf), true);
}

// ---------- API-deployen: to autentiseringsveier, profil vinner ----------
//
// `Azure/functions-action` kan autentisere seg med en publiseringsprofil
// (direkte mot SCM) eller med RBAC via `azure/login`. Den andre krever et
// tjenestehovedobjekt, og å OPPRETTE det krever `Application Administrator`
// i Entra — en rolle vi ikke har, og som måtte bestilles.
//
// Profilen fjerner den avhengigheten helt. Prod ble prøvd 27.10.2026 og har
// basic publishing påslått.
//
// Begge veiene må bli stående: et miljø flyttes over ved å legge inn én
// hemmelighet, og miljøer som ennå har et tjenestehovedobjekt skal gå som
// før. Men da MÅ kjøringen si hvilken vei den gikk — en autentiseringsfeil
// ser lik ut uansett, og det første spørsmålet er hvilken som ble brukt.
{
    const w = les('deploy-funcapp-pilot.yml');

    sjekk('deploy-steget tar imot en publiseringsprofil',
        /publish-profile: \$\{\{ secrets\.AZURE_FUNCAPP_PUBLISH_PROFILE \}\}/.test(w), true);
    sjekk('og veien avgjøres av om hemmeligheten er satt',
        /HAR_PROFIL: \$\{\{ secrets\.AZURE_FUNCAPP_PUBLISH_PROFILE != '' \}\}/.test(w), true);

    // azure/login MÅ være betinget. Kjører den med tom `creds`, feiler den
    // med en JSON-feil om en tom verdi — en melding som peker mot
    // hemmeligheten, ikke mot at vi ikke trengte den.
    sjekk('innloggingen hoppes over når profilen finnes',
        /if: steps\.auth\.outputs\.profil != 'true'\s*\n\s*uses: azure\/login@v2/.test(w), true);

    // Betingelsen leses fra et STEG-UTDATA. `env` i en `if:` er ikke
    // bekreftet tillatt, og en betingelse som ikke lar seg evaluere ville
    // enten kjørt begge veiene eller ingen.
    sjekk('veien settes som steg-utdata',
        /echo "profil=\$HAR_PROFIL" >> "\$GITHUB_OUTPUT"/.test(w), true);
    sjekk('og ingen if leser env for valget',
        /if: env\.HAR_PROFIL/.test(w), false);

    // «Finnes appen?» kaller `az` og krever innlogging. Står den igjen uten
    // betingelse, feiler den på profilveien — i et steg som bare skulle
    // forklare en annen feil.
    const iFinnes = w.indexOf('- name: Finnes appen?');
    sjekk('appsjekken finnes', iFinnes > -1, true);
    sjekk('og hoppes også over på profilveien',
        /- name: Finnes appen\?\s*\n\s*if: steps\.auth\.outputs\.profil != 'true'/.test(w), true);

    // Begge veiene skal SIES. En buffer eller en gaffel som aldri sier
    // hvilken vei den gikk, er umulig å feilsøke utenfra.
    // Telt på `echo "::notice::`, ikke på ordet. Første utgave prøvde å
    // klippe ut run-blokkene med en lookahead på `\\Z` — som ikke finnes i
    // JS-regex og bare matcher bokstaven Z, så uttrekket ble tomt. Å telle
    // selve kommandoen er både enklere og umulig å forveksle med en
    // kommentar som nevner den.
    sjekk('begge autentiseringsveiene sies fra om',
        (w.match(/echo "::notice::/g) || []).length >= 2, true);
    sjekk('og sammendraget bærer den også',
        /API-deploy: publiseringsprofil/.test(w) && /API-deploy: tjenestehovedobjekt/.test(w), true);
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
    sjekk('v3: stopper hvis frontenden landet på gentle-dune', /\*gentle-dune\*\)[\s\S]*?exit 1/.test(v), true);

    // Samme hemmeligheter for API-et som den gamle jobben, som kapittel 8 i
    // kokeboka setter (kokebok.test.js sjekker den mot kapittelet).
    const navn = (k) => [...new Set([...k.matchAll(/secrets\.(AZURE_FUNCAPP_\w+)/g)].map(x => x[1]))].sort();
    sjekk('v3: samme API-hemmeligheter som kokeboka setter', navn(w), navn(les('deploy-funcapp-pilot.yml')));
}

console.log(`\n${ok} OK, ${feil} feil  (${deployer.length} deploy-arbeidsflyter)`);
process.exit(feil ? 1 : 0);
