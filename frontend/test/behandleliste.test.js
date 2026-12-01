/**
 * Behandlelista på skjemaforsiden (punkt 113, 01.12.2026) og mobilheaderen
 * på utfyllingssiden (punkt 114).
 *
 * Kjøres med:  node frontend/test/behandleliste.test.js
 */
const fs = require('fs');
const path = require('path');
const { pathToFileURL } = require('url');

let ok = 0, feil = 0;
function sjekk(navn, faktisk, forventet) {
    const a = JSON.stringify(faktisk), b = JSON.stringify(forventet);
    if (a === b) ok++;
    else { feil++; console.log(`FEIL  ${navn}\n      fikk      ${a}\n      forventet ${b}`); }
}

const rot = path.join(__dirname, '..');

(async () => {
    const { behandleRader, visningstekst } = await import(pathToFileURL(path.join(rot, 'js', 'behandleliste.js')).href);

    // ---------- 113: rekkefølge og gruppering ----------
    const sak = (id, opprettet, steg) => ({ Skjema_id: id, Opprettet: opprettet, Aktive_steg: steg });
    const s1 = { Steg: 1, Stegnavn: 'Beslutt tiltak' };
    const s2 = { Steg: 2, Stegnavn: 'Produsere innkjøpsordre' };
    // Slik tabellen ga dem: saksnummer som tekst, #10 før #3.
    const inn = [
        sak('10', '2026-07-06T08:34:00Z', [s1]),
        sak('100', '2026-11-20T12:29:00Z', [s2]),
        sak('3', '2026-06-24T16:01:00Z', [s1]),
        sak('34', '2026-11-20T12:28:00Z', [s1, s2]),
        sak('7', '', [s2])
    ];
    inn[4].Sist_endret = '2026-01-01T00:00:00Z';
    const rader = behandleRader(inn);
    sjekk('gruppert på steg, eldste først innenfor steget',
        rader.map(r => `${r.steg}:#${r.sak.Skjema_id}`),
        ['1:#3', '1:#10', '1:#34', '2:#7', '2:#34', '2:#100']);
    sjekk('en sak med to steg står under begge', rader.filter(r => r.sak.Skjema_id === '34').length, 2);
    sjekk('uten Opprettet brukes Sist_endret', rader.find(r => r.sak.Skjema_id === '7').steg, 2);
    sjekk('første rad i hvert steg er merket', rader.map(r => r.nyttSteg), [true, false, false, true, false, false]);
    sjekk('knappeteksten er stegnavnet', rader[3].stegnavn, 'Produsere innkjøpsordre');
    sjekk('samme tidspunkt: lavt saksnummer først',
        behandleRader([sak('10', 'x', [s1]), sak('9', 'x', [s1])]).map(r => r.sak.Skjema_id), ['9', '10']);
    sjekk('steg uten navn får et', behandleRader([sak('1', 'x', [{ Steg: 3 }])])[0].stegnavn, 'Steg 3');
    sjekk('tom liste', behandleRader(undefined), []);

    sjekk('visningsfeltene, skilt som i registeret',
        visningstekst({ Visning: ['Data/elektrolab', ' fornying ', ''] }), 'Data/elektrolab · fornying');
    sjekk('uten visningsfelt: tom', visningstekst({}), '');

    // ---------- 113: forsiden bruker modulen ----------
    const forside = fs.readFileSync(path.join(rot, 'velgskjematype.html'), 'utf8');
    sjekk('forsiden importerer behandleliste.js', /import \{ behandleRader, visningstekst \} from '\.\/js\/behandleliste\.js'/.test(forside), true);
    sjekk('og sorterer med den', /behandleRader\(mineBeh\)/.test(forside), true);
    sjekk('knappen heter ikke lenger «Behandle»', />Behandle<\/a>/.test(forside), false);
    sjekk('stegteksten er borte fra raden', /`steg \$\{s\.Steg\}: \$\{s\.Stegnavn\}`/.test(forside), false);
    sjekk('datoen er opprettet', /formaterDato\(b\.Opprettet \|\| b\.Sist_endret\)/.test(forside), true);

    // ---------- 114: mobilheaderen ----------
    const utfylling = fs.readFileSync(path.join(rot, 'index.html'), 'utf8');
    const stil = (utfylling.match(/<style>([\s\S]*?)<\/style>/) || [])[1] || '';
    // Den generelle regelen, ikke bare varianten inne i mobilregelen — en løs
    // regex traff den og forble grønn da den generelle var borte.
    sjekk('.knapp.mini er definert', /\n {8}\.knapp\.mini \{[^}]*padding/.test(stil), true);
    const mobil = (stil.match(/@media \(max-width: 600px\) \{([\s\S]*?)\n        \}/) || [])[1] || '';
    sjekk('mobilregelen finnes', mobil.length > 0, true);
    sjekk('tittelen på egen rad', /grid-template-areas: "ikon merke" "tittel tittel"/.test(mobil), true);
    sjekk('ikon og tittel plasseres hver for seg', /\.tittelrad \{ display: contents; \}/.test(mobil), true);
    sjekk('mindre tittel', /#tittel \{[^}]*font-size: 1\.\d+em/.test(mobil), true);
    sjekk('elementene finnes i markupen',
        ['class="topplinje"', 'class="tittelrad"', 'id="tittel"', 'id="systemmerke-plass"', 'class="skjema-ikon"'].every(m => utfylling.includes(m)), true);

    console.log(`\n${ok} OK, ${feil} feil`);
    process.exit(feil ? 1 : 0);
})().catch(e => { console.log('TESTEN KRASJET:', e.stack); process.exit(1); });
