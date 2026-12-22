/**
 * Diagnose av en skjematype: hva vil feile når den brukes?
 *
 * Et skjema kan lagres og se helt riktig ut, og likevel være ødelagt på en
 * måte som først viser seg ved første innsending — som regel i en flyt, hos
 * noen andre, uten at skjemaeier får vite det. Et teamnavn med skrivefeil,
 * en bucket som ikke finnes, en rolle ingen er medlem av. Kjøringen blir rød
 * i Power Automate, og det er alt som skjer.
 *
 * Denne modulen svarer på det som kan avgjøres HER, uten nettverk:
 * sammenhenger internt i definisjonen, og roller vi selv eier lista over.
 * Eksterne oppslag — finnes teamet, finnes lista — hører til fase 2 og
 * kommer inn som en egen runde mot en flyt.
 *
 * Skillet er ikke bare praktisk. Reglene her er raske nok til å kjøre ved
 * hver lagring, og de kan prøves uten hverken lagringskonto eller flyt.
 *
 * TRE ALVORSGRADER, og de betyr ulike ting:
 *
 *   feil      — dette VIL ikke virke. En varsling går ingen steder, en
 *               oppgave kan ikke opprettes.
 *   advarsel  — dette virker, men gjør antakelig ikke det eieren tror.
 *               Oppsett som aldri brukes er den vanligste formen.
 *   info      — kan ikke sjekkes på forhånd. Verdien er en plassholder som
 *               først får innhold ved innsending.
 *
 * Den siste er viktigere enn den ser ut. Uten den ville et helt lovlig
 * `Bucket: "{2-3}"` blitt meldt som en feil, og eieren ville jaget noe som
 * er riktig.
 */
const { finnFeltViaRef, finnFeltViaId } = require('./placeholder');
const feltperson = require('./feltperson');
const { lederFor, LEDERE, harAndreBehandlere } = require('./innsenders-leder');
const { harAvhengighet, fristFor, finnBeslutningsvalg, erOmpussValg, stegSomVentesPaa } = require('./behandling');
const { samleRefererteFelter, stegnummerFraRef, migrerTilDNF, IDAG_REF } = require('./vilkar');
const { erUtsendingssteg, utsendingsvalg } = require('./utsending-steg');
const { sjekkOppsett } = require('./utsending-oppsett');

/** Feltreferanser i dynamiske roller og plassholdere: {2-3} eller {felt-id}. */
const FELTREF = /\{([^}]+)\}/g;
const POSISJONELL = /^(\d+)-(\d+)$/;

/** $-plassholdere som erstattPlassholdere fyller ved innsending. */
const DOLLAR = /\$[a-zA-ZæøåÆØÅ_]+/;

const KANALER = ['epost', 'teams', 'planner', 'teamskanal'];

/**
 * Kanalene som er slått på for et steg.
 *
 * Samme regel som `varsling.aktiveKanaler` — tom liste betyr e-post. Den er
 * gjentatt her og ikke importert, fordi varsling.js drar med seg halve
 * varslingsapparatet, og diagnosen skal kunne kjøres av en editor som lagrer.
 * Gjentakelsen er dekket av en test som sammenligner de to.
 */
function aktiveKanaler(steg) {
    const v = Array.isArray(steg?.Varsling) ? steg.Varsling : null;
    if (!v || v.length === 0) return ['epost'];
    return v.filter(k => KANALER.includes(k));
}

/** Inneholder verdien noe som først fylles ut ved innsending? */
function harPlassholder(verdi) {
    const s = String(verdi || '');
    return /\{[^}]+\}/.test(s) || DOLLAR.test(s);
}

/** Feltreferansene i en streng, som råtekst. */
function feltreferanser(verdi) {
    return [...String(verdi || '').matchAll(FELTREF)].map(m => m[1].trim()).filter(Boolean);
}

/** Peker denne referansen på et felt som faktisk finnes i definisjonen? */
function refFinnes(seksjoner, ref) {
    const m = POSISJONELL.exec(ref);
    return m
        ? !!finnFeltViaRef(seksjoner, m[1], m[2])
        : !!finnFeltViaId(seksjoner, ref);
}

/** Feltet en referanse peker på, eller null. Samme regel som refFinnes. */
function feltFor(seksjoner, ref) {
    const m = POSISJONELL.exec(ref);
    return (m ? finnFeltViaRef(seksjoner, m[1], m[2]) : finnFeltViaId(seksjoner, ref)) || null;
}

function stedFor(steg, nr, del) {
    const navn = String(steg?.Stegnavn || '').trim();
    return `Steg ${nr}${navn ? ` «${navn}»` : ''}${del ? ` · ${del}` : ''}`;
}

/**
 * Antall innehavere i en rolle, som en injisert funksjon.
 *
 * Injisert og ikke importert, slik at reglene kan prøves uten lagringskonto.
 * Standarden slår opp i Rollemedlemskap.
 *
 * Merk at 0 ikke skiller «rollen finnes ikke» fra «rollen er tom» — i denne
 * datamodellen ER en rolle sine medlemsrader, så de to er samme tilstand.
 * Meldingen sier derfor «gir ingen mottakere», som er sant uansett.
 */
async function standardAntallInnehavere(rolleStreng) {
    const rollerStorage = require('./roller-storage');
    try {
        return (await rollerStorage.hentInnehavere(rolleStreng)).length;
    } catch (_) {
        // Et feilet oppslag skal ikke bli til «rollen er tom». Da ville
        // diagnosen meldt feil på noe som er i orden.
        return null;
    }
}

/**
 * Sjekk én rollestreng.
 *
 * Dynamiske roller (`Klassesjef({2-3})`) kan ikke slås opp: rollenavnet er
 * ikke kjent før noen har svart. Men FELTREFERANSEN kan sjekkes, og det er
 * den som faktisk skrives feil — en rolle som peker på et felt som er
 * slettet eller flyttet, gir taust ingen behandler.
 */
async function sjekkRolle(rolle, { seksjoner, sted, antallInnehavere, funn }) {
    const streng = String(rolle || '').trim();
    if (!streng) return;

    const refs = feltreferanser(streng);
    if (refs.length > 0) {
        for (const ref of refs) {
            if (!refFinnes(seksjoner, ref)) {
                funn.push({
                    alvor: 'feil', kode: 'rolle.feltref-mangler', sted,
                    melding: `Rollen «${streng}» viser til feltet {${ref}}, som ikke finnes i skjemaet. `
                        + 'Steget får ingen behandler.'
                });
            }
        }
        if (refs.every(r => refFinnes(seksjoner, r))) {
            funn.push({
                alvor: 'info', kode: 'rolle.dynamisk', sted,
                melding: `Rollen «${streng}» settes sammen av svar i skjemaet og kan ikke sjekkes før innsending.`
            });
        }
        return;
    }

    const antall = await antallInnehavere(streng);
    // Strengt `=== null`, ikke `!antall`: et feilet oppslag skal tie, ikke
    // melde at rollen er tom. Sammenligningen under gjør i praksis det samme,
    // men denne linja sier hvorfor — og hindrer at noen «forenkler» den til
    // `!antall` og dermed gjør et ukjent svar til en feilmelding.
    if (antall === null) return;
    if (antall === 0) {
        funn.push({
            alvor: 'feil', kode: 'rolle.tom', sted,
            melding: `Rollen «${streng}» gir ingen mottakere. Varsling for dette steget går ingen steder.`
        });
    }
}

/**
 * Sjekk én personoppføring.
 *
 * En vanlig adresse er det ingenting å si om her — den er skrevet ferdig, og
 * om den er feilstavet ser vi det ikke uansett. En FELTREFERANSE kan derimot
 * peke feil, og gjør den det, oppdages det først når skjemaet er sendt inn og
 * ingen fikk det.
 *
 * Begge feilene er røde, og begge er sikre:
 *   - feltet finnes ikke
 *   - feltet finnes, men gir ingen kontrollert adresse
 *
 * Den andre var gul til 23.09.2026, med den begrunnelsen at et Tekst-felt
 * godt KAN inneholde en adresse. Etter avklaring med oppdragsgiver er bare
 * kontrollerte felter gyldige, og et funn som sier «advarsel» om noe som
 * garantert ikke virker, er verre enn ingen advarsel.
 *
 * Fra 26.10.2026 er det TO veier til en kontrollert adresse: felttypen
 * E-post, eller et flervalgsfelt som henter valgene fra en persondatakilde.
 * Meldingen må nevne begge — en som bare sier «bruk et E-post-felt» sender
 * skjemaeieren til å lage et felt for en adresse systemet allerede har.
 *
 * Regelen leses fra feltperson.js, ikke gjentas her. To regler ville før
 * eller siden gitt en diagnose som godkjenner det ekspansjonen avviser.
 */
function sjekkPerson(person, { seksjoner, sted, funn }) {
    const streng = String(person || '').trim();
    if (!streng || !feltperson.erFeltreferanse(streng)) return;

    const ref = feltperson.referansen(streng);
    const felt = feltFor(seksjoner, ref);
    if (!felt) {
        funn.push({
            alvor: 'feil', kode: 'person.feltref-mangler', sted,
            melding: `Mottakeren «${streng}» viser til et felt som ikke finnes i skjemaet. `
                + 'Ingen adresse blir hentet.'
        });
        return;
    }
    const type = String(felt.Type || '');
    if (!feltperson.erPersonfelt(felt)) {
        const lovlige = feltperson.GYLDIGE_FELTTYPER.map(t => `«${t}»`).join(', ');
        const kilder = feltperson.PERSON_DATAKILDER.map(k => `«${k}»`).join(' eller ');
        const kilde = feltperson.datakildenTil(felt);
        // Et flervalgsfelt med FEIL datakilde er en annen feil enn et
        // Tekst-felt, og rettelsen er en annen: bytt datakilde, ikke felttype.
        const hvorfor = kilde
            ? `som henter valgene fra «${kilde}». Den datakilden gir ingen e-postadresse`
            : `som er av typen «${type || 'ukjent'}»`;
        funn.push({
            alvor: 'feil', kode: 'person.feltref-type', sted,
            melding: `Mottakeren «${streng}» peker på feltet «${felt.Tekst?.Verdi || ref}», `
                + `${hvorfor}. Bruk et felt av typen ${lovlige}, eller et flervalgsfelt `
                + `som henter valgene fra ${kilder} — ingen adresse blir hentet.`
        });
        return;
    }
    funn.push({
        alvor: 'info', kode: 'person.dynamisk', sted,
        melding: `Mottakeren «${streng}» hentes fra feltet «${felt.Tekst?.Verdi || ref}» ved innsending.`
    });
}

/** Planner-oppsettet for ett steg. */
function sjekkPlanner(steg, nr, aktiv, funn) {
    const p = steg?.PlannerOppgave;
    const harOppsett = !!(p && (p.TeamOgPlan || p.Bucket || p.Tittel));
    const sted = stedFor(steg, nr, 'Planner');

    if (harOppsett && !aktiv) {
        funn.push({
            alvor: 'advarsel', kode: 'planner.ikke-aktiv', sted,
            melding: 'Planner er satt opp, men «planner» er ikke huket av under Varsling. '
                + 'Oppsettet brukes ikke.'
        });
        return;
    }
    if (!aktiv) return;

    const plan = String(p?.TeamOgPlan || '').trim();
    const bucket = String(p?.Bucket || '').trim();

    // Rødt, i motsetning til Teams-kanal. Editorens hjelpetekst sier at tomme
    // felter overlates til flyten, men det finnes INGEN standardplan å falle
    // tilbake på (bekreftet av oppdragsgiver 22.09.2026). Uten plan blir det
    // ingen oppgave — og ingen som venter på den, får vite det.
    if (!plan) {
        funn.push({
            alvor: 'feil', kode: 'planner.mangler-plan', sted,
            melding: 'Planner er slått på, men «Team og plan» er tom. Det finnes ingen '
                + 'standardplan å falle tilbake på, så ingen oppgave blir opprettet.'
        });
    }
    if (bucket && !plan) {
        funn.push({
            alvor: 'feil', kode: 'planner.bucket-uten-plan', sted,
            melding: `Bucket «${bucket}» er satt uten at «Team og plan» er fylt ut. `
                + 'Uten plan finnes det ingen bucket å legge oppgaven i.'
        });
    }
    // «Team og plan» er ETT felt med TO verdier, skilt med kolon — feltets egen
    // plassholder er «Automatisering:Oppgaver». Skriver man bare teamnavnet,
    // er verdien ikke tom, og alt ser riktig ut. Flyten får da et teamnavn der
    // den venter et par, og finner ingen plan.
    //
    // Med plassholder i verdien kan kolonet komme fra svaret («{1-1}» kan
    // løse seg til «Team:Plan»), og da vet vi ikke nok til å melde feil.
    // Bucket er noe annet enn plan: den HAR et standardvalg. En oppgave uten
    // bucket havner i planens felles bucket, og det virker — den er bare
    // vanskeligere å finne igjen. Meldes bare når planen er satt; er den tom,
    // sier linja over allerede det som må sies.
    if (plan && !bucket) {
        funn.push({
            alvor: 'advarsel', kode: 'planner.mangler-bucket', sted,
            melding: 'Bucket er tom. Oppgaven havner i planens felles bucket.'
        });
    }

    let planAlleredeMeldt = false;
    if (plan && !plan.includes(':')) {
        planAlleredeMeldt = true;
        funn.push(harPlassholder(plan)
            ? {
                alvor: 'info', kode: 'planner.plan-form-ukjent', sted,
                melding: `«Team og plan» er «${plan}». Formen er Team:Plan — kolonet må komme `
                    + 'fra plassholderen, og det kan ikke sjekkes før innsending.'
            }
            : {
                alvor: 'feil', kode: 'planner.plan-uten-plan', sted,
                melding: `«Team og plan» er «${plan}», men mangler plandelen. Formen er `
                    + `Team:Plan — for eksempel «${plan}:Oppgaver». Slik den står nå, finner `
                    + 'flyten ingen plan.'
            });
    }

    // `plan` hoppes over når den alt er meldt over — to info-linjer om samme
    // felt er støy, og den første sier allerede at verdien ikke kan sjekkes.
    for (const [navn, verdi] of [['Team og plan', planAlleredeMeldt ? '' : plan], ['Bucket', bucket]]) {
        if (verdi && harPlassholder(verdi)) {
            funn.push({
                alvor: 'info', kode: 'planner.plassholder', sted,
                melding: `${navn} «${verdi}» inneholder en plassholder og kan ikke sjekkes før innsending.`
            });
        }
    }
}

/**
 * Teamskanal-oppsettet for ett steg.
 *
 * Feltet heter `TeamsKanalInnlegg` — det er navnet editoren skriver og
 * `varsling.js:byggTeamskanal` leser. Første versjon her leste `Teamskanal`,
 * et navn som ikke finnes noe sted, og meldte derfor begge feltene som tomme
 * uansett hva som sto i dem. Testene gikk grønt fordi testdataene brukte det
 * oppdiktede navnet; en test som sammenligner mot varsling.js står nå i
 * skjematype-diagnose.test.js.
 */
function sjekkTeamskanal(steg, nr, aktiv, funn) {
    const t = steg?.TeamsKanalInnlegg;
    const harOppsett = !!(t && (t.Team || t.Kanal || t.Tittel || t.Innhold));
    const sted = stedFor(steg, nr, 'Teams-kanal');

    if (harOppsett && !aktiv) {
        funn.push({
            alvor: 'advarsel', kode: 'teamskanal.ikke-aktiv', sted,
            melding: 'Teams-kanal er satt opp, men «teamskanal» er ikke huket av under Varsling. '
                + 'Oppsettet brukes ikke.'
        });
        return;
    }
    if (!aktiv) return;

    const team = String(t?.Team || '').trim();
    const kanal = String(t?.Kanal || '').trim();

    // Advarsel, ikke feil. Editorens egen hjelpetekst sier «Står team eller
    // kanal tomt, bruker flyten sitt eget standardvalg» — det VIRKER altså,
    // det havner bare et annet sted enn skjemaeier kanskje tror. En rød linje
    // på noe som fungerer er den formen for feilmelding som gjør at folk
    // slutter å lese lista.
    if (!team) {
        funn.push({
            alvor: 'advarsel', kode: 'teamskanal.mangler-team', sted,
            melding: 'Teams-kanal er slått på, men «Team» er tom. Innlegget havner i flytens '
                + 'eget standardteam.'
        });
    }
    if (!kanal) {
        funn.push({
            alvor: 'advarsel', kode: 'teamskanal.mangler-kanal', sted,
            melding: 'Teams-kanal er slått på, men «Kanal» er tom. Innlegget havner i flytens '
                + 'egen standardkanal.'
        });
    }
    for (const [navn, verdi] of [['Team', team], ['Kanal', kanal]]) {
        if (verdi && harPlassholder(verdi)) {
            funn.push({
                alvor: 'info', kode: 'teamskanal.plassholder', sted,
                melding: `${navn} «${verdi}» inneholder en plassholder og kan ikke sjekkes før innsending.`
            });
        }
    }
}

/**
 * SharePoint-lista, på skjematypenivå.
 *
 * De tre delene — adresse, listenavn og kolonner per felt — må stå eller
 * falle sammen. Står to av tre, skjer ingenting, og det er ingenting som
 * sier fra: `oppdaterSPListe` returnerer «hoppet-over».
 */
/**
 * Innsenderdata-felt (07.12.2026): opplysningen må finnes i katalogen. Uten
 * den står feltet tomt for alle, og ingen merker det før rapporten.
 */
function sjekkInnsenderdata(def, funn) {
    const { OPPLYSNINGER, innsenderfelter } = require('./innsenderdata');
    for (const { seksjon, felt } of innsenderfelter(def)) {
        const sted = `Seksjon ${seksjon.Seksjon_nummer} · felt ${String(felt.Nummer).padStart(2, '0')}`;
        if (!OPPLYSNINGER[felt.Opplysning]) {
            funn.push({
                alvor: 'feil', kode: 'felt.innsenderdata-opplysning', sted,
                melding: felt.Opplysning
                    ? `«${felt.Opplysning}» er ikke en opplysning feltet kan vise. Gyldige: ${Object.keys(OPPLYSNINGER).join(', ')}.`
                    : 'Feltet viser opplysninger om innsenderen, men ingen opplysning er valgt. Det blir tomt for alle.'
            });
        } else if (def?.EksternTilgang === true) {
            funn.push({
                alvor: 'advarsel', kode: 'felt.innsenderdata-ekstern', sted,
                melding: 'Skjematypen tar imot eksterne. De står ikke i HR eller FS, og feltet blir tomt for dem.'
            });
        }
    }
}

/** Datakildene som leses fra HR-kopien (`_hentAnsatte`/`_hentEnheter` i oppslag.js). */
const HR_DATAKILDER = new Set(['Ansatte', 'Enheter']);

/** Er HR-kopien tom i dette miljøet? Ingen ansatte er tom. */
async function standardHrErTom() {
    return (await require('./hr-storage').hentAnsatte()).length === 0;
}

/**
 * Bruker skjematypen HR, og er HR-kopien tom? (22.12.2026)
 *
 * Uten `MASTERDATA_ACCOUNT_NAME` kopieres ingen ansatte, og tabellene står
 * tomme — slik prod er til HR-overføringen fra FHSMasterdata er på plass.
 * Da virker koden, men svarene er tomme, og det verste er stille:
 * innsenderens leder finnes aldri, og et lederssteg uten andre behandlere
 * avslutter HVER sak som «Ikke behandlet» (innsenders-leder.js).
 *
 * HR-kopien slås bare opp når skjematypen bruker HR. Feiler oppslaget, sier
 * diagnosen det (info) i stedet for å late som HR er i orden.
 */
async function sjekkHrTom(def, funn, hrErTom) {
    const bruk = [];
    const steg = Array.isArray(def?.Behandling) ? def.Behandling : [];
    steg.forEach((s, i) => {
        if (erUtsendingssteg(s) || !lederFor(s)) return;
        const alene = !harAndreBehandlere(s) && s?.InnsenderBehandler !== true;
        bruk.push({
            alvor: alene ? 'feil' : 'advarsel', kode: 'hr.tom-leder', sted: stedFor(s, s?.Steg ?? (i + 1), ''),
            melding: 'HR-kopien er tom i dette miljøet, så innsenderens leder finnes ikke. '
                + (alene
                    ? 'Lederen er eneste behandler: hver sak avsluttes som «Ikke behandlet» når steget blir aktivt.'
                    : 'Steget går bare til de andre behandlerne.')
        });
    });
    const { OPPLYSNINGER, innsenderfelter } = require('./innsenderdata');
    for (const { seksjon, felt } of innsenderfelter(def)) {
        if (OPPLYSNINGER[felt.Opplysning]?.kilde !== 'HR') continue;
        bruk.push({
            alvor: 'advarsel', kode: 'hr.tom-innsenderdata',
            sted: `Seksjon ${seksjon.Seksjon_nummer} · felt ${String(felt.Nummer).padStart(2, '0')}`,
            melding: 'HR-kopien er tom i dette miljøet, så feltet blir tomt for alle.'
        });
    }
    const { parseFasteData } = require('./faste-data');
    for (const seksjon of (def?.Seksjoner || [])) {
        for (const felt of (seksjon.Felter || [])) {
            const kilde = parseFasteData(felt?.FasteData)?.Datakilde;
            if (!HR_DATAKILDER.has(kilde)) continue;
            bruk.push({
                alvor: 'advarsel', kode: 'hr.tom-datakilde',
                sted: `Seksjon ${seksjon.Seksjon_nummer} · felt ${String(felt.Nummer).padStart(2, '0')}`,
                melding: `HR-kopien er tom i dette miljøet, så datakilden «${kilde}» gir ingen valg.`
            });
        }
    }
    if (bruk.length === 0) return;
    let tom;
    try {
        tom = await hrErTom();
    } catch (e) {
        funn.push({
            alvor: 'info', kode: 'hr.ukjent', sted: 'Skjematypen',
            melding: `Skjematypen bruker HR, men HR-kopien kunne ikke sjekkes: ${e.message}`
        });
        return;
    }
    if (tom) funn.push(...bruk);
}

/**
 * `Rolleeier` gir rett til å forvalte en rolle, ikke tilgang til skjemaer
 * (lib/rolleeier.js). Står den i et rollefelt — publikum, eiere, behandlere,
 * mottakere, Planner — er det en feil. Hvor et rollefelt er, avgjør
 * omdøpingens `nevnerRolle`, så regelen ikke finnes i to eksemplarer.
 */
function sjekkRolleeierIkkeBrukt(def, funn) {
    const { nevnerRolle } = require('./rolle-omdoping-kjoring');
    const { ROLLEEIER } = require('./rolleeier');
    if (!nevnerRolle(def, ROLLEEIER)) return;
    funn.push({
        alvor: 'feil', kode: 'rolle.rolleeier', sted: 'Skjematypen',
        melding: `Rollen «${ROLLEEIER}» brukes i skjematypen. Den sier hvem som forvalter en rolle, `
            + 'og gir ikke tilgang til skjemaer. Bruk rollen selv i stedet.'
    });
}

function sjekkSPListe(def, funn) {
    const adresse = String(def?.SPListeadresse || '').trim();
    const listenavn = String(def?.SPListenavn || '').trim();
    const sted = 'SharePoint-liste';

    const felterMedKolonne = [];
    for (const s of (def?.Seksjoner || [])) {
        for (const f of (s.Felter || [])) {
            if (String(f?.SPListefelt || '').trim()) {
                felterMedKolonne.push(`${s.Seksjon_nummer ?? s.Nummer ?? '?'}-${f.Nummer ?? '?'}`);
            }
        }
    }

    if (adresse && !listenavn) {
        funn.push({
            alvor: 'feil', kode: 'sp.mangler-listenavn', sted,
            melding: 'Adressen til SharePoint-sida er satt, men listenavnet er tomt. Ingenting skrives.'
        });
    }
    if (listenavn && !adresse) {
        funn.push({
            alvor: 'feil', kode: 'sp.mangler-adresse', sted,
            melding: 'Listenavnet er satt, men adressen til SharePoint-sida er tom. Ingenting skrives.'
        });
    }
    if (felterMedKolonne.length > 0 && !(adresse && listenavn)) {
        funn.push({
            alvor: 'feil', kode: 'sp.felt-uten-liste', sted,
            melding: `${felterMedKolonne.length} felt har SharePoint-kolonne, men lista er ikke satt opp. `
                + 'Svarene skrives ingen steder.'
        });
    }
    if (adresse && listenavn && felterMedKolonne.length === 0) {
        funn.push({
            alvor: 'advarsel', kode: 'sp.liste-uten-felt', sted,
            melding: 'Lista er satt opp, men ingen felter har SharePoint-kolonne. Det skrives bare metadata.'
        });
    }
}

/**
 * Peker avhengigheten på et steg som finnes?
 *
 * `stegErBlokkertAvAvhengighet` svarer TRUE når steget det vises til ikke
 * finnes — med vilje, for en referanse vi ikke kan vurdere skal ikke slippe
 * steget løs. Følgen er at steget aldri blir aktivt: ingen varsling, ingen
 * behandler, og skjemaet står for alltid. Ingenting i driften sier fra.
 *
 * Et steg kan heller ikke vente på seg selv eller på et høyere nummer. Det
 * siste er ikke ulovlig i behandlingen, men det er alltid en skrivefeil her —
 * og to steg som venter på hverandre låser begge.
 */
function sjekkAvhengighet(steg, nr, alleNumre, funn) {
    // Samme spørsmål som den som faktisk blokkerer steget. Her sto det først
    // en egen sjekk på undefined/null/'', og den meldte «venter på steg 0,
    // som ikke finnes» på skjematyper uten avhengighet i det hele tatt —
    // 0 er «ingen», siden steg nummereres fra 1.
    if (!harAvhengighet(steg)) return;
    const av = steg.AvhengigAv;
    const sted = stedFor(steg, nr, '');
    const mål = Number(av);

    if (!alleNumre.has(mål)) {
        funn.push({
            alvor: 'feil', kode: 'steg.avhengig-mangler', sted,
            melding: `Steget venter på steg ${av}, som ikke finnes. Det blir derfor `
                + 'aldri aktivt — ingen varsling, ingen behandler.'
        });
        return;
    }
    if (mål === Number(nr)) {
        funn.push({
            alvor: 'feil', kode: 'steg.avhengig-seg-selv', sted,
            melding: 'Steget venter på seg selv og blir aldri aktivt.'
        });
        return;
    }
    if (mål > Number(nr)) {
        funn.push({
            alvor: 'advarsel', kode: 'steg.avhengig-senere', sted,
            melding: `Steget venter på steg ${mål}, som kommer etter det selv. `
                + 'Det er lov, men er som regel en skrivefeil — og venter de to på '
                + 'hverandre, blir ingen av dem aktive.'
        });
    }
}

/**
 * Har steget et vilkår på et annet stegs beslutning, uten å vente på det?
 *
 * Lagt til 18.11.2026, funnet mens brukerhistoriene ble skrevet. Et steg uten
 * `AvhengigAv` slipper løs ved innsending, og da vurderes vilkåret mens det
 * andre steget ennå ikke er avgjort. Referansen gir ingen verdi, vilkåret
 * holder ikke, og steget hoppes over — før noen har behandlet noe. Det ser ut
 * som riktig oppsett i editoren, og ingenting i driften sier fra.
 *
 * Advarsel og ikke feil: et steg som selv hoppes over ved innsending, ER
 * avgjort da («Hoppet over»), og et vilkår på det kan være meningen.
 *
 * Kjeden leses fra `stegSomVentesPaa` og referansene fra `stegnummerFraRef` —
 * de samme reglene som blokkerer steget og evaluerer vilkåret.
 */
function sjekkVilkarAvhengighet(steg, nr, alleSteg, alleNumre, funn) {
    if (!steg?.Vilkår) return;
    const sted = stedFor(steg, nr, 'Vilkår');
    const venter = stegSomVentesPaa(steg, alleSteg);
    const referert = new Set(samleRefererteFelter(steg.Vilkår)
        .map(stegnummerFraRef).filter(n => n !== null));
    for (const mål of [...referert].sort((a, b) => a - b)) {
        if (mål === Number(nr)) {
            funn.push({
                alvor: 'feil', kode: 'steg.vilkar-seg-selv', sted,
                melding: 'Vilkåret ser på stegets egen beslutning, som ikke finnes før '
                    + 'steget er avgjort. Steget hoppes over ved innsending.'
            });
        } else if (!alleNumre.has(mål)) {
            funn.push({
                alvor: 'feil', kode: 'steg.vilkar-steg-mangler', sted,
                melding: `Vilkåret ser på steg ${mål}, som ikke finnes. Det gir aldri en `
                    + 'beslutning, og steget hoppes over ved innsending.'
            });
        } else if (!venter.has(mål)) {
            funn.push({
                alvor: 'advarsel', kode: 'steg.vilkar-uten-avhengighet', sted,
                melding: `Vilkåret ser på beslutningen i steg ${mål}, men steget venter ikke `
                    + `på det. Da vurderes vilkåret ved innsending, før steg ${mål} er avgjort, `
                    + `og steget hoppes over. Sett «Avhengig av» til steg ${mål} — eller til et `
                    + `steg som selv venter på steg ${mål}.`
            });
        }
    }
}

/** Bruker vilkåret dagens dato (`@idag`) på høyresiden? */
function brukerIdag(vilkar) {
    const dnf = migrerTilDNF(vilkar);
    return (dnf?.EllerAv || []).some(g => (g?.OgAv || []).some(b =>
        b?.Verdi && typeof b.Verdi === 'object' && String(b.Verdi.Felt) === IDAG_REF));
}

/**
 * Dato på steget: står den der den virker? (14.12.2026)
 *
 * `Vilkår` avgjøres én gang — ved innsending eller når steget slipper løs —
 * og hopper over steget for godt hvis det er usant. Et vilkår på dagens dato
 * der gjør nesten aldri det skjemaskaperen tror: «fra 14 dager før
 * startdato» hopper over steget for alle saker som kommer tidligere. Det
 * skjemaskaperen mener, er `VenterTil`.
 *
 * `VenterTil` venter, og blir sant av seg selv bare når noe endrer seg uten
 * at noen gjør noe: datoen, eller beslutningen i et annet steg. Et VenterTil
 * på stegets egen beslutning, eller på et steg som ikke finnes, blir aldri
 * sant — saken blir stående. Uten noen av delene ser det bare på svar i
 * skjemaet, som ikke endrer seg under behandling.
 */
function sjekkDatoPaaSteg(steg, nr, alleNumre, funn) {
    if (steg?.Vilkår && brukerIdag(steg.Vilkår)) {
        funn.push({
            alvor: 'advarsel', kode: 'steg.vilkar-dato', sted: stedFor(steg, nr, 'Vilkår'),
            melding: '«Kjøres kun hvis» bruker dagens dato, men vurderes bare én gang: er det usant, '
                + 'hoppes steget over for godt. Skal steget vente til datoen, bruk «Kan utføres når».'
        });
    }
    if (!steg?.VenterTil) return;
    const sted = stedFor(steg, nr, 'VenterTil');
    const stegRef = samleRefererteFelter(steg.VenterTil).map(stegnummerFraRef).filter(n => n !== null);
    for (const mål of [...new Set(stegRef)].sort((a, b) => a - b)) {
        if (mål === Number(nr)) {
            funn.push({
                alvor: 'feil', kode: 'steg.venter-seg-selv', sted,
                melding: '«Kan utføres når» ser på stegets egen beslutning, som ikke finnes før '
                    + 'steget er utført. Steget venter for alltid.'
            });
        } else if (!alleNumre.has(mål)) {
            funn.push({
                alvor: 'feil', kode: 'steg.venter-steg-mangler', sted,
                melding: `«Kan utføres når» ser på steg ${mål}, som ikke finnes. Steget venter for alltid.`
            });
        }
    }
    if (!brukerIdag(steg.VenterTil) && stegRef.length === 0) {
        funn.push({
            alvor: 'advarsel', kode: 'steg.venter-uten-dato', sted,
            melding: '«Kan utføres når» ser bare på svar i skjemaet, som ikke endrer seg under '
                + 'behandling. Er det usant ved innsending, venter steget for alltid. Sammenlign '
                + 'med dagens dato, eller bruk «Kjøres kun hvis».'
        });
    }
}

/**
 * Forventet behandlingstid: gjør den det skjemaskaperen tror?
 *
 * Samme regler som jobben (`fristFor`, `fristTiltak` i lib/behandling.js).
 * En frist som ikke kan avgjøre, purrer i stedet — det er trygt, men det er
 * ikke det som står i oppsettet, og det skal sies her og ikke oppdages når
 * fristen går ut.
 */
function sjekkFrist(steg, nr, funn) {
    if (!steg?.Frist) return;
    const sted = stedFor(steg, nr, 'Frist');
    const frist = fristFor(steg);
    if (!frist) {
        funn.push({
            alvor: 'feil', kode: 'steg.frist-ugyldig', sted,
            melding: 'Forventet behandlingstid må være et helt antall dager over 0. Slik den står, gjelder ingen frist.'
        });
        return;
    }
    if (frist.vedUtlop !== 'avgjor') return;
    const valg = finnBeslutningsvalg(steg, frist.valg);
    if (!valg || erOmpussValg(valg)) {
        funn.push({
            alvor: 'feil', kode: 'steg.frist-valg', sted,
            melding: (valg ? `Valg ${frist.valg} sender saken tilbake til innsenderen, og kan ikke brukes ved utløp.`
                : `Valg ${frist.valg ?? '(ingen)'} finnes ikke blant stegets beslutningsvalg.`)
                + ' Når fristen går ut, purres behandlerne i stedet.'
        });
    }
}

/**
 * Utsendingssteget (lib/utsending-steg.js): sender ut et skjema og avgjøres
 * av systemet. Det som kan avgjøres av definisjonen, sies her — ikke når
 * den første bestillingen avvises.
 *
 * `hentSkjematype` er injisert som `antallInnehavere`, så reglene kan prøves
 * uten lagringskonto.
 */
async function sjekkUtsending(steg, nr, funn, def, hentSkjematype) {
    const sted = stedFor(steg, nr, 'Utsending');
    const ut = (alvor, kode, melding) => funn.push({ alvor, kode, sted, melding });

    if (utsendingsvalg(steg) === null) {
        ut('feil', 'steg.utsending-valg', 'Steget har ingen beslutningsvalg å avslutte med (et ompuss-valg teller ikke). '
            + 'Bestillingen avvises ved innsending.');
    }
    // Datojobben åpner et ventende steg ved å VARSLE behandlerne. Et
    // utsendingssteg har ingen, og ville blitt stående. Vil du vente med
    // utsendingen, er det utsendingsdatoen som skal settes.
    if (steg?.VenterTil) {
        ut('feil', 'steg.utsending-venter', '«Kan utføres når» virker ikke på et utsendingssteg — steget ville blitt stående. '
            + 'Bruk utsendingsdatoen i bestillingen i stedet.');
    }
    if ((steg?.Flyt_url || '').trim()) {
        ut('feil', 'steg.utsending-flyt', 'Steget har både en ekstern flyt og en utsending. Bare utsendingen kjøres; fjern flyten.');
    }
    const ubrukt = [
        (steg?.Personer || []).length || (steg?.Roller || []).length || (steg?.Team || []).length
            || steg?.InnsenderBehandler === true || steg?.InnsendersLeder ? 'behandlere' : '',
        steg?.Frist ? 'forventet behandlingstid' : ''
    ].filter(Boolean);
    if (ubrukt.length) {
        ut('advarsel', 'steg.utsending-ubrukt', `Steget avgjøres av systemet, så ${ubrukt.join(' og ')} brukes ikke.`);
    }

    for (const f of sjekkOppsett(steg.Utsending, def)) ut('feil', 'steg.utsending-oppsett', f);

    const maalId = String(steg.Utsending?.Målskjematype_id || '').trim();
    if (!maalId) return;
    let maal = null;
    try {
        maal = await hentSkjematype(maalId);
    } catch (e) {
        ut('advarsel', 'steg.utsending-maal-ukjent', `Kunne ikke slå opp skjematype ${maalId}: ${e.message}`);
        return;
    }
    if (!maal) {
        ut('feil', 'steg.utsending-maal-mangler', `Skjematype ${maalId}, som skal sendes ut, finnes ikke.`);
        return;
    }
    const navn = `«${maal.navn || maal.JSON?.Skjema_navn || maalId}»`;
    // Gul, ikke rød, fra 16.12.2026: ansatte og studenter logger inn og
    // trenger ikke ekstern tilgang (lib/utsending-mottakertype.js). Det er
    // mottakerne i hver bestilling som avgjør, og en bestilling med eksterne
    // mottakere avvises ved innsending (lib/utsending-opprett.js).
    if (maal.JSON?.EksternTilgang !== true) {
        ut('advarsel', 'steg.utsending-maal-ekstern', `${navn} tillater ikke ekstern tilgang. Den kan sendes til ansatte `
            + 'og studenter, som logger inn; en bestilling med andre mottakere avvises ved innsending. '
            + 'Skal eksterne kunne svare, slå på «Ekstern innsender» på den skjematypen.');
    }
    for (const malFelt of Object.keys(steg.Utsending?.Prefilled || {})) {
        const m = /^(\d+)[-.](\d{1,2})$/.exec(String(malFelt).trim());
        if (m && !finnFeltViaRef(maal.JSON?.Seksjoner || [], m[1], m[2])) {
            ut('feil', 'steg.utsending-prefill-felt', `Forhåndsutfyllingen peker på felt ${malFelt}, som ikke finnes i ${navn}. `
                + 'Er skjemaet endret etter at utsendingen ble satt opp?');
        }
    }
}

/** Har steget i det hele tatt noen som kan behandle det? */
function sjekkMottakere(steg, nr, funn, def) {
    const innsender = steg?.InnsenderBehandler === true;
    const leder = lederFor(steg);
    const antall = (steg?.Personer || []).length
        + (steg?.Roller || []).length
        + (steg?.Team || []).length
        + (innsender ? 1 : 0)
        + (leder ? 1 : 0);
    if (antall === 0) {
        funn.push({
            alvor: 'feil', kode: 'steg.ingen-behandlere', sted: stedFor(steg, nr, ''),
            melding: 'Steget har hverken personer, roller, team, innsenderen eller innsenderens leder. Ingen kan behandle det.'
        });
    }
    if (steg?.InnsendersLeder && !leder) {
        funn.push({
            alvor: 'feil', kode: 'steg.ukjent-leder', sted: stedFor(steg, nr, ''),
            melding: `«${steg.InnsendersLeder}» er ikke en leder i HR. Gyldige: ${LEDERE.join(', ')}.`
        });
    }
    // En ekstern står ikke i HR. Er lederen eneste behandler, avsluttes
    // saken som «Ikke behandlet» for alle eksterne — se innsenders-leder.js.
    if (leder && def?.EksternTilgang === true && antall === 1) {
        funn.push({
            alvor: 'advarsel', kode: 'steg.leder-ekstern', sted: stedFor(steg, nr, ''),
            melding: 'Innsenderens leder er eneste behandler, men skjematypen tar imot eksterne innsendere. '
                + 'En ekstern har ingen leder i HR, og saken avsluttes som «Ikke behandlet».'
        });
    }
    // Innsenderen legges bare til når hen er innlogget — se
    // leggTilInnsenderSomBehandler i feltperson.js. Tar skjematypen imot
    // eksterne, kan steget derfor stå uten behandler for dem.
    if (innsender && def?.EksternTilgang === true) {
        const alene = antall === 1;
        funn.push({
            alvor: alene ? 'feil' : 'advarsel', kode: 'steg.innsender-ekstern', sted: stedFor(steg, nr, ''),
            melding: 'Innsenderen er behandler, men skjematypen tar imot eksterne innsendere. En ekstern kan ikke '
                + 'logge inn, og blir ikke lagt til som behandler.'
                + (alene ? ' Steget har ingen andre behandlere, og blir stående for dem.' : '')
        });
    }
}

/* ==================================================================
 * FASE 2: eksterne referanser
 *
 * Reglene over avgjør alt som kan avgjøres her. Resten — finnes teamet,
 * finnes lista, finnes bucketen — må noen andre svare på, og det er flyten
 * som har tilkoblingene.
 *
 * Vi sender BARE det som er verdt å spørre om. En verdi med plassholder kan
 * ikke sjekkes (den får først innhold ved innsending), en tom verdi er alt
 * dekket av reglene over, og en kanal uten team gir ikke noe meningsfullt
 * oppslag. Har skjematypen ingen eksterne referanser, kalles ikke flyten.
 * ================================================================== */

/** Kan denne verdien i det hele tatt slås opp? */
function kanSlaasOpp(verdi) {
    const v = String(verdi || '').trim();
    return v.length > 0 && !harPlassholder(v);
}

/**
 * «Team og plan» deles på FØRSTE kolon.
 *
 * Et plannavn kan inneholde kolon; et teamnavn før det kan det ikke, siden
 * skilletegnet er definert som det første. `split(':')` uten grense ville
 * delt «FFT:Saker: 2026» i tre og mistet halve plannavnet.
 */
function delTeamOgPlan(verdi) {
    const v = String(verdi || '').trim();
    const i = v.indexOf(':');
    if (i === -1) return { team: v, plan: '' };
    return { team: v.slice(0, i).trim(), plan: v.slice(i + 1).trim() };
}

/**
 * Referansene flyten skal slå opp.
 *
 * Hver får en `Id` som er stabil på tvers av kjøringer, slik at svaret kan
 * kobles tilbake uten å gjette på rekkefølge. `Sted` er til visning og
 * gjentas i svaret vårt, ikke i flytens.
 */
function eksterneReferanser(def) {
    const ut = [];
    const steg = Array.isArray(def?.Behandling) ? def.Behandling : [];

    for (let i = 0; i < steg.length; i++) {
        const s = steg[i];
        const nr = s?.Steg ?? (i + 1);
        const kanaler = aktiveKanaler(s);

        if (kanaler.includes('planner')) {
            const { team, plan } = delTeamOgPlan(s?.PlannerOppgave?.TeamOgPlan);
            const bucket = String(s?.PlannerOppgave?.Bucket || '').trim();
            // Plan uten team gir ikke noe oppslag — Planner-planer er ikke
            // globalt unike, de hører til et team.
            if (kanSlaasOpp(team) && kanSlaasOpp(plan)) {
                ut.push({
                    Id: `steg${nr}.plan`, Type: 'plan', Team: team, Plan: plan,
                    Sted: stedFor(s, nr, 'Planner')
                });
                if (kanSlaasOpp(bucket)) {
                    ut.push({
                        Id: `steg${nr}.bucket`, Type: 'bucket', Team: team, Plan: plan, Bucket: bucket,
                        Avhenger: `steg${nr}.plan`, Sted: stedFor(s, nr, 'Planner')
                    });
                }
            }
        }

        if (kanaler.includes('teamskanal')) {
            const t = s?.TeamsKanalInnlegg;
            const team = String(t?.Team || '').trim();
            const kanal = String(t?.Kanal || '').trim();
            if (kanSlaasOpp(team)) {
                ut.push({
                    Id: `steg${nr}.team`, Type: 'team', Team: team,
                    Sted: stedFor(s, nr, 'Teams-kanal')
                });
                // Kanaler er ikke globalt unike heller — de hører til et team.
                if (kanSlaasOpp(kanal)) {
                    ut.push({
                        Id: `steg${nr}.kanal`, Type: 'kanal', Team: team, Kanal: kanal,
                        Avhenger: `steg${nr}.team`, Sted: stedFor(s, nr, 'Teams-kanal')
                    });
                }
            }
        }
    }

    const adresse = String(def?.SPListeadresse || '').trim();
    const listenavn = String(def?.SPListenavn || '').trim();
    if (kanSlaasOpp(adresse) && kanSlaasOpp(listenavn)) {
        ut.push({
            Id: 'sp.liste', Type: 'sp-liste', Adresse: adresse, Liste: listenavn,
            Sted: 'SharePoint-liste'
        });
        // Kolonnenavnene, én referanse hver. Finnes ikke lista, gir de alle
        // samme svar — derfor `Avhenger`: da meldes de ikke hver for seg. Et
        // feilstavet listenavn på et skjema med tjue mappede kolonner ville
        // ellers gitt tjueén røde linjer for én skrivefeil.
        for (const sek of (def?.Seksjoner || [])) {
            for (const f of (sek.Felter || [])) {
                const kol = String(f?.SPListefelt || '').trim();
                if (!kanSlaasOpp(kol)) continue;
                const feltRef = `${sek.Seksjon_nummer ?? sek.Nummer ?? '?'}-${f.Nummer ?? '?'}`;
                ut.push({
                    Id: `sp.kolonne.${feltRef}`, Type: 'sp-kolonne',
                    Adresse: adresse, Liste: listenavn, Kolonne: kol,
                    Avhenger: 'sp.liste', Sted: `SharePoint-liste · felt ${feltRef}`
                });
            }
        }
    }

    return ut;
}

/** Statusene flyten kan svare med. */
const FLYT_STATUS = ['finnes', 'finnes-ikke', 'ikke-medlem', 'ingen-tilgang', 'kan-ikke-sjekkes'];

/**
 * Flett flytens svar inn i funnene.
 *
 * `finnes-ikke` er en feil: navnet peker ingen steder.
 *
 * `ingen-tilgang` er en ADVARSEL, ikke en feil. Flyten kjører som sin egen
 * tilkobling, og at den ikke ser noe betyr ikke at det ikke finnes. Slår man
 * de to sammen, ender skjemaeier med å jage et navn som er helt riktig.
 *
 * `ikke-medlem` er en FEIL. Teamet eller området finnes, men tjenestebrukeren
 * er ikke medlem — og flytene som skriver dit, kjører som tjenestebrukeren.
 * Skjemaet vil feile første gang det brukes. Lagt til 24.11.2026: før det
 * meldte flyten dette som `ingen-tilgang`, med teksten «navnet kan være
 * riktig», og den som leste trodde det var flytens problem, ikke oppsettets.
 *
 * Svarer flyten ingenting om referansene — som når den bare kvitterer 200 —
 * blir det ÉN linje, ikke én per referanse. Et halvferdig endepunkt skal
 * ikke fylle skjermen.
 */
function flettFlytsvar(referanser, svar, raatekst = '') {
    const funn = [];
    const liste = flytliste(svar);

    if (!liste || liste.length === 0) {
        if ((referanser || []).length > 0) {
            funn.push({
                alvor: 'info', kode: 'flyt.ingen-svar', sted: 'Eksterne oppslag',
                melding: `Flyten svarte, men sa ingenting om de ${referanser.length} referansene `
                    + `som ble sendt. De er ikke sjekket. ${beskrivSvar(svar, raatekst)}`
            });
        }
        return funn;
    }

    const perId = new Map(liste.map(r => [String(r?.Id ?? '').trim(), {
        ...r, Status: String(r?.Status ?? '').trim().toLowerCase()
    }]));

    // Referansene henger sammen: en bucket ligger i en plan, en kanal i et
    // team, en kolonne i en liste. Svarer flyten at forelderen ikke finnes,
    // vet vi allerede hvorfor barna ikke gjør det — og én årsak skal gi én
    // linje, ikke én per barn.
    //
    // Bare et DEFINITIVT svar undertrykker. Er forelderen ubesvart, kan
    // barnas egne svar fortsatt være verdt å lese.
    const sviktendeForeldre = new Set();
    for (const [id, r] of perId) {
        const st = String(r?.Status || '').trim();
        if (FLYT_STATUS.includes(st) && st !== 'finnes') sviktendeForeldre.add(id);
    }
    const undertrykt = new Map();   // forelder-Id → antall

    for (const ref of (referanser || [])) {
        if (ref.Avhenger && sviktendeForeldre.has(ref.Avhenger)) {
            undertrykt.set(ref.Avhenger, (undertrykt.get(ref.Avhenger) || 0) + 1);
            continue;
        }
        const svarFor = perId.get(ref.Id);
        const status = String(svarFor?.Status || '').trim();
        const hva = beskrivReferanse(ref);
        const fraFlyten = String(svarFor?.Melding || '').trim();

        if (!svarFor || !FLYT_STATUS.includes(status)) {
            funn.push({
                alvor: 'info', kode: 'flyt.uten-svar', sted: ref.Sted,
                melding: `${hva} ble ikke sjekket — flyten svarte ikke om den.`
            });
            continue;
        }
        if (status === 'finnes') continue;
        if (status === 'finnes-ikke') {
            funn.push({
                alvor: 'feil', kode: 'flyt.finnes-ikke', sted: ref.Sted,
                melding: `${hva} finnes ikke.${fraFlyten ? ` ${fraFlyten}` : ''}`
            });
            continue;
        }
        if (status === 'ikke-medlem') {
            funn.push({
                alvor: 'feil', kode: 'flyt.ikke-medlem', sted: ref.Sted,
                melding: `${ikkeMedlemTekst(ref)}${fraFlyten ? ` ${fraFlyten}` : ''}`
            });
            continue;
        }
        if (status === 'ingen-tilgang') {
            funn.push({
                alvor: 'advarsel', kode: 'flyt.ingen-tilgang', sted: ref.Sted,
                melding: `${hva} kunne ikke sjekkes — flyten har ikke tilgang. `
                    + `Navnet kan være riktig.${fraFlyten ? ` ${fraFlyten}` : ''}`
            });
            continue;
        }
        funn.push({
            alvor: 'info', kode: 'flyt.kan-ikke-sjekkes', sted: ref.Sted,
            melding: `${hva} kunne ikke sjekkes.${fraFlyten ? ` ${fraFlyten}` : ''}`
        });
    }

    // Si fra om det som ble undertrykt, på forelderens egen linje. Uten det
    // ville tjue kolonner forsvunnet i stillhet, og den som leser ville ikke
    // visst at de heller ikke er sjekket.
    for (const [forelderId, antall] of undertrykt) {
        const forelder = (referanser || []).find(r => r.Id === forelderId);
        const linje = funn.find(f => f.sted === forelder?.Sted
            && (f.kode === 'flyt.finnes-ikke' || f.kode === 'flyt.ingen-tilgang' || f.kode === 'flyt.ikke-medlem'
                || f.kode === 'flyt.kan-ikke-sjekkes'));
        const tekst = antall === 1
            ? ' Den underliggende referansen er derfor ikke sjekket.'
            : ` De ${antall} underliggende referansene er derfor ikke sjekket.`;
        if (linje) linje.melding += tekst;
    }
    return funn;
}

/**
 * Lista i flytens svar, tolerant for formene Power Automate lett lager:
 *
 *   - `Referanser` som TEKST med JSON i — det blir det når Response-kroppen
 *     har `"@{variables('Svar')}"` i anførselstegn
 *   - elementer som tekst med JSON i — det blir det når «Append to array
 *     variable» får objektet som tekst
 *   - lista alene, uten `{ "Referanser": … }` rundt
 *   - `referanser` med liten forbokstav
 *
 * Oppdaget 26.11.2026: flyten svarte riktig, men editoren sa «sa ingenting
 * om de 7 referansene». Et svar vi ikke forstår, er ikke et tomt svar.
 */
function flytliste(svar) {
    const jsonEllerSelv = (v) => {
        if (typeof v !== 'string') return v;
        try { return JSON.parse(v); } catch (_) { return v; }
    };
    const kropp = jsonEllerSelv(svar);
    let liste = Array.isArray(kropp) ? kropp : jsonEllerSelv(kropp?.Referanser ?? kropp?.referanser);
    if (!Array.isArray(liste)) return null;
    return liste.map(jsonEllerSelv).filter(r => r && typeof r === 'object');
}

/**
 * Hva flyten faktisk svarte, i én setning — så «sa ingenting» kan skilles
 * fra «sa noe vi ikke forsto» uten å lete i flytloggen.
 */
function beskrivSvar(svar, raatekst = '') {
    const utdrag = (t) => {
        const s = String(t || '').replace(/\s+/g, ' ').trim();
        return s.length > 160 ? `${s.slice(0, 160)}…` : s;
    };
    if (raatekst && (svar == null || (typeof svar === 'object' && Object.keys(svar).length === 0))) {
        return `Svaret var ikke JSON: «${utdrag(raatekst)}».`;
    }
    if (svar == null || (typeof svar === 'object' && !Array.isArray(svar) && Object.keys(svar).length === 0)) {
        return 'Svaret var tomt.';
    }
    if (typeof svar === 'object' && !Array.isArray(svar)) {
        const r = svar.Referanser ?? svar.referanser;
        if (r === undefined) return `Svaret hadde ikke «Referanser», bare: ${Object.keys(svar).slice(0, 8).join(', ')}.`;
        if (Array.isArray(r) && r.length === 0) return '«Referanser» var en tom liste.';
        return `«Referanser» var ikke en liste: «${utdrag(typeof r === 'string' ? r : JSON.stringify(r))}».`;
    }
    return `Svaret hadde uventet form: «${utdrag(typeof svar === 'string' ? svar : JSON.stringify(svar))}».`;
}

/**
 * Teksten for `ikke-medlem`. Den sier hva som må gjøres, og av hvem: det er
 * teameieren — ikke skjemaeier og ikke admin — som kan legge til et medlem.
 */
function ikkeMedlemTekst(ref) {
    const team = String(ref?.Team || '').trim();
    if (team) {
        return `Tjenestebrukeren er ikke medlem av teamet «${team}», og flyten kan ikke skrive dit. `
            + 'Be en eier av teamet legge den til som medlem.';
    }
    const omrade = String(ref?.Adresse || '').trim();
    return `Tjenestebrukeren har ikke tilgang til SharePoint-området${omrade ? ` «${omrade}»` : ''}, og flyten kan ikke skrive dit. `
        + 'Be en eier av området (teamet bak det) legge den til som medlem.';
}

/** Menneskelig beskrivelse av en referanse, til meldingene. */
function beskrivReferanse(ref) {
    switch (ref?.Type) {
        case 'plan':       return `Planen «${ref.Plan}» i teamet «${ref.Team}»`;
        case 'bucket':     return `Bucketen «${ref.Bucket}» i planen «${ref.Plan}»`;
        case 'team':       return `Teamet «${ref.Team}»`;
        case 'kanal':      return `Kanalen «${ref.Kanal}» i teamet «${ref.Team}»`;
        case 'sp-liste':   return `Lista «${ref.Liste}»`;
        case 'sp-kolonne': return `Kolonnen «${ref.Kolonne}» i lista «${ref.Liste}»`;
        default:           return 'Referansen';
    }
}

/**
 * Kjør hele regelsettet.
 *
 * `antallInnehavere` injiseres av hensyn til testbarheten; utelates den,
 * slås roller opp i Rollemedlemskap.
 *
 * Funnene sorteres med feil først. En liste der en advarsel står over en feil
 * leses ovenfra, og da er det advarselen som får oppmerksomheten.
 */
async function diagnoser(def, {
    antallInnehavere = standardAntallInnehavere,
    hentSkjematype = (id) => require('./skjema-storage').hentSkjematype(id),
    hrErTom = standardHrErTom
} = {}) {
    const funn = [];
    const seksjoner = def?.Seksjoner || [];

    sjekkSPListe(def, funn);
    sjekkInnsenderdata(def, funn);
    sjekkRolleeierIkkeBrukt(def, funn);
    await sjekkHrTom(def, funn, hrErTom);

    const steg = Array.isArray(def?.Behandling) ? def.Behandling : [];
    const alleStegNumre = new Set(steg.map((s, i) => Number(s?.Steg ?? (i + 1))));
    for (let i = 0; i < steg.length; i++) {
        const s = steg[i];
        const nr = s?.Steg ?? (i + 1);
        const kanaler = aktiveKanaler(s);

        if (erUtsendingssteg(s)) {
            // Ingen behandlere, ingen frist, ingen varsling — se sjekkUtsending.
            await sjekkUtsending(s, nr, funn, def, hentSkjematype);
            sjekkAvhengighet(s, nr, alleStegNumre, funn);
            sjekkVilkarAvhengighet(s, nr, steg, alleStegNumre, funn);
            continue;
        }

        sjekkMottakere(s, nr, funn, def);
        sjekkFrist(s, nr, funn);
        sjekkAvhengighet(s, nr, alleStegNumre, funn);
        sjekkVilkarAvhengighet(s, nr, steg, alleStegNumre, funn);
        sjekkDatoPaaSteg(s, nr, alleStegNumre, funn);
        sjekkPlanner(s, nr, kanaler.includes('planner'), funn);
        sjekkTeamskanal(s, nr, kanaler.includes('teamskanal'), funn);

        for (const rolle of (s?.Roller || [])) {
            await sjekkRolle(rolle, {
                seksjoner, sted: stedFor(s, nr, 'Roller'), antallInnehavere, funn
            });
        }
        for (const person of (s?.Personer || [])) {
            sjekkPerson(person, { seksjoner, sted: stedFor(s, nr, 'Personer'), funn });
        }
        const ansvarlig = s?.PlannerOppgave?.AnsvarligRolle;
        if (ansvarlig && kanaler.includes('planner')) {
            await sjekkRolle(ansvarlig, {
                seksjoner, sted: stedFor(s, nr, 'Planner · ansvarlig'), antallInnehavere, funn
            });
        }
    }

    // Mottakerne utenfor behandlingsstegene har nøyaktig samme fallgruve.
    // Uten disse to linjene ville en feilskrevet referanse i ferdigvarslingen
    // vært usynlig for diagnosen mens den samme referansen på et steg ble rød.
    for (const [oppsett, hvor] of [
        [def?.Ferdigvarsling?.Mottakere, 'Ferdigvarsling · mottakere'],
        [def?.Innsenderkvittering?.Kopi, 'Innsenderkvittering · kopi']
    ]) {
        for (const person of (oppsett?.Personer || [])) {
            sjekkPerson(person, { seksjoner, sted: hvor, funn });
        }
        // Rollene her sjekkes bevisst IKKE. `sjekkRolle` melder «Varsling for
        // dette steget går ingen steder», og det er feil ordlyd utenfor et
        // steg — og en tom mottakerrolle i ferdigvarslingen er ikke noe noen
        // har bedt om å få rødt på. Skal det inn, trenger regelen sin egen
        // melding.
    }

    const rang = { feil: 0, advarsel: 1, info: 2 };
    funn.sort((a, b) => rang[a.alvor] - rang[b.alvor]);

    return {
        funn,
        sammendrag: {
            feil: funn.filter(f => f.alvor === 'feil').length,
            advarsel: funn.filter(f => f.alvor === 'advarsel').length,
            info: funn.filter(f => f.alvor === 'info').length
        }
    };
}

module.exports = {
    diagnoser, aktiveKanaler, harPlassholder, feltreferanser, refFinnes, feltFor, sjekkPerson,
    sjekkSPListe, KANALER,
    // Fase 2
    eksterneReferanser, flettFlytsvar, delTeamOgPlan, kanSlaasOpp,
    beskrivReferanse, FLYT_STATUS
};
