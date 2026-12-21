/**
 * behandling.js — Logikk for aktive behandlingssteg.
 *
 * Et steg er "aktivt" hvis:
 *   - Beslutning = 0 (ikke behandlet ennå)
 *   - AvhengigAv-steget er behandlet (eller ingen avhengighet)
 *   - Vilkår er oppfylt (eller ingen vilkår)
 *   - VenterTil er oppfylt (eller ingen VenterTil)
 *
 * Forskjellen på de to vilkårene (ønsket 14.12.2026):
 *
 *   Vilkår     avgjøres ÉN gang. Er det usant ved innsending eller etter en
 *              beslutning, hoppes steget over for godt (skipStegSomIkkeSkalKjore).
 *   VenterTil  VENTER. Er det usant, er steget hverken aktivt eller hoppet
 *              over — det står og venter til vilkåret blir sant. Laget for
 *              datoer: «kan utføres fra 14 dager før startdato» er
 *              `startdato <= @idag + 14`, og blir sant av seg selv en morgen.
 *
 * Et VenterTil-steg som åpner seg av datoen, varsles av fristjobben
 * (behandlingsfrist-jobb.js) neste morgen. Regelen er at et VenterTil-steg
 * varsles nøyaktig når det får `AktivFra` — se `aapnetUtenVarsel`.
 *
 * En bruker er "behandler" for et steg hvis:
 *   - UPN finnes i steg.Personer, ELLER
 *   - UPN er innehaver av en rolle i steg.Roller (via roller-storage)
 *   - Team-basert behandling kommer med Graph API (fase 8)
 */
const { evaluerVilkar } = require('./vilkar');
const { erRolleMedlem, erTeamMedlem } = require('./tilgang');

/**
 * Beslutningsvalget med dette nummeret på steget, eller null.
 */
function finnBeslutningsvalg(steg, beslutningNr) {
    return (steg?.Beslutningsvalg || [])
        .find(v => Number(v.Nummer) === Number(beslutningNr)) || null;
}

/**
 * Er dette valget en ompuss — «tilbake til innsender for retting»?
 *
 * Eksportert fordi to steder må stille samme spørsmål: lagringen, som
 * nullstiller steget og setter status 3, og varslingen, som må lenke
 * innsenderen til utfyllingssiden i stedet for visningssiden.
 *
 * Fram til 05.10.2026 fantes regelen bare i lagringen, og varslingen lenket
 * alltid til visning.html. Innsenderen fikk dermed «Fikses» med en lenke til
 * et skrivebeskyttet skjema — en blindvei.
 */
/**
 * «Til revidering»: saken er sendt tilbake til innsenderen ved ompuss.
 *
 * Tre steder bruker tallet: beslutningen som setter det, og lagringen og
 * vedleggene, som bare lar en sak-lenke endre en sak i denne statusen.
 */
const STATUS_SENDT_TILBAKE = 3;

function erOmpussValg(valg) {
    return valg?.Handling === 'ompuss';
}

/**
 * Har noen faktisk behandlet et steg?
 *
 * «Under behandling» har ingen egen Skjema_status. Et skjema som er avgjort
 * på steg 1 og venter på steg 2 står fortsatt på 2, akkurat som et ingen har
 * rørt. Forskjellen må derfor utledes, og regelen er denne.
 *
 * `Beslutning = 5` er «hoppet over» — et steg som ikke skulle kjøre. Det er
 * ikke arbeid noen har gjort, og skal ikke få skjemaet til å se ut som om
 * behandlingen er i gang.
 *
 * Eksportert fordi registerlista er kompakt og ikke bærer `Behandling`.
 * Serveren regner ut svaret der og sender det som `UnderBehandling`.
 * `frontend/js/skjemastatus.js` har samme regel for de sidene som HAR hele
 * skjemaet, og en test krever at de to svarer likt.
 */
function noenStegErBehandlet(skjema) {
    return (skjema?.Behandling || []).some(s => {
        const b = Number(s?.Beslutning || 0);
        return b !== 0 && b !== 5;
    });
}

/**
 * Skal innsenderen varsles om denne beslutningen?
 *
 * Standard er ja. `VarsleInnsender: false` slår den av — brukerønske fra
 * skjemaer med flere steg, der innsenderen ikke skal høre fra oss ved hver
 * delbeslutning, bare ved den endelige. (`Ferdigvarsling` er den andre
 * halvdelen av det oppsettet.)
 *
 * **Ompuss varsler ALLTID.** Et skjema som sendes tilbake for retting uten at
 * noen får beskjed, blir liggende til evig tid: innsenderen vet ikke at
 * ballen er hos hen, og behandleren venter på et svar som aldri kommer.
 * Bryteren kan ikke slå av den meldingen, og editoren lar den ikke prøve.
 */
function skalVarsleInnsender(valg) {
    if (erOmpussValg(valg)) return true;
    return valg?.VarsleInnsender !== false;
}

function stegErFerdig(steg) {
    return Number(steg?.Beslutning || 0) !== 0;
}

/**
 * Har steget en avhengighet i det hele tatt?
 *
 * Alt falsy betyr «nei»: `undefined`, `null`, `''` og — ikke minst — `0`.
 * Steg nummereres fra 1, så 0 er «ingen», og eldre definisjoner har den
 * verdien liggende.
 *
 * Eksportert fordi diagnosen må stille NØYAKTIG samme spørsmål. Den fikk
 * først sin egen sjekk som bare så etter undefined/null/'', og meldte da
 * «venter på steg 0, som ikke finnes» på skjematyper som var helt i orden.
 * Regelen bor her, hos den som faktisk blokkerer steget.
 */
function harAvhengighet(steg) {
    return !!steg?.AvhengigAv;
}

function stegErBlokkertAvAvhengighet(steg, alleSteg) {
    if (!harAvhengighet(steg)) return false;
    const avh = alleSteg.find(s => Number(s.Steg) === Number(steg.AvhengigAv));
    if (!avh) return true; // referanse til ikke-eksisterende steg blokkerer
    return !stegErFerdig(avh);
}

/**
 * Stegene et steg venter på, direkte eller gjennom kjeden av `AvhengigAv`.
 *
 * Steg 3 venter på 2, og 2 venter på 1: da venter 3 på både 2 og 1. Når et
 * steg slipper løs, er alle stegene i kjeden ferdige — det følger av
 * `stegErBlokkertAvAvhengighet` over, som er regelen dette leser.
 *
 * Diagnosen bruker dette til å se om et vilkår på et annet stegs beslutning
 * kan vurderes. Gjør steget ikke det, vurderes vilkåret ved innsending, før
 * beslutningen finnes.
 *
 * En sirkel (1 venter på 2, 2 venter på 1) stopper kjeden der den går rundt.
 */
function stegSomVentesPaa(steg, alleSteg) {
    const ut = new Set();
    let gjeldende = steg;
    while (harAvhengighet(gjeldende)) {
        const nr = Number(gjeldende.AvhengigAv);
        if (ut.has(nr) || nr === Number(steg?.Steg)) break;
        ut.add(nr);
        gjeldende = (alleSteg || []).find(s => Number(s.Steg) === nr);
        if (!gjeldende) break;
    }
    return ut;
}

/**
 * Dagens dato i Norge, som ISO-dato. Serveren går på UTC; uten dette ville
 * «i dag» vært i går fram til kl. 01 (02 om sommeren) norsk tid.
 */
function idagOslo(naa = Date.now()) {
    // sv-SE skriver datoen som ÅÅÅÅ-MM-DD.
    return new Intl.DateTimeFormat('sv-SE', {
        timeZone: 'Europe/Oslo', year: 'numeric', month: '2-digit', day: '2-digit'
    }).format(new Date(naa));
}

/**
 * Venter steget på `VenterTil`? Sant bare når steget HAR et VenterTil og det
 * er usant nå. `ctx.idag` binder «i dag» (som i vilkar.js).
 */
function stegVenter(steg, skjema, ctx) {
    if (!steg?.VenterTil) return false;
    return !evaluerVilkar(steg.VenterTil, skjema?.Seksjoner, skjema?.Behandling, ctx || { idag: idagOslo() });
}

/**
 * Et aktivt VenterTil-steg som ennå ikke har fått varsel. Et VenterTil-steg
 * får `AktivFra` i samme øyeblikk som det varsles — ved innsending, etter en
 * beslutning eller av fristjobben — så et slikt steg uten `AktivFra` har
 * åpnet seg av datoen og ikke fått noe varsel ennå.
 *
 * Beslutningsruten regner det derfor ikke som «aktivt fra før», og
 * fristjobben varsler det.
 */
function aapnetUtenVarsel(steg) {
    return !!steg?.VenterTil && !steg.AktivFra;
}

/**
 * Stegnumrene (som tekst) som er aktive OG har fått varsel. Beslutningsruten
 * leser dette før beslutningen påføres, og varsler bare steg som ikke står
 * her etterpå — se api/test/varsling-nye-steg.test.js.
 */
function aktiveOgVarslet(skjema, ctx) {
    return new Set(beregnAktiveSteg(skjema, ctx).filter(s => !aapnetUtenVarsel(s)).map(s => String(s.Steg)));
}

function beregnAktiveSteg(skjema, ctx) {
    // En avsluttet sak har ingen aktive steg. Før 04.12.2026 var det alltid
    // sant av seg selv (status 5 krevde at alle steg var ferdige). En sak som
    // avsluttes «Ikke behandlet» (lib/innsenders-leder.js) har steg uten
    // beslutning, og uten denne linja ville de blitt varslet, purret og
    // kunnet avgjøres etter at saken var lukket.
    if (Number(skjema?.Skjema_status) === 5) return [];
    const behandling = skjema?.Behandling || [];
    const dagsCtx = ctx || { idag: idagOslo() };
    const aktive = [];
    for (const steg of behandling) {
        if (stegErFerdig(steg)) continue;
        if (stegErBlokkertAvAvhengighet(steg, behandling)) continue;
        if (steg.Vilkår && !evaluerVilkar(steg.Vilkår, skjema.Seksjoner, behandling, dagsCtx)) continue;
        if (stegVenter(steg, skjema, dagsCtx)) continue;
        aktive.push(steg);
    }
    return aktive;
}

function brukerErBehandler(steg, upn) {
    if (!upn) return false;
    const upnLower = String(upn).toLowerCase();
    return (steg?.Personer || []).map(p => String(p).toLowerCase()).includes(upnLower);
}

/**
 * Utvidet variant som også sjekker Roller. Krever async pga rolle-oppslag.
 * Bruk denne der behandler-sjekken skjer i request-håndtering.
 */
/**
 * @param {object} [cache] — valgfri memo fra tilgang.lagTilgangsCache(). Send
 *   inn når mange skjemaer sjekkes i samme forespørsel (f.eks. mine-behandlinger);
 *   da slås hver rolle opp én gang i stedet for én gang per skjema.
 */
/**
 * Stegnumrene brukeren kan avgjøre NÅ: de aktive stegene hen er behandler
 * på. Svaret på «har hen saken?» — `_mineStegNumre` i GET-ruta, og hvem som
 * får rette svarene i registeret (lib/skrivetilgang.js).
 */
async function mineAktiveSteg(skjema, upn, cache = null) {
    const mine = [];
    for (const s of beregnAktiveSteg(skjema)) {
        if (await brukerErBehandlerAsync(s, upn, cache)) mine.push(Number(s.Steg));
    }
    return mine;
}

async function brukerErBehandlerAsync(steg, upn, cache = null) {
    if (brukerErBehandler(steg, upn)) return true;
    const roller = steg?.Roller || [];
    for (const r of roller) {
        try {
            if (await erRolleMedlem(cache, r, upn)) return true;
        } catch (_) { /* prøv neste */ }
    }
    const team = steg?.Team || [];
    for (const t of team) {
        try {
            if (await erTeamMedlem(cache, t, upn)) return true;
        } catch (_) { /* prøv neste */ }
    }
    return false;
}

/**
 * Har denne brukeren noe med saken å gjøre som behandler — på ETHVERT steg?
 *
 * Skilt fra «kan handle nå», som er behandler på et AKTIVT steg. De to er
 * ulike spørsmål, og å blande dem har kostet oss tre ulike svar på det samme:
 *
 *   skjemaer.js GET  krevde aktivt steg
 *   pdf.js           aktivt steg ELLER BehandletAv
 *   dialog-tilgang   ethvert steg
 *
 * Følgen av den strengeste var at en behandler mistet saken i det den ble
 * ferdig: hen kunne verken se hva hen selv hadde bestemt, åpne lenka fra
 * e-posten eller hente PDF-en. Det gjaldt også mellom steg — er steg 2
 * blokkert av en avhengighet, sto behandleren uten innsyn i saken hen snart
 * skal avgjøre. (Meldt fra testing 05.10.2026.)
 *
 * Tre kilder, fordi lista kan ha endret seg siden beslutningen ble tatt:
 *
 *   `BehandletAv`          den som avgjorde steget
 *   `Beslutninger[].Aktor` deltakerne i «alle må avgjøre» — der er
 *                          BehandletAv markøren «alle-behandlere», ikke en
 *                          person
 *   `Personer/Roller/Team` de som er utpekt nå
 *
 * Dette gir LESETILGANG. Hva brukeren kan gjøre med saken avgjøres fortsatt
 * av de aktive stegene og av beslutningsendepunktet.
 */
/**
 * Verdier som står i `BehandletAv` uten å være personer.
 *
 * `alle-behandlere` markerer et steg avgjort av flere, `ekstern-flyt` en
 * beslutning fra en Power Automate-flyt, `system` et steg skip-logikken
 * hoppet over. Ingen av dem er en UPN, men de ville matchet som strenger —
 * og da ga de tilgang til den som klarte å logge inn med navnet.
 */
const IKKE_PERSONER = new Set(['alle-behandlere', 'ekstern-flyt', 'system']);

/**
 * Logg et avvist forsøk på å åpne en sak, med det som trengs for å se HVORFOR.
 *
 * Til 03.11.2026 svarte begge kallene på behandlingssiden bare «Ingen
 * tilgang», og ingenting ble logget. Behandleren så feilen, admin så ingen
 * ting — og det var umulig å skille «rollen har ikke denne personen» fra
 * «personen logger inn med et annet navn» fra «det var definisjonen, ikke
 * saken, som ble nektet».
 *
 * Hendelsen bærer hvem som ble avvist, hvilket kall, og behandlerne per steg
 * slik de står i saken. Feiler loggingen, skal ikke avvisningen feile med den.
 */
async function loggAvvistTilgang({ kall, skjematypeId, skjemaId, upn, skjema = null, melding, log = () => {} }) {
    try {
        let sak = skjema;
        if (!sak && skjemaId) {
            sak = await require('./skjema-forekomst-storage').hentSkjema(skjemaId, skjematypeId).catch(() => null);
        }
        const behandlere = (sak?.Behandling || []).map(s => ({
            Steg: s.Steg, Roller: s.Roller || [], Personer: s.Personer || [], Team: s.Team || [],
            BehandletAv: s.BehandletAv || ''
        }));
        log(`tilgang avvist (${kall}): ${upn} — ${skjematypeId}/${skjemaId || '-'} — behandlere: ${JSON.stringify(behandlere)}`);
        const hendelser = require('./hendelser-storage');
        hendelser.logg({
            Type: 'tilgang.avvist.sak', Aktor: upn,
            ObjektType: 'skjema', ObjektId: `${skjematypeId}/${skjemaId || ''}`,
            Melding: melding,
            Detaljer: { kall, upn, skjematypeId, skjemaId: skjemaId || null, kryptert: !!sak?.Kryptert, behandlere }
        });
    } catch (e) {
        log(`tilgang avvist (${kall}): logging feilet — ${e.message}`);
    }
}

async function erBehandlerPaaNoeSteg(skjema, upn, cache = null) {
    if (!upn) return false;
    const upnLower = String(upn).toLowerCase();
    if (IKKE_PERSONER.has(upnLower)) return false;
    for (const s of (skjema?.Behandling || [])) {
        if (String(s.BehandletAv || '').toLowerCase() === upnLower) return true;
        if ((s.Beslutninger || []).some(b => String(b.Aktor || '').toLowerCase() === upnLower)) return true;
        if (await brukerErBehandlerAsync(s, upn, cache)) return true;
    }
    return false;
}

/**
 * Hvem som fortsatt må avgi beslutning på et «alle må avgjøre»-steg.
 *
 * Kravene er stegets konkrete Personer, hver rollestreng i Roller og hvert Team.
 * En rolle er dekket når én av innehaverne har levert — ett svar per rolle, ikke
 * per person. Det er granulariteten saken har: tre klassesjefer på tre klasser
 * gir tre vurderinger, og at én klasse har to registrerte sjefer betyr ikke at
 * begge må svare. Dekker samme person to roller, dekker det ene svaret begge.
 *
 * Fram til dette telte modusen bare Personer, så et steg med roller falt stille
 * tilbake til «første behandler avgjør».
 *
 * @param {object} steg
 * @param {object} [cache] — memo fra tilgang.lagTilgangsCache()
 * @returns {Promise<{krav: object[], gjenstar: string[], alleLevert: boolean}>}
 */
async function beregnAlleKrav(steg, cache = null) {
    const leverte = [...new Set(
        (steg?.Beslutninger || [])
            .map(b => String(b.Aktor || '').toLowerCase())
            .filter(Boolean)
    )];
    const levertSett = new Set(leverte);
    const krav = [];

    for (const p of (steg?.Personer || [])) {
        const navn = String(p || '').toLowerCase();
        if (!navn || krav.some(k => k.type === 'person' && k.navn === navn)) continue;
        krav.push({ type: 'person', navn, dekket: levertSett.has(navn) });
    }

    for (const [type, liste, erMedlem] of [
        ['rolle', steg?.Roller || [], erRolleMedlem],
        ['team', steg?.Team || [], erTeamMedlem]
    ]) {
        for (const oppforing of liste) {
            const navn = String(oppforing || '');
            if (!navn || krav.some(k => k.type === type && k.navn === navn)) continue;
            let dekket = false;
            for (const aktor of leverte) {
                try {
                    if (await erMedlem(cache, navn, aktor)) { dekket = true; break; }
                } catch (_) { /* oppslagsfeil skal ikke låse steget — prøv neste */ }
            }
            krav.push({ type, navn, dekket });
        }
    }

    return {
        krav,
        gjenstar: krav.filter(k => !k.dekket).map(k => k.navn),
        alleLevert: krav.length > 0 && krav.every(k => k.dekket)
    };
}

function alleStegFerdig(skjema) {
    const behandling = skjema?.Behandling || [];
    if (behandling.length === 0) return true;
    return behandling.every(stegErFerdig);
}

/**
 * Marker steg som "Hoppet over" (Beslutning=5) hvis:
 *   - Ikke behandlet ennå
 *   - Avhengighet er oppfylt (så vilkåret kan evalueres pålitelig)
 *   - Vilkår finnes og er ikke oppfylt
 *
 * Løper fixpunkt — noen skip kan trigge nye skip via Behandling-referanser.
 * Endrer skjemaet in-place. Returnerer antall steg som ble skippet.
 */
function skipStegSomIkkeSkalKjore(skjema) {
    if (!Array.isArray(skjema?.Behandling)) return 0;
    let totalSkippet = 0;
    let endret = true;
    while (endret) {
        endret = false;
        for (const s of skjema.Behandling) {
            if (Number(s.Beslutning || 0) !== 0) continue;
            if (stegErBlokkertAvAvhengighet(s, skjema.Behandling)) continue;
            if (s.Vilkår && !evaluerVilkar(s.Vilkår, skjema.Seksjoner, skjema.Behandling, { idag: idagOslo() })) {
                s.Beslutning = 5;
                s.BehandletAv = 'system';
                s.BehandletDato = new Date().toISOString();
                totalSkippet++;
                endret = true;
            }
        }
    }
    return totalSkippet;
}

/*
 * ------------------------------------------------------------------
 * Forventet behandlingstid (`Frist` på et steg)
 * ------------------------------------------------------------------
 *
 * Ønsket 11.11.2026: et steg ingen avgjør, blir stående for alltid. Med en
 * frist purres behandlerne ukentlig når den er ute, eller steget avgjøres med
 * et valg skjemaskaperen har pekt ut (for eksempel «Jeg klager ikke»).
 *
 *   Frist: { Dager: 21, VedUtlop: 'purre' }
 *   Frist: { Dager: 21, VedUtlop: 'avgjor', Valg: 2 }
 *
 * Uten `Dager` er det ingen frist, og ingenting skjer. Fristen regnes i
 * kalenderdager fra steget ble AKTIVT (`AktivFra`), ikke fra innsending: for
 * et klagesteg er det vedtaket som starter klokka.
 *
 * Reglene står her, ett sted. Nattjobben (lib/behandlingsfrist-jobb.js),
 * diagnosen og testene spør disse funksjonene.
 */
const DAG_MS = 24 * 60 * 60 * 1000;

/**
 * Merket på en beslutning nattjobben treffer når fristen er ute.
 *
 * Et Symbol, ikke en header eller et felt i kroppen: det kan ikke sendes over
 * HTTP, og en forespørsel utenfra kan derfor ikke utgi seg for å være jobben.
 * Bare kode i samme prosess som har importert det, kan sette det.
 */
const SYSTEMBESLUTNING = Symbol('systembeslutning');
const PURRE_INTERVALL_DAGER = 7;

/** Stegets frist, normalisert — eller null når steget ikke har en. */
function fristFor(steg) {
    const f = steg?.Frist;
    const dager = Number(f?.Dager);
    if (!f || !Number.isInteger(dager) || dager <= 0) return null;
    const vedUtlop = f.VedUtlop === 'avgjor' ? 'avgjor' : 'purre';
    return { dager, vedUtlop, valg: vedUtlop === 'avgjor' ? Number(f.Valg) || null : null };
}

/**
 * Sett `AktivFra` på steg som nettopp er blitt aktive. Rører ikke et steg som
 * har tidspunktet fra før — klokka starter én gang.
 *
 * Bare når saken er under behandling (status 2). En sak som er sendt tilbake
 * til innsenderen (status 3), har steget sitt «aktivt» i beregningen, men
 * ligger hos innsenderen; klokka skal starte når den kommer tilbake. Ompuss
 * sletter derfor `AktivFra` på steget, og ny innsending stempler det på nytt.
 */
function stempleAktiveSteg(skjema, naa = new Date().toISOString()) {
    if (Number(skjema?.Skjema_status) !== 2) return 0;
    let antall = 0;
    for (const s of beregnAktiveSteg(skjema)) {
        if (s.AktivFra) continue;
        s.AktivFra = naa;
        antall++;
    }
    return antall;
}

/**
 * Hva skal skje med steget nå? `null` når ingenting.
 *
 *   { tiltak: 'purre' | 'avgjor', forfall, dagerOver, frist }
 *
 * Purring skjer når fristen er ute og det er minst en uke siden forrige
 * (`SistPurret`). Avgjøring krever at valget finnes blant stegets
 * beslutningsvalg og ikke er en ompuss — ellers purres det i stedet, så et
 * feilsatt oppsett ikke gir et steg som står stille i taushet.
 */
function fristTiltak(steg, naa = Date.now()) {
    const frist = fristFor(steg);
    if (!frist || !steg?.AktivFra || stegErFerdig(steg)) return null;
    const start = Date.parse(steg.AktivFra);
    if (!Number.isFinite(start)) return null;
    const forfall = start + frist.dager * DAG_MS;
    if (naa < forfall) return null;
    const dagerOver = Math.floor((naa - forfall) / DAG_MS);
    const base = { forfall: new Date(forfall).toISOString(), dagerOver, frist };

    if (frist.vedUtlop === 'avgjor') {
        const valg = finnBeslutningsvalg(steg, frist.valg);
        if (valg && !erOmpussValg(valg)) return { tiltak: 'avgjor', ...base };
    }
    const sist = Date.parse(steg.SistPurret || '');
    if (Number.isFinite(sist) && naa - sist < PURRE_INTERVALL_DAGER * DAG_MS) return null;
    return { tiltak: 'purre', ...base };
}

module.exports = {
    mineAktiveSteg,
    STATUS_SENDT_TILBAKE,
    PURRE_INTERVALL_DAGER,
    SYSTEMBESLUTNING,
    fristFor,
    stempleAktiveSteg,
    fristTiltak,
    stegSomVentesPaa,
    loggAvvistTilgang,
    erBehandlerPaaNoeSteg,
    skalVarsleInnsender,
    noenStegErBehandlet,
    finnBeslutningsvalg,
    erOmpussValg,
    harAvhengighet,
    beregnAktiveSteg,
    stegVenter,
    aapnetUtenVarsel,
    aktiveOgVarslet,
    idagOslo,
    brukerErBehandler,
    brukerErBehandlerAsync,
    beregnAlleKrav,
    alleStegFerdig,
    stegErFerdig,
    stegErBlokkertAvAvhengighet,
    skipStegSomIkkeSkalKjore
};
