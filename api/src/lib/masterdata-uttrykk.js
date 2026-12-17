/**
 * Uttrykksspråket i demonstratoren for masterdatakatalogen.
 *
 * DEMONSTRATOR — brukes bare av `functions/masterdata-demo.js`. Ingen
 * eksisterende flyt (FasteData, oppslag, utsending) leser herfra. Se
 * docs/FORSLAG-MASTERDATAKATALOG.md.
 *
 * Ett språk for filtre på alle masterdatatyper, i stedet for én
 * spesialnotasjon per datakilde:
 *
 *   Emnekode = "BAING100" og Termin >= "26H"
 *   person.AvdelingObjid.Navn inneholder "Krigsskolen"
 *   Laerere = $bruker                      (brukeren er lærer på emnet)
 *   Emner = {1-01}                        (studenten tar emnet i felt 1-01)
 *   AvdelingObjid = $bruker.AvdelingObjid (samme avdeling som meg)
 *   ikke (Land = "NO" eller Land = "SE")
 *
 * Operander:
 *   Felt, type.Felt, Felt.Felt …   — felt på posten som prøves. Et felt som
 *                                    `refererer` en annen type kan følges med
 *                                    punktum: AvdelingObjid.Navn.
 *   $bruker, $bruker.Felt          — den innloggede, som post av typen person.
 *                                    $bruker alene er nøkkelen (e-posten).
 *   {ref}, {ref}.Felt              — verdien i skjemafeltet ref. Har feltet en
 *                                    masterdatatype, kan posten følges videre.
 *   "tekst", 42                    — konstanter.
 *
 * Operatorer: = != < <= > >= inneholder starter. Sammenligning skiller ikke
 * store og små bokstaver. Er en side en liste, holder det at ett element
 * passer: `Laerere = $bruker` er sann når brukeren er én av lærerne.
 * `!=` er nøyaktig `ikke (=)`. En tom side gir usann for alt unntatt `!=`.
 *
 * Maler (standardvisning): «{Emnekode}-{Versjonskode} {EmneNavn} ({Termin})». I en
 * mal er `{…}` en sti på posten, ikke et skjemafelt. Tomme parenteser og
 * doble mellomrom ryddes bort.
 */

const OPERATORER = ['<=', '>=', '!=', '=', '<', '>', 'inneholder', 'starter'];
const NOKKELORD = new Set(['og', 'eller', 'ikke', 'inneholder', 'starter']);

class Uttrykksfeil extends Error {
    constructor(melding, pos) {
        super(pos === undefined ? melding : `${melding} (tegn ${pos + 1})`);
        this.pos = pos;
    }
}

// ── Leksikalsk ──────────────────────────────────────────────────────────

function tokeniser(tekst) {
    const s = String(tekst ?? '');
    const ut = [];
    let i = 0;
    while (i < s.length) {
        const c = s[i];
        if (/\s/.test(c)) { i++; continue; }
        const start = i;
        if (c === '(' || c === ')') { ut.push({ t: c, pos: start }); i++; continue; }
        if (c === '.') { ut.push({ t: '.', pos: start }); i++; continue; }
        if (c === '"' || c === "'") {
            let v = '';
            i++;
            while (i < s.length && s[i] !== c) {
                if (s[i] === '\\' && i + 1 < s.length) i++;
                v += s[i++];
            }
            if (i >= s.length) throw new Uttrykksfeil('Tekst uten avsluttende anførselstegn', start);
            i++;
            ut.push({ t: 'tekst', v, pos: start });
            continue;
        }
        if (c === '{') {
            const slutt = s.indexOf('}', i);
            if (slutt < 0) throw new Uttrykksfeil('Skjemafelt uten avsluttende }', start);
            const ref = s.slice(i + 1, slutt).trim();
            if (!ref) throw new Uttrykksfeil('Tomt skjemafelt {}', start);
            ut.push({ t: 'ref', v: ref, pos: start });
            i = slutt + 1;
            continue;
        }
        const op = ['<=', '>=', '!=', '=', '<', '>'].find(o => s.startsWith(o, i));
        if (op) { ut.push({ t: 'op', v: op, pos: start }); i += op.length; continue; }
        if (/[0-9-]/.test(c) && /^-?\d+(?:[.,]\d+)?(?![\wæøåÆØÅ])/.test(s.slice(i))) {
            const m = s.slice(i).match(/^-?\d+(?:[.,]\d+)?/)[0];
            ut.push({ t: 'tall', v: Number(m.replace(',', '.')), pos: start });
            i += m.length;
            continue;
        }
        if (c === '$' || /[A-Za-zÆØÅæøå_]/.test(c)) {
            let j = i + 1;
            while (j < s.length && /[\wÆØÅæøå]/.test(s[j])) j++;
            const ord = s.slice(i, j);
            i = j;
            const lite = ord.toLowerCase();
            if (lite === 'og' || lite === 'eller' || lite === 'ikke') ut.push({ t: lite, pos: start });
            else if (lite === 'inneholder' || lite === 'starter') ut.push({ t: 'op', v: lite, pos: start });
            else ut.push({ t: 'navn', v: ord, pos: start });
            continue;
        }
        throw new Uttrykksfeil(`Uventet tegn «${c}»`, start);
    }
    return ut;
}

// ── Syntaks ─────────────────────────────────────────────────────────────
// eller := og ('eller' og)* ; og := ikke ('og' ikke)* ;
// ikke := 'ikke' ikke | '(' eller ')' | operand OP operand

function parse(tekst) {
    const tok = tokeniser(tekst);
    if (tok.length === 0) return null;
    let p = 0;
    const se = () => tok[p];
    const ta = (t) => {
        const x = tok[p];
        if (!x || x.t !== t) {
            throw new Uttrykksfeil(x ? `Ventet ${t}, fant «${x.v ?? x.t}»` : `Ventet ${t}, men uttrykket sluttet`, x?.pos);
        }
        p++;
        return x;
    };

    function eller() {
        const ledd = [og()];
        while (se()?.t === 'eller') { p++; ledd.push(og()); }
        return ledd.length === 1 ? ledd[0] : { type: 'eller', ledd };
    }
    function og() {
        const ledd = [ikke()];
        while (se()?.t === 'og') { p++; ledd.push(ikke()); }
        return ledd.length === 1 ? ledd[0] : { type: 'og', ledd };
    }
    function ikke() {
        if (se()?.t === 'ikke') { p++; return { type: 'ikke', ledd: ikke() }; }
        if (se()?.t === '(') {
            p++;
            const indre = eller();
            ta(')');
            return indre;
        }
        const venstre = operand();
        const op = ta('op');
        const hoyre = operand();
        return { type: 'sml', op: op.v, venstre, hoyre };
    }
    function sti() {
        const deler = [];
        while (se()?.t === '.') { p++; deler.push(ta('navn').v); }
        return deler;
    }
    function operand() {
        const x = se();
        if (!x) throw new Uttrykksfeil('Ventet en verdi, men uttrykket sluttet');
        if (x.t === 'tekst' || x.t === 'tall') { p++; return { type: 'konst', verdi: x.v }; }
        if (x.t === 'ref') { p++; return { type: 'ref', ref: x.v, sti: sti(), pos: x.pos }; }
        if (x.t === 'navn') {
            p++;
            if (x.v === '$bruker') return { type: 'bruker', sti: sti(), pos: x.pos };
            if (x.v.startsWith('$')) throw new Uttrykksfeil(`Ukjent variabel ${x.v}`, x.pos);
            return { type: 'felt', sti: [x.v, ...sti()], pos: x.pos };
        }
        throw new Uttrykksfeil(`Ventet en verdi, fant «${x.v ?? x.t}»`, x.pos);
    }

    const tre = eller();
    if (p < tok.length) throw new Uttrykksfeil(`Uventet «${tok[p].v ?? tok[p].t}» etter uttrykket`, tok[p].pos);
    return tre;
}

// ── Stier mot katalogen ─────────────────────────────────────────────────

/**
 * Følg en sti fra en post av typen `type`. Svarer alltid med en liste av
 * verdier (tom når noe mangler), slik at lister og enkeltverdier behandles
 * likt i sammenligningen.
 *
 * `kontekst.katalog.typer[navn].felt[]` og `kontekst.oppslag(type, nokkel)`.
 */
function folgSti(post, type, sti, kontekst) {
    let verdier = post === null || post === undefined ? [] : [post];
    let gjeldende = type;
    for (let i = 0; i < sti.length; i++) {
        const def = feltDef(kontekst.katalog, gjeldende, sti[i]);
        if (!def) return [];
        const neste = [];
        for (const p of verdier) {
            const v = p?.[def.feltnavn];
            for (const x of Array.isArray(v) ? v : [v]) {
                if (x !== undefined && x !== null && x !== '') neste.push(x);
            }
        }
        const sist = i === sti.length - 1;
        if (sist) return neste;
        // Et felt uten `refererer` gir ingen poster å gå videre fra
        // (oppslag på typen undefined), og valider() avviser stien først.
        verdier = neste.map(n => kontekst.oppslag(def.refererer, n)).filter(Boolean);
        gjeldende = def.refererer;
    }
    return verdier;
}

function feltDef(katalog, type, feltnavn) {
    const t = katalog?.typer?.[type];
    if (!t) return null;
    const lite = String(feltnavn).toLowerCase();
    return t.felt.find(f => f.feltnavn.toLowerCase() === lite) || null;
}

/**
 * Sjekk et uttrykk mot katalogen uten å kjøre det: ukjente felt, stier som
 * fortsetter forbi et felt uten `refererer`, og skjemafelt uten type som
 * følges videre. Gir en liste feilmeldinger (tom = gyldig).
 *
 * `felttyper`: { ref: masterdatatype | null } for skjemafeltene uttrykket kan
 * peke på. Uten oppføring godtas `{ref}` alene, men ikke `{ref}.Felt`.
 */
function valider(tre, type, katalog, { felttyper = {} } = {}) {
    const feil = [];
    const sjekkSti = (start, sti, hvor) => {
        let t = start;
        for (let i = 0; i < sti.length; i++) {
            const def = feltDef(katalog, t, sti[i]);
            if (!def) { feil.push(`${hvor}: typen ${t} har ikke feltet ${sti[i]}`); return; }
            if (i < sti.length - 1) {
                if (!def.refererer) { feil.push(`${hvor}: ${t}.${def.feltnavn} peker ikke til en annen type`); return; }
                t = def.refererer;
            }
        }
    };
    const operand = (o) => {
        if (o.type === 'felt') {
            const sti = o.sti[0] === type && o.sti.length > 1 ? o.sti.slice(1) : o.sti;
            sjekkSti(type, sti, o.sti.join('.'));
        } else if (o.type === 'bruker') {
            if (!katalog.typer.person) feil.push('$bruker: katalogen har ingen type person');
            else sjekkSti('person', o.sti, ['$bruker', ...o.sti].join('.'));
        } else if (o.type === 'ref' && o.sti.length) {
            const t = felttyper[o.ref];
            if (!t) feil.push(`{${o.ref}}.${o.sti.join('.')}: skjemafeltet har ingen masterdatatype`);
            else sjekkSti(t, o.sti, `{${o.ref}}.${o.sti.join('.')}`);
        }
    };
    const gaa = (n) => {
        if (!n) return;
        if (n.type === 'og' || n.type === 'eller') n.ledd.forEach(gaa);
        else if (n.type === 'ikke') gaa(n.ledd);
        else { operand(n.venstre); operand(n.hoyre); }
    };
    if (!katalog?.typer?.[type]) feil.push(`Ukjent type ${type}`);
    else gaa(tre);
    return feil;
}

/**
 * Typene et uttrykk må ha data for: typen selv, hver type en sti går gjennom,
 * person for $bruker og typen til hvert skjemafelt som følges. Så slipper en
 * spørring på land å lese alle ansatte.
 */
function brukteTyper(tre, type, katalog, { felttyper = {}, stier = [] } = {}) {
    const ut = new Set([type]);
    const gjennom = (start, sti) => {
        let t = start;
        ut.add(t);
        for (let i = 0; i < sti.length - 1; i++) {
            const def = feltDef(katalog, t, sti[i]);
            if (!def?.refererer) return;
            t = def.refererer;
            ut.add(t);
        }
    };
    const operand = (o) => {
        if (o.type === 'felt') gjennom(type, o.sti[0] === type && o.sti.length > 1 ? o.sti.slice(1) : o.sti);
        else if (o.type === 'bruker' && o.sti.length) gjennom('person', o.sti);
        else if (o.type === 'ref' && o.sti.length && felttyper[o.ref]) gjennom(felttyper[o.ref], o.sti);
    };
    const gaa = (n) => {
        if (!n) return;
        if (n.type === 'og' || n.type === 'eller') n.ledd.forEach(gaa);
        else if (n.type === 'ikke') gaa(n.ledd);
        else { operand(n.venstre); operand(n.hoyre); }
    };
    gaa(tre);
    for (const sti of stier) operand({ type: 'felt', sti });
    return [...ut].filter(t => katalog?.typer?.[t]);
}

// ── Evaluering ──────────────────────────────────────────────────────────

function verdierFor(o, post, type, k) {
    if (o.type === 'konst') return [o.verdi];
    if (o.type === 'felt') {
        const sti = o.sti[0] === type && o.sti.length > 1 ? o.sti.slice(1) : o.sti;
        return folgSti(post, type, sti, k);
    }
    if (o.type === 'bruker') {
        if (!k.bruker) return [];
        if (o.sti.length === 0) return [k.bruker];
        return folgSti(k.oppslag('person', k.bruker), 'person', o.sti, k);
    }
    if (o.type === 'ref') {
        const f = k.felt?.[o.ref];
        const rå = f && typeof f === 'object' && !Array.isArray(f) ? f.verdi : f;
        const verdier = (Array.isArray(rå) ? rå : [rå]).filter(v => v !== undefined && v !== null && v !== '');
        if (o.sti.length === 0) return verdier;
        const ftype = f?.type;
        if (!ftype) return [];
        return verdier.flatMap(v => folgSti(k.oppslag(ftype, v), ftype, o.sti, k));
    }
    return [];
}

const norm = (v) => String(v).trim().toLowerCase();
const somTall = (v) => (typeof v === 'number' ? v : (/^-?\d+(?:[.,]\d+)?$/.test(String(v).trim()) ? Number(String(v).trim().replace(',', '.')) : NaN));

// En termin («26V», «26H») sorterer på år og så vår før høst — som tekst
// ville 26H komme før 26V. Formatet `termin` i katalogen er denne formen.
const TERMIN = /^(\d{2})([VH])$/i;
const terminTall = (v) => { const m = String(v).trim().match(TERMIN); return m ? Number(m[1]) * 2 + (m[2].toUpperCase() === 'H' ? 1 : 0) : NaN; };

function sammenlign(a, b) {
    const ta = terminTall(a), tb = terminTall(b);
    if (!Number.isNaN(ta) && !Number.isNaN(tb)) return ta - tb;
    const x = somTall(a), y = somTall(b);
    if (!Number.isNaN(x) && !Number.isNaN(y)) return x - y;
    return norm(a).localeCompare(norm(b), 'nb');
}

function enPar(op, a, b) {
    switch (op) {
        case '=': return norm(a) === norm(b);
        case '<': return sammenlign(a, b) < 0;
        case '<=': return sammenlign(a, b) <= 0;
        case '>': return sammenlign(a, b) > 0;
        case '>=': return sammenlign(a, b) >= 0;
        case 'inneholder': return norm(a).includes(norm(b));
        case 'starter': return norm(a).startsWith(norm(b));
        default: throw new Uttrykksfeil(`Ukjent operator ${op}`);
    }
}

/**
 * Er uttrykket sant for posten? `tre` er resultatet av parse(); null betyr
 * «ingen filter» og gir sann.
 *
 * kontekst: { katalog, oppslag(type, nokkel) → post|null, bruker?: epost,
 *             felt?: { ref: verdi | { verdi, type } } }
 */
function evaluer(tre, post, type, kontekst) {
    if (!tre) return true;
    switch (tre.type) {
        case 'og': return tre.ledd.every(l => evaluer(l, post, type, kontekst));
        case 'eller': return tre.ledd.some(l => evaluer(l, post, type, kontekst));
        case 'ikke': return !evaluer(tre.ledd, post, type, kontekst);
        case 'sml': {
            if (tre.op === '!=') return !evaluer({ ...tre, op: '=' }, post, type, kontekst);
            const a = verdierFor(tre.venstre, post, type, kontekst);
            const b = verdierFor(tre.hoyre, post, type, kontekst);
            return a.some(x => b.some(y => enPar(tre.op, x, y)));
        }
        default: throw new Uttrykksfeil(`Ukjent node ${tre.type}`);
    }
}

// ── Maler ───────────────────────────────────────────────────────────────

/**
 * Fyll en mal fra posten. `{Felt}` og `{Felt.Felt}` følger katalogen som
 * filtrene gjør; lister skrives med komma. Det som blir tomt, ryddes:
 * «BAING100- ()» blir «BAING100-».
 */
/** Stiene en mal nevner: «{Navn} ({AvdelingObjid.Navn})» → [['Navn'], ['AvdelingObjid','Navn']]. */
function malStier(mal) {
    return [...String(mal ?? '').matchAll(/\{([^{}]+)\}/g)].map(m => m[1].trim().split('.').map(x => x.trim()).filter(Boolean));
}

function fyllMal(mal, post, type, kontekst) {
    const ut = String(mal ?? '').replace(/\{([^{}]+)\}/g, (_, sti) => {
        const deler = sti.trim().split('.').map(s => s.trim()).filter(Boolean);
        const d = deler[0] === type && deler.length > 1 ? deler.slice(1) : deler;
        return folgSti(post, type, d, kontekst).map(String).join(', ');
    });
    return ut
        .replace(/\(\s*\)|\[\s*\]/g, '')
        .replace(/\s{2,}/g, ' ')
        .replace(/\s+([,)\]])/g, '$1')
        .replace(/[\s,–-]+$/, '')
        .trim();
}

module.exports = { parse, tokeniser, valider, evaluer, fyllMal, folgSti, feltDef, brukteTyper, sammenlign, malStier, Uttrykksfeil, OPERATORER, NOKKELORD };
