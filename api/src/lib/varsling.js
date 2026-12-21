/**
 * Varsling-koordinator.
 *
 * Kaller VARSLING_FLOW_URL (Power Automate) med ferdig-substituerte tekster.
 * Fase 6a: kun 'epost' som kanal. Teams/Planner/Teamskanal kommer i 6c/d
 * ved å utvide `varslinger`-arrayet i payload — flyten støtter det allerede.
 *
 * Skjematype-strukturer (samme som legacy):
 *   Innsenderkvittering: { Aktiv, Emne, Tekst, Format }
 *   Behandling[]: { ..., Varsling: ['epost'], TilBehandler: { Emne, Tekst, Format },
 *                    FraBehandler: [{ BeslutningNr, Emne, Tekst, Format }] }
 */

const crypto = require('crypto');
const { sendEpostViaFlyt, sendVarslerViaFlyt, baseUrl } = require('./flyt-kaller');
const { erstattPlassholdere, byggKontekst } = require('./placeholder');
const { sisteBeslutning } = require('./datauttrekk');
const rollerStorage = require('./roller-storage');
const teamStorage = require('./team-storage');
const dynamiskRolle = require('./dynamisk-rolle');
const feltperson = require('./feltperson');
const { finnBeslutningsvalg, erOmpussValg, PURRE_INTERVALL_DAGER } = require('./behandling');
const sakToken = require('./sak-token');
const { erEksternInnsender } = require('./ekstern-auth');

function standardKvittering() {
    return {
        Aktiv: true,
        Emne: 'Kvittering: "$skjemanavn" er sendt inn',
        Tekst:
            '<p>Hei,</p>' +
            '<p>Vi har mottatt skjemaet "<b>$skjemanavn</b>" ($skjema_id).</p>' +
            '<p><a href="$lenke">Åpne skjemaet</a></p>' +
            '<p>Med vennlig hilsen<br>FHS</p>'
    };
}

function standardTilBehandler() {
    return {
        Emne: 'Skjema til behandling: "$skjemanavn"',
        Tekst:
            '<p>Hei,</p>' +
            '<p>Du har fått et skjema til behandling: "<b>$skjemanavn</b>" ($skjema_id) — steg: $stegnavn.</p>' +
            '<p><a href="$lenke">Åpne skjemaet</a></p>'
    };
}

function standardFraBehandler() {
    return {
        Emne: 'Skjemaet "$skjemanavn" er behandlet',
        Tekst:
            '<p>Hei,</p>' +
            '<p>Skjemaet "<b>$skjemanavn</b>" ($skjema_id) er behandlet på steg $stegnavn.</p>' +
            '<p>Beslutning: <b>$beslutning</b></p>' +
            // Behandlerens begrunnelse, på linja under beslutningen. Den sto
            // ikke i standardmalen før 06.10.2026, så den som ikke redigerte
            // teksten sendte en beslutning uten begrunnelse — og kommentaren
            // var skrevet, bare ikke sendt. Tomt avsnitt fjernes av
            // erstattPlassholdere når ingen skrev noe.
            '<p>$kommentar</p>' +
            '<p><a href="$lenke">Åpne skjemaet</a></p>'
    };
}

// ==================== KANALOPPSETT PER STEG ====================
//
// E-post har alltid hatt egen mal (TilBehandler). De tre andre kanalene ble
// bygget som «på/av» og arvet e-postteksten, så en Planner-oppgave havnet i
// standardplanen uten frist og et kanalinnlegg gikk dit flyten tilfeldigvis
// pekte. Her får hver kanal sitt eget oppsett på steget.
//
// Alt er valgfritt: er oppsettet tomt, faller vi tilbake på e-postmalen og
// oppfører oss nøyaktig som før. Ingen eksisterende skjematype endrer atferd
// av at feltene finnes.

const PLANNER_STATUS = ['Ikke startet', 'Pågår', 'Ferdig'];
const PLANNER_PRIORITET = ['Lav', 'Medium', 'Viktig', 'Haster'];

function somPlannerOppgave(v) {
    const o = v && typeof v === 'object' ? v : {};
    return {
        Tittel: String(o.Tittel || ''),
        TeamOgPlan: String(o.TeamOgPlan || ''),
        Bucket: String(o.Bucket || ''),
        Status: PLANNER_STATUS.includes(o.Status) ? o.Status : PLANNER_STATUS[0],
        Prioritet: PLANNER_PRIORITET.includes(o.Prioritet) ? o.Prioritet : 'Medium',
        Forfallsdato: String(o.Forfallsdato || ''),
        Sjekkliste: String(o.Sjekkliste || ''),
        Notater: String(o.Notater || ''),
        // Tom = oppgaven tilordnes stegets behandlere, som før.
        AnsvarligRolle: String(o.AnsvarligRolle || '')
    };
}

function somTeamskanal(v) {
    const o = v && typeof v === 'object' ? v : {};
    return {
        Team: String(o.Team || ''),
        Kanal: String(o.Kanal || ''),
        Tittel: String(o.Tittel || ''),
        Innhold: String(o.Innhold || '')
    };
}

function somTeamsMelding(v) {
    const o = v && typeof v === 'object' ? v : {};
    return { Tittel: String(o.Tittel || ''), Innhold: String(o.Innhold || '') };
}

/** ÅÅÅÅ-MM-DD, men bare hvis datoen finnes. Ellers tom streng. */
function gyldigISO(aar, maaned, dag) {
    const iso = `${aar}-${maaned}-${dag}`;
    const d = new Date(`${iso}T00:00:00.000Z`);
    // Fanger 2026-02-31, som Date ellers ruller videre til 3. mars.
    return !isNaN(d.getTime()) && d.toISOString().slice(0, 10) === iso ? iso : '';
}

/**
 * Frist for en Planner-oppgave.
 *
 * Godtar `{idag}`, `{idag+N}`, `ÅÅÅÅ-MM-DD` og `DD.MM.ÅÅÅÅ`. Alt annet gir tom
 * streng — vi lar heller flyten stå uten frist enn å sende en dato vi har
 * gjettet oss til. `new Date('1. september')` gir 2001-09-01 i V8 uten å klage,
 * og en frist 25 år tilbake ville vært verre enn ingen frist.
 *
 * Den norske formen er ikke bekvemmelighet. Kaller løser plassholderne før
 * dette kallet, og `erstattPlassholdere` skriver Dato-felter som `17.09.2026`.
 * Uten denne grenen ville en feltreferanse i fristfeltet blitt lest som noe
 * ugyldig og gitt tom frist — altså nøyaktig feilen den skulle løse.
 */
function løsForfallsdato(verdi, na = new Date()) {
    const s = String(verdi || '').trim();
    if (!s) return '';

    const m = /^\{idag(?:\s*\+\s*(\d{1,4}))?\}$/i.exec(s);
    if (m) {
        const dager = m[1] ? Number(m[1]) : 0;
        const d = new Date(na.getTime());
        d.setUTCDate(d.getUTCDate() + dager);
        return d.toISOString().slice(0, 10);
    }
    const iso = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s);
    if (iso) return gyldigISO(iso[1], iso[2], iso[3]);

    const norsk = /^(\d{2})\.(\d{2})\.(\d{4})$/.exec(s);
    if (norsk) return gyldigISO(norsk[3], norsk[2], norsk[1]);

    return '';
}

/**
 * Sjekkliste: én linje per punkt, med plassholdere løst og tomme linjer bort.
 * Planner tar maks 20 punkter per oppgave, så vi kutter der.
 */
function byggSjekkliste(tekst, kontekst) {
    return String(tekst || '')
        .split(/\r?\n/)
        .map(l => erstattPlassholdere(l.replace(/^\s*[-*]\s*/, '').trim(), kontekst))
        .filter(Boolean)
        .slice(0, 20);
}

/**
 * Sjekklista i formen Graph vil ha den på `PATCH /planner/tasks/{id}/details`.
 *
 * Graph bruker et kart der nøkkelen er en klientgenerert identifikator — ikke
 * en array. Nøklene tildeles ikke av tjenesten; vi finner dem på selv, og de
 * trenger bare å være unike innenfor oppgaven. Å bygge et objekt med dynamiske
 * nøkler er noe av det klumpeteste Power Automate gjør, så vi sender det
 * ferdig i stedet for å be flyten om å sette det sammen.
 *
 * `orderHint` settes bevisst ikke. Planner sorterer på den, men formatet er en
 * egen sammenligningsalgoritme, og en ugyldig hint gir 400 på hele kallet.
 * Uten hint tildeler Planner sine egne — rekkefølgen kan avvike fra
 * innskrivingen, men oppgaven blir opprettet.
 */
function sjekklisteTilGraph(punkter) {
    const ut = {};
    for (const tekst of punkter) {
        ut[crypto.randomUUID()] = {
            '@odata.type': 'microsoft.graph.plannerChecklistItem',
            title: tekst,
            isChecked: false
        };
    }
    return ut;
}

/**
 * Tekst → HTML, trygt.
 *
 * Notatet kommer fra et fritekstfelt i editoren og kan inneholde <, > og &.
 * Sendes det urørt inn i et felt med contentType html, blir det enten
 * bortfiltrert eller tolket som markup — begge deler feil.
 */
function tilHtml(tekst) {
    return String(tekst || '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;');
}

/**
 * Notatet som HTML, med klikkbare adresser.
 *
 * Planner-oppgavens beskrivelse tar HTML på beta-endepunktet
 * (`notes: { content, contentType: 'html' }`). En bar adresse i ren tekst blir
 * ikke klikkbar der, så adresser gjøres om til ekte `<a>`.
 *
 * Notatfeltet er fritekst i editoren og har `$lenke` som standardinnhold, så
 * den som setter opp steget kan skrive tekst rundt lenka og bestemme hvor den
 * skal stå. Derfor legges det ikke på en lenke automatisk: da ville den som
 * plasserte den selv fått den to ganger.
 *
 * Adressen kan stå bar, eller som `[egen tekst]($lenke)` — se URL_I_TEKST.
 * Alt annet escapes: en avbrutt tag skal ikke kunne ødelegge resten av
 * beskrivelsen.
 *
 * Unntaket er et notat helt uten adresse. Da føyes skjemalenka til, så en
 * oppgave aldri står uten vei tilbake til skjemaet.
 *
 * Bakgrunn: Planner lar oss ikke styre hva kortet viser. `previewType` er
 * dokumentert som skrivbar på plannerTask, men Graph svarer «This field
 * cannot be modified» (prøvd 09.09.2026). Beskrivelsen er derfor det stedet
 * vi faktisk kan legge lenka.
 */
/**
 * Adresser i notatet — enten som Markdown-lenke eller bar.
 *
 * `[Bruk denne lenka]($lenke)` gir lenka en egen tekst. Uten den formen sto
 * valget mellom en lang, uleselig adresse midt i beskrivelsen, eller rå HTML
 * i et felt som escaper alt — og det siste er nettopp det som ble prøvd, og
 * kom ut som synlig markup i Planner.
 *
 * Syntaksen er ikke ny her. `md-editor.js` har en lenkeknapp som setter inn
 * akkurat `[tekst](url)`, og `parseMarkdown` i felt-render.js tolker den på
 * utfyllingssiden. Notatfeltet er dermed det eneste stedet den ikke virket.
 *
 * Bare http og https. Adressen havner i en href vi selv bygger, og `javascript:`
 * og `data:` skal ikke kunne komme dit gjennom et fritekstfelt. Alt annet i
 * parentesen blir stående som vanlig tekst.
 */
const MD_LENKE = /\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)/;
const NAKEN_URL = /https?:\/\/[^\s<>"')]+/;
const URL_I_TEKST = new RegExp(`${MD_LENKE.source}|${NAKEN_URL.source}`, 'g');
const HAR_ADRESSE = /https?:\/\//;

/**
 * Tegnsetting som avslutter en setning hører ikke til adressen.
 *
 * «Se $lenke.» er en helt vanlig måte å skrive på, og uten dette havnet
 * punktumet inni href-en. Lenka pekte da på en adresse som ikke finnes.
 * Parenteser og apostrof er allerede utenfor URL_I_TEKST.
 */
const HALE = /[.,;:!?]+$/;

function lagLenke(raaAdresse) {
    const hale = (raaAdresse.match(HALE) || [''])[0];
    const url = raaAdresse.slice(0, raaAdresse.length - hale.length);
    if (!url) return tilHtml(raaAdresse);
    return `<a href="${tilHtml(url)}">${tilHtml(url)}</a>${tilHtml(hale)}`;
}

/**
 * Adressene finnes i den RÅ teksten, ikke i den escapede.
 *
 * Rekkefølgen var motsatt før, og det holdt bare så lenge teksten ikke hadde
 * tegn som escapes. Sto adressen i anførselstegn — «Se "$lenke" her» — var
 * hermetegnet blitt til `&quot;` når mønsteret kjørte, og siden det ikke
 * inneholder noe `"` spiste adressen det og alt som fulgte.
 *
 * Nå deles linja på de rå treffene: teksten rundt escapes, adressen bygges
 * med tilHtml på både href og lenketekst.
 */
function medLenker(raaLinje) {
    let ut = '', sist = 0, m;
    URL_I_TEKST.lastIndex = 0;
    while ((m = URL_I_TEKST.exec(raaLinje)) !== null) {
        ut += tilHtml(raaLinje.slice(sist, m.index));
        // m[1] er satt bare når Markdown-formen traff. Da er lenketeksten
        // brukerens egen; ellers er adressen sin egen tekst.
        ut += m[1] !== undefined
            ? `<a href="${tilHtml(m[2])}">${tilHtml(m[1])}</a>`
            : lagLenke(m[0]);
        sist = m.index + m[0].length;
    }
    return ut + tilHtml(raaLinje.slice(sist));
}

function notatSomHtml(tekst, lenke) {
    const deler = [];
    const raa = String(tekst || '').trim();
    if (raa) {
        // Blanke linjer skiller avsnitt; enkle linjeskift blir <br>.
        for (const avsnitt of raa.split(/\r?\n\s*\r?\n/)) {
            const linjer = avsnitt.split(/\r?\n/).map(medLenker).join('<br>');
            if (linjer.trim()) deler.push(`<p>${linjer}</p>`);
        }
    }
    // Bare når notatet ikke selv peker noe sted.
    if (lenke && !HAR_ADRESSE.test(raa)) {
        deler.push(`<p><a href="${tilHtml(lenke)}">Åpne skjemaet</a></p>`);
    }
    return deler.join('');
}


/**
 * Planners egen typeetikett, utledet av filendelsen.
 *
 * Graph godtar bare et lite, lukket sett: dokumentformatene og «Other». En
 * verdi utenfor det gir 400 på hele details-kallet — ikke bare feil ikon, men
 * ingen oppgavedetaljer i det hele tatt, verken sjekkliste eller referanser.
 * Vi lærte det ved at «url» på skjemalenka veltet kallet 09.09.2026.
 *
 * Derfor er lista bevisst kort. «Pdf» er tatt ut selv om den ser plausibel ut:
 * gevinsten er et litt penere ikon, prisen ved å ta feil er at ingenting
 * kommer fram. Den avveiningen er ikke i tvil.
 */
const PLANNER_REFERANSETYPER = new Set(['Word', 'Excel', 'PowerPoint', 'Other']);

function vedleggstype(filnavn) {
    const e = String(filnavn || '').toLowerCase().split('.').pop();
    if (['doc', 'docx', 'rtf', 'odt'].includes(e)) return 'Word';
    if (['xls', 'xlsx', 'csv', 'ods'].includes(e)) return 'Excel';
    if (['ppt', 'pptx', 'odp'].includes(e)) return 'PowerPoint';
    return 'Other';
}

/**
 * Vedleggene i formen Graph vil ha dem på `PATCH /planner/tasks/{id}/details`.
 *
 * Som sjekklista er dette et kart, ikke en array — men her er NØKKELEN selve
 * adressen, og Graph krever at fire tegn er prosentkodet i den: `%`, `:`, `.`
 * og `@`. Rekkefølgen er ikke likegyldig — `%` må tas først, ellers dobbelkodes
 * de andre.
 *
 * `previewPriority` settes bevisst ikke, av samme grunn som `orderHint` på
 * sjekklistepunktene: formatet er en egen sammenligningsalgoritme, og en ugyldig
 * verdi gir 400 på hele kallet. Uten den tildeler Planner sin egen rekkefølge.
 */
function vedleggTilGraph(vedlegg) {
    const ut = {};
    for (const v of vedlegg) {
        if (!v.url) continue;
        const nokkel = v.url
            .replace(/%/g, '%25')
            .replace(/:/g, '%3A')
            .replace(/\./g, '%2E')
            .replace(/@/g, '%40');
        ut[nokkel] = {
            '@odata.type': 'microsoft.graph.plannerExternalReference',
            alias: v.filnavn,
            // Eksplisitt type går foran filendelsen — skjemalenka er ikke en
            // fil og har ingen endelse å utlede noe av. Men bare hvis Graph
            // kjenner verdien: en ukjent type velter hele kallet, så her er
            // «Other» alltid å foretrekke framfor å gjette.
            type: PLANNER_REFERANSETYPER.has(v.type) ? v.type : vedleggstype(v.filnavn)
        };
        // previewPriority settes bare der den er bedt om, og bare med en verdi
        // Microsoft selv bruker i dokumentasjonen: « !». Formatet er en egen
        // sammenligningsalgoritme, og en verdi vi finner på selv gir 400 på
        // hele details-kallet — altså ingen oppgavedetaljer i det hele tatt.
        //
        // De øvrige referansene står uten. Da tildeler Planner sine egne, og
        // den ene vi har pinnet blir liggende først.
        if (v.previewPriority) ut[nokkel].previewPriority = v.previewPriority;
    }
    return ut;
}

/**
 * Planner-delen av varslingspayloaden.
 *
 * Er `AnsvarligRolle` satt, løses den til konkrete mottakere her — flyten skal
 * slippe å kunne noe om rollemodellen vår. Løses den til ingen, faller vi
 * tilbake til stegets behandlere framfor å lage en oppgave uten eier.
 */
async function byggPlanner(steg, kontekst, { emne, lenke, skjema, behandlere, log, rolleOppslag = løsMottakere }) {
    const p = somPlannerOppgave(steg?.PlannerOppgave);
    let ansvarlige = behandlere;
    if (p.AnsvarligRolle) {
        const løst = await rolleOppslag({ Roller: [p.AnsvarligRolle] }, skjema, log);
        if (løst.length > 0) ansvarlige = løst;
        else log(`varsling: Planner-ansvarlig "${p.AnsvarligRolle}" har ingen innehavere — bruker behandlerne`);
    }
    const sjekkliste = byggSjekkliste(p.Sjekkliste, kontekst);

    // Skjemalenka er det eneste vedlegget på oppgaven.
    //
    // Skjemaets egne vedlegg lå her fram til 10.09.2026. De ble tatt ut fordi
    // de ikke tjente noen hensikt: filene nås gjennom skjemaet lenka peker
    // til, ett klikk unna, og adressene er bare brukbare for en behandler som
    // uansett må logge inn. En lang vedleggsliste gjorde oppgaven vanskeligere
    // å lese uten å gi behandleren noe hen ikke allerede hadde.
    const skjemalenke = lenke ? {
        // «Other» er den eneste gyldige verdien for noe som ikke er et
        // dokument. «url» ser riktigere ut, men Graph avviser den — se
        // PLANNER_REFERANSETYPER.
        filnavn: 'Lenke til skjemaet', url: lenke, type: 'Other',
        // « !» er verdien Microsoft bruker i sin egen dokumentasjon for den
        // første referansen. Med bare én referanse betyr den lite, men den er
        // gyldig og koster ingenting.
        previewPriority: ' !'
    } : null;

    const vedlegg = skjemalenke ? [skjemalenke] : [];

    return {
        tittel: erstattPlassholdere(p.Tittel, kontekst) || emne,
        plan: erstattPlassholdere(p.TeamOgPlan, kontekst),
        bucket: erstattPlassholdere(p.Bucket, kontekst),
        status: p.Status,
        prioritet: p.Prioritet,
        // Plassholderne løses FØR datoen tolkes. Uten det fikk løsForfallsdato
        // «{1-02}» ubehandlet, avviste den som ugyldig, og oppgaven gikk ut
        // uten frist — mens den samme referansen kom riktig ut i notatet, som
        // gikk gjennom erstattPlassholdere. Dette var det ene Planner-feltet
        // som ikke gjorde det.
        forfallsdato: løsForfallsdato(erstattPlassholdere(p.Forfallsdato, kontekst)),
        sjekkliste: sjekkliste,
        // Samme punkter, men i Graph-formen — se sjekklisteTilGraph.
        sjekkliste_graph: sjekklisteTilGraph(sjekkliste),
        // Ren tekst, som før — for en flyt som skriver til `description`.
        notat: erstattPlassholdere(p.Notater, kontekst) || `Åpne skjemaet: ${lenke}`,
        // Samme notat som HTML, med lenka som en ekte <a>. Beta-endepunktets
        // `notes: { content, contentType: 'html' }` tar denne. Lenka er alltid
        // med, også når noen har skrevet sitt eget notat.
        notat_html: notatSomHtml(erstattPlassholdere(p.Notater, kontekst), lenke),
        ansvarlige: ansvarlige.map(m => ({ epost: m.epost, navn: m.navn || '' })),
        // Lesbar form — for en flyt som vil bygge noe eget. Inneholder bare
        // skjemalenka, som `vedlegg_graph`.
        vedlegg,
        // Samme lenke i den formen Graph vil ha den.
        //
        // At lista er kort er ikke tilfeldig. Planner velger selv hva kortet
        // viser og foretrekker et bilde, saa et skjermbilde blant vedleggene
        // kapret kortet og lenka - som er det behandleren faktisk trenger -
        // ble liggende usett. previewType, som skulle styrt det, lar seg ikke
        // sette (se notatSomHtml). Med bare lenka er det ingenting aa kapre.
        vedlegg_graph: vedleggTilGraph(vedlegg)
    };
}

/** Teams-kanalinnlegg. Tomt team eller kanal betyr at flyten må bruke sin egen. */
function byggTeamskanal(steg, kontekst, { emne, html }) {
    const t = somTeamskanal(steg?.TeamsKanalInnlegg);
    return {
        team: erstattPlassholdere(t.Team, kontekst),
        kanal: erstattPlassholdere(t.Kanal, kontekst),
        tittel: erstattPlassholdere(t.Tittel, kontekst) || emne,
        innhold: erstattPlassholdere(t.Innhold, kontekst) || html
    };
}

/** Direktemelding i Teams. Uten eget oppsett brukes e-postmalen, som før. */
function byggTeamsMelding(steg, kontekst, { emne, html }) {
    const t = somTeamsMelding(steg?.TeamsMelding);
    return {
        tittel: erstattPlassholdere(t.Tittel, kontekst) || emne,
        innhold: erstattPlassholdere(t.Innhold, kontekst) || html
    };
}

/**
 * Lenke til et skjema.
 *
 * `side` avgjør hvor mottakeren havner. Behandlere skal til evaluering.html,
 * der de kan gjøre en beslutning. Innsenderen skal ikke dit: kvitteringen er
 * en bekreftelse, ikke en oppgave, og evaluering.html gir dessuten ingen
 * tilgang for den som bare har sendt inn.
 *
 * Query-param-navnene må matche sidene, som leser skjematype_id/skjema_id.
 */
function skjemaLenke(skjematypeId, skjemaId, request, side = 'evaluering.html') {
    const base = baseUrl(request);
    if (!base) return '';
    return `${base}/${side}?skjematype_id=${encodeURIComponent(skjematypeId)}&skjema_id=${encodeURIComponent(skjemaId)}`;
}

/**
 * Lenke til INNSENDERENS side om saken.
 *
 * En ekstern innsender (OTP eller utsending) har ingen innlogging, og en
 * vanlig skjemalenke ender på Entras innloggingsside. Lenka får derfor et
 * sak-token (lib/sak-token.js) bundet til saken og adressen — utstedt på
 * nytt for hver e-post. Innloggede innsendere får lenka uendret.
 *
 * Feiler utstedelsen (typisk OTP_HMAC_KEY mangler), sendes den vanlige lenka
 * og årsaken logges. En e-post uten en virkende lenke er bedre enn ingen
 * e-post — men den skal kunne spores.
 */
function innsenderLenke(skjema, side, request, log = () => {}) {
    const lenke = skjemaLenke(skjema?.Skjematype_id, skjema?.Skjema_id, request, side);
    if (!lenke || !erEksternInnsender(skjema)) return lenke;
    const mottaker = String(skjema?.Innsender_Epost || skjema?.Innsender_epost || '').trim().toLowerCase();
    if (!mottaker) return lenke;
    try {
        const t = sakToken.utsted({ skjematypeId: skjema.Skjematype_id, skjemaId: skjema.Skjema_id, mottaker });
        return `${lenke}&t=${encodeURIComponent(t)}`;
    } catch (e) {
        log(`varsling: kunne ikke lage sak-token for ${skjema?.Skjema_id} — sender lenke som krever innlogging: ${e.message}`);
        return lenke;
    }
}

function harEpostVarsling(steg) {
    if (!steg) return false;
    if (!steg.Varsling) return true;
    const v = Array.isArray(steg.Varsling) ? steg.Varsling : [];
    return v.includes('epost');
}

// Returnerer valgte kanaler (epost/teams/planner/teamskanal).
// Default (hvis Varsling ikke satt): ['epost'] — matcher tidligere oppførsel.
function aktiveKanaler(steg) {
    const v = Array.isArray(steg?.Varsling) ? steg.Varsling : null;
    if (!v || v.length === 0) return ['epost'];
    return v.filter(k => ['epost', 'teams', 'planner', 'teamskanal'].includes(k));
}

/**
 * Mottakerne for et behandlingssteg: Personer, Roller OG Team.
 *
 * Alle tre er kilder til hvem som kan behandle steget — se
 * `behandling.js:105`, som teller dem likt både for tilgang og for «alle må
 * avgjøre». Varslingen kjente bare de to første fram til 16.09.2026, og et
 * steg som pekte på et team ga derfor null mottakere. Utslaget var ikke en
 * feil, men taushet: `sendBehandlerVarsling` hopper over når lista er tom,
 * og behandlerne fikk hverken e-post eller Planner-oppgave.
 *
 * Det som gjorde den vanskelig å se, var at en konkret person i samme felt
 * virket helt fint.
 *
 * Feil i ett oppslag skal ikke ta de andre mottakerne med seg — en rolle
 * eller et team som ikke finnes, er ikke grunn til å la resten stå uten
 * varsel. Derfor `catch` per oppføring, som før.
 */
async function samleBehandlerMottakere(steg) {
    // Returnerer array av { epost, navn }
    const seen = new Set();
    const out = [];
    const leggTil = (ep, navn) => {
        const e = String(ep || '').trim().toLowerCase();
        if (!e || seen.has(e)) return;
        seen.add(e);
        out.push({ epost: e, navn: navn || '' });
    };

    // En feltreferanse som fortsatt står her er IKKE en adresse. Den skulle
    // vært ekspandert ved innsending (feltperson.js); står den igjen, er
    // skjemaet enten et utkast eller så gikk ekspansjonen galt. Å sende til
    // «{2-01}» ville uansett bare gitt en sprettert fra e-postserveren.
    for (const p of (steg?.Personer || [])) {
        if (feltperson.erFeltreferanse(p)) continue;
        leggTil(p, '');
    }

    for (const r of (steg?.Roller || [])) {
        try {
            for (const i of await rollerStorage.hentInnehavere(r)) {
                leggTil(i.EP || i.UPN, [i.EN, i.FN].filter(Boolean).join(', '));
            }
        } catch (_) { /* prøv neste */ }
    }

    for (const t of (steg?.Team || [])) {
        try {
            for (const m of await teamStorage.hentMedlemmerDetaljert(t)) {
                leggTil(m.EP, m.Navn || [m.EN, m.FN].filter(Boolean).join(', '));
            }
        } catch (_) { /* prøv neste */ }
    }

    return out;
}

/**
 * Behandlerne per steg, med navn — for oppsummeringen i visning.html.
 *
 * Bygger på `samleBehandlerMottakere`, SAMME funksjon som avgjør hvem som får
 * e-post. Det er hele poenget: står det et navn i oppsummeringen som ikke
 * fikk varselet, er en av de to gal, og da skal de gå i stykker sammen.
 * Oppsummeringen leste `steg.Personer` direkte til 23.09.2026, og et steg med
 * rollebasert behandler sto derfor tomt — selv om e-posten gikk til rett
 * person.
 *
 * To ulike spørsmål, avhengig av hvor steget står:
 *
 *   Uavgjort  → HVEM KAN behandle det. Rolleoppslag, som i varslingen.
 *   Avgjort   → HVEM GJORDE det. Står allerede i `BehandletAv`, og er det
 *               mer interessante svaret. At det også sparer oss for
 *               rolleoppslag på hvert eneste sidevisning er en bonus, ikke
 *               grunnen.
 *   Hoppet over → ingen av delene.
 *
 * Navnet hentes fra Brukernavn-tabellen når rolleoppslaget ikke ga et —
 * konkrete `Personer` er bare adresser. Har brukeren aldri logget inn, blir
 * navnet tomt, og kalleren viser adressen alene.
 *
 * @returns {Promise<Object>} { "<stegnr>": { kandidater: [{epost,navn}], behandletAv: [{epost,navn}] } }
 */
async function behandlereForVisning(behandling) {
    const brukernavn = require('./brukernavn-storage');
    const ut = {};
    // Én oppslagsrunde per adresse, ikke per steg. Samme person står ofte på
    // flere steg.
    const navneCache = new Map();

    async function medNavn(epost, kjentNavn) {
        const e = String(epost || '').trim().toLowerCase();
        if (!e) return null;
        if (kjentNavn) return { epost: e, navn: kjentNavn };
        // Sentinelverdier er ikke personer og skal ikke slås opp.
        if (e === 'ekstern-flyt' || e === 'alle-behandlere') return { epost: e, navn: '' };
        if (!navneCache.has(e)) {
            navneCache.set(e, await brukernavn.hentNavn(e).catch(() => ''));
        }
        return { epost: e, navn: navneCache.get(e) || '' };
    }

    for (const steg of (behandling || [])) {
        const nr = String(steg?.Steg ?? '');
        if (!nr) continue;
        const beslutning = Number(steg?.Beslutning || 0);
        const rad = { kandidater: [], behandletAv: [] };

        if (beslutning === 0) {
            for (const m of await samleBehandlerMottakere(steg)) {
                const b = await medNavn(m.epost, m.navn);
                if (b) rad.kandidater.push(b);
            }
        } else if (beslutning !== 5) {
            // «alle-behandlere» er en markør for at steget ble avgjort av
            // flere, ikke en adresse. De virkelige aktørene ligger i
            // Beslutninger — uten dette hadde oppsummeringen vist ordet
            // «alle-behandlere» som om det var et navn.
            const aktorer = String(steg.BehandletAv || '') === 'alle-behandlere'
                ? (steg.Beslutninger || []).map(b => b.Aktor)
                : [steg.BehandletAv];
            const sett = new Set();
            for (const a of aktorer) {
                const b = await medNavn(a, '');
                if (b && !sett.has(b.epost)) { sett.add(b.epost); rad.behandletAv.push(b); }
            }
        }

        ut[nr] = rad;
    }
    return ut;
}

function standardFerdigVarsling() {
    return {
        Emne: 'Ferdig behandlet: "$skjemanavn"',
        Tekst:
            '<p>Hei,</p>' +
            '<p>Skjemaet "<b>$skjemanavn</b>" ($skjema_id) er ferdig behandlet.</p>' +
            '<p><a href="$lenke">Åpne skjemaet</a></p>'
    };
}

/**
 * Løs et mottakeroppsett { Personer, Roller } til e-postadresser.
 *
 * Både rollestrengene og personoppføringene kan ha feltreferanser —
 * "Klassesjef({2-01})" og "{2-01}" — og de slås opp mot skjemaets svar her og
 * nå, ikke mot det som ble frosset ved innsending. Det er trygt fordi
 * kryptering først skjer i det skjemaet lagres med status 5: så lenge kalleren
 * holder på skjemaet før den lagringen, er svarene i klartekst.
 *
 * Peker referansen på et flervalgsfelt, blir det én rolle — eller én mottaker
 * — per valg, samme regel som for behandlingssteg.
 */
async function løsMottakere(oppsett, skjema, log = () => {}) {
    if (!oppsett) return [];

    // Personer først: en referanse som ikke lar seg løse skal si fra her, ikke
    // forsvinne inn i en tom mottakerliste lenger nede.
    const { personer, uloste: ulostePersoner, ugyldige } = feltperson.ekspanderPersoner(
        oppsett.Personer || [], skjema?.Seksjoner || []);
    for (const u of ulostePersoner) {
        log(`varsling: mottakeren "${u.mal}" ga ingen adresse — ${u.grunn}`);
    }
    for (const u of ugyldige) {
        log(`varsling: mottakeren "${u.mal}" ga "${u.verdi}", som ikke er en e-postadresse — hoppes over`);
    }

    const roller = [];
    for (const mal of (oppsett.Roller || [])) {
        if (!dynamiskRolle.erDynamisk(mal)) {
            if (!roller.includes(mal)) roller.push(mal);
            continue;
        }
        try {
            const { roller: løste, ulost } = await dynamiskRolle.ekspanderRolleStreng(mal, skjema?.Seksjoner || []);
            if (ulost) {
                log(`varsling: mottakerrollen "${mal}" viser til et ubesvart felt — hoppes over`);
                continue;
            }
            for (const r of løste) if (!roller.includes(r)) roller.push(r);
        } catch (e) {
            log(`varsling: kunne ikke løse opp mottakerrollen "${mal}" — ${e.message}`);
        }
    }
    // Personer + roller slås sammen og dedupliseres av samleBehandlerMottakere.
    return await samleBehandlerMottakere({ Personer: personer, Roller: roller });
}

/**
 * Som løsMottakere, men forteller hva som skjedde med hver enkelt rollestreng.
 *
 * Brukes av varslingsdiagnosen. Uten den er «rollen ga ingen mottakere» umulig
 * å skille fra «feltet ga ingen roller» — begge ender med en tom liste.
 * `vurderte` viser hvilke rollestrenger feltsvarene faktisk ble til, så det
 * synes med én gang om alle valgene i et flervalgsfelt ble lest.
 */
async function forklarMottakere(oppsett, skjema) {
    const roller = [];
    for (const mal of (oppsett?.Roller || [])) {
        if (!dynamiskRolle.erDynamisk(mal)) {
            const innehavere = await rollerStorage.hentInnehavere(mal).catch(() => []);
            roller.push({
                mal, dynamisk: false,
                perRolle: [{ rolle: mal, antallInnehavere: innehavere.length, innehavere: innehavere.map(i => i.EP || i.UPN) }]
            });
            continue;
        }
        let resultat;
        try {
            resultat = await dynamiskRolle.ekspanderRolleStreng(mal, skjema?.Seksjoner || []);
        } catch (e) {
            roller.push({ mal, dynamisk: true, feil: e.message, perRolle: [] });
            continue;
        }
        if (resultat.ulost) {
            roller.push({ mal, dynamisk: true, ulost: true, melding: 'Feltet er ubesvart — ingen roller å slå opp', perRolle: [] });
            continue;
        }
        const perRolle = [];
        for (const r of resultat.roller) {
            const innehavere = await rollerStorage.hentInnehavere(r).catch(() => []);
            perRolle.push({ rolle: r, antallInnehavere: innehavere.length, innehavere: innehavere.map(i => i.EP || i.UPN) });
        }
        roller.push({ mal, dynamisk: true, vurderte: resultat.vurderte, perRolle });
    }
    // Diagnosen skal vise BÅDE malen og det den ble til. «{2-01}» alene sier
    // ikke om feltet var besvart, og adressen alene skjuler at den kom fra et
    // svar innsenderen kan endre.
    const { personer, uloste, ugyldige } = feltperson.ekspanderPersoner(
        oppsett?.Personer || [], skjema?.Seksjoner || []);
    return {
        personer,
        personerMal: oppsett?.Personer || [],
        personerUloste: uloste,
        personerUgyldige: ugyldige,
        roller
    };
}

/**
 * Send innsender-kvittering. Kalles ved innsending.
 *
 * `Innsenderkvittering.Kopi` ({ Personer, Roller }) får samme melding, i
 * kopi-feltet på én e-post og ikke som en e-post hver. Ferdigvarslingen er
 * noe annet — egne mottakere og egen tekst — og sendes også for skjematyper
 * uten behandlingssteg når den er slått på (fra 26.11.2026).
 *
 * opts: { log, request } — request brukes for base_url-fallback.
 */
async function sendInnsenderKvittering(skjema, skjematype, opts = {}) {
    const log = opts.log || (() => {});
    const kv = skjematype?.Innsenderkvittering || {};
    if (kv.Aktiv === false) {
        log('varsling: Innsenderkvittering deaktivert — hopper over');
        return { status: 'hoppet-over' };
    }
    const til = String(skjema?.Innsender_Epost || skjema?.Innsender_epost || '').trim().toLowerCase();
    const kopi = await løsMottakere(kv.Kopi, skjema, log);
    const mottakere = [
        ...(til ? [{ epost: til, navn: skjema?.Innsender_Navn || '' }] : []),
        ...kopi.filter(k => k.epost !== til)
    ];
    if (mottakere.length === 0) {
        log('varsling: Ingen innsender-epost og ingen kopimottakere — hopper over');
        return { status: 'hoppet-over' };
    }
    if (!til) log(`varsling: ingen innsender-epost, men ${kopi.length} kopimottaker(e) — sender til dem`);

    const mal = kv.Aktiv === true || kv.Emne || kv.Tekst ? kv : standardKvittering();

    /** Én e-post: første mottaker i TIL, resten i KOPI. */
    const send = (liste, lenke) => {
        const kontekst = byggKontekst({ skjema, skjematype, lenke });
        return sendEpostViaFlyt({
            handling: 'sendInnsenderKvittering',
            mottakere: liste,
            // Kopimottakerne sendes også for seg, så flyten kan sette dem i
            // KOPI-feltet på én e-post i stedet for å gi hver sin. De ligger
            // fortsatt i `mottakere` — se flyt-kaller.js for hvorfor.
            //
            // `liste.slice(1)` og ikke `kopi`: liste[0] er den som skal stå i
            // TIL-feltet, og det er innsenderen når vi har adressen hans,
            // ellers første kopimottaker. Å regne kopi ut fra lista vi faktisk
            // sender gjør at samme adresse ikke kan ende både i TIL og i KOPI.
            kopi: liste.slice(1),
            emne: erstattPlassholdere(mal.Emne || standardKvittering().Emne, kontekst),
            html: erstattPlassholdere(mal.Tekst || standardKvittering().Tekst, kontekst),
            lenke,
            skjemaId: skjema.Skjema_id,
            skjematypeId: skjema.Skjematype_id,
            skjemaNavn: kontekst.skjemanavn,
            request: opts.request
        }, log);
    };

    // En ekstern innsender får en lenke med sak-token. Den lenka er
    // innsenderens adgang til saken, og skal ikke ligge i en e-post
    // kopimottakerne også leser — da blir det to e-poster: én til
    // innsenderen med tokenet, og én til kopimottakerne med den vanlige
    // lenka, som de logger inn med.
    const lenke = skjemaLenke(skjema.Skjematype_id, skjema.Skjema_id, opts.request, 'visning.html');
    if (til && erEksternInnsender(skjema)) {
        const innsender = mottakere.slice(0, 1);
        const andre = mottakere.slice(1);
        const svar = await send(innsender, innsenderLenke(skjema, 'visning.html', opts.request, log));
        if (andre.length === 0) return svar;
        return { status: svar?.status, innsender: svar, kopi: await send(andre, lenke) };
    }
    return await send(mottakere, lenke);
}

async function sendBehandlerVarsling(skjema, skjematype, steg, opts = {}) {
    const log = opts.log || (() => {});
    if (!steg) return { status: 'hoppet-over', melding: 'Ingen steg' };
    // En purring (forventet behandlingstid er ute) går som e-post og
    // Teams-melding — ikke som en ny Planner-oppgave eller et nytt innlegg i
    // kanalen hver uke. Har steget ingen av de to, går den som e-post.
    const purring = opts.purring || null;
    const aktive = aktiveKanaler(steg);
    const kanaler = purring
        ? (aktive.filter(k => k === 'epost' || k === 'teams').length
            ? aktive.filter(k => k === 'epost' || k === 'teams') : ['epost'])
        : aktive;
    if (kanaler.length === 0) {
        log(`varsling: steg ${steg.Steg} har ingen aktive kanaler — hopper over`);
        return { status: 'hoppet-over' };
    }
    const mottakere = await samleBehandlerMottakere(steg);
    if (mottakere.length === 0) {
        log(`varsling: steg ${steg.Steg} har ingen mottakere — hopper over`);
        return { status: 'hoppet-over' };
    }
    const mal = (steg.TilBehandler?.Emne || steg.TilBehandler?.Tekst) ? steg.TilBehandler : standardTilBehandler();
    const lenke = skjemaLenke(skjema.Skjematype_id, skjema.Skjema_id, opts.request);
    // Registeret med bare denne saken, der behandleren kan rette svarene.
    // Bare til behandler: tilgangen følger av å ha et aktivt steg
    // (lib/skrivetilgang.js), og andre mottakere ville møtt en avvisning.
    const registerlenke = skjemaLenke(skjema.Skjematype_id, skjema.Skjema_id, opts.request, 'register.html');
    const kontekst = byggKontekst({ skjema, skjematype, steg, lenke, registerlenke });
    let emne = erstattPlassholdere(mal.Emne || standardTilBehandler().Emne, kontekst);
    let html = erstattPlassholdere(mal.Tekst || standardTilBehandler().Tekst, kontekst);
    if (purring) {
        const over = purring.dagerOver > 0 ? ` for ${purring.dagerOver} dag${purring.dagerOver === 1 ? '' : 'er'} siden` : ' i dag';
        emne = `Påminnelse: ${emne}`;
        html = `<p><strong>Påminnelse:</strong> forventet behandlingstid for dette steget `
            + `(${purring.dager} dager) gikk ut${over}. Du får en påminnelse `
            + `${PURRE_INTERVALL_DAGER === 7 ? 'hver uke' : `hver ${PURRE_INTERVALL_DAGER}. dag`} til steget er avgjort.</p>` + html;
    }
    // Hver kanal får sitt eget oppsett fra steget, med e-postmalen som
    // fallback. Bygges bare for kanaler som faktisk er på, så payloaden ikke
    // vokser med felter flyten skal ignorere.
    const planner = kanaler.includes('planner')
        ? await byggPlanner(steg, kontekst, { emne, lenke, skjema, behandlere: mottakere, log })
        : null;
    const teamskanal = kanaler.includes('teamskanal')
        ? byggTeamskanal(steg, kontekst, { emne, html })
        : null;
    const teams = kanaler.includes('teams')
        ? byggTeamsMelding(steg, kontekst, { emne, html })
        : null;

    return await sendVarslerViaFlyt({
        handling: 'sendBehandlingsVarsling',
        mottakere,
        varslinger: kanaler,
        emne, html, lenke,
        planner, teamskanal, teams,
        skjemaId: skjema.Skjema_id,
        skjematypeId: skjema.Skjematype_id,
        skjemaNavn: kontekst.skjemanavn,
        stegnavn: kontekst.stegnavn,
        request: opts.request
    }, log);
}

/**
 * Logg utfallet av en bunke varslinger. Venter på alle, kaster aldri.
 *
 * **Grunnen til at dette er en funksjon og ikke to kodeblokker:** de to
 * stedene som sender varslinger gjorde det ulikt. Beslutningsveien brukte
 * `Promise.allSettled` og logget hvert utfall som ikke var `ok` — den ble
 * rettet en gang nettopp fordi «resultatene ble kastet før, så en varsling
 * som ble hoppet over etterlot seg ingen spor».
 *
 * Innsendingsveien brukte fortsatt `Promise.all(...).catch(...)` til
 * 16.10.2026. Den fanget bare en REJECT — og `kallVarslingFlyt` kaster ikke;
 * den returnerer `{ status: 'feil' }`. Et kall som ble hoppet over, tørrkjørt
 * eller feilet ved innsending etterlot seg derfor ingenting i det hele tatt.
 *
 * Det var ikke en teoretisk mangel: 16.10.2026 ble en flyt ikke kalt i dev,
 * og loggen var tom. Diagnosen sa at alt var i orden, fordi den svarer på
 * «ville den sendt NÅ», ikke på «hva skjedde den gangen».
 *
 * `merkelapp` sier hvilken av veiene linja kom fra — ellers er to like
 * meldinger i loggen umulige å skille.
 */
async function loggVarslingsutfall(varslinger, log, merkelapp) {
    const resultater = await Promise.allSettled(varslinger);
    try {
        for (const r of resultater) {
            if (r.status === 'rejected') {
                log(`varsling (${merkelapp}): FEIL — ${r.reason?.message || r.reason}`);
                continue;
            }
            for (const v of (Array.isArray(r.value) ? r.value : [r.value])) {
                if (v?.status && v.status !== 'ok') {
                    log(`varsling (${merkelapp}): ${v.status}${v.melding ? ' — ' + v.melding : ''}`);
                }
            }
        }
    } catch (_) { /* logging skal aldri velte noe */ }
    return resultater;
}

async function sendVarslingAktiveSteg(skjema, skjematype, aktiveSteg, opts = {}) {
    const log = opts.log || (() => {});
    const resultater = [];
    for (const s of aktiveSteg || []) {
        try {
            resultater.push(await sendBehandlerVarsling(skjema, skjematype, s, opts));
        } catch (e) {
            log(`varsling: FEIL for steg ${s?.Steg}: ${e.message}`);
            resultater.push({ status: 'feil', melding: e.message });
        }
    }
    return resultater;
}

async function sendBeslutningVarsling(skjema, skjematype, steg, beslutningNr, beslutningTekst, kommentar, opts = {}) {
    const log = opts.log || (() => {});
    const til = skjema?.Innsender_Epost || skjema?.Innsender_epost || '';
    if (!til) return { status: 'hoppet-over', melding: 'Ingen innsender-epost' };

    const fraBehandler = Array.isArray(steg?.FraBehandler) ? steg.FraBehandler : [];
    const treff = fraBehandler.find(f => Number(f.BeslutningNr) === Number(beslutningNr));
    const mal = treff && (treff.Emne || treff.Tekst) ? treff : standardFraBehandler();

    // Beslutningen går til innsenderen, som ikke har tilgang til
    // behandlersiden.
    //
    // Hvilken side avhenger av hva beslutningen BETYR. Ved ompuss skal
    // innsenderen rette skjemaet, ikke lese det — og visning.html er
    // skrivebeskyttet. Lenka førte dermed til en blindvei: «Fikses», uten
    // noen måte å fikse på (meldt 05.10.2026).
    //
    // index.html med skjema_id åpner skjemaet for utfylling igjen, samme vei
    // som «Fortsett» på et mellomlagret skjema. Lagringen godtar det: status
    // 3 → 2 teller som en ny innsending, så varslinger går ut på nytt og
    // dynamiske roller ekspanderes fra malen.
    //
    // Regelen for «er dette en ompuss» kommer fra behandling.js, samme sted
    // som lagringen spør.
    const ompuss = erOmpussValg(finnBeslutningsvalg(steg, beslutningNr));
    const lenke = innsenderLenke(skjema, ompuss ? 'index.html' : 'visning.html', opts.request, log);
    const kontekst = byggKontekst({
        skjema, skjematype, steg,
        beslutningTekst,
        kommentar,
        lenke
    });
    const emne = erstattPlassholdere(mal.Emne || standardFraBehandler().Emne, kontekst);
    const html = erstattPlassholdere(mal.Tekst || standardFraBehandler().Tekst, kontekst);
    return await sendEpostViaFlyt({
        handling: 'sendBeslutningVarsling',
        mottakere: [{ epost: til, navn: skjema?.Innsender_Navn || '' }],
        emne, html, lenke,
        skjemaId: skjema.Skjema_id,
        skjematypeId: skjema.Skjematype_id,
        skjemaNavn: kontekst.skjemanavn,
        stegnavn: kontekst.stegnavn,
        request: opts.request
    }, log);
}

/**
 * Plassholderne i ferdigvarslingen.
 *
 * `$beslutning`, `$kommentar` og `$stegnavn` er utfallet — den siste
 * beslutningen som ble tatt, samme regel som registeret og datauttrekket
 * (`sisteBeslutning` i lib/datauttrekk.js). Til 02.12.2026 ble konteksten
 * bygget uten dem, og «Resultatet av søknaden er $beslutning» kom fram som
 * «Resultatet av søknaden er .». Editoren tilbød plassholderen, og ingenting
 * sa fra.
 *
 * En skjematype uten behandlingssteg har ingen beslutning; da står de tomme.
 */
function ferdigKontekst(skjema, skjematype, lenke) {
    const utfall = sisteBeslutning(skjema);
    return byggKontekst({
        skjema, skjematype, lenke,
        steg: utfall ? { Stegnavn: utfall.steg } : null,
        // Avsluttet uten behandler (lib/innsenders-leder.js): samme ord som
        // registeret bruker for en sak uten beslutning.
        beslutningTekst: utfall?.tekst || (skjema?.IkkeBehandlet ? 'Ikke behandlet' : null),
        kommentar: utfall?.kommentar || null
    });
}

/**
 * Varsling når hele skjemaet er ferdig behandlet — altså når siste
 * behandlingssteg er avgjort og skjemaet går til status 5.
 *
 * Skjematypen konfigurerer:
 *   Ferdigvarsling: { Aktiv, Mottakere: { Personer, Roller }, Emne, Tekst, Format }
 *
 * Mottakerrollene kan ha feltreferanser, og de løses opp mot svarene i det
 * øyeblikket skjemaet blir ferdig. Kalleren MÅ sende inn skjemaet slik det er
 * før kryptering — se løsMottakere.
 *
 * Skjematyper uten behandlingssteg går rett til ferdig ved innsending. De
 * bruker `Innsenderkvittering.Kopi` i stedet.
 */
async function sendFerdigVarsling(skjema, skjematype, opts = {}) {
    const log = opts.log || (() => {});
    const fv = skjematype?.Ferdigvarsling || {};
    if (fv.Aktiv !== true) {
        // Uten denne linja er «det kom ingen e-post» umulig å skille fra
        // «skjematypen har ikke slått den på».
        log(`varsling: ferdigvarsling ikke aktivert for skjematype ${skjema?.Skjematype_id}`
            + ` (Ferdigvarsling ${skjematype?.Ferdigvarsling ? `finnes, Aktiv=${JSON.stringify(fv.Aktiv)}` : 'mangler helt'})`);
        return { status: 'hoppet-over', melding: 'Ferdigvarsling ikke aktivert' };
    }

    const mottakere = await løsMottakere(fv.Mottakere, skjema, log);
    if (mottakere.length === 0) {
        log('varsling: ferdigvarsling har ingen mottakere — hopper over');
        return { status: 'hoppet-over', melding: 'Ingen mottakere' };
    }

    const lenke = skjemaLenke(skjema.Skjematype_id, skjema.Skjema_id, opts.request);
    const kontekst = ferdigKontekst(skjema, skjematype, lenke);
    const emne = erstattPlassholdere(fv.Emne || standardFerdigVarsling().Emne, kontekst);
    const html = erstattPlassholdere(fv.Tekst || standardFerdigVarsling().Tekst, kontekst);
    log(`varsling: ferdigvarsling for ${skjema.Skjema_id} til ${mottakere.length} mottaker(e)`);
    return await sendEpostViaFlyt({
        handling: 'sendFerdigVarsling',
        mottakere,
        emne, html, lenke,
        skjemaId: skjema.Skjema_id,
        skjematypeId: skjema.Skjematype_id,
        skjemaNavn: kontekst.skjemanavn,
        request: opts.request
    }, log);
}

/**
 * Varsle om et nytt innlegg i samtalen.
 *
 * Mottakerne er de andre deltakerne: innsenderen og behandlerne på aktive
 * steg. Avsenderen selv får ikke varsel om sitt eget innlegg — det er den
 * enkleste og mest irriterende feilen i en chat.
 *
 * Behandlere som har dempet saken hoppes over. Innsenderen kan ikke dempe (se
 * `lib/samtale-tilgang.js`): hen har én sak å forholde seg til og må være
 * mulig å nå.
 *
 * Teksten i innlegget er IKKE med i varselet. To grunner, og den andre er den
 * viktigste:
 *
 *   E-post er ikke stedet samtalen skal leses. Er teksten med, svarer folk på
 *   e-posten, og da er vi tilbake til trådstrengene dette skulle erstatte.
 *
 *   Samtalen er ukryptert i vår lagring fordi den er en delt kanal med
 *   innsenderen til stede. Et varsel går ut av den kanalen, til en innboks vi
 *   ikke vet noe om. Da skal ikke innholdet følge med.
 */
async function sendSamtaleVarsling(skjema, skjematype, innlegg, opts = {}) {
    const log = opts.log || (() => {});
    const samtaleStorage = require('./samtale-storage');

    const avsender = String(innlegg?.Avsender || '').trim().toLowerCase();
    const skjematypeId = skjema?.Skjematype_id;
    const skjemaId = skjema?.Skjema_id;

    // Innsenderen. Kan ikke dempe, men skal ikke varsles om sitt eget innlegg.
    const innsender = String(skjema?.Innsender_Epost || skjema?.Innsender_epost || '').trim().toLowerCase();
    const mottakere = [];
    if (innsender && innsender !== avsender) {
        mottakere.push({ epost: innsender, navn: skjema?.Innsender_Navn || '' });
    }

    // Behandlerne på aktive steg.
    const { beregnAktiveSteg } = require('./behandling');
    for (const steg of beregnAktiveSteg(skjema)) {
        for (const m of await samleBehandlerMottakere(steg)) {
            if (m.epost === avsender) continue;
            if (mottakere.some(x => x.epost === m.epost)) continue;
            mottakere.push(m);
        }
    }

    if (mottakere.length === 0) {
        log('samtale-varsling: ingen andre deltakere — hopper over');
        return { status: 'hoppet-over' };
    }

    // Demping er per sak og per bruker. Innsenderen filtreres ikke bort her:
    // hen kan ikke dempe, og et oppslag som feilet ville ellers kunnet stanse
    // varselet til den ene som må nås.
    const aktuelle = [];
    for (const m of mottakere) {
        if (m.epost === innsender) { aktuelle.push(m); continue; }
        if (await samtaleStorage.erDempet(skjematypeId, skjemaId, m.epost)) continue;
        aktuelle.push(m);
    }
    if (aktuelle.length === 0) {
        log('samtale-varsling: alle mottakere har dempet saken — hopper over');
        return { status: 'hoppet-over' };
    }

    // Innsenderen leser samtalen på kvitteringen, behandlerne i
    // evaluering.html. Én felles lenke ville sendt den ene parten til en side
    // hen ikke har tilgang til — og da ser det ut som at samtalen er borte.
    //
    // kvittering.html og ikke visning.html: kvitteringen er siden innsenderen
    // allerede kjenner fra innsendingen, og den viser nå samtalen selv i
    // stedet for å peke videre til den.
    //
    // Derfor to kall, ett per gruppe, med hver sin ferdig oppløste $lenke.
    // Payloaden har riktignok et `lenker`-felt for URL per mottaker, men INGEN
    // kaller har noensinne satt det — flytens håndtering av det er uprøvd, og
    // en varsling er ikke stedet å prøve den ut. To kall bruker bare mekanikk
    // som allerede går i produksjon hver dag.
    const kontekst = byggKontekst({ skjema, skjematype, lenke: undefined });
    const navn = innlegg?.AvsenderNavn || innlegg?.Avsender || 'En deltaker';
    const emne = `Ny samtale om "${kontekst.skjemanavn}" (${skjemaId})`;

    // Varselet sendes bare ved det FØRSTE innlegget (se `skalVarsle` i
    // samtale-tilgang.js), så teksten sier at en samtale er startet. «Nytt
    // innlegg» ville vist til en tråd mottakeren ennå ikke vet om.
    //
    // Teksten i innlegget er bevisst ikke med — se kommentaren over funksjonen.
    const brødtekst = `<p>${navn} har startet en samtale om skjemaet `
        + `"${kontekst.skjemanavn}" (${skjemaId}).</p>`
        + `<p><a href="$lenke">Åpne samtalen</a></p>`
        + `<p>Du får ikke varsel om hvert svar i samtalen. Åpne lenken for å se hele tråden.</p>`;

    const grupper = [
        { side: 'kvittering.html', mottakere: aktuelle.filter(m => m.epost === innsender) },
        { side: 'evaluering.html', mottakere: aktuelle.filter(m => m.epost !== innsender) }
    ];

    const resultater = [];
    for (const g of grupper) {
        if (g.mottakere.length === 0) continue;
        // Innsenderens lenke bærer sak-token hvis hen er ekstern; behandlernes
        // gjør det aldri — de logger inn.
        const lenke = (g.side === 'kvittering.html'
            ? innsenderLenke(skjema, g.side, opts.request, log)
            : skjemaLenke(skjematypeId, skjemaId, opts.request, g.side)) + '#samtale';
        resultater.push(await sendEpostViaFlyt({
            handling: 'sendSamtaleVarsling',
            mottakere: g.mottakere,
            emne,
            html: erstattPlassholdere(brødtekst, { ...kontekst, lenke }),
            lenke,
            skjemaId, skjematypeId,
            skjemaNavn: kontekst.skjemanavn
        }, log));
    }
    log(`samtale-varsling: ${aktuelle.length} mottaker(e) i ${resultater.length} kall`);
    return { status: 'ok', resultater };
}

module.exports = {
    behandlereForVisning,
    sendSamtaleVarsling,
    sendInnsenderKvittering,
    sendBehandlerVarsling,
    sendVarslingAktiveSteg,
    loggVarslingsutfall,
    sendBeslutningVarsling,
    sendFerdigVarsling,
    _ferdigKontekst: ferdigKontekst,
    løsMottakere,
    forklarMottakere,
    _samleBehandlerMottakere: samleBehandlerMottakere,
    _skjemaLenke: skjemaLenke,
    _innsenderLenke: innsenderLenke,
    // Diagnosen trenger å kunne stille de samme spørsmålene som utsendingen.
    aktiveKanaler, samleBehandlerMottakere,
    // Standardmalene. Editoren viser de samme tekstene som forslag, og
    // api/test/standardmaler.test.js krever at de er identiske — ellers viser
    // editoren én tekst og utsendingen bruker en annen.
    standardKvittering, standardTilBehandler, standardFraBehandler, standardFerdigVarsling,
    // Kanaloppsett — rene funksjoner, testet i api/test/varsling-kanaler.test.js
    somPlannerOppgave, somTeamskanal, somTeamsMelding,
    løsForfallsdato, byggSjekkliste, sjekklisteTilGraph, byggPlanner, byggTeamskanal, byggTeamsMelding,
    vedleggTilGraph, vedleggstype, notatSomHtml, tilHtml,
    PLANNER_STATUS, PLANNER_PRIORITET
};
