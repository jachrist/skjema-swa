# Datamodell

## Tabellstruktur (Table Storage)

Alle tabeller er PK+RK-basert. Ingen indekser utover partition scan.

### Skjemadefinisjoner
- PK = "Skjematype"
- RK = `<Skjematype_id>` (heltall som streng)
- Egenskaper: `JSON`…`JSON8` (hele skjematype-definisjonen, se «Store
  JSON-er»), `Fase`, `Skjema_navn`, `SistOppdatert`

### Skjema
- PK = `<Skjematype_id>`
- RK = `<Skjema_id>` (`SKJ-YYYY-NNN`)
- Egenskaper: `JSON`…`JSON8` (skjemadata, kompakt eller fullt format, se
  «Store JSON-er»), `Fase`, `Innsender_epost`, `SistOppdatert`

### Store JSON-er

En egenskap i Table Storage tar høyst 32 768 tegn. JSON-en deles derfor i
biter på 30 000 tegn over `JSON`, `JSON2`, … (`lib/json-deler.js`), og
leses ved å skjøte dem til første tomme. Alle delene skrives hver gang, de
ubrukte som tomme, så en JSON som krymper ikke etterlater en hale fra
forrige lagring. Skjematyper og utfylte skjema tar opptil 8 deler (240 000
tegn), rapporttyper 4. Et utfylt skjema som er større, avvises med en
melding som sier det. Regelen står ett sted; før 21.12.2026 var den kopiert
i to lagringsmoduler, og utfylte skjema hadde bare `JSON`.

### Token
- PK = "Token"
- RK = `<GUID>`
- Egenskaper: `UPN`, `Tilgangstype`, `SkjemaId`, `SkjematypeId`, `Utloper`, `Brukt`, `Forhandsdata`

### Rollemedlemskap
- PK = `<Rolle>` (f.eks. "Emneansvarlig")
- RK = `<Omfang>|<upn>` (f.eks. "CBU2501|user@mil.no")
- Egenskaper: `FN`, `EN`, `EP`, `SistOppdatert`, `Kilde`

### Emner
- PK = `<Termin>` (f.eks. "26V")
- RK = `<EK>-<VK>` (f.eks. "CBU2501-1")
- Egenskaper: `EK`, `VK`, `EN`, `SK`, `SN`, `C`, `Larere` (JSON), `Hovedlarere` (JSON), `LU` (emnebeskrivelse fra FS, lagret som Markdown)

### EmneStudenter
- PK = `<Termin>|<EK>-<VK>`
- RK = `<upn>`
- Egenskaper: `FN`, `EN`, `EP`

### Utsendinger
- PK = `<BatchId>`, RK = `<mottaker>`
- Egenskaper: `SkjematypeId`, `Jti`, `Opprettet`, `KanalHint`, `Prefilled` (JSON),
  `SvarSkjemaId`, `SvarTid`, `SistPurret`, `SenderSkjemaId`, `OpprettetAv`

**Prefilled** styrer felter som er fylt ut på forhånd i utsendings-lenka:

```json
{
  "1-01": ["CBU1503"],
  "1-02": { "emnebeskrivelse": "26H|CBU1503-1" },
  "1-03": { "emnenavn": "26H|CBU1503-1" }
}
```

- **Tekstverdi** (`["..."]`) — låses i skjemaet, og tvinges inn igjen ved
  innsending så mottakeren ikke kan endre den.
- **Oppslags-referanse** (`{ "emnebeskrivelse": "<termin>|<EK>-<VK>" }` gir
  læringsutbyttet `LU`, `{ "emnenavn": … }` gir emnenavnet `EN`, `{ "emnekode": … }`
  gir «EK-VK (26 høst)») — bare
  referansen lagres. Teksten slås opp fra Emner-tabellen når mottakeren åpner
  lenka (`GET /api/utsending/valider`), se `lib/utsending-prefill.js`. Terminen
  er valgfri; utelates den, brukes nyeste versjon av emnet.

  Referansene valideres når utsendingen opprettes — en ukjent emnekode gir 400
  med én gang, i stedet for et tomt felt hos alle mottakerne. Feiler oppslaget
  senere (emnet er borte fra FS), får feltet tom tekst og skjemaet vises
  likevel.

Treffer en prefilled-verdi et **informasjonsfelt**, overstyres feltets
`Tekst.Verdi` i stedet for å sette et svar, og feltets `Format` (Tekst/Markdown)
beholdes — se `frontend/index.html`. Emnebeskrivelsen lagres som Markdown og
rendres dermed med avsnitt og punktlister. Informasjonsfelt lagres ikke med
skjemaet, så teksten er kun til utfylleren; skal den analyseres senere, hentes
den fra Emner-tabellen eller FS.

`Prefilled` har en grense på 30 000 tegn (Table Storage tåler 32 KiB per
egenskap). Overskrides den, feiler utsendingen med melding om hvilken mottaker
og hvor stor verdien var — tidligere ble JSON-en kuttet, og da forsvant hele
prefillen stille.

### Land

Landlista fra SSB (`lib/land-storage.js`), skrevet av landjobben.
`PartitionKey` = `land`, `RowKey` = alfa-2-koden (`NO`), `Navn` = norsk navn,
`G` = generasjonen (jobbens starttid). Ikke med i backupen: den bygges opp
igjen fra SSB med «Kjør nå».

### Loggtabeller
- **Hendelseslogg** (skjema-lifecycle-events): PK = `<yyyy-MM>`, RK = `<timestamp>-<id>`
- **Jobblogg** (masterdata-refresh): PK = `<jobbtype>`, RK = `<timestamp>`

## Skjema-format

To varianter:

**Fullt format** — brukes under aktiv utfylling og behandling:
```json
{
  "Skjema_id": "SKJ-2026-001",
  "Skjematype_id": "1",
  "Seksjoner": [{
    "Nummer": 1,
    "Overskrift": "...",
    "Felter": [{ "Id": "uuid", "Nummer": 1, "Type": "Tekst", "Svar": ["..."] }]
  }]
}
```

**Kompakt format** — brukes for arkiv/eksport (~0.5-1 KB vs 10-15 KB):
```json
{
  "Skjema_id": "SKJ-2026-001",
  "Skjematype_id": "1",
  "Svar": [
    { "sek": 1, "spm": "01", "sva": ["verdi"] }
  ]
}
```

Konvertering skjer via `api/src/lib/skjema-kompakt.js` (`komprimerSkjema`, `ekspanderSkjema`).

## Blob-containers

- `vedlegg-<skjematype_id>` — vedleggsfiler for skjema av denne typen
- `logoer` — logoer brukt i skjematype-definisjoner
- `krypterte-nokler` — backup av krypteringsnøkler

## Vilkårsmodell (DNF)

Betingelser for `Vises`, `ObligatoriskHvis`, behandlingssteg lagres som:
```json
{
  "EllerAv": [
    { "OgAv": [{ "Felt": "1-01", "Operator": "=", "Verdi": "Ja" }] }
  ]
}
```

Feltreferanse: UUID (foretrukket) eller `<seksjon>-<felt>` (legacy).
Se `api/src/lib/vilkar.js` for evaluering.

## Faste data-oppslag

Dropdown-verdier som hentes fra masterdata:
```json
{
  "Datakilde": "Personer",
  "EllerAv": [
    { "OgAv": [
      { "Kolonne": "EmneHovedlarere", "Operator": "=", "Verdi": "CBU2501" }
    ]}
  ]
}
```

Filterverdi kan være:
- Fast tekst (`"CBU2501"`)
- `$upn` (pålogget bruker) — i editoren «den som fyller ut». Brukes av
  `Emner{Student|Larer|Hovedlarer}`
- UUID/S-FF-referanse til annet felt i skjemaet

Se `api/src/lib/faste-data.js` + `api/src/lib/masterdata/oppslag.js`.

### Rolleoppslag og omfang

Datakilden `Roller` filtreres på `Rolle` (rollenavn), `Omfang`, eller begge —
omfang alene er ikke entydig, siden samme klasse kan ha flere roller. To
betingelser i samme OG-gruppe snittes på verdi.

Omfang matches mot **alias** (`api/src/lib/omfang.js`). Kildene `Klasser` og
`Kull` leverer FS' naturlige nøkkel som verdi — `"FHSBA|22H|A"`, altså
`{studieprogram}|{kullets start-termin}|{klassekode}` — mens rollelista
vedlikeholdes for hånd, der admin typisk skriver klassenavnet slik det står i
nedtrekket. Oppslaget prøver derfor, i denne rekkefølgen:

1. hele nøkkelen — unik og stabil (terminen er kullets start, ikke inneværende)
2. klasse-/kullnavnet fra FilterStudent-metadata (`"KS Kull Rønneberg 22-25"`)
3. klassekoden alene — **ikke unik**, se FILTERSTUDENT-SPEC.md §6 funn 1, og
   godtas bare som alias for den klassen oppslaget gjelder

Kallere som skal treffe én rolle (`Personer`-filteret `Rolle(Omfang)`, dynamisk
behandler) prøver formene i tur og tar første treff. Filtre matcher mot hele
settet.

## Behandlingssteg — dynamisk rolleomfang

Et steg peker på behandlere via `Personer`, `Roller` og `Team`. Rollestrenger er
`"Rolle"` eller `"Rolle(Omfang)"`.

Omfanget kan hentes fra innsenderens eget svar — «behandleren er klassesjefen
for klassen kadetten oppga»:

```json
{
  "Steg": 1,
  "Stegnavn": "Klassesjefens vurdering",
  "Roller": ["Klassesjef({2-01})"],
  "Reserverolle": "Sjef(Befalsskolen)"
}
```

Ved innsending (`POST /api/skjemaer`, status → 2) skjer følgende i
`api/src/lib/dynamisk-rolle.js`:

1. Feltreferansen (`{<seksjon>-<felt>}` eller `{<UUID>}`) slås opp i svarene.
2. Er verdien en sammensatt FS-nøkkel, prøves alias-formene over, og den som
   faktisk har innehavere velges. Finnes ingen, brukes klassenavnet — den mest
   lesbare formen — så hendelsesloggen viser admin hvilken rolle som mangler.
3. Malen lagres i `RollerMal`, resultatet skrives til `Roller`:
   `"Klassesjef(MILM23-1)"`.
4. Har ingen av stegets roller innehavere, legges `Reserverolle` til i tillegg,
   og hendelsen `behandling.uten-behandler` logges.

Ekspansjonen skjer **én gang**, ved innsending — ikke ved hvert oppslag. På
skjematyper med `Krypteres: "Svar"|"Alt"` ligger svaret som chiffertekst, og
tilgangssjekken kjører før dekryptering. Sendes skjemaet inn på nytt etter
ompuss, ekspanderes det på nytt fra `RollerMal`.

Det er rollestrengen — ikke personene — som fryses: legges klassesjefen inn i
rollelista i etterkant, får steget behandler uten at skjemaet må røres.

Er feltet ubesvart, beholdes malen uendret i `Roller` (steget får ingen
behandler, og `behandling.rolle.ekspandert` logger det som uløst).

## Mottaker hentet fra et svar (`"{2-01}"` i `Personer`)

En personoppføring kan være en ren feltreferanse i stedet for en adresse:

```json
{
  "Steg": 1,
  "Personer": ["{2-01}", "arkiv@fhs.no"]
}
```

Adressen hentes fra innsenderens svar i feltet. Gjelder tre steder —
behandlingssteg (`steg.Personer`), `Ferdigvarsling.Mottakere.Personer` og
`Innsenderkvittering.Kopi.Personer`. Logikken ligger i
`api/src/lib/feltperson.js`.

Fem regler, og fire av dem er valgt for å unngå en stille feil:

**Bare felter av typen `E-post` er gyldige.** Den typen har syntakssjekk ved
utfylling, så verdien er kontrollert før den når oss — ingen annen felttype gir
den garantien. Et `Tekst`-felt som *tilfeldigvis* inneholder en adresse avvises
også: regelen skal kunne leses av felttypen alene, ikke av hva noen kan ha
skrevet. Lista står i `GYLDIGE_FELTTYPER`, og både skjemaeditorens velger og
diagnosen leser den derfra.

Konsekvens verdt å kjenne: `E-post` er ikke en flervalgstype, så **én referanse
gir én mottaker**. Skal flere nås, er roller verktøyet.

**Hele oppføringen må være referansen.** `"{2-01}"` er lov, `"sjef-{2-01}@x.no"`
er det ikke — den siste går uendret videre som en vanlig (ubrukelig) adresse. En
rollestreng har referansen som ett ledd av omfanget; en e-postadresse er én
verdi. Innfletting ville latt innsenderen selv sette sammen adressen
saksdokumentene går til.

**Verdier som ikke ser ut som e-post forkastes.** Peker referansen på feil felt,
blir «Ja» eller «MILM23-1» behandler. Da kan ingen behandle steget, og ingen får
vite hvorfor.

**En ubesvart referanse fjernes — malen blir ikke stående.** Her er regelen
*motsatt* av dynamisk rolle over, og det er med vilje. En rollestreng som blir
stående er inert: `hentInnehavere` finner ingenting. En personoppføring som blir
stående er verre:

- `sikreBehandler` hopper over steget fordi `Personer.length > 0`, så
  reserverollen slår ikke inn
- `beregnAlleKrav` legger `{2-01}` inn som et krav ingen kan dekke, og et «alle
  må avgjøre»-steg blir stående for alltid

For behandlingssteg ekspanderes referansen **ved innsending**, av samme grunn
som rolleomfanget: tilgangssjekken kjører før dekryptering. Malen lagres i
`PersonerMal`, så ompuss + ny innsending ekspanderer på nytt fra malen.
Ferdigvarsling og kvitteringskopi løses derimot opp **ved sending**
(`varsling.løsMottakere`) — de leser skjemaet mens det ennå er i klartekst.

Diagnosen ved lagring melder **rødt** i begge tilfellene som kan avgjøres der:
`person.feltref-mangler` når feltet ikke finnes, og `person.feltref-type` når
det finnes, men er av feil type. Ved innsending skilles fire grunner til at det
ikke ble noen mottaker — feltet finnes ikke, feil type, ubesvart, ugyldig verdi
— fordi rettelsen er ulik for hver.

## Innsenderen som behandler (`InnsenderBehandler`)

`"InnsenderBehandler": true` på et steg gjør den som sendte inn skjemaet til
behandler på steget, i tillegg til Personer, Roller og Team. I editoren er det
avkrysningen «Innsenderen» under *Behandlere*.

Adressen fryses inn i stegets `Personer` ved innsending
(`leggTilInnsenderSomBehandler` i `lib/feltperson.js`), etter
feltreferansene og før skip-logikken. Tilgang, beslutning, varsling og «alle
må avgjøre» leser `Personer` og trenger ikke kjenne flagget.

**Bare innloggede innsendere.** En ekstern (engangskode eller
utsendingslenke) har ingen innlogging, og legges ikke til. Hendelsesloggen får
`behandling.innsender-ikke-behandler` med grunnen. Diagnosen («Sjekk
oppsettet») advarer når skjematypen også tar imot eksterne, og melder feil
hvis innsenderen er stegets eneste behandler.

Eksempel, klage på et vedtak:

| Steg | Behandler | Avhengig av | Vilkår |
|---|---|---|---|
| 1. Vedtak | saksbehandler | — | — |
| 2. Klage? | `InnsenderBehandler` — valgene «Jeg klager» / «Jeg klager ikke» | 1 | — |
| 3. Klagebehandling | klageinstans | 2 | `behandling-2` = «Jeg klager» |

## Forventet behandlingstid (`Frist`)

Et steg kan ha en frist. Uten den skjer ingenting.

```json
"Frist": { "Dager": 21, "VedUtlop": "purre" }
"Frist": { "Dager": 21, "VedUtlop": "avgjor", "Valg": 2 }
```

| Felt | Betydning |
|---|---|
| `Dager` | Kalenderdager fra steget ble **aktivt**. Et helt tall over 0; ellers ingen frist |
| `VedUtlop` | `purre` (standard) eller `avgjor` |
| `Valg` | Ved `avgjor`: nummeret på beslutningsvalget steget avgjøres med. Kan ikke være en ompuss |

**Purre:** behandlerne får en påminnelse på e-post (og Teams, om steget har
det) når fristen er ute, og deretter én gang i uken til steget er avgjort.
Ingen ny Planner-oppgave.

**Avgjøre:** steget avgjøres med `Valg`, gjennom den samme beslutningen som en
behandler treffer — neste steg, vilkår, varsling og avslutning blir de samme.
`BehandletAv` er `system`, kommentaren sier at fristen gikk ut, og
hendelsesloggen får `skjema.beslutning.frist`. Også i «alle må avgjøre»-modus:
de som ikke svarte, er grunnen til at fristen kom. Er `Valg` ugyldig eller en
ompuss, purres det i stedet, og «Sjekk oppsettet» melder det.

**Feltene på saken.** `Frist` følger steget inn i saken ved innsending, som
resten av steget. To felt føres underveis:

| Felt | Settes |
|---|---|
| `AktivFra` | Når steget blir aktivt — ved innsending og ved beslutningen som frigjør det, eller av fristjobben når et `VenterTil`-steg åpner seg av datoen. Ompuss sletter det; ny innsending setter det på nytt |
| `SistPurret` | Ved hver purring. Ompuss sletter det |

Saker sendt inn før fristen fantes, har ikke `AktivFra` og får ingen frist.

Reglene står i `lib/behandling.js` (`fristFor`, `stempleAktiveSteg`,
`fristTiltak`). Jobben er `lib/behandlingsfrist-jobb.js`, kl. 06:15 UTC daglig,
med «Kjør nå» i Jobber-fanen. Den kjører bare der plattformen har timere (dev
og v3-prod) — v2 og pilot har ingen cron for den.

## Steg som venter (`VenterTil`)

Lagt til 14.12.2026. Et steg kan ha to vilkår, i samme DNF-form og med samme
motor (`lib/vilkar.js`) som valideringen:

| Felt | Usant betyr |
|---|---|
| `Vilkår` | Steget hoppes over for godt (`Beslutning: 5`, `BehandletAv: system`). Vurderes ved innsending og etter hver beslutning |
| `VenterTil` | Steget **venter** — det er hverken aktivt eller hoppet over. Blir aktivt når vilkåret blir sant |

`VenterTil` er laget for datoer: `{ Felt: "<startdato>", Operator: "<=",
Verdi: { Felt: "@idag", PlussDager: 14 } }` er «kan utføres fra 14 dager før
startdato». «I dag» er norsk dato (`idagOslo` i `lib/behandling.js`).

**Varslingen.** Et `VenterTil`-steg varsles nøyaktig når det får `AktivFra`:

- er vilkåret sant ved innsending eller når en beslutning frigjør steget,
  skjer det der, som for alle andre steg
- åpner steget seg av datoen, er det ingen beslutning som ser det.
  Fristjobben (`lib/behandlingsfrist-jobb.js`, 06:15 UTC) finner aktive
  `VenterTil`-steg uten `AktivFra` (`aapnetUtenVarsel`), varsler dem (e-post/Teams,
  eller flyten for et `Flyt_url`-steg) og setter `AktivFra` på en fersk kopi
- avgjøres et annet steg før jobben har kjørt, regnes det åpnede steget ikke
  som «aktivt fra før» (`aktiveOgVarslet`), og varsles av beslutningen

Et varsel som feiler, gir ingen `AktivFra`, og prøves igjen neste morgen. Et
åpnet steg som mangler leder og ikke har andre behandlere, varsles ikke og
rapporteres som feil i jobbens status.

## Steg som sender ut et skjema (`Utsending`)

Lagt til 15.12.2026. Et steg med `Utsending` (et objekt) sender ut et skjema
til mottakerne i saken når steget blir aktivt, og avgjøres av systemet
(`BehandletAv: system`) med sitt første valg som ikke er et ompuss-valg.
Bakgrunn og regler: `docs/FASE-MASSEUTSENDING.md`.

```jsonc
"Utsending": {
  "Målskjematype_id": "71",                 // skjematypen som sendes ut
  "Mottakerfelt": "<Id>",                   // flervalgsfelt i saken
  "Datoer": { "utsendingsdato": "<Id>", "purredato": "<Id>", "avslutningsdato": "<Id>" },
  "Prefilled": { "1-02": { "fraFelt": "<Id>" }, "1-01": { "tekst": "Evaluering av {<Id>}" } },
  "Purretekst": ""
}
```

| Felt | Peker på | Form |
|---|---|---|
| `Mottakerfelt`, `Datoer.*`, `fraFelt`, `{…}` | Saken (bestillingen) | Feltets `Id` fra editoren, eller posisjon `S-FF` |
| Nøklene i `Prefilled` | Skjemaet som sendes ut | Alltid posisjon `S-FF` — mottakersiden leser bare den |

Steget har ingen behandlere, frist, varsling, `VenterTil` eller `Flyt_url`;
editoren fjerner dem, og diagnosen melder dem. Batch-id-en er
`steg-<skjematype>-<sak>-<steg>`, så en ny kjøring overskriver radene.

**`Behandling` i en sak eies av serveren** fra samme dato: den arves fra
skjematypen ved første lagring og endres bare av beslutningsruta.
`lagreSkjema` ser bort fra klientens kopi.

## Behandlere i oppsummeringen (`_behandlere`)

`GET /api/skjemaer/{type}/{id}` beriker svaret med ett oppslag per steg:

```json
"_behandlere": {
  "1": { "kandidater": [], "behandletAv": [{ "epost": "ola@x.no", "navn": "Ola Nordmann" }] },
  "2": { "kandidater": [{ "epost": "kari@x.no", "navn": "Hansen, Kari" }], "behandletAv": [] }
}
```

Bygget av `varsling.behandlereForVisning`, som kaller
`samleBehandlerMottakere` — **samme funksjon som avgjør hvem som får e-post**.
Det er med vilje: står det et navn i oppsummeringen som ikke fikk varselet, er
en av de to gal, og da skal de gå i stykker sammen.

Fram til 23.09.2026 leste `visning.html` `steg.Personer` direkte. Et steg med
rollebasert behandler sto derfor tomt, selv om varslingen gikk til rett person.

Bare ett av feltene fylles per steg, fordi de svarer på ulike spørsmål:

| Steget er | Felt | Spørsmålet |
|---|---|---|
| uavgjort (`Beslutning = 0`) | `kandidater` | hvem *kan* behandle det |
| avgjort | `behandletAv` | hvem *gjorde* det |
| hoppet over (`Beslutning = 5`) | ingen | — |

At avgjorte steg slipper rolleoppslag er en bonus, ikke grunnen.

`BehandletAv = "alle-behandlere"` er en markør for et steg avgjort av flere,
ikke en adresse. Den løses opp til de faktiske aktørene fra `Beslutninger`.
`"ekstern-flyt"` sendes videre som den er — den er ingen person, og slås
derfor ikke opp i Brukernavn.

`navn` kommer fra rollelista når mottakeren er rolle- eller team-basert, ellers
fra `Brukernavn`-tabellen. Den fylles ved innlogging, så en behandler som aldri
har logget inn har tomt navn — og da viser grensesnittet adressen alene
(`frontend/js/behandler-visning.js`).

## Skjema_status og ordene for den

Statusene som faktisk settes (`api/src/functions/skjemaer.js`):

| Kode | Når | Tekst |
|---|---|---|
| 1 | lagring uten innsending | **Mellomlagret** |
| 2 | innsending | **Innsendt** |
| 3 | ompuss — sendt tilbake til innsender | **Til revidering** |
| 5 | alle steg ferdige, eller ingen steg definert | **Avsluttet** |

`0` betyr «ingen status lagret» og oppstår i praksis ikke. **`4` settes aldri**
— den sto som etikett «Under behandling» i `register.html` uten at noe brukte
den.

Et avsluttet skjema heter **Avsluttet uansett utfall**. Innvilget og avslått er
beslutninger på steg, ikke statuser på skjemaet.

### «Under behandling» har ingen status

Et skjema som er avgjort på steg 1 og venter på steg 2 står fortsatt på **2**,
akkurat som et ingen har rørt. Forskjellen utledes: *minst ett steg har
`Beslutning` som verken er 0 (uavgjort) eller 5 (hoppet over)*.

Et hoppet steg teller ikke — det er ikke arbeid noen har gjort.

Regelen finnes to steder, fordi frontend ikke kan `require` bakenden:

- `behandling.noenStegErBehandlet(skjema)` — serveren
- `frontend/js/skjemastatus.js` — de sidene som har hele skjemaet

`frontend/test/skjemastatus.test.js` kjører begge mot de samme tilfellene og
krever likt svar.

Registerlista (`/api/skjema-liste/{type}`) er kompakt og bærer ikke
`Behandling`. Serveren regner derfor ut svaret der og sender det som
`UnderBehandling`. `statusTekst` foretrekker `Behandling` når den finnes, og
faller tilbake på flagget.

`statusTekstFraKode(kode)` finnes for rapportkolonner, som bare har tallet. Den
svarer **Innsendt** på 2 — det ærlige svaret når man ikke vet mer.

> Bakenden har fortsatt egne kart i `rapport-motor.js` og `datauttrekk.js`.
> `datauttrekk` er eksportformatet Power BI-rapportene leser, så en endring av
> tekstene der endrer innholdet i rapporter noen alt har bygget. Står urørt til
> noen bestemmer det.

## Varsle innsender per beslutningsvalg (`VarsleInnsender`)

Et beslutningsvalg kan slå av meldingen til innsenderen:

```json
{ "Nummer": 1, "Tekst": "Anbefalt", "VarsleInnsender": false }
```

Standard er å varsle, og **`true` lagres som fravær av feltet** — en skjematype
der bryteren aldri er rørt og en der den er slått av og på igjen skal se like
ut.

Brukt for skjemaer med flere steg der innsenderen ikke skal høre fra oss ved
hver delbeslutning, bare ved den endelige. Den andre halvdelen av det oppsettet
er `Ferdigvarsling`, som går når alle steg er ferdige — den berøres ikke av
denne bryteren, og heller ikke varslingen til neste steg.

**Ompuss varsler alltid.** `behandling.skalVarsleInnsender` overstyrer
bryteren, og editoren låser avkryssingsboksen. Et skjema som sendes tilbake for
retting uten at noen får beskjed blir liggende: innsenderen vet ikke at ballen
er hos hen, og behandleren venter på et svar som aldri kommer.

## «Alle må avgjøre» (`Beslutning_alle`)

Med `Beslutning_alle: true` avgir hver behandler sin egen beslutning, lagret i
`Beslutninger[]`:

```json
{ "Steg": 1, "Beslutning_alle": true,
  "Beslutninger": [{ "Aktor": "a@x.no", "Beslutning": 1, "Dato": "…", "Kommentar": "…" }],
  "BeslutningKrav": [{ "type": "person", "navn": "a@x.no", "dekket": true }] }
```

Kravene er én per person, én per rollestreng og én per team. En rolle er
dekket når én av innehaverne har svart (`beregnAlleKrav` i
`lib/behandling.js`).

Reglene fra 18.11.2026 (`functions/skjemaer.js`):

- **Steget godkjennes når alle har svart.** `Beslutning` blir det siste
  svaret, `BehandletAv` blir `"alle-behandlere"`.
- **Et avslag avgjør med en gang.** Er valget negativt etter `typeFor` i
  `lib/behandling-utfall.js` — erklært `Handling: "avvisning"`, eller en tekst
  som «Avslått» eller «Ikke anbefalt» — settes `Beslutning` til avslaget og
  `BehandletAv` til den som avslo, uten å vente på resten. Det er samme regel
  som gjør utfallet rødt.
- **Ompuss nullstiller svarene.** `Beslutninger` og `BeslutningKrav` slettes,
  og svarene flyttes til `TidligereBeslutninger` med tidspunktet de ble
  nullstilt (`Nullstilt`). Etter retting må alle svare på nytt. Flere runder
  legges etter hverandre.

Før 18.11.2026 ble steget stående til alle hadde svart, også ved avslag, og
ompuss lot svarene stå.

`TidligereBeslutninger` vises i saksvisningen (`visning.html`), på
behandlingssiden (`evaluering.html`) og i PDF-en, som «Før retting — sendt
tilbake …», én runde per nullstilling med svar og kommentar. Rundene bygges av
`tidligereRunder(steg)` i `behandling-utfall.js` (begge tvillingene). PDF-en
tar også med et steg som venter på ny behandling, når det har slike svar.

## Visningstekst for valglister (`SvarTekst` / `svt`)

Valglister lagrer **verdien**, ikke teksten: en klasse blir FS-nøkkelen
`"FHSBA|22H|A"`, en person blir UPN, en rolle blir `"Klassesjef(...)"`. Ved
innsending lagres derfor også teksten som sto i nedtrekket:

```json
{ "Nummer": 1, "Type": "Flervalg-dropdown",
  "Svar": ["FHSBA|22H|A"],
  "SvarTekst": ["KS Kull Rønneberg 22-25"] }
```

Kompakt format bruker `svt` ved siden av `sva`. Feltet skrives bare når teksten
skiller seg fra verdien (`svarTekstFor()` i `frontend/js/felt-render.js`), så
fritekstfelt får det aldri.

`SvarTekst` er svarinnhold og krypteres på lik linje med `Svar` — den kan
inneholde navn.

Teksten lagres fordi valglista er ferskvare: FS-data oppdateres, roller endres,
og filtrerte lister (`Studenter{Klasse}`) kan ikke gjenskapes uten svarene de
var filtrert på. Arkivet skal vise det innsenderen faktisk valgte.

Visning bruker teksten når den finnes, ellers slås verdien opp i feltets
`Valg`-liste, ellers vises råverdien. Det gjelder behandlingssiden, visning,
register, PDF og datauttrekk. Rapportmotoren filtrerer fortsatt på **verdien** —
filtre skal matche det som er lagret, ikke visningsteksten.

## Delskjema (`Type: "Delskjema"`)

Et felt som gjentar et sett felt, én linje per deltaker. Definisjonen på
feltet i hovedskjemaet har en **frossen kopi** av delskjemaets felt, tatt i
editoren:

```json
{ "Type": "Delskjema", "Min_linjer": 1, "Maks_linjer": 10,
  "Delskjema": { "Skjematype_id": "42", "Navn": "deltaker",
                 "Hentet": "2026-12-21T10:00:00Z",
                 "Felter": [ { "Id": "…", "Type": "Tekst", "Nokkel": "1", … } ] } }
```

Svaret er én tekst per linje, som JSON nøklet på `Nokkel`. Verdiene har
samme form som feltets svar ellers (alltid en liste), og tomme felt
utelates:

```json
{ "Svar": ["{\"1\":[\"Ola\"],\"2\":[\"2001-03-04\"]}", "{\"1\":[\"Kari\"]}"],
  "SvarTekst": ["1. Navn: Ola; Fødselsdato: 04.03.2001", "2. Navn: Kari"] }
```

- `SvarTekst` har én lesbar tekst per linje. Den er det PDF, register og
  Power BI viser, uten egen kode for delskjema.
- Felt med valgliste har også teksten som ble valgt, under `_t` i linja:
  `{"2":["DZ"],"3":["3"],"_t":{"2":["Algerie"]}}`. Samme regel som
  `SvarTekst` for skjemaets egne felt (`svarTekstFor`), og av samme grunn:
  lista er ferskvare. Linjer lagret før 21.12.2026 har ingen `_t`, og viser
  verdien.
- Datauttrekket leser linjene med `lib/delskjema.js`, en tvilling av
  `frontend/js/delskjema.js` (testen `delskjema-uttrekk` kjører begge).
  `trekkUtSvar(skjema, def, { linjer: true })` gir en liste med ett objekt
  per linje; JSON gir den som den er, Excel én rad per linje
  (`flatUtLinjer`, hovedskjemaet gjentatt), CSV én rad per linje. Uten
  valget — Power BI — er det én tekst som før.
- `Nokkel` beholdes på feltets `Id` når kopien hentes på nytt, og en fjernet
  nøkkel brukes ikke om igjen. Gamle linjer peker derfor alltid på riktig
  felt, eller på ingenting.
- En tekst som ikke er en linje (kryptert, eller fra før feltet var et
  delskjema), vises som den er og skrives tilbake urørt ved ompuss.
- Skjematypen som er delskjemaet, har `Er_delskjema: true`. `lagreSkjema`
  avviser skjema av den typen (400), og kortet i oversikten har
  `KanFylle: false` og `ErDelskjema: true`.
- Felt med `FasteData` i kopien får valgene fylt av serveren når skjemaet
  hentes, med samme regel som skjemaets egne felt (`fyllDelskjemaer` i
  `lib/faste-data.js`). Feltene kjøres som en egen seksjon med `Nokkel` som
  feltnummer, og uten svar: et filter som viser til et annet felt, løses
  aldri i en linje, og editoren slipper ikke slike felt inn.
- Serveren tolker ikke linjene. Reglene står i `frontend/js/delskjema.js`;
  kontrollen og visningen i `frontend/js/felt-render.js`.
