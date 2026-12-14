/**
 * Datakilden Land (14.12.2026, docs/VURDERING-LAND.md).
 *
 * SSBs landkoder → tabellen `Land` → nedtrekket. Det som kan gå galt, og som
 * ingen ville sett:
 *
 *   **Et halvt svar erstatter en hel liste.** Da mangler nedtrekket land, uten
 *   at noe sier fra. Jobben skal stoppe i stedet.
 *
 *   **To land med samme navn.** Svaret lagrer bare navnet, så de kunne ikke
 *   skilles fra hverandre.
 *
 *   **SSB-koden «97»** («ikke spesifisert») havner i lista som om den var et
 *   land.
 *
 *   **Den gamle lista slettes før den nye er skrevet.** Feiler jobben midt i,
 *   står nedtrekket tomt.
 *
 * SSB-radene under har den formen KLASS faktisk svarer med (lest 14.12.2026:
 * `code`, `parentCode`, `level`, `name`, `shortName`, `presentationName`,
 * `validFrom`, `validTo`, `notes`), ikke en form funnet opp i testen.
 *
 * Kjøres med:  node api/test/land.test.js
 */
let ok = 0, feil = 0;
function sjekk(navn, faktisk, forventet) {
    const a = JSON.stringify(faktisk), b = JSON.stringify(forventet);
    if (a === b) ok++;
    else { feil++; console.log(`FEIL  ${navn}\n      fikk      ${a}\n      forventet ${b}`); }
}
async function kaster(fn) {
    try { await fn(); return null; } catch (e) { return e.message; }
}

const ssbLand = require('../src/lib/ssb-land');

const rad = (code, name) => ({
    code, parentCode: null, level: '1', name, shortName: '', presentationName: '',
    validFrom: null, validTo: null, notes: ''
});
// 210 oppdiktede land (AA…), og noen ekte for sorteringen.
const fyll = [];
for (let i = 0; fyll.length < 210; i++) {
    const kode = String.fromCharCode(65 + Math.floor(i / 26)) + String.fromCharCode(65 + (i % 26));
    if (['NO', 'SE', 'AX', 'AT', 'CD', 'CG'].includes(kode)) continue;
    fyll.push(rad(kode, `Land ${kode}`));
}
const ekte = [rad('NO', 'Norge'), rad('SE', 'Sverige'), rad('AX', 'Åland'), rad('AT', 'Østerrike'),
    rad('CD', 'Kongo'), rad('CG', 'Kongo - Brazzaville'), rad('97', 'Land og territorier som ikke er spesifisert')];
const svar = { codes: [...ekte, ...fyll] };

// ---------- tolkningen ----------
(async () => {
    const land = ssbLand.tolkSsbSvar(svar);
    sjekk('97 er ikke et land', land.some(l => l.Kode === '97'), false);
    sjekk('alle alfa-2-kodene er med', land.length, 216);
    sjekk('formen er { Kode, Navn }', land.find(l => l.Kode === 'NO'), { Kode: 'NO', Navn: 'Norge' });
    sjekk('Østerrike og Åland sorteres sist, i den rekkefølgen (Æ Ø Å)',
        land.slice(-2).map(l => l.Navn), ['Østerrike', 'Åland']);
    sjekk('Kongo og Kongo - Brazzaville er to land', land.filter(l => l.Navn.startsWith('Kongo')).length, 2);

    sjekk('for få land stopper',
        /færre enn 200/.test(await kaster(() => ssbLand.tolkSsbSvar({ codes: ekte }))), true);
    sjekk('akkurat grensen godtas',
        ssbLand.tolkSsbSvar({ codes: fyll.slice(0, ssbLand.MIN_ANTALL) }).length, ssbLand.MIN_ANTALL);
    sjekk('ett under grensen stopper',
        (await kaster(() => ssbLand.tolkSsbSvar({ codes: fyll.slice(0, ssbLand.MIN_ANTALL - 1) }))) !== null, true);
    sjekk('samme navn to ganger stopper',
        /To land heter «Norge»/.test(await kaster(() =>
            ssbLand.tolkSsbSvar({ codes: [...svar.codes, rad('NX', 'Norge')] }))), true);
    sjekk('et svar uten codes stopper',
        /mangler «codes»/.test(await kaster(() => ssbLand.tolkSsbSvar({ feil: 'x' }))), true);

    // ---------- hentingen ----------
    let url = null;
    const fetchFn = async (u) => { url = u; return { ok: true, json: async () => svar }; };
    const hentet = await ssbLand.hentLand({ fetchFn, dato: '2026-12-14' });
    sjekk('henter alfa-2-lista (100) som gjelder i dag, på bokmål', url,
        'https://data.ssb.no/api/klass/v1/classifications/100/codesAt.json?date=2026-12-14&language=nb');
    sjekk('og tolker den', hentet.length, 216);
    sjekk('HTTP-feil stopper',
        /HTTP 503/.test(await kaster(() => ssbLand.hentLand({ fetchFn: async () => ({ ok: false, status: 503 }) }))), true);

    // ---------- lagringen: ny liste først, så sletting ----------
    const storage = require('../src/lib/storage');
    const landStorage = require('../src/lib/land-storage');
    const logg = [];
    const tabell = new Map([['XX', { rowKey: 'XX', Navn: 'Utgått', G: 'gammel' }],
        ['NO', { rowKey: 'NO', Navn: 'Norge', G: 'gammel' }]]);
    const falsk = {
        async submitTransaction(ops) {
            for (const [op, e] of ops) {
                logg.push(op);
                if (op === 'upsert') tabell.set(e.rowKey, { rowKey: e.rowKey, Navn: e.Navn, G: e.G });
                else tabell.delete(e.rowKey);
            }
        },
        async *listEntities() { for (const r of [...tabell.values()]) yield r; }
    };
    const orig = { sikreTabell: storage.sikreTabell, odata: storage.odata };
    storage.sikreTabell = async () => falsk;
    storage.odata = (s, ...v) => s.raw.join('?') + v.join(',');
    try {
        const res = await landStorage.erstattAlt([{ Kode: 'NO', Navn: 'Norge' }, { Kode: 'SE', Navn: 'Sverige' }], 'ny');
        sjekk('skrev to, slettet én', res, { skrevet: 2, slettet: 1 });
        sjekk('utgått land er borte', tabell.has('XX'), false);
        sjekk('skriver før den sletter', logg.indexOf('delete') > logg.lastIndexOf('upsert'), true);
        sjekk('hentAlle gir { Kode, Navn }', (await landStorage.hentAlle()).sort((a, b) => a.Kode.localeCompare(b.Kode)),
            [{ Kode: 'NO', Navn: 'Norge' }, { Kode: 'SE', Navn: 'Sverige' }]);
    } finally {
        Object.assign(storage, orig);
        landStorage.tomCache();
    }

    // ---------- jobben ----------
    const { kjorLandOppdatering } = require('../src/lib/land-jobb');
    let skrevet = null;
    const okRes = await kjorLandOppdatering({
        kilde: 'test', hent: async () => [{ Kode: 'NO', Navn: 'Norge' }],
        skriv: async (land, g) => { skrevet = { land, g }; return { skrevet: land.length, slettet: 0 }; }
    });
    sjekk('jobben skriver det den hentet', [okRes.status, skrevet?.land.length], ['ok', 1]);
    sjekk('med jobbens starttid som generasjon', /^\d{4}-\d\d-\d\dT/.test(skrevet?.g || ''), true);

    skrevet = null;
    const feilRes = await kjorLandOppdatering({
        kilde: 'test', hent: async () => { throw new Error('SSB svarte med 3 land, færre enn 200.'); },
        skriv: async () => { skrevet = true; return { skrevet: 0, slettet: 0 }; }
    });
    sjekk('en feil i hentingen skriver ingenting', skrevet, null);
    sjekk('og jobben sier hvorfor', [feilRes.status, /færre enn 200/.test(feilRes.melding)], ['feil', true]);

    // ---------- oppslaget ----------
    const oppslag = require('../src/lib/oppslag');
    const origHent = landStorage.hentAlle;
    landStorage.hentAlle = async () => [{ Kode: 'AT', Navn: 'Østerrike' }, { Kode: 'NO', Navn: 'Norge' }, { Kode: 'AX', Navn: 'Åland' }, { Kode: 'AF', Navn: 'Afghanistan' }];
    try {
        const valg = await oppslag.hentDropdownVerdier('Land');
        sjekk('Verdi er navnet (svaret lagrer landnavnet)', valg[0], { Tekst: 'Afghanistan', Verdi: 'Afghanistan', Kode: 'AF' });
        sjekk('sortert norsk', valg.map(v => v.Tekst), ['Afghanistan', 'Norge', 'Østerrike', 'Åland']);
    } finally {
        landStorage.hentAlle = origHent;
    }

    // Lista er offentlig: åpne skjemaer og utsendingslenker skal få den.
    const { kreverInnlogging } = require('../src/lib/faste-data');
    sjekk('Land krever ikke innlogging', kreverInnlogging('Land'), false);

    console.log(`\n${ok} OK, ${feil} feil`);
    process.exit(feil ? 1 : 0);
})().catch(e => { console.log('FEIL  ' + e.stack); process.exit(1); });
