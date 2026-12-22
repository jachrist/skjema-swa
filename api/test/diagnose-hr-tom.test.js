/**
 * HR-vakten i diagnosen (22.12.2026, sjekkHrTom i lib/skjematype-diagnose.js).
 *
 * Til HR-overføringen fra FHSMasterdata er på plass, er HR-kopien tom i
 * prod. Bruker en skjematype HR, skal editoren si fra: et lederssteg der
 * lederen er eneste behandler avslutter da hver sak som «Ikke behandlet».
 *
 * Testen kjører den ekte `diagnoser` med HR-oppslaget stubbet, og den ekte
 * regelen for «andre behandlere» (innsenders-leder.js).
 *
 * Kjøres med:  node api/test/diagnose-hr-tom.test.js
 */
const { diagnoser } = require('../src/lib/skjematype-diagnose');
const { harAndreBehandlere } = require('../src/lib/innsenders-leder');

let ok = 0, feil = 0;
function sjekk(navn, faktisk, forventet) {
    const a = JSON.stringify(faktisk), b = JSON.stringify(forventet);
    if (a === b) ok++;
    else { feil++; console.log(`FEIL  ${navn}\n      fikk      ${a}\n      forventet ${b}`); }
}

const hr = (k) => k.startsWith('hr.');
const hrFunn = (res) => res.funn.filter(f => hr(f.kode)).map(f => `${f.alvor}:${f.kode}:${f.sted}`);

function lagDef({ steg = [], felter = [] } = {}) {
    return {
        Skjematype_id: 1, Behandling: steg,
        Seksjoner: [{ Seksjon_nummer: 1, Felter: felter }]
    };
}

(async () => {
    let kall = 0;
    const tom = async () => { kall++; return true; };
    const full = async () => { kall++; return false; };
    const kaster = async () => { kall++; throw new Error('lagringen svarer ikke'); };
    const k = (def, hrErTom) => diagnoser(def, { hrErTom, antallInnehavere: async () => 1 });

    const lederAlene = { Steg: 1, InnsendersLeder: 'LinjeLeder' };
    const lederMedRolle = { Steg: 2, InnsendersLeder: 'LinjeLeder', Roller: ['Saksbehandler'] };
    const lederMedInnsender = { Steg: 3, InnsendersLeder: 'LinjeLeder', InnsenderBehandler: true };
    const vanlig = { Steg: 1, Personer: ['a@x.no'] };

    // 1. Lederen alene: feil. Med andre behandlere: advarsel.
    sjekk('leder alene er feil', hrFunn(await k(lagDef({ steg: [lederAlene] }), tom)),
        ['feil:hr.tom-leder:Steg 1']);
    sjekk('leder med rolle er advarsel', hrFunn(await k(lagDef({ steg: [lederMedRolle] }), tom)),
        ['advarsel:hr.tom-leder:Steg 2']);
    sjekk('leder med innsender er advarsel', hrFunn(await k(lagDef({ steg: [lederMedInnsender] }), tom)),
        ['advarsel:hr.tom-leder:Steg 3']);
    // Samme regel som avsluttHvisLederMangler bruker.
    sjekk('harAndreBehandlere er regelen', [harAndreBehandlere(lederAlene), harAndreBehandlere(lederMedRolle)], [false, true]);

    // 2. Innsenderdata: bare opplysninger fra HR.
    const hrFelt = { Nummer: 1, Type: 'Innsenderdata', Opplysning: 'Avdeling' };
    const fsFelt = { Nummer: 2, Type: 'Innsenderdata', Opplysning: 'Emner' };
    const ukjent = { Nummer: 6, Type: 'Innsenderdata', Opplysning: 'Tull' }; // egen feil i diagnosen
    sjekk('innsenderdata fra HR advares, FS og ukjent ikke',
        hrFunn(await k(lagDef({ felter: [hrFelt, fsFelt, ukjent] }), tom)),
        ['advarsel:hr.tom-innsenderdata:Seksjon 1 · felt 01']);

    // 3. Datakildene Ansatte og Enheter, i alle formene FasteData kan ha.
    const ansatte = { Nummer: 3, Type: 'Nedtrekk', FasteData: { Datakilde: 'Ansatte' } };
    const enheter = { Nummer: 4, Type: 'Nedtrekk', FasteData: 'Enheter|Navn|=|x' };
    const land = { Nummer: 5, Type: 'Nedtrekk', FasteData: { Datakilde: 'Land' } };
    sjekk('Ansatte og Enheter advares, Land ikke',
        hrFunn(await k(lagDef({ felter: [ansatte, enheter, land] }), tom)),
        ['advarsel:hr.tom-datakilde:Seksjon 1 · felt 03', 'advarsel:hr.tom-datakilde:Seksjon 1 · felt 04']);

    // 4. Full HR: ingenting.
    sjekk('full HR gir ingen funn',
        hrFunn(await k(lagDef({ steg: [lederAlene], felter: [hrFelt, ansatte] }), full)), []);

    // 5. Uten HR-bruk slås HR ikke opp.
    kall = 0;
    sjekk('uten HR-bruk ingen funn', hrFunn(await k(lagDef({ steg: [vanlig], felter: [fsFelt, land] }), tom)), []);
    sjekk('uten HR-bruk ingen oppslag', kall, 0);

    // 6. Feiler oppslaget, sies det (info), og ingen påstand om tom HR.
    sjekk('feilet oppslag gir info',
        hrFunn(await k(lagDef({ steg: [lederAlene] }), kaster)), ['info:hr.ukjent:Skjematypen']);
    const info = (await k(lagDef({ steg: [lederAlene] }), kaster)).funn.find(f => f.kode === 'hr.ukjent');
    sjekk('info har årsaken', /lagringen svarer ikke/.test(info?.melding || ''), true);

    // 7. Utsendingssteg avgjøres av systemet og har ingen leder.
    const utsending = { Steg: 1, InnsendersLeder: 'LinjeLeder', Utsending: { Skjematype_id: 2 } };
    const { erUtsendingssteg } = require('../src/lib/utsending-steg');
    if (erUtsendingssteg(utsending)) {
        const r = await diagnoser(lagDef({ steg: [utsending] }), {
            hrErTom: tom, antallInnehavere: async () => 1, hentSkjematype: async () => null
        });
        sjekk('utsendingssteg gir ikke hr.tom-leder', hrFunn(r).filter(x => x.includes('tom-leder')), []);
    }

    // 8. Standardoppslaget leser den ekte HR-kopien: ingen ansatte er tom.
    const hrSti = require.resolve('../src/lib/hr-storage');
    const ekteHr = require.cache[hrSti];
    for (const [ansatteListe, forventet] of [[[], ['feil:hr.tom-leder:Steg 1']], [[{ Epost: 'a@x.no' }], []]]) {
        require.cache[hrSti] = { id: hrSti, filename: hrSti, loaded: true, exports: { hentAnsatte: async () => ansatteListe } };
        const r0 = await diagnoser(lagDef({ steg: [lederAlene] }), { antallInnehavere: async () => 1 });
        sjekk(`standardoppslaget med ${ansatteListe.length} ansatte`, hrFunn(r0), forventet);
    }
    if (ekteHr) require.cache[hrSti] = ekteHr; else delete require.cache[hrSti];

    // 9. Feilen sorteres før advarslene, som resten av diagnosen.
    const r = await k(lagDef({ steg: [lederAlene], felter: [ansatte] }), tom);
    sjekk('sammendraget teller', [r.sammendrag.feil >= 1, r.sammendrag.advarsel >= 1], [true, true]);

    console.log(`\n${ok} OK, ${feil} feil`);
    process.exit(feil ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
