/**
 * Datakildefilteret i editoren kan hente verdien fra et felt over
 * (03.12.2026): «Studenter, Emne = emnet valgt i 2-01».
 *
 * Kjører den ekte byggDNFEditor mot en stubbet DOM som husker
 * hendelseslyttere, slik at valgene kan gjøres som en bruker gjør dem.
 *
 * Kjøres med:  node frontend/test/faste-data-feltvalg.test.js
 */
const path = require('path');
const { pathToFileURL } = require('url');

let ok = 0, feil = 0;
function sjekk(navn, faktisk, forventet) {
    const a = JSON.stringify(faktisk), b = JSON.stringify(forventet);
    if (a === b) ok++;
    else { feil++; console.log(`FEIL  ${navn}\n      fikk      ${a}\n      forventet ${b}`); }
}

function lagNode(tag = 'div') {
    const node = {
        tagName: String(tag).toUpperCase(),
        children: [], style: { cssText: '' }, dataset: {}, _lyttere: {},
        textContent: '', value: '', title: '', type: '', placeholder: '', selected: false,
        _klasser: new Set(),
        appendChild(b) { this.children.push(b); if (this.tagName === 'SELECT' && b.selected) this.value = b.value; return b; },
        addEventListener(t, f) { (this._lyttere[t] ||= []).push(f); },
        querySelector() { return null }, querySelectorAll() { return []; }, remove() {},
        set innerHTML(v) { if (v === '') this.children = []; },
        get innerHTML() { return ''; },
        classList: { add: (...n) => n.forEach(x => node._klasser.add(x)), remove() {}, contains: (x) => node._klasser.has(x) },
        utløs(t) { for (const f of (this._lyttere[t] || [])) f({ target: this }); }
    };
    return node;
}
global.document = { createElement: lagNode };

/** Alle noder i treet, dybde først. */
function alle(n, ut = []) { ut.push(n); for (const b of (n.children || [])) alle(b, ut); return ut; }
const selects = (rot) => alle(rot).filter(n => n.tagName === 'SELECT');
const tekster = (sel) => sel.children.map(o => o.textContent);

(async () => {
    const { byggDNFEditor } = await import(pathToFileURL(path.join(__dirname, '..', 'js', 'dnf-editor.js')).href);
    const DATAKILDER = [{ navn: 'Studenter', filtre: [{ navn: 'Emne', beskrivelse: 'Studenter på et emne' }] }];
    const FELT = [{ ref: 'f-emne-1', tekst: 'S1-F1: Emne' }, { ref: '1-2', tekst: 'S1-F2: Annet' }];

    // ---------- velg et felt som verdi ----------
    {
        const rot = lagNode();
        let lagret = null;
        byggDNFEditor(rot, { Datakilde: 'Studenter', EllerAv: [{ OgAv: [{ Kolonne: 'Emne', Operator: '=', Verdi: '' }] }] }, {
            modus: 'faste-data', datakilder: DATAKILDER, feltOptions: FELT, onEndring: (ny) => { lagret = ny; }
        });
        const verdiType = selects(rot).find(s => tekster(s).includes('et annet felt'));
        sjekk('valget «et annet felt» finnes', !!verdiType, true);
        verdiType.value = 'felt';
        verdiType.utløs('change');

        const feltSel = selects(rot).find(s => tekster(s).includes('S1-F1: Emne'));
        sjekk('feltene over tilbys', feltSel ? tekster(feltSel) : null, ['— felt —', 'S1-F1: Emne', 'S1-F2: Annet']);
        feltSel.value = 'f-emne-1';
        feltSel.utløs('change');
        sjekk('verdien lagres som referanse', lagret?.EllerAv?.[0]?.OgAv?.[0]?.Verdi, '{f-emne-1}');
        sjekk('ingen hjelpefelt lekker inn i definisjonen',
            Object.keys(lagret.EllerAv[0].OgAv[0]).sort(), ['Kolonne', 'Operator', 'Verdi']);
    }

    // ---------- en lagret referanse vises som felt ----------
    {
        const rot = lagNode();
        byggDNFEditor(rot, { Datakilde: 'Studenter', EllerAv: [{ OgAv: [{ Kolonne: 'Emne', Operator: '=', Verdi: '{1-2}' }] }] }, {
            modus: 'faste-data', datakilder: DATAKILDER, feltOptions: FELT, onEndring() {}
        });
        const feltSel = selects(rot).find(s => tekster(s).includes('S1-F2: Annet'));
        sjekk('lagret referanse: feltvelgeren vises', !!feltSel, true);
        sjekk('og riktig felt er valgt', feltSel?.children.find(o => o.selected)?.value, '1-2');
    }

    // ---------- en emnekode er en fast verdi ----------
    {
        const rot = lagNode();
        byggDNFEditor(rot, { Datakilde: 'Studenter', EllerAv: [{ OgAv: [{ Kolonne: 'Emne', Operator: '=', Verdi: 'MILM2301-1' }] }] }, {
            modus: 'faste-data', datakilder: DATAKILDER, feltOptions: FELT, onEndring() {}
        });
        const inp = alle(rot).find(n => n.tagName === 'INPUT' && n.value === 'MILM2301-1');
        sjekk('emnekode: tekstfelt med verdien', !!inp, true);
        sjekk('ingen feltvelger', selects(rot).some(s => tekster(s).includes('S1-F1: Emne')), false);
    }

    // ---------- en referanse til et felt som ikke finnes, synes ----------
    {
        const rot = lagNode();
        byggDNFEditor(rot, { Datakilde: 'Studenter', EllerAv: [{ OgAv: [{ Kolonne: 'Emne', Operator: '=', Verdi: '{f-borte-1}' }] }] }, {
            modus: 'faste-data', datakilder: DATAKILDER, feltOptions: FELT, onEndring() {}
        });
        sjekk('borte felt: sies fra', alle(rot).some(n => /finnes ikke: f-borte-1/.test(n.textContent)), true);
    }

    // ---------- «den som fyller ut» (04.12.2026) ----------
    const EMNER = [{ navn: 'Emner', filtre: [
        { navn: 'Termin', beskrivelse: 'Termin' },
        { navn: 'Student', beskrivelse: 'Emnene en student tar', person: true }
    ] }];
    const { INNLOGGET } = await import(pathToFileURL(path.join(__dirname, '..', 'js', 'faste-data-ref.js')).href);
    {
        // Velges et personfilter, foreslås den innloggede, også uten felt over.
        const rot = lagNode();
        let lagret = null;
        byggDNFEditor(rot, { Datakilde: 'Emner', EllerAv: [{ OgAv: [{ Kolonne: 'Termin', Operator: '=', Verdi: '' }] }] }, {
            modus: 'faste-data', datakilder: EMNER, feltOptions: [], onEndring: (ny) => { lagret = ny; }
        });
        sjekk('Termin: ikke tilbudt «den som fyller ut»',
            selects(rot).some(s => tekster(s).includes('den som fyller ut')), false);
        const filterSel = selects(rot).find(s => tekster(s).includes('Student'));
        filterSel.value = 'Student';
        filterSel.utløs('change');
        sjekk('personfilter: verdien blir den innloggede', lagret?.EllerAv?.[0]?.OgAv?.[0]?.Verdi, INNLOGGET);
        const typeSel = selects(rot).find(s => tekster(s).includes('den som fyller ut'));
        sjekk('og valget vises', typeSel?.children.find(o => o.selected)?.value, 'innlogget');
        sjekk('uten felt over: ikke «et annet felt»', tekster(typeSel), ['fast verdi', 'den som fyller ut']);

        // Bytte til fast verdi tømmer den; tilbake gir den igjen.
        typeSel.value = 'verdi';
        typeSel.utløs('change');
        sjekk('fast verdi: tom', lagret.EllerAv[0].OgAv[0].Verdi, '');
        const typeSel2 = selects(rot).find(s => tekster(s).includes('den som fyller ut'));
        typeSel2.value = 'innlogget';
        typeSel2.utløs('change');
        sjekk('tilbake: den innloggede', lagret.EllerAv[0].OgAv[0].Verdi, INNLOGGET);

        // Bytte til et filter som ikke tar en person, fjerner den.
        const filterSel2 = selects(rot).find(s => tekster(s).includes('Student'));
        filterSel2.value = 'Termin';
        filterSel2.utløs('change');
        sjekk('Termin: «den som fyller ut» går ut', lagret.EllerAv[0].OgAv[0].Verdi, '');
    }
    {
        // En lagret $upn vises som valget, ikke som teksten «$upn».
        const rot = lagNode();
        byggDNFEditor(rot, { Datakilde: 'Emner', EllerAv: [{ OgAv: [{ Kolonne: 'Student', Operator: '=', Verdi: INNLOGGET }] }] }, {
            modus: 'faste-data', datakilder: EMNER, feltOptions: FELT, onEndring() {}
        });
        const typeSel = selects(rot).find(s => tekster(s).includes('den som fyller ut'));
        sjekk('lagret: valget er satt', typeSel?.children.find(o => o.selected)?.value, 'innlogget');
        sjekk('og ingen tekstboks med «$upn»', alle(rot).some(n => n.tagName === 'INPUT' && n.value === INNLOGGET), false);
    }

    console.log(`\n${ok} OK, ${feil} feil`);
    process.exit(feil ? 1 : 0);
})().catch(e => { console.log('TESTEN KRASJET:', e.stack); process.exit(1); });
