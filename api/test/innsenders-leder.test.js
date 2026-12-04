/**
 * Innsenderens leder som behandler (`InnsendersLeder` på et steg), og
 * «Ikke behandlet» når lederen mangler (besluttet 04.12.2026).
 *
 *   1. lederen fra HR fryses inn i steg.Personer, og grunnen står når den
 *      ikke kan legges til (ekstern, ikke i HR, tomt felt, sin egen leder)
 *   2. et feilet oppslag er IKKE «ingen leder»: saken avsluttes ikke av det
 *   3. «Ikke behandlet»: bare når steget blir AKTIVT uten andre behandlere —
 *      ved innsending, etter en beslutning, og aldri når et vilkår hopper over
 *      steget. Den avsluttede saken har ingen aktive steg, og registeret,
 *      uttrekket og ferdigvarslingen gir «Ikke behandlet»
 *   4. diagnosen, editoren og rekkefølgen i lagringen
 *
 * Kjøres med:  node api/test/innsenders-leder.test.js
 */
const fs = require('fs');
const path = require('path');

let ok = 0, feil = 0;
function sjekk(navn, faktisk, forventet) {
    const a = JSON.stringify(faktisk), b = JSON.stringify(forventet);
    if (a === b) ok++;
    else { feil++; console.log(`FEIL  ${navn}\n      fikk      ${a}\n      forventet ${b}`); }
}

const { leggTilInnsendersLeder, avsluttHvisLederMangler, LEDERE } = require('../src/lib/innsenders-leder');
const { beregnAktiveSteg, skipStegSomIkkeSkalKjore, alleStegFerdig } = require('../src/lib/behandling');
const { sisteBeslutning } = require('../src/lib/datauttrekk');
const { diagnoser } = require('../src/lib/skjematype-diagnose');
const hrFra = require('../src/lib/hr-fra-masterdata');

// HR-radene i formen hr-fra-masterdata.js lagrer (ansattRad).
const HR = {
    'ola@fhs.mil.no': { Epost: 'ola@fhs.mil.no', LinjeLederEpost: 'kari@fhs.mil.no', SikkerhetsLederEpost: '' },
    'kari@fhs.mil.no': { Epost: 'kari@fhs.mil.no', LinjeLederEpost: 'kari@fhs.mil.no' }
};
const oppslag = [];
const hentAnsatt = async (e) => { oppslag.push(e); return HR[e] || null; };
const kaster = async () => { throw new Error('lagringen svarer ikke'); };

const sak = (ekstra = {}, steg = [{ Steg: 1, InnsendersLeder: 'LinjeLeder' }]) => ({
    Skjema_status: 2, Innsender_Epost: 'Ola@fhs.mil.no', Seksjoner: [],
    Behandling: steg.map(s => ({ Personer: [], Roller: [], Team: [], Beslutningsvalg: [{ Nummer: 1, Tekst: 'Godkjent' }], ...s })),
    ...ekstra
});

(async () => {
    // ---------- 1. lederen legges til ----------
    {
        const s = sak();
        const r = await leggTilInnsendersLeder(s, { hentAnsatt });
        sjekk('linjelederen blir behandler', s.Behandling[0].Personer, ['kari@fhs.mil.no']);
        sjekk('resultatet', r, [{ steg: 1, leder: 'LinjeLeder', epost: 'kari@fhs.mil.no', lagtTil: true }]);
        sjekk('innsenderen slås opp i små bokstaver', oppslag.at(-1), 'ola@fhs.mil.no');
        await leggTilInnsendersLeder(s, { hentAnsatt });
        sjekk('ny innsending etter ompuss: ikke to ganger', s.Behandling[0].Personer, ['kari@fhs.mil.no']);
    }
    {
        const s = sak({}, [{ Steg: 1, InnsendersLeder: 'LinjeLeder' }, { Steg: 2, InnsendersLeder: 'LinjeLeder' }, { Steg: 3 }]);
        const før = oppslag.length;
        await leggTilInnsendersLeder(s, { hentAnsatt });
        sjekk('ett oppslag for flere lederssteg', oppslag.length - før, 1);
        sjekk('steg uten flagget røres ikke', s.Behandling[2].Personer, []);
    }
    const grunn = async (ekstra, steg) => {
        const s = sak(ekstra, steg);
        const r = await leggTilInnsendersLeder(s, { hentAnsatt });
        return [r[0]?.grunn, s.Behandling[0].LederMangler, s.Behandling[0].Personer.length];
    };
    sjekk('ikke i HR', await grunn({ Innsender_Epost: 'ukjent@x.no' }),
        ['innsenderen står ikke i HR', 'innsenderen står ikke i HR', 0]);
    sjekk('ekstern', await grunn({ EksternInnsender: true }),
        ['innsenderen er ekstern og står ikke i HR', 'innsenderen er ekstern og står ikke i HR', 0]);
    sjekk('utsending er ekstern', (await grunn({ Utsending_BatchId: 'b1' }))[0], 'innsenderen er ekstern og står ikke i HR');
    sjekk('ingen innsender', (await grunn({ Innsender_Epost: '' }))[0], 'skjemaet har ingen innsender');
    sjekk('tomt lederfelt', (await grunn({}, [{ Steg: 1, InnsendersLeder: 'SikkerhetsLeder' }]))[0], 'innsenderen har ingen SikkerhetsLeder i HR');
    sjekk('sin egen leder', (await grunn({ Innsender_Epost: 'kari@fhs.mil.no' }))[0], 'innsenderen er sin egen LinjeLeder');
    sjekk('ukjent leder i flagget ignoreres', await grunn({}, [{ Steg: 1, InnsendersLeder: 'Sjefen' }]), [undefined, undefined, 0]);
    {
        // Ikke i HR først, så i HR: merket skal bort.
        const s = sak({ Innsender_Epost: 'ukjent@x.no' });
        await leggTilInnsendersLeder(s, { hentAnsatt });
        s.Innsender_Epost = 'ola@fhs.mil.no';
        await leggTilInnsendersLeder(s, { hentAnsatt });
        sjekk('merket fjernes når lederen finnes', s.Behandling[0].LederMangler, undefined);
    }

    // ---------- 2. feilet oppslag ----------
    {
        const s = sak();
        const r = await leggTilInnsendersLeder(s, { hentAnsatt: kaster });
        sjekk('feilet: meldes', [r[0].feilet, r[0].lagtTil], [true, false]);
        sjekk('feilet: steget merkes ikke', s.Behandling[0].LederMangler, undefined);
        sjekk('feilet: saken avsluttes ikke', avsluttHvisLederMangler(s, beregnAktiveSteg), null);
    }

    // ---------- 3. «Ikke behandlet» ----------
    {
        const s = sak({ Innsender_Epost: 'ukjent@x.no' });
        await leggTilInnsendersLeder(s, { hentAnsatt });
        const a = avsluttHvisLederMangler(s, beregnAktiveSteg);
        sjekk('aktivt steg uten leder: avsluttet', [a?.steg, s.Skjema_status, s.IkkeBehandlet?.Grunn], [1, 5, 'innsenderen står ikke i HR']);
        sjekk('ingen aktive steg i en avsluttet sak', beregnAktiveSteg(s), []);
        sjekk('ingen beslutning: registeret viser «Ikke behandlet»', sisteBeslutning(s), null);
        sjekk('to ganger: ingenting nytt', avsluttHvisLederMangler(s, beregnAktiveSteg), null);
    }
    {
        // Sendt tilbake til innsenderen (status 3): saken er hos hen, ikke
        // avsluttet. Lederen slås opp igjen ved neste innsending.
        const s = sak({ Innsender_Epost: 'ukjent@x.no', Skjema_status: 3 });
        await leggTilInnsendersLeder(s, { hentAnsatt });
        sjekk('sendt tilbake: avsluttes ikke', [avsluttHvisLederMangler(s, beregnAktiveSteg), s.Skjema_status], [null, 3]);
    }
    {
        const s = sak({ Innsender_Epost: 'ukjent@x.no' }, [{ Steg: 1, InnsendersLeder: 'LinjeLeder', Roller: ['Personal'] }]);
        await leggTilInnsendersLeder(s, { hentAnsatt });
        sjekk('andre behandlere på steget: saken går videre', [avsluttHvisLederMangler(s, beregnAktiveSteg), s.Skjema_status], [null, 2]);
    }
    {
        // Lederen på steg 2, etter steg 1: saken lever til steg 1 er avgjort.
        const s = sak({ Innsender_Epost: 'ukjent@x.no' }, [
            { Steg: 1, Personer: ['saksbehandler@fhs.mil.no'] },
            { Steg: 2, InnsendersLeder: 'LinjeLeder', AvhengigAv: 1 }
        ]);
        await leggTilInnsendersLeder(s, { hentAnsatt });
        sjekk('lederssteget venter: saken lever', avsluttHvisLederMangler(s, beregnAktiveSteg), null);
        s.Behandling[0].Beslutning = 1;
        skipStegSomIkkeSkalKjore(s);
        sjekk('etter beslutningen på steg 1: avsluttet', avsluttHvisLederMangler(s, beregnAktiveSteg)?.steg, 2);
        sjekk('og utfallet er steg 1 sitt', sisteBeslutning(s)?.tekst, 'Godkjent');
    }
    {
        // Lederen bare ved avslag på steg 1. Godkjent → steget hoppes over.
        const s = sak({ Innsender_Epost: 'ukjent@x.no' }, [
            { Steg: 1, Personer: ['saksbehandler@fhs.mil.no'], Beslutningsvalg: [{ Nummer: 1, Tekst: 'Godkjent' }, { Nummer: 2, Tekst: 'Avslått' }] },
            { Steg: 2, InnsendersLeder: 'LinjeLeder', AvhengigAv: 1, Vilkår: { EllerAv: [{ OgAv: [{ Felt: 'behandling-1', Operator: '=', Verdi: '2' }] }] } }
        ]);
        await leggTilInnsendersLeder(s, { hentAnsatt });
        s.Behandling[0].Beslutning = 1;
        skipStegSomIkkeSkalKjore(s);
        sjekk('steget hoppet over på vilkår', s.Behandling[1].Beslutning, 5);
        sjekk('et overhoppet lederssteg avslutter ikke', avsluttHvisLederMangler(s, beregnAktiveSteg), null);
        sjekk('saken er ferdig på vanlig måte', alleStegFerdig(s), true);
    }
    {
        const { _ferdigKontekst } = require('../src/lib/varsling');
        const s = sak({ Innsender_Epost: 'ukjent@x.no' });
        await leggTilInnsendersLeder(s, { hentAnsatt });
        avsluttHvisLederMangler(s, beregnAktiveSteg);
        sjekk('ferdigvarslingen: $beslutning er «Ikke behandlet»',
            JSON.stringify(_ferdigKontekst(s, {}, '')).includes('Ikke behandlet'), true);
    }

    // ---------- 4. diagnosen, editoren, lagringen ----------
    const def = (steg2 = {}, ekstra = {}) => ({
        Skjematype_id: '71', Seksjoner: [], ...ekstra,
        Behandling: [{ Steg: 1, Personer: [], Roller: [], Team: [], InnsendersLeder: 'LinjeLeder', ...steg2 }]
    });
    const koder = async (d) => (await diagnoser(d, { antallInnehavere: async () => 1 })).funn
        .filter(f => /^steg\.(ingen-behandlere|ukjent-leder|leder-ekstern)$/.test(f.kode))
        .map(f => `${f.kode}:${f.alvor}`);
    sjekk('diagnose: lederen alene er nok', await koder(def()), []);
    sjekk('diagnose: ukjent leder', await koder(def({ InnsendersLeder: 'Sjefen' })), ['steg.ingen-behandlere:feil', 'steg.ukjent-leder:feil']);
    sjekk('diagnose: eksterne + lederen alene', await koder(def({}, { EksternTilgang: true })), ['steg.leder-ekstern:advarsel']);
    sjekk('diagnose: eksterne + andre', await koder(def({ Personer: ['x@fhs.mil.no'] }, { EksternTilgang: true })), []);

    const rot = path.join(__dirname, '..', '..');
    const ed = fs.readFileSync(path.join(rot, 'frontend', 'editor.html'), 'utf8');
    const blokk = ed.slice(ed.indexOf('const INNSENDERS_LEDER_VALG'), ed.indexOf('window.setStegInnsendersLeder'));
    const iEditor = [...blokk.matchAll(/\['([^']*)', '[^']*'\]/g)].map(m => m[1]).filter(Boolean);
    sjekk('editorens ledere er LEDERE', iEditor, LEDERE);
    sjekk('LEDERE er den samme lista som HR-kopien bruker', LEDERE, hrFra.LEDERE);
    sjekk('editoren har nedtrekket', /onchange="setStegInnsendersLeder\(\$\{idx\}, this\.value\)"/.test(ed), true);

    const kilde = fs.readFileSync(path.join(rot, 'api', 'src', 'functions', 'skjemaer.js'), 'utf8');
    const iInnsender = kilde.indexOf('feltperson.leggTilInnsenderSomBehandler(skjemaData)');
    const iLeder = kilde.indexOf('innsendersLeder.leggTilInnsendersLeder(skjemaData)');
    const iSkip = kilde.indexOf('skipStegSomIkkeSkalKjore(skjemaData)');
    const iAvslutt = kilde.indexOf('innsendersLeder.avsluttHvisLederMangler(skjemaData');
    const iKrypter = kilde.indexOf('if (skjemaData.Skjema_status === 5) {');
    sjekk('lagringen: lederen etter innsenderen, før skip-logikken', iLeder > iInnsender && iLeder < iSkip, true);
    sjekk('lagringen: avslutningen etter skip-logikken, før krypteringen', iAvslutt > iSkip && iAvslutt < iKrypter, true);
    sjekk('beslutningen sjekker også', /avsluttHvisLederMangler\(skjema, beregnAktiveSteg\)/.test(kilde), true);

    const ev = fs.readFileSync(path.join(rot, 'frontend', 'evaluering.html'), 'utf8');
    sjekk('evaluering: ingen aktive steg i en avsluttet sak',
        /function beregnAktive\(\) \{\s*(\/\/[^\n]*\n\s*)*if \(Number\(skjema\.Skjema_status\) === 5\) return \[\];/.test(ev), true);

    console.log(`\n${ok} OK, ${feil} feil`);
    process.exit(feil ? 1 : 0);
})().catch(e => { console.log('TESTEN KRASJET:', e.stack); process.exit(1); });
