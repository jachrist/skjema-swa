# Vurdering: LAND som datakilde for nedtrekk

**Status: implementert 14.12.2026.** Valgene ble tatt samme dag:

| Spørsmål | Svar |
|---|---|
| Brukes lista av Power BI? | Nei, i første omgang bare i Skjema. Den bor derfor i Skjema, som postnumrene |
| Hva lagres i skjemasvaret? | Bare landnavnet |
| Historiske land (Jugoslavia)? | Nei |

Det som ble bygget, står i [Implementert](#implementert) nederst. Resten av
dokumentet er vurderingen slik den ble skrevet. Punktene om SSB er rettet
etter at SSB ble lest — se [SSB, lest 14.12.2026](#ssb-lest-14122026). Det som
står om ISO og FN, er fortsatt ikke lest, og er merket *(sjekkes)*.

---

## Kort svar

Det lar seg gjøre, og det passer i mønsteret vi har. Anbefalingen:

- **Kilde:** SSBs kodeliste for land i KLASS, fordi den har **norske navn**.
  ISO og FN har ikke det.
- **Nøkkel:** ISO 3166-1 alfa-2 (`NO`, `SE`) i tabellen. *Endret ved
  beslutningen:* svaret lagrer bare landnavnet, så `Verdi` er navnet. HR bruker
  alfa-3 (`nasjonalitet: 'NOR'`), og trengs koblingen senere, ligger alfa-3 i
  SSBs liste 552.
- **Plassering:** en egen jobb i Skjema, som Postnumre fra Bring, og ikke i
  FHSMasterdata. Se [Hvor lista skal bo](#hvor-lista-skal-bo).

## Kildene

| | ISO 3166-1 | FN, M49 | SSB, KLASS |
|---|---|---|---|
| Hva | Standarden for landkodene | FNs statistikkoder, med ISO-kodene ved siden av | Norsk standard for landkoder |
| Norske navn | Nei, engelsk og fransk | Nei, FNs seks språk | **Ja**, bokmål, nynorsk og engelsk (bekreftet) |
| Maskinlesbar | Kodene er fritt brukbare; den fullstendige, nedlastbare lista er et betalt produkt *(sjekkes)* | Gratis CSV/Excel-nedlasting *(sjekkes)* | Åpent API (`data.ssb.no/api/klass/v1`), JSON (bekreftet) |
| Lisens | ISOs vilkår | FNs bruksvilkår | Merket `copyrighted: false` i KLASS (bekreftet) |
| Koder | alfa-2, alfa-3, numerisk | M49 (numerisk), alfa-2, alfa-3 | Tre lister: alfa-2 (100), alfa-3 (552) og SSB-3 (91) (bekreftet) |

**ISO alene** gir oss koder og engelske navn, og den fullstendige lista koster
penger. Det er feil verktøy for en norsk nedtrekksliste.

**FN (M49)** er gratis og har ISO-kodene, men ingen norske navn. Den er en god
kontroll av at ISO-kodene er komplette, ikke en kilde for navnene.

**SSB** er den norske standarden og har navnene vi trenger. ISO-kodene kommer
som egne lister: alfa-2-lista (100) har koden og navnet på samme rad, så
jobben trenger bare den.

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

*Forslaget slik det ble skrevet. Det som ble bygget, er enklere, og står i
[Implementert](#implementert): bare `Kode` og `Navn`, og `Verdi` er navnet.*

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
   FHSMasterdata. Nei: i Skjema. **Besluttet: i Skjema, i første omgang.**
2. **Hva skal lagres i skjemasvaret:** koden (`NO`) eller navnet (`Norge`)?
   Koden er stabil når et land bytter navn (Swaziland ble Eswatini). Navnet er
   lesbart i et uttrekk uten oppslag. **Besluttet: navnet.**
3. **Skal historiske land være med** (Jugoslavia, Sovjetunionen)? Trolig nei
   for nye skjemaer. **Besluttet: nei.** Jobben henter lista som gjelder i dag.
4. **Åpne nettverket:** Function App-en må nå `data.ssb.no`. Er utgående trafikk
   begrenset i prod, må den åpnes.

---

## SSB, lest 14.12.2026

KLASS ble lest direkte (`data.ssb.no/api/klass/v1`) da implementeringen
startet. Det som ble funnet:

- SSB har **tre** kodelister for land: *Standard for landkoder (alfa-2)*
  (klassifikasjon **100**), *(alfa-3)* (**552**) og *(SSB-3)* (**91**). ISO-
  kodene står altså i hver sin liste, ikke som kolonner i én.
- Alfa-2-lista har 253 koder på bokmål, nynorsk og engelsk. 252 er land; den
  siste er SSB-koden `97` («Land og territorier som ikke er spesifisert»).
- `codesAt.json?date=…` gir lista som gjelder på datoen. Historiske land er
  ikke med.
- Navnene er unike i lista. `CD` heter «Kongo» og `CG` «Kongo - Brazzaville».
- Klassifikasjonen er merket `copyrighted: false`.

## Implementert

- `lib/ssb-land.js` henter alfa-2-lista (100) som gjelder i dag, på bokmål.
  Bare ekte alfa-2-koder tas med (ikke `97`). **Jobben stopper uten å
  skrive** hvis lista har færre enn 200 land, eller to land med samme navn:
  svaret lagrer bare navnet, så de ville ikke kunne skilles.
- `lib/land-storage.js`: tabellen `Land`. Ny liste skrives først, og først
  deretter slettes land som ikke er med lenger. Feiler jobben midt i, står den
  gamle lista.
- `lib/land-jobb.js` og `functions/land.js`: jobben «Landlista (SSB)» i
  Jobber-fanen, med «Kjør nå» (`POST /api/land/oppdater`, admin) og timer
  04:45 UTC den 1. i måneden (`LAND_SCHEDULE` overstyrer).
- Datakilden **Land** i `oppslag.js` og i editoren: `Tekst` og `Verdi` er
  begge navnet, sortert på norsk. Koden står ved siden av (`Kode`) for den
  som trenger den senere. Åpen for alle, også anonyme.
- Ikke med i backupen: den bygges opp igjen fra SSB.
- Tester: `api/test/land.test.js`, med SSB-rader i den formen KLASS svarer.
  Prøvd ved å bryte koden med vilje.

**Etter deploy:** kjør «Landlista (SSB)» med «Kjør nå» i Jobber-fanen én gang
i hvert miljø. Ellers er nedtrekket tomt til første timerkjøring. Function
App-en må kunne nå `data.ssb.no`.
