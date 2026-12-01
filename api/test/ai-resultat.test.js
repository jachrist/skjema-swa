/**
 * AI-importen overlever at gatewayen gir opp (01.12.2026).
 *
 * En PDF eksportert fra Word ga «Backend call failure» hver gang: SWA ga opp
 * etter ~45 s, mens API-et kjørte analysen ferdig og kastet svaret. Nå
 * lagres svaret under en jobbId, og editoren henter det.
 *
 * Testen kjører de ekte rutene mot en blob-container i minnet:
 *   1. lagringen: rundtur, sletting etter henting, en annen bruker får ingenting
 *   2. rutene: POST lagrer svaret, GET svarer «pågår» og så svaret, én gang
 *   3. jobbId-regelen er den samme i nettleseren og i API-et
 *
 * Kjøres med:  node api/test/ai-resultat.test.js
 */
const path = require('path');
const Module = require('module');
const { pathToFileURL } = require('url');

let ok = 0, feil = 0;
function sjekk(navn, faktisk, forventet) {
    const a = JSON.stringify(faktisk), b = JSON.stringify(forventet);
    if (a === b) ok++;
    else { feil++; console.log(`FEIL  ${navn}\n      fikk      ${a}\n      forventet ${b}`); }
}

// ---------- en blob-container i minnet ----------
function nyContainer() {
    const blobs = new Map(); // navn → { tekst, endret }
    return {
        blobs,
        async createIfNotExists() {},
        getBlockBlobClient(navn) {
            return {
                async upload(tekst) { blobs.set(navn, { tekst: String(tekst), endret: Date.now() }); },
                async downloadToBuffer() {
                    if (!blobs.has(navn)) { const e = new Error('BlobNotFound'); e.statusCode = 404; throw e; }
                    return Buffer.from(blobs.get(navn).tekst, 'utf8');
                },
                async deleteIfExists() { blobs.delete(navn); }
            };
        },
        async *listBlobsFlat({ prefix = '' } = {}) {
            for (const [name, b] of blobs) {
                if (name.startsWith(prefix)) yield { name, properties: { lastModified: new Date(b.endret) } };
            }
        }
    };
}
const minne = nyContainer();

// De ekte modulene, med blob byttet mot containeren over og rutene fanget.
const ruter = {};
const ekte = Module._load;
Module._load = function (forespurt, forelder, ...rest) {
    if (forespurt === '@azure/functions') return { app: { http(navn, def) { ruter[def.route + ' ' + def.methods.join()] = def; } } };
    if (forespurt === './blob' && /ai-resultat-storage/.test(forelder?.filename || '')) {
        return { containerKlient: () => minne };
    }
    if (forespurt === '../lib/hendelser-storage') return { logg() {} };
    return ekte.call(this, forespurt, forelder, ...rest);
};
let lager, analyse;
try {
    lager = require('../src/lib/ai-resultat-storage');
    analyse = require('../src/functions/ai-analyser');
} finally {
    Module._load = ekte;
}

const ADMIN = 'admin@test.no';
const ANNEN = 'annen@test.no';
const principal = (upn) => Buffer.from(JSON.stringify({ userDetails: upn, userRoles: ['authenticated'] })).toString('base64');
const forespørsel = ({ upn, body, params }) => ({
    headers: { get: (h) => {
        const k = h.toLowerCase();
        if (k === 'x-ms-client-principal') return upn ? principal(upn) : null;
        if (k === 'content-type') return 'application/json';
        return null;
    } },
    params: params || {},
    json: async () => body
});
const ctx = { log() {} };

async function main() {
    const lagret = process.env;
    const foer = { ADMIN_UPNS: lagret.ADMIN_UPNS, ANTHROPIC_API_KEY: lagret.ANTHROPIC_API_KEY };
    process.env.ADMIN_UPNS = `${ADMIN},${ANNEN}`;
    process.env.ANTHROPIC_API_KEY = 'oppdiktet';
    const ekteFetch = global.fetch;
    try {
        // ---------- 1. lagringen ----------
        {
            const id = 'aaaa1111-2222-3333-4444-555566667777';
            await lager.lagre(ADMIN, id, { status: 'ok', skjema: { Skjema_navn: 'X' } });
            sjekk('blobnavnet bærer ikke UPN-en', [...minne.blobs.keys()].some(n => n.includes('admin')), false);
            sjekk('en annen bruker får ingenting', await lager.hent(ANNEN, id), null);
            const svar = await lager.hent(ADMIN, id);
            sjekk('eieren får svaret', svar?.skjema?.Skjema_navn, 'X');
            sjekk('og det er slettet etter henting', await lager.hent(ADMIN, id), null);
            sjekk('ugyldig jobbId kastes', await lager.hent(ADMIN, '../../x').then(() => 'nei', () => 'kastet'), 'kastet');

            // Gamle, aldri hentede svar ryddes når samme bruker lagrer igjen.
            const gammel = 'bbbb1111-2222-3333-4444-555566667777';
            await lager.lagre(ADMIN, gammel, { status: 'ok' });
            const navnGammel = [...minne.blobs.keys()].find(n => n.includes(gammel));
            minne.blobs.get(navnGammel).endret = Date.now() - lager.MAKS_ALDER_MS - 1000;
            await lager.lagre(ADMIN, 'cccc1111-2222-3333-4444-555566667777', { status: 'ok' });
            sjekk('gamle svar ryddes', minne.blobs.has(navnGammel), false);
            minne.blobs.clear();
        }

        // ---------- 2. rutene ----------
        const post = ruter['ai/analyser-skjema POST'];
        const get = ruter['ai/analyser-skjema/{jobbId} GET'];
        sjekk('POST-ruta finnes', !!post, true);
        sjekk('GET-ruta finnes', !!get, true);
        {
            const id = 'dddd1111-2222-3333-4444-555566667777';
            const vent = await get.handler(forespørsel({ upn: ADMIN, params: { jobbId: id } }), ctx);
            sjekk('før svaret finnes: pågår', vent.jsonBody?.status, 'pågår');

            // Anthropic svarer — POST lagrer svaret under jobbId-en.
            global.fetch = async () => ({
                ok: true, status: 200,
                json: async () => ({ content: [{ type: 'text', text: '{"Skjema_navn":"Behov","Seksjoner":[]}' }], stop_reason: 'end_turn', usage: {} })
            });
            const body = { filnavn: 'a.pdf', contentType: 'application/pdf', base64: Buffer.from('%PDF').toString('base64'), jobbId: id };
            const svar = await post.handler(forespørsel({ upn: ADMIN, body }), ctx);
            sjekk('POST svarer ok', svar.jsonBody?.status, 'ok');
            sjekk('og sier at svaret er lagret', svar.jsonBody?.lagret, true);
            sjekk('og hvor lang tid det tok', typeof svar.jsonBody?.varighetMs, 'number');

            sjekk('en annen admin får «pågår», ikke svaret',
                (await get.handler(forespørsel({ upn: ANNEN, params: { jobbId: id } }), ctx)).jsonBody?.status, 'pågår');
            const hentet = await get.handler(forespørsel({ upn: ADMIN, params: { jobbId: id } }), ctx);
            sjekk('GET gir svaret', [hentet.status, hentet.jsonBody?.status, hentet.jsonBody?.skjema?.Skjema_navn], [200, 'ok', 'Behov']);
            sjekk('uten interne felt', ['httpStatus', 'lagret'].filter(k => k in (hentet.jsonBody || {})), []);
            sjekk('én gang', (await get.handler(forespørsel({ upn: ADMIN, params: { jobbId: id } }), ctx)).jsonBody?.status, 'pågår');

            // En feil fra Anthropic lagres også — med statuskoden.
            global.fetch = async () => ({ ok: false, status: 529, text: async () => 'overloaded' });
            await post.handler(forespørsel({ upn: ADMIN, body: { ...body, jobbId: 'eeee1111-2222-3333-4444-555566667777' } }), ctx);
            const feilSvar = await get.handler(forespørsel({ upn: ADMIN, params: { jobbId: 'eeee1111-2222-3333-4444-555566667777' } }), ctx);
            sjekk('en feil hentes med sin statuskode', [feilSvar.status, feilSvar.jsonBody?.status], [529, 'feil']);

            // Uten jobbId: som før, og `lagret` sier det.
            global.fetch = async () => ({
                ok: true, status: 200,
                json: async () => ({ content: [{ type: 'text', text: '{"Seksjoner":[]}' }], stop_reason: 'end_turn', usage: {} })
            });
            const uten = await post.handler(forespørsel({ upn: ADMIN, body: { ...body, jobbId: undefined } }), ctx);
            sjekk('uten jobbId: lagret er null, ikke borte', 'lagret' in uten.jsonBody && uten.jsonBody.lagret === null, true);

            sjekk('GET krever innlogging', (await get.handler(forespørsel({ params: { jobbId: id } }), ctx)).status, 401);
            sjekk('GET avviser ugyldig jobbId', (await get.handler(forespørsel({ upn: ADMIN, params: { jobbId: 'A/B' } }), ctx)).status, 400);
        }

        // En lagring som feiler, skal ikke koste den som venter svaret.
        {
            const svar = await analyse._medLagretSvar({ jsonBody: { status: 'ok' } },
                { upn: ADMIN, jobbId: 'ffff1111-2222-3333-4444-555566667777', log() {} },
                { container: { getBlockBlobClient: () => ({ upload: async () => { throw new Error('nede'); } }) } });
            sjekk('feilende lagring: svaret går likevel, med lagret=false', [svar.jsonBody.status, svar.jsonBody.lagret], ['ok', false]);
        }
        sjekk('Anthropic-grensen er under Function App-ens 5 minutter', analyse._ANTHROPIC_TIMEOUT_MS < 300_000, true);

        // ---------- 3. jobbId: samme regel i nettleseren og i API-et ----------
        {
            const fe = await import(pathToFileURL(path.join(__dirname, '..', '..', 'frontend', 'js', 'ai-analyse.js')).href);
            const ider = Array.from({ length: 50 }, () => fe.nyJobbId());
            sjekk('API-et godtar ID-ene nettleseren lager', ider.filter(i => !lager.gyldigJobbId(i)), []);
            // Og reserveveien uten crypto.randomUUID.
            const lagretCrypto = Object.getOwnPropertyDescriptor(globalThis, 'crypto');
            Object.defineProperty(globalThis, 'crypto', { value: undefined, configurable: true, writable: true });
            try {
                const reserve = fe.nyJobbId();
                sjekk('også reserve-ID-en', lager.gyldigJobbId(reserve), true);
            } finally {
                if (lagretCrypto) Object.defineProperty(globalThis, 'crypto', lagretCrypto);
            }
        }
    } finally {
        global.fetch = ekteFetch;
        for (const [k, v] of Object.entries(foer)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
    }
    console.log(`\n${ok} OK, ${feil} feil`);
    process.exit(feil ? 1 : 0);
}
main().catch(e => { console.log('TESTEN KRASJET:', e.stack); process.exit(1); });
