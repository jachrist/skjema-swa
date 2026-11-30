/**
 * Hvilket miljø vi står i, og hva PLATTFORMEN der kan.
 *
 * To spørsmål som hører sammen, og som lå spredt til 17.10.2026:
 * miljønavnet ble normalisert i `functions/system.js`, og evnene — foreløpig
 * Key Vault-referanser og timer-triggere — ville ellers fått hver sin liste i
 * hver sin fil.
 *
 * Det er den samme typen liste, den endres på de samme dagene (steg 5b og 6),
 * og to kopier som svarer ulikt om hvilket miljø som kan hva, er nøyaktig
 * feilklassen dette repoet lager flest av.
 *
 * Lista over miljønavn leses også av `scripts/build-config.js`, og
 * `api/test/system-miljo.test.js` krever at de to svarer likt.
 */

/**
 * Miljøene vi kjenner. Et navn utenfor denne mengden er «vet ikke», ikke
 * «gjelder ikke».
 *
 * Til 30.11.2026 sto `pilot` her, og `MILJO_ALIAS` leste `production`
 * (v2-prod) som pilot. Begge vertene er ute av drift, og med dem
 * forsvant både navnet og aliaset. `MILJO` leses nå som det står.
 */
const KJENTE_MILJOER = new Set(['dev', 'prod', 'preview', 'lokal']);

/**
 * Miljøer der PLATTFORMEN løser `@Microsoft.KeyVault(...)`-referanser.
 *
 * En frittstående Function App gjør det — prøvd i dev 14.10.2026, se 8d i
 * `docs/BESLUTNING-EGEN-FUNCTION-APP.md`, og i prod v3 fra 27.10.2026. SWA
 * Managed Functions gjorde det ikke, og lokalt (`func start`) gjør det heller
 * ikke.
 *
 * Forskjellen gjør at SAMME symptom har ulike årsaker, og dermed ulike råd.
 * Prod sto ikke her før 30.11.2026, og helsesjekken ga da v2-rådet — «lim inn
 * verdien som klartekst» — i et miljø der referansene virker.
 */
const LØSER_KEYVAULT_REFERANSER = new Set(['dev', 'prod', 'preview']);

/**
 * Miljøene som er i drift: en Function App med managed identity.
 *
 * Her går lagringen ALLTID på identiteten — `lagringsvalg.js` leser ikke
 * `STORAGE_CONNECTION_STRING` i disse. Tilkoblingsstrengen var v2 sin vei
 * (SWA Managed Functions hadde ingen identitet), og gaffelen ble revet
 * 30.11.2026 da prod var målt på identitet. Den lever videre bare lokalt,
 * der `func start` peker på Azurite med vilje.
 */
const DRIFTSMILJOER = new Set(['dev', 'prod', 'preview']);

function miljonavn() {
    return String(process.env.MILJO || '').trim().toLowerCase();
}

/**
 * Miljøer der PLATTFORMEN kjører timer-triggere.
 *
 * En frittstående Function App gjør det, og det er det både dev og prod er.
 * Lokalt (`func start`) og et ukjent `MILJO` registrerer ingen timere —
 * der kjøres jobbene med «Kjør nå».
 *
 * **Vakten må stå rundt selve `app.timer(...)`-kallet, ved modullast.** En
 * timer som registreres på en vert som ikke støtter dem er ikke en stille
 * no-op — den kan velte oppstarten for HELE appen, og da er alle
 * HTTP-rutene borte også. Registreringen er altså ikke noe som skal
 * forsøkes og feile pent.
 *
 * **Prod kom til 27.10.2026**, da prod v3 ble en frittstående Function App.
 * Det var ikke en opprydding — det var nødvendig: HTTP-veien de åtte
 * cron-jobbene bruker er FIRE-AND-FORGET, og den virket bare fordi SWA
 * Managed Functions holder en langlivet vert. På en Function App fullfører
 * verten invokasjonen når handleren returnerer, og Microsoft er eksplisitt:
 * «the Functions runtime does not track threads or tasks your code starts …
 * they must complete before your function code returns».
 *
 * Utslaget i prod v3: alle ni jobbene sto på «aldri kjørt». Ruta svarte 202
 * «startet», og jobben rakk ikke engang sin første statusskriving — den som
 * står FØR alt arbeid, nettopp for at «startet, men feilet» skal kunne
 * skilles fra «startet aldri».
 *
 * En timer-invokasjon venter verten derimot på. Det er hele grunnen til at
 * timerne finnes.
 *
 * Til 30.11.2026 sto en lang forklaring her om hvorfor v2-prod (`MILJO=
 * Production`) ble lest som pilot og ikke fikk timere: den kjørte på SWA
 * Managed Functions, der en timer-registrering kan velte oppstarten. v2-prod
 * har ikke noe API lenger (bare videresendingen til www), så vakten er borte.
 */
// PREVIEW STÅR IKKE HER, og skal aldri gjøre det. Preview er en egen Function
// App mot prod-dataene (docs/FORSLAG-PREVIEW-MILJO.md). Med timere ville
// utsending, purring, frister og backup kjørt to ganger mot de samme dataene —
// også til eksterne mottakere. Jobbene kjøres der med «Kjør nå».
// `api/test/preview-miljo.test.js` krever det.
const KJORER_TIMERE = new Set(['dev', 'prod']);

/**
 * Miljøer der verten FULLFØRER INVOKASJONEN når handleren returnerer.
 *
 * Altså: der «start jobben, svar 202, la den gå» ikke er en vei. Microsoft
 * sier det rett ut om Functions: «the Functions runtime does not track
 * threads or tasks your code starts … they must complete before your
 * function code returns», og en tidlig retur bokføres som vellykket uansett
 * hva som skjedde etterpå.
 *
 * SWA Managed Functions holder en langlivet vert, og der HAR fire-and-forget
 * virket. Det er grunnen til at mønsteret ble skrevet i det hele tatt — og
 * grunnen til at det så ut til å virke helt til v3.
 *
 * Utslaget i prod v3 27.10.2026: fire av ni jobber svarte 202 «startet» og
 * gjorde ingenting. De fem som allerede `await`-et, virket.
 *
 * SAMME INNHOLD SOM `KJORER_TIMERE` I DAG, og likevel en egen liste: de
 * svarer på to ulike spørsmål. «Kan jeg registrere en timer her» og «dør
 * bakgrunnsarbeid her» er ikke samme spørsmål, og den dagen de skiller lag
 * skal ikke den ene ha dratt den andre med seg.
 */
const FULLFOERER_VED_RETUR = new Set(['dev', 'prod', 'preview']);

/** Må vi vente på jobben, eller kan den gå i bakgrunnen? */
function maaVentePaaBakgrunnsarbeid() {
    return gjelderHer(FULLFOERER_VED_RETUR);
}

/**
 * Gjelder en evne-liste for miljøet vi står i?
 *
 * Tar settet som argument, så testene kan prøve regelen uten å endre de
 * ekte listene.
 */
function gjelderHer(sett) {
    return sett.has(miljonavn());
}

/** Kan vi registrere en timer-trigger her? */
function stotterTimere() {
    return gjelderHer(KJORER_TIMERE);
}

module.exports = {
    KJENTE_MILJOER, miljonavn, gjelderHer,
    LØSER_KEYVAULT_REFERANSER, DRIFTSMILJOER, KJORER_TIMERE, stotterTimere,
    FULLFOERER_VED_RETUR, maaVentePaaBakgrunnsarbeid
};
