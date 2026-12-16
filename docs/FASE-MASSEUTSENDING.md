# Masseutsending styrt av skjematype-definisjonen

> **Bygget 15.12.2026 som et behandlingssteg** — se «Utsendingssteget» under.
> Blokka står på **steget**, ikke på skjematypen, og det trengs ingen flyt
> og intet eget endepunkt. Delene om endepunktet `utsending/fra-skjema`
> lenger ned er forarbeidet, og står for sammenhengens skyld.

I dag finnes én masseutsending: **emneevaluering**. Den emneansvarlige fyller
ut et avsender-skjema — velger emne fra FS, velger mottakere fra kadettene på
emnet, setter utsendings-, purre- og avslutningsdato — og et behandlingssteg
kaller en Power Automate-flyt som kaller `POST /api/utsending`.

Mønsteret er generelt. En ny masseutsending burde være en skjematype, ikke en
ny flyt.

## Hva som allerede er generelt

Tre av de fire stegene krever ingen ny mekanisme.

**Avgrensningen av mottakere** er FasteData-datakilder som alt finnes:

| Avgrensning | Datakilde |
|---|---|
| Emne | `Studenter{Emne}` |
| Klasse / kull / studieprogram | `Studenter{Klasse}`, `{Kull}`, `{Studieprogram}` |
| Teammedlemskap | `Personer{Team}` |
| Rolle | `Personer{Rolle}` |

**Valget av mottakere** er et vanlig flervalgsfelt med `FasteData`. DNF-formen
lar feltet peke på et annet felt — `Studenter{Emne={1-01}}` — så mottakerlista
repopuleres når emnet velges. Emneevalueringen bruker altså ingen
spesialmekanisme.

Det virker fordi `_hentStudenter` i `oppslag.js` returnerer `Verdi = s.EP`,
altså e-postadressen. Et mottakerfelt lagrer adresser direkte, og
kartleggingen trenger ingen oppslag.

**Datoene** er datofelter.

**API-et** er også generelt: `POST /api/utsending` tar `skjematypeId`,
`mottakere[]` med `prefilled` per mottaker, og de tre datoene. Ingenting i
kontrakten er emneevaluering-spesifikt.

## Det eneste som er spesialskrevet

Kartleggingen: hvilket felt holder mottakerne, hvilke holder datoene, hvilke
svar blir `prefilled`. Den ligger i flyten.

Den hører i koden, av fire grunner:

* Flytendringer koster en firestegs manuell ALM-runde mellom tenantene
  (`docs/FLYT-DEPLOY.md`), og kartlegging er det som endres oftest.
* Logikken kan ikke testes i en flyt.
* Én flyt for alle masseutsendinger, for alltid. En ny type blir en
  definisjon — ingen flytjobb, ingen deploy.
* Feilmeldingene blir brukbare. En flyt kan ikke si «felt 2-01 finnes ikke i
  avsender-skjemaet».

## Utsendingssteget

Bestillingen er et vanlig skjema. Et behandlingssteg med «Send ut et skjema»
huket av i editoren (`Utsending` på steget) sender ut skjemaet når steget
blir aktivt, og avgjøres av systemet med valget «Sendt ut». Saken går videre
som etter enhver beslutning.

```
Bestillingsskjema (vanlig skjema, med emne, mottakere og datoer)
   │  innsending
   ├─ Steg 1  Godkjenning          valgfritt: en behandler godkjenner
   └─ Steg 2  Send ut  (AvhengigAv: 1, Utsending: {…})
              → batchen opprettes, steget avgjøres med «Sendt ut»
```

**Tre avgjørelser** (15.12.2026), og hvorfor:

* **Ett bestillingsskjema per type utsending.** Målet står fast i
  definisjonen. Den som bestiller, velger ikke hva som sendes ut — bare til
  hvem og når.
* **Utsendingen er et eget steg.** Da er godkjenning mulig, men ikke påkrevd:
  legg et godkjenningssteg foran og la utsendingssteget være avhengig av det.
* **Den som har tilgang til bestillingsskjemaet, kan bestille.** Kontrollen
  ligger der koblingen lages: den som lagrer en skjematype med et
  utsendingssteg, må **eie skjematypen som sendes ut**
  (`nyeUtsendingsmaal` i `lagreSkjematype`). Bare nye mål sjekkes, så en
  medeier kan endre resten av bestillingsskjemaet.

**Når skjer hva:**

| Når | Hva | Hvor |
|---|---|---|
| Lagring av skjematypen | Eier du målet? | `functions/skjematyper.js` |
| «Sjekk oppsettet» | Felter finnes, mottakerfeltet er flervalg, målet finnes (gult hvis det ikke tillater ekstern tilgang), forhåndsutfylte felter finnes i målet, steget har et valg, ingen «Kan utføres når» eller flyt | `skjematype-diagnose.js` (`sjekkUtsending`), `utsending-oppsett.js` (`sjekkOppsett`) |
| Innsending | Lar utsendingen seg gjennomføre med disse svarene — også: er noen mottakere eksterne, og tillater målet det? Hvis ikke **avvises innsendingen** med alle feilene — ikke dager senere, etter godkjenningen | `utsending-steg.js` (`sjekkVedInnsending`) |
| Steget blir aktivt | Batchen opprettes. Er utsendingsdatoen nådd (eller ikke satt), sendes lenkene **med en gang**, bare for denne batchen. Så avgjøres steget av systemet, med en kommentar som sier om de ble sendt eller lagt klar | `utsending-steg.js` (`utforUtsendingssteg`), `kjorUtsendingssteg` i `functions/skjemaer.js` |

**Steget sender selv når datoen er nådd (16.12.2026).** Før la steget bare
lenkene klare, og jobben «Utsendinger (send forfalte)» sendte dem — én gang
i døgnet, kl. 05:00 UTC. En bestilling godkjent kl. 10 ble dermed liggende
til neste morgen, mens steget sto grønt med «Sendt ut». Nå kaller steget den
samme jobben (`kjorSendForfalte` med batchen som filter). Det som ikke kommer
ut — en flyt som feiler, mer enn 25 mottakere via Graph — tar jobben, og
kommentaren sier «Lagt klar» med årsaken i stedet for «Sendt ut».

**Batch-id-en er fast per sak og steg:** `steg-<skjematype>-<sak>-<steg>`.
Kjøres steget på nytt, overskrives radene, og ingen får to lenker.

**Hvor batch-id-en vises (16.12.2026):** under steget i saken
(`visning.html`). Admin får en lenke til *Administrasjon → Utsendinger →
Batch-status* med id-en fylt ut, og hjelpeteksten der beskriver formen. Står
steget ubesvart, vises «ikke sendt ut ennå», og for admin den siste
`utsending.steg.feil` for steget, med lenke til hendelsene for saken. Før
dette sto id-en bare i stegets kommentar og i hendelsesloggen.

**Bestilleren følger utsendingen selv (16.12.2026).** Under steget i saken
står «Følg utsendingen» for innsenderen av saken og for admin. Den åpner
`utsending.html?batch=…` — samme tabell som Batch-status i admin
(`frontend/js/utsending-status.js`), med to knapper:

* **Send nå** flytter utsendingsdatoen fram til nå for dem som venter
  (`fremskynd` i `utsending-storage.js`), og kjører utsendingsjobben for
  batchen.
* **Purr dem som ikke har svart** purrer batchen med en gang: alle som har
  fått lenka, ikke har svart, ikke er stengt ute av fristen og ikke er purret
  de siste 20 timene (`listPurrbareIBatch`). Purredatoen og aldersgrensen er
  timerens; den planlagte purringen går som før, også etter en manuell.
  Admin-knappen «Trigg purring nå» med en batch-ID gjør det samme.

Tilgangen avgjøres av `lib/utsending-bestiller.js`: admin, eller innsenderen
av saken i radenes `OpprettetAv = steg:<skjematype>/<sak>/<steg>` — ikke av
batch-id-en, som kan velges fritt ved `POST /api/utsending`. Alle radene må
ha samme kilde. En som ikke har tilgang, får 404, som for en batch som ikke
finnes. Bestilleren ser om hver mottaker har svart og når, ikke svar-id-en.

**Innloggede og eksterne mottakere i samme batch (16.12.2026).** Ved
opprettelsen klassifiseres hver mottaker (`lib/utsending-mottakertype.js`):
står adressen i `HrAnsatte` (ansatte) eller `EmneStudenter` (studenter), får
raden `Innlogging: true`. Alle andre er eksterne, som før. HR og FS lastes én
gang per batch, og et feilet oppslag stopper bestillingen i stedet for å
gjøre alle til eksterne.

| | Innlogget mottaker | Ekstern mottaker |
|---|---|---|
| Lenka | Krever innlogging **som mottakeren** (`innloggetMottaker` i `utsending-token.js`). En videresendt lenke gir 403, med knappen «Logg inn med en annen konto» (`byttKonto` i `js/auth.js`: ut, inn med kontovalg, tilbake til lenka). Innloggingen i Outlook gjelder ikke appen, som har sin egen økt | Tokenet er nok |
| Svaret | En vanlig innsending: navn slås opp, Innsenderdata fylles, lederen finnes, kvittering og «Mine skjema» | Som før: takkemelding, sak-token |
| Merket på saken | `Utsending_BatchId` og `Utsending_Innlogget: true` | `Utsending_BatchId` |
| E-posten | Sier at man logger inn med jobb- eller studentkontoen | Som før |

**Ekstern tilgang på målet trengs bare for eksterne mottakere.** En batch med
bare ansatte og studenter går til et skjema uten den. Har batchen eksterne
mottakere og målet ikke tillater det, avvises bestillingen ved innsending med
antall og de første adressene. «Sjekk oppsettet» viser det derfor som gult,
ikke rødt. Hvem som er ekstern, avgjøres av `erEksternInnsender` i
`lib/innsendertype.js` — regelen sto i fire eksemplarer før.

**Feiler utsendingen likevel** (lagringen er nede), blir steget stående
aktivt. Hendelsen `utsending.steg.feil` sier hvorfor, og en admin kjører det
på nytt med `POST /api/utsending/steg` — `{ skjematypeId, skjemaId, steg }`.

**Systemets beslutning** går gjennom den samme beslutningsruta som en
behandlers (`lagreBeslutning`), med systemmarkøren som ikke kan komme over
HTTP. Systemet får bare velge stegets utsendingsvalg — det første som ikke er
et ompuss-valg — på et utsendingssteg. Hendelsen heter
`skjema.beslutning.utsending`.

**Behandlingen kommer fra serveren.** Før 15.12.2026 tok `lagreSkjema`
klientens `Behandling` rett inn i saken. Med utsendingssteget ville det latt en
innsender skrive sitt eget steg og sende e-post til hvem som helst; nå arves
behandlingen fra skjematypen ved første lagring og endres bare av
beslutningsruta.

**Referansene** til bestillingsskjemaet (mottakerfelt, datoer, `fraFelt`,
`{…}` i en tekst) lagres av editoren som feltets stabile **Id**, som i
vilkårene, og tåler at feltene renummereres. Nøklene i `Prefilled` peker på
**målskjemaet** og er alltid posisjoner (`1-02`), fordi mottakersiden leser
posisjonen. Endres målskjemaet, sier «Sjekk oppsettet» fra om en nøkkel ikke
lenger finnes.

**Emneevalueringen** går fortsatt gjennom flyten. Den flyttes til et
utsendingssteg når dette er prøvd i dev.

## `Utsending`-blokka

Legges på **behandlingssteget** som sender ut (opprinnelig tenkt på
avsender-skjematypen). Editoren skriver den; formen er:

```jsonc
"Utsending": {
  "Målskjematype_id": "71",          // skjematypen som sendes ut
  "Mottakerfelt": "2-01",            // flervalgsfelt med FasteData
  "Datoer": {
    "utsendingsdato":  "1-03",
    "purredato":       "1-04",       // valgfri — uten den purres det ikke
    "avslutningsdato": "1-05"
  },
  "Prefilled": {                     // nøkkel = felt i MÅLskjemaet
    "1-01": { "fraFelt": "1-01" },
    "1-02": { "tekst": "Evaluering av {1-02}" },
    "1-03": { "emnenavn": "{1-01}" },
    "1-04": { "emnebeskrivelse": "{1-01}" }
  },
  "Purretekst": "Vi mangler fortsatt ditt svar.",
  "KanalHint": "epost"
}
```

**Avgrensningen står ikke her, med vilje.** `Mottakerfelt` peker på et vanlig
felt, og feltet har allerede `FasteData`. Datakildelista bor i `oppslag.js` og
i editoren; gjentas den her, har vi samme regel to steder — den feilklassen
som har kostet mest i dette repoet.

### Prefill-formene

| Form | Betydning |
|---|---|
| `{ "fraFelt": "1-01" }` | svaret i et felt på avsender-skjemaet |
| `{ "tekst": "… {1-02} …" }` | fast tekst, med feltreferanser |
| `{ "emnenavn": "{1-01}" }` | emnenavnet (`EN`) til emnet i feltet, slått opp når mottakeren åpner lenka |
| `{ "emnebeskrivelse": "{1-01}" }` | læringsutbyttet (`LU`) til emnet i feltet, samme vei |
| `{ "emnekode": "{1-01}" }` | emnekoden med versjon og termin, f.eks. «BAING100-1 (26 høst)» (`terminTekst` i `lib/terminer.js`) |
| `"ren tekst"` | kortform for `{ tekst }` |

**Et oppslag velger et felt, det skrives ikke.** I editoren er «Emnekoden til
emnet i feltet …», «Emnenavnet til emnet i feltet …» og «Læringsutbyttet til
emnet i feltet …» en feltvelger, og
lagres som `{1-01}`. Et Emne-felt lagrer allerede `26H|CBU1503-1`, med
terminen, så referansen alene er nok. Håndskrevet `26H|{1-01}` eller
`26H|CBU1503-1` godtas fortsatt, og vises i velgeren som det står.

**Et forhåndsutfylt nedtrekk viser alltid verdien sin (16.12.2026).** Valgene
i et nedtrekk med FasteData slås opp for mottakeren, og Emner med «Student =
$upn» gir bare emnene hen tar. Nedtrekket forkaster en verdi som ikke er
blant valgene, så feltet sto låst og tomt. `sikreForhandsvalg` i
`lib/utsending-prefill.js` legger verdien til som et valg i valider-ruta, med
samme tekst som datakilden Emner gir.

Formen sjekkes **ved lagring** (`sjekkOppsett`, og dermed diagnosen): ett emne,
eventuelt med termin foran, uten mellomrom. Før 16.12.2026 var oppslaget et
fritekstfelt, og feltets ledetekst («$1-F01: Emne») ble lagret som den sto —
feilen kom først da bestillingen ble sendt inn, som «fant ikke emne».

Oppslagsformen sendes videre som objekt. `POST /api/utsending` validerer den og
lagrer **referansen**, ikke teksten: det holder radene små (`Prefilled` har en
grense på 30 000 tegn), slipper å duplisere en lang læringsmålstekst for 200
mottakere, og gir alltid teksten som gjelder når skjemaet fylles ut.

Oppslagstypene er de samme som `utsending-prefill.js` kjenner, og en test
krever at de to listene er like.

## Endepunktet

```
POST /api/utsending/fra-skjema
{ "skjema_id": "412", "skjematype_id": "70" }
```

Flyten sender bare det. Serveren:

1. henter avsender-skjemaet og dets skjematype
2. kjører `byggUtsending(st.JSON.Utsending, skjema)` — ren funksjon
3. ved feil: **400 med alle feilene samlet**, ingenting skrevet
4. ellers: samme logikk som `POST /api/utsending` i dag

Behandlingssteget kaller altså én flyt som alltid gjør det samme. En ny
masseutsending rører hverken flyt eller kode.

## Status

**Bygget og testet (15.12.2026):**

* `api/src/lib/utsending-oppsett.js` — kartleggingen og `sjekkOppsett`
* `api/src/lib/utsending-opprett.js` — batch-opprettingen, trukket ut av
  `utsendingOpprett`-handleren, som nå kaller den
* `api/src/lib/utsending-steg.js` — steget: sjekk ved innsending, utførelse
* `frontend/js/utsending-steg.js` og panelet i `editor.html`
* testene `utsending-oppsett`, `utsending-opprett`, `utsending-steg` (api og
  frontend) og utsendingsdelen av `skjematype-diagnose`
* bestillerens side og innloggede mottakere (16.12.2026):
  `api/src/lib/utsending-bestiller.js`, `utsending-mottakertype.js`,
  `innsendertype.js`, `frontend/utsending.html`, `frontend/js/utsending-status.js`,
  og testene `utsending-bestiller`, `utsending-innlogget` (api) og
  `utsending-status` (frontend)
* batch-id-en og feilen i saksvisningen, lenkene til admin: `batchIdFor` i
  `frontend/js/utsending-steg.js` (tvilling, 16.12.2026) og testen
  `frontend/test/utsendingslinje.test.js`

**Ikke bygget:** endepunktet `utsending/fra-skjema` under. Steget gjør
jobben, og det trengs ikke.

## To spørsmål fra forarbeidet

**Skal `prefilled` kunne variere per mottaker?** Mekanismen i
`POST /api/utsending` støtter det; `byggUtsending` gir i dag samme verdier til
alle. Ingen kjent sak trenger per mottaker, og formen for «denne verdien kommer
fra mottakerraden» er en reell forgrening i designet. Tas når et tilfelle
dukker opp.

**Hvem skal få lov?** Besvart 15.12.2026: den som har tilgang til
bestillingsskjemaet, og koblingen til målet krever eierskap til det — se
«Utsendingssteget».

## En felle som er verdt å kjenne

Mottakerfeltet **må** være et flervalgsfelt (`Flervalg-dropdown` eller
`Flervalg-knapper`). `alleSvarIFelt` i `placeholder.js` leser bare FØRSTE svar
på et felt som ikke er flervalg — en masseutsending ville gått til én av to
hundre, og både kallet og svaret ville sett helt normale ut.

`byggUtsending` avviser derfor et mottakerfelt med feil type, og sier hvilke
typer som duger. Fella ble funnet ved å KJØRE modulen mot et
emneevaluering-formet skjema, ikke ved å lese den.
