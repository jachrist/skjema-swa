# Forslag: et preview-miljø i prod-tenanten

Skrevet 30.11.2026, etter at pilot ble lagt ned. **Besluttet samme dag:
alternativ A.** Koden og deploy-flyten er bygget (se «Kodeendringene»), og
**preview ble satt opp og rullet ut 30.11.2026**: `swa-skjema-3-preview`
(`gentle-pebble-06a79b403.4.azurestaticapps.net`) med `fa-skjema-3-preview-we`
i West Europe. **Fra 02.12.2026 har den eget domene: `pre.fskjema.no`**
(trinn 12). Kommandoene står nederst, rettet etter det kjøringen viste.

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
- `fa-skjema-3-preview-we` (i West Europe, se trinn 2 og 3), lenket til den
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
  og `fa-skjema-3-preview-we`. Tokenet sammenlignes med prod sitt begge veier, og
  jobben stopper hvis preview-frontenden lander på prod.
- `api/test/preview-miljo.test.js` krever alt dette, mot den ekte
  prod-konfigurasjonen.

## Oppsett i Azure — kommandoene

Skrevet 30.11.2026 for Cloud Shell (PowerShell), etter samme mønster som
`KOKEBOK-PROD-V3.md`: argumentlister i stedet for delte linjer, og
`--output none` på alt som kan skrive ut hemmeligheter. **Kjørt 30.11.2026.**
Kommandoene var satt sammen av dem som er prøvd for prod (kapittel 1–8 i
kokeboka), og er rettet der kjøringen viste noe annet. Hver rettelse står med
det som skjedde, så neste oppsett slipper omveiene.

> **Variabelnavn i PowerShell skiller ikke på store og små bokstaver.**
> `$rt` og `$RT` er SAMME variabel. Første utgave av denne lista lagde
> argumentlista i `$rt` og `$fa`, og overskrev dermed navnene `$RT` og `$FA`:
> lagringskontoen ble opprettet, men Function App-kommandoen fikk en liste der
> navnet skulle stå, og feilet med `unrecognized arguments` (30.11.2026).
> Argumentlistene heter nå `$rtArg` og `$faArg`.

Krever samme roller som prod-oppsettet (kapittel 0.1 i kokeboka), og `gh`
logget inn (`gh auth login`) for trinn 6. **Cloud Shell mister variablene**
mellom økter: kjør trinn 0 på nytt etter en pause.

### 0. Navn, og en kontroll av at prod-navnene stemmer

```powershell
$RG       = 'fhs-prod-rg-01'
$STED     = 'norwayeast'
$SWASTED  = 'westeurope'
$FA       = 'fa-skjema-3-preview-we'
$RT       = 'stskjema3previewrt'
$SWA      = 'swa-skjema-3-preview'
$MI       = 'mi-skjema-3-prod'
$KV       = 'fhs-kv-01'
$PROD_FA  = 'fa-skjema-3-prod'
$PROD_SWA = 'swa-skjema-3-prod'
$REPO     = 'jachrist/skjema-swa'
az account show --query name -o tsv
az functionapp show --name $PROD_FA --resource-group $RG --query name -o tsv
az staticwebapp show --name $PROD_SWA --resource-group $RG --query defaultHostname -o tsv
az identity show --name $MI --resource-group $RG --query name -o tsv
```

De tre siste skal svare med `fa-skjema-3-prod`, `kind-mud-…` og
`mi-skjema-3-prod`. Svarer én av dem med en feil, er navnet feil — stopp der.

### 1. Lagringskonto for vertens egen bokføring

Preview sine DATA ligger i prod-kontoen. Denne er bare for Functions-verten
(`AzureWebJobsStorage`), som i prod.

```powershell
$rtArg = @('storage', 'account', 'create', '--name', $RT, '--resource-group', $RG, '--location', $STED, '--sku', 'Standard_LRS', '--kind', 'StorageV2', '--min-tls-version', 'TLS1_2', '--allow-blob-public-access', 'false', '--output', 'none')
az @rtArg
```

### 2 og 3. Function App i West Europe, med prods identitet fra start

**Appen heter `fa-skjema-3-preview-we`, ikke `fa-skjema-3-preview`.** Første
kjøring 30.11.2026 laget `fa-skjema-3-preview` i Norway East med
`--consumption-plan-location`. CLI-en svarte `Cannot find ServerFarm with name
NorwayEastLinuxDynamicPlan`, men appen ble opprettet og koblet til prods plan
(`NorwayEastLinuxDynamicPlan`). Alt som skrev hele app-ressursen på nytt,
feilet etterpå: `identity assign` med `Conflict`, `functionapp update` med
«Cannot change the site … due to hosting constraints». Den lot seg heller ikke
slette — `Internal Server Error`, også i portalen. Navnet er globalt unikt, så
den nye appen måtte få et annet. Den ødelagte står igjen uten kostnad (se
under).

**West Europe gir en egen Consumption-plan**, så preview deler ikke vert med
prod. SWA-en ligger i West Europe uansett, og datakontoen kan godt ligge i
Norway East. **Identiteten settes ved opprettingen** (`--assign-identity`),
så det ikke trengs en `identity assign` etterpå. Uten
`keyVaultReferenceIdentity` feiler hver Key Vault-referanse med
`MSINotEnabled`.

```powershell
$MIID = az identity show --name $MI --resource-group $RG --query id -o tsv
$faArg = @('functionapp', 'create', '--name', $FA, '--resource-group', $RG, '--storage-account', $RT, '--consumption-plan-location', 'westeurope', '--runtime', 'node', '--runtime-version', '22', '--functions-version', '4', '--os-type', 'Linux', '--disable-app-insights', '--assign-identity', $MIID, '--output', 'none')
az @faArg
az functionapp update --name $FA --resource-group $RG --set "keyVaultReferenceIdentity=$MIID" --output none
az functionapp show --name $FA --resource-group $RG --query "{navn:name, region:location, plan:serverFarmId, kvIdentitet:keyVaultReferenceIdentity}" -o table
```

Forventet: West Europe, planen `WestEuropeLinuxDynamicPlan`, og `kvIdentitet`
lik ressurs-ID-en til `mi-skjema-3-prod` — ikke `SystemAssigned`.
`--disable-app-insights` fordi den automatiske Application Insights-ressursen
også feilet i første kjøring.

**Den ødelagte `fa-skjema-3-preview`** koster ingenting (Consumption tar betalt
per kjøring) og rører ikke prod. Prøv å slette den igjen senere; lar den seg
fortsatt ikke slette, er det en sak for Azure-support, med feilmeldingen fra
portalen. Slett aldri planen `NorwayEastLinuxDynamicPlan` — prod står i den.

### 4. SWA

```powershell
az staticwebapp create --name $SWA --resource-group $RG --location $SWASTED --sku Standard --output none
$VERT = az staticwebapp show --name $SWA --resource-group $RG --query defaultHostname -o tsv
"https://$VERT"
```

### 5. App settings — kopiert fra prod, med `MILJO` og `SWA_URL` byttet

Kopien gjør at lagringen, identiteten (`AZURE_CLIENT_ID`), Key
Vault-referansene, Graph og flyt-URL-ene er nøyaktig som i prod. Verten sine
egne innstillinger (`AzureWebJobsStorage`, `WEBSITE_*`, `FUNCTIONS_*`,
Application Insights) hoppes over — de hører til appen, ikke til miljøet.

**`MILJO=preview` settes i SAMME kall som kopien.** Kopieres prod sin
`MILJO=prod` over, kjører preview timere mot prod-dataene. Testen krever at
`preview` aldri får timere, men bare så lenge `MILJO` faktisk er `preview`.

Ingenting skrives ut: verdiene ligger bare i variabelen, og den fjernes etterpå.

```powershell
$prod = az functionapp config appsettings list --name $PROD_FA --resource-group $RG -o json | ConvertFrom-Json
$hopp = '^(AzureWebJobsStorage|AzureWebJobsDashboard|FUNCTIONS_.*|WEBSITE_.*|APPLICATIONINSIGHTS_.*|APPINSIGHTS_.*|SCM_.*|MILJO|SWA_URL)$'
$kopi = @($prod | Where-Object { $_.name -notmatch $hopp } | ForEach-Object { "$($_.name)=$($_.value)" })
$kopi += 'MILJO=preview'
$kopi += "SWA_URL=https://$VERT"
$arg = @('functionapp', 'config', 'appsettings', 'set', '--name', $FA, '--resource-group', $RG, '--settings') + $kopi + @('--output', 'none')
az @arg
Remove-Variable prod, kopi, arg
```

Kontroll — bare navn og de to ikke-hemmelige verdiene:

```powershell
az functionapp config appsettings list --name $FA --resource-group $RG --query "[?name=='MILJO' || name=='SWA_URL'].{navn:name, verdi:value}" -o table
$a = az functionapp config appsettings list --name $PROD_FA --resource-group $RG --query "[].name" -o tsv
$b = az functionapp config appsettings list --name $FA --resource-group $RG --query "[].name" -o tsv
Compare-Object $a $b
```

`MILJO` skal være `preview`. `Compare-Object` skal bare vise vertens egne
innstillinger (`WEBSITE_*`, Application Insights) — ikke noe som `FLYT_`,
`STORAGE_` eller `GRAPH_`.

**`ADMIN_UPNS` er nå prods.** Den avgjør hvem som kommer inn i preview. Skal
færre slippe inn, sett den nå:

```powershell
az functionapp config appsettings set --name $FA --resource-group $RG --settings "ADMIN_UPNS=<upn1>,<upn2>" --output none
```

Flyt-URL-ene er også prods. Det er riktig til en ny flytversjon finnes; da
byttes den ene (se «Når en ny flyt skal prøves» under).

### 6. GitHub: miljøet `preview`, publiseringsprofil og SWA-token

Basic auth på SCM må være på FØR profilen hentes (kokeboka 8.1: en profil
hentet mens den var av, virker ikke).

**Slå den på i portalen:** Function App → Settings → Configuration → General
settings → «SCM Basic Auth Publishing Credentials» → på → **Apply**.
`az resource update` på policyen svarte `Not Found` 30.11.2026, som den har
gjort før (kokeboka 8.1). Kontroller med et direkte kall — svaret skal være
`true`:

```powershell
$SUB = az account show --query id -o tsv
az rest --method get --url "https://management.azure.com/subscriptions/$SUB/resourceGroups/$RG/providers/Microsoft.Web/sites/$FA/basicPublishingCredentialsPolicies/scm?api-version=2023-01-01" --query properties.allow -o tsv
```

Så GitHub:

```powershell
gh api -X PUT "repos/$REPO/environments/preview" --silent
$profil = az functionapp deployment list-publishing-profiles --resource-group $RG --name $FA --xml
($profil -join '').Length
gh secret set AZURE_FUNCAPP_PUBLISH_PROFILE --env preview --repo $REPO --body ($profil -join "`n")
Remove-Variable profil
$token = az staticwebapp secrets list --name $SWA --resource-group $RG --query "properties.apiKey" -o tsv
gh secret set AZURE_STATIC_WEB_APPS_API_TOKEN_PREVIEW --repo $REPO --body $token
Remove-Variable token
```

Lengden skal være noen tusen tegn. Kontroller at begge kom inn:

```powershell
gh secret list --env preview --repo $REPO
gh secret list --repo $REPO
```

**Profilen med `--body`, ikke en pipe.** Første kjøring 30.11.2026 sendte den
gjennom `| gh secret set`, og den kom aldri inn i miljøet. Deployen falt da
tilbake på `AZURE_FUNCAPP_CREDENTIALS` og feilet med «Resource
fa-skjema-3-preview-we … doesn't exist». Det leses som feil navn, men det er
profilen som mangler — sammendraget sier «tjenestehovedobjekt», og jobben gir
en advarsel.

**SWA-tokenet på repo-nivå, ikke i miljøet.** Prod-jobben sammenligner sitt
token med preview sitt for å stoppe hvis de er like, og den ser bare
hemmeligheter på repo-nivå eller i sitt eget miljø. Prods token
(`AZURE_STATIC_WEB_APPS_API_TOKEN_PROD_V3`) ligger på repo-nivå av samme grunn.

Vil du ha godkjenning før en preview-utrulling (preview skriver i
prod-dataene), legg det inn under *Settings → Environments → preview*.

### 7. SWA-ens identitet, Key Vault-rollene og `AAD_CLIENT_ID`

SWA-en henter auth-sertifikatet fra `fhs-kv-01` med sin EGEN identitet, som
prod-SWA-en. Samme app-registrering som prod.

**Slå på systemidentiteten i portalen:** SWA → Settings → Identity → System
assigned → On → Save. `az staticwebapp identity assign` svarte 30.11.2026
`BadRequest … Unexpected token Null when parsing enum`, og `$SWAPRINCIPAL` ble
tom. Hent ID-en etterpå, og se at den har en verdi før rollene tildeles:

```powershell
$SWAPRINCIPAL = az staticwebapp identity show --name $SWA --resource-group $RG --query principalId -o tsv
$SWAPRINCIPAL
$KVID = az keyvault show --name $KV --query id -o tsv
foreach ($rolle in @('Key Vault Secrets User', 'Key Vault Certificate User')) { az role assignment create --assignee-object-id $SWAPRINCIPAL --assignee-principal-type ServicePrincipal --role $rolle --scope $KVID --output none }
$APPID = az staticwebapp appsettings list --name $PROD_SWA --resource-group $RG --query "properties.AAD_CLIENT_ID" -o tsv
az staticwebapp appsettings set --name $SWA --resource-group $RG --setting-names "AAD_CLIENT_ID=$APPID" --output none
az role assignment list --assignee $SWAPRINCIPAL --scope $KVID --query "[].roleDefinitionName" -o tsv
$APPID
az staticwebapp appsettings list --name $SWA --resource-group $RG --query "properties.AAD_CLIENT_ID" -o tsv
```

Rollelista skal vise begge rollene, og de to siste linjene samme GUID.
«App settings have been redacted» etter `set` er bare CLI-en som ikke skriver
ut verdiene.

### 8. Første utrulling — bare frontenden

En SWA uten innhold kan ikke lenkes (kokeboka 5). Kjør **«Deploy v3»** med
`miljo = preview` og **API-et av**. Vent til miljøet står på `Ready`:

```powershell
az staticwebapp environment list --name $SWA --resource-group $RG --query "[].{navn:name, status:status}" -o table
```

### 9. Lenk Function App-en til SWA-en

**Se at `$FA` er `fa-skjema-3-preview-we` før lenkingen.** 30.11.2026 sto den
igjen med det gamle navnet fra en tidligere økt, og SWA-en ble lenket til den
ødelagte appen. Det løses med `az staticwebapp backends unlink --name $SWA
--resource-group $RG` og en ny lenking — men det er lettere å la være.

```powershell
$FA = 'fa-skjema-3-preview-we'
az webapp auth update --name $FA --resource-group $RG --enabled false --output none
$FAID = az functionapp show --name $FA --resource-group $RG --query id -o tsv
$FAREGION = az functionapp show --name $FA --resource-group $RG --query location -o tsv
$FAID
if ($FAID -notmatch '/sites/fa-skjema-3-preview-we$') { throw "Feil app: $FAID" }
az staticwebapp backends link --name $SWA --resource-group $RG --backend-resource-id $FAID --backend-region $FAREGION --output none
az staticwebapp backends show --name $SWA --resource-group $RG -o table
az staticwebapp backends show --name $PROD_SWA --resource-group $RG -o table
```

Den første skal vise `fa-skjema-3-preview-we`, den andre fortsatt
`fa-skjema-3-prod`.

### 10. Redirect-URI i app-registreringen

Krever Application Administrator eller eierskap på app-registreringen
(kokeboka kapittel 6, med bestillingsteksten hvis du ikke har det). De gamle
URI-ene leses først og sendes inn igjen, så ingen forsvinner.

**`--web-redirect-uris` setter HELE lista.** Er `$gamle` tom — fordi
oppslaget feilet, eller `$APPID` var tom — ville prods URI-er blitt
overskrevet med bare den nye, og innloggingen i prod sluttet å virke. Derfor
stopper blokka hvis prods adresse ikke er med. 30.11.2026 var `$APPID` tom
etter en ny Cloud Shell-økt; kommandoen stoppet da på `--id` uten å endre noe.

```powershell
$VERT = az staticwebapp show --name $SWA --resource-group $RG --query defaultHostname -o tsv
$APPID = az staticwebapp appsettings list --name $SWA --resource-group $RG --query "properties.AAD_CLIENT_ID" -o tsv
$VERT
$APPID
$NY = "https://$VERT/.auth/login/aad/callback"
$gamle = @(az ad app show --id $APPID --query 'web.redirectUris' -o tsv)
$gamle
if (-not ($gamle -match 'fskjema\.no')) { throw 'Fant ikke prods redirect-URI-er. Stopper, ellers ville de blitt overskrevet.' }
$alle = @($gamle) + $NY | Where-Object { $_ } | Select-Object -Unique
$arg = @('ad', 'app', 'update', '--id', $APPID, '--web-redirect-uris') + $alle
az @arg
az ad app show --id $APPID --query 'web.redirectUris' -o tsv
```

Den siste skal liste prods URI-er OG den nye.

Trinn 12 legger til en URI til på samme måte, for det egne domenet.

### 11. Andre utrulling — med API-et

Kjør **«Deploy v3»** med `miljo = preview` og API-et **på**. Den verifiserer
selv at `/js/config.js` og `/api/ping` melder commiten.

**Feiler den med `Failed to fetch Kudu App Settings. Unauthorized (CODE: 401)`**
— og sammendraget sier «publiseringsprofil» — er profilen i GitHub hentet før
basic auth var på. Slik gikk det 30.11.2026, som i prod 27.10.2026. Prøven i
«Får du 401 likevel» (kokeboka 8.1) svarte `HTTP 200` på en fersk profil; den
ble hentet på nytt og satt med blokka i trinn 6, og deployen gikk gjennom.

### 12. Eget domene: `pre.fskjema.no`

Lagt til 02.12.2026. Selve domenet ble koblet til `swa-skjema-3-preview` i
portalen (Custom domains); her er de to tingene som må følge med det. Uten
dem virker adressen, men innloggingen ender i `AADSTS50011` (redirect URI
mismatch), og lenker i e-post fra preview peker fortsatt på `gentle-pebble-…`.

**Redirect-URI-en.** Samme blokk og samme vakt som i trinn 10: de gamle
URI-ene leses og sendes inn igjen, og blokka stopper hvis prods ikke er med.
Krever eierskap på app-registreringen, ikke Entra-tilgang i portalen.

```powershell
$RG  = 'fhs-prod-rg-01'
$SWA = 'swa-skjema-3-preview'
$FA  = 'fa-skjema-3-preview-we'
$APPID = az staticwebapp appsettings list --name $SWA --resource-group $RG --query "properties.AAD_CLIENT_ID" -o tsv
$APPID
if (-not $APPID) { throw 'Fant ikke AAD_CLIENT_ID på preview-SWA-en. Stopper uten å endre noe.' }

$NY = 'https://pre.fskjema.no/.auth/login/aad/callback'
$gamle = @(az ad app show --id $APPID --query 'web.redirectUris' -o tsv)
$gamle
if (-not ($gamle -match 'fskjema\.no')) { throw 'Fant ikke prods redirect-URI-er. Stopper, ellers ville de blitt overskrevet.' }
$alle = @($gamle) + $NY | Where-Object { $_ } | Select-Object -Unique
$arg = @('ad', 'app', 'update', '--id', $APPID, '--web-redirect-uris') + $alle
az @arg
az ad app show --id $APPID --query 'web.redirectUris' -o tsv
```

Lista skal ha prods URI-er, `gentle-pebble-…` og den nye. Står den nye der
fra før, endrer blokka ingenting.

**`SWA_URL`.** Lenker i e-post og flyt-callbacks bygges fra den:

```powershell
az functionapp config appsettings set --name $FA --resource-group $RG --settings "SWA_URL=https://pre.fskjema.no" --output none
```

**Prøv:** `https://pre.fskjema.no` i et privat vindu, logg inn, og
`/api/ping` skal melde `offentligAdresse` `https://pre.fskjema.no`.

Standardadressen (`gentle-pebble-…`) virker fortsatt og er den «Deploy v3»
verifiserer mot — opplastingen melder alltid standardadressen. Redirect-URI-en
for den står derfor igjen.

### Kontroll

| Hva | Forventet |
|---|---|
| `https://pre.fskjema.no/api/ping` | `miljø` er `preview`, `offentligAdresse` er `https://pre.fskjema.no` |
| Administrasjon → Jobber | «Ingen timer i dette miljøet — bruk «Kjør nå»» på alle jobbene. **Står det «Timer i appen», er `MILJO` feil: stopp appen** (`az functionapp stop --name $FA --resource-group $RG`) før natta, ellers går utsending og backup dobbelt |
| Logg inn som en som ikke er admin | Siden for avvist tilgang |
| Administrasjon → System | Lagringen peker på prod-kontoen, og `MILJO` er `preview` |
| Skjemaoversikten | De samme skjematypene som i prod |

### Når en ny flyt skal prøves

Bytt bare den ene flyt-URL-en på preview, prøv, og bytt prod når den er god:

```powershell
az functionapp config appsettings set --name $FA --resource-group $RG --settings "VARSLING_FLOW_URL=<adressen til den nye flyten>" --output none
```

Den nye flyten må godta kall fra samme identitet som prod (`mi-skjema-3-prod`,
`FLYT_AUTH=entra`), og tåle `miljø: "preview"` i kallet.

## Kilder

- [API support in Azure Static Web Apps with Azure Functions](https://learn.microsoft.com/en-us/azure/static-web-apps/apis-functions)
- [az staticwebapp](https://learn.microsoft.com/en-us/cli/azure/staticwebapp)
- [Bring your own functions](https://learn.microsoft.com/en-my/azUre/static-web-apps/functions-bring-your-own)
- [Using Bicep to link external APIs to environments in Azure Static Web Apps](https://dev.to/oscarvantol/using-bicep-to-link-external-apis-to-environments-in-azure-static-web-apps-3jd4)
- [Azure Functions deployment slots](https://learn.microsoft.com/en-us/azure/azure-functions/functions-deployment-slots)
- [Azure Functions Flex Consumption plan hosting](https://learn.microsoft.com/en-us/azure/azure-functions/flex-consumption-plan)
