/**
 * Verktøylinja følger med nedover siden (22.12.2026: én linje med «☰ Meny»,
 * Vis alle / Skjul alle og Lagre).
 *
 * Skjemaeditoren er lang, og behovet for å lagre eller kollapse alt oppstår
 * nettopp når man har blad langt ned. Måtte man tilbake til toppen for å nå
 * knappen, var den ikke der da den trengtes.
 *
 * Tre ting testes, og to av dem går i stykker uten at noe sier fra:
 *
 *   **Bare ÉN linje flyter.** Før fløt Vis alle / Skjul alle i en egen
 *   stripe, og knappelinja ble liggende igjen. Kommer en ny sticky linje til,
 *   kjemper to striper om samme plass øverst på skjermen. Derfor en telling.
 *
 *   **Ingen forelder klipper.** `position: sticky` slutter å virke uten
 *   feilmelding i det en forelder får `overflow: hidden` eller `auto`.
 *   `.container` er den eneste forelderen mellom stripa og body, og den er
 *   derfor låst til `overflow: visible`.
 *
 *   **Stripa må dekke.** Bakgrunn og z-index: uten dem glir innholdet
 *   synlig under knappene i stedet for bak dem. Modalene ligger på 1000 og
 *   9999, og stripa skal bli under dem.
 *
 * Kjøres med:  node frontend/test/flytende-verktoylinje.test.js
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

const kode = utenKommentarer(fs.readFileSync(path.join(__dirname, '..', 'editor.html'), 'utf8'));
sjekk('editor.html ble lest', kode.length > 50000, true);

// ---------- regelen finnes ----------
const regel = /\.verktoylinje\s*\{([\s\S]*?)\}/.exec(kode);
sjekk('flytende-regelen finnes', !!regel, true);
const css = regel ? regel[1] : '';

sjekk('den fester seg', /position:\s*sticky/.test(css), true);
sjekk('til toppen', /top:\s*0/.test(css), true);
sjekk('den har bakgrunn', /background:\s*var\(--bg-container\)/.test(css), true);

// ---------- bare én linje flyter ----------
{
    // Hver regel med position: sticky. Bare verktøylinja skal ha det.
    const sticky = [...kode.matchAll(/([^{}]+)\{([^}]*position:\s*sticky[^}]*)\}/g)].map(m => m[1].trim());
    sjekk('nøyaktig én regel er sticky, og det er verktøylinja', sticky, ['.verktoylinje']);
    sjekk('verktøylinja står én gang i markupen', [...kode.matchAll(/class="verktoylinje"/g)].length, 1);
    // Vis alle seksjoner inne i Seksjoner-panelet skal fortsatt finnes.
    sjekk('kollaps-linja i Seksjoner-panelet finnes', /class="kollaps-verktoy"/.test(kode), true);
    // Det som skal stå framme, står i linja — ikke i skuffen.
    const m = /const verktoylinje = `([\s\S]*?)`;/.exec(kode);
    const linje = m ? m[1] : '';
    for (const [navn, re] of [['Lagre', /onclick="lagre\(\)"/], ['lagringsstatusen', /id="lagre-status"/],
        ['Vis alle', /onclick="ekspanderAlt\(\)"/], ['Skjul alle', /onclick="kollapsAlt\(\)"/], ['menyknappen', /onclick="apneSkuff\(\)"/]]) {
        sjekk(`${navn} står i linja`, re.test(linje), true);
    }
}

// ---------- ingen forelder klipper ----------
{
    sjekk('containeren klipper ikke', /\.container \{ overflow: visible; \}/.test(kode), true);

    // Og ingen ANNEN regel setter overflow på .container. En sticky som
    // slutter å feste seg gir ingen feilmelding — bare en knapp som ikke er
    // der lenger.
    const containerRegler = [...kode.matchAll(/\.container\s*\{([^}]*)\}/g)].map(m => m[1]);
    const klipper = containerRegler.filter(r => /overflow[^:]*:\s*(hidden|auto|scroll|clip)/.test(r));
    sjekk('ingen container-regel klipper', klipper, []);
}

// ---------- under modalene ----------
{
    const z = /z-index:\s*(\d+)/.exec(css);
    sjekk('stripa har z-index', !!z, true);
    if (z) {
        const verdi = Number(z[1]);
        sjekk('den er over panelene', verdi > 0, true);
        // Modalene i denne fila ligger på 1000 og 9999. Havner stripa over
        // dem, legger den seg oppå dialogene.
        const modaler = [...kode.matchAll(/z-index:\s*(\d+)/g)]
            .map(m => Number(m[1]))
            .filter(v => v !== verdi);
        sjekk('fant modal-nivåene å sammenligne med', modaler.length > 0, true);
        sjekk('og stripa ligger under alle', modaler.every(m => m > verdi), true);
    }
}

// ---------- skuffen: samme tilgang som knappelinja hadde ----------
{
    const m = /function verktoy\(\) \{([\s\S]*?)\n        \}/.exec(kode);
    const v = m ? m[1] : '';
    sjekk('verktoy() finnes', v.length > 100, true);
    const punkt = (tekst) => (new RegExp(`(\\S+) && \\{[^}]*tekst: '${tekst}'`).exec(v) || [])[1] || 'alltid';
    sjekk('Vis skjema for alle', punkt('Vis skjema'), 'alltid');
    sjekk('Logikkart for alle', punkt('Logikkart'), 'alltid');
    sjekk('Test utfylling bare lagret', punkt('Test utfylling \\(lagret\\)'), 'lagret');
    sjekk('Sjekk oppsettet bare lagret', punkt('Sjekk oppsettet'), 'lagret');
    sjekk('Dupliser bare lagret', punkt('Dupliser'), 'lagret');
    sjekk('Importer med AI bare admin', punkt('Importer med AI…'), 'meg?.erAdmin');
    sjekk('«Kopier» heter «Dupliser»', /tekst: 'Kopier'/.test(v), false);
    sjekk('lagret er eksisterendeId', /const lagret = !!eksisterendeId;/.test(v), true);
    const bygg = (/function byggSkuff\(\) \{([\s\S]*?)\n        \}/.exec(kode) || [])[1] || '';
    sjekk('Slett bare for lagret skjematype', /if \(eksisterendeId\) \{\s*grupper\.push\([^)]*aapneSlettModal/.test(bygg), true);
    sjekk('Slett står sist', bygg.lastIndexOf('aapneSlettModal') > bygg.lastIndexOf('Gå til'), true);
}

// ---------- merket og flertallet ----------
{
    const f = /function antallAdvarsler\(n\) \{([^\n]*)\}/.exec(kode);
    sjekk('antallAdvarsler finnes', !!f, true);
    if (f) {
        const antallAdvarsler = new Function('n', f[1]);
        sjekk('1 advarsel', antallAdvarsler(1), '1 advarsel');
        sjekk('2 advarsler', antallAdvarsler(2), '2 advarsler');
    }
    sjekk('ingen «advarseler» igjen', /advarsel\$\{[^}]*'er'/.test(kode), false);
    sjekk('diagnosen oppdaterer merket', /sisteDiagnose = s;\s*oppdaterMenyMerke\(\);/.test(kode), true);
    sjekk('rendrer() bygger skuffen og merket', /byggSkuff\(\);\s*oppdaterMenyMerke\(\);\s*oppdaterLagreStatus\(\);/.test(kode), true);
}

// ---------- Ctrl+S ----------
sjekk('Ctrl+S / Cmd+S lagrer', /\(e\.ctrlKey \|\| e\.metaKey\)[^\n]*key\.toLowerCase\(\) === 's'[\s\S]{0,120}window\.lagre\(\)/.test(kode), true);

console.log(`\n${ok} OK, ${feil} feil`);
process.exit(feil ? 1 : 0);
