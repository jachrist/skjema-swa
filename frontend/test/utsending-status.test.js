/**
 * js/utsending-status.js og «Min utsending» (utsending.html), 16.12.2026.
 *
 * Det som testes:
 *
 *   **Tvillingen.** `erSendt` står også i api/src/lib/utsending-storage.js,
 *   der den avgjør hvem som kan purres. Testen kjører begge.
 *
 *   **Begge formene.** Admin får `SvarSkjemaId`, bestilleren `Besvart`.
 *
 *   **Escaping.** En mottaker eller svar-id med HTML kommer ut som tekst.
 *
 *   **Knappene** tilbys bare når de kan gjøre noe, og sender det rutene
 *   tar imot.
 *
 *   **index.html**: en innlogget mottaker får vanlig kvittering, en ekstern
 *   takkemeldingen.
 *
 * Kjøres med:  node frontend/test/utsending-status.test.js
 */
const fs = require('fs');
const path = require('path');
const { pathToFileURL } = require('url');
const { utenKommentarer } = require('../../scripts/test-kilde.js');

let ok = 0, feil = 0;
function sjekk(navn, faktisk, forventet) {
    const a = JSON.stringify(faktisk), b = JSON.stringify(forventet);
    if (a === b) ok++;
    else { feil++; console.log(`FEIL  ${navn}\n      fikk      ${a}\n      forventet ${b}`); }
}
const rot = path.join(__dirname, '..', '..');
const les = (...d) => fs.readFileSync(path.join(rot, ...d), 'utf8');
const backend = require('../../api/src/lib/utsending-storage');

(async () => {
    const fe = await import(pathToFileURL(path.join(rot, 'frontend', 'js', 'utsending-status.js')).href);
    const nå = '2027-01-15T12:00:00.000Z';

    // ---------- 1. tvillingen ----------
    {
        const prøver = [{}, { Sendt: 'x' }, { Utsendingsdato: '2027-01-01' }, { Utsendingsdato: '2027-01-01', Sendt: '2027-01-01' },
            { Sendt: '', Utsendingsdato: '' }, null];
        sjekk('erSendt svarer likt begge steder', prøver.map(fe.erSendt), prøver.map(p => backend.erSendt(p || {})));
    }

    // ---------- 2. begge formene, og knappene ----------
    {
        sjekk('besvart leser admin- og bestillerformen', [{ SvarSkjemaId: 'S' }, { Besvart: true }, { Besvart: false }, {}].map(fe.besvart),
            [true, true, false, false]);
        const sendt = { Utsendingsdato: '2027-01-01', Sendt: '2027-01-01' };
        const planlagt = { Utsendingsdato: '2027-02-01', Sendt: '' };
        sjekk('ingen rader: ingen knapper', fe.handlinger({ rader: [] }, nå), { send: false, purr: false });
        sjekk('en planlagt: send', fe.handlinger({ rader: [planlagt] }, nå), { send: true, purr: false });
        sjekk('en sendt og ubesvart: purr', fe.handlinger({ rader: [sendt] }, nå), { send: false, purr: true });
        sjekk('besvart: ingenting', fe.handlinger({ rader: [{ ...sendt, Besvart: true }, { ...planlagt, SvarSkjemaId: 'S' }] }, nå), { send: false, purr: false });
        sjekk('fristen ute: ingenting', fe.handlinger({ rader: [{ ...sendt, Avslutningsdato: '2027-01-10' }] }, nå), { send: false, purr: false });
    }

    // ---------- 3. escaping og innhold ----------
    {
        const html = fe.statusHtml({
            antall: 2, sendt: 1, besvart: 1, ubesvart: '<b>1</b>', innlogget: 1, ekstern: 1,
            rader: [
                { Mottaker: '<img src=x onerror=alert(1)>@x.no', Innlogging: true, Sendt: '2027-01-02T10:00:00Z', SvarSkjemaId: '<script>', SvarTid: '2027-01-03T10:00:00Z' },
                { Mottaker: 'ola@gmail.com', Utsendingsdato: '2027-02-01T00:00:00Z', Sendt: '' }
            ]
        });
        sjekk('mottakeren escapes', [html.includes('<img'), html.includes('&lt;img src=x')], [false, true]);
        sjekk('svar-id-en escapes', [html.includes('<script>'), html.includes('&lt;script&gt;')], [false, true]);
        sjekk('tallene er tall', html.includes('<b>1</b>'), false);
        sjekk('mottakertypen vises', [html.includes('innlogget'), html.includes('via lenke'), html.includes('1 logger inn, 1 svarer uten innlogging')], [true, true, true]);
        sjekk('en planlagt rad sier når', html.includes('planlagt'), true);
        sjekk('uten innloggede: ingen typelinje', fe.statusHtml({ antall: 0, innlogget: 0, rader: [] }).includes('logger inn'), false);
    }

    // ---------- 4. siden ----------
    {
        const side = utenKommentarer(les('frontend', 'utsending.html'));
        sjekk('«Send nå» sender batchen og fremskynd', /api\/utsending\/send-forfalte', \{ batchId, fremskynd: true \}/.test(side), true);
        sjekk('«Purr» sender batchen', /api\/utsending\/purre', \{ batchId \}/.test(side), true);
        sjekk('statusen fra batch-ruta', /api\.get\(`\/api\/utsending\/batch\/\$\{encodeURIComponent\(batchId\)\}`\)/.test(side), true);
        sjekk('tabellen fra modulen, ikke en egen kopi', [/statusHtml\(data\)/.test(side), /<div class="utsending-rad"/.test(side)], [true, false]);
        sjekk('knappene følger handlinger()', /const kan = handlinger\(data\);[\s\S]{0,200}send-knapp'\)\.disabled = !kan\.send;[\s\S]{0,120}purr-knapp'\)\.disabled = !kan\.purr;/.test(side), true);
        sjekk('admin bruker samme tabell', /utsendingStatusHtml\(data\)/.test(les('frontend', 'admin.html')), true);
    }

    // ---------- 5. index.html ----------
    {
        const ix = utenKommentarer(les('frontend', 'index.html'));
        sjekk('innlogget mottaker leses fra valider-svaret', /utsendingInnlogget = v\.innlogging === true;/.test(ix), true);
        sjekk('takkemeldingen bare for en ekstern', /if \(utsendingModus && !utsendingInnlogget\) \{/.test(ix), true);
        sjekk('403 (feil person) vises som melding, ikke som ødelagt lenke', /if \(e\.status === 410 \|\| e\.status === 403\)/.test(ix), true);
        sjekk('403 gir en knapp som bytter konto', /if \(e\.status === 403\) \{[\s\S]{0,500}addEventListener\('click', \(\) => byttKonto\(\)\)/.test(ix), true);
        sjekk('byttKonto importeres fra auth.js', /import \{[^}]*\bbyttKonto\b[^}]*\} from '\.\/js\/auth\.js'/.test(ix), true);

        // Den ekte funksjonen: ut, inn med kontovalg, og tilbake til lenka.
        global.window = { location: { pathname: '/index.html', search: '?utsending=a.b', href: '' } };
        const auth = await import(pathToFileURL(path.join(rot, 'frontend', 'js', 'auth.js')).href);
        auth.byttKonto();
        const ut = new URL(window.location.href, 'https://x');
        sjekk('logger ut først', ut.pathname, '/.auth/logout');
        const inn = new URL(ut.searchParams.get('post_logout_redirect_uri'), 'https://x');
        sjekk('… så inn', inn.pathname, '/.auth/login/aad');
        sjekk('… og tilbake til den samme lenka', inn.searchParams.get('post_login_redirect_uri'), '/index.html?utsending=a.b');
    }

    console.log(`\n${ok} OK, ${feil} feil`);
    process.exit(feil ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
