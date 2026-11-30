/**
 * Jobbrutene godtar bare admin-innlogging.
 *
 * Til 30.11.2026 ble jobbene kjørt av cron-workflows i GitHub Actions. En
 * runner har ingen Entra-identitet, så rutene var anonyme i gatewayen og
 * slapp inn den som hadde `x-scheduler-key` (SCHEDULER_KEY). Nå kjører
 * jobbene på timer i Function App-en, som kaller jobben direkte, og «Kjør nå»
 * går med admin-innlogging. Nøkkelen ble en åpen dør ingen brukte.
 *
 * Testen holder den lukket, på tre lag:
 *
 *   1. Handlerne: hver jobbrute kjøres med RIKTIG nøkkel og uten innlogging,
 *      og skal avvise. Det er oppførselen, ikke teksten, som sjekkes.
 *   2. Gatewayen: ingen jobbrute er anonym i noen SWA-konfigurasjon —
 *      preview medregnet, som avledes av prod.
 *   3. Resten: ingen kode, skript, workflow eller inventar leser nøkkelen.
 *
 * Kjøres med:  node api/test/ingen-scheduler-nokkel.test.js
 */
const fs = require('fs');
const path = require('path');
const Module = require('module');
const { utenKommentarer, hoppOverMappe } = require('../../scripts/test-kilde.js');

let ok = 0, feil = 0;
function sjekk(navn, faktisk, forventet) {
    const a = JSON.stringify(faktisk), b = JSON.stringify(forventet);
    if (a === b) ok++;
    else { feil++; console.log(`FEIL  ${navn}\n      fikk      ${a}\n      forventet ${b}`); }
}

const rot = path.join(__dirname, '..', '..');
const les = (...p) => fs.readFileSync(path.join(rot, ...p), 'utf8');
const { JOBBER } = require('../src/lib/jobber');

// Jobbrutene: de «Kjør nå» bruker, og verifiseringen admin starter som jobb.
const JOBBRUTER = [...new Set([...JOBBER.map(j => j.rute), 'backup/verifiser-lagret'])].sort();
sjekk('registeret har jobbruter å sjekke', JOBBRUTER.length >= 10, true);

// ---------- 1. handlerne ----------
{
    // Registrer de ekte handlerne. Timere registreres ikke — de er ikke
    // veien inn utenfra.
    const ruter = {};
    const origLoad = Module._load;
    Module._load = function (forespurt, ...rest) {
        if (forespurt === '@azure/functions') {
            return { app: {
                http(navn, def) { (ruter[def.route] ||= []).push(def); },
                timer() {}
            } };
        }
        return origLoad.call(this, forespurt, ...rest);
    };
    const lagret = {};
    const sett = (k, v) => { if (!(k in lagret)) lagret[k] = process.env[k]; if (v === undefined) delete process.env[k]; else process.env[k] = v; };
    const NOKKEL = 'den-gamle-nokkelen';
    sett('SCHEDULER_KEY', NOKKEL);
    sett('ADMIN_UPNS', 'admin@test.no');
    // MILJO uten timere, så modulene ikke prøver å registrere dem.
    sett('MILJO', 'lokal');
    try {
        const katalog = path.join(rot, 'api', 'src', 'functions');
        for (const f of fs.readdirSync(katalog).filter(n => n.endsWith('.js'))) {
            try { require(path.join(katalog, f)); }
            catch (e) { /* moduler som ikke laster uten SDK-ene er ikke jobbruter */ }
        }
    } finally {
        Module._load = origLoad;
    }

    (async () => {
        try {
            for (const rute of JOBBRUTER) {
                const defs = (ruter[rute] || []).filter(d => (d.methods || []).includes('POST'));
                sjekk(`${rute}: POST-handleren er registrert`, defs.length, 1);
                for (const def of defs) {
                    const request = {
                        method: 'POST',
                        url: `https://x/api/${rute}`,
                        params: {},
                        query: new URLSearchParams(),
                        headers: { get: (h) => (h.toLowerCase() === 'x-scheduler-key' ? NOKKEL : null) },
                        json: async () => ({}),
                        text: async () => '{}'
                    };
                    let status;
                    try {
                        const svar = await def.handler(request, { log() {}, error() {}, warn() {} });
                        status = svar && svar.status;
                    } catch (e) {
                        status = `kastet: ${e.message}`;
                    }
                    sjekk(`${rute}: riktig nøkkel uten innlogging avvises`, [401, 403].includes(status), true);
                }
            }
        } finally {
            for (const [k, v] of Object.entries(lagret)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
        }
        resten();
    })();
}

function resten() {
    // ---------- 2. gatewayen ----------
    const { previewKonfig } = require('../../scripts/preview-swa-config.js');
    const prod = JSON.parse(les('staticwebapp.config.prod.json'));
    const konfiger = {
        dev: JSON.parse(les('staticwebapp.config.dev.json')),
        prod,
        preview: previewKonfig(prod)
    };
    for (const [miljo, k] of Object.entries(konfiger)) {
        const anonyme = (k.routes || [])
            .filter(r => (r.allowedRoles || []).includes('anonymous'))
            .map(r => r.route);
        // En jobbrute er åpen hvis en anonym regel treffer den — eksakt
        // eller med jokertegn (`/api/backup/*` ville også åpnet den).
        const treffer = (regel, sti) => regel.endsWith('/*')
            ? sti.startsWith(regel.slice(0, -1))
            : regel === sti;
        const åpne = JOBBRUTER.filter(r => anonyme.some(a => treffer(a, `/api/${r}`)));
        sjekk(`${miljo}: ingen jobbrute er anonym i gatewayen`, åpne, []);
        sjekk(`${miljo}: /api/* krever innlogging`,
            (k.routes || []).find(r => r.route === '/api/*')?.allowedRoles?.includes('anonymous'), false);
    }

    // ---------- 3. ingen leser nøkkelen ----------
    const NOKKEL_RE = /x-scheduler-key|SCHEDULER_KEY|scheduler-key/i;
    const filer = (mappe, filter) => {
        const ut = [];
        const gå = (d) => {
            for (const e of fs.readdirSync(d, { withFileTypes: true })) {
                if (e.name === 'node_modules' || (e.isDirectory() && hoppOverMappe(e.name))) continue;
                const p = path.join(d, e.name);
                if (e.isDirectory()) gå(p);
                else if (filter(e.name)) ut.push(p);
            }
        };
        gå(path.join(rot, mappe));
        return ut;
    };
    const rel = (p) => path.relative(rot, p);
    // Koden: kommentarer kan fortelle historien, koden kan ikke lese nøkkelen.
    const iKode = filer('api/src', n => n.endsWith('.js'))
        .filter(p => NOKKEL_RE.test(utenKommentarer(fs.readFileSync(p, 'utf8'))))
        .map(rel);
    sjekk('api/src leser ikke nøkkelen', iKode, []);
    const iFrontend = filer('frontend', n => /\.(js|html)$/.test(n))
        .filter(p => NOKKEL_RE.test(fs.readFileSync(p, 'utf8'))).map(rel);
    sjekk('frontend sender ikke nøkkelen', iFrontend, []);
    const iSkript = filer('scripts', n => /\.(ps1|sh|js)$/.test(n))
        .filter(p => /x-scheduler-key|scheduler-key/.test(fs.readFileSync(p, 'utf8').replace(/^\s*(#|\/\/).*$/gm, '')))
        .filter(p => !p.endsWith('api-oversikt.js'))
        .map(rel);
    sjekk('ingen skript sender nøkkelen', iSkript, []);
    const iWorkflows = filer('.github/workflows', n => /\.ya?ml$/.test(n))
        .filter(p => NOKKEL_RE.test(fs.readFileSync(p, 'utf8'))).map(rel);
    sjekk('ingen workflow bruker nøkkelen', iWorkflows, []);
    for (const m of ['dev', 'prod', 'preview']) {
        const inv = JSON.parse(les('config', `env.${m}.json`));
        sjekk(`env.${m}.json har ikke SCHEDULER_KEY`, 'SCHEDULER_KEY' in inv, false);
    }
    sjekk('keyvault-secrets.md lister ikke scheduler-key',
        /\|\s*`scheduler-key`/.test(les('config', 'keyvault-secrets.md')), false);

    console.log(`\n${ok} OK, ${feil} feil`);
    process.exit(feil ? 1 : 0);
}
