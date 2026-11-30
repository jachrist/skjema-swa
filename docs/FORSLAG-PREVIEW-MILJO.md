# Forslag: et preview-miljø i prod-tenanten

Skrevet 30.11.2026, etter at pilot ble lagt ned. **Besluttet samme dag:
alternativ A.** Koden og deploy-flyten er bygget (se «Kodeendringene»).
Ressursene i Azure finnes ikke ennå — oppsettet står nederst.

| Spørsmål | Beslutning |
|---|---|
| A eller B | **A**: egen SWA og egen Function App |
| E-post og Teams til ekte brukere | **Ja**, via de nye flytene — det er det som gjør flyttesten ekte |
| Skriving til ekte data | **Ja** |
| Hvem kommer inn | **Bare admin** (det krevde ingen omskriving, se under) |
| «Kjør nå» i preview | **Står**, jobbene skal også kunne prøves |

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

## Kodeendringene (bygget 30.11.2026)

- `lib/plattform.js`: `preview` i `KJENTE_MILJOER`, `FULLFOERER_VED_RETUR` og
  `LØSER_KEYVAULT_REFERANSER` — **ikke** i `KJORER_TIMERE`.
- `scripts/build-config.js`: `preview` i lista.
- **Ingen `staticwebapp.config.preview.json`.** Konfigurasjonen avledes av
  prod sin ved bygging (`scripts/preview-swa-config.js`): ruter som krever
  innlogging krever `admin`, forsiden og alle sider krever `admin` (`/*`
  sist), og siden for avvist tilgang står åpen. De anonyme rutene — flytenes
  tilbakekall, plattformens rolleoppslag — står som i prod. En egen fil ville
  drevet fra prod den første gangen en rute ble lagt til der.
- `config/env.preview.json`: inventaret, avledet av prod sitt. Det som er
  annerledes har egen merknad.
- `deploy-v3.yml`: valget `preview`, med `AZURE_STATIC_WEB_APPS_API_TOKEN_PREVIEW`
  og `fa-skjema-3-preview`. Tokenet sammenlignes med prod sitt begge veier, og
  jobben stopper hvis preview-frontenden lander på prod.
- `api/test/preview-miljo.test.js` krever alt dette, mot den ekte
  prod-konfigurasjonen.

## Oppsett i Azure (ikke gjort)

Kommandoene står i `KOKEBOK-PROD-V3.md`, og er de samme som for prod med
`preview` i navnene. Det som skiller seg ut, er i fet skrift.

1. **Function App** `fa-skjema-3-preview`, som i kapittel 3 — Linux
   Consumption, Node 22, Functions v4, egen lagringskonto for verten
   (`AzureWebJobsStorage`).
   - **Ingen ny identitet:** tildel prods user-assigned identitet
     (`mi-skjema-3-prod`) til appen, og sett `keyVaultReferenceIdentity` til
     den. Den har allerede rollene på prod-datakontoen og i `fhs-kv-01`.
2. **App settings** etter `config/env.preview.json`
   (`node scripts/vis-appsettings.js preview`). Det viktige:
   - `MILJO=preview` — det er den som holder timerne av.
   - lagringen: samme verdi og samme vei som i prod.
   - `SWA_URL`: preview-adressen.
   - flyt-URL-ene: de nye flytversjonene (prods adresse der det ikke finnes
     en ny).
   - `ADMIN_UPNS`: de som skal slippe inn.
3. **SWA** `swa-skjema-3-preview` på Standard, som i kapittel 5.
   - Slå på SWA-ens systemidentitet, og gi den **Key Vault Secrets User** og
     **Key Vault Certificate User** på `fhs-kv-01` (auth-sertifikatet).
   - `AAD_CLIENT_ID` i SWA-ens app settings, samme som prod.
4. **Lenk** Function App-en til SWA-en (5.3).
5. **Entra:** legg `https://<preview-adressen>/.auth/login/aad/callback` til
   som redirect-URI i app-registreringen.
6. **GitHub:** miljøet `preview`, med `AZURE_STATIC_WEB_APPS_API_TOKEN_PREVIEW`
   og publiseringsprofilen (`AZURE_FUNCAPP_PUBLISH_PROFILE`) for
   `fa-skjema-3-preview`. Vurder godkjenning som i prod: preview skriver i
   prod-dataene.
7. **Flytene:** se at de tåler `miljø: "preview"` i kallet — særlig der
   Planner-plan, mottakere eller logging velges på miljøet.
8. **Rull ut** med «Deploy v3», `miljo = preview`.

**Kontroll etterpå:**

- `/api/ping` på preview-adressen: `miljø` er `preview`.
- Administrasjon → Jobber: «Ingen timer i dette miljøet — bruk «Kjør nå»» på
  alle jobbene. Står det «Timer i appen», er `MILJO` feil — **stopp appen**
  før natta, ellers kjører utsending og backup dobbelt.
- Logg inn som en som ikke er admin: du skal havne på siden for avvist
  tilgang.
- System-siden: lagringen peker på prod-kontoen.

## Kilder

- [API support in Azure Static Web Apps with Azure Functions](https://learn.microsoft.com/en-us/azure/static-web-apps/apis-functions)
- [az staticwebapp](https://learn.microsoft.com/en-us/cli/azure/staticwebapp)
- [Bring your own functions](https://learn.microsoft.com/en-my/azUre/static-web-apps/functions-bring-your-own)
- [Using Bicep to link external APIs to environments in Azure Static Web Apps](https://dev.to/oscarvantol/using-bicep-to-link-external-apis-to-environments-in-azure-static-web-apps-3jd4)
- [Azure Functions deployment slots](https://learn.microsoft.com/en-us/azure/azure-functions/functions-deployment-slots)
- [Azure Functions Flex Consumption plan hosting](https://learn.microsoft.com/en-us/azure/azure-functions/flex-consumption-plan)
