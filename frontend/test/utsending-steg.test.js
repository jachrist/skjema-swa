/**
 * Utsendingssteget i editoren — frontend/js/utsending-steg.js og panelet i
 * editor.html.
 *
 * Holder fast ved:
 *
 *   1. tvillingene: «er dette et utsendingssteg», «hvilke felttyper kan være
 *      mottakerfelt» og «hvilke former har en forhåndsutfylling» svarer likt
 *      her og i backend
 *   2. at nøklene editoren skriver for målskjemaet er posisjonene backend og
 *      mottakersiden godtar — ikke feltets Id
 *   3. at et steg editoren gjør om, består diagnosen uten utsendingsfunn
 *   4. panelet, kjørt fra editor.html: riktige valg i nedtrekkene, escaping,
 *      og at setterne lagrer den formen backend leser
 *
 * Kjøres med:  node frontend/test/utsending-steg.test.js
 */
const fs = require('fs');
const path = require('path');
const { pathToFileURL } = require('url');
const { utenKommentarer } = require('../../scripts/test-kilde.js');

let ok = 0, feil = 0;
function sjekk(navn, faktisk, forventet) {
    const a = JSON.stringify(faktisk), b = JSON.stringify(forventet);
    if (a === b) ok++;
    else { feil++; console.log(`FEIL  ${navn}\n      fikk      ${a}\n      forventet ${b}`); }
}
const rot = path.join(__dirname, '..', '..');

const backendSteg = require('../../api/src/lib/utsending-steg');
const { FLERVALGSTYPER: BACKEND_FLERVALG } = require('../../api/src/lib/placeholder');
const oppsett = require('../../api/src/lib/utsending-oppsett');
const diagnose = require('../../api/src/lib/skjematype-diagnose');

const ID_MOTTAKERE = '3f2504e0-4f89-11d3-9a0c-0305e82c3301';
const ID_EMNE = 'a1b2c3d4-0000-4000-8000-000000000001';
const BESTILLING = [{ Seksjon_nummer: 1, Felter: [
    { Nummer: 1, Id: ID_EMNE, Type: 'Tekst', Tekst: { Verdi: 'Emnekode' } },
    { Nummer: 2, Id: ID_MOTTAKERE, Type: 'Flervalg-dropdown', Tekst: { Verdi: 'Studenter' } },
    { Nummer: 3, Id: 'a1b2c3d4-0000-4000-8000-000000000003', Type: 'Dato', Tekst: { Verdi: 'Send ut' } }
] }];
const MAAL = { EksternTilgang: true, Seksjoner: [
    { Seksjon_nummer: 1, Felter: [
        { Nummer: 1, Type: 'Informasjon', Tekst: { Verdi: 'Om emnet' } },
        { Nummer: 2, Type: 'Tekst', Tekst: { Verdi: 'Emne' } },
        { Nummer: 3, Type: 'Opplasting', Tekst: { Verdi: 'Vedlegg' } }
    ] },
    { Seksjon_nummer: 2, Felter: [{ Nummer: 10, Type: 'Skala', Tekst: { Verdi: 'Hvor fornøyd' } }] }
] };

(async () => {
    const fe = await import(pathToFileURL(path.join(__dirname, '..', 'js', 'utsending-steg.js')).href);

    // ---------- 1. tvillingene ----------
    {
        const prøver = [undefined, null, {}, { Utsending: null }, { Utsending: [] }, { Utsending: 'x' },
            { Utsending: {} }, { Utsending: { Målskjematype_id: '7' } }];
        sjekk('erUtsendingssteg svarer likt begge steder',
            prøver.map(fe.erUtsendingssteg), prøver.map(backendSteg.erUtsendingssteg));
        sjekk('mottakerfelttypene er de samme', [...fe.FLERVALGSTYPER].sort(), [...BACKEND_FLERVALG].sort());
        sjekk('forhåndsutfyllingens former er de backend tar imot',
            fe.PREFILL_MODUS.map(([m]) => m).filter(Boolean).sort(), ['fraFelt', 'tekst', ...oppsett.OPPSLAGSTYPER].sort());
        sjekk('datoene er de samme', fe.DATOER.map(([n]) => n), oppsett.DATONAVN);
        const saker = [[{ Skjematype_id: '12', Skjema_id: 'abc-1' }, { Steg: 3 }],
            [{ Skjematype_id: 7, Skjema_id: 99 }, { Steg: '1' }], [null, null], [{}, {}]];
        sjekk('batch-ID-en saken viser er den batchen fikk',
            saker.map(([sk, st]) => fe.batchIdFor(sk, st)), saker.map(([sk, st]) => backendSteg.batchIdFor(sk, st)));
        sjekk('batch-ID-en har formen admin-hjelpeteksten beskriver',
            fe.batchIdFor(saker[0][0], saker[0][1]), 'steg-12-abc-1-3');
    }

    // ---------- 2. nøklene i målskjemaet ----------
    {
        const felter = fe.maalFelter(MAAL);
        sjekk('posisjoner, med to sifre; ikke Opplasting', felter.map(f => f.nokkel), ['1-01', '1-02', '2-10']);
        const prefilled = Object.fromEntries(felter.map(f => [f.nokkel, { tekst: 'x' }]));
        sjekk('backend godtar dem', oppsett.sjekkOppsett({ Målskjematype_id: '7', Mottakerfelt: ID_MOTTAKERE, Prefilled: prefilled },
            { Seksjoner: BESTILLING }), []);
        sjekk('mottakersiden leser dem', felter.every(f => /^(\d+)-(\d+)$/.test(f.nokkel)), true);
        sjekk('formen leses tilbake', [fe.prefillModus({ fraFelt: '' }), fe.prefillModus('a'), fe.prefillModus({ emnebeskrivelse: 'x' }), fe.prefillModus(null)],
            ['fraFelt', 'tekst', 'emnebeskrivelse', '']);
        sjekk('oppslagsformene er de backend slår opp', [...fe.OPPSLAGSMODUS].sort(), [...oppsett.OPPSLAGSTYPER].sort());
        sjekk('feltet i et oppslag', ['{1-01}', ' {abc-1} ', '26H|{1-01}', '', null, '{1-01} {1-02}'].map(fe.oppslagsfelt),
            ['1-01', 'abc-1', null, null, null, null]);
        sjekk('bytte form', [
            fe.byttPrefillModus({ emnenavn: '{1-01}' }, 'emnebeskrivelse'),
            fe.byttPrefillModus({ tekst: 'Om {1-01}' }, 'emnenavn'),
            fe.byttPrefillModus({ emnenavn: '{1-01}' }, 'tekst'),
            fe.byttPrefillModus({ tekst: 'Om' }, 'tekst'),
            fe.byttPrefillModus({ fraFelt: 'x' }, 'fraFelt'),
            fe.byttPrefillModus({ tekst: 'Om' }, '')],
            [{ emnebeskrivelse: '{1-01}' }, { emnenavn: '' }, { tekst: '' }, { tekst: 'Om' }, { fraFelt: '' }, undefined]);
    }

    // ---------- 3. et omgjort steg består diagnosen ----------
    {
        const steg = { Steg: 2, Stegnavn: '', AvhengigAv: 1, Personer: ['a@x.no'], Roller: ['Leder'], Team: [],
            Frist: { Dager: 3 }, VenterTil: { EllerAv: [] }, Flyt_url: 'https://x', InnsendersLeder: 'Nærmeste',
            Beslutningsvalg: [{ Nummer: 1, Tekst: 'Fiks', Handling: 'ompuss' }] };
        sjekk('har noe som går tapt', fe.harBehandleroppsett(steg), true);
        fe.slaPaUtsending(steg);
        sjekk('ingenting igjen som går tapt', fe.harBehandleroppsett(steg), false);
        sjekk('får et navn', steg.Stegnavn, 'Utsending');
        Object.assign(steg.Utsending, { Målskjematype_id: '7', Mottakerfelt: ID_MOTTAKERE, Prefilled: { '1-02': { fraFelt: ID_EMNE } } });
        const res = await diagnose.diagnoser({ Seksjoner: BESTILLING, Behandling: [
            { Steg: 1, Personer: ['g@x.no'], Beslutningsvalg: [{ Nummer: 1, Tekst: 'OK' }] }, steg] },
        { antallInnehavere: async () => 3, hentSkjematype: async () => ({ navn: 'Mål', JSON: MAAL }) });
        sjekk('diagnosen: ingen funn på steget', res.funn.filter(f => /^Steg 2/.test(f.sted)).map(f => f.kode), []);
        fe.slaAvUtsending(steg);
        sjekk('slått av: vanlig steg med standardvalg', [backendSteg.erUtsendingssteg(steg), steg.Beslutningsvalg.length], [false, 2]);
    }

    // ---------- 4. panelet, kjørt fra editor.html ----------
    {
        const side = utenKommentarer(fs.readFileSync(path.join(rot, 'frontend', 'editor.html'), 'utf8'));
        const fra = side.indexOf('let utsendingTyper = null;');
        const til = side.indexOf('window.setStegAvhengig = ');
        sjekk('panelet finnes i editor.html', fra > -1 && til > fra, true);
        const kode = side.slice(fra, til);

        const escapeHtml = (s) => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
        const window = {};
        let rendret = 0;
        const hentet = [];
        const api = { get: async (url) => {
            hentet.push(url);
            if (url === '/api/skjematyper') return [
                { Skjematype_id: '7', Skjema_navn: 'Evaluering <b>', ErEier: true },
                { Skjematype_id: '8', Skjema_navn: 'Ikke min', ErEier: false },
                { Skjematype_id: '70', Skjema_navn: 'Bestillingen selv', ErEier: true }];
            if (url.startsWith('/api/skjematyper/7?')) return MAAL;
            return null;
        } };
        const data = { Skjematype_id: '70', Seksjoner: BESTILLING, Behandling: [] };
        const samleAlleFelter = () => BESTILLING[0].Felter.map(f => ({ ref: f.Id, type: f.Type, tekst: `S1-F${f.Nummer}: ${f.Tekst.Verdi}` }));
        const lag = new Function('window', 'api', 'data', 'eksisterendeId', 'escapeHtml', 'samleAlleFelter', 'rendrerBehandling', 'confirm',
            'erUtsendingssteg', 'FLERVALGSTYPER', 'UTSENDINGSDATOER', 'PREFILL_MODUS', 'prefillModus', 'prefillVerdi',
            'OPPSLAGSMODUS', 'oppslagsfelt', 'byttPrefillModus', 'maalFelter', 'slaPaUtsending', 'slaAvUtsending', 'harBehandleroppsett',
            kode + '\nreturn { utsendingHtml };');
        let bekreft = true;
        const { utsendingHtml } = lag(window, api, data, '70', escapeHtml, samleAlleFelter, () => { rendret++; }, () => bekreft,
            fe.erUtsendingssteg, fe.FLERVALGSTYPER, fe.DATOER, fe.PREFILL_MODUS, fe.prefillModus, fe.prefillVerdi,
            fe.OPPSLAGSMODUS, fe.oppslagsfelt, fe.byttPrefillModus, fe.maalFelter, fe.slaPaUtsending, fe.slaAvUtsending, fe.harBehandleroppsett);
        const vent = () => new Promise(r => setTimeout(r, 0));

        const steg = { Steg: 1, Stegnavn: 'Godkjenn', Personer: ['a@x.no'], Roller: [], Team: [], Beslutningsvalg: [] };
        data.Behandling.push(steg);
        sjekk('av: bare avkrysningen', /Send ut et skjema/.test(utsendingHtml(steg, 0)) && !/Skjema som sendes ut/.test(utsendingHtml(steg, 0)), true);

        bekreft = false;
        window.setStegUtsending(0, true);
        sjekk('avbrutt bekreftelse endrer ingenting', [fe.erUtsendingssteg(steg), steg.Personer], [false, ['a@x.no']]);
        bekreft = true;
        window.setStegUtsending(0, true);
        sjekk('på: behandlerne er fjernet', [fe.erUtsendingssteg(steg), steg.Personer, steg.Beslutningsvalg], [true, [], [{ Nummer: 1, Tekst: 'Sendt ut' }]]);

        utsendingHtml(steg, 0);
        await vent();
        const html = utsendingHtml(steg, 0);
        sjekk('skjemaene: bare de jeg eier, ikke bestillingen selv',
            [...html.matchAll(/<option value="(\d+)"/g)].map(m => m[1]), ['7']);
        sjekk('skjemanavnet er escapet', html.includes('Evaluering &lt;b&gt;') && !html.includes('Evaluering <b>'), true);
        const mottakerSelect = html.slice(html.indexOf('setUtsendingMottaker'), html.indexOf('</select>', html.indexOf('setUtsendingMottaker')));
        sjekk('mottakere: bare flervalgsfeltet', [...mottakerSelect.matchAll(/<option value="([^"]+)"/g)].map(m => m[1]), [ID_MOTTAKERE]);
        const datoSelect = html.slice(html.indexOf('setUtsendingDato(0, 0'), html.indexOf('</select>', html.indexOf('setUtsendingDato(0, 0')));
        sjekk('datoer: bare datofeltet', [...datoSelect.matchAll(/<option value="([^"]+)"/g)].map(m => m[1]), ['a1b2c3d4-0000-4000-8000-000000000003']);

        window.setUtsendingMaal(0, '7');
        window.setUtsendingMottaker(0, ID_MOTTAKERE);
        window.setUtsendingDato(0, 1, 'a1b2c3d4-0000-4000-8000-000000000003');
        utsendingHtml(steg, 0);
        await vent();
        const medFelter = utsendingHtml(steg, 0);
        sjekk('målskjemaets felter hentes', hentet.some(u => u.startsWith('/api/skjematyper/7?')), true);
        sjekk('en rad per felt som kan fylles ut', (medFelter.match(/class="prefill-rad"/g) || []).length, 3);

        window.setUtsendingPrefillModus(0, 1, 'fraFelt');
        window.setUtsendingPrefillVerdi(0, 1, ID_EMNE);
        window.setUtsendingPrefillModus(0, 0, 'tekst');
        window.setUtsendingPrefillVerdi(0, 0, `Evaluering av {${ID_EMNE}}`);
        sjekk('lagret form', steg.Utsending, {
            Målskjematype_id: '7', Mottakerfelt: ID_MOTTAKERE, Datoer: { purredato: 'a1b2c3d4-0000-4000-8000-000000000003' },
            Prefilled: { '1-02': { fraFelt: ID_EMNE }, '1-01': { tekst: `Evaluering av {${ID_EMNE}}` } }, Purretekst: ''
        });
        sjekk('og backend godtar den', oppsett.sjekkOppsett(steg.Utsending, { Seksjoner: BESTILLING }), []);

        // Et oppslag velger feltet med emnet — ingen fritekst å skrive
        // feltets ledetekst inn i («$1-F01: Emne», 16.12.2026).
        window.setUtsendingPrefillModus(0, 2, 'emnenavn');
        const medOppslag = utsendingHtml(steg, 0);
        const oppslagRad = medOppslag.split('class="prefill-rad"')[3] || '';
        sjekk('oppslag: en feltvelger, ikke et tekstfelt', [/<input/.test(oppslagRad), /<select onchange="setUtsendingPrefillVerdi/.test(oppslagRad)], [false, true]);
        const oppslagValg = [...oppslagRad.matchAll(/<option value="([^"]*)"/g)].map(m => m[1]).filter(v => v.startsWith('{'));
        sjekk('oppslag: hvert felt i bestillingen, som «{Id}»', oppslagValg, BESTILLING[0].Felter.map(f => `{${f.Id}}`));
        window.setUtsendingPrefillVerdi(0, 2, `{${ID_EMNE}}`);
        sjekk('oppslag: valgt felt står valgt', utsendingHtml(steg, 0).split('class="prefill-rad"')[3].includes(`value="{${ID_EMNE}}" selected`), true);
        window.setUtsendingPrefillModus(0, 2, 'emnebeskrivelse');
        sjekk('fra emnenavn til læringsutbytte: feltet følger med', steg.Utsending.Prefilled['2-10'], { emnebeskrivelse: `{${ID_EMNE}}` });
        sjekk('og backend godtar oppslaget', oppsett.sjekkOppsett(steg.Utsending, { Seksjoner: BESTILLING }), []);
        steg.Utsending.Prefilled['2-10'] = { emnenavn: '26H|{1-01}' };
        const handskrevet = utsendingHtml(steg, 0).split('class="prefill-rad"')[3];
        sjekk('håndskrevet oppslag vises som det står', handskrevet.includes('value="26H|{1-01}" selected'), true);
        window.setUtsendingPrefillModus(0, 0, 'emnenavn');
        sjekk('fra fast tekst til oppslag: tom, ikke teksten', steg.Utsending.Prefilled['1-01'], { emnenavn: '' });
        sjekk('et tomt oppslag stoppes ved lagring', oppsett.sjekkOppsett({ ...steg.Utsending, Prefilled: { '1-01': { emnenavn: '' } } },
            { Seksjoner: BESTILLING }).length, 1);
        delete steg.Utsending.Prefilled['2-10'];

        window.setUtsendingPrefillModus(0, 0, '');
        sjekk('«ikke utfylt» fjerner nøkkelen', Object.keys(steg.Utsending.Prefilled), ['1-02']);
        window.setUtsendingMaal(0, '9');
        sjekk('nytt mål: forhåndsutfyllingen nullstilles', steg.Utsending.Prefilled, {});

        sjekk('ingen on*-handler får annet enn tall og this.value',
            [...kode.matchAll(/on(?:change|input|click)="[^"]*\$\{([^}]+)\}/g)].map(m => m[1]).filter(x => !/^(idx|di|pi)$/.test(x)), []);
    }

    console.log(`\n${ok} OK, ${feil} feil`);
    process.exit(feil ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
