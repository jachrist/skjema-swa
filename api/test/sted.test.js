/**
 * Felttypen «Sted» (04.12.2026): stedsnavn med posisjon, MGRS og
 * navneforslag fra Kartverket.
 *
 *   1. MGRS mot et uavhengig bibliotek (api/test/mgrs-referanse.json, laget
 *      med Python-pakken mgrs) — med Vestlandet-unntaket (32V) og Svalbard
 *   2. koordinater skrevet for hånd
 *   3. lagringsformen: frontend skriver den (js/sted.js), API-et leser den
 *      (lib/sted-format.js) — og de to er enige
 *   4. datauttrekket gir egne kolonner
 *   5. navneforslagene: formen Kartverket faktisk svarer med (målt
 *      04.12.2026), sortering, feil som sies, og ruta
 *   6. validering og visningstekst i felt-render.js
 *
 * Kjøres med:  node api/test/sted.test.js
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
const rot = path.join(__dirname, '..', '..');

// Svaret fra Kartverket for Oslo sentrum, 04.12.2026 (trimmet). Merk
// rekkefølgen: 396 m før 1 m.
const KARTVERKET_SVAR = {
    metadata: { side: 1, totaltAntallTreff: 103, treffPerSide: 3 },
    navn: [
        { meterFraPunkt: 396, navneobjekttype: 'Annen kulturdetalj', stedsnavn: [{ 'skrivemåte': 'Oslo tinghus' }] },
        { meterFraPunkt: 1, navneobjekttype: 'Adressenavn', stedsnavn: [{ 'skrivemåte': 'Kirkegata' }] },
        { meterFraPunkt: 4, navneobjekttype: 'Adressenavn', stedsnavn: [{ 'skrivemåte': 'Stortorvet' }] },
        { meterFraPunkt: 9, navneobjekttype: 'Adressenavn', stedsnavn: [{ 'skrivemåte': 'kirkegata' }] }
    ]
};

(async () => {
    const sted = await import(pathToFileURL(path.join(rot, 'frontend', 'js', 'sted.js')).href);

    // ---------- 1. MGRS ----------
    {
        const ref = JSON.parse(fs.readFileSync(path.join(__dirname, 'mgrs-referanse.json'), 'utf8')).punkter;
        sjekk('referansepunkter finnes', ref.length > 200, true);
        const avvik = [];
        for (const [lat, lon, forventet] of ref) {
            const v = (sted.tilMgrs(lat, lon) || '').replace(/ /g, '');
            // Sone, bånd og 100 km-rute eksakt; meterne innen 1 (avkorting).
            const likt = v.slice(0, 5) === forventet.slice(0, 5)
                && Math.abs(+v.slice(5, 10) - +forventet.slice(5, 10)) <= 1
                && Math.abs(+v.slice(10) - +forventet.slice(10)) <= 1;
            if (!likt) avvik.push([lat, lon, forventet, v]);
        }
        sjekk('MGRS stemmer med referansen', avvik.slice(0, 3), []);
        sjekk('Oslo', sted.tilMgrs(59.91273, 10.74609), '32V NM 97641 42979');
        sjekk('Vestlandet-unntaket: 60° N 4° Ø er sone 32', sted.tilMgrs(60, 4).slice(0, 3), '32V');
        sjekk('Svalbard: Longyearbyen er 33X', sted.tilMgrs(78.2232, 15.6267).slice(0, 3), '33X');
        sjekk('utenfor MGRS-området: null', [sted.tilMgrs(85, 10), sted.tilMgrs(-81, 10), sted.tilMgrs(NaN, 1)], [null, null, null]);
    }

    // ---------- 2. koordinater for hånd ----------
    {
        const t = sted.tolkKoordinater;
        sjekk('punktum og komma', t('59.91273, 10.74609'), { lat: 59.91273, lon: 10.74609 });
        sjekk('desimalkomma og mellomrom', t('59,91273 10,74609'), { lat: 59.91273, lon: 10.74609 });
        sjekk('semikolon', t('59,9; 10,7'), { lat: 59.9, lon: 10.7 });
        sjekk('negative', t('-33.86, 151.21'), { lat: -33.86, lon: 151.21 });
        sjekk('ett tall er ikke nok', t('59.9'), null);
        sjekk('tre tall er for mye', t('59 10 3'), null);
        sjekk('utenfor gyldig område', [t('91, 10'), t('59, 181')], [null, null]);
        sjekk('tekst', t('Oslo'), null);
    }

    // ---------- 3. lagringsformen, begge sider ----------
    const { POS, stedKolonner } = require('../src/lib/sted-format');
    {
        const s = sted.stedSvar({ navn: ' Stortorvet ', lat: 59.912731, lon: 10.746091, noyaktighet: 12.4 });
        sjekk('svaret', s, ['Stortorvet', '59.91273', '10.74609', '12', '32V NM 97641 42979']);
        sjekk('navnet står først (plassholdere og vilkår leser element 0)', s[0], 'Stortorvet');
        sjekk('API-et leser posisjonene der frontend skriver dem', [s[POS.navn], s[POS.breddegrad], s[POS.lengdegrad], s[POS.noyaktighet], s[POS.mgrs]],
            ['Stortorvet', '59.91273', '10.74609', '12', '32V NM 97641 42979']);
        sjekk('uten posisjon: navnet og tomme felt', sted.stedSvar({ navn: 'Rena leir' }), ['Rena leir', '', '', '', '']);
        sjekk('helt tomt: ingenting', sted.stedSvar({}), []);
        sjekk('manuell posisjon: ingen nøyaktighet', sted.stedSvar({ navn: 'X', lat: 60, lon: 10 })[3], '');
        sjekk('visningstekst', sted.stedTekst(s), ['Stortorvet', '59.91273, 10.74609', '', '±12 m', 'MGRS 32V NM 97641 42979']);
        const lenke = new URL(sted.kartlenke('59.91273', '10.74609'));
        sjekk('kartlenke: Norgeskart med desimalgrader', [lenke.host, lenke.searchParams.get('lat'), lenke.searchParams.get('lon'), lenke.searchParams.get('sok')],
            ['norgeskart.no', '59.91273', '10.74609', '59.91273,10.74609']);
        sjekk('ingen lenke uten posisjon', sted.kartlenke('', ''), '');
    }

    // ---------- 4. datauttrekket ----------
    {
        const { trekkUtSvar } = require('../src/lib/datauttrekk');
        const def = { Seksjoner: [{ Seksjon_nummer: 1, Felter: [{ Nummer: 1, Type: 'Sted', Tekst: { Verdi: 'Hvor' } }] }] };
        const skjema = { Skjema_id: '7', Seksjoner: [{ Seksjon_nummer: 1, Felter: [{ Nummer: 1, Svar: sted.stedSvar({ navn: 'Stortorvet', lat: 59.91273, lon: 10.74609, noyaktighet: 12 }) }] }] };
        const rad = trekkUtSvar(skjema, def);
        sjekk('kolonnene', [rad['Hvor'], rad['Hvor (breddegrad)'], rad['Hvor (lengdegrad)'], rad['Hvor (MGRS)'], rad['Hvor (nøyaktighet m)']],
            ['Stortorvet', '59.91273', '10.74609', '32V NM 97641 42979', '12']);
        const kompakt = trekkUtSvar({ Skjema_id: '8', Svar: [{ sek: 1, spm: 1, sva: ['Rena', '61.15', '11.37', '', ''] }] }, def);
        sjekk('kompakt format', [kompakt['Hvor'], kompakt['Hvor (breddegrad)']], ['Rena', '61.15']);
        const tomt = trekkUtSvar({ Skjema_id: '9', Seksjoner: [] }, def);
        sjekk('ubesvart: kolonnene finnes, tomme', [tomt['Hvor'], tomt['Hvor (MGRS)']], ['', '']);
        sjekk('kolonnenavnene fra sted-format', Object.keys(stedKolonner('Hvor', [])).every(k => k in rad), true);
        const kryptert = trekkUtSvar({ Skjema_id: '10', Seksjoner: [{ Seksjon_nummer: 1, Felter: [{ Nummer: 1, Svar: 'a:b:c' }] }] }, def);
        sjekk('kryptert sted: markør, ikke krasj', kryptert['Hvor'], '[Kryptert]');
    }

    // ---------- 5. navneforslagene ----------
    {
        const sn = require('../src/lib/stedsnavn');
        const f = sn.tilForslag(KARTVERKET_SVAR);
        sjekk('nærmeste først', f.map(x => x.navn), ['Kirkegata', 'Stortorvet', 'Oslo tinghus']);
        sjekk('like navn én gang', f.filter(x => x.navn.toLowerCase() === 'kirkegata').length, 1);
        sjekk('avstand og type følger med', f[0], { navn: 'Kirkegata', type: 'Adressenavn', meter: 1 });
        sjekk('tomt svar', sn.tilForslag({}), []);

        let url = null;
        const r = await sn.stedsnavnNaer(59.91273, 10.74609, { fetchFn: async (u) => { url = new URL(u); return { ok: true, json: async () => KARTVERKET_SVAR }; } });
        sjekk('ok: forslag og feil=null', [r.forslag.length, r.feil], [3, null]);
        sjekk('spørringen', [url.origin + url.pathname, url.searchParams.get('nord'), url.searchParams.get('ost'), url.searchParams.get('koordsys')],
            ['https://api.kartverket.no/stedsnavn/v1/punkt', '59.91273', '10.74609', '4258']);
        sjekk('henter flere enn den viser (usortert fra API-et)', Number(url.searchParams.get('treffPerSide')) > 10, true);
        const h = await sn.stedsnavnNaer(1, 1, { fetchFn: async () => ({ ok: false, status: 503 }) });
        sjekk('HTTP-feil sies', [h.forslag, h.feil], [[], 'Kartverket svarte HTTP 503']);
        const n = await sn.stedsnavnNaer(1, 1, { fetchFn: async () => { throw new Error('ENOTFOUND'); } });
        sjekk('nettverksfeil sies', /ENOTFOUND/.test(n.feil || ''), true);
        sjekk('ugyldig punkt', (await sn.stedsnavnNaer(100, 1)).feil, 'Ugyldig punkt');

        // Ruta: registrert, krever innlogging, avviser ugyldig punkt.
        const ruter = {};
        const ekte = Module._load;
        Module._load = function (fx, ...r2) {
            if (fx === '@azure/functions') return { app: { http(navn, d) { ruter[d.route] = d; } } };
            return ekte.call(this, fx, ...r2);
        };
        try { require('../src/functions/sted'); } finally { Module._load = ekte; }
        const rute = ruter['sted/navn'];
        sjekk('ruta finnes', !!rute, true);
        const req = (q, innlogget) => ({ query: { get: (k) => q[k] ?? null }, headers: { get: (hh) => (innlogget && hh.toLowerCase() === 'x-ms-client-principal' ? Buffer.from(JSON.stringify({ userDetails: 'a@x.no', userRoles: ['authenticated'] })).toString('base64') : null) } });
        sjekk('uten innlogging: 401', (await rute.handler(req({ lat: '59', lon: '10' }, false), { log() {} })).status, 401);
        sjekk('ugyldig punkt: 400', (await rute.handler(req({ lat: 'x', lon: '10' }, true), { log() {} })).status, 400);
        const index = fs.readFileSync(path.join(rot, 'api', 'src', 'index.js'), 'utf8');
        sjekk('registrert i index.js', /require\('\.\/functions\/sted'\)/.test(index), true);
    }

    // ---------- 6. felt-render ----------
    {
        const fr = await import(pathToFileURL(path.join(rot, 'frontend', 'js', 'felt-render.js')).href);
        sjekk('Sted er en felttype', fr.FELTTYPER.includes('Sted'), true);
        const felt = { Type: 'Sted', Obligatorisk: true };
        sjekk('gyldig', fr.valider(felt, sted.stedSvar({ navn: 'X', lat: 60, lon: 10 })).ok, true);
        sjekk('bare navn er gyldig', fr.valider(felt, sted.stedSvar({ navn: 'X' })).ok, true);
        sjekk('tolkbare koordinater mangler: avvist', fr.valider(felt, ['X', 'tull', '', '', '']).ok, false);
        sjekk('obligatorisk og tomt: avvist', fr.valider(felt, []).ok, false);
        sjekk('visningsteksten til PDF og register', fr.svarTekstFor(felt, sted.stedSvar({ navn: 'X', lat: 60, lon: 10 }))[4], `MGRS ${sted.tilMgrs(60, 10)}`);
        const sp = fs.readFileSync(path.join(rot, 'api', 'src', 'lib', 'sp-liste.js'), 'utf8');
        sjekk('SharePoint-lista kjenner typen', /'Sted': 'tekst'/.test(sp), true);
    }

    console.log(`\n${ok} OK, ${feil} feil`);
    process.exit(feil ? 1 : 0);
})().catch(e => { console.log('TESTEN KRASJET:', e.stack); process.exit(1); });
