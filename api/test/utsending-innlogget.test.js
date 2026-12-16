/**
 * Innloggede og eksterne mottakere i samme utsending (16.12.2026).
 *
 * Det som testes:
 *
 *   **Klassifiseringen** (lib/utsending-mottakertype.js). Ansatte (HR) og
 *   studenter (FS) logger inn, alle andre er eksterne. Et feilet oppslag
 *   kastes — det gjør ingen til eksterne i stillhet.
 *
 *   **Lenka krever innlogging som mottakeren** (`innloggetMottaker` i
 *   lib/utsending-token.js), og den ene regelen brukes både av valider-ruta
 *   og av innsendingen.
 *
 *   **Svaret er en vanlig innsending.** `erEksternInnsender` (lib/innsendertype.js)
 *   sier nei for en innlogget mottaker, og regelen står ett sted — de fire
 *   kopiene den hadde er borte. Merket `Utsending_Innlogget` settes av
 *   serveren, aldri av klienten.
 *
 *   **E-posten sier at mottakeren logger inn.**
 *
 * Kjøres med:  node api/test/utsending-innlogget.test.js
 */
const fs = require('fs');
const path = require('path');
const { utenKommentarer } = require('../../scripts/test-kilde.js');

let ok = 0, feil = 0;
function sjekk(navn, faktisk, forventet) {
    const a = JSON.stringify(faktisk), b = JSON.stringify(forventet);
    if (a === b) ok++;
    else { feil++; console.log(`FEIL  ${navn}\n      fikk      ${a}\n      forventet ${b}`); }
}
const les = (...d) => fs.readFileSync(path.join(__dirname, '..', '..', ...d), 'utf8');

const { klassifiser } = require('../src/lib/utsending-mottakertype');
const { innloggetMottaker } = require('../src/lib/utsending-token');
const { erEksternInnsender } = require('../src/lib/innsendertype');
const epostMaler = require('../src/lib/epost-maler');

(async () => {
    // ---------- 1. klassifiseringen ----------
    {
        let lastet = 0;
        const kilder = {
            ansatte: async () => { lastet++; return new Set(['ansatt@fhs.no']); },
            studenter: async () => { lastet++; return new Set(['student@fhs.no']); }
        };
        const k = await klassifiser([' Ansatt@FHS.no ', 'student@fhs.no', 'ola@gmail.com', '+4799999999', '', 'ola@gmail.com'], kilder);
        sjekk('ansatt og student logger inn, resten er eksterne, nøklet i små bokstaver', [...k.entries()],
            [['ansatt@fhs.no', true], ['student@fhs.no', true], ['ola@gmail.com', false], ['+4799999999', false]]);
        sjekk('registrene lastes én gang per batch, ikke per mottaker', lastet, 2);
        lastet = 0;
        sjekk('bare mobilnumre: ingen oppslag', [[...(await klassifiser(['+4799999999'], kilder)).values()], lastet], [[false], 0]);
        sjekk('tom liste: tomt svar', (await klassifiser([], kilder)).size, 0);
        let kastet = null;
        try { await klassifiser(['a@x.no'], { ansatte: async () => new Set(), studenter: async () => { throw new Error('FS nede'); } }); }
        catch (e) { kastet = e.message; }
        sjekk('et feilet oppslag kastes', kastet, 'FS nede');

        // Kildene er de ekte registrene: HR på e-post, FS på UPN.
        const kilde = utenKommentarer(les('api', 'src', 'lib', 'utsending-mottakertype.js'));
        sjekk('ansatte fra hr-storage.hentAnsatte, på Epost', /require\('\.\/hr-storage'\)\.hentAnsatte\(\)\)[\s\S]*a\?\.Epost/.test(kilde), true);
        sjekk('studenter fra emner-storage.hentStudentUpner', /require\('\.\/emner-storage'\)\.hentStudentUpner\(\)/.test(kilde), true);
        sjekk('hentStudentUpner leser RowKey, som er UPN-en i EmneStudenter',
            /hentStudentUpner[\s\S]{0,400}select: \['RowKey'\][\s\S]{0,200}row\.rowKey/.test(utenKommentarer(les('api', 'src', 'lib', 'emner-storage.js'))), true);
    }

    // ---------- 2. lenka krever innlogging som mottakeren ----------
    {
        const inne = { Mottaker: 'kari@fhs.no', Innlogging: true };
        sjekk('ekstern rad: tokenet er nok', innloggetMottaker({ Mottaker: 'ola@gmail.com' }, ''), { ok: true, upn: null });
        sjekk('ekstern rad med innlogget bruker: upn brukes ikke', innloggetMottaker({ Mottaker: 'ola@gmail.com', Innlogging: false }, 'per@fhs.no'), { ok: true, upn: null });
        sjekk('innlogget rad uten innlogging: 401', [innloggetMottaker(inne, '').ok, innloggetMottaker(inne, '').status], [false, 401]);
        const feilPerson = innloggetMottaker(inne, 'per@fhs.no');
        sjekk('innlogget som en annen: 403, med begge navn', [feilPerson.status, /kari@fhs\.no/.test(feilPerson.melding), /per@fhs\.no/.test(feilPerson.melding)], [403, true, true]);
        sjekk('innlogget som mottakeren, store bokstaver: slipper gjennom', innloggetMottaker(inne, ' Kari@FHS.no'), { ok: true, upn: 'kari@fhs.no' });
        sjekk('bare ekte true krever innlogging', ['true', 1, null].map(v => innloggetMottaker({ Mottaker: 'k@x', Innlogging: v }, '').ok), [true, true, true]);

        const ut = utenKommentarer(les('api', 'src', 'functions', 'utsending.js'));
        const valider = ut.slice(ut.indexOf("app.http('utsendingValider'"), ut.indexOf("app.http('utsendingPurre'"));
        sjekk('valider-ruta bruker regelen', /utsendingToken\.innloggetMottaker\(post, hentInnloggetUpn\(request\)\)/.test(valider), true);
        sjekk('… før «allerede besvart»', valider.indexOf('innloggetMottaker') < valider.indexOf('alleredeBesvart'), true);
        sjekk('… og Ansatte-data bare med den innloggede mottakeren', /hentOgSettFasteData\(\s*st\.JSON,[\s\S]*?,\s*upn,/.test(valider), true);

        const sk = utenKommentarer(les('api', 'src', 'functions', 'skjemaer.js'));
        sjekk('innsendingen bruker regelen', /utsendingToken\.innloggetMottaker\(post, upn\)/.test(sk), true);
        sjekk('… før «allerede besvart»', sk.indexOf('innloggetMottaker(post, upn)') < sk.indexOf("'Denne lenken er allerede besvart'"), true);
    }

    // ---------- 3. svaret er en vanlig innsending ----------
    {
        sjekk('OTP: ekstern', erEksternInnsender({ EksternInnsender: true }), true);
        sjekk('utsendingslenke: ekstern', erEksternInnsender({ Utsending_BatchId: 'b' }), true);
        sjekk('utsendingslenke, innlogget mottaker: ikke ekstern', erEksternInnsender({ Utsending_BatchId: 'b', Utsending_Innlogget: true }), false);
        sjekk('… men OTP vinner', erEksternInnsender({ EksternInnsender: true, Utsending_BatchId: 'b', Utsending_Innlogget: true }), true);
        sjekk('innlogget innsender: ikke ekstern', erEksternInnsender({}), false);
        sjekk('bare ekte true teller som innlogget', erEksternInnsender({ Utsending_BatchId: 'b', Utsending_Innlogget: 'true' }), true);

        // Én regel, ett sted: ingen kopi av uttrykket igjen i api/src.
        const kopier = [];
        const gå = (d) => {
            for (const n of fs.readdirSync(d, { withFileTypes: true })) {
                const p = path.join(d, n.name);
                if (n.isDirectory()) gå(p);
                else if (n.name.endsWith('.js') && n.name !== 'innsendertype.js'
                    && /EksternInnsender === true \|\| !!\w+\??\.Utsending_BatchId/.test(utenKommentarer(fs.readFileSync(p, 'utf8')))) {
                    kopier.push(path.relative(path.join(__dirname, '..'), p));
                }
            }
        };
        gå(path.join(__dirname, '..', 'src'));
        sjekk('ingen egen kopi av regelen utenfor innsendertype.js', kopier, []);
        for (const f of ['lib/innsenders-leder.js', 'lib/feltperson.js', 'functions/skjemaer.js']) {
            sjekk(`${f} bruker erEksternInnsender`, /erEksternInnsender\(/.test(les('api', 'src', ...f.split('/'))), true);
        }
        sjekk('ekstern-auth eksporterer den samme funksjonen',
            require('../src/lib/ekstern-auth').erEksternInnsender, erEksternInnsender);

        const sk = utenKommentarer(les('api', 'src', 'functions', 'skjemaer.js'));
        sjekk('merket settes av serveren, og fjernes ellers',
            /if \(utsendingAuth\?\.innlogget \|\| eksisterende\?\.Utsending_Innlogget === true\) skjemaData\.Utsending_Innlogget = true;\s*else delete skjemaData\.Utsending_Innlogget;/.test(sk), true);
        sjekk('… ETTER at klientens body er spredd inn',
            sk.indexOf('...body,') < sk.indexOf('skjemaData.Utsending_Innlogget = true'), true);
        sjekk('en innlogget mottaker får navnet slått opp',
            /const somEkstern = !!eksternAuth \|\| !!sakAuth \|\| \(!!utsendingAuth && !utsendingAuth\.innlogget\);/.test(sk), true);
    }

    // ---------- 4. e-posten ----------
    {
        const post = { skjemanavn: 'Evaluering', url: 'https://x/index.html?utsending=t' };
        sjekk('innlogget: e-posten sier at man logger inn',
            /logger inn med jobb- eller studentkontoen/.test(epostMaler.utsending({ ...post, innlogging: true }).html), true);
        sjekk('… også i purringen', /logger inn/.test(epostMaler.purring({ ...post, innlogging: true }).html), true);
        sjekk('ekstern: ingen slik linje', /logger inn/.test(epostMaler.utsending(post).html), false);
        sjekk('mottakerposten bærer merket fra raden',
            /innlogging: k\.Innlogging === true/.test(utenKommentarer(les('api', 'src', 'lib', 'utsending-jobb.js'))), true);
    }

    console.log(`\n${ok} OK, ${feil} feil`);
    process.exit(feil ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
