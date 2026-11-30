# Forslag: et preview-miljø i prod-tenanten

Skrevet 30.11.2026, etter at pilot ble lagt ned. **Et forslag til beslutning,
ikke en beskrivelse av noe som finnes.** Ingenting her er bygget.

## Hva det skal løse

Dev har syntetiske testbrukere med ulike roller, men ikke de ekte dataene, de
ekte teamene eller SharePoint-områdene i prod-tenanten. To ting kan derfor
ikke prøves før de er i produksjon:

1. **En endring mot ekte data.** Et skjema slik det faktisk ser ut med svarene
   som finnes, en rapport over ekte innsendinger, en migrering.
2. **En endret flyt.** En flyt utvikles i dev og skal deretter inn i prod. I
   dag finnes det ikke noe sted å kalle den nye versjonen fra løsningen uten
   å bytte ut produksjonsflyten.

Pilot dekket delvis dette før, men med v2-kode og egne data.

## Hvorfor det ikke er en bryter i deploy-flyten

Frontenden kan legges i et *preview-miljø* på prod-SWA-en med én linje
(`deployment_environment`). Men i v3 bor API-et i en **lenket Function App**,
ikke i SWA-en, og app-settingene som skal være annerledes — flyt-URL-ene,
`SWA_URL` — står på Function App-en. Et preview-miljø med egne innstillinger
krever derfor **et eget API**.

Det må også skilles fra produksjon på tre punkter, ellers gjør det skade:

| Hva | Hvorfor | Hvordan |
|---|---|---|
| **Timerne** | Kjører preview timere mot prod-dataene, går utsending, purring, frister og backup **to ganger** — også til eksterne mottakere | Eget `MILJO` (`preview`) som ikke står i `KJORER_TIMERE` |
| **Bakgrunnsarbeid** | Et ukjent `MILJO` gir fire-and-forget, og på en Function App blir slike jobber aldri ferdige (27.10.2026) | `preview` legges i `FULLFOERER_VED_RETUR` |
| **`miljø` i flytkallene** | Flytene kan velge Planner-plan, mottakere eller logging på `miljø`. `preview` er et nytt navn de ikke kjenner | Sjekk flytene før de kalles fra preview |

## To måter å gjøre det på

### A. Egen SWA og egen Function App (anbefalt)

En tredje stabel i prod-tenanten, ved siden av prod:

- `swa-skjema-3-preview` (Standard-planen, som prod), med egen adresse
- `fa-skjema-3-preview`, lenket til den
- **samme user-assigned identitet som prod** — da har den rollene på
  prod-datakontoen og leser de ekte dataene, uten nye rolletildelinger
- egne app settings: flyt-URL-ene peker på de nye flytversjonene,
  `SWA_URL` på preview-adressen, `MILJO=preview`

Den passer rett inn i «Deploy v3»: `miljo` får et tredje valg, `preview`, med
sitt eget token og sin egen Function App, på samme måte som dev og prod.
Ingenting om preview-miljøer i SWA trenger å stemme for at den skal virke.

Kostnad: en SWA på Standard (noen få dollar i måneden) og en Function App på
Consumption (i praksis gratis ved lite bruk).

### B. Preview-miljø på prod-SWA-en, med egen Function App

Samme Function App og samme `MILJO` som i A, men frontenden ligger i et
navngitt preview-miljø på prod-SWA-en (kind-mud) i stedet for en egen SWA.

Billigere, men to ting må bekreftes før den velges:

- **Kan et preview-miljø lenkes til en annen Function App enn produksjon?**
  `az staticwebapp backends link` ser ut til å ta et miljønavn, men det er ikke
  bekreftet. Microsofts side om å ta med egne Functions sier samtidig at én
  Function App er tilgjengelig per statisk webapp. Sjekk med
  `az staticwebapp backends link --help` og et forsøk.
- **Innlogging:** preview-adressen må inn som redirect-URI i
  app-registreringen. Den har adressen `kind-mud-…-<navn>.…`.

### Ikke anbefalt: deployment slot

En staging-slot på `fa-skjema-3-prod` ville gitt egne innstillinger uten ny
ressurs. Men v3 kjører på **Linux Consumption**, og deployment slots er etter
alt å dømme ikke tilgjengelige der. Ingen av Microsoft-sidene jeg slo opp sier
det rett ut, så sjekk i portalen før den avvises helt.

## Kodeendringene (samme for A og B)

Små, og samme mønster som dev og prod:

- `lib/plattform.js`: `preview` i `KJENTE_MILJOER`, `FULLFOERER_VED_RETUR` og
  `LØSER_KEYVAULT_REFERANSER` — **ikke** i `KJORER_TIMERE`. En test krever det.
- `scripts/build-config.js`: `preview` i lista (testen krever samme liste).
- `config/env.preview.json` og `staticwebapp.config.preview.json`.
- `deploy-v3.yml`: tredje valg, med token og appnavn som for de andre.

## Det du må bestemme

1. **A eller B.** Jeg anbefaler A: den er uavhengig av det som ikke er
   bekreftet, og ser ut som de to andre miljøene.
2. **Skal preview sende e-post og Teams-meldinger til ekte brukere?**
   - **Ja**, til de nye flytene: det er det som gjør flyttesten ekte.
   - **Nei**, med `VARSLING_DEAKTIVERT=true`. Trygt, men da prøves ikke
     flytene.
   - **Til en testmottaker**, styrt i flytene selv.
3. **Skriving til ekte data.** En innsending eller beslutning i preview er en
   ekte innsending i prod-dataene. Godta, eller begrense preview til lesing
   (det krever kode og er ikke med over)?
4. **Hvem kommer inn.** Preview bruker samme innlogging og roller som prod.
   Alle med tilgang til prod kan logge inn på preview-adressen. Holder det at
   adressen ikke er kjent?
5. **«Kjør nå» i preview** kjører jobbene mot prod-dataene, med preview sine
   flyt-URL-er. Skal knappene skjules der?

Når 1–5 er avgjort, er byggingen en kort runde: kodeendringene over, et
kapittel i kokeboka for ressursene, og det tredje valget i «Deploy v3».

## Kilder

- [API support in Azure Static Web Apps with Azure Functions](https://learn.microsoft.com/en-us/azure/static-web-apps/apis-functions)
- [az staticwebapp](https://learn.microsoft.com/en-us/cli/azure/staticwebapp)
- [Bring your own functions](https://learn.microsoft.com/en-my/azUre/static-web-apps/functions-bring-your-own)
- [Using Bicep to link external APIs to environments in Azure Static Web Apps](https://dev.to/oscarvantol/using-bicep-to-link-external-apis-to-environments-in-azure-static-web-apps-3jd4)
- [Azure Functions deployment slots](https://learn.microsoft.com/en-us/azure/azure-functions/functions-deployment-slots)
- [Azure Functions Flex Consumption plan hosting](https://learn.microsoft.com/en-us/azure/azure-functions/flex-consumption-plan)
