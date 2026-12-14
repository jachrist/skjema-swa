# Vurdering: LAND som datakilde for nedtrekk

**Status: vurdert 14.12.2026. Ingen kode er endret.**
Ønsket er en datakilde `Land` som skjemaskapere kan velge i FasteData, slik
at et felt som «Statsborgerskap» eller «Land for utenlandsopphold» får en
nedtrekksliste med alle land, uten at hver skjemaskaper lager sin egen.

Det som står om Skjema og FHSMasterdata, er lest ut av repoene 14.12.2026.
**Det som står om de eksterne kildene, er ikke lest i denne økta.** Nettet i
økta slapp ikke til ssb.no, unstats.un.org eller iso.org, så de punktene bygger
på kjennskap og må sjekkes før implementering. De står merket *(sjekkes)*.

---

## Kort svar

Det lar seg gjøre, og det passer i mønsteret vi har. Anbefalingen:

- **Kilde:** SSBs kodeliste for land i KLASS, fordi den har **norske navn**.
  ISO og FN har ikke det.
- **Nøkkel:** ISO 3166-1 alfa-2 (`NO`, `SE`) som `Verdi`, med alfa-3 (`NOR`)
  ved siden av. HR-dataene bruker alfa-3 (`nasjonalitet: 'NOR'` i
  FHSMasterdata), så begge må være med.
- **Plassering:** en egen jobb i Skjema, som Postnumre fra Bring, og ikke i
  FHSMasterdata. Se [Hvor lista skal bo](#hvor-lista-skal-bo).

## Kildene

| | ISO 3166-1 | FN, M49 | SSB, KLASS |
|---|---|---|---|
| Hva | Standarden for landkodene | FNs statistikkoder, med ISO-kodene ved siden av | Norsk standard for landkoder |
| Norske navn | Nei, engelsk og fransk | Nei, FNs seks språk | **Ja**, bokmål og nynorsk, og engelsk *(sjekkes)* |
| Maskinlesbar | Kodene er fritt brukbare; den fullstendige, nedlastbare lista er et betalt produkt *(sjekkes)* | Gratis CSV/Excel-nedlasting *(sjekkes)* | Åpent API (`data.ssb.no/api/klass/v1`), JSON *(sjekkes)* |
| Lisens | ISOs vilkår | FNs bruksvilkår | NLOD *(sjekkes)* |
| Koder | alfa-2, alfa-3, numerisk | M49 (numerisk), alfa-2, alfa-3 | SSBs egne tresifrede koder, med kobling til ISO *(sjekkes)* |

**ISO alene** gir oss koder og engelske navn, og den fullstendige lista koster
penger. Det er feil verktøy for en norsk nedtrekksliste.

**FN (M49)** er gratis og har ISO-kodene, men ingen norske navn. Den er en god
kontroll av at ISO-kodene er komplette, ikke en kilde for navnene.

**SSB** er den norske standarden og har navnene vi trenger. Det må sjekkes
**hvordan ISO-kodene kommer med**: står de på hver kode, eller må de hentes fra
en egen korrespondansetabell i KLASS? Det avgjør hvor mye jobben må gjøre.

### Hvorfor ikke bare nettleserens landnavn?

JavaScript har norske landnavn innebygd (`Intl.DisplayNames`, fra Unicode
CLDR). Prøvd i Node 22: `NO=Norge`, `DE=Tyskland`, `CD=Kongo`,
`CG=Kongo-Brazzaville`, `PS=Det palestinske området`. Det er fristende, men
feil kilde av tre grunner:

- **Den gir navn, ikke lista.** Det finnes ikke noe API som lister alle
  landkodene. Koden må uansett komme fra et sted.
- **Navnene følger versjonen.** Nettleseren og serveren kan ha ulike
  CLDR-versjoner og svare ulikt på samme kode. Det er nettopp «én regel, to
  eksemplarer som svarer ulikt», som CLAUDE.md advarer mot.
- **Navnene er ikke offisielle.** CLDR-navnene er hverdagsnavn, ikke SSBs.
  For et skjema som skal brukes i saksbehandling, bør navnet være det
  offentlige.

## Hvor lista skal bo

Spørsmålet er om `Land` skal inn i FHSMasterdata og kopieres derfra, slik HR
gjør, eller hentes av Skjema selv, slik Postnumre gjør.

| | I FHSMasterdata | I Skjema (anbefalt) |
|---|---|---|
| Mønster | Som HR: kontrakt i `skjema-kontrakt.js`, kopi til Skjema | Som Postnumre: `postnummer-jobb.js` henter fra Bring |
| Arbeid | To repoer, to PR-er, kontrakt og datakatalog | Ett repo |
| Hvem andre får lista | Power BI og andre som leser FHSMasterdata | Bare Skjema |
| Hva FHSMasterdata er til | FHS sine egne data (HR, FS), med personvern og klassifisering | — |

**Anbefaling: i Skjema.** Landlista er offentlig referansedata, ikke FHS sine
data, og ingen personopplysning. FHSMasterdata er bygget rundt FHS sine kilder,
med pseudonymisering, klassifisering og datakatalog. Det er mye maskineri for
250 rader som endres et par ganger i tiåret. Postnumre er en nær tvilling:
offentlig liste, hentet av Skjema, uten mellomledd.

Velg FHSMasterdata i stedet **hvis Power BI også trenger lista**, for
eksempel for å vise `nasjonalitet` fra HR med navn. Da bør den ligge der begge
leser fra, og Skjema kopierer den på samme måte som HR.

## Forslag til implementering (i Skjema)

**Jobb og tabell**

- `lib/land-jobb.js` henter kodelista fra SSB KLASS og erstatter tabellen
  `Land`, med statusrad i `CacheMetadata`, slik `postnummer-jobb.js` gjør.
- Registreres i `lib/jobber.js`, med timer én gang i uka og «Kjør nå».
- Kolonner: `Alfa2` (radnøkkel), `Alfa3`, `SsbKode`, `Navn` (bokmål),
  `NavnNynorsk`, `NavnEngelsk`.
- **Jobben stopper uten å skrive** hvis SSB svarer med en liste som er mye
  kortere enn den forrige, for eksempel under 200 rader. En halv liste som
  erstatter en hel, ville gitt nedtrekk som mangler land uten at noe sier fra.
- Tabellen tas med i backupen, som `Postnumre`.

**Datakilde**

- `Land` i `hentDropdownVerdier` i `oppslag.js`, med `Tekst = Navn`,
  `Verdi = Alfa2`, og `Alfa3` med i raden.
- Den samme kilden i `DATAKILDER` i `editor.html`. `datakilder-paritet.test.js`
  krever at de to listene er like.
- Filtre trengs knapt. Ett mulig: `Alfa2` (for å utelate Norge, eller vise et
  utvalg).
- Åpen for alle, også anonyme og utsendingslenker: lista er offentlig, så
  `Land` skal **ikke** stå i `KREVER_INNLOGGING`.
- Sortering etter norsk alfabet (`localeCompare(…, 'nb')`), så Østerrike og
  Åland havner sist og ikke under O og A.

**Tester**

- Jobben med et falskt SSB-svar: rader blir riktige, og en for kort liste
  stopper skrivingen.
- Oppslaget gir `Tekst`/`Verdi` i riktig form, sortert norsk.
- Paritetstesten fanger en kilde som bare står ett sted.

## Spørsmål før implementering

1. **Brukes `nasjonalitet` i Power BI, eller skal den det?** Ja: lista bør i
   FHSMasterdata. Nei: i Skjema.
2. **Hva skal lagres i skjemasvaret:** koden (`NO`) eller navnet (`Norge`)?
   Koden er stabil når et land bytter navn (Swaziland ble Eswatini). Navnet er
   lesbart i et uttrekk uten oppslag. Hvordan FasteData-nedtrekk lagrer
   `Tekst` og `Verdi` i dag, sjekkes i koden før dette avgjøres.
3. **Skal historiske land være med** (Jugoslavia, Sovjetunionen)? Trolig nei
   for nye skjemaer. SSB-lista kan ha dem med en gyldighetsperiode, og jobben
   bør i så fall hente lista som gjelder i dag.
4. **Åpne nettverket:** Function App-en må nå `data.ssb.no`. Er utgående trafikk
   begrenset i prod, må den åpnes.
