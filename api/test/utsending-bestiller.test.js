/**
 * Bestilleren av en masseutsending ser og styrer sin egen batch (16.12.2026).
 *
 * Det som testes:
 *
 *   **Tilgangen** (lib/utsending-bestiller.js). Admin ser alt. Ellers bare
 *   innsenderen av saken som står i radenes `OpprettetAv = steg:<type>/<sak>/<steg>`
 *   — ikke batch-id-en, som kan velges fritt ved `POST /api/utsending`. En
 *   batch med flere kilder er ingens. Avslag er 404, likt med «finnes ikke».
 *
 *   **Hva bestilleren ser.** Om mottakeren har svart, ikke svar-id-en.
 *
 *   **Lagringen.** `listPurrbareIBatch` (manuell purring) og `fremskynd`
 *   («Send nå») mot en falsk tabell, og at en manuell purring før purredatoen
 *   ikke spiser den planlagte.
 *
 *   **Rutene.** Alle tre går gjennom `bestiller.batchTilgang`, uten batch
 *   kreves admin, og purring med batch er manuell.
 *
 * Kjøres med:  node api/test/utsending-bestiller.test.js
 */
const fs = require('fs');
const path = require('path');
const Module = require('module');
const { utenKommentarer } = require('../../scripts/test-kilde.js');

let ok = 0, feil = 0;
function sjekk(navn, faktisk, forventet) {
    const a = JSON.stringify(faktisk), b = JSON.stringify(forventet);
    if (a === b) ok++;
    else { feil++; console.log(`FEIL  ${navn}\n      fikk      ${a}\n      forventet ${b}`); }
}

// ---------- falsk tabell under utsending-storage ----------
const lager = [];
const ekteLoad = Module._load;
Module._load = function (f, forelder, ...r) {
    if (f === './storage' && /utsending-storage\.js$/.test(forelder?.filename || '')) {
        const t = {
            // `odata` under gir partisjonsnøkkelen tilbake; uten filter: alt.
            listEntities: async function* (o) {
                const pk = o?.queryOptions?.filter;
                for (const e of lager) if (!pk || e.partitionKey === pk) yield { ...e };
            },
            updateEntity: async (e) => {
                const rad = lager.find(x => x.partitionKey === e.partitionKey && x.rowKey === e.rowKey);
                if (!rad) { const x = new Error('404'); x.statusCode = 404; throw x; }
                Object.assign(rad, e);
            },
            upsertEntity: async () => {}
        };
        return { tabellKlient: () => t, sikreTabell: async () => t, odata: (_s, ...v) => v[0] };
    }
    return ekteLoad.call(this, f, forelder, ...r);
};
let us;
try { us = require('../src/lib/utsending-storage'); } finally { Module._load = ekteLoad; }

const forekomst = require('../src/lib/skjema-forekomst-storage');
const auth = require('../src/lib/auth');
const bestiller = require('../src/lib/utsending-bestiller');

const SAKER = { '70/412': { Innsender_Epost: 'Bestiller@FHS.no' } };
forekomst.hentSkjema = async (id, type) => SAKER[`${type}/${id}`] || null;

const req = (upn, roller = []) => ({ upn, roller, headers: { get: () => null } });
auth.hentInnloggetUpn = (r) => r.upn;
auth.erAdmin = (r) => r.roller.includes('admin');

const DAG = 86400000;
const iso = (ms) => new Date(ms).toISOString();
const nå = Date.now();
const rad = (pk, rk, ekstra = {}) => ({
    partitionKey: pk, rowKey: rk, SkjematypeId: '71', Jti: 'j', Opprettet: iso(nå - 5 * DAG),
    OpprettetAv: 'steg:70/412/2', SvarSkjemaId: '', SvarTid: '', SistPurret: '',
    Utsendingsdato: iso(nå - 4 * DAG), Sendt: iso(nå - 4 * DAG), Purredato: '', Avslutningsdato: '', ...ekstra
});

(async () => {
    // ---------- 1. tilgangen ----------
    {
        sjekk('bestillingFra leser steg-kilden', bestiller.bestillingFra('steg:70/412/2'), { skjematypeId: '70', skjemaId: '412', steg: '2' });
        sjekk('… og ingenting annet', ['flyt', 'admin@x.no', 'steg:70/412', '', null].map(bestiller.bestillingFra), [null, null, null, null, null]);

        lager.length = 0;
        lager.push(rad('steg-70-412-2', 'a@x.no', { SvarSkjemaId: 'S1', SvarTid: iso(nå - DAG) }), rad('steg-70-412-2', 'b@x.no'));
        lager.push(rad('fritt-valgt', 'a@x.no', { OpprettetAv: 'flyt' }));
        lager.push(rad('blandet', 'a@x.no'), rad('blandet', 'b@x.no', { OpprettetAv: 'steg:70/999/2' }));

        const t = await bestiller.batchTilgang(req('bestiller@fhs.no'), 'steg-70-412-2');
        sjekk('innsenderen av saken får tilgang (store bokstaver spiller ingen rolle)', [t.ok, t.admin, t.rader.length], [true, false, 2]);
        sjekk('… og bestillingen følger med', t.bestilling, { skjematypeId: '70', skjemaId: '412', steg: '2' });
        const annen = await bestiller.batchTilgang(req('annen@fhs.no'), 'steg-70-412-2');
        sjekk('en annen innlogget: 404, ikke 403', [annen.ok, annen.status], [false, 404]);
        sjekk('… med samme melding som en batch som ikke finnes',
            annen.melding, (await bestiller.batchTilgang(req('bestiller@fhs.no'), 'finnes-ikke')).melding);
        sjekk('batch uten steg-kilde: ingen bestiller', (await bestiller.batchTilgang(req('bestiller@fhs.no'), 'fritt-valgt')).status, 404);
        sjekk('batch med to kilder: ingens', (await bestiller.batchTilgang(req('bestiller@fhs.no'), 'blandet')).status, 404);
        sjekk('admin ser alt', (await bestiller.batchTilgang(req('admin@fhs.no', ['admin']), 'fritt-valgt')).ok, true);
        sjekk('uten innlogging: 401', (await bestiller.batchTilgang(req(''), 'steg-70-412-2')).status, 401);
        sjekk('uten batch-id: 400', (await bestiller.batchTilgang(req('bestiller@fhs.no'), '  ')).status, 400);
        SAKER['70/412'].Innsender_Epost = '';
        sjekk('sak uten innsender: ingen bestiller', (await bestiller.batchTilgang(req('x@y.no'), 'steg-70-412-2')).status, 404);
        SAKER['70/412'].Innsender_Epost = 'Bestiller@FHS.no';

        const sett = bestiller.radForBestiller(t.rader[0]);
        sjekk('bestilleren ser at det er svart, ikke svaret', [sett.Besvart, 'SvarSkjemaId' in sett, 'Jti' in sett], [true, false, false]);
        sjekk('oppsummeringen', bestiller.oppsummer(t.rader),
            { antall: 2, besvart: 1, ubesvart: 1, sendt: 2, venter: 0, innlogget: 0, ekstern: 2 });
        sjekk('oppsummeringen leser bestillerens form likt', bestiller.oppsummer(t.rader.map(bestiller.radForBestiller)),
            bestiller.oppsummer(t.rader));
    }

    // ---------- 2. lagringen ----------
    {
        lager.length = 0;
        const B = 'steg-70-412-2';
        lager.push(
            rad(B, 'svart@x.no', { SvarSkjemaId: 'S' }),
            rad(B, 'nylig@x.no', { SistPurret: iso(nå - 2 * 3600000) }),
            rad(B, 'lenge@x.no', { SistPurret: iso(nå - 2 * DAG) }),
            rad(B, 'aldri@x.no'),
            rad(B, 'planlagt@x.no', { Sendt: '', Utsendingsdato: iso(nå + 3 * DAG) }),
            rad(B, 'stengt@x.no', { Avslutningsdato: iso(nå - DAG) }),
            rad(B, 'formeg@x.no', { IkkePurr: true }),
            rad('annen-batch', 'aldri@x.no')
        );
        const purr = (await us.listPurrbareIBatch(B, { nå })).map(r => r.Mottaker).sort();
        sjekk('manuell purring: sendt, ubesvart, åpen, ikke purret siste døgn', purr, ['aldri@x.no', 'lenge@x.no']);
        sjekk('grensen er MANUELL_PURRING_MIN_TIMER', us.MANUELL_PURRING_MIN_TIMER, 20);

        const flyttet = await us.fremskynd(B, { nå });
        const p = lager.find(r => r.rowKey === 'planlagt@x.no');
        sjekk('«Send nå» flytter bare den som venter på en senere dato', [flyttet, p.Utsendingsdato], [1, iso(nå)]);
        sjekk('… og rører ikke en annen batch', lager.find(r => r.partitionKey === 'annen-batch').Utsendingsdato, iso(nå - 4 * DAG));
        sjekk('en gang til: ingenting å flytte', await us.fremskynd(B, { nå }), 0);

        // Purredatoen: en manuell purring FØR den skal ikke spise den planlagte.
        lager.length = 0;
        lager.push(
            rad('p', 'før@x.no', { Purredato: iso(nå - DAG), SistPurret: iso(nå - 2 * DAG) }),
            rad('p', 'etter@x.no', { Purredato: iso(nå - DAG), SistPurret: iso(nå - 3600000) })
        );
        const auto = (await us.listUbesvarte()).map(r => r.Mottaker).sort();
        sjekk('purret manuelt før purredatoen: den planlagte går', auto.includes('før@x.no'), true);
        sjekk('purret på eller etter datoen: ikke igjen', auto.includes('etter@x.no'), false);
    }

    // ---------- 3. rutene ----------
    {
        const rute = utenKommentarer(fs.readFileSync(path.join(__dirname, '..', 'src', 'functions', 'utsending.js'), 'utf8'));
        const handler = (navn) => {
            const a = rute.indexOf(`app.http('${navn}'`);
            const b = rute.indexOf('app.http(', a + 1);
            return rute.slice(a, b < 0 ? undefined : b);
        };
        for (const n of ['utsendingBatchStatus', 'utsendingPurre', 'utsendingSendForfalte']) {
            sjekk(`${n} går gjennom bestiller.batchTilgang`, /bestiller\.batchTilgang\(request, /.test(handler(n)), true);
        }
        for (const n of ['utsendingPurre', 'utsendingSendForfalte']) {
            sjekk(`${n} uten batch: bare admin`, /\} else if \(!\(upn && erAdmin\(request\)\)\)/.test(handler(n)), true);
        }
        sjekk('purring med batch er manuell', /manuell: !!batchFilter/.test(handler('utsendingPurre')), true);
        sjekk('«Send nå» bare med batch', /if \(batchFilter && body\?\.fremskynd === true\)/.test(handler('utsendingSendForfalte')), true);
        sjekk('batch-status: bestilleren får radForBestiller',
            /t\.admin \? t\.rader : t\.rader\.map\(bestiller\.radForBestiller\)/.test(handler('utsendingBatchStatus')), true);
    }

    // ---------- 4. jobben ----------
    {
        const jobb = require('../src/lib/utsending-jobb');
        const r = await jobb.kjorPurring({ kilde: 't', manuell: true });
        sjekk('manuell purring uten batch avvises før noe leses', [r.utfall, r.melding], ['feil', 'Manuell purring krever en batch']);
        const kilde = utenKommentarer(fs.readFileSync(path.join(__dirname, '..', 'src', 'lib', 'utsending-jobb.js'), 'utf8'));
        sjekk('manuell leser listPurrbareIBatch, ellers listUbesvarte',
            /manuell\s*\? await utsendingStorage\.listPurrbareIBatch\(batchFilter\)\s*: await utsendingStorage\.listUbesvarte\(/.test(kilde), true);
    }

    console.log(`\n${ok} OK, ${feil} feil`);
    process.exit(feil ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
