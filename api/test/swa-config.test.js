/**
 * Validering av staticwebapp.config.<miljø>.json.
 *
 * SWA validerer fila ved deploy, og avviser den som helhet hvis én rute er
 * ugyldig. Utslaget er ikke en manglende regel — det er ingen regler i det
 * hele tatt: ruteregler, globale headere, 401-overriden og auth-blokka
 * forsvinner samtidig, og innlogging faller tilbake til SWA sin innebygde
 * AAD-provider mot /common/, som godtar konti fra hvilken som helst tenant.
 *
 * Det skjedde 02.09.2026 med «/api/skjematyper/*​/publikum». Jokertegn er
 * bare tillatt SIST i en rute; sto det inni, ble alt forkastet.
 *
 * Feilen vises bare i byggeloggen, og bare som en rød linje i en deploy som
 * ellers går grønt. Derfor sjekkes den her i stedet.
 *
 * Kjøres med:  node api/test/swa-config.test.js
 */
const fs = require('fs');
const path = require('path');

const rot = path.join(__dirname, '..', '..');
// Mønsteret tar også rot-fila staticwebapp.config.json, som build-config.js
// skriver lokalt. Den er ikke i repoet — den lå sjekket inn til 14.09.2026 og
// hadde da stått igjen som et gammelt øyeblikksbilde med sju feil, deriblant
// et ugyldig jokertegn som ville forkastet hele configen.
//
// Derfor: valideres HVIS den finnes, kreves ikke. Den som har bygget lokalt
// får den sjekket; en frisk klone har den ikke, og skal ikke ha den.
const filer = fs.readdirSync(rot).filter(n => /^staticwebapp\.config(\.[a-z]+)?\.json$/.test(n));

let ok = 0, feil = 0;
function sjekk(navn, faktisk, forventet) {
    const a = JSON.stringify(faktisk), b = JSON.stringify(forventet);
    if (a === b) ok++;
    else { feil++; console.log(`FEIL  ${navn}\n      fikk      ${a}\n      forventet ${b}`); }
}

// Begge miljøvariantene er kilder og MÅ finnes. Forsvinner én, deployes det
// ingenting til det miljøet — og det skal ikke oppdages først da.
for (const n of ['staticwebapp.config.dev.json', 'staticwebapp.config.prod.json']) {
    sjekk(`${n} finnes`, filer.includes(n), true);
}

for (const fil of filer) {
    const rå = fs.readFileSync(path.join(rot, fil), 'utf8');
    let j = null;
    try { j = JSON.parse(rå); } catch (e) { feil++; console.log(`FEIL  ${fil} er ugyldig JSON: ${e.message}`); continue; }

    const ruter = (j.routes || []).map(r => r.route);

    // ---------- jokertegn kun til slutt ----------
    {
        const ulovlige = ruter.filter(r => r.includes('*') && !r.endsWith('*'));
        sjekk(`${fil}: ingen jokertegn inni en rute`, ulovlige, []);
    }

    // ---------- ruter skal begynne med / ----------
    {
        const uten = ruter.filter(r => !r.startsWith('/'));
        sjekk(`${fil}: alle ruter starter med /`, uten, []);
    }

    // ---------- ingen duplikater ----------
    {
        const sett = new Set();
        const duplikat = ruter.filter(r => sett.size === sett.add(r).size);
        sjekk(`${fil}: ingen dupliserte ruter`, duplikat, []);
    }

    // ---------- catch-all sist ----------
    {
        // SWA tar første treff. Ligger /api/* før de anonyme unntakene, blir
        // de aldri nådd — og flytene får 401 uten at noe annet feiler.
        const iApi = ruter.indexOf('/api/*');
        const anonymeEtter = (j.routes || [])
            .slice(iApi + 1)
            .filter(r => r.route.startsWith('/api/') && (r.allowedRoles || []).includes('anonymous'))
            .map(r => r.route);
        if (iApi !== -1) sjekk(`${fil}: ingen anonyme api-ruter etter /api/*`, anonymeEtter, []);
    }

    // ---------- jobbrutene er IKKE anonyme ----------
    {
        // Til 30.11.2026 var de anonyme, for cron-workflowene i GitHub
        // Actions og `x-scheduler-key`. Nå kjører jobbene på timer, og «Kjør
        // nå» går med admin-innlogging. Hele regelen står i
        // ingen-scheduler-nokkel.test.js; dette er speilet for de samme filene.
        const anonyme = new Set((j.routes || [])
            .filter(r => (r.allowedRoles || []).includes('anonymous'))
            .map(r => r.route));
        const jobbruter = [
            '/api/refresh-fs', '/api/utsending/purre', '/api/backup/kjor',
            '/api/nokkelkalender/sjekk', '/api/postnumre/refresh-bring',
            '/api/utsending/send-forfalte', '/api/team-synk', '/api/backup/verifiser-lagret'
        ];
        sjekk(`${fil}: jobbrutene er ikke anonyme`, jobbruter.filter(r => anonyme.has(r)), []);
    }

    // ---------- endepunktene PA-flytene kaller må være anonyme ----------
    {
        // Samme mekanisme som over, og samme stille utfall: en flyt har ingen
        // SWA-cookie, så mangler ruteregelen avviser plattformen kallet før
        // x-flow-key i det hele tatt leses. Handleren ser aldri forsøket, og
        // loggen vår er tom.
        //
        // Det var nettopp dette som var galt med /api/backup/kvittering i
        // pilot: regelen fantes i prod, men ikke der. Backup-kvitteringen —
        // det ENESTE som bekrefter at fila landet i OneDrive — kom aldri fram,
        // og ingenting sa fra.
        //
        // /api/skjemaer/.../beslutning står ikke her: den dekkes av den brede
        // /api/skjemaer/*-regelen.
        const anonyme = new Set((j.routes || [])
            .filter(r => (r.allowedRoles || []).includes('anonymous'))
            .map(r => r.route));
        const kreves = [
            '/api/utsending',
            '/api/cache/teammedlemskap',
            '/api/cache/teammedlemskap/team-navn',
            '/api/backup/kvittering',
            '/api/hendelser/logg'
        ];
        sjekk(`${fil}: flyt-endepunkter er anonyme`, kreves.filter(r => !anonyme.has(r)), []);
    }

    // ---------- landingssiden ----------
    {
        // index.html er utfyllingssiden og krever en skjematype_id i URL-en.
        // Sender vi «/» eller en ukjent sti dit, moetes brukeren av «Mangler
        // skjematype_id» rett etter innlogging. Skjemavelgeren er landingssiden.
        const rot = (j.routes || []).find(r => r.route === '/');
        sjekk(`${fil}: / peker på skjemavelgeren`, rot?.rewrite, '/velgskjematype.html');
        sjekk(`${fil}: ukjent sti peker på skjemavelgeren`,
            j.navigationFallback?.rewrite, '/velgskjematype.html');
        // Rota må ligge før eventuelle bredere treff — SWA tar det første.
        sjekk(`${fil}: /-ruta ligger først`, (j.routes || [])[0]?.route, '/');
    }

    // ---------- rewrite-mål må finnes ----------
    {
        // En skrivefeil i en rewrite gir en tom side, ikke en feilmelding.
        // Særlig ille for 403-siden: da ser en avvist bruker ingenting, og vi
        // ville trodd at overriden bare ikke virket.
        const mal = [
            ...(j.routes || []).map(r => r.rewrite),
            j.navigationFallback?.rewrite,
            ...Object.values(j.responseOverrides || {}).map(o => o.rewrite)
        ].filter(Boolean).filter(m => !m.includes('*'));

        const mangler = [...new Set(mal)]
            .filter(m => !fs.existsSync(path.join(rot, 'frontend', m.replace(/^\//, ''))));
        sjekk(`${fil}: alle rewrite-mål finnes i frontend/`, mangler, []);
    }

    // ---------- avviste brukere får en forklaring ----------
    {
        sjekk(`${fil}: 403 peker på ingen-tilgang-siden`,
            j.responseOverrides?.['403']?.rewrite, '/ingen-tilgang.html');
        // 401 skal fortsatt sende til innlogging — det er den som gjoer at en
        // utlogget bruker havner hos Microsoft i stedet for paa en feilside.
        sjekk(`${fil}: 401 sender til innlogging`,
            (j.responseOverrides?.['401']?.redirect || '').startsWith('/.auth/login/aad'), true);
    }

    // ---------- auth-blokka ----------
    {
        const reg = j.auth?.identityProviders?.azureActiveDirectory?.registration;
        sjekk(`${fil}: har auth-registrering`, !!reg, true);
        if (reg) {
            // Tenant FØR /v2.0. Omvendt rekkefølge gjør blokka ugyldig, og da
            // brukes SWA sin innebygde provider mot /common/ i stillhet.
            sjekk(`${fil}: issuer har riktig form`,
                /^https:\/\/login\.microsoftonline\.com\/[0-9a-f-]{36}\/v2\.0$/i.test(reg.openIdIssuer), true);
            // Skal være NAVNET på en app-setting, ikke selve client-id-en.
            sjekk(`${fil}: clientIdSettingName er et navn`,
                /^[0-9a-f-]{36}$/i.test(reg.clientIdSettingName), false);
        }
    }
}

// ---------- redirect-URI-en i kokeboka bruker samme leverandørsegment ----------
//
// 21.10.2026: forsiden til prod v3 vistes, og første pålogging endte i
// `AADSTS50011` fordi det nye vertsnavnet manglet på app-registreringen.
// Kokeboka oppgir URI-en som skal legges inn, og den er sammensatt:
// påloggingsstien pluss `/callback`.
//
// Segmentet `aad` står altså to steder — i SWA-configen, som plattformen
// handler på, og i et dokument et menneske limer fra. Endres det ene,
// peker det andre på en sti som ikke finnes, og symptomet er NØYAKTIG den
// samme AADSTS50011. Da er en gal URI i kokeboka umulig å skille fra en
// URI man har glemt å legge inn.
{
    const kokebok = fs.readFileSync(
        path.join(rot, 'docs', 'KOKEBOK-PROD-V3.md'), 'utf8');

    // Segmentet leses ut av configen, ikke skrevet opp her.
    const konf = JSON.parse(fs.readFileSync(
        path.join(rot, 'frontend', 'staticwebapp.config.json'), 'utf8'));
    const redirect = konf.responseOverrides?.['401']?.redirect || '';
    const m = /^\/\.auth\/login\/([^?/]+)/.exec(redirect);
    sjekk('fant leverandørsegmentet i 401-redirecten', !!m, true);

    if (m) {
        sjekk('kokeboka oppgir callback-URI-en med samme segment',
            kokebok.includes(`/.auth/login/${m[1]}/callback`), true);

        // Og ingen ANNEN callback-sti skal stå der: to URI-er med ulikt
        // segment er én som ikke virker, og den vil se riktig ut.
        const andre = [...kokebok.matchAll(/\/\.auth\/login\/([^?/\s]+)\/callback/g)]
            .map(t => t[1])
            .filter(seg => seg !== m[1]);
        sjekk('og ingen callback-sti med et annet segment', [...new Set(andre)], []);
    }
}

console.log(`\n${ok} OK, ${feil} feil`);
process.exit(feil ? 1 : 0);
