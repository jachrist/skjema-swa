/**
 * JSON over flere egenskaper (lib/json-deler.js), og de tre lagringene som
 * bruker den: utfylte skjema, skjemadefinisjoner og rapporttyper.
 *
 * Tabellen er en falsk Table Storage som oppfører seg som den ekte der det
 * betyr noe: en tekst over 32 768 tegn avvises, `Merge` lar egenskaper som
 * ikke er med stå, og `Replace` fjerner dem.
 *
 * Kjøres med:  node api/test/json-deler.test.js
 */
let ok = 0, feil = 0;
function sjekk(navn, faktisk, forventet) {
    const a = JSON.stringify(faktisk), b = JSON.stringify(forventet);
    if (a === b) ok++;
    else { feil++; console.log(`FEIL  ${navn}\n      fikk      ${a.slice(0, 200)}\n      forventet ${b.slice(0, 200)}`); }
}

const { delJson, samleJson, DEL_TEGN } = require('../src/lib/json-deler');

function falskTabell() {
    const rader = new Map();
    const nokkel = (pk, rk) => `${pk}|${rk}`;
    return {
        rader,
        async upsertEntity(e, modus) {
            for (const [k, v] of Object.entries(e)) {
                if (typeof v === 'string' && v.length > 32768) {
                    const err = new Error(`PropertyValueTooLarge: ${k}`);
                    err.statusCode = 400;
                    throw err;
                }
            }
            const k = nokkel(e.partitionKey, e.rowKey);
            const gammel = modus === 'Merge' ? (rader.get(k) || {}) : {};
            rader.set(k, { ...gammel, ...e });
        },
        async getEntity(pk, rk) {
            const r = rader.get(nokkel(pk, rk));
            if (!r) { const e = new Error('ikke funnet'); e.statusCode = 404; throw e; }
            return { ...r };
        },
        async *listEntities() { for (const r of rader.values()) yield { ...r }; },
        async createTable() {}
    };
}

(async () => {
    // ── Regelen ──
    sjekk('tom tekst gir én tom del og resten tomme', delJson('', 3), { JSON: '', JSON2: '', JSON3: '' });
    const lang = 'x'.repeat(DEL_TEGN * 2 + 5);
    const deler = delJson(lang, 4);
    sjekk('delt på grensen', [deler.JSON.length, deler.JSON2.length, deler.JSON3.length, deler.JSON4], [DEL_TEGN, DEL_TEGN, 5, '']);
    sjekk('limt sammen igjen', samleJson(deler, 4) === lang, true);
    sjekk('nøyaktig full', Object.values(delJson('y'.repeat(DEL_TEGN * 2), 2)).map(d => d.length), [DEL_TEGN, DEL_TEGN]);
    let kastet = null;
    try { delJson('z'.repeat(DEL_TEGN * 2 + 1), 2, 'Skjemaet'); } catch (e) { kastet = e; }
    sjekk('for stor kaster med forStor', [kastet?.forStor, /^Skjemaet er for stor \(60001 tegn, maks 60000\)/.test(kastet?.message)], [true, true]);
    sjekk('lesing stopper ved første tomme del', samleJson({ JSON: 'a', JSON2: '', JSON3: 'gammelt' }, 3), 'a');
    sjekk('rad uten JSON', samleJson({}, 3), '');
    sjekk('null-rad', samleJson(null, 3), '');
    sjekk('eldre rad med bare JSON', samleJson({ JSON: '{"a":1}' }, 8), '{"a":1}');

    // ── Utfylte skjema ──
    // Lista bygger et OData-filter med SDK-ens `odata`. Testene kjører uten
    // node_modules, så den stubbes; den falske tabellen filtrerer ikke.
    const Module = require('module');
    const ekteLoad = Module._load;
    Module._load = function (f, ...r) {
        if (f === '@azure/data-tables') return { odata: (deler, ...v) => deler.reduce((a, d, i) => a + d + (i < v.length ? `'${v[i]}'` : ''), '') };
        return ekteLoad.call(this, f, ...r);
    };
    const storage = require('../src/lib/storage');
    const tabell = falskTabell();
    storage.sikreTabell = async () => tabell;
    storage.tabellKlient = () => tabell;
    const forekomst = require('../src/lib/skjema-forekomst-storage');

    // Et skjema med 50 linjer i et delskjema: godt over 32 768 tegn
    const linjer = Array.from({ length: 50 }, (_, i) => JSON.stringify({ 1: `Deltaker nummer ${i} med et langt navn`, 2: '2026-03-01', 3: 'Kommentar '.repeat(60) }));
    const stort = { Skjema_id: 'SKJ-1', Skjematype_id: '7', Skjema_status: 1, Seksjoner: [{ Nummer: 1, Seksjon_nummer: 1, Felter: [{ Id: 'a', Nummer: 1, Type: 'Delskjema', Svar: linjer }] }] };
    sjekk('testskjemaet er over grensen for én egenskap', JSON.stringify(stort).length > 32768, true);
    await forekomst.lagreSkjema(stort, true);
    const lest = await forekomst.hentSkjema('SKJ-1', '7');
    sjekk('stort skjema lagres og leses tilbake', lest.Seksjoner[0].Felter[0].Svar, linjer);

    // Krymper: den gamle JSON2 må ikke limes på
    const lite = { ...stort, Seksjoner: [{ Nummer: 1, Seksjon_nummer: 1, Felter: [{ Id: 'a', Nummer: 1, Type: 'Delskjema', Svar: [linjer[0]] }] }] };
    await forekomst.lagreSkjema(lite, false);
    sjekk('krympet skjema leses rent (Merge)', (await forekomst.hentSkjema('SKJ-1', '7')).Seksjoner[0].Felter[0].Svar, [linjer[0]]);

    // erstattJson går samme vei
    await forekomst.erstattJson('7', 'SKJ-1', stort);
    sjekk('erstattJson deler også', (await forekomst.hentLagretSkjema('SKJ-1', '7')).Seksjoner[0].Felter[0].Svar.length, 50);

    // Eldre rader med bare JSON
    tabell.rader.set('7|SKJ-GML', { partitionKey: '7', rowKey: 'SKJ-GML', JSON: JSON.stringify({ Skjema_id: 'SKJ-GML', Skjematype_id: '7', Seksjoner: [] }) });
    sjekk('eldre rad leses', (await forekomst.hentSkjema('SKJ-GML', '7')).Skjema_id, 'SKJ-GML');
    sjekk('listen leser begge', (await forekomst.hentAlleSkjemaerForType('7')).map(s => s.Skjema_id).sort(), ['SKJ-1', 'SKJ-GML']);
    sjekk('entityTilSkjema limer delene', forekomst.entityTilSkjema(tabell.rader.get('7|SKJ-1')).Seksjoner[0].Felter[0].Svar.length, 50);

    // Behandlerlista i skjemaer.js leste `entity.JSON` direkte. Nå skal den
    // gå gjennom entityTilSkjema, ellers mister den store saker.
    const rute = require('fs').readFileSync(require('path').join(__dirname, '../src/functions/skjemaer.js'), 'utf8');
    sjekk('ingen leser entity.JSON direkte i skjemaer.js', /entity\.JSON\b/.test(rute), false);

    // ── Skjemadefinisjoner og rapporttyper: samme regel ──
    const skjemaStorage = require('../src/lib/skjema-storage');
    const stortDef = { Skjematype_id: '9', Skjema_navn: 'Stor', Skjemaforklaring: 'å'.repeat(70000) };
    await skjemaStorage.lagreSkjematype(stortDef);
    sjekk('skjematype over to deler', (await skjemaStorage.hentSkjematype('9')).JSON.Skjemaforklaring.length, 70000);
    await skjemaStorage.lagreSkjematype({ ...stortDef, Skjemaforklaring: 'kort' });
    sjekk('skjematype krympet', (await skjemaStorage.hentSkjematype('9')).JSON.Skjemaforklaring, 'kort');
    kastet = null;
    try { await skjemaStorage.lagreSkjematype({ ...stortDef, Skjemaforklaring: 'x'.repeat(250000) }); } catch (e) { kastet = e; }
    sjekk('for stor skjematype: meldingen sier hva man gjør', /^Skjematypen er for stor .*Reduser Skjemaforklaring/.test(kastet?.message || ''), true);

    const rapport = require('../src/lib/rapport-storage');
    await rapport.lagreRapporttype({ Rapporttype_id: 'R1', Rapport_navn: 'R', Beskrivelse: 'b'.repeat(40000) });
    sjekk('rapporttype over to deler', (await rapport.hentRapporttype('R1'))?.JSON?.Beskrivelse?.length, 40000);

    console.log(`\n${ok} OK, ${feil} feil`);
    process.exit(feil ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
