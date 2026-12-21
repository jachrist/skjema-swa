/**
 * Datauttrekk — bygg Excel/CSV/JSON av innsendte skjemaer.
 *
 * Tar en skjematype-definisjon + en liste med skjema-forekomster og produserer
 * en flat rad-struktur der hver rad = ett skjema, hver kolonne = ett spørsmål
 * (spm-tekst som header).
 *
 * Filtrering skjer in-memory: for hver filter må minst én av Verdier[]
 * matche svaret på Seksjon-Felt.
 *
 * Kryptering ikke implementert i pilot (fase 7). `Nokkel`-argumentet er
 * akseptert for framtidig kompatibilitet men brukes ikke.
 */

const { kommentarLinje } = require('./behandling-kommentar');
const { stedKolonner } = require('./sted-format');
const delskjema = require('./delskjema');

// xlsx lastes først når et Excel-uttrekk faktisk skal bygges. Samme grep som
// Azure-SDK-ene i storage.js og blob.js: da kan de rene logikktestene kjøre
// uten node_modules, slik CLAUDE.md forutsetter — og deploy-steget kjører
// testene i nettopp den tilstanden.
let _XLSX = null;
function xlsx() {
    if (!_XLSX) _XLSX = require('xlsx');
    return _XLSX;
}

/**
 * Metadata-kolonnene, i den rekkefølgen de står i uttrekket.
 *
 * Behandlingsdataene kom til 16.09.2026 (TODO 5). Uttrekket hadde svarene, men
 * ingenting om hva som skjedde med skjemaet etterpå — utfallet måtte slås opp
 * i appen, ett skjema av gangen.
 *
 * `Utfall*` beskriver den SISTE beslutningen som faktisk ble tatt, ikke siste
 * steg i definisjonen: et steg kan hoppes over på vilkår, og et skjema kan
 * ligge midt i behandlingen. Er ingen beslutning tatt, står feltene tomme —
 * tomt er ærligere enn en gjetning.
 */
const META_KOLONNER = [
    'SkjemaNr', 'Innsender_Navn', 'Innsender_Epost', 'OpprettetDato', 'FerdigbehandletDato',
    'Status', 'Utfall', 'UtfallSteg', 'UtfallDato', 'UtfallAv', 'UtfallKommentar', 'BehandlingstidDager'
];

/** Skjema_status som tekst. Tallene er de samme som evaluering.html viser. */
function statusTekst(status) {
    switch (Number(status || 0)) {
        case 1: return 'Mellomlagret';
        case 2: return 'Under behandling';
        case 3: return 'Til revidering';
        case 5: return 'Avsluttet';
        case 0: return '';
        default: return `Status ${Number(status)}`;
    }
}

/**
 * Den siste beslutningen som er tatt på skjemaet.
 *
 * Høyeste stegnummer med en beslutning — ikke siste steg i definisjonen.
 * Steg kan hoppes over på vilkår, og et skjema kan stå midt i behandlingen.
 *
 * I «alle må avgjøre»-modus står `BehandletAv` som `alle-behandlere`. Det er
 * riktig internt, men ubrukelig i et uttrekk, så aktørene hentes fra
 * `Beslutninger[]` i stedet. Kommentarene deres er også per aktør, og alle tas
 * med — en uenighet er ofte hele poenget med å lese kolonnen.
 *
 * `Beslutning = 5` er «hoppet over» (`skipStegSomIkkeSkalKjore`) — ikke en
 * beslutning. Til 02.12.2026 ble den regnet med, og et skjema der siste steg
 * ble hoppet over på vilkår fikk utfallet «5» i registeret, i uttrekket og i
 * ferdigvarslingen. Samme regel som `noenStegErBehandlet` i lib/behandling.js.
 */
function sisteBeslutning(skjema) {
    const steg = (Array.isArray(skjema?.Behandling) ? skjema.Behandling : [])
        .filter(s => { const b = Number(s?.Beslutning || 0); return b > 0 && b !== 5; })
        .sort((a, b) => Number(a.Steg || 0) - Number(b.Steg || 0));
    const siste = steg[steg.length - 1];
    if (!siste) return null;

    const valg = (siste.Beslutningsvalg || []).find(v => Number(v.Nummer) === Number(siste.Beslutning));
    const delbeslutninger = Array.isArray(siste.Beslutninger) ? siste.Beslutninger : [];
    const alleModus = String(siste.BehandletAv || '') === 'alle-behandlere';

    const av = alleModus && delbeslutninger.length > 0
        ? delbeslutninger.map(b => b.Aktor).filter(Boolean).join('; ')
        : (siste.BehandletAv || '');

    // Leste bare Beslutninger[], så kolonnen var tom for alle skjemaer
    // behandlet i standardmodus — altså de fleste.
    const kommentar = kommentarLinje(siste);

    return {
        tekst: valg?.Tekst || String(siste.Beslutning),
        steg: siste.Stegnavn || `Steg ${siste.Steg}`,
        dato: siste.BehandletDato || '',
        av,
        kommentar
    };
}

/**
 * Behandlingstid i dager, fra innsending til ferdig.
 *
 * Bare for ferdigbehandlede skjemaer. Å telle dager på noe som fortsatt er
 * under behandling ville gitt et tall som vokser hver gang uttrekket kjøres,
 * og det ser ut som data.
 */
function behandlingstidDager(opprettet, ferdig) {
    if (!opprettet || !ferdig) return '';
    const fra = new Date(opprettet), til = new Date(ferdig);
    if (isNaN(fra) || isNaN(til)) return '';
    return Math.max(0, Math.round((til - fra) / 86400000));
}

/**
 * Bygg svarMap fra ett skjema (både fullt og kompakt format støttet).
 * Returnerer { spm-tekst: svar-string, ... } — inkluderer meta-kolonner.
 *
 * Et delskjema (felttypen Delskjema) gir én tekst med alle linjene, som
 * Power BI bruker. Med `{ linjer: true }` blir det i stedet en liste med ett
 * objekt per linje ({ felttekst: tekst }), som `bygg` gjør om til en rad per
 * linje i Excel, en rad per linje i CSV, og lar stå som liste i JSON.
 */
function trekkUtSvar(skjema, definisjon, { linjer = false } = {}) {
    const rad = {
        SkjemaNr: skjema?.Skjema_id || '',
        Innsender_Navn: skjema?.Innsender_Navn || skjema?.Innsender || '',
        Innsender_Epost: skjema?.Innsender_Epost || skjema?.Innsender_epost || '',
        OpprettetDato: skjema?.Opprettet_dato || skjema?.Opprettet || skjema?.Innsendt_dato || '',
        FerdigbehandletDato: alleBehandletDato(skjema) || ''
    };

    const opprettet = rad.OpprettetDato;
    const ferdig = rad.FerdigbehandletDato;
    const utfall = sisteBeslutning(skjema);
    rad.Status = statusTekst(skjema?.Skjema_status);
    rad.Utfall = utfall?.tekst || '';
    rad.UtfallSteg = utfall?.steg || '';
    rad.UtfallDato = utfall?.dato || '';
    rad.UtfallAv = utfall?.av || '';
    rad.UtfallKommentar = utfall?.kommentar || '';
    rad.BehandlingstidDager = behandlingstidDager(opprettet, ferdig);

    const spmTekster = {}; // "sek-felt" (padded) → tekst
    const spmTyper = {};   // "sek-felt" (padded) → felttype
    const spmFelt = {};    // "sek-felt" (padded) → feltet, for delskjemaets kolonner
    for (const s of (definisjon?.Seksjoner || [])) {
        const sekNr = String(s.Seksjon_nummer);
        for (const f of (s.Felter || [])) {
            if (f.Type === 'Informasjon') continue;
            const nokkel = `${sekNr}-${String(f.Nummer).padStart(2, '0')}`;
            const tekst = String(f.Tekst?.Verdi || nokkel);
            spmTekster[nokkel] = tekst;
            spmTyper[nokkel] = f.Type;
            spmFelt[nokkel] = f;
            // initialiser så alle kolonner er med selv om skjema mangler svar
            rad[tekst] = (linjer && f.Type === 'Delskjema') ? [] : '';
            // Et sted gir egne kolonner for koordinatene (lib/sted-format.js).
            if (f.Type === 'Sted') Object.assign(rad, stedKolonner(tekst, []));
        }
    }
    // Ett svar inn i raden. Sted med svar som liste får kolonnene sine; alt
    // annet (også et kryptert sted) blir én tekst som før.
    const settSvar = (nokkel, tekst, sva, svt) => {
        if (spmTyper[nokkel] === 'Sted' && Array.isArray(sva)) Object.assign(rad, stedKolonner(tekst, sva));
        else if (linjer && spmTyper[nokkel] === 'Delskjema' && Array.isArray(sva)) {
            rad[tekst] = sva.filter(x => x !== '' && x != null).map(x => delskjema.linjeObjekt(spmFelt[nokkel], x));
        }
        else rad[tekst] = svarTilStreng(sva, svt);
    };

    // Fullt format: skjema.Seksjoner[].Felter[].Svar
    if (Array.isArray(skjema?.Seksjoner) && skjema.Seksjoner.length > 0) {
        for (const s of skjema.Seksjoner) {
            const sekNr = String(s.Seksjon_nummer || s.Nummer || '');
            for (const f of (s.Felter || [])) {
                const feltNrPadded = String(f.Nummer).padStart(2, '0');
                const nokkel = `${sekNr}-${feltNrPadded}`;
                const tekst = spmTekster[nokkel];
                if (!tekst) continue;
                settSvar(nokkel, tekst, f.Svar, f.SvarTekst);
            }
        }
    }
    // Kompakt format: skjema.Svar[] = [{sek, spm, sva}]
    else if (Array.isArray(skjema?.Svar)) {
        for (const s of skjema.Svar) {
            const sekNr = String(s.sek);
            const feltNrPadded = String(s.spm).padStart(2, '0');
            const nokkel = `${sekNr}-${feltNrPadded}`;
            const tekst = spmTekster[nokkel];
            if (!tekst) continue;
            settSvar(nokkel, tekst, s.sva, s.svt);
        }
    }

    return rad;
}

/**
 * @param sva  svarverdiene
 * @param svt  lagret visningstekst, om feltet har valgliste — klassenavn i
 *             stedet for FS-nøkkel, personnavn i stedet for UPN. Uttrekket skal
 *             leses av mennesker, så teksten vinner når den finnes.
 */
function svarTilStreng(sva, svt) {
    if (sva == null) return '';
    // Kryptert svar (ikke-array streng med iv:tag:ciphertext-format) — vis som markør
    if (typeof sva === 'string' && sva.split(':').length === 3) return '[Kryptert]';
    if (Array.isArray(sva)) {
        const tekst = Array.isArray(svt) ? svt : null;
        return sva
            .map((v, i) => (tekst && tekst[i]) ? String(tekst[i]) : v)
            .filter(v => v != null && v !== '')
            .join('; ');
    }
    return String(sva);
}

function alleBehandletDato(skjema) {
    const b = skjema?.Behandling;
    if (!Array.isArray(b) || b.length === 0) return '';
    // Alle steg må være ferdig (Beslutning !== 0) — returner nyeste BehandletDato
    let sisteDato = '';
    for (const s of b) {
        if (!Number(s?.Beslutning || 0)) return ''; // ikke ferdig
        const d = s?.BehandletDato || '';
        if (d > sisteDato) sisteDato = d;
    }
    return sisteDato;
}

/**
 * Sjekk om et skjema matcher alle filtre.
 * Filter: { Seksjon, Felt, Verdier[] } — AND mellom filtre, OR innen Verdier.
 */
function matcherFiltre(skjema, filtre) {
    if (!Array.isArray(filtre) || filtre.length === 0) return true;
    const svarMap = byggSvarMap(skjema);
    return filtre.every(f => {
        const nokkel = `${String(f.Seksjon)}-${String(f.Felt).padStart(2, '0')}`;
        const svar = svarMap[nokkel] || [];
        if (!Array.isArray(f.Verdier) || f.Verdier.length === 0) return true;
        return f.Verdier.some(v => svar.includes(String(v)));
    });
}

function byggSvarMap(skjema) {
    const map = {};
    if (Array.isArray(skjema?.Seksjoner)) {
        for (const s of skjema.Seksjoner) {
            const sekNr = String(s.Seksjon_nummer || s.Nummer || '');
            for (const f of (s.Felter || [])) {
                const feltNrPadded = String(f.Nummer).padStart(2, '0');
                const arr = Array.isArray(f.Svar) ? f.Svar.map(String) : [];
                map[`${sekNr}-${feltNrPadded}`] = arr;
            }
        }
    } else if (Array.isArray(skjema?.Svar)) {
        for (const s of skjema.Svar) {
            const nokkel = `${String(s.sek)}-${String(s.spm).padStart(2, '0')}`;
            map[nokkel] = Array.isArray(s.sva) ? s.sva.map(String) : [String(s.sva || '')];
        }
    }
    return map;
}

/**
 * Én rad per delskjemalinje, for Excel: hovedskjemaets svar og metadata
 * gjentas på hver rad, og linja får kolonnene «Deltakere – nr»,
 * «Deltakere – Land», … der delskjemafeltet sto. Et skjema uten linjer gir
 * én rad med tomme linjekolonner.
 *
 * Har skjemaet flere delskjemafelt, står linje 1 av hvert på rad 1, linje 2
 * på rad 2 osv. — side om side, ikke krysset. Antall rader er det lengste.
 */
function flatUtLinjer(rader, definisjon) {
    const kolonner = new Map(); // kolonnenavnet i raden → linjekolonnenes navn
    for (const s of (definisjon?.Seksjoner || [])) {
        for (const f of (s.Felter || [])) {
            if (f.Type !== 'Delskjema') continue;
            const nr = `${s.Seksjon_nummer}-${String(f.Nummer).padStart(2, '0')}`;
            kolonner.set(String(f.Tekst?.Verdi || nr), delskjema.linjeKolonner(f).map(k => k.navn));
        }
    }
    const ut = [];
    for (const rad of rader) {
        const antall = Math.max(1, ...[...kolonner.keys()].map(k => (Array.isArray(rad[k]) ? rad[k].length : 1)));
        for (let i = 0; i < antall; i++) {
            const ny = {};
            for (const [k, v] of Object.entries(rad)) {
                if (!kolonner.has(k)) { ny[k] = v; continue; }
                const navn = kolonner.get(k);
                // Et svar som ikke er linjer (kryptert), står i første kolonne.
                const linje = Array.isArray(v) ? v[i] : (i === 0 && v ? { [navn[0]]: v } : undefined);
                ny[`${k} – nr`] = linje && Array.isArray(v) ? i + 1 : '';
                for (const n of navn) ny[`${k} – ${n}`] = linje?.[n] ?? '';
                if (linje?.['(tekst)'] !== undefined && navn.length) ny[`${k} – ${navn[0]}`] = linje['(tekst)'];
            }
            ut.push(ny);
        }
    }
    return ut;
}

// ==================== Generatorer ====================

function genererExcel(rader, skjemaNavn) {
    const XLSX = xlsx();
    const wb = XLSX.utils.book_new();
    const ws = rader.length > 0
        ? XLSX.utils.json_to_sheet(rader)
        : XLSX.utils.aoa_to_sheet([['(ingen skjemaer matchet filteret)']]);

    // Auto-kolonnebredde
    if (rader.length > 0) {
        const kolonner = Object.keys(rader[0]);
        ws['!cols'] = kolonner.map(k => {
            const lengste = rader.reduce((m, r) => Math.max(m, String(r[k] || '').length), k.length);
            return { wch: Math.min(lengste + 2, 60) };
        });
    }

    XLSX.utils.book_append_sheet(wb, ws, 'Data');
    const buffer = XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' });
    return {
        filnavn: byggFilnavn(skjemaNavn, 'xlsx'),
        innhold: buffer.toString('base64'),
        contentType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
    };
}

function genererCsvLangform(rader, skjemaNavn) {
    // Legacy-stil: én rad per svar (SkjemaNr;Spørsmål;Svar), semikolon, med BOM
    const linjer = ['SkjemaNr;Spørsmål;Svar'];
    const rad = (skjemaNr, kolonne, verdi) => {
        const svar = String(verdi || '').replace(/[\r\n;"]/g, ' ').trim();
        linjer.push(`${skjemaNr};${csvEscape(kolonne)};${csvEscape(svar)}`);
    };
    for (const r of rader) {
        const skjemaNr = r.SkjemaNr;
        for (const kolonne of Object.keys(r)) {
            if (META_KOLONNER.includes(kolonne)) continue;
            // Delskjema: én rad per linje, «Deltakere 2;Land: Norge, Antall: 2».
            if (Array.isArray(r[kolonne])) {
                r[kolonne].forEach((obj, i) => rad(skjemaNr, `${kolonne} ${i + 1}`,
                    Object.entries(obj).filter(([, v]) => v !== '').map(([k, v]) => `${k}: ${v}`).join(', ')));
                continue;
            }
            rad(skjemaNr, kolonne, r[kolonne]);
        }
    }
    const bom = '﻿';
    const buffer = Buffer.from(bom + linjer.join('\r\n'), 'utf8');
    return {
        filnavn: byggFilnavn(skjemaNavn, 'csv'),
        innhold: buffer.toString('base64'),
        contentType: 'text/csv; charset=utf-8'
    };
}

function csvEscape(s) {
    return String(s || '').replace(/"/g, '""').replace(/[\r\n]/g, ' ');
}

function genererJson(rader, skjemaNavn) {
    const buffer = Buffer.from(JSON.stringify(rader, null, 2), 'utf8');
    return {
        filnavn: byggFilnavn(skjemaNavn, 'json'),
        innhold: buffer.toString('base64'),
        contentType: 'application/json; charset=utf-8'
    };
}

function byggFilnavn(skjemaNavn, ext) {
    const trygg = String(skjemaNavn || 'datauttrekk').replace(/[\/\\?*:|"<>]/g, '_');
    const nu = new Date();
    // Lokal tid (Europe/Oslo) — enklest: bruk toLocaleString og pars
    const s = nu.toISOString().replace('T', ' ').substring(0, 16).replace(':', '');
    return `${trygg}-${s}.${ext}`;
}

/**
 * Hoved-inngang. `skjemaer` er allerede filtrert til aktuell skjematype.
 */
function bygg(skjemaer, definisjon, filtre, type) {
    const skjemaNavn = definisjon?.Skjema_navn || 'datauttrekk';
    const filtrert = (skjemaer || []).filter(s => matcherFiltre(s, filtre));
    const rader = filtrert.map(s => trekkUtSvar(s, definisjon, { linjer: true }));

    switch (type) {
        case 'excel':
        case 'xlsx':
            return genererExcel(flatUtLinjer(rader, definisjon), skjemaNavn);
        case 'csv':
            return genererCsvLangform(rader, skjemaNavn);
        case 'json':
        case 'json_feltnavn':
            return genererJson(rader, skjemaNavn);
        default:
            throw new Error(`Ukjent uttrekk-type: ${type}`);
    }
}

module.exports = {
    bygg,
    trekkUtSvar,
    statusTekst,
    sisteBeslutning,
    behandlingstidDager,
    matcherFiltre,
    // eksponert for test:
    flatUtLinjer,
    genererExcel,
    genererCsvLangform,
    genererJson
};
