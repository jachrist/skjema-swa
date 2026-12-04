/**
 * FS-dataene fra FHSMasterdata i stedet for fra FS (steg C, 04.12.2026).
 *
 * Besluttet 04.12.2026 (`docs/FORSLAG-MASTERDATA.md`): FS hentes ett sted, i
 * FHSMasterdata, og Skjema kopierer derfra inn i sine egne tabeller. Bryteren
 * er `FS_KILDE`: tom eller `fs` er FS som før, `masterdata` er herfra.
 *
 * ## Én omforming, ikke to
 *
 * Radene i FHSMasterdata gjøres om til SAMME FORM som FS-svarene
 * (undervisningsenheter og klasser), og går så gjennom `transformer` og
 * `transformerKlasser` i `refresh-fs.js` som før. Regelen for hva som havner
 * i `Emner`, `EmneStudenter` og `FilterStudent` står dermed ett sted, og
 * skrivingen, ryddingen og bokføringen er de samme for begge kildene.
 *
 * ## Kontrakten
 *
 * Kolonnene som leses her, står i FHSMasterdata sin
 * `api/src/lib/skjema-kontrakt.js` (`SKJEMA_LESER`), og testen der krever at
 * de finnes og er fylt. `KOLONNER` under er den samme lista sett herfra;
 * `api/test/fs-fra-masterdata.test.js` krever at koden bare leser dem.
 *
 * ## Forskjeller fra FS, valgt 04.12.2026
 *
 *   - Campus og emnets studieprogram: FHSMasterdata lagrer alle, skilt med
 *     komma og sortert. Skjema tok den første FS ga; nå den første i lista.
 *     Programnavnet slås opp på koden i `Studieretter`, fordi navnelista er
 *     sortert for seg og ikke kan pares med kodelista.
 *   - Læringsutbyttet kommer ferdig som Markdown (`Laeringsutbytte`), og
 *     sendes forbi omformingen her (`emne.LU`).
 *   - Klassens termin er studierettens kull (`KullStarttermin`), som i FS.
 *
 * ## Når det ikke er trygt å lese
 *
 * Er siste vellykkede FS-import i FHSMasterdata eldre enn `MAKS_ALDER_TIMER`,
 * eller finnes ingen, kaster `hent` FØR noe er skrevet. Jobben feiler da
 * synlig, og Skjema beholder dataene den har — slik en feil mot FS gjorde.
 */
const terminer = require('./terminer');

/** Tabellene og kolonnene som leses. Samme som SKJEMA_LESER i FHSMasterdata. */
const KOLONNER = {
    Emner: ['EmneId', 'Termin', 'Emnekode', 'Versjonskode', 'EmneNavn', 'CampusKode',
        'EmnetsStudieprogramKode', 'EmnetsStudieprogramNavn', 'Laeringsutbytte'],
    Undervisning: ['EmneId', 'Termin', 'Emnekode', 'Versjonskode', 'Fornavn', 'Etternavn', 'Epost'],
    Studieretter: ['StudieprogramKode', 'StudieprogramNavn', 'KullNavn', 'KullStarttermin', 'KlasseKode', 'KlasseNavn',
        'Fornavn', 'Etternavn', 'Epost', 'ErAktiv'],
    Laerere: ['EmneId', 'Termin', 'Emnekode', 'Versjonskode', 'Rolle', 'Fornavn', 'Etternavn', 'Epost'],
    Importstatus: ['Start', 'Slutt', 'Status']
};

/** FS-importen i FHSMasterdata bokfører under denne kilden (`lib/jobber.js` der). */
const IMPORTKILDE = 'fs-studieretter';
/** Som `maksAlderTimer` for FS-jobben i FHSMasterdata: én natt, med margin. */
const MAKS_ALDER_TIMER = 26;
/** Partisjonen i `Studieretter`. */
const STUDENTPARTISJON = 'student';

/**
 * Hvilken kilde FS-jobben bruker. Kaster på en ukjent verdi: en skrivefeil i
 * app settingen skal ikke stille gi FS.
 */
function fsKilde(env = process.env) {
    const v = String(env.FS_KILDE || '').trim().toLowerCase();
    if (v === '' || v === 'fs') return 'fs';
    if (v === 'masterdata') return 'masterdata';
    throw new Error(`FS_KILDE må være «fs» eller «masterdata», fikk «${v}»`);
}

/** Kontoen til FHSMasterdata. Kaster når den mangler: da kan jobben ikke lese. */
function masterdataKonto(env = process.env) {
    const v = String(env.MASTERDATA_ACCOUNT_NAME || '').trim();
    if (!v) throw new Error('FS_KILDE=masterdata, men MASTERDATA_ACCOUNT_NAME er ikke satt');
    return v;
}

/** «26H» → { arstall: 2026, betegnelse: 'HØST' }, eller null. */
function fraKortKode(kort) {
    const m = /^(\d{2})([VH])$/.exec(String(kort || ''));
    if (!m) return null;
    return { arstall: 2000 + Number(m[1]), betegnelse: m[2] === 'V' ? 'VÅR' : 'HØST' };
}

const forste = liste => String(liste || '').split(',').map(s => s.trim()).filter(Boolean)[0] || '';
const tekst = v => (v === null || v === undefined ? '' : String(v));

function profil(r) {
    return { navn: { fornavn: tekst(r.Fornavn), etternavn: tekst(r.Etternavn) }, institusjonsEpost: tekst(r.Epost) };
}

/**
 * Sjekker at siste vellykkede import er fersk nok. Gir statusraden, eller
 * kaster med årsaken.
 */
function sjekkStatus(status, naa = new Date()) {
    if (!status) throw new Error('FHSMasterdata har ingen vellykket FS-import (Importstatus siste-ok mangler)');
    if (status.Status !== 'ok') throw new Error(`Siste vellykkede FS-import i FHSMasterdata har status «${status.Status}»`);
    const slutt = Date.parse(status.Slutt);
    if (!Number.isFinite(slutt)) throw new Error('Siste vellykkede FS-import i FHSMasterdata har ingen sluttid');
    const timer = (naa.getTime() - slutt) / 3600000;
    if (timer > MAKS_ALDER_TIMER) {
        throw new Error(`Siste vellykkede FS-import i FHSMasterdata er ${Math.round(timer)} timer gammel `
            + `(grensen er ${MAKS_ALDER_TIMER}). Dataene i Skjema beholdes.`);
    }
    return status;
}

/**
 * Undervisningsenhetene for én termin, i formen FS leverer dem.
 * `programNavn` slår opp navnet på et studieprogram fra koden.
 */
function enheterFor(termin, { emner, undervisning, laerere }, programNavn) {
    const studenterPa = new Map();
    for (const r of undervisning) {
        if (!studenterPa.has(r.EmneId)) studenterPa.set(r.EmneId, []);
        studenterPa.get(r.EmneId).push({ student: { personProfil: profil(r) } });
    }
    const rollerPa = new Map();
    for (const r of laerere) {
        if (!rollerPa.has(r.EmneId)) rollerPa.set(r.EmneId, []);
        rollerPa.get(r.EmneId).push({ fsRolle: { kode: tekst(r.Rolle) }, personProfil: profil(r) });
    }
    return emner.map(e => {
        const sp = forste(e.EmnetsStudieprogramKode);
        const enesteProgram = sp && !String(e.EmnetsStudieprogramKode).includes(',');
        const spNavn = programNavn.get(sp) || (enesteProgram ? tekst(e.EmnetsStudieprogramNavn) : '');
        const campus = forste(e.CampusKode);
        return {
            termin: { arstall: termin.arstall, betegnelse: { kode: termin.betegnelse } },
            emne: {
                kode: tekst(e.Emnekode),
                versjonskode: tekst(e.Versjonskode),
                navnAlleSprak: { nb: tekst(e.EmneNavn) },
                campuser: campus ? [{ campus: { kode: campus } }] : [],
                studieprogramkoblinger: sp ? [{ studieprogram: { kode: sp, navnAlleSprak: { nb: spNavn } } }] : [],
                // Ferdig Markdown fra FHSMasterdata: forbi omformingen.
                LU: tekst(e.Laeringsutbytte)
            },
            studieretter: { nodes: studenterPa.get(e.EmneId) || [] },
            personroller: { nodes: rollerPa.get(e.EmneId) || [] }
        };
    });
}

/** Klassene, i formen FS leverer dem: gruppert på klassekode og kull. */
function klasserFra(studieretter) {
    const klasser = new Map();
    for (const r of studieretter) {
        if (!r.KlasseKode || r.ErAktiv === false) continue;
        const kull = fraKortKode(r.KullStarttermin);
        if (!kull) continue;
        const nokkel = `${r.KlasseKode}|${r.KullStarttermin}`;
        if (!klasser.has(nokkel)) {
            klasser.set(nokkel, {
                kode: tekst(r.KlasseKode),
                navnAlleSprak: { und: tekst(r.KlasseNavn) || tekst(r.KlasseKode) },
                kull: { navnAlleSprak: { no: tekst(r.KullNavn) }, terminV2: { arstall: kull.arstall, betegnelse: { kode: kull.betegnelse } } },
                studenterIKlasse: { nodes: [] }
            });
        }
        klasser.get(nokkel).studenterIKlasse.nodes.push({
            programStudierett: {
                student: { personProfil: profil(r) },
                studieprogram: { kode: tekst(r.StudieprogramKode), navnAlleSprak: { nb: tekst(r.StudieprogramNavn) } }
            }
        });
    }
    return [...klasser.values()];
}

/**
 * Leseren mot FHSMasterdata: `les(tabell, partisjon)` gir radene i
 * partisjonen, `status(kilde)` statusraden. Testene gir sin egen. Brukes også
 * av HR-kopien (`hr-fra-masterdata.js`).
 */
function lagLeser(env = process.env) {
    const { tabellKlientIKonto } = require('./storage');
    const konto = masterdataKonto(env);
    return {
        konto,
        async les(tabell, partisjon) {
            const k = tabellKlientIKonto(konto, tabell);
            const ut = [];
            const filter = `PartitionKey eq '${String(partisjon).replace(/'/g, "''")}'`;
            for await (const r of k.listEntities({ queryOptions: { filter } })) ut.push(r);
            return ut;
        },
        // Siste vellykkede import for en kilde i FHSMasterdata. FS er
        // standarden; HR-kopien (hr-fra-masterdata.js) spør om «hr».
        async status(kilde = IMPORTKILDE) {
            try {
                return await tabellKlientIKonto(konto, 'Importstatus').getEntity(kilde, 'siste-ok');
            } catch (e) {
                if (e.statusCode === 404) return null;
                throw e;
            }
        }
    };
}

/**
 * Henter undervisningen for de aktive terminene og klassene.
 *
 * @returns {{ enheter: object[], klasser: object[], importert: string, mangler: string[] }}
 *   `mangler` er de aktive terminene FHSMasterdata ikke har emner for.
 */
async function hent({ aktive, leser = lagLeser(), naa = new Date(), log = () => {} }) {
    const status = sjekkStatus(await leser.status(), naa);
    log(`refresh-fs: kilde FHSMasterdata (${leser.konto || 'testleser'}), FS-importen der ferdig ${status.Slutt}`);

    const studieretter = await leser.les('Studieretter', STUDENTPARTISJON);
    const programNavn = new Map();
    for (const r of studieretter) if (r.StudieprogramKode && r.StudieprogramNavn) programNavn.set(r.StudieprogramKode, r.StudieprogramNavn);

    const enheter = [];
    const mangler = [];
    for (const t of aktive) {
        const emner = await leser.les('Emner', t.kort);
        if (emner.length === 0) { mangler.push(t.kort); log(`refresh-fs: ADVARSEL — FHSMasterdata har ingen emner for ${t.kort}`); continue; }
        const [undervisning, laerere] = await Promise.all([leser.les('Undervisning', t.kort), leser.les('Laerere', t.kort)]);
        const del = enheterFor(t, { emner, undervisning, laerere }, programNavn);
        log(`refresh-fs: ${t.kort} — ${del.length} emner fra FHSMasterdata`);
        enheter.push(...del);
    }
    if (enheter.length === 0) throw new Error(`FHSMasterdata har ingen emner for de aktive terminene (${aktive.map(t => t.kort).join(', ')})`);

    return { enheter, klasser: klasserFra(studieretter), importert: status.Slutt, mangler };
}

module.exports = {
    fsKilde, masterdataKonto, hent, sjekkStatus, enheterFor, klasserFra, fraKortKode, lagLeser,
    KOLONNER, IMPORTKILDE, MAKS_ALDER_TIMER
};
