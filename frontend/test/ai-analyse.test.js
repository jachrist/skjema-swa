/**
 * AI-importen i editoren: én analyse, og svaret hentes selv om gatewayen gir
 * opp (01.12.2026).
 *
 * SWA svarer «Backend call failure» — ren tekst, HTTP 500 — når API-et
 * bruker mer enn ~45 s. Editoren prøvde da på nytt, så samme analyse kjørte
 * to ganger, og begge svarene gikk tapt. Nå sendes den én gang, og svaret
 * hentes med jobbId-en.
 *
 * Kjøres med:  node frontend/test/ai-analyse.test.js
 */
const fs = require('fs');
const path = require('path');
const { pathToFileURL } = require('url');

let ok = 0, feil = 0;
function sjekk(navn, faktisk, forventet) {
    const a = JSON.stringify(faktisk), b = JSON.stringify(forventet);
    if (a === b) ok++;
    else { feil++; console.log(`FEIL  ${navn}\n      fikk      ${a}\n      forventet ${b}`); }
}

const svar = (status, tekst) => ({ status, text: async () => tekst });
const json = (status, o) => svar(status, JSON.stringify(o));

/** fetch som svarer fra en kø per metode, og husker kallene. */
function falskFetch({ post, get = [] }) {
    const kall = [];
    const fetchFn = async (url, opt) => {
        kall.push(`${opt.method} ${url}`);
        if (opt.method === 'POST') { if (post instanceof Error) throw post; return post; }
        const neste = get.shift();
        if (neste instanceof Error) throw neste;
        return neste || json(200, { status: 'pågår' });
    };
    return { kall, fetchFn };
}

async function main() {
    const { analyserMedVenting } = await import(
        pathToFileURL(path.join(__dirname, '..', 'js', 'ai-analyse.js')).href);
    const body = { filnavn: 'a.pdf', contentType: 'application/pdf', base64: 'x', jobbId: 'abcd1234-0000' };
    const vent = async () => {};

    // 1. Svaret kommer med en gang: én POST, ingen GET.
    {
        const f = falskFetch({ post: json(200, { status: 'ok', skjema: {} }) });
        const r = await analyserMedVenting(body, { fetchFn: f.fetchFn, vent });
        sjekk('raskt svar: brukt som det er', [r.httpStatus, r.svar.status, r.hentetEtterpaa], [200, 'ok', false]);
        sjekk('raskt svar: ett kall', f.kall, ['POST /api/ai/analyser-skjema']);
    }

    // 2. Gatewayen gir opp: svaret hentes, analysen sendes ALDRI på nytt.
    {
        const f = falskFetch({
            post: svar(500, 'Backend call failure'),
            get: [json(200, { status: 'pågår' }), svar(500, 'Backend call failure'), json(200, { status: 'ok', skjema: { Skjema_navn: 'B' } })]
        });
        const statuser = [];
        const r = await analyserMedVenting(body, { fetchFn: f.fetchFn, vent, visStatus: (t) => statuser.push(t) });
        sjekk('gateway-500: svaret hentes etterpå', [r.svar.status, r.svar.skjema.Skjema_navn, r.hentetEtterpaa], ['ok', 'B', true]);
        sjekk('gateway-500: POST bare én gang', f.kall.filter(k => k.startsWith('POST')).length, 1);
        sjekk('og GET mot jobbId-en', f.kall.filter(k => k === 'GET /api/ai/analyser-skjema/abcd1234-0000').length, 3);
        sjekk('brukeren får vite at det venter', statuser.some(t => /venter på resultatet/.test(t)), true);
    }

    // 3. En feil FRA API-et (JSON) er svaret — ingen venting.
    {
        const f = falskFetch({ post: json(502, { status: 'feil', melding: 'Kunne ikke parse AI-respons' }) });
        const r = await analyserMedVenting(body, { fetchFn: f.fetchFn, vent });
        sjekk('API-feil: levert som den er', [r.httpStatus, r.svar.melding], [502, 'Kunne ikke parse AI-respons']);
        sjekk('API-feil: ingen henting', f.kall.length, 1);
    }

    // 4. Forbindelsen brøt under POST: hent likevel.
    {
        const f = falskFetch({ post: new Error('network'), get: [json(200, { status: 'ok', skjema: {} })] });
        const r = await analyserMedVenting(body, { fetchFn: f.fetchFn, vent });
        sjekk('brutt forbindelse: svaret hentes', r.svar.status, 'ok');
    }

    // 5. Kommer svaret aldri, sier den fra — og sier hvor man ser etter.
    {
        const f = falskFetch({ post: svar(500, 'Backend call failure') });
        const melding = await analyserMedVenting(body, { fetchFn: f.fetchFn, vent, intervallMs: 1000, maksVentMs: 3000 })
            .then(() => null, e => e.message);
        sjekk('aldri ferdig: feil med hvor man ser', /Hendelser/.test(melding || ''), true);
        sjekk('og spurte innenfor grensen', f.kall.filter(k => k.startsWith('GET')).length, 3);
    }

    // 6. Uten jobbId kan svaret ikke hentes — det skal ikke kunne glemmes.
    sjekk('uten jobbId: kaster', await analyserMedVenting({ ...body, jobbId: '' }, { fetchFn: async () => {}, vent })
        .then(() => 'nei', () => 'kastet'), 'kastet');

    // 7. Editoren bruker modulen, og prøver ikke analysen på nytt selv.
    {
        const html = fs.readFileSync(path.join(__dirname, '..', 'editor.html'), 'utf8');
        sjekk('editoren importerer ai-analyse.js', /import \{[^}]*analyserMedVenting[^}]*\} from '\.\/js\/ai-analyse\.js'/.test(html), true);
        sjekk('og sender jobbId', /jobbId: nyJobbId\(\)/.test(html), true);
        sjekk('editoren kaller ikke analyse-ruta selv', /fetch\(\s*'\/api\/ai\/analyser-skjema'/.test(html), false);
    }

    console.log(`\n${ok} OK, ${feil} feil`);
    process.exit(feil ? 1 : 0);
}
main().catch(e => { console.log('TESTEN KRASJET:', e.stack); process.exit(1); });
