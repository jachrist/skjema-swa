/**
 * Rolleeiere: andre enn admin forvalter utvalgte roller (10.12.2026,
 * `docs/VURDERING-ROLLEEIERE.md`).
 *
 * En rolleeier er en vanlig rad i `Rollemedlemskap`: rollen `Rolleeier`, med
 * rollenavnet som omfang. `Rolleeier(Veileder)` eier hele rollen `Veileder`,
 * i alle omfang. Bare admin utnevner eiere.
 *
 * ## Hva en eier kan
 *
 * - legge til og fjerne innehavere i rollene hen eier
 * - legge til omfang (ved å legge til en innehaver i et nytt omfang), og
 *   slette ett omfang om gangen
 * - importere fra Excel/CSV, når HVER rad i fila gjelder en rolle hen eier
 *
 * Ikke: opprette nye roller, slette en hel rolle, gi nytt navn, eller røre
 * rollene i `IKKE_DELEGERBARE`.
 *
 * ## Én regel, ett sted
 *
 * `forvalterSom` er den eneste sjekken de skrivende rutene i
 * `functions/roller.js` bruker. `api/test/rolleeier.test.js` leser ruta og
 * krever det, så neste rute som legges til, ikke kan glippe.
 */
const { erAdmin, hentInnloggetUpn } = require('./auth');

const ROLLEEIER = 'Rolleeier';

/**
 * Roller som aldri kan delegeres:
 *   Rolleeier    — ellers kan en eier gjøre seg til eier av flere roller
 *   Skjemaskaper — å eie den er å kunne gjøre folk til skjemaskapere
 */
const IKKE_DELEGERBARE = [ROLLEEIER, 'Skjemaskaper'];

/** Rollenavnene `upn` eier. Leser bare partisjonen `Rolleeier`. */
async function eideRoller(upn, roller = require('./roller-storage')) {
    if (!upn) return [];
    const eide = await roller.hentOmfangForBruker(ROLLEEIER, upn);
    return eide.filter(r => !IKKE_DELEGERBARE.includes(r)).sort((a, b) => a.localeCompare(b, 'nb'));
}

/**
 * Hvem forvalter rollen for denne forespørselen?
 *
 * @returns {Promise<'admin'|'eier'|null>} `admin` vinner. `eier` bare for en
 *          rolle utenfor IKKE_DELEGERBARE som innloggede eier. Ellers null.
 */
async function forvalterSom(request, rolle, roller = require('./roller-storage')) {
    if (erAdmin(request)) return 'admin';
    const navn = String(rolle || '').trim();
    if (!navn) return null;
    // IKKE_DELEGERBARE sjekkes i eideRoller: en eierrad for dem gir ingenting.
    const upn = hentInnloggetUpn(request);
    if (!upn) return null;
    return (await eideRoller(upn, roller)).includes(navn) ? 'eier' : null;
}

/**
 * Radene i en importfil som gjelder roller innloggede IKKE eier.
 * Tom liste betyr at eieren kan importere fila.
 */
function utenforEierskap(rader, eide) {
    const sett = new Set(eide);
    return rader.filter(r => !sett.has(String(r.Rolle || '').trim()));
}

/**
 * Rollene slik eiersiden viser dem: omfang med innehavere, Team-koblinger,
 * og hvor rollen brukes (skjematyper og rapporter).
 *
 * «Brukes i» bruker `nevnerRolle` fra omdøpingen — samme regel for hva et
 * rollefelt er, ingen kopi.
 */
async function beskrivRoller(eide, deps = {}) {
    const {
        roller = require('./roller-storage'),
        grupper = require('./rollegruppe-storage'),
        skjematyper = require('./skjema-storage'),
        rapporter = require('./rapport-storage'),
        nevnerRolle = require('./rolle-omdoping-kjoring').nevnerRolle
    } = deps;
    const alleTyper = await skjematyper.hentAlleSkjematyper();
    const alleRapporter = await rapporter.hentAlleRapporttyper();
    const alleGrupper = await grupper.hentAlle();
    const ut = [];
    for (const rolle of eide) {
        const omfang = new Map();
        for (const i of await roller.hentInnehavere(rolle)) {
            if (!omfang.has(i.Omfang)) omfang.set(i.Omfang, []);
            omfang.get(i.Omfang).push({ UPN: i.UPN, FN: i.FN, EN: i.EN, Kilde: i.Kilde, SistOppdatert: i.SistOppdatert });
        }
        ut.push({
            Rolle: rolle,
            Omfang: [...omfang.entries()]
                .sort(([a], [b]) => a.localeCompare(b, 'nb'))
                .map(([o, innehavere]) => ({ Omfang: o, Innehavere: innehavere })),
            Team: alleGrupper.filter(g => g.Rolle === rolle && g.Team).map(g => ({ Omfang: g.Omfang, Team: g.Team })),
            BrukesI: [
                ...alleTyper.filter(t => t?.JSON && nevnerRolle(t.JSON, rolle)).map(t => ({ Type: 'skjematype', Id: t.id, Navn: t.navn })),
                ...alleRapporter.filter(r => r?.JSON && nevnerRolle(r.JSON, rolle)).map(r => ({ Type: 'rapport', Id: r.id, Navn: r.navn }))
            ]
        });
    }
    return ut;
}

module.exports = { ROLLEEIER, IKKE_DELEGERBARE, eideRoller, forvalterSom, utenforEierskap, beskrivRoller };
