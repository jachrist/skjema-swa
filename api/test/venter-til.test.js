/**
 * `VenterTil` på et behandlingssteg — steget venter til et vilkår blir sant.
 *
 * Ønsket 14.12.2026: «sette betingelse for at et behandlingssteg kan utføres
 * basert på dato — dagens dato sammenliknet med et felt i skjemaet (pluss /
 * minus et antall dager)». Vilkårsmotoren og editoren er de samme som for
 * valideringen. Det nye er at steget VENTER: `Vilkår` hopper over steget
 * for godt når det er usant, `VenterTil` lar det stå.
 *
 * Testene passer på:
 *
 *   1. regelen: venter før datoen, aktivt fra datoen, aldri hoppet over, og
 *      ingen AktivFra (ingen frist) mens det venter
 *   2. «i dag» er norsk dato, ikke UTC
 *   3. jobben: åpner og varsler steget den morgenen datoen nås — også når
 *      saken er lagret kompakt — og setter AktivFra på en fersk kopi; ingen
 *      dobbeltvarsel; feilet varsel prøves igjen
 *   4. beslutningsruten: et steg som har åpnet seg uten varsel, varsles når
 *      et annet steg avgjøres
 *   5. tvillingen i evaluering.html svarer som backend
 *
 * Kjøres med:  node api/test/venter-til.test.js
 */
const fs = require('fs');
const path = require('path');
const Module = require('module');
const { pathToFileURL } = require('url');

let ok = 0, feil = 0;
function sjekk(navn, faktisk, forventet) {
    const a = JSON.stringify(faktisk), b = JSON.stringify(forventet);
    if (a === b) ok++;
    else { feil++; console.log(`FEIL  ${navn}\n      fikk      ${a}\n      forventet ${b}`); }
}

const behandling = require('../src/lib/behandling');
const { komprimerSkjema } = require('../src/lib/skjema-kompakt');

const FELT_ID = '22222222-2222-2222-2222-222222222222';
// «Kan utføres fra 7 dager før startdato»: startdato <= i dag + 7.
const FRA_7_DAGER_FOR = { EllerAv: [{ OgAv: [{ Felt: FELT_ID, Operator: '<=', Verdi: { Felt: '@idag', PlussDager: 7 } }] }] };
const DEF = {
    Seksjoner: [{ Nummer: 1, Felter: [{ Id: FELT_ID, Nummer: '01', Type: 'Dato', Tekst: { Verdi: 'Startdato' }, Svar: [] }] }],
    Behandling: [
        { Steg: 1, Stegnavn: 'Godkjenning', Personer: ['a@x.no'] },
        { Steg: 2, Stegnavn: 'Oppstart', Personer: ['b@x.no'], VenterTil: FRA_7_DAGER_FOR }
    ]
};
const lagSak = ({ startdato = '2027-01-10', beslutning1 = 1, ekstra2 = {}, id = '1' } = {}) => ({
    Skjema_id: id, Skjematype_id: '80', Skjema_status: 2, Innsender_Epost: 'inn@x.no',
    Seksjoner: [{ Nummer: 1, Felter: [{ Id: FELT_ID, Nummer: '01', Type: 'Dato', Svar: [startdato] }] }],
    Behandling: [
        { Steg: 1, Stegnavn: 'Godkjenning', Personer: ['a@x.no'], Beslutning: beslutning1, AktivFra: '2026-12-01T08:00:00.000Z' },
        { Steg: 2, Stegnavn: 'Oppstart', Personer: ['b@x.no'], Beslutning: 0, VenterTil: FRA_7_DAGER_FOR, ...ekstra2 }
    ]
});
const aktive = (sak, idag) => behandling.beregnAktiveSteg(sak, { idag }).map(s => s.Steg);

(async () => {
    // ---------- 1. regelen ----------
    {
        sjekk('dagen før: venter', aktive(lagSak(), '2027-01-02'), []);
        sjekk('7 dager før startdato: aktivt', aktive(lagSak(), '2027-01-03'), [2]);
        sjekk('etter startdato: fortsatt aktivt', aktive(lagSak(), '2027-02-01'), [2]);
        sjekk('stegVenter dagen før', behandling.stegVenter(lagSak().Behandling[1], lagSak(), { idag: '2027-01-02' }), true);
        sjekk('stegVenter uten VenterTil', behandling.stegVenter(lagSak().Behandling[0], lagSak(), { idag: '2027-01-02' }), false);
        sjekk('tomt datofelt: venter', aktive(lagSak({ startdato: '' }), '2027-01-03'), []);

        // Avhengigheten gjelder fortsatt: steg 1 ikke avgjort, steg 2 venter på det.
        const med = lagSak({ beslutning1: 0, ekstra2: { AvhengigAv: 1 } });
        sjekk('avhengighet og dato: venter på begge', aktive(med, '2027-01-05'), [1]);

        // Aldri hoppet over — det er forskjellen på VenterTil og Vilkår.
        const s = lagSak();
        behandling.skipStegSomIkkeSkalKjore(s);
        sjekk('VenterTil hopper ikke over', Number(s.Behandling[1].Beslutning || 0), 0);
        sjekk('og saken er ikke ferdig', behandling.alleStegFerdig(s), false);
        const v = lagSak({ ekstra2: { VenterTil: undefined, Vilkår: FRA_7_DAGER_FOR } });
        delete v.Behandling[1].VenterTil;
        behandling.skipStegSomIkkeSkalKjore(v);
        sjekk('samme vilkår som Vilkår: hoppes over', v.Behandling[1].Beslutning, 5);

        // Ingen AktivFra mens det venter — fristen starter når det åpner.
        // stempleAktiveSteg leser klokka (ingen ctx), så datoen i saken
        // settes langt fram i tid.
        const fram = lagSak({ startdato: '2099-01-01' });
        behandling.stempleAktiveSteg(fram);
        sjekk('ingen AktivFra mens steget venter', fram.Behandling[1].AktivFra, undefined);

        sjekk('aapnetUtenVarsel: VenterTil uten AktivFra', behandling.aapnetUtenVarsel(lagSak().Behandling[1]), true);
        sjekk('aapnetUtenVarsel: med AktivFra', behandling.aapnetUtenVarsel(lagSak({ ekstra2: { AktivFra: 'x' } }).Behandling[1]), false);
        sjekk('aapnetUtenVarsel: vanlig steg uten AktivFra', behandling.aapnetUtenVarsel({ Steg: 1 }), false);
    }

    // ---------- 2. norsk dato ----------
    {
        sjekk('23:30 UTC i desember er neste dag i Norge', behandling.idagOslo(Date.parse('2026-12-13T23:30:00Z')), '2026-12-14');
        sjekk('22:30 UTC om sommeren er neste dag i Norge', behandling.idagOslo(Date.parse('2026-06-13T22:30:00Z')), '2026-06-14');
        sjekk('21:30 UTC om sommeren er samme dag', behandling.idagOslo(Date.parse('2026-06-13T21:30:00Z')), '2026-06-13');
    }

    // ---------- 3. jobben ----------
    {
        const { gjennomgaa } = require('../src/lib/behandlingsfrist-jobb');
        const lagre = () => ({
            '80/1': komprimerSkjema(lagSak({ id: '1' })),                                     // åpner i dag
            '80/2': komprimerSkjema(lagSak({ id: '2', startdato: '2027-03-01' })),            // venter fortsatt
            '80/3': komprimerSkjema(lagSak({ id: '3', ekstra2: { AktivFra: '2027-01-01T06:15:00.000Z' } })), // varslet fra før
            '80/4': komprimerSkjema(lagSak({ id: '4', ekstra2: { Flyt_url: 'https://flyt.example/x' } })),   // flyt
            '80/5': komprimerSkjema(lagSak({ id: '5', ekstra2: { Personer: [], LederMangler: 'innsenderen står ikke i HR' } }))
        });
        const kjor = async ({ naa, lager, varselSvar = { status: 'sendt' }, ferskEndring = () => {} }) => {
            const varslet = [], flyt = [], skrevet = [];
            const deps = {
                skjematyper: { hentAlleSkjematyper: async () => [{ id: '80', JSON: DEF }, { id: '81', JSON: { Behandling: [{ Steg: 1 }] } }] },
                saker: {
                    hentAlleSkjemaerForType: async (id) => Object.entries(lager).filter(([k]) => k.startsWith(id + '/')).map(([, v]) => JSON.parse(JSON.stringify(v))),
                    hentLagretSkjema: async (sid, tid) => {
                        const kopi = JSON.parse(JSON.stringify(lager[`${tid}/${sid}`]));
                        ferskEndring(kopi);
                        return kopi;
                    },
                    erstattJson: async (tid, sid, data) => { skrevet.push(`${tid}/${sid}`); lager[`${tid}/${sid}`] = data; }
                },
                varsling: { sendVarslingAktiveSteg: async (sak, def, steg) => {
                    // Varselet trenger svarene (plassholdere): saken skal være ekspandert.
                    varslet.push([sak.Skjema_id, steg.map(s => s.Steg), sak.Seksjoner?.[0]?.Felter?.[0]?.Svar?.[0]]);
                    return steg.map(() => varselSvar);
                } },
                eksternFlyt: { kallEksternFlyt: async (url, sak, steg) => { flyt.push([sak.Skjema_id, steg.Steg, url]); return { status: 'ok' }; } },
                avgjor: async () => ({ status: 200 })
            };
            const res = await gjennomgaa({ naa, deps });
            return { res, varslet, flyt, skrevet };
        };

        const lager = lagre();
        // 06:15 UTC 3. januar 2027 — 7 dager før startdato 10. januar.
        const NAA = Date.parse('2027-01-03T06:15:00Z');
        const r = await kjor({ naa: NAA, lager });
        sjekk('varslet sak 1, steg 2, med svarene på plass', r.varslet, [['1', [2], '2027-01-10']]);
        sjekk('flyt-steget kalte flyten, ikke e-post', r.flyt, [['4', 2, 'https://flyt.example/x']]);
        sjekk('AktivFra skrevet på 1 og 4', r.skrevet, ['80/1', '80/4']);
        sjekk('AktivFra er jobbens tidspunkt', lager['80/1'].Behandling[1].AktivFra, new Date(NAA).toISOString());
        sjekk('saken er fortsatt kompakt', Array.isArray(lager['80/1'].Svar) && !lager['80/1'].Seksjoner, true);
        sjekk('sak 2 venter fortsatt', lager['80/2'].Behandling[1].AktivFra, undefined);
        sjekk('åpnet: 1 og 4', r.res.aapnet.map(a => a.sak), ['80/1', '80/4']);
        sjekk('leder mangler: rapportert, ikke varslet', r.res.feil.map(f => [f.sak, /mangler leder/.test(f.melding)]), [['80/5', true]]);
        sjekk('typen uten frist og VenterTil telles ikke', r.res.sjekket, 5);

        const igjen = await kjor({ naa: NAA + 24 * 3600 * 1000, lager });
        sjekk('neste morgen: ingen dobbeltvarsel', [igjen.varslet, igjen.flyt], [[], []]);

        // En behandler rakk å utføre steget mens varselet gikk: AktivFra
        // skal ikke skrives over beslutningen.
        const rakk = lagre();
        const rk = await kjor({ naa: NAA, lager: rakk, ferskEndring: (k) => { if (k.Skjema_id === '1') k.Behandling[1].Beslutning = 1; } });
        sjekk('avgjort i mellomtiden: ingen skriving på sak 1', rk.skrevet, ['80/4']);
        sjekk('og ingen AktivFra på et ferdig steg', rakk['80/1'].Behandling[1].AktivFra, undefined);

        const feilLager = lagre();
        const f = await kjor({ naa: NAA, lager: feilLager, varselSvar: { status: 'feil', melding: 'SMTP nede' } });
        sjekk('feilet varsel: rapportert', f.res.feil.some(x => x.sak === '80/1' && /SMTP nede/.test(x.melding)), true);
        sjekk('feilet varsel: ingen AktivFra, prøves igjen', feilLager['80/1'].Behandling[1].AktivFra, undefined);
    }

    // ---------- 4. beslutningsruten ----------
    {
        const ekteLoad = Module._load;
        Module._load = function (fil, ...r) {
            if (fil === '@azure/functions') return { app: { http() {}, timer() {} } };
            return ekteLoad.call(this, fil, ...r);
        };
        let ruten;
        try { ({ lagreBeslutning: ruten } = require('../src/functions/skjemaer')); }
        finally { Module._load = ekteLoad; }

        const forekomst = require('../src/lib/skjema-forekomst-storage');
        const skjemaStorage = require('../src/lib/skjema-storage');
        const hendelser = require('../src/lib/hendelser-storage');
        const varsling = require('../src/lib/varsling');
        let lagret = null;
        const varsletSteg = [];
        // Tre steg: 1 avgjøres nå, 2 har åpnet seg av datoen uten varsel,
        // 3 er et vanlig steg som har vært aktivt (og varslet) hele tiden.
        const sak = lagSak({ beslutning1: 0, startdato: '2000-01-01' });
        sak.Behandling[0].Beslutningsvalg = [{ Nummer: 1, Tekst: 'Ja' }];
        sak.Behandling.push({ Steg: 3, Stegnavn: 'Arkiv', Personer: ['c@x.no'], Beslutning: 0, AktivFra: '2026-12-01T08:00:00.000Z' });
        forekomst.hentSkjema = async () => JSON.parse(JSON.stringify(sak));
        forekomst.lagreSkjema = async (s) => { lagret = s; };
        skjemaStorage.hentSkjematype = async () => ({ JSON: DEF });
        hendelser.logg = async () => {};
        for (const fn of ['sendBeslutningVarsling', 'sendFerdigVarsling']) varsling[fn] = async () => ({ status: 'ok' });
        varsling.sendVarslingAktiveSteg = async (s, st, steg) => { varsletSteg.push(...steg.map(x => x.Steg)); return []; };
        varsling.loggVarslingsutfall = async () => [];

        const principal = Buffer.from(JSON.stringify({ userDetails: 'a@x.no', userRoles: ['authenticated'] })).toString('base64');
        const svar = await ruten({
            params: { skjematypeId: '80', skjemaId: '1' },
            headers: { get: (n) => (n.toLowerCase() === 'x-ms-client-principal' ? principal : null) },
            json: async () => ({ steg: 1, beslutning: 1 })
        }, { log: () => {} });
        sjekk('beslutningen gikk gjennom', svar.status ?? 200, 200);
        sjekk('det åpnede steget varsles, det gamle ikke', varsletSteg, [2]);
        sjekk('og får AktivFra', typeof lagret?.Behandling[1].AktivFra, 'string');
    }

    // ---------- 5. tvillingen i evaluering.html ----------
    {
        const html = fs.readFileSync(path.join(__dirname, '..', '..', 'frontend', 'evaluering.html'), 'utf8');
        const klipp = (navn) => {
            const i = html.indexOf(`function ${navn}(`);
            const slutt = html.indexOf('\n        }', i);
            if (i < 0 || slutt < 0) throw new Error(`Fant ikke ${navn} i evaluering.html`);
            return html.slice(i, slutt + 10);
        };
        const { evaluerVilkar } = await import(pathToFileURL(path.join(__dirname, '..', '..', 'frontend', 'js', 'vilkar.js')).href);
        const frontend = (skjema, idag) => new Function('skjema', 'evaluerVilkar',
            `${klipp('beregnAktive')}\n${klipp('venterPaaDato')}\nreturn beregnAktive().map(s => s.Steg);`
        )(skjema, (v, s, b) => evaluerVilkar(v, s, b, { idag }));

        const tilfeller = [
            ['venter', lagSak(), '2027-01-02'],
            ['åpnet', lagSak(), '2027-01-03'],
            ['tomt felt', lagSak({ startdato: '' }), '2027-01-03'],
            ['avhengighet', lagSak({ beslutning1: 0, ekstra2: { AvhengigAv: 1 } }), '2027-01-05'],
            ['ferdig sak', { ...lagSak(), Skjema_status: 5 }, '2027-01-05']
        ];
        for (const [navn, skjema, idag] of tilfeller) {
            sjekk(`tvilling: ${navn}`, frontend(JSON.parse(JSON.stringify(skjema)), idag), aktive(skjema, idag));
        }
        sjekk('tvilling: «Venter på dato» i statusen', /venterPaaDato\(steg\)\) return \{ tekst: 'Venter på dato'/.test(html), true);
    }

    console.log(`\n${ok} OK, ${feil} feil`);
    process.exit(feil ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
