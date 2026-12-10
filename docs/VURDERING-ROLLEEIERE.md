# Vurdering: rolleeiere som forvalter utvalgte roller

**Status: implementert 10.12.2026, i én PR** (se [Implementering](#implementering)).
Valgene ble tatt samme dag. Underveis ble to ting endret fra forslaget: eiere
kan også importere fra Excel, og det er ingen låste rader — se under.

Det som står om dagens kode, er lest ut av repoet 10.12.2026. Bakgrunnen for
rollemodellen står i [Vurdering: utvidelse av rollebegrepet](VURDERING-ROLLER.md).

---

## Behovet

Andre enn admin skal kunne forvalte utvalgte roller: legge til og fjerne
innehavere, og for roller med omfang også legge til og slette omfang.

Forslaget:

- Admin utnevner **rolleeiere** i adminportalen.
- En rolleeier er en egen rolle, **`Rolleeier`, med rollenavnet som omfang**:
  `Rolleeier(Veileder)`. Den kan bare opprettes og endres av admin.
- En egen side, bare for rolleeiere, viser rollene hen eier, og lar hen
  redigere dem.

---

## Vurdering

**Ideen er god og passer modellen.** Men den er en **delegering av tilgang til
data**, ikke bare av en liste. Den som kan legge til innehavere i en rolle,
bestemmer hvem som får det rollen gir — alle steder rollen brukes. Det styrer
utformingen under.

### Det som taler for

- **Forvaltning:** de som vet hvem som skal ha rollen, retter den selv i stedet
  for å gå via admin. Det gir ferskere roller og færre feil som blir stående.
- **Modellen tåler det:** `Rollemedlemskap` har allerede `Rolle`, `Omfang`,
  `UPN` og `Kilde`. `Rolleeier(Veileder)` blir en vanlig rad, og importen,
  hendelsesloggen og omdøpingen virker på den.
- **Ett sted å utvide:** alle skrivende ruter i `api/src/functions/roller.js`
  (`leggtil`, `fjern`, `slett`, `omdop`, `seed`, `import`) stopper i dag på
  `erAdmin(request)`.

### Sikkerhet: det som må på plass

**1. Eieren må se hva rollen gir.** En rolle kan stå i publikum, eiere og
behandlingssteg i skjematyper, i rapporttilgang og rapportfilter, i
Planner-ansvar og i nedtrekk. Å legge til en innehaver i en behandlerrolle gir
lesetilgang til innsendte skjemaer med personopplysninger.
`lib/rolle-omdoping.js` kartlegger allerede alle stedene en rollestreng står
(`ROLLELISTER`, `ROLLESTRENGER`, `ROLLENAVN`, `FasteData`). Den samme
gjennomgangen skal vise eieren «Rollen brukes i: …».

**2. Ikke alle roller kan delegeres.**

| Rolle | Hvorfor ikke |
|---|---|
| `Rolleeier` | Ellers kan en eier gjøre seg til eier av flere roller |
| `Skjemaskaper` (står i `RESERVERTE`) | Å eie den er å kunne gjøre folk til skjemaskapere |

~~Rader fra masterdata (`Kilde: 'import'`) kan ikke endres av en eier.~~
**Rettet ved implementeringen:** `Kilde: 'import'` er *Excel-importen*, ikke
masterdata — ingenting skriver roller fra masterdata. Eieren kan selv importere
(se under), så radene er eierens egne, og ingen rader er låst. En rad eieren
legger inn for hånd, får alltid `Kilde: 'manuell'`, uansett hva nettleseren
sender — `Kilde` avgjør hva importen kan fjerne igjen.

**3. Teams følger med.** En rollegruppe koblet til et Team (`Rollegruppe.Team`)
melder innehaverne inn i Teamet. Eieren styrer dermed også medlemskap i Teams,
og siden skal si det.

**4. Eieren kan gi seg selv rollen.** Å forby det hjelper lite, siden en kollega
kan gjøre det. I stedet:

- Hver endring logges med hvem som gjorde den, og at den ble gjort som eier.
- Admin får en oversikt over endringer gjort av eiere, med egne innslag
  fremhevet.
- Admin går gjennom oversikten periodisk.

**5. Omdøping må ta med eierskapet.** Gis `Veileder` nytt navn, må
`Rolleeier(Veileder)` følge med. Ellers mister eieren rollen stille, eller
verre: blir eier av en ny rolle som senere får det gamle navnet. Omfanget til
`Rolleeier` behandles som et rollenavn i `rolle-omdoping.js`.

**6. `Rolleeier` gir ingen tilgang i skjematyper.** Diagnosen gir feil når den
brukes i tilgang eller behandling, og editoren tilbyr den ikke.

**7. Funn i dagens kode, uavhengig av forslaget.** `GET /api/roller/grupper` og
`GET /api/roller/innehavere` er åpne for alle innloggede. Alle kan altså i dag
liste alle roller og innehavere, med navn. Det brukes av `admin.html` og
`js/tilgang-editor.js`, men bør vurderes når rolleforvaltning blir en egen
funksjon.

---

## Valgene (tatt 10.12.2026)

| Spørsmål | Valg |
|---|---|
| Kan eiere **opprette roller**? | **Nei.** Bare admin oppretter roller og utnevner eiere. Eieren legger til og sletter **omfang** i rollene hen eier, og innehavere i dem |
| Kan en **gruppe** være eier? | **Ikke nå.** Flere personer kan være eiere. Entra-grupper som eiere er en større utvidelse |
| Eierskap **per omfang** (`Emneansvarlig(CU1234)`)? | **Ikke nå.** Omfanget til `Rolleeier` er rollenavnet, altså hele rollen. Formen kan utvides senere |
| Kan eieren **slette hele rollen**? | **Nei.** Bare admin. Eieren kan slette enkeltomfang |

---

## Implementering

Alt kom i én PR. Det som står her, er det som ble bygget.

**Én regel, ett sted: `api/src/lib/rolleeier.js`**

- `ROLLEEIER = 'Rolleeier'`, ført opp i `RESERVERTE` i `rolle-omdoping.js`.
- `IKKE_DELEGERBARE = ['Rolleeier', 'Skjemaskaper']`.
- `eideRoller(upn)` er omfangene innloggede har i `Rolleeier`, uten
  `IKKE_DELEGERBARE`.
- `forvalterSom(request, rolle)` svarer `'admin'`, `'eier'` eller `null`. Den
  er den eneste sjekken rutene bruker.

**API (`functions/roller.js`)**

- `leggtil` og `fjern` går gjennom `forvalterSom`. En eier skriver alltid
  `Kilde: 'manuell'`.
- `slett` er tillatt for eiere bare med et bestemt omfang. Hele rollen krever
  admin.
- `import` er åpen for eiere, men **hver rad i fila må gjelde en rolle hen
  eier** — ellers 403, og ingenting importeres. Planen lages bare mot egne
  roller.
- `omdop` og `seed` forblir admin-only.
- `GET /api/roller/mine`: rollene innloggede eier, med omfang, innehavere,
  `Kilde`, Team-kobling og hvor rollen brukes (`?kort=true` gir bare navnene).
- Hendelsene får `somEier: true` i `Detaljer`.
- `whoami` får `serRolleforvaltning`, og en eier ser også oversiktslenken.

**Frontend**

- Knappen «👥 Mine roller» på «Velg skjema», vist når `serRolleforvaltning`.
- `frontend/rolleforvaltning.html`: egne roller, med «Brukes i …», Team-kobling,
  innehavere per omfang, legg til, fjern, slett omfang og Excel-import.
  Tilgangen håndheves i API-et: SWA-roller kan ikke uttrykke «eier av rollen X».
- Import-visningen er flyttet til `frontend/js/rolle-import-ui.js`, og brukes av
  både adminportalen og eiersiden.
- Adminportalen, Roller: knappen «👑 Rolleeiere», der admin utnevner og fjerner
  eiere. Endringer gjort av eiere finnes i Hendelser.

**Vakter**

- Omdøping flytter `Rolleeier(A)` til `Rolleeier(B)`.
- Diagnosen gir feil (`rolle.rolleeier`) når `Rolleeier` brukes i en
  skjematype.
- API-oversikten kjenner vakten `rolleeier`.

### Tester

- `api/test/rolleeier.test.js`: hver skrivende rute avviser en eier for en
  rolle hen ikke eier og for `IKKE_DELEGERBARE`; `slett` uten omfang avvises;
  import med en rad utenfor eierskapet avvises; `mine` gir bare egne roller;
  omdøping flytter eierskapet. En test leser `roller.js` og krever at hver
  skrivende rute går gjennom `forvalterSom` eller `erAdmin`.
- `frontend/test/rolleforvaltning.test.js`: knappen, det siden sender, escaping,
  og at adminportalen utelater de samme rollene som API-et.
- Alt er prøvd ved å bryte koden med vilje (mutasjoner).
