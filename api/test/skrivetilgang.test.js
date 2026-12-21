/**
 * Hvem får endre et skjema som alt finnes? (21.12.2026, lib/skrivetilgang.js)
 *
 * `lagreSkjema` sjekket bare publikum-tilgang for innloggede. Med en
 * Skjema_id kunne hvem som helst med tilgang til skjematypen overskrive en
 * annens svar og status — bevist med den ekte handleren før rettelsen.
 * Funnet da behandlere skulle få rette saken i registeret ($registerlenke).
 *
 * Testen kjører regelen for seg, og den ekte handleren med lagringen
 * stubbet til å kaste et merke: kommer kallet dit, slapp tilgangen det
 * igjennom. Plassholderen og enkeltsak-siden er med til slutt.
 *
 * Kjøres med:  node api/test/skrivetilgang.test.js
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

const handlere = {};
const ekte = Module._load;
Module._load = function (f, ...r) {
    if (f === '@azure/functions') return { app: { http(navn, def) { handlere[navn] = def; }, timer() {} } };
    return ekte.call(this, f, ...r);
};
let skjemaStorage, forekomst;
try {
    skjemaStorage = require('../src/lib/skjema-storage');
    forekomst = require('../src/lib/skjema-forekomst-storage');
    require('../src/functions/skjemaer');
} finally { Module._load = ekte; }
const { skrivetilgang } = require('../src/lib/skrivetilgang');
const { mineAktiveSteg } = require('../src/lib/behandling');
const { erstattPlassholdere, byggKontekst } = require('../src/lib/placeholder');

const principal = (upn, roller = []) => Buffer.from(JSON.stringify({ userDetails: upn, userRoles: ['authenticated', ...roller] })).toString('base64');
const steg = (n, personer, beslutning = 0) => ({ Steg: n, Stegnavn: `Steg ${n}`, Personer: personer, Beslutning: beslutning });

(async () => {
    // ---------- 1. regelen ----------
    {
        const sant = async () => true, usant = async () => false;
        const ingen = async () => [], ett = async () => [1];
        const sak = (status, innsender = 'a@x.no') => ({ Skjema_status: status, Innsender_Epost: innsender });
        const t = (eks, upn, eier, mine) => skrivetilgang({ eksisterende: eks, upn, erEier: eier, mineAktiveSteg: mine });

        sjekk('nytt skjema', (await t(null, 'b@x.no', usant, ingen)).rolle, 'ny');
        sjekk('innsenderen selv', (await t(sak(2), 'A@X.no', usant, ingen)).rolle, 'innsender');
        sjekk('eier', (await t(sak(5), 'b@x.no', sant, ingen)).rolle, 'eier');
        sjekk('behandler på aktivt steg, under behandling', (await t(sak(2), 'b@x.no', usant, ett)).rolle, 'behandler');
        sjekk('behandler uten aktivt steg', (await t(sak(2), 'b@x.no', usant, ingen)).ok, false);
        sjekk('behandler på en sak sendt tilbake', (await t(sak(3), 'b@x.no', usant, ett)).ok, false);
        sjekk('behandler på en avsluttet sak', (await t(sak(5), 'b@x.no', usant, ett)).ok, false);
        sjekk('en annen bruker', (await t(sak(2), 'b@x.no', usant, ingen)).ok, false);
        sjekk('tom innsender er ingens', (await t(sak(2, ''), '', usant, ingen)).ok, false);
        const kall = [];
        await t(sak(2), 'a@x.no', async () => { kall.push('eier'); return false; }, async () => { kall.push('steg'); return []; });
        sjekk('innsenderen slår ikke opp noe', kall, []);
    }

    // ---------- 2. mineAktiveSteg ----------
    {
        const s = { Skjema_status: 2, Behandling: [steg(1, ['b@x.no'], 1), steg(2, ['b@x.no']), steg(3, ['c@x.no'])] };
        sjekk('bare aktive steg hen er behandler på', await mineAktiveSteg(s, 'b@x.no'), [2]);
        sjekk('avsluttet sak har ingen', await mineAktiveSteg({ ...s, Skjema_status: 5 }, 'b@x.no'), []);
    }

    // ---------- 3. den ekte lagreSkjema ----------
    {
        const lagre = handlere.lagreSkjema;
        let type = { id: '9', JSON: { Publikum: { AlleTilgang: true } } };
        skjemaStorage.hentSkjematype = async () => type;
        let lagret = { Skjema_id: '5', Skjematype_id: '9', Skjema_status: 2, Innsender_Epost: 'a@x.no',
            Behandling: [steg(1, ['b@x.no'])], Seksjoner: [] };
        forekomst.hentSkjema = async (id) => (id === '5' ? lagret : null);
        forekomst.tellSvarFraBruker = async () => 0;
        forekomst.tellInnsendinger = async () => 0;
        let skrevet = null;
        forekomst.lagreSkjema = async (d) => { skrevet = d; throw new Error('NÅDDE_LAGRING'); };
        const send = async (upn, body, roller) => {
            skrevet = null;
            const r = await lagre.handler({
                params: {}, query: { get: () => null },
                headers: { get: (h) => (h.toLowerCase() === 'x-ms-client-principal' ? principal(upn, roller) : null) },
                json: async () => ({ Skjematype_id: '9', Seksjoner: [{ Seksjon_nummer: '1', Felter: [{ Nummer: 1, Svar: ['ny'] }] }], ...body })
            }, { log() {} });
            return { status: r.status, melding: r.jsonBody?.melding, skrevet };
        };

        const fremmed = await send('c@x.no', { Skjema_id: '5', Skjema_status: 2 });
        sjekk('en annen bruker kan ikke overskrive', [fremmed.status, fremmed.skrevet], [403, null]);
        const egen = await send('a@x.no', { Skjema_id: '5', Skjema_status: 2 });
        sjekk('innsenderen kan', egen.melding, 'NÅDDE_LAGRING');
        const admin = await send('d@x.no', { Skjema_id: '5', Skjema_status: 5 }, ['admin']);
        sjekk('admin kan, også status', [admin.melding, admin.skrevet?.Skjema_status], ['NÅDDE_LAGRING', 5]);

        const beh = await send('b@x.no', { Skjema_id: '5', Skjema_status: 5 });
        sjekk('behandler på aktivt steg kan rette', beh.melding, 'NÅDDE_LAGRING');
        sjekk('men ikke endre status', beh.skrevet?.Skjema_status, 2);
        sjekk('og innsenderen står', beh.skrevet?.Innsender_Epost, 'a@x.no');

        lagret = { ...lagret, Behandling: [steg(1, ['b@x.no'], 1)] };
        sjekk('behandler etter at steget er avgjort', (await send('b@x.no', { Skjema_id: '5', Skjema_status: 2 })).status, 403);
        lagret = { ...lagret, Skjema_status: 3, Behandling: [steg(1, ['b@x.no'])] };
        sjekk('behandler på en sak sendt tilbake', (await send('b@x.no', { Skjema_id: '5', Skjema_status: 3 })).status, 403);
        lagret = { ...lagret, Skjema_status: 2 };

        // Med en id som ikke finnes, så id-generatoren (lagring) ikke kalles.
        sjekk('nytt skjema som før', (await send('c@x.no', { Skjema_id: '77', Skjema_status: 1 })).melding, 'NÅDDE_LAGRING');

        // Uten publikum: behandleren kommer fortsatt inn på saken sin.
        type = { id: '9', JSON: { Publikum: {} } };
        const utenPub = await send('b@x.no', { Skjema_id: '5', Skjema_status: 2 });
        sjekk('behandler uten publikum kan rette saken', utenPub.melding, 'NÅDDE_LAGRING');
        sjekk('innsender uten publikum kan ikke', (await send('a@x.no', { Skjema_id: '5', Skjema_status: 2 })).status, 403);
        sjekk('fremmed uten publikum kan ikke', (await send('c@x.no', { Skjema_id: '5', Skjema_status: 2 })).status, 403);
        const nyUten = await send('b@x.no', { Skjema_status: 1 });
        sjekk('nytt skjema uten publikum avvises', [nyUten.status, nyUten.skrevet], [403, null]);
        sjekk('ukjent Skjema_id uten publikum avvises', (await send('b@x.no', { Skjema_id: '77', Skjema_status: 1 })).status, 403);

        const sk = utenKommentarer(fs.readFileSync(path.join(__dirname, '..', 'src', 'functions', 'skjemaer.js'), 'utf8'));
        const lagring = sk.slice(sk.indexOf("app.http('lagreSkjema'"));
        const vakt = lagring.indexOf('if (utenPublikum && erNytt)');
        sjekk('avvisningen av nytt skjema kommer før id-en lages',
            vakt > 0 && vakt < lagring.indexOf('skjemaId = await genererSkjemaId('), true);
    }

    // ---------- 4. plassholderen ----------
    {
        const k = byggKontekst({ skjema: { Skjema_id: '5' }, registerlenke: 'https://x/register.html?skjematype_id=9&skjema_id=5' });
        sjekk('$registerlenke settes inn', erstattPlassholdere('<a href="$registerlenke">Rett</a>', k),
            '<a href="https://x/register.html?skjematype_id=9&skjema_id=5">Rett</a>');
        sjekk('uten lenke: tom', erstattPlassholdere('[$registerlenke]', byggKontekst({ skjema: {} })), '[]');
        sjekk('$lenke røres ikke av den', erstattPlassholdere('$lenke $registerlenke', { ...k, lenke: 'L' }),
            'L https://x/register.html?skjematype_id=9&skjema_id=5');
        const v = utenKommentarer(fs.readFileSync(path.join(__dirname, '..', 'src', 'lib', 'varsling.js'), 'utf8'));
        sjekk('meldingen til behandler får registerlenka',
            /const registerlenke = skjemaLenke\(skjema\.Skjematype_id, skjema\.Skjema_id, opts\.request, 'register\.html'\);\s*const kontekst = byggKontekst\(\{ skjema, skjematype, steg, lenke, registerlenke \}\);/.test(v), true);
    }

    // ---------- 5. enkeltsak i registeret ----------
    {
        const reg = fs.readFileSync(path.join(__dirname, '..', '..', 'frontend', 'register.html'), 'utf8');
        const init = reg.slice(reg.indexOf('async function initEnkeltsak'), reg.indexOf('function visEnkeltsakFeil'));
        sjekk('enkeltsak starter før lista hentes', reg.indexOf('if (enkeltId) return initEnkeltsak();') < reg.indexOf("api.get(`/api/skjema-liste/"), true);
        sjekk('enkeltsak henter aldri lista', /skjema-liste/.test(init), false);
        sjekk('definisjonen hentes for saken', /skjematyper\/\$\{encodeURIComponent\(skjematypeId\)\}\?skjema_id=\$\{encodeURIComponent\(enkeltId\)\}/.test(init), true);
        sjekk('lagring henter ikke lista i enkeltsak', /if \(!enkeltId\) \{\s*state\.alle = await api\.get\(`\/api\/skjema-liste/.test(reg), true);
    }

    console.log(`\n${ok} OK, ${feil} feil`);
    process.exit(feil ? 1 : 0);
})().catch(e => { console.log('TESTEN KRASJET:', e.stack); process.exit(1); });
