# Forslag: en masterdatakatalog

**Status: til diskusjon, 17.12.2026.** Ingenting er besluttet. En
demonstrator er bygget (Administrasjon → Oppslagslister → *Åpne
demonstratoren*, `/masterdata-demo.html`). Den leser de ekte dataene i
miljøet, men ingen skjema bruker den, og ingen eksisterende kode er endret.

Notatet bygger på `FORSLAG-MASTERDATA.md`, steg E (kontrakten og `finn`) og
steg F (punktnotasjonen). Det foreslår at kontrakten blir **data i en
katalog** og ikke kode per kilde. I tillegg foreslås **ett uttrykksspråk**
for filtre, oppslag og visning.

## Hvorfor nå

Behovet for masterdata vokser. Økonomi vil ha kontoplan og budsjettposter,
innkjøp vil ha leverandører og varenumre, og flere enheter i Forsvaret tar
løsningen i bruk. Hver ny datakilde koster i dag det samme:

| Sted | Hva må gjøres for en ny kilde |
|---|---|
| `hentDropdownVerdier` i `lib/oppslag.js` | Ny `case`, og en egen funksjon som tolker filtrene |
| Filterkodene | Egne navn per kilde: `Larer`, `EmneLarere`, `SammeAvdeling`, `Enhet`, `Under` … |
| `DATAKILDER` i `editor.html` | Ny oppføring, og paritetstesten holder den lik |
| `KREVER_INNLOGGING` i `lib/faste-data.js` | Tilgang, hvis kilden har persondata |
| Visningsteksten | Hardkodet per kilde (`_emneValg`, `_personVisning`) |

Det er fjorten kilder i dag. Med økonomi og innkjøp blir det mange flere, og
hver av dem får sin egen dialekt. Filtrene har også en kjent begrensning: en
OG-gruppe slås opp én betingelse om gangen. Derfor gir to filtre på samme
kilde et tomt snitt (`FORSLAG-MASTERDATA.md`, «Hva det koster»).

## Idéen, og hva som er lagt til

Utgangspunktet er en katalog med én oppføring per type: navn, kilde, tilgang,
felt (med format, indeksert og personopplysning) og en standardvisning.
Dataene er denormaliserte, så felt kan nås med punktum: `person.Ansattnummer`.

Idéen er god, og den holder i demonstratoren. Dette ble lagt til underveis,
fordi det trengtes for at filtrene og koblingene skulle virke:

| Tillegg | Hvorfor | Eksempel |
|---|---|---|
| **`nokkel`** | Hvilket felt som lagres i svaret. Uten den kan ikke `{1-01}.Felt` slå opp posten | `EmneId` = `26H\|BAING100-1`, som nedtrekket lagrer i dag |
| **`navn` og `visningsnavn`** | Det tekniske navnet står i uttrykk og kan ikke endres. Visningsnavnet kan endres | `person` / «Ansatt» |
| **`refererer`** | Et felt peker på en annen type. Da kan en sti gå videre | `person.AvdelingObjid` → `enhet`, så `AvdelingObjid.Navn` |
| **`liste`** | Flerverdifelt | `emne.Laerere`, `enhet.OverordnedeOrgLedd` |
| **`klasse`** i stedet for `personopplysning: true/false` | Samme klasser som datakatalogen i FHSMasterdata: `ID`, `PERSON`, `ORG`, `ÅPEN`. Tilgangen gis per klasse | Innloggede ser `ID` (navn, e-post), ikke `PERSON` (avdeling, leder) |
| **`tilgang` per seer** | Åpent skjema og innlogget skjema får se ulike felt (se under) | `person`: anonym ingenting, innlogget `ID` |
| **`visning`**: `nedtrekk` eller `sok` | En kontoplan på 40 poster og et vareregister på 100 000 kan ikke vises likt | `land`: nedtrekk, `person`: søk |
| **`sortering`** | Rekkefølgen i nedtrekket. Den sorterer med samme sammenligning som filtrene | `Termin`, `Emnekode` |
| **`eier`** | Hvem man spør når dataene er feil | «Studieadministrasjonen» |

Følgende er ikke bygget, men trengs før økonomi og innkjøp kommer inn:

* **`gyldighet` (fra/til).** Kontoplan og budsjettposter har år. Et skjema
  sendt i 2026 skal vise 2026-kontoen også i 2028.
* **`maksAlder`.** Hvor gammel kopien kan bli før det varsles.
  Importstatusen i FHSMasterdata har tallene allerede.
* **`indeksert` som søk på serveren.** Det kreves for typer som er for store
  til å lese inn i minnet (se «Store typer» under).

## Ett uttrykksspråk

Det samme språket brukes til filtre i nedtrekk, oppslag i forhåndsutfylling og
(senere) rolleomfang og vilkår.

```
Emnekode = "BAING100" og Termin >= "26H"
Laerere = $bruker
Emner = {1-01}
AvdelingObjid = $bruker.AvdelingObjid
AvdelingObjid.OverordnedeOrgLedd.Navn inneholder "Krigsskolen"
ikke (Kode = "NO" eller Kode = "SE")
```

| Skrives | Betyr |
|---|---|
| `Felt`, `type.Felt` | Felt på posten som prøves. Typenavnet foran er lov, men ikke nødvendig |
| `Felt.Felt` | Følg en kobling (`refererer`) til en annen type, så mange ledd som trengs |
| `$bruker`, `$bruker.Felt` | Den innloggede. Alene betyr den e-posten. Med felt brukes personposten |
| `{1-01}`, `{1-01}.Felt` | Verdien i skjemafeltet. Med felt slås posten opp på nøkkelen |
| `= != < <= > >= inneholder starter` | Store og små bokstaver skilles ikke. Tall sammenlignes som tall, og terminer som terminer (26V kommer før 26H) |
| `og`, `eller`, `ikke`, `( )` | `og` binder sterkere enn `eller` |

**Lister:** når en side er en liste, holder det at ett element passer.
`Laerere = $bruker` er sann når brukeren er én av lærerne. Det dekker
`Larer`, `Hovedlarer`, `Student`, `EmneLarere` og `EmneStudenter` i dag,
med samme regel.

**Tomt skjemafelt:** gir usann for alt unntatt `!=`. Det er det samme som i
dag («tomt = ikke oppfylt»), men se åpent spørsmål 4.

**Maler** (standardvisning): `{Emnekode}-{Versjonskode} {EmneNavn} ({Termin})`.
I en mal er `{…}` en sti på posten. Stier kan følge koblinger
(`{AvdelingObjid.Navn}`), og lister skrives med komma. Tomme parenteser
ryddes bort. Formateringen PR #282 gjorde for hånd («BAING100-1 (26
høst)»), blir med det en mal i katalogen.

**Feil er synlige.** Et ukjent felt, en sti som går forbi et felt uten kobling,
eller `{1-01}.Felt` på et felt uten type gir en feilmelding med tegnposisjon.
Uttrykket kan sjekkes mot katalogen før det kjøres, så editoren kan avvise det
ved lagring. I dag blir det en tom nedtrekksliste.

### Dagens filtre i det nye språket

| I dag (FasteData) | Med katalogen |
|---|---|
| `Emner`, `Larer` = `$upn` | `emne`: `Laerere = $bruker` |
| `Emner`, `Hovedlarer` = `$upn` | `emne`: `Hovedlaerere = $bruker` |
| `Emner`, `Student` = `$upn` | `emne`: `EmneId = $bruker.Emner`. Krever at `$bruker` også kan være en student (spørsmål 3) |
| `Emner`, `Termin` = `26H` | `emne`: `Termin = "26H"` |
| `Emner`, `Termin` = 26H **og** `Campus` = KS | `emne`: `Termin = "26H" og CampusKode = "KS"`. Gir tomt snitt i dag |
| `Studenter`, `Emne` = `{1-01}` | `student`: `Emner = {1-01}` |
| `Personer`, `EmneLarere` = `{1-01}` | `person`: `Epost = {1-01}.Laerere` |
| `Ansatte`, `SammeAvdeling` = `$upn` | `person`: `AvdelingObjid = $bruker.AvdelingObjid` |
| `Ansatte`, `Avdeling` = objid | `person`: `AvdelingObjid = "12345"` |
| `Ansatte`, `Enhet` = objid (enheten og alt under) | `person`: `AvdelingObjid = "X" eller AvdelingObjid.OverordnedeOrgLedd = "X"` |
| `Enheter`, `Under` = objid | `enhet`: `Objid = "X" eller OverordnedeOrgLedd = "X"` |
| Utsending: `{ "emnenavn": "{ref}" }` | `{1-01}.EmneNavn` |
| Utsending: `{ "emnebeskrivelse": "{ref}" }` | `{1-01}.Laeringsutbytte` |
| Finnes ikke | `person`: `LinjeLederEpost = $bruker.LinjeLederEpost og Epost != $bruker` |
| Finnes ikke | `emne`: `Laerere.AvdelingObjid = $bruker.AvdelingObjid` |

Alle disse ligger som eksempler i demonstratoren, med dagens notasjon ved
siden av.

## Tilgang i to nivåer

Hvem som får **se** hva, styres per type og klasse:

| Type | Åpent skjema (anonym) | Innlogget |
|---|---|---|
| `emne` | `ÅPEN` (uten lærerne) | `ÅPEN`, `ID` |
| `person` | ingenting | `ID`: navn og e-post, som besluttet 04.12.2026 |
| `enhet` | `ORG` | `ORG` |
| `student` | ingenting | `ID` |
| `land` | `ÅPEN` | `ÅPEN` |

**Filteret ser hele posten**, også feltene seeren ikke får se.
`AvdelingObjid = $bruker.AvdelingObjid` virker for en innlogget, selv om
avdelingen ikke vises. Det er filteret som skal kunne ta valget, og det er
skrevet av den som lager skjemaet, ikke av den som fyller det ut. Det som
**vises**, går gjennom tilgangen, også når en mal følger en kobling til en
annen type. Demonstratoren lar admin bytte mellom «admin», «innlogget» og
«åpent skjema» for å se forskjellen.

En konsekvens å være klar over: et filter kan avsløre noe indirekte. En liste
over «ansatte i avdeling X» forteller hvem som er i avdeling X, selv om
avdelingen ikke vises. Det er det samme som filteret `Avdeling` gjør i dag. Det
er greit så lenge skjemaskaperne er betrodde, men det bør stå i
skjemaeierens ansvar.

Med flere enheter kommer et **tredje nivå**: hvem som får **bruke** typen i
et skjema. Kontoplanen til én enhet skal ikke dukke opp i en annen enhets
editor. Brukerens eksempel hadde `"tilgang": "FHS"` for dette. Forslaget er
å holde det atskilt fra visningstilgangen: `bruk: ["FHS"]` (organisasjoner
eller roller som ser typen i editoren) og `tilgang` som over. Se åpent
spørsmål 5.

## Hvor katalogen bor

I demonstratoren står katalogen i Skjema (`lib/masterdata-katalog.js`). Det er
bevisst midlertidig. Forslaget er **to lag**:

1. **Kildekatalogen i FHSMasterdata.** Den har typene, feltene, formatene,
   nøklene, koblingene, klassene, eieren og oppdateringen.
   `api/src/lib/datakatalog.js` der klassifiserer allerede hver kolonne med
   de samme klassene, og `docs/DATAKATALOG.md` genereres fra den. Den
   utvides med `nokkel` og `refererer`, og publiseres som data (en tabell
   eller en JSON-blob) ved siden av dataene.
2. **Bruksprofilen i Skjema.** Den sier hvilke typer og felt Skjema leser
   (`SKJEMA_LESER` i `skjema-kontrakt.js` i dag), og har tilgangen per
   seer, standardvisningen, sorteringen og `visning`.

Da er feltnavnene ett sted. Testene i demonstratoren krever allerede at
`person` og `enhet` bare har kolonner Skjema faktisk kopierer
(`KOLONNER` i `hr-fra-masterdata.js`). `emne` har kolonnenavnene fra
`Emner` i FHSMasterdata (`KOLONNER` i `fs-fra-masterdata.js`), med to
unntak: lærerlistene, som Skjema samler fra `Laerere`.

Brukerens eksempel hadde `PersonId` og `Ansattnummer` på `person`. **Ingen av
dem finnes i Skjema.** Kontrakten gir ikke Skjema `PersonId`, og testen i
FHSMasterdata krever det. Skjema kobler på e-post. Trengs `Ansattnummer`
(økonomi og innkjøp kan trenge det), er det et vedtak om å utvide
kontrakten, og klassen er `ID`.

## Store typer

Demonstratoren leser hele typen inn i minnet (med lese-cachen som finnes) og
filtrerer i koden. Det holder for emner, ansatte (rundt 2300) og enheter
(rundt 190). Det holder ikke for leverandører og varenumre.

| Størrelse | Forslag |
|---|---|
| Opptil noen tusen | Som i demonstratoren: les alt, filtrer i minnet |
| Titusener | `visning: "sok"`: brukeren skriver minst to tegn, og serveren søker bare i `indeksert`-feltene og gir de første 50 |
| Hundretusener, eller fritekstsøk | Egen søkeindeks (Azure AI Search, eller en SQL-tabell). Det er et arkitekturvalg, ikke noe katalogen alene løser |

Table Storage søker effektivt bare på nøkler og prefiks av nøkler. Hvilke felt
som er `indeksert`, avgjør derfor hvordan typen lagres. Det bør bestemmes per
type når den legges inn, ikke etterpå.

## Hva demonstratoren viser, og ikke viser

**Viser:**

* Fem typer i katalogen (emne, person, enhet, student og land), lest fra de
  samme tabellene og med de samme lesefunksjonene som appen bruker i dag
* Filtre over flere ledd med koblinger, `$bruker`, simulerte skjemafelt og
  maler. Feilmeldinger kommer når et uttrykk ikke stemmer med katalogen
* Forskjellen på hva admin, en innlogget og et åpent skjema får se
* At hver av dagens spesialkoder kan skrives i det samme språket

**Viser ikke:**

* Editoren. Det mangler hjelp til å skrive uttrykk: autofullføring fra
  katalogen, og avvisning ved lagring
* Utfyllingssiden. Det skal ha en tvilling i `frontend/js/`, med en test som
  kjører begge og krever samme svar (regelen i CLAUDE.md)
* Frysing av oppslåtte verdier ved innsending (steg F)
* Store typer og søk på serveren
* Ytelse på ekte prod-volum. Demonstratoren skriver hvor lang tid hvert kall
  tok, så det kan måles i preview

Koden: `api/src/lib/masterdata-uttrykk.js` (parser, evaluator og maler),
`api/src/lib/masterdata-katalog.js` (katalog, lesere og `finn`),
`api/src/functions/masterdata-demo.js` (to admin-ruter) og
`frontend/masterdata-demo.html`. Testene står i `api/test/masterdata-*.test.js`.

## Veien videre, hvis dette landes

Hvert steg kan merges for seg, og ingen eksisterende skjematype endres. Det
erstatter steg E og F i `FORSLAG-MASTERDATA.md`, med samme mål.

| Steg | Hva |
|---|---|
| 1 | Katalogen avtales. Kildekatalogen bygges ut i FHSMasterdata, og bruksprofilen legges i Skjema |
| 2 | Ny datakilde **`Masterdata`** i FasteData: `{ Datakilde: "Masterdata", Type, Filter, Mal }`. Den løses av `finn`. Gamle FasteData virker som før |
| 3 | **Paritetsrapport:** dagens FasteData oversettes automatisk til det nye språket. Begge kjøres på hver skjematype i dev og preview, og svarene sammenlignes. Avvik vises i en rapport |
| 4 | Editoren: typevelger, uttrykksfelt med autofullføring og sjekk ved lagring. `DATAKILDER` hentes fra katalogen |
| 5 | Utfyllingssiden og forhåndsutfyllingen bruker `{ref}.Felt`. Tvillingen og testen kommer her. Verdiene fryses ved innsending |
| 6 | Skjematypene flyttes over når rapporten i steg 3 er ren. De gamle kodene fjernes når ingen definisjon bruker dem lenger |
| 7 | Første nye type (kontoplan?) legges inn som katalogoppføring, uten ny kode |

Steg 7 er prøven på om dette virket. En ny type skal være en oppføring i
katalogen og en import i FHSMasterdata, og ikke en ny `case` i Skjema.

## Åpne spørsmål

1. **Kildekatalogen i FHSMasterdata:** er det riktig sted, og hvem eier den?
2. **Feltnavn:** skal feltene hete det samme som kolonnene i FHSMasterdata
   (`EmneNavn`, `Versjonskode`), slik steg F foreslo og demonstratoren
   gjør, eller skal katalogen ha egne navn (`emnenavn`)? Egne navn gir en
   mappingtabell til, og det er nettopp den vi vil unngå.
3. **`$bruker` som student:** i dag er `$bruker` en ansatt. Skal den også
   kunne være en student (`$bruker.Emner`), og hva gjør vi med en som er
   begge?
4. **Tomt skjemafelt:** skal et filter med `{1-01}` gi **ingen** poster når
   1-01 er tomt (som i dag), eller **alle** (filteret gjelder ikke ennå)? Det
   beste er trolig at skjemaskaperen velger: `{1-01}` mot `{1-01}?`.
5. **Flere enheter:** hvem får bruke en type i editoren (`bruk`), og hvem
   forvalter katalogoppføringene for sin enhet? Er det rolleeiermodellen
   (`Rolleeier`) med typen som omfang?
6. **Koblinger i flere ledd:** steg F foreslo «ett nivå først».
   Demonstratoren viser at flere ledd ikke koster mer å bygge. Det er
   tilgangen som blir vanskeligere, når en sti går gjennom en type med
   strengere tilgang. Er det greit å tillate flere ledd fra start?
7. **Gyldighet og historikk:** skal katalogen ha historikk (kontoplanen for
   2026), eller holder det at verdien fryses i svaret ved innsending?
8. **Store typer:** hvilke typer vet vi blir store, og skal søkeindeksen være
   en del av første versjon?
