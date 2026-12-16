/**
 * Utsendingssteget i saksvisningen, og lenkene derfra til admin.
 *
 * 16.12.2026: et utsendingssteg ble kjørt i dev, men batch-ID-en sto ingen
 * steder brukeren kunne se den. Nå står den under steget i saken
 * (visning.html, `utsendingslinje`), og admin får lenker til Batch-status og
 * til hendelsene for saken.
 *
 * Det som testes:
 *
 *   **Batch-ID-en er den batchen fikk.** Linja bruker `batchIdFor` fra
 *   js/utsending-steg.js, og den er tvillingtestet mot backend i
 *   utsending-steg.test.js. Her kjøres den ekte modulen.
 *
 *   **Lenkene vises bare for admin.** Begge sidene de peker til krever admin.
 *
 *   **Feilen står under steget.** Den nyeste `utsending.steg.feil` for
 *   akkurat dette steget — ikke et annet steg eller en annen skjematype med
 *   samme saks-ID. Meldingen settes som tekst.
 *
 *   **Parameterne i lenkene er de admin-siden leser.** Saksvisningen skriver
 *   `?batch=` og `?type=&objekt=`; admin.html leser dem i `fyllFraUrl`. To
 *   steder, så testen leser begge.
 *
 * Kjøres med:  node frontend/test/utsendingslinje.test.js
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

const rot = path.join(__dirname, '..', '..');
const visning = fs.readFileSync(path.join(rot, 'frontend', 'visning.html'), 'utf8');
const admin = fs.readFileSync(path.join(rot, 'frontend', 'admin.html'), 'utf8');
const stegModul = fs.readFileSync(path.join(rot, 'frontend', 'js', 'utsending-steg.js'), 'utf8');
const backendSteg = require('../../api/src/lib/utsending-steg');

function klipp(kilde, fra, til) {
    const a = kilde.indexOf(fra);
    const b = kilde.indexOf(til, a + 1);
    if (a < 0 || b < 0) throw new Error(`fant ikke ${fra} … ${til}`);
    return kilde.slice(a, b);
}

// ---------- stubbet DOM ----------
function lagEl(tag) {
    const el = {
        tag, style: {}, barn: [], href: undefined, _tekst: '',
        append(...xs) { for (const x of xs) this.barn.push(typeof x === 'string' ? { tekst: x } : x); },
        appendChild(x) { this.barn.push(x); return x; },
        set textContent(v) { this._tekst = String(v); this.barn = []; },
        get textContent() { return this._tekst + this.barn.map(b => b.tekst ?? b.textContent).join(''); },
        lenker() {
            const ut = [];
            for (const b of this.barn) {
                if (b.tag === 'a') ut.push({ tekst: b.textContent, href: b.href });
                if (b.lenker) ut.push(...b.lenker());
            }
            return ut;
        }
    };
    return el;
}
const document = { createElement: lagEl };

// ---------- funksjonene fra visning.html, med den ekte batchIdFor ----------
const kode = klipp(visning, 'function utsendingslinje(', 'function tolkStatus(');
function lag({ roller = [], avsluttet = false, hendelser = [], upn = 'noen@x.no' } = {}) {
    const kall = [];
    const api = { get: (url) => { kall.push(url); return Promise.resolve(hendelser); } };
    const bruker = { userRoles: roller, userDetails: upn };
    const skjemaAvsluttet = avsluttet;
    const formaterDato = (iso) => `dato(${iso})`;
    const modul = {};
    // eslint-disable-next-line no-eval
    eval(stegModul.replace(/^export /gm, '') + '\n' + kode
        + '\nmodul.utsendingslinje = utsendingslinje; modul.sisteUtsendingsfeil = sisteUtsendingsfeil;');
    return { ...modul, kall };
}
const vent = () => new Promise(r => setImmediate(r));

const SAK = { Skjematype_id: '12', Skjema_id: 'abc-1', Innsender_Epost: 'Bestiller@X.no' };
const STEG = (b) => ({ Steg: 3, Stegnavn: 'Send ut', Beslutning: b, Utsending: { Målskjematype_id: '7' } });
const BATCH = backendSteg.batchIdFor(SAK, STEG(1));

(async () => {
    // ---------- sendt ut ----------
    {
        const f = lag();
        const el = f.utsendingslinje(SAK, STEG(1));
        sjekk('avgjort steg viser batch-ID-en backend ga batchen', el.textContent, `Utsending: batch ${BATCH}`);
        sjekk('uten admin: ingen lenke', el.lenker(), []);

        const a = lag({ roller: ['authenticated', 'admin'] });
        const ela = a.utsendingslinje(SAK, STEG(1));
        sjekk('admin får lenke til utsendingssiden og til Batch-status', ela.lenker(), [
            { tekst: 'Følg utsendingen', href: `/utsending.html?batch=${encodeURIComponent(BATCH)}` },
            { tekst: 'Se batch-status', href: `/admin.html?batch=${encodeURIComponent(BATCH)}#utsendinger` }]);

        // Bestilleren er innsenderen av saken — samme regel som
        // lib/utsending-bestiller.js, som sjekker det på nytt.
        const b = lag({ upn: 'bestiller@x.no' });
        sjekk('bestilleren (innsenderen, uansett store bokstaver) får bare utsendingssiden',
            b.utsendingslinje(SAK, STEG(1)).lenker(),
            [{ tekst: 'Følg utsendingen', href: `/utsending.html?batch=${encodeURIComponent(BATCH)}` }]);
        sjekk('en annen innlogget får ingen lenke', lag({ upn: 'annen@x.no' }).utsendingslinje(SAK, STEG(1)).lenker(), []);
        sjekk('uten innlogging ingen lenke, selv med tom innsender',
            lag({ upn: '' }).utsendingslinje({ ...SAK, Innsender_Epost: '' }, STEG(1)).lenker(), []);
        sjekk('avgjort steg spør ikke hendelsesloggen', a.kall, []);

        sjekk('hoppet over (5) gir ingen linje', lag().utsendingslinje(SAK, STEG(5)), null);
        sjekk('avsluttet sak med ubesvart steg gir ingen linje',
            lag({ avsluttet: true }).utsendingslinje(SAK, STEG(0)), null);
    }

    // ---------- ikke sendt ennå ----------
    {
        const f = lag();
        const el = f.utsendingslinje(SAK, STEG(0));
        sjekk('ubesvart steg sier at det ikke er sendt', el.textContent,
            'Utsending: ikke sendt ut ennå. Lenkene sendes når steget blir aktivt.');
        sjekk('uten admin: hendelsesloggen spørres ikke (den krever admin)', f.kall, []);

        const hendelser = [
            { Type: 'utsending.steg.feil', Tid: 't3', Melding: 'annet steg', Detaljer: { skjematypeId: '12', steg: 4 } },
            { Type: 'utsending.steg.feil', Tid: 't2', Melding: 'annen skjematype', Detaljer: { skjematypeId: '13', steg: 3 } },
            { Type: 'utsending.steg.feil', Tid: 't1', Melding: 'Steg 3 sendte ikke ut: <b>ingen mottakere</b>', Detaljer: { skjematypeId: 12, steg: '3' } },
            { Type: 'utsending.steg.feil', Tid: 't0', Melding: 'eldre', Detaljer: { skjematypeId: '12', steg: 3 } }
        ];
        const a = lag({ roller: ['admin'], hendelser });
        const ela = a.utsendingslinje(SAK, STEG(0));
        await vent();
        sjekk('admin: hendelsesloggen spørres med type og sak',
            a.kall.map(u => Object.fromEntries(new URL(u, 'http://x').searchParams)),
            [{ type: 'utsending.steg.feil', objektId: 'abc-1', antall: '50' }]);
        sjekk('admin: den nyeste feilen for akkurat dette steget, som tekst', ela.textContent,
            'Utsending: ikke sendt ut ennå. Lenkene sendes når steget blir aktivt. · Hendelser for saken'
            + 'Siste forsøk feilet dato(t1): Steg 3 sendte ikke ut: <b>ingen mottakere</b>');
        sjekk('admin: lenke til hendelsene for saken', ela.lenker(),
            [{ tekst: 'Hendelser for saken', href: '/admin.html?type=utsending.steg.feil&objekt=abc-1#hendelser' }]);

        const tom = lag({ roller: ['admin'], hendelser: [] });
        const elt = tom.utsendingslinje(SAK, STEG(0));
        await vent();
        sjekk('ingen feil i loggen: ingen feillinje', elt.textContent.includes('feilet'), false);

        const brutt = lag({ roller: ['admin'] });
        sjekk('sisteUtsendingsfeil tåler noe annet enn en liste', brutt.sisteUtsendingsfeil({ feil: 1 }, SAK, STEG(0)), null);
    }

    // ---------- lenkene og admin-siden ----------
    {
        const a = lag({ roller: ['admin'] });
        const lenker = [...a.utsendingslinje(SAK, STEG(1)).lenker(), ...a.utsendingslinje(SAK, STEG(0)).lenker()];
        const ren = utenKommentarer(admin);
        for (const l of lenker) {
            const u = new URL(l.href, 'http://x');
            if (u.pathname === '/utsending.html') {
                sjekk('utsending.html leser parameteren lenken setter', [...u.searchParams.keys()], ['batch']);
                sjekk('… og det er den utsending.html leser',
                    /new URLSearchParams\(location\.search\)\.get\('batch'\)/.test(utenKommentarer(fs.readFileSync(path.join(rot, 'frontend', 'utsending.html'), 'utf8'))), true);
                continue;
            }
            const fane = u.hash.slice(1);
            const rendrer = { utsendinger: 'function rendrUtsendinger(', hendelser: 'function rendrHendelser(' }[fane];
            sjekk(`fanen ${fane} finnes i admin.html`, !!rendrer && ren.includes(rendrer), true);
            const kropp = klipp(ren, rendrer, '\n        }\n');
            const m = kropp.match(/fyllFraUrl\(\{([^}]*)\}\)/);
            const leser = m ? [...m[1].matchAll(/(\w+)\s*:/g)].map(x => x[1]).sort() : [];
            sjekk(`admin-fanen ${fane} leser parameterne lenken setter`, leser, [...u.searchParams.keys()].sort());
        }
        sjekk('hendelsestypen kan velges i filteret (ellers blir .value tom)',
            /'utsending\.steg\.feil'\s*:/.test(klipp(ren, 'const TYPE_LABELS', '};')), true);
        sjekk('typen er den backend logger', /Type: 'utsending\.steg\.feil'/.test(
            fs.readFileSync(path.join(rot, 'api', 'src', 'lib', 'utsending-steg.js'), 'utf8')), true);
        sjekk('hjelpeteksten i Batch-status beskriver formen steg-…',
            klipp(ren, '<h2>Batch-status</h2>', '<h2>Manuell purring</h2>').includes(
                'steg-&lt;skjematype-id&gt;-&lt;skjema-id&gt;-&lt;stegnummer&gt;'), true);
        sjekk('eksempelet i hjelpeteksten har formen batchIdFor gir',
            /^steg-[^-]+-.+-\d+$/.test(BATCH) && admin.includes('<code>steg-12-a1b2c3-2</code>'), true);

        // fyllFraUrl selv: setter .value og fjerner parameterne fra adressen.
        const fyll = klipp(admin, 'function fyllFraUrl(', '\n        }\n') + '\n        }';
        const felt = { 'u-batch': { value: '' } };
        let byttet = null;
        const location = { search: '?batch=steg-1-2-3&annet=x', pathname: '/admin.html', hash: '#utsendinger' };
        const history = { replaceState: (_a, _b, url) => { byttet = url; } };
        const doc = { getElementById: (id) => felt[id] || null };
        // eslint-disable-next-line no-new-func
        const fn = new Function('location', 'history', 'document', fyll + '\nreturn fyllFraUrl;')(location, history, doc);
        sjekk('fyllFraUrl svarer ja når noe ble fylt', fn({ batch: 'u-batch' }), true);
        sjekk('fyllFraUrl setter verdien', felt['u-batch'].value, 'steg-1-2-3');
        sjekk('brukte parametre fjernes, andre står', byttet, '/admin.html?annet=x#utsendinger');
        location.search = '';
        sjekk('uten parameter: nei, og ingenting endres', [fn({ batch: 'u-batch' }), felt['u-batch'].value], [false, 'steg-1-2-3']);
    }

    // visning.html importerer modulen, ikke en egen kopi.
    sjekk('visning.html importerer batchIdFor fra js/utsending-steg.js',
        /import \{[^}]*\bbatchIdFor\b[^}]*\} from '\.\/js\/utsending-steg\.js'/.test(visning), true);
    sjekk('ingen egen batch-ID-mal i visning.html', /`steg-\$\{/.test(utenKommentarer(visning)), false);

    console.log(`\n${ok} OK, ${feil} feil`);
    process.exit(feil ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
