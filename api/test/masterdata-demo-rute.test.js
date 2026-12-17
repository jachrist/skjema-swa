/**
 * Rutene til masterdatademonstratoren (functions/masterdata-demo.js): bare
 * admin kommer inn, og svaret kommer fra den ekte katalogen.
 *
 * Kjøres med:  node api/test/masterdata-demo-rute.test.js
 */
let ok = 0, feil = 0;
function sjekk(navn, faktisk, forventet) {
    const a = JSON.stringify(faktisk), b = JSON.stringify(forventet);
    if (a === b) ok++;
    else { feil++; console.log(`FEIL  ${navn}\n      fikk      ${a}\n      forventet ${b}`); }
}

const Module = require('module');
const ruter = {};
const ekteLoad = Module._load;
Module._load = function (f, ...r) {
    if (f === '@azure/functions') return { app: { http(navn, def) { ruter[def.route] = def; }, timer() {} } };
    return ekteLoad.call(this, f, ...r);
};
try { require('../src/functions/masterdata-demo'); }
finally { Module._load = ekteLoad; }

// Leserne stubbes, så finn() aldri går mot lagringen.
const kat = require('../src/lib/masterdata-katalog');
const ekteFinn = kat.finn;
let sisteOpts = null;
kat.finn = (opts) => { sisteOpts = opts; return ekteFinn(opts, { lesere: { land: async () => [{ Kode: 'NO', Navn: 'Norge' }] } }); };

function foresporsel(upn, roller, body) {
    const principal = upn ? Buffer.from(JSON.stringify({ userDetails: upn, userRoles: roller })).toString('base64') : null;
    return {
        headers: { get: (n) => (n.toLowerCase() === 'x-ms-client-principal' ? principal : null) },
        json: async () => body
    };
}
const ctx = { log() {} };

(async () => {
    sjekk('to ruter', Object.keys(ruter).sort(), ['masterdata-demo/finn', 'masterdata-demo/katalog']);

    for (const [hvem, upn, roller] of [['anonym', null, []], ['innlogget', 'a@mil.no', ['authenticated']]]) {
        sjekk(`katalog: ${hvem} avvises`, (await ruter['masterdata-demo/katalog'].handler(foresporsel(upn, roller), ctx)).status, 403);
        sjekk(`finn: ${hvem} avvises`, (await ruter['masterdata-demo/finn'].handler(foresporsel(upn, roller, { type: 'land' }), ctx)).status, 403);
    }

    const admin = (body) => foresporsel('admin@mil.no', ['authenticated', 'admin'], body);
    let r = await ruter['masterdata-demo/katalog'].handler(admin(), ctx);
    sjekk('katalog: admin får katalogen', [r.status, r.jsonBody.katalog.length, r.jsonBody.feil], [200, kat.KATALOG.length, []]);

    r = await ruter['masterdata-demo/finn'].handler(admin({ type: 'land', filter: 'Kode = "NO"' }), ctx);
    sjekk('finn: admin får treff', [r.status, r.jsonBody.poster.map(p => p.visning)], [200, ['Norge']]);
    sjekk('finn: $bruker er admin selv uten bruker', sisteOpts.bruker, 'admin@mil.no');
    sjekk('finn: standard seer er innlogget', sisteOpts.seer, 'innlogget');
    await ruter['masterdata-demo/finn'].handler(admin({ type: 'land', bruker: 'x@mil.no', seer: 'anonym' }), ctx);
    sjekk('finn: bruker og seer sendes videre', [sisteOpts.bruker, sisteOpts.seer], ['x@mil.no', 'anonym']);
    await ruter['masterdata-demo/finn'].handler(admin({ type: 'land', seer: 'gud' }), ctx);
    sjekk('finn: ukjent seer blir innlogget', sisteOpts.seer, 'innlogget');

    r = await ruter['masterdata-demo/finn'].handler({ ...admin(), json: async () => { throw new Error('x'); } }, ctx);
    sjekk('finn: ugyldig JSON gir 400', r.status, 400);

    kat.finn = async () => { throw new Error('lagringen svarer ikke'); };
    r = await ruter['masterdata-demo/finn'].handler(admin({ type: 'land' }), ctx);
    sjekk('finn: feil i lesingen gir 500 med årsaken', [r.status, r.jsonBody.feil], [500, ['Lesingen feilet: lagringen svarer ikke']]);

    console.log(`\n${ok} OK, ${feil} feil`);
    process.exit(feil ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
