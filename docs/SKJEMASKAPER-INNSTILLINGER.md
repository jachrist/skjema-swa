# Innstillinger i skjemaeditoren

Oversikt over alt en skjemaskaper kan velge og sette i editoren
(`frontend/editor.html`), og hva hvert valg gjør. Skrevet 18.11.2026 som
grunnlag for brukerdokumentasjonen og brukerhistoriene.

Rekkefølgen følger editoren, panel for panel. Feltnavnet i skjemadefinisjonen
står i `kode` der det hjelper å finne igjen regelen; brukerdokumentasjonen
trenger dem ikke.

> **Dette er en kartlegging, ikke brukerdokumentasjon.** Den er lest ut av
> koden og sier hva som finnes. Brukerhistoriene skal si hvorfor noen vil
> bruke det.

---

## 0. Verktøylinja øverst

Verktøylinja følger med når du blar (fra 22.12.2026). Til høyre står **Vis
alle / Skjul alle** og **💾 Lagre** med tidspunktet for siste lagring;
**Ctrl+S** (⌘S på Mac) lagrer også. Resten ligger i **☰ Meny** til venstre,
som åpner en skuff. Har siste «Sjekk oppsettet» funn, viser menyknappen
antallet. Skuffen har også **Gå til**, som hopper til et panel.

| Verktøy | Gjør |
|---|---|
| 💾 Lagre | Lagrer skjematypen. Ulagrede endringer holdes som utkast i nettleseren, og tilbys gjenopprettet neste gang editoren åpnes |
| 👁 Vis skjema | Åpner skjemaet i ny fane med endringene som ikke er lagret ennå |
| 🧪 Test utfylling | Åpner den **lagrede** versjonen for utfylling |
| 🗺 Logikkart | Viser vilkårene som et tre i ny fane, med ulagrede endringer: felt som vises på vilkår om ett felt i samme seksjon henger under det feltet, andre vilkår står som merkelapp, og steg henger under steget de venter på. «Vis bare logikken» skjuler felt uten vilkår. Kan skrives ut eller lastes ned som HTML |
| 🩺 Sjekk oppsettet | Diagnose: roller uten medlemmer, oppsett som ikke brukes, referanser til felt som ikke finnes, frister uten gyldig valg osv. Tre grader: feil, advarsel, info |
| 📋 Dupliser | Ny skjematype med samme innhold, i fase Utvikling, med «(kopi)» bak navnet |
| 🤖 Importer med AI | (Bare admin) Last opp bilde eller PDF av et papirskjema, og få en definisjon foreslått |
| 🗑 Slett | Sletter skjematypen. Står nederst i menyen, og spør først |

Editoren advarer når en endring flytter feltnumre på en skjematype som alt har
innsendte skjemaer, og viser et banner når en feltreferanse i en melding peker
på et felt som ikke finnes lenger.

---

## 1. Grunnleggende

| Innstilling | Verdier | Virkning |
|---|---|---|
| **Skjemanavn** (`Skjema_navn`) | Fritekst | Navnet i portalen, i e-poster (`$skjemanavn`) og i registeret |
| **Fase** (`Fase`) | `Utvikling` · `Produksjon` | Utvikling: bare admin og eiere ser skjemaet. Produksjon: synlig for publikum |
| **Ikon** (`Logo_url`) | Velg fra logoene admin har lastet opp | Vises til venstre for tittelen på utfyllingssiden |
| **Skjemaforklaring** (`Skjemaforklaring`) | Tekst, format `Ren tekst` eller `Markdown` | Informasjon øverst på utfyllingssiden |
| **Innsenderkvittering** (`Innsenderkvittering`) | Av/på (standard på) · egen melding (emne og tekst) · **Kopi til**: personer og roller | E-post til innsender ved innsending. Kopimottakerne står i kopi-feltet, så det sendes én e-post. Rolleomfang kan hentes fra et felt, og et flervalgsfelt gir én rolle per valg. Har skjemaet ingen innsenderadresse, går kvitteringen til den første i kopilista |
| **Ferdigvarsling** (`Ferdigvarsling`) | Av/på (standard av) · egen melding · mottakere: personer og roller | E-post når siste behandlingssteg er avgjort, eller ved innsending når skjematypen ikke har behandlingssteg eller alle ble hoppet over. Feltreferanser i mottakerne slås opp mot svarene slik de står ved ferdigstillelse |
| **Kryptering** (`Krypteres`) | `Nei` · `Svar` (svarene, metadata i klartekst) · `Alt` (hele skjemaet) | Gjøres ved avslutning. Krever en nøkkel (Admin → Nøkler) |
| **Anonymiser innsender** (`Anonymiseres`) | Av/på | Innsenderens navn og e-post byttes med et pseudonym ved avslutning. Pseudonymet er det samme for samme person, så antall svar per person telles fortsatt riktig |

---

## 2. Tilgjengelighet

| Innstilling | Verdier | Virkning |
|---|---|---|
| **Perioder** (`Tilgjengelighetsperioder`) | Én eller flere `Fra`–`Til`-datoer | Utenfor periodene kan bare eiere se skjemaet. Ingen perioder = alltid tilgjengelig |
| **Maks antall svar per person** (`MaksSvarPerBruker`) | Heltall, `0` = ubegrenset | For avstemninger og valg: `1` gir én stemme per person. Gjelder alle, også eiere og admin. Mellomlagrede utkast teller ikke |
| **Maks antall innsendinger** (`MaksInnsendinger`) | Heltall, `0` = ubegrenset | For påmeldinger med et begrenset antall plasser. Når grensen er nådd, kan ingen flere sende inn; kortet viser «Fullt», ellers «N av M plasser igjen». Alle innsendte teller, også avsluttede og avslåtte — slett saken for å frigjøre en plass. Mellomlagrede utkast teller ikke |

---

## 3. Tilgang

Personer, roller og team velges med samme verktøy overalt:

| Del | Hva | Merknad |
|---|---|---|
| Personer | E-postadresser | Fritekst |
| Roller | `Rolle` eller `Rolle(Omfang)` | Fra rollelista. Uten omfang: alle innehavere av rollen uansett omfang |
| Team | Teamnavn | Fra Teams-cachen |

| Innstilling | Verdier | Virkning |
|---|---|---|
| **Publikum** (`Publikum`) | Personer, roller, team · **Åpen for alle innloggede** | Hvem som kan fylle ut. «Åpen for alle» overstyrer resten |
| **Eiere** (`Eiere`) | Personer, roller, team | Kan redigere skjematypen og se alle innsendte skjemaer i registeret |
| **Ekstern innsender** (`EksternTilgang`) | Av/på | Lar folk uten innlogging sende inn, via engangskode på e-post eller en tilsendt lenke. Gir en ekstern lenke som kan kopieres og deles. Kreves for masseutsending |

---

## 4. SharePoint-integrasjon

| Innstilling | Verdier | Virkning |
|---|---|---|
| **Listeadresse** (`SPListeadresse`) | Site-URL | Tom = av |
| **Listenavn** (`SPListenavn`) | Fritekst | Begge må være satt |
| **SP-kolonne per felt** (`SPListefelt`) | Kolonnenavn | Vises under hvert felt når lista er satt opp. Tom = feltet sendes ikke |
| **Metadata-kolonner** (`SPMetadata`) | Plassholder → kolonne: `$skjema_id`, `$skjemanavn`, `$innsender`, `$innsender_navn`, `$tidspunkt_innsendt` | Én verdi per rad ved innsending |
| **Legg ved opplastede filer** (`SPLagreVedlegg`) | Av/på | Vedleggene festes til SP-raden |

Innsenderens navn og e-post skrives alltid til `Innsender_Navn` og
`Innsender_Epost`.

---

## 5. Gevinstoppfølging

Bare visning for skjemaskaperen. Estimat og rapportering settes av admin
(Admin → Gevinstoppfølging).

---

## 6. Seksjoner

| Innstilling | Verdier | Virkning |
|---|---|---|
| **Overskrift** (`Seksjon_overskrift`) | Fritekst | Overskriften på utfyllingssiden |
| **Seksjon vises kun hvis** (`Vises`) | Vilkår (se 9) mot felt i **tidligere** seksjoner | Skjult seksjon tas ikke med ved innsending |
| Rekkefølge | Dra, piler, sett inn før/etter | Feltnumrene følger posisjonen |

---

## 7. Felt

### 7.1 Felles for alle felttyper

| Innstilling | Verdier | Virkning |
|---|---|---|
| **Spørsmål** (`Tekst`) | Tekst, format `Ren tekst` eller `Markdown` | Etiketten. Markdown gir en større editor |
| **Undertittel** (`Undertittel`) | Tekst, `Ren tekst` eller `Markdown` | Hjelpetekst under spørsmålet |
| **Obligatorisk** (`Obligatorisk`) | Av/på | Må fylles ut før innsending |
| **Obligatorisk hvis** (`ObligatoriskHvis`) | Vilkår mot felt **før** dette | Påkrevd bare når vilkåret holder |
| **Vises kun hvis** (`Vises`) | Vilkår mot felt **før** dette | Gjelder alle typer, også informasjonsfelt |
| **Validering** (`Validering`) | Én eller flere regler: «Gyldig hvis» + melding | Sjekkes ved innsending. Kan sammenligne med **alle** felt, også senere (f.eks. sluttdato etter startdato). Ikke på Informasjon og Opplasting |
| **Filtrerbar i register/datauttrekk** (`Filtrerbar`) | Av/på | Feltet kan brukes som filter |
| **Vis i registerlista og behandlelista** (`Listekolonne`) | Av/på | Feltet blir egen kolonne. Uten noen: «#123 — innsender». Verdien står også på raden i behandlelista på forsiden («#10 · verdien · dato»), fra 01.12.2026. |
| **SP-kolonne** (`SPListefelt`) | Se 4 | |
| Kopier, flytt, slett, sett inn | | Dra-og-slipp også mellom seksjoner |

### 7.2 Felttypene

| Type | Egne innstillinger | Hva utfylleren møter |
|---|---|---|
| **Informasjon** | Tekst, `Ren tekst` eller `Markdown` | Bare tekst, ingen inntasting |
| **Tekst** | **Flerlinje** av/på | Én linje eller tekstområde |
| **Tall** | **Min-verdi**, **Maks-verdi** | Tallfelt med grenser |
| **Valuta** | — | Beløp, formatert som kroner |
| **E-post** | — | Syntakssjekk. Eneste type som kan brukes som mottaker (se 8.2) |
| **Fodselsnummer** | — | Kontrollsiffer sjekkes |
| **Kontonummer** | — | Kontrollsiffer sjekkes |
| **Postnummer** | — | Søk i postnummerregisteret, poststed fylles ut |
| **Sted** | — | Stedsnavn og posisjon. «📍 Bruk min posisjon» henter koordinatene fra mobil/iPad (bare når brukeren trykker; nettleseren spør om lov), eller de skrives inn som «59.91273, 10.74609». Navneforslag fra Kartverket, MGRS og nøyaktighet vises, med lenke til Norgeskart. Lagres som navn, breddegrad, lengdegrad (WGS84), nøyaktighet og MGRS; datauttrekket gir egne kolonner for dem. Plassholdere og vilkår på feltet ser stedsnavnet |
| **Dato** | — | Datovelger |
| **Tidspunkt** | — | Klokkeslett |
| **Skala** | Alternativer med **nummer** og tekst | Rad med tall. Tekst vises der den er satt, typisk på endepunktene |
| **Flervalg-knapper** | Alternativer · **Maks antall valg** (1 = enkeltvalg) · **Merk alle / Fjern alle** · **datakilde** (se 7.3) | Knapper eller avkrysning |
| **Flervalg-dropdown** | Som over | Nedtrekk med søk |
| **Opplasting** | **Maks antall filer** · **Tillatte filtyper**: Office, PDF, Bilder (standard alle tre) | Filopplasting, maks 4 MB per fil |
| **Innsenderdata** | **Opplysning**: avdeling, enhet, tjenestested, en av lederne (HR) eller emnene studenten tar (FS). Kan ikke være obligatorisk | Verdien, låst, med «🔒 Hentet fra HR. Er noe feil, meld fra til HR …» (se 7.4) |
| **Delskjema** | **Delskjema** (en skjematype du eier, merket som delskjema) · **Navn på én linje** · **Minst** / **Høyst** linjer (høyst 50) · **Hent felt på nytt** | Tabell med én linje per deltaker e.l., fylt ut i en dialog (se 7.5) |

«Merk alle» opphever maksgrensen.

### 7.3 Hent alternativer fra en datakilde (`FasteData`)

For Skala, Flervalg-knapper og Flervalg-dropdown. En datakilde med filtre i
OG/ELLER-grupper. Filterverdien kan være **fast verdi** eller **et annet
felt** over dette — velg det i nedtrekket foran verdien. Lista hentes da på
nytt hver gang det feltet endres.

Eksempel: felt 1 er en nedtrekksliste fra **Emner**; felt 2 henter
**Studenter** med filteret **Emne** = *et annet felt* → felt 1. Felt 2 viser
da studentene på emnet som er valgt i felt 1. Det samme virker for
**Personer** med **EmneStudenter**, **EmneLarere** og **EmneHovedlarere**.
Har felt 1 flere valg, brukes det første.

**Den som fyller ut.** Filtrene **Student**, **Larer** og **Hovedlarer** på
**Emner** tar en person, og verdien er da som standard *den som fyller ut*:
emnene den innloggede tar, er lærer eller hovedlærer på (lærer teller begge
rollene). Kombiner med **Termin** i samme OG-gruppe for én termin. Uten
innlogget bruker (åpne skjemaer, utsending) fylles ikke lista. En
e-postadresse som fast verdi gir den personens emner.

Et emne fra **Emner** lagres med terminen foran («27V|MILM2301-1»), så det
samme emnet i to terminer er to ulike valg, og studentfilteret henter bare
den valgte terminen. Svar lagret før 03.12.2026 har bare «MILM2301-1»; de
henter studentene i alle aktive terminer, som før.

| Datakilde | Gir | Filtre |
|---|---|---|
| Skjematyper | Skjematypene | Fase |
| Roller | Rolle–omfang-par (velge en rolle, ikke en person) | Rolle, Omfang |
| Team | Teamnavn | — |
| Personer | Personer (navn for dem med rolle, ellers e-post) | Team, Rolle, EmneLarere, EmneHovedlarere, EmneStudenter |
| Ansatte | Ansatte fra HR: navn og e-post. **Bare for innloggede** — i et åpent skjema eller via utsendingslenke er lista tom | Avdeling, Enhet (med alt under), SammeAvdeling |
| Enheter | Organisasjonsenheter fra HR; verdien er enhetens Objid | Under |
| Land | Alle land med norske navn, fra SSB. Svaret lagrer **landnavnet**. Åpen for alle, også i åpne skjemaer | — |
| Emner | Emner fra FS | Termin, Campus, Student, Larer, Hovedlarer |
| Studenter | Studenter fra FS | Emne, Klasse, Kull, Studieprogram |
| Klasser | Aktive klasser fra FS | — |
| Kull | Aktive kull fra FS | — |
| Studieprogrammer | Studieprogrammer | — |
| Skjemasvar | Verdier fra avsluttede og godkjente skjemaer, i oppslagslister admin har satt opp | Liste (påkrevd) |

En oppslagsliste kan ha en **visning i nedtrekket** (Markdown), satt opp av
admin under Administrasjon → Oppslagslister: `**{Datapunkt}** - PO: {Personopplysning}`.
Plassholderne er merkelappene i lista. Formateringen vises bare i nedtrekket.
Det som lagres i skjemaet, og står i rapport, PDF og uttrekk, er den rene
teksten. Uten visning (standard) ser nedtrekket ut som før.

Verdien som lagres er nøkkelen (UPN, FS-nøkkel, rollestreng). Teksten som sto
i nedtrekket lagres ved siden av, så arkivet viser det innsenderen valgte selv
om kilden endres.

### 7.4 Opplysninger om den som fyller ut (`Innsenderdata`)

Felttypen viser hva masterdata vet om innsenderen: avdeling, enhet,
tjenestested og ledere fra HR, eller emnene en student tar fra FS. Verdien
står i skjemaet som et vanlig svar, så den kan brukes i rapporter,
datauttrekk, SharePoint-lista, plassholdere, vilkår og visningen for
behandlerne. Den fungerer også som kvalitetssikring av masterdata: ser
innsenderen at noe er feil, skal det meldes til HR eller
studieadministrasjonen og rettes i kilden.

- **Låst.** Serveren slår opp på nytt hver gang skjemaet lagres før det er
  avgjort, og overskriver det klienten sendte. Det er serveren som låser
  verdien, ikke at feltet er grått.
- **Lederne** vises som «Navn (e-post)». Emnene blir én verdi per emne.
- **Uten innlogging er feltet tomt.** Det gjelder åpne skjemaer,
  utsendingslenker og eksterne innsendere. Diagnosen advarer når skjemaet har
  ekstern tilgang. En opplysning som mangler eller er ukjent, er en feil i
  diagnosen.
- **Tjenestested** krever at FHSMasterdata leverer kolonnen
  (`skjema-kontrakt.js`), og at HR-jobben har kjørt etter det.

### 7.5 Felt som gjentas (`Delskjema`)

Når et sett felt skal fylles ut flere ganger — én linje per deltaker på en
reise, per kjøretøy, per post — lages settet som en egen skjematype, og
hovedskjemaet får et felt av typen **Delskjema** som viser til den.

1. **Lag delskjemaet.** En ny skjematype med feltene for én linje. Kryss av
   for **Dette er et delskjema** under Personvern. Et delskjema vises bare
   for eiere og admin i oversikten, og kan ikke fylles ut eller sendes inn
   alene — serveren avviser det.
2. **Legg feltet i hovedskjemaet.** Velg delskjemaet, gi linjen et navn
   («deltaker» gir knappen «+ Legg til deltaker»), og sett eventuelt hvor
   mange linjer som kreves. Høyst 50 uansett.

**Utfylleren** ser en tabell med de tre første feltene, og fyller ut eller
endrer en linje i en dialog med alle feltene. En linje kan kopieres og
slettes. Linjene er en del av skjemaet: de mellomlagres og sendes inn med
resten, og kan endres ved ompuss og i registeret.

**Feltene kopieres.** Editoren tar en kopi av delskjemaets felt når det
velges. Endres delskjemaet senere, må **Hent felt på nytt** trykkes i
hovedskjemaet for at endringen skal gjelde. Skjemaer som alt er fylt ut,
beholder sine svar: et felt som fortsatt finnes, beholder sin kobling.

**Begrensninger i første versjon:**

- Felttypene er Informasjon, Tekst, Tall, Valuta, E-post, Fødselsnummer,
  Kontonummer, Postnummer, Dato, Tidspunkt, Skala og Flervalg. Opplasting,
  Sted, Innsenderdata og delskjema i delskjema tas ikke med; editoren sier
  hvilke felt som ble utelatt.
- Flervalg kan hente alternativene fra en datakilde (7.3), for eksempel
  Land. Lista hentes fersk hver gang skjemaet åpnes, selv om feltene ellers
  er en kopi. Et filter med fast verdi eller «den som fyller ut» går; et
  filter som viser til et annet felt, går ikke, og feltet utelates.
  Datakilder som krever innlogging (Ansatte), er tomme i åpne skjemaer, som
  ellers.
- Ingen logikk i delskjemaet: vilkår (`Vises`, `ObligatoriskHvis`) og
  valideringer mot andre felt tas ikke med. Feltenes egne regler gjelder —
  obligatorisk, min/maks, kontrollsiffer.
- PDF og register viser én tekstlinje per linje
  («1. Navn: Ola; Fødselsdato: 04.03.2001»).
- Datauttrekket gir linjene for seg: **Excel** har én rad per linje, med
  hovedskjemaets svar og metadata gjentatt, og kolonnene «Deltakere – nr»,
  «Deltakere – Land» osv. der feltet står. **JSON** har en liste med ett
  objekt per linje. **CSV** har én rad per linje. Et valgfelt viser teksten
  som ble valgt (Algerie), ikke koden. Power BI får fortsatt én tekst per
  skjema.
- Plassholdere og SharePoint-lista kommer senere.

---

## 8. Behandlingssteg

Ingen steg = skjemaet avsluttes ved innsending.

### 8.1 Steget

| Innstilling | Verdier | Virkning |
|---|---|---|
| **Stegnavn** (`Stegnavn`) | Fritekst | `$stegnavn` i meldinger |
| **Behandlere** (`Personer`, `Roller`, `Team`) | Personer, roller, team (se 8.2) | Hvem som kan avgjøre steget |
| **Innsenderen som behandler** (`InnsenderBehandler`) | Av/på | Innsenderen blir behandler på steget, f.eks. for å svare på om hen vil klage. Bare innloggede innsendere |
| **Innsenderens leder** (`InnsendersLeder`) | `(ingen)` · `LinjeLeder` · `AutoriserendeLeder` · `AvdSeksjonsLeder` · `SikkerhetsLeder` | Lederen slås opp i HR ved innsending og blir behandler. **Uten leder** (ekstern, ikke i HR, tomt felt, eller innsenderen er sin egen leder) og uten andre behandlere på steget, **avsluttes saken som «Ikke behandlet»** når steget blir aktivt. Et steg som hoppes over på vilkår, avslutter ikke saken. **Er HR-kopien tom i miljøet** (prod til HR-overføringen fra FHSMasterdata er på plass), sier «Sjekk oppsettet» fra: feil når lederen er eneste behandler, ellers advarsel. Det samme gjelder advarsler for Innsenderdata fra HR og datakildene Ansatte og Enheter (fra 22.12.2026) |
| **Reserverolle** (`Reserverolle`) | En rolle | Bare når en behandlerrolle har omfang fra et felt. Brukes hvis rollen ikke har innehavere for det svaret |
| **Krav ved flere behandlere** (`Beslutning_alle`) | `Første behandler avgjør` · `Alle må avgjøre` | Alle: ett svar per person, per rolle og per team, og én innehaver dekker en rolle. Steget er godkjent når alle har svart positivt. **Et avslag avgjør steget med en gang.** Ompuss sender tilbake med en gang, og etter retting må **alle** svare på nytt |
| **Beslutningsvalg** (`Beslutningsvalg`) | Nummer, tekst, handling, varsle (se 8.3) | Det behandleren kan velge. Standard: Godkjent, Avslått |
| **Forventet behandlingstid** (`Frist`) | Antall kalenderdager fra steget blir aktivt · ved utløp: **purre ukentlig** eller **avgjøre med et valg** | Tomt = ingen frist. Ompussvalg kan ikke velges for automatisk avgjørelse |
| **Varsling** (`Varsling`) | E-post · Teams-melding · Planner-oppgave · Teams-kanal (se 8.4) | Kanaler når steget blir aktivt. Standard: e-post |
| **Avhengig av** (`AvhengigAv`) | Et steg med lavere nummer | Steget starter først når det andre er ferdig. Uten: parallelt |
| **Steget kjøres kun hvis** (`Vilkår`) | Vilkår mot svar og tidligere stegs beslutninger | Ellers hoppes steget over. Et vilkår på et annet stegs beslutning krever **Avhengig av** det steget — ellers vurderes det ved innsending, før beslutningen finnes. «Sjekk oppsettet» varsler om det |
| **Steget kan utføres når** (`VenterTil`) | Vilkår mot svar, dagens dato (± dager) og tidligere stegs beslutninger | Steget **venter** til vilkåret holder — det hoppes ikke over. Laget for datoer: «kan utføres fra 14 dager før startdato» er *Startdato ≤ dagens dato + 14 dager*. Behandlerne varsles den morgenen steget åpner seg (fristjobben, 06:15 UTC), og forventet behandlingstid regnes derfra. «Sjekk oppsettet» varsler om dagens dato i «Kjøres kun hvis», der den vurderes bare én gang |
| **Ekstern PA-flyt** (`Flyt_url`, `Flyt_parametere`) | URL · notat | Satt: flyten kalles og avgjør steget i stedet for en behandler. Det vanlige oppsettet dempes |
| **Send ut et skjema** (`Utsending`) | Skjemaet som sendes ut (et du eier) · mottakerfelt (flervalg) · utsendings-, purre- og avslutningsdato (datofelter, alle valgfrie) · purretekst · forhåndsutfylling per felt i skjemaet som sendes ut: svaret i et felt, fast tekst med `{1-01}`, eller emnekoden, emnenavnet eller læringsutbyttet til emnet i et felt du velger | Masseutsending. Når steget blir aktivt, sendes skjemaet ut til mottakerne i bestillingen, og steget avgjøres med «Sendt ut». **Ingen behandlere** — de, frist, flyt og «kan utføres når» fjernes. Godkjenning først: legg et steg foran og velg det under **Avhengig av**. Lar utsendingen seg ikke gjennomføre med svarene (tomt mottakerfelt, datoer i feil rekkefølge), **avvises innsendingen** med feilene. Skjemaet som sendes ut, må ha **Ekstern innsender** på. Se `docs/FASE-MASSEUTSENDING.md` |
| Rekkefølge | Piler, slett | |

**Ekstern PA-flyt — kallet.** Flyten kalles når steget blir **aktivt**: ved
innsending, eller når steget det venter på er avgjort. Å lagre skjematypen
kaller den ikke, og saker som alt står på steget blir ikke kalt på nytt.

- **Trigger:** «When an HTTP request is received», metode `POST`. En flyt
  som er åpen for alle (med `sig=` i adressen) virker som den er — adressen
  er autentiseringen, og løsningen sender da ikke noe Bearer-token. Fram til
  03.12.2026 gjorde den det, og Power Automate avviste kallet.
- **Headere:** `Content-Type: application/json` og `x-flow-key`.
- **Kroppen:**

  ```json
  {
    "skjema": { "...": "hele saken, med svarene" },
    "steg": 2,
    "stegnavn": "Bestill",
    "beslutningsvalg": [{ "Nummer": 1, "Tekst": "Godkjent" }],
    "callbackUrl": "https://www.fskjema.no/api/skjemaer/45/31/beslutning"
  }
  ```

- **Svar tilbake** for å avgjøre steget: `POST` til `callbackUrl` med
  header `x-flow-key: <FLOW_CALLBACK_KEY>` og kroppen
  `{ "steg": 2, "beslutning": 1, "kommentar": "…" }`.
- **Ble flyten kalt?** Administrasjon → Hendelser: `flyt.steg.kalt`, eller
  `flyt.steg.feil` med HTTP-status og svaret fra flyten.

### 8.2 Behandlere og mottakere hentet fra svaret

| Form | Eksempel | Virkning |
|---|---|---|
| Fast person | `ola@fhs.no` | |
| Fast rolle | `Klassesjef(EA 26)` | Alle innehavere |
| **Rolle med omfang fra et felt** | `Klassesjef({2-01})` | Omfanget er svaret i felt 2-01, f.eks. klassen innsenderen valgte |
| **Person fra et felt** | `{2-01}` | Adressen i et **E-post**-felt, eller valget i et nedtrekk med Personer eller Studenter |
| Team | Teamnavn | Bare for behandlere, ikke for e-postmottakere |

Gjelder også kopi på kvitteringen og mottakere av ferdigvarsling.

### 8.3 Beslutningsvalg

| Innstilling | Verdier | Virkning |
|---|---|---|
| **Nummer** | Heltall | Det vilkår og frist peker på |
| **Tekst** | Fritekst | `$beslutning` i meldingen |
| **Handling** (`Handling`) | `Vanlig` · `Ompuss (retur)` · `Avvisning (negativ)` | Ompuss sender skjemaet tilbake til innsender for retting. Avvisning merker valget som et avslag: rødt utfall, og i «Alle må avgjøre» avgjør det steget med en gang. Valg som heter «Avslått», «Avvist», «Ikke anbefalt» o.l. regnes som avslag også uten merkingen |
| **Varsle** (`VarsleInnsender`) | Av/på (standard på) | Av: innsender får ingen melding om dette valget. Ompuss varsler alltid |
| **Melding til innsender** (`FraBehandler`) | Egen emne og tekst per valg | Standardmelding hvis ikke satt |

### 8.4 Meldinger og kanaler

| Melding | Når | Innstillinger |
|---|---|---|
| **Til behandler** (`TilBehandler`) | Steget blir aktivt | Emne, tekst |
| **Teams-melding** (`TeamsMelding`) | Samme | Tittel, innhold (HTML). Tom = meldingen til behandler |
| **Planner-oppgave** (`PlannerOppgave`) | Samme | Tittel · Team:Plan · Bucket · Ansvarlig (rolle, tom = behandlerne) · Frist (`{idag+7}` eller dato) · Prioritet (Lav, Medium, Viktig, Haster) · Startstatus (Ikke startet, Pågår, Ferdig) · Sjekkliste (maks 20 punkter) · Notat (lenker og avsnitt) |
| **Teams-kanal** (`TeamsKanalInnlegg`) | Samme | Team · Kanal · Tittel · Innhold (HTML) |
| **Fra behandler** | Et valg tas | Se 8.3 |
| **Kvittering** og **ferdigvarsling** | Se 1 | |

**Plassholdere i meldingene:**

| Plassholder | Verdi |
|---|---|
| `$skjemanavn`, `$skjema_id` | Skjematypens navn, skjemaets nummer |
| `$innsender`, `$innsender_navn` | Innsenderens e-post og navn |
| `$lenke` | Lenke til skjemaet. Eksterne får en lenke som virker uten innlogging |
| `$registerlenke` | Lenke til registeret som viser **bare denne saken** (fra 21.12.2026). Bare i meldinger til behandler. Behandleren ser ingen andre skjemaer, og kan rette svarene mens hen har et aktivt steg og saken er under behandling — ikke endre status. Eiere og admin ser hele registeret som før |
| `$stegnavn`, `$rolle` | Steget og rollen behandleren har |
| `$beslutning`, `$kommentar` | Valget og behandlerens kommentar (meldinger til innsender) |
| `$tidspunkt` | Nå |
| `$frist`, `$dagerTilFrist` | **Tilbys, men blir i dag alltid tomme** — ingen kode setter verdiene (funnet 18.11.2026). Bør ikke brukes før det er rettet |
| `{2-01}` | Svaret i et felt. Settes inn fra lista i editoren |

### 8.5 Samtale

| Innstilling | Verdier | Virkning |
|---|---|---|
| **Samtale** (`Samtale`) | `Av` · `Behandlere starter — innsender kan svare` · `Alle deltakere kan starte` | En felles tråd mellom innsender og behandlere. Alle ser alt. Krever minst ett steg |

---

## 9. Vilkår

Brukes av «Seksjon vises», «Felt vises», «Obligatorisk hvis», «Gyldig hvis»,
«Steget kjøres kun hvis» og «Steget kan utføres når».

- **Form:** én eller flere grupper. Innenfor en gruppe må **alle** betingelser
  holde (OG). Holder **én** gruppe, holder vilkåret (ELLER).
- **Betingelse:** felt · operator · verdi.
- **Operatorer:** `=`, `!=`, `<`, `<=`, `>`, `>=`, `tom`, `ikke_tom`, `inneholder`.
- **Høyresiden** kan være en fast verdi, et annet felt (sluttdato `>=`
  startdato) eller dagens dato — de to siste med ± et antall dager.
  Dagens dato er norsk dato.
- **I steg** kan venstresiden også være et tidligere stegs beslutning.

Datakildefiltre (7.3) bruker de samme gruppene, men bare `=`, `!=` og
`inneholder`.

---

## Utenfor editoren, men del av skjemaskaperens hverdag

Ikke kartlagt i detalj her. Tas i egne brukerhistorier:

- **Registeret** — innsendte skjemaer, filtre, kolonner, PDF
- **Behandlingssiden** — beslutning, kommentar, samtale, vedlegg
- **Masseutsending** (Administrasjon → Utsendinger) — sende skjemaet til en liste
  mottakere, med purring
- **Rapporter og datauttrekk**
- **Roller og oppslagslister** (Admin) — det datakildene og rollene i
  editoren henter fra
- **Logoer og nøkler** (Admin) — ikon og kryptering

---

## Forslag til brukerhistorier, gruppert

Ett forslag til hvordan egenskapene over kan dekkes av et lite sett historier,
der hver historie viser flere egenskaper i bruk:

| Historie | Viser |
|---|---|
| Et enkelt påmeldingsskjema | Grunnleggende, publikum «alle», perioder, kvittering, felttyper, obligatorisk, registerkolonner |
| Én stemme per person | Maks antall svar, anonymisering, Skala, Flervalg |
| Søknad med godkjenning i to ledd | Steg, avhengighet, roller, beslutningsvalg, melding per valg, ferdigvarsling |
| Søknad til egen klassesjef | Datakilde Klasser, rolle med omfang fra felt, reserverolle |
| Retting og klage | Ompuss, samtale, innsenderen som behandler |
| Behandling som ikke må bli liggende | Forventet behandlingstid, purring, automatisk avgjørelse |
| Skjema med betingede deler | Seksjon og felt vises hvis, obligatorisk hvis, validering mot annet felt |
| Skjema fra eksterne | Ekstern innsender, lenke, masseutsending, vedlegg |
| Skjema med personopplysninger | Kryptering, anonymisering, fødselsnummer, kontonummer |
| Integrasjon og oppfølging | SharePoint-liste, Teams, Planner, Teams-kanal, ekstern flyt |
