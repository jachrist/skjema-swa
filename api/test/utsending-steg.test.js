/**
 * Utsendingssteget — et behandlingssteg som sender ut et skjema.
 *
 * Ønsket 15.12.2026: masseutsendingene (emneevalueringen først) bestilles med
 * et vanlig skjema, og sendes av et steg i behandlingen — ikke av en
 * spesialskrevet flyt. Testene holder fast ved:
 *
 *   1. at innsendingen avvises når utsendingen ikke lar seg gjennomføre,
 *      med alle feilene, og at et steg som hoppes over ikke sjekkes
 *   2. at steget utføres: batchen opprettes med bestillingens verdier, og
 *      steget avgjøres av systemet med sitt første valg (ikke ompuss)
 *   3. at en feil lar steget stå og sier fra
 *   4. hele veien gjennom den EKTE beslutningsruten: steg 1 godkjennes, steg 2
 *      sender ut og avgjøres, saken blir ferdig
 *   5. at systemet ikke kan avgjøre et utsendingssteg med et annet valg
 *   6. at den som kobler et bestillingsskjema til en skjematype, må eie den
 *
 * Kjøres med:  node api/test/utsending-steg.test.js
 */
const fs = require('fs');
const path = require('path');
const Module = require('module');

let ok = 0, feil = 0;
function sjekk(navn, faktisk, forventet) {
    const a = JSON.stringify(faktisk), b = JSON.stringify(forventet);
    if (a === b) ok++;
    else { feil++; console.log(`FEIL  ${navn}\n      fikk      ${a}\n      forventet ${b}`); }
}

process.env.MILJO = 'dev';   // bakgrunnsjobbene ventes på, så testen ser utfallet
process.env.OTP_HMAC_KEY = process.env.OTP_HMAC_KEY || 'test-hemmelighet-som-er-lang-nok-1234567890';

const skjemaStorage = require('../src/lib/skjema-storage');
const utsendingStorage = require('../src/lib/utsending-storage');
const hendelser = require('../src/lib/hendelser-storage');
const forekomst = require('../src/lib/skjema-forekomst-storage');
const varsling = require('../src/lib/varsling');

const UTSENDING = {
    Målskjematype_id: '71',
    Mottakerfelt: '1-02',
    Datoer: { utsendingsdato: '1-03', purredato: '1-04', avslutningsdato: '1-05' },
    Prefilled: { '1-01': { fraFelt: '1-01' }, '1-02': { tekst: 'Evaluering av {1-01}' } },
    Purretekst: 'Vi mangler svaret ditt.'
};
const VALG = [{ Nummer: 1, Tekst: 'Sendt ut' }];
const lagSak = ({ mottakere = ['a@x.no', 'b@x.no'], datoer = ['2027-01-10', '2027-01-17', '2027-01-24'],
    status = 2, beslutning1 = 0, utsending = UTSENDING, vilkår = null, valg = VALG } = {}) => ({
    Skjema_id: '412', Skjematype_id: '70', Skjema_status: status, Innsender_Epost: 'best@x.no',
    Seksjoner: [{ Seksjon_nummer: 1, Felter: [
        { Nummer: 1, Type: 'Tekst', Svar: ['CBU1503'] },
        { Nummer: 2, Type: 'Flervalg-dropdown', Svar: mottakere },
        { Nummer: 3, Type: 'Dato', Svar: datoer[0] ? [datoer[0]] : [] },
        { Nummer: 4, Type: 'Dato', Svar: datoer[1] ? [datoer[1]] : [] },
        { Nummer: 5, Type: 'Dato', Svar: datoer[2] ? [datoer[2]] : [] }
    ] }],
    Behandling: [
        { Steg: 1, Stegnavn: 'Godkjenning', Personer: ['god@x.no'], Beslutning: beslutning1,
          Beslutningsvalg: [{ Nummer: 1, Tekst: 'Godkjent' }, { Nummer: 2, Tekst: 'Fiks', Handling: 'ompuss' }] },
        { Steg: 2, Stegnavn: 'Send ut', AvhengigAv: 1, Personer: [], Beslutning: 0, Beslutningsvalg: valg,
          ...(utsending ? { Utsending: utsending } : {}), ...(vilkår ? { Vilkår: vilkår } : {}) }
    ]
});

const TYPER = { '70': { JSON: { Behandling: [] } }, '71': { JSON: { EksternTilgang: true } }, '72': { JSON: {} } };
skjemaStorage.hentSkjematype = async (id) => TYPER[id] || null;
let skrevet = [];
utsendingStorage.opprett = async (rad) => { skrevet.push(rad); };
let logget = [];
hendelser.logg = (h) => { logget.push(h); };
for (const f of ['sendBeslutningVarsling', 'sendFerdigVarsling', 'sendVarslingAktiveSteg']) varsling[f] = async () => [];
let varsletSteg = [];
varsling.sendVarslingAktiveSteg = async (_s, _t, steg) => { varsletSteg.push(...steg.map(x => x.Steg)); return []; };
varsling.loggVarslingsutfall = async () => [];

// HR og FS: én ansatt og én student. Alle andre er eksterne.
const mottakertype = require('../src/lib/utsending-mottakertype');
mottakertype.KILDER.ansatte = async () => new Set(['ansatt@fhs.no']);
mottakertype.KILDER.studenter = async () => new Set(['student@fhs.no']);
const us = require('../src/lib/utsending-steg');

(async () => {
    // ---------- 1. ved innsending ----------
    {
        sjekk('gyldig bestilling: ingen feil', await us.sjekkVedInnsending(lagSak()), []);
        const tom = await us.sjekkVedInnsending(lagSak({ mottakere: [] }));
        sjekk('tomt mottakerfelt avvises, med steget', /^Steg 2 «Send ut»: Mottakerfeltet 1-02 er ubesvart/.test(tom[0] || ''), true);
        const rekkefolge = await us.sjekkVedInnsending(lagSak({ datoer: ['2027-01-10', '2027-01-05', ''] }));
        sjekk('purring før utsending avvises', rekkefolge.some(f => /purredato er før utsendingsdato/.test(f)), true);
        const utenEkstern = await us.sjekkVedInnsending(lagSak({ utsending: { ...UTSENDING, Målskjematype_id: '72' } }));
        sjekk('målet uten ekstern tilgang avvises', utenEkstern.some(f => /ikke tilgjengelig for ekstern utsendelse/.test(f)), true);
        const ompuss = await us.sjekkVedInnsending(lagSak({ valg: [{ Nummer: 1, Tekst: 'Fiks', Handling: 'ompuss' }] }));
        sjekk('bare ompuss-valg avvises', ompuss.some(f => /ingen beslutningsvalg/.test(f)), true);
        const hoppet = lagSak({ mottakere: [] });
        hoppet.Behandling[1].Beslutning = 5;
        sjekk('et steg som er hoppet over, sjekkes ikke', await us.sjekkVedInnsending(hoppet), []);
        sjekk('ingen utsendingssteg: ingen feil', await us.sjekkVedInnsending(lagSak({ utsending: null })), []);
        sjekk('ingenting skrevet av sjekken', skrevet.length, 0);
    }

    // ---------- 2. utførelsen ----------
    {
        skrevet = []; logget = [];
        const kall = [];
        const sak = lagSak({ beslutning1: 1 });
        const res = await us.utforUtsendingssteg({
            skjema: sak, steg: sak.Behandling[1], basisUrl: 'https://dev.example',
            avgjor: async (a) => { kall.push(a); return { status: 200 }; }
        });
        sjekk('ok, to mottakere', [res.ok, res.antall], [true, 2]);
        sjekk('fast batch-id per sak og steg', res.batchId, 'steg-70-412-2');
        sjekk('rader til skjematype 71', skrevet.map(r => [r.mottaker, r.skjematypeId]), [['a@x.no', '71'], ['b@x.no', '71']]);
        sjekk('verdiene fra bestillingen', skrevet[0].prefilled, { '1-01': ['CBU1503'], '1-02': ['Evaluering av CBU1503'] });
        sjekk('purreteksten og sporingen', [skrevet[0].purretekst, skrevet[0].senderSkjemaId, skrevet[0].opprettetAv],
            ['Vi mangler svaret ditt.', '412', 'steg:70/412/2']);
        sjekk('avgjort med valg 1', kall.map(k => [k.skjemaId, k.steg, k.beslutning]), [['412', 2, 1]]);
        sjekk('fram i tid: lagt klar, ikke sendt', [res.sendt, kall[0].kommentar],
            [0, 'Lagt klar til 2 mottakere (batch steg-70-412-2); utsendingsjobben sender lenkene på utsendingsdatoen. '
                + 'Utsending 2027-01-10, purring 2027-01-17, avsluttes 2027-01-24.']);

        // Utsendingsdatoen er nådd: steget sender selv. Jobben går én gang i
        // døgnet, og ellers ble lenkene liggende til neste morgen (16.12.2026).
        const NAA = Date.parse('2027-01-10T09:00:00Z');
        const utfor = async (send) => {
            const k = [];
            const s = lagSak({ beslutning1: 1 });
            const r = await us.utforUtsendingssteg({ skjema: s, steg: s.Behandling[1], send, naa: NAA,
                avgjor: async (a) => { k.push(a); return { status: 200 }; } });
            return { r, kommentar: k[0]?.kommentar || '' };
        };
        const sendtTil = [];
        const alle = await utfor(async (b) => { sendtTil.push(b); return { utfall: 'ok', antallSendt: 2, antallKandidater: 2 }; });
        sjekk('forfalt: sendt med en gang, bare denne batchen', [sendtTil, alle.r.sendt], [['steg-70-412-2'], 2]);
        sjekk('og kommentaren sier sendt', alle.kommentar.startsWith('Sendt ut til 2 mottakere (batch steg-70-412-2). Utsending 2027-01-10'), true);
        const delvis = await utfor(async () => ({ utfall: 'delvis', antallSendt: 1, antallKandidater: 2, feil: 'b@x.no: avvist' }));
        sjekk('delvis: sier hvor mange', delvis.kommentar.startsWith('Sendt ut til 1 av 2 mottakere (batch steg-70-412-2); resten sender utsendingsjobben.'), true);
        const flytFeil = await utfor(async () => ({ utfall: 'flyt-feilet', antallSendt: 0, antallKandidater: 2, feil: 'PA-flyt svarte HTTP 500' }));
        sjekk('feilet: lagt klar, med årsaken, og steget er likevel ok',
            [flytFeil.r.ok, flytFeil.kommentar.startsWith('Lagt klar til 2 mottakere (batch steg-70-412-2); utsendingsjobben sender lenkene ved neste kjøring (sending nå feilet: PA-flyt svarte HTTP 500).')],
            [true, true]);
        const av = await utfor(async () => ({ utfall: 'deaktivert', antallSendt: 0, antallKandidater: 2, melding: 'Varsling er slått av' }));
        sjekk('uten feil-felt: meldingen er årsaken', /sending nå feilet: Varsling er slått av/.test(av.kommentar), true);
        const kastet = await utfor(async () => { throw new Error('tabellen svarer ikke'); });
        sjekk('send som kaster: steget er ok, årsaken står', [kastet.r.ok, /sending nå feilet: tabellen svarer ikke/.test(kastet.kommentar)], [true, true]);
        let fremtid = 0;
        await us.utforUtsendingssteg({ skjema: lagSak({ beslutning1: 1 }), steg: lagSak().Behandling[1], naa: Date.parse('2027-01-09T23:00:00Z'),
            send: async () => { fremtid++; return {}; }, avgjor: async () => ({ status: 200 }) });
        sjekk('dagen før utsendingsdatoen: sendes ikke', fremtid, 0);

        // Uten utsendingsdato: i dag, så utsendingsjobben tar den.
        skrevet = [];
        const udatert = lagSak({ beslutning1: 1, datoer: ['', '', ''] });
        await us.utforUtsendingssteg({ skjema: udatert, steg: udatert.Behandling[1], avgjor: async () => ({ status: 200 }),
            naa: Date.parse('2027-02-01T09:00:00Z') });
        sjekk('uten utsendingsdato: dagens dato', String(skrevet[0]?.utsendingsdato || '').slice(0, 10), '2027-02-01');
    }

    // ---------- 3. feil lar steget stå ----------
    {
        logget = []; skrevet = [];
        const kall = [];
        const sak = lagSak({ beslutning1: 1, mottakere: [] });
        const res = await us.utforUtsendingssteg({ skjema: sak, steg: sak.Behandling[1], avgjor: async (a) => { kall.push(a); } });
        sjekk('feiler', res.ok, false);
        sjekk('ikke avgjort, ingenting skrevet', [kall.length, skrevet.length], [0, 0]);
        sjekk('hendelsen sier hvorfor', [logget[0]?.Type, /ubesvart/.test(logget[0]?.Melding)], ['utsending.steg.feil', true]);

        const lagringNede = lagSak({ beslutning1: 1 });
        const ekte = utsendingStorage.opprett;
        utsendingStorage.opprett = async () => { throw new Error('tabellen svarer ikke'); };
        const r2 = await us.utforUtsendingssteg({ skjema: lagringNede, steg: lagringNede.Behandling[1], avgjor: async (a) => { kall.push(a); } });
        utsendingStorage.opprett = ekte;
        sjekk('kaster ikke når lagringen feiler', [r2.ok, r2.feil[0]], [false, 'tabellen svarer ikke']);
        sjekk('og steget er fortsatt ikke avgjort', kall.length, 0);

        // Avgjørelsen avvises (saken er endret i mellomtiden): det er en feil,
        // ikke en suksess — batchen står, men steget gjør det ikke.
        logget = [];
        const avvist = lagSak({ beslutning1: 1 });
        const r3 = await us.utforUtsendingssteg({ skjema: avvist, steg: avvist.Behandling[1],
            avgjor: async () => ({ status: 409, jsonBody: { melding: 'Steget er ikke aktivt' } }) });
        sjekk('avvist avgjørelse er en feil', [r3.ok, /409 Steget er ikke aktivt/.test(r3.feil?.[0] || '')], [false, true]);
        sjekk('batchen står, og feilen logges', logget.map(h => h.Type), ['utsending.opprett', 'utsending.steg.feil']);
    }

    // ---------- 4. hele veien gjennom den ekte beslutningsruten ----------
    let ruten, avgjorSomSystem;
    const handlere = {};
    {
        const ekteLoad = Module._load;
        Module._load = function (fil, ...r) {
            if (fil === '@azure/functions') return { app: { http(navn, def) { handlere[navn] = def; }, timer() {} } };
            return ekteLoad.call(this, fil, ...r);
        };
        try { ({ lagreBeslutning: ruten, avgjorSomSystem } = require('../src/functions/skjemaer')); }
        finally { Module._load = ekteLoad; }

        let lagret = lagSak();
        forekomst.hentSkjema = async () => JSON.parse(JSON.stringify(lagret));
        forekomst.lagreSkjema = async (s) => { lagret = JSON.parse(JSON.stringify(s)); };
        skrevet = []; logget = [];

        const principal = Buffer.from(JSON.stringify({ userDetails: 'god@x.no', userRoles: ['authenticated'] })).toString('base64');
        const svar = await ruten({
            params: { skjematypeId: '70', skjemaId: '412' },
            headers: { get: (n) => (n.toLowerCase() === 'x-ms-client-principal' ? principal : null) },
            json: async () => ({ steg: 1, beslutning: 1 })
        }, { log: () => {} });
        sjekk('godkjenningen gikk gjennom', svar.status ?? 200, 200);
        sjekk('utsendingen ble opprettet', skrevet.map(r => r.mottaker), ['a@x.no', 'b@x.no']);
        sjekk('steg 2 avgjort av systemet', [lagret.Behandling[1].Beslutning, lagret.Behandling[1].BehandletAv], [1, 'system']);
        sjekk('saken er ferdig', lagret.Skjema_status, 5);
        sjekk('utsendingssteget varsles ikke som et vanlig steg', varsletSteg, []);
        sjekk('egen hendelsestype', logget.some(h => h.Type === 'skjema.beslutning.utsending'), true);
        sjekk('utsendingsdato fram i tid: ingenting sendt', lagret.Behandling[1].Kommentar?.startsWith('Lagt klar til 2'), true);

        // Utsendingsdato i dag: ruta sender batchen gjennom den ekte jobben.
        const graphEpost = require('../src/lib/graph-epost');
        const gamleEnv = { EPOST_VEI: process.env.EPOST_VEI, EPOST_AVSENDER: process.env.EPOST_AVSENDER, SWA_URL: process.env.SWA_URL };
        Object.assign(process.env, { EPOST_VEI: 'graph', EPOST_AVSENDER: 'skjema@x.no', SWA_URL: 'https://dev.example' });
        const iDag = new Date().toISOString().slice(0, 10);
        lagret = lagSak({ datoer: [iDag, '', ''] });
        skrevet = [];
        const ekteListe = utsendingStorage.listForfalteUtsendinger, ekteMarker = utsendingStorage.markerSendt, ekteSend = graphEpost.sendEnEpost;
        utsendingStorage.listForfalteUtsendinger = async () => skrevet.map(r => ({ BatchId: r.batchId, Mottaker: r.mottaker,
            SkjematypeId: r.skjematypeId, Jti: r.jti, Opprettet: new Date().toISOString(), Utsendingsdato: r.utsendingsdato }))
            .concat([{ BatchId: 'en-annen', Mottaker: 'x@x.no', SkjematypeId: '71', Jti: 'j' }]);
        const epostTil = [], markert = [];
        graphEpost.sendEnEpost = async (e) => { epostTil.push(e.til[0].epost); return { status: 'ok' }; };
        utsendingStorage.markerSendt = async (b, m) => { markert.push(`${b}/${m}`); };
        try {
            await ruten({
                params: { skjematypeId: '70', skjemaId: '412' },
                headers: { get: (n) => (n.toLowerCase() === 'x-ms-client-principal' ? principal : null) },
                json: async () => ({ steg: 1, beslutning: 1 })
            }, { log: () => {} });
        } finally {
            utsendingStorage.listForfalteUtsendinger = ekteListe; utsendingStorage.markerSendt = ekteMarker; graphEpost.sendEnEpost = ekteSend;
            for (const [k, v] of Object.entries(gamleEnv)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
        }
        sjekk('i dag: e-post til mottakerne i batchen, ikke andre', epostTil, ['a@x.no', 'b@x.no']);
        sjekk('og de er markert sendt', markert, ['steg-70-412-2/a@x.no', 'steg-70-412-2/b@x.no']);
        sjekk('kommentaren sier sendt', lagret.Behandling[1].Kommentar?.startsWith('Sendt ut til 2 mottakere'), true);

        // ---------- 5. systemet kan ikke velge noe annet ----------
        lagret = lagSak({ beslutning1: 1 });
        lagret.Behandling[1].Beslutningsvalg = [{ Nummer: 1, Tekst: 'Sendt ut' }, { Nummer: 2, Tekst: 'Annet' }];
        const feilValg = await avgjorSomSystem({ log: () => {} })({ skjematypeId: '70', skjemaId: '412', steg: 2, beslutning: 2, kommentar: '' });
        sjekk('systemet avviser et annet valg på utsendingssteget', feilValg.status, 403);
        lagret = lagSak({ beslutning1: 0 });
        lagret.Behandling[0].Frist = undefined;
        const paaGodkjenning = await avgjorSomSystem({ log: () => {} })({ skjematypeId: '70', skjemaId: '412', steg: 1, beslutning: 1, kommentar: '' });
        sjekk('og kan ikke avgjøre et vanlig steg uten frist', paaGodkjenning.status, 403);
    }

    // ---------- 6. eierskap til målet ----------
    {
        const def = (maal) => ({ Behandling: [{ Steg: 1 }, { Steg: 2, Utsending: { Målskjematype_id: maal } }] });
        sjekk('ny definisjon: målet er nytt', us.nyeUtsendingsmaal(null, def('71')), ['71']);
        sjekk('uendret mål: ingenting nytt', us.nyeUtsendingsmaal(def('71'), def('71')), []);
        sjekk('byttet mål: det nye', us.nyeUtsendingsmaal(def('71'), def('73')), ['73']);
        sjekk('uten utsendingssteg: ingenting', us.nyeUtsendingsmaal(null, { Behandling: [{ Steg: 1 }] }), []);
        const rute = fs.readFileSync(path.join(__dirname, '..', 'src', 'functions', 'skjematyper.js'), 'utf8');
        sjekk('lagringsruta krever eierskap til nye mål',
            /for \(const maalId of utsendingSteg\.nyeUtsendingsmaal\(forrigeDef, body\)\) \{\s*if \(!\(await harEierPåType\(maalId, upn, request\)\)\)/.test(rute), true);
        const iSjekk = rute.indexOf('utsendingSteg.nyeUtsendingsmaal(');
        const iLagre = rute.indexOf('await skjemaStorage.lagreSkjematype(body)');
        sjekk('og sjekker FØR lagringen', iSjekk > -1 && iSjekk < iLagre, true);
    }

    // ---------- 7. Behandlingen kommer aldri fra klienten ----------
    // Før 15.12.2026 gikk `...body` rett inn i saken. Med utsendingssteget
    // ville en innsender kunnet skrive sitt eget steg og sende e-post til
    // hvem som helst, så hullet tettes her og prøves med den ekte ruta.
    {
        const principal = Buffer.from(JSON.stringify({ userDetails: 'inn@x.no', userRoles: ['authenticated', 'admin'] })).toString('base64');
        const lagre = (body) => handlere.lagreSkjema.handler({
            params: {}, query: { get: () => null },
            headers: { get: (n) => (n.toLowerCase() === 'x-ms-client-principal' ? principal : null) },
            json: async () => body
        }, { log: () => {} });
        const FRA_TYPEN = [{ Steg: 1, Stegnavn: 'Godkjenning', Personer: ['god@x.no'], Beslutningsvalg: [{ Nummer: 1, Tekst: 'OK' }] }];
        const TUKLET = [{ Steg: 1, Personer: ['meg@x.no'], Beslutningsvalg: VALG,
            Utsending: { ...UTSENDING, Purretekst: 'Klikk her' } }];
        TYPER['70'] = { JSON: { Behandling: FRA_TYPEN } };
        let lagretSom = null;
        forekomst.lagreSkjema = async (sk) => { lagretSom = JSON.parse(JSON.stringify(sk)); };
        forekomst.tellSvarFraBruker = async () => 0;
        forekomst.tellInnsendinger = async () => 0;

        forekomst.hentSkjema = async () => null;
        // Med Skjema_id og ingen lagret sak: ny sak, uten å trekke et nummer.
        const r1 = await lagre({ Skjematype_id: '70', Skjema_id: '499', Skjema_status: 1, Seksjoner: [], Behandling: TUKLET });
        if (!lagretSom) console.log('      ny sak ble ikke lagret:', JSON.stringify(r1));
        sjekk('ny sak: behandlingen fra skjematypen, ikke fra klienten',
            (lagretSom?.Behandling || []).map(st => [st.Personer, !!st.Utsending]), [[['god@x.no'], false]]);

        lagretSom = null;
        const eksisterende = { Skjema_id: '500', Skjematype_id: '70', Skjema_status: 1, Innsender_Epost: 'inn@x.no',
            Seksjoner: [], Behandling: [{ ...FRA_TYPEN[0], Beslutning: 0 }] };
        forekomst.hentSkjema = async () => JSON.parse(JSON.stringify(eksisterende));
        await lagre({ Skjematype_id: '70', Skjema_id: '500', Skjema_status: 1, Seksjoner: [], Behandling: TUKLET });
        sjekk('lagret sak: behandlingen som den sto',
            (lagretSom?.Behandling || []).map(st => [st.Personer, !!st.Utsending]), [[['god@x.no'], false]]);
        TYPER['70'] = { JSON: { Behandling: [] } };
    }

    // ---------- innsendingen sjekker før den lagrer ----------
    {
        const kilde = fs.readFileSync(path.join(__dirname, '..', 'src', 'functions', 'skjemaer.js'), 'utf8');
        const iSjekk = kilde.indexOf('utsendingSteg.sjekkVedInnsending(skjemaData)');
        const iSkip = kilde.indexOf('skipStegSomIkkeSkalKjore(skjemaData);');
        const iLagre = kilde.indexOf('await forekomstStorage.lagreSkjema(skjemaData, erNytt);');
        sjekk('innsendingen sjekker etter skip-logikken og før lagringen', iSkip > -1 && iSkip < iSjekk && iSjekk < iLagre, true);
    }

    console.log(`\n${ok} OK, ${feil} feil`);
    process.exit(feil ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
