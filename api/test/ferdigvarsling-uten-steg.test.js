/**
 * Ferdigvarslingen sendes også for skjematyper uten behandlingssteg.
 *
 * Fram til 26.11.2026 ble den holdt tilbake når skjematypen ikke hadde
 * steg, med kvitteringens Kopi som kanalen der. Editoren lot den likevel
 * slås på, uten å si fra, og den som hadde slått den på fikk ingenting.
 *
 * Testen leser innsendingsveien i skjemaer.js og krever at
 * ferdigvarslingen bare avhenger av at skjemaet ble ferdig ved innsending.
 * `sendFerdigVarsling` sjekker selv om den er slått på.
 *
 * Kjøres med:  node api/test/ferdigvarsling-uten-steg.test.js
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

const kilde = utenKommentarer(fs.readFileSync(path.join(__dirname, '..', 'src', 'functions', 'skjemaer.js'), 'utf8'));
const start = kilde.indexOf('const bleFerdigVedInnsending');
const blokk = kilde.slice(start, kilde.indexOf('startBakgrunnsjobb', start));
sjekk('innsendingsveien finnes', start > 0 && blokk.length > 0, true);

const m = /\.\.\.\(([^?]+)\?\s*\[varsling\.sendFerdigVarsling\(/.exec(blokk);
sjekk('ferdigvarslingen sendes ved innsending', !!m, true);
sjekk('og vilkåret er bare at skjemaet ble ferdig', (m?.[1] || '').trim(), 'bleFerdigVedInnsending');

// ---------- plassholderne i ferdigvarslingen (02.12.2026) ----------
//
// «Resultatet av søknaden er $beslutning» kom fram som «… er .»: konteksten
// ble bygget uten utfallet. Kjøres gjennom den ekte erstattPlassholdere.
{
    const v = require('../src/lib/varsling');
    const { erstattPlassholdere } = require('../src/lib/placeholder');
    const VALG = [{ Nummer: 1, Tekst: 'Innvilget' }, { Nummer: 2, Tekst: 'Avslått' }];
    const sak = { Skjema_id: '31', Skjematype_id: '45', Innsender_Epost: 'per@fhs.no', Behandling: [
        { Steg: 1, Stegnavn: 'Leder', Beslutning: 2, Beslutningsvalg: VALG, BehandletAv: 'kari@fhs.no', Kommentar: 'Mangler dokumentasjon' },
        { Steg: 2, Stegnavn: 'Bare ved innvilgelse', Beslutning: 5, BehandletAv: 'system' }
    ] };
    const tekst = '$skjemanavn ($skjema_id): $beslutning på $stegnavn. $kommentar';
    const ut = erstattPlassholdere(tekst, v._ferdigKontekst(sak, { Skjema_navn: 'Fraværssøknad' }, 'https://x'));
    sjekk('$beslutning, $stegnavn og $kommentar fylles inn', ut.startsWith('Fraværssøknad (31): Avslått på Leder.'), true);
    sjekk('kommentaren er med', /Mangler dokumentasjon/.test(ut), true);
    sjekk('ingen plassholder står igjen', /\$\w/.test(ut), false);

    // Uten behandlingssteg finnes det ingen beslutning — tomt, ikke «undefined».
    const utenSteg = erstattPlassholdere('[$beslutning][$stegnavn]',
        v._ferdigKontekst({ Skjema_id: '1' }, { Skjema_navn: 'X' }, 'https://x'));
    sjekk('uten steg: tomt', utenSteg, '[][]');

    // Utsendingen bruker konteksten — ikke en egen byggKontekst uten utfall.
    const vk = utenKommentarer(fs.readFileSync(path.join(__dirname, '..', 'src', 'lib', 'varsling.js'), 'utf8'));
    const send = vk.slice(vk.indexOf('async function sendFerdigVarsling'), vk.indexOf('async function sendSamtaleVarsling'));
    sjekk('sendFerdigVarsling bruker ferdigKontekst', /const kontekst = ferdigKontekst\(skjema, skjematype, lenke\);/.test(send), true);
}

// Om den er slått på, avgjør sendFerdigVarsling selv — den skal ikke sende
// når Aktiv ikke er true.
const varsling = require('../src/lib/varsling');
varsling.sendFerdigVarsling({ Skjema_id: '1', Skjematype_id: '9' }, { Ferdigvarsling: { Aktiv: false } })
    .then((r) => {
        sjekk('avslått ferdigvarsling sendes ikke', r.status, 'hoppet-over');
        return varsling.sendFerdigVarsling({ Skjema_id: '1', Skjematype_id: '9' }, {});
    })
    .then((r) => {
        sjekk('manglende ferdigvarsling sendes ikke', r.status, 'hoppet-over');
        console.log(`\n${ok} OK, ${feil} feil`);
        process.exit(feil ? 1 : 0);
    })
    .catch((e) => { console.log('FEIL  testen kastet:', e.message); process.exit(1); });
