/**
 * Rolleeiere i frontenden: knappen på forsiden, siden «Mine roller» og
 * eier-panelet i admin.
 *
 * Hvem som er eier, og hva en eier får lov til, avgjøres i API-et
 * (`lib/rolleeier.js`, testet i `api/test/rolleeier.test.js`). Det som kan gå
 * galt her, er at sidene sender noe annet enn API-et venter seg, eller viser
 * en knapp som bare gir 403:
 *
 *   **Knappen på forsiden** vises bare når whoami sier `serRolleforvaltning`.
 *
 *   **«Mine roller»** sender rolle, omfang og UPN fra data-attributtene, og
 *   tilbyr ikke «Slett omfanget» for en rolle uten omfang — det er å slette
 *   hele rollen, og det får bare admin.
 *
 *   **Admin-panelet** utnevner med `Rolle: 'Rolleeier'` og rollenavnet som
 *   omfang, og nedtrekkslista utelater de samme rollene som API-et nekter å
 *   delegere. Lista finnes i to eksemplarer, så testen leser begge.
 *
 * Kjøres med:  node frontend/test/rolleforvaltning.test.js
 */
const fs = require('fs');
const path = require('path');
const { utenKommentarer } = require('../../scripts/test-kilde.js');

let ok = 0, feil = 0;
function sjekk(navn, faktisk, forventet) {
    const a = JSON.stringify(faktisk), b = JSON.stringify(forventet);
    if (a === b) ok++;
    else { feil++; console.log(`FEIL  ${navn}\n      fikk      ${a}\n      forventet ${b}`); }
}

const mappe = path.join(__dirname, '..');
const les = (f) => fs.readFileSync(path.join(mappe, f), 'utf8');

/** Klipp ut fra `start` til første forekomst av `slutt` etter den. */
function klipp(kilde, start, slutt) {
    const i = kilde.indexOf(start);
    if (i < 0) throw new Error('Fant ikke: ' + start);
    const j = kilde.indexOf(slutt, i + start.length);
    if (j < 0) throw new Error('Fant ikke slutten etter: ' + start);
    return kilde.slice(i, j + slutt.length);
}

// Samme escaping som js/escape.js — testen kjører uten ES-modullaster.
const escapeHtml = (s) => String(s ?? '')
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;').replace(/'/g, '&#39;');

// ---------- forsiden: knappen ----------
{
    const kilde = les('velgskjematype.html');
    const knapp = /<a\b[^>]*id="knapp-rolleforvaltning"[^>]*>/.exec(kilde)?.[0] || '';
    sjekk('knappen finnes', knapp !== '', true);
    sjekk('knappen peker til siden', /href="\/rolleforvaltning\.html"/.test(knapp), true);
    sjekk('knappen er skjult fra start', /display:\s*none/.test(knapp), true);

    // Kjør whoami-blokken mot en stubbet DOM.
    const blokk = klipp(kilde, 'const meg = await api.get(\'/api/whoami\');', '} catch (_)')
        .replace(/\} catch \(_\)$/, '');
    async function vis(meg) {
        const stiler = {};
        const document = { getElementById: (id) => (stiler[id] ||= { style: {} }) };
        const api = { get: async () => meg };
        const fn = new Function('document', 'api', 'erAdminBruker', 'kanLageRapport',
            `return (async () => { ${blokk} })();`);
        await fn(document, api, false, false);
        return stiler['knapp-rolleforvaltning']?.style.display || 'skjult';
    }
    (async () => {
        sjekk('eier ser knappen', await vis({ serRolleforvaltning: true }), 'inline-flex');
        sjekk('ikke-eier ser den ikke', await vis({ serRolleforvaltning: false }), 'skjult');
        sjekk('admin uten eierskap ser den ikke', await vis({ erAdmin: true }), 'skjult');
    })().catch(e => { feil++; console.log('FEIL  whoami-blokken: ' + e.message); });
}

// ---------- «Mine roller» ----------
const side = les('rolleforvaltning.html');
const sideKode = utenKommentarer(side);
{
    sjekk('henter /api/roller/mine', /api\.get\('\/api\/roller\/mine'\)/.test(sideKode), true);
    sjekk('ingen onclick med verdier fra serveren', /onclick="[^"]*\$\{/.test(sideKode), false);

    // Kjør visningen med verdier som ville brutt ut av attributtene.
    const funksjoner = ['const omfangNavn', 'function brukesIHtml', 'function teamHtml',
        'function omfangHtml', 'function rolleHtml']
        .map(s => klipp(side, s, s.startsWith('const') ? ';\n' : '\n        }\n')).join('\n');
    const rolleHtml = new Function('escapeHtml', `${funksjoner}; return rolleHtml;`)(escapeHtml);

    const ond = '"><img src=x onerror=alert(1)>';
    const html = rolleHtml({
        Rolle: ond, BrukesI: [{ Type: 'rapport', Id: 'r1', Navn: ond }], Team: [{ Omfang: ond, Team: ond }],
        Omfang: [{ Omfang: ond, Innehavere: [{ UPN: ond, FN: ond, EN: '', Kilde: ond }] }]
    }, 0);
    sjekk('ingen rå tagg slipper gjennom', html.includes('<img'), false);
    sjekk('omfanget står escapet i data-attributtet', html.includes(`data-omfang="${escapeHtml(ond)}"`), true);

    const medOmfang = rolleHtml({ Rolle: 'R', BrukesI: [], Team: [],
        Omfang: [{ Omfang: 'LOG', Innehavere: [{ UPN: 'a@b.no' }] }] }, 0);
    sjekk('omfang har «Slett omfanget»', medOmfang.includes('data-handling="slett-omfang"'), true);
    const utenOmfang = rolleHtml({ Rolle: 'R', BrukesI: [], Team: [],
        Omfang: [{ Omfang: '', Innehavere: [{ UPN: 'a@b.no' }] }] }, 0);
    sjekk('uten omfang: ingen «Slett omfanget» (det er hele rollen)',
        utenOmfang.includes('data-handling="slett-omfang"'), false);
    sjekk('uten omfang: Fjern finnes fortsatt', utenOmfang.includes('data-handling="fjern"'), true);

    // Klikk-lytteren: hva sendes for hver handling?
    const lytter = klipp(side, "document.getElementById('roller').addEventListener('click', (ev) => {", '\n        });');
    const kropp = lytter.slice(lytter.indexOf('{') + 1, lytter.lastIndexOf('}'));
    function klikk(dataset, felter = {}) {
        const sendt = [];
        const api = { post: async (url, body) => { sendt.push([url, body]); } };
        const utfor = (_k, fn) => fn();
        const kort = { querySelector: (s) => ({ value: felter[/data-felt="(\w+)"/.exec(s)[1]] || '' }) };
        const knapp = { dataset, closest: () => kort };
        const ev = { target: { closest: () => knapp } };
        new Function('ev', 'api', 'utfor', 'confirm', 'alert', 'omfangNavn', 'UPN_FORM', kropp)(
            ev, api, utfor, () => true, () => {}, (o) => o || '(uten omfang)', /^[^\s@]+@[^\s@]+\.[^\s@]+$/);
        return sendt;
    }
    sjekk('fjern sender rolle, omfang og UPN',
        klikk({ handling: 'fjern', rolle: 'R', omfang: 'LOG', upn: 'a@b.no' }),
        [['/api/roller/fjern', { Rolle: 'R', Omfang: 'LOG', UPN: 'a@b.no' }]]);
    sjekk('fjern uten omfang sender tom streng',
        klikk({ handling: 'fjern', rolle: 'R', upn: 'a@b.no' }),
        [['/api/roller/fjern', { Rolle: 'R', Omfang: '', UPN: 'a@b.no' }]]);
    sjekk('slett-omfang sender omfanget',
        klikk({ handling: 'slett-omfang', rolle: 'R', omfang: 'LOG' }),
        [['/api/roller/slett', { Rolle: 'R', Omfang: 'LOG' }]]);
    sjekk('legg-til sender feltene fra kortet',
        klikk({ handling: 'legg-til', rolle: 'R' }, { omfang: 'MM', upn: 'c@d.no', fn: 'C', en: 'D' }),
        [['/api/roller/leggtil', { Rolle: 'R', Omfang: 'MM', UPN: 'c@d.no', FN: 'C', EN: 'D' }]]);
    sjekk('legg-til avviser ugyldig UPN',
        klikk({ handling: 'legg-til', rolle: 'R' }, { upn: 'ikke-epost' }), []);
}

// ---------- admin: eier-panelet ----------
{
    const admin = les('admin.html');
    const IKKE = /const IKKE_DELEGERBARE = (\[[^\]]*\]);/.exec(admin)?.[1];
    const fraAdmin = IKKE ? JSON.parse(IKKE.replace(/'/g, '"')) : null;
    const { IKKE_DELEGERBARE } = require('../../api/src/lib/rolleeier.js');
    sjekk('admin utelater de samme rollene som API-et', [...(fraAdmin || [])].sort(), [...IKKE_DELEGERBARE].sort());

    const utnevn = klipp(admin, 'window.rollerEierUtnevn = async () => {', '\n        };');
    const kropp = utnevn.slice(utnevn.indexOf('{') + 1, utnevn.lastIndexOf('}'));
    (async () => {
        const sendt = [];
        const verdier = { 're-rolle': 'Bransjeveileder', 're-upn': 'a@b.no', 're-fn': 'A', 're-en': 'B' };
        const document = { getElementById: (id) => ({ get value() { return verdier[id] || ''; }, set value(_) {} }) };
        const api = { post: async (url, body) => { sendt.push([url, body]); } };
        await new Function('document', 'api', 'alert', 'rollerEiereLast', 'rollerLast',
            `return (async () => { ${kropp} })();`)(document, api, () => {}, async () => {}, async () => {});
        sjekk('utnevning er leggtil i Rolleeier med rollen som omfang', sendt,
            [['/api/roller/leggtil', { Rolle: 'Rolleeier', Omfang: 'Bransjeveileder', UPN: 'a@b.no', FN: 'A', EN: 'B' }]]);
    })().catch(e => { feil++; console.log('FEIL  rollerEierUtnevn: ' + e.message); });

    sjekk('fjerning går til Rolleeier',
        /api\.post\('\/api\/roller\/fjern', \{ Rolle: 'Rolleeier', Omfang: e\.Omfang, UPN: e\.UPN \}\)/.test(admin), true);
    sjekk('eierlista hentes fra Rolleeier',
        admin.includes("api.get('/api/roller/innehavere?rolle=Rolleeier')"), true);
}

setTimeout(() => {
    console.log(`\n${ok} OK, ${feil} feil`);
    process.exit(feil ? 1 : 0);
}, 50);
