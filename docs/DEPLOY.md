# Deploy og engangsoppsett

## Gangen i en endring

Fra en endring er skrevet til den står i dev. Dette er den daglige
arbeidsflyten; alt under «Første oppsett» er engangsarbeid.

> **Pilot er lagt ned (30.11.2026).** Der det står pilot under, er det
> historikk: miljøene er v3-dev og v3-prod.

**1. Endringen skrives** på en egen gren (`claude/...`).

**2. Testene kjøres lokalt:** `node scripts/kjor-tester.js --uten-pakker`.
Nye tester kjøres også i FEIL retning — koden brytes med vilje for å se at
testen faktisk slår ut. En test som ikke er prøvd i begge retninger, er ikke
prøvd.

**3. Commit og push til grenen. Ingenting skjer i GitHub her.** Verken CI
eller deploy lytter på push til en annen gren enn `main`.

**4. Pull request opprettes.** Nå starter **CI**, og bare CI:

- `npm ci` i `api/`, så `npm test`
- `node scripts/kjor-tester.js --uten-pakker` — samme betingelse som
  deploy-steget, for å fange en test som drar inn en npm-pakke
- `node scripts/build-config.js development`

**5. PR-en leses og merges.** Dette er porten. Ingen deploy skjer før noen
har bestemt seg.

**6. Merge = push til `main`.** Én arbeidsflyt starter: **CI** igjen, på
merge-commiten. Den overlapper nesten helt med runde 4, men fanger tilfellet
der `main` har flyttet seg siden PR-en ble bygget.

**Ingen deploy skjer av seg selv.** Pilot deployet automatisk ved push fram
til 22.10.2026. Testingen foregår nå på dev, og pilot brukes lite — men
miljøet har fortsatt ekte flyter og ekte e-postutsending, så en automatisk
utrulling dit ruller ut halvferdig arbeid i et miljø ingen ser på.

**7. Deploy kjøres manuelt**, fra Actions-fanen:

| Miljø | Arbeidsflyt | Bekreftelse |
|---|---|---|
| v3-dev | **Deploy v3 (dev, prod eller preview)**, `miljo = dev` | — |
| v3-prod | **Deploy v3 (dev, prod eller preview)**, `miljo = prod` | Godkjenning på GitHub-miljøet `prod` |
| preview | **Deploy v3 (dev, prod eller preview)**, `miljo = preview` | Det GitHub-miljøet `preview` krever |

**Deploy v3** (`deploy-v3.yml`, fra 28.11.2026) har to valg: miljøet, og en
bryter for om API-et skal med. Frontenden rulles alltid ut. Token og Function
App følger av miljøet, og API-et og frontenden kommer fra samme commit.
Etterpå sjekkes `/js/config.js` og `/api/ping` mot commiten.

Den er eneste deploy-vei fra 30.11.2026. «Deploy frontend til dev-SWA»,
«Deploy API til Function App» og «Deploy prod eller pilot» er slettet. Den
siste var også tilbakeveien til v2-prod; den finnes i git-historikken (se
«Tilbakevei» i `KOKEBOK-PROD-V3.md`). Ved siden av står bare
«Videresending på v2-prod (gentle-dune)», som ruller ut videresendingssiden.

Deployen gjør, i denne rekkefølgen:

- henter koden, setter opp Node 22
- `node scripts/kjor-tester.js` — **uten** `npm ci`, så testene kjører uten
  `node_modules`. Røde tester her stopper utrullingen
- `node scripts/build-config.js <miljø>` — bygger `frontend/js/config.js` og
  `staticwebapp.config.json` for miljøet
- ruller ut API-et til Function App-en (hvis bryteren er på), så frontenden
  til SWA-en
- verifiserer at `/js/config.js` — og med API-et, `/api/ping` — bærer riktig
  commit

**8. Endringene er deployet dit du valgte.**

### Ingen preview-miljøer per PR

SWA-actionen kan lage et preview-miljø ved hver `pull_request`-hendelse og
rive det ned ved `closed`. Fram til 18.09.2026 gjorde den det, og ingen åpnet
dem: arbeidsflyten er å merge og teste på pilot, så hver PR bygget et miljø
som ble revet ned minutter senere.

Triggeren er fjernet. Azures egen genererte workflow HAR den, så
regenererer noen fila, kommer den tilbake av seg selv —
`api/test/arbeidsflyter.test.js` slår ned på det.

Dette gjelder **bare** preview per PR. Å prøve en ny funksjon eller en endret
flyt mot ekte brukere og data i prod-tenanten gjøres i **preview** — en egen
stabel med egne innstillinger (`docs/FORSLAG-PREVIEW-MILJO.md`). Det navngitte
preview-miljøet i den slettede `deploy-prod.yml` hadde samme formål, men delte
API-et med prod.

### Når deployen ikke kjører, eller ryker

`paths-ignore` hopper over deploy for rene `.md`- og `docs/`-endringer.
Berører en commit både kode og dokumentasjon, kjører deployen som normalt.

Ryker deployen, ligger commiten fortsatt i `main`, men miljøet har gammel
kode. Da kjøres **Run workflow** fra Actions-fanen på nytt. Den knappen er også
den du bruker når en innstilling er endret i Azure og deployen skal kjøres om
igjen uten en ny commit. Ingen deploy starter av seg selv.

### Skal grenen slettes etter merge?

**Ja — når PR-en er merget og ingenting er pushet til grenen etterpå.**

En gren som blir liggende, blir liggende BAK `main`. Neste endring må da
rebases først, og glipper det, kan commits som ikke er merget bli skrevet
over. Slettes grenen, starter neste arbeid fra `main` av seg selv, og hele
den fella forsvinner.

Unntaket er verdt å kjenne: det hender at en commit pushes til grenen ETTER
at PR-en ble opprettet, og da er den ikke med i mergen. Skjedde 18.09.2026 —
PR #35 ble merget på én commit mens den neste allerede lå på grenen. Slettes
grenen der, er den commiten foreldreløs.

To måter å være trygg på:

- PR-siden sier hvilken commit som ble merget. Er den ikke den øverste på
  grenen, ligger det noe der som ikke er med.
- GitHub tilbyr **Restore branch** på den mergede PR-en i lang tid etterpå,
  så en for tidlig sletting er ikke endelig.

## Første oppsett i Azure

### 1. Ressursgruppe

Bruk eksisterende `FHS-skjema` (Norway East eller West Europe).

### 2. Storage-konto

- Navn: `stfhsskjemapilot` (må være globalt unikt — bruk suffix hvis opptatt)
- SKU: Standard LRS
- Region: matcher ressursgruppa
- Kryptering: standard (Microsoft-managed keys)

### 3. Key Vault

- Navn: `kv-fhsskjema-pilot` (må også være globalt unikt)
- Region: matcher ressursgruppa
- Purge protection: **på** (kan ikke skrus av senere — vurder for pilot)
- RBAC-basert access (ikke access policies)

### 4. Application Insights

- Navn: `ai-fhsskjema-pilot`
- Ressurstype: Application Insights (klassisk eller workspace-basert)

### 5. Static Web App

- Navn: `swa-fhsskjema-pilot`
- **Plan: Standard (~$9/mnd)** — Free-plan støtter IKKE Managed Identity, custom Entra-registrering eller egendefinerte roller basert på Entra-grupper. Free duger kun til statisk hosting med SWA sin delte auth-provider.
- Region: **West Europe** (SWA støttes ikke i Norway East)
- Deployment source: GitHub → `jachrist/skjema-swa`
- Branch: `main`
- Build presets: Custom
  - App location: `frontend`
  - Api location: `api`
  - Output location: (tom)

**Standard-planens fordeler vi bruker:**
- System-assigned managed identity mot Storage og Key Vault (ingen connection strings i env)
- Custom AAD-registrering med `clientSecret` — låser innlogging til én tenant
- Egendefinerte roller (`admin`) kan tildeles via Entra-grupper (ikke bare per-bruker)
- Private endpoints (senere aktivering)

**Oppgrader fra Free til Standard:** SWA-ressurs → **Hosting plan** → velg Standard → Apply. Kan gjøres uten downtime.

Etter opprettelse (og oppgradering til Standard):
- Slå på **system-assigned managed identity** under Identity
- Under IAM på storage-kontoen: gi MI'en `Storage Table Data Contributor` + `Storage Blob Data Contributor`
- Under IAM på Key Vault: gi MI'en `Key Vault Secrets User`
- Under Environment variables: sett `STORAGE_ACCOUNT_NAME`, `KEYVAULT_NAME`, `ADMIN_UPNS`, `AAD_CLIENT_ID`, `AAD_CLIENT_SECRET`, `MILJO`
- Under Configuration: legg til hver nøkkel fra `config/env.<miljø>.json`.
  `{"keyvault": "navn"}` betyr at verdien hentes fra Key Vault og limes inn
  som **klartekst** — SWA løser ikke `@Microsoft.KeyVault(...)` i app settings
  (unntaket er auth-sertifikatet, som plattformen henter selv).
  `api/test/env-inventar.test.js` holder lista komplett

### 6. Entra ID app-registrering (for auth)

- Navn: `swa-fhsskjema-pilot-auth`
- Supported account types: single tenant
- Redirect URI: `https://<swa-navn>.<random>.azurestaticapps.net/.auth/login/aad/callback`
- Etter opprettelse:
  - Kopier `Application (client) ID` → sett som `AAD_CLIENT_ID` i SWA Environment variables
  - Under **Certificates & secrets** → New client secret → kopier verdien → sett som `AAD_CLIENT_SECRET` i SWA Environment variables (kun synlig én gang!)
  - Under **Authentication**: slå på `ID tokens` under Implicit grant
- Oppdater `staticwebapp.config.<miljø>.json` (pilot eller prod — rot-fila er
  generert og ikke i repoet): legg tilbake `auth`-blokken med:
  ```json
  "auth": {
      "identityProviders": {
          "azureActiveDirectory": {
              "registration": {
                  "openIdIssuer": "https://login.microsoftonline.com/<TENANT-ID>/v2.0",
                  "clientIdSettingName": "AAD_CLIENT_ID",
                  "clientSecretSettingName": "AAD_CLIENT_SECRET"
              }
          }
      }
  }
  ```
- Bytt `<TENANT-ID>` med faktisk tenant-ID (fra Entra ID overview i portalen)

### 7. GitHub-side

- Legg til environment `production` i repo settings → Environments
- Sett required reviewer på `production`-environment
- Legg til secret `AZURE_STATIC_WEB_APPS_API_TOKEN` (hentes fra SWA → Manage deployment token)
- Legg til environment variable `SWA_URL` = `https://<swa-navn>.<random>.azurestaticapps.net`
- Legg til secret `SCHEDULER_KEY` (samme verdi som i KV-secret `scheduler-key`)
- Aktiver Dependabot alerts + secret scanning + push protection under Security

## Endepunkt-URLer

- Frontend: `https://<swa-navn>.<random>.azurestaticapps.net/`
- API: `https://<swa-navn>.<random>.azurestaticapps.net/api/*`
- Auth: `https://<swa-navn>.<random>.azurestaticapps.net/.auth/*`

## Test at kjeden virker

Etter første deploy:

1. Åpne `/` — skal vise "Ikke innlogget"
2. Klikk "Logg inn" — Entra ID-flyt starter, redirect tilbake
3. Klikk "Test /api/ping" — skal returnere JSON med tid
4. Klikk "Test /api/hello-storage" — skal skrive én rad + én blob, deretter lese tilbake

Feiler et lagringsoppslag med `Lagring er ikke konfigurert: …`, sier meldingen
selv hvilken av de to veiene som mangler sin verdi: `STORAGE_CONNECTION_STRING`
(pilot og prod) eller `STORAGE_ACCOUNT_NAME` (dev, der lagringen går på managed
identity). Feiler det med `AuthorizationPermissionMismatch` på MI-veien, mangler
identiteten en **datarolle** — `Storage Table Data Contributor` og
`Storage Blob Data Contributor`. `Contributor` er ikke en av dem.

Feiler en backup-NEDLASTING med at delegeringsnøkkelen ikke kan utstedes,
mangler identiteten `Storage Blob Delegator` — en fjerde rolle, og den eneste
som bare SAS-signeringen trenger. Lesing og skriving kan være grønne mens den
er rød.

## Rollout til brukere

- Under SWA → Role management: tildel `admin`-rolle til admin-brukere
- Andre brukere er automatisk `authenticated` etter innlogging

## Dual-tenant-oppsett (pilot + prod)

Under utviklings- og testperioden kjører **pilot-tenanten** som
test/utviklingsmiljø. Prod-tenanten opprettes separat og deployes
manuelt når bruker- og aksepansetest er godkjent på pilot.

### Workflows

- **`.github/workflows/deploy-prod.yml`** — «Deploy prod eller pilot».
  *Slettet 30.11.2026 sammen med pilot; erstattet av `deploy-v3.yml`.*
  Trigges kun manuelt. `miljo` velger tenant, og bekreftelsen må stemme med
  valget: `DEPLOY-PROD` eller `DEPLOY-PILOT`. Bygger med
  `env.<miljø>.json`.

  De to var egne filer til 22.10.2026. Forskjellen var fem konstanter —
  environment, config-miljø, token-hemmelighet, bekreftelsesord og om API-et
  rulles ut som managed functions — og ellers var de like. To filer som
  skiller seg i konstanter er duplisering: den ene ville før eller siden
  fått en rettelse den andre ikke fikk.

Samme koden deployes til begge tenanter. Kun `config/env.<miljø>.json`
og GitHub secret for deployment-token skiller dem.

### Sette opp prod-tenant

> **Dette avsnittet er planen fra før prod fanst, og virkeligheten avvek
> fra den på to punkter.** Navnene under er rettet 18.10.2026 etter å ha lest
> `staticwebapp.config.prod.json`, der auth-sertifikatet hentes gjennom en
> Key Vault-referanse *plattformen* løser ved oppstart — altså den ene
> forekomsten som ikke kan være feil uten at innloggingen i prod er nede.
> `api/test/keyvault-navn.test.js` låser vault-navnet nå. Ressursgruppa under
> er IKKE verifisert.

1. **Repeter Azure-oppsett** (steg 1–5 over) med prod-navn:
   - Ressursgruppe: `FHS-skjema-prod` *(ikke verifisert — les den av i portalen)*
   - Storage: `stfhsskjemaprod`
   - Key Vault: **`fhs-kv-01`** — en sentral vault som fanst fra før. Planen
     her sa en egen vault per miljø; det ble ikke gjort
   - Application Insights: `ai-fhsskjema-prod`
   - SWA (Standard-plan): `swa-fhsskjema-prod`
2. **Managed Identity + rolletildelinger** — samme som pilot,
   pluss **`Key Vault Certificate User`** og **`Key Vault Secrets User`**
   for sertifikat-basert AAD-auth (se «Sertifikat-oppsett for prod» under).
3. **Entra app-registrering** for prod — kan levere sertifikat-basert
   client credential (ingen ClientSecret nødvendig). Se
   «Sertifikat-oppsett for prod» under.
4. **Sett env-vars i prod-SWA Configuration** — samme sett som pilot,
   men med prod-verdier:
   - `STORAGE_CONNECTION_STRING`
   - `AAD_CLIENT_ID` / `AAD_CLIENT_SECRET`
   - `ADMIN_UPNS`
   - `SWA_URL` (viktig for varsling-lenker!)
   - `FS_*`, `VARSLING_FLOW_URL`, `OTP_FLOW_URL`, `SP_LISTE_FLOW_URL`
   - `OTP_HMAC_KEY`, `FLOW_CALLBACK_KEY`, `SCHEDULER_KEY`, `HASH_SALT`
5. **Kopier deployment-token** fra prod-SWA Overview → Manage
   deployment token → legg som GitHub repo secret
   `AZURE_STATIC_WEB_APPS_API_TOKEN_PROD`.
6. **Fyll ut `config/env.prod.json`** med prod-verdier (STORAGE_ACCOUNT_NAME,
   KEYVAULT_NAME, ADMIN_UPNS).
7. **Opprett GitHub Environment "prod"** (repo Settings → Environments)
   med required reviewer for ekstra godkjenning før deploy kjører.
8. **Trigger prod-deploy** fra Actions-fanen → "Deploy prod" → Run workflow
   → skriv `DEPLOY-PROD` som bekreftelse.

### Cutover fra legacy

Når prod-tenanten er oppe og bruker-/aksepansetestet:

1. Kjør migreringsscript (`scripts/migrer/`) fra legacy-storage til
   prod-storage (Skjemadefinisjoner, Skjemaer, Kryptonokler, vedlegg-blobs).
2. Verifiser at PA-flyter (varsling, OTP, SP-liste) peker riktig for prod.
3. Kommuniser ny URL til brukere.
4. Behold legacy-appen i lese-modus en periode som fallback.
5. Etter stabiliseringsperiode: dekommisjoner legacy.

### Miljø-alias

`build-config.js` godtar disse miljø-navnene:

- `dev` — leser `env.dev.json` (v3-dev)
- `pilot` — leser `env.pilot.json` (v2-dev)
- `prod` — leser `env.prod.json` (v3-prod, og frontend til v2-prod)
- `lokal` — for lokal utvikling

`production` og `development` avvises. Begge rutet til pilot, og begge lignet
på et annet miljø — `production` er `MILJO` på v2-prod.

Ved hvert bygg kopieres også `staticwebapp.config.<miljø>.json` →
`frontend/staticwebapp.config.json`, som er den SWA faktisk leser, og til en
kopi i roten til lokal referanse. Begge kopiene er gitignorert; kildene er
miljøvariantene. Pilot bruker ClientSecret, prod bruker sertifikat-referanse.

## Pålogging på pilot fra utviklingstenanten

Pilot/dev logget opprinnelig inn mot pilot-tenanten
(`e4fcc393-7190-4d3d-a38d-fa6429f870f3`). Testbrukerne der er syntetiske og
**uten lisenser**, så de har hverken postboks, Teams-medlemskap eller noe
annet som krever lisens — epostutsending, teamoppslag og varsling kunne
derfor ikke testes ende-til-ende.

Pilot bruker derfor nå utviklingstenanten `jccodevel.onmicrosoft.com`
(`02ff6bc3-07c5-4ed5-835e-5c68c26ab8eb`) som identitetsleverandør. SWA-en
ligger fortsatt i pilot-tenanten — en Static Web App trenger ikke å være i
samme tenant som app-registreringen den logger inn mot. **Prod er urørt**;
den leser `staticwebapp.config.prod.json` med sin egen issuer.

### Engangsoppsett

1. **App-registrering i utviklingstenanten** (krever bare Entra ID, ingen
   Azure-subscription):
   - Navn: `swa-fhsskjema-pilot-auth`
   - Supported account types: **single tenant**
   - Redirect URI (Web): `https://<swa-navn>.<random>.azurestaticapps.net/.auth/login/aad/callback`
   - **Authentication** → slå på `ID tokens` under Implicit grant
   - **Certificates & secrets** → New client secret (verdien vises kun én gang)
2. **Sett nøklene i pilot-SWA-ens Configuration** (i pilot-tenanten):
   - `AAD_CLIENT_ID` = Application (client) ID fra den nye registreringen
   - `AAD_CLIENT_SECRET` = hemmeligheten fra steg 1
   - Restart SWA-en etterpå.
3. `openIdIssuer` i `staticwebapp.config.pilot.json` peker allerede på
   utviklingstenanten. Den trer i kraft ved neste deploy til pilot.

> Issuer-en skal **aldri** settes til `/common/` eller `/organizations/` —
> da er innlogging åpen for alle tenanter. `api/test/swa-config.test.js`
> feiler hvis det skjer.

### UPN-omlegging

Alle innlogginger får nye UPN-er (`@jccodevel.onmicrosoft.com`), og UPN er
nøkkelen overalt i løsningen. Rekkefølgen er viktig — **`ADMIN_UPNS` først**,
ellers står du uten admin-tilgang på pilot:

1. `ADMIN_UPNS` i pilot-SWA Configuration — legg inn de nye admin-UPN-ene
   *ved siden av* de gamle i overgangsperioden, og fjern de gamle først når
   innlogging med ny tenant er verifisert.
2. `Rollemedlemskap`-tabellen — roller per UPN.
3. Publikum og Eiere på skjematypene (settes i editoren).
4. `Teammedlemskap`-cachen — flyten som fyller den må hente fra
   utviklingstenanten for dev (se `docs/FLYTER.md`).
5. `GRAPH_TENANT_ID` / `GRAPH_CLIENT_ID` / `GRAPH_CLIENT_SECRET` hvis
   Graph-oppslag (SharePoint-backup) skal kjøre mot samme tenant.

Gamle FHS-testbrukere kan ikke logge inn på pilot etter omleggingen med
mindre de inviteres som gjester i `jccodevel` — og gjester tar ikke med seg
lisensene sine, så de får fortsatt ikke postboks eller teammedlemskap.

### Første innlogging etter en endring i Configuration

`admin`-rollen settes **én gang, ved innlogging**: SWA kaller `/api/roller-swa`
med kort tidsfrist og legger svaret inn i sesjonen. Rekker ikke kallet fram,
logges brukeren inn uten ekstra roller — uten feilmelding noe sted.

Å endre en app setting restarter Functions-appen. Den første innloggingen etter
en restart treffer derfor en kald app, og kaldstarten er ofte tregere enn
fristen. Utslaget er at `/admin.html` er stengt selv om `ADMIN_UPNS` er helt
riktig; `/api/whoami` svarer samtidig `erAdmin: true`, fordi den leser samme
env-var uten å gå via rollekallet.

Så etter hver endring i Configuration:

1. Kall `/api/ping` til den svarer med én gang — da er appen varm.
2. `/.auth/logout` (ikke bare lukk fanen — auth-cookien bærer de gamle rollene).
3. Logg inn på nytt.

Diagnosen, hvis rollen fortsatt mangler — `erAdmin: true` fra `/api/whoami`
mot `userRoles` i `/.auth/me` skiller verdien fra rollekallet, og i
Application Insights viser

```kusto
requests
| where url contains "roller-swa"
| project timestamp, resultCode, duration, success
| order by timestamp desc
```

om kallet i det hele tatt kom fram. Ingen rader betyr at `rolesSource` ikke er
i kraft; høy `duration` eller feilkode betyr kaldstart.

Hvor du finner Application Insights, hva Live metrics er, og hvorfor en
manglende `traces`-linje ikke beviser noe: `docs/LOGGING.md`.

Merk at et eksternt kall mot `/api/roller-swa` svarer **404**. Plattformen
skjermer ruter som er satt opp som `rolesSource`, så 404 der betyr at ruten
er gjenkjent — ikke at funksjonen mangler.

### Lisensgrense

Utviklingstenanten har **23 ledige lisenser**. Antall testbrukere må derfor
holdes under det taket — de syntetiske brukerne fra pilot-tenanten skal
*ikke* kopieres over én-til-én. Velg et minimumsutvalg som dekker rollene
som faktisk testes:

- 1–2 administratorer (`ADMIN_UPNS`)
- 1 skjemaeier per skjematype som testes
- 2–3 behandlere, fordelt på de teamene som brukes i teammedlemskap-testen
- 2–3 ordinære innsendere
- 1 bruker uten roller (negativ test på tilgang)

Eksterne innsendere trenger ingen lisens — de går via engangskode/OTP og
skal testes med en adresse utenfor tenanten.

`scripts/opprett-testbrukere.ps1` oppretter nøyaktig dette utvalget. Det
verifiserer først at du er logget inn i riktig tenant (domenet må være
verifisert der), teller ledige seter før det oppretter noe, og er idempotent
— en bruker som finnes fra før hoppes over. Engangspassordene skrives ut én
gang og lagres ikke.

```powershell
az login --tenant 02ff6bc3-07c5-4ed5-835e-5c68c26ab8eb --allow-no-subscriptions
.\scripts\opprett-testbrukere.ps1 -Domene jccodevel.onmicrosoft.com -VisLisenser
.\scripts\opprett-testbrukere.ps1 -Domene jccodevel.onmicrosoft.com -TorrKjor
.\scripts\opprett-testbrukere.ps1 -Domene jccodevel.onmicrosoft.com
```

## Sertifikat-oppsett for prod

Prod-tenanten bruker **sertifikat-basert AAD-auth** i stedet for
ClientSecret. Dette matcher sikkerhetsprofilen til app-registreringen
`fhs-adminskjema-api` og krever ingen roterende passord.

Referanse:
[Custom certificate for Azure AD in SWA](https://learn.microsoft.com/en-us/azure/static-web-apps/authentication-custom?tabs=aad#custom-certificate)

### Forutsetning

- **ID-token må være slått på.** Entra ID → App registrations → appen →
  **Authentication** → *Implicit grant and hybrid flows* → huk av
  **«ID tokens (used for implicit and hybrid flows)»**.

  SWA bruker hybrid flow (`response_type=code+id_token`). Uten dette avviser
  Entra hver eneste innlogging med

  ```
  AADSTS700054: response_type 'id_token' is not enabled for the application
  ```

  Feilen kommer fra Entra, ikke fra SWA, så den ser ut som noe galt med
  redirect-URI-en. Det er den ikke. Slår gjennom umiddelbart, uten deploy.
- App-registrering i prod-tenanten med sertifikat-basert client credential
  (thumbprint registrert som Certificate på app-en i Entra ID)
- Sertifikat-filen (PFX med private key) tilgjengelig, eller admin
  laster opp direkte til vår prod-KV

### Steg-for-steg

1. **Last opp sertifikatet til prod-KV som Certificate** (ikke Secret).
   Bruker portal-UI eller CLI:
   ```
   az keyvault certificate import \
     --vault-name fhs-kv-01 \
     --name authapi \
     --file <sti>/certificate.pfx \
     --password <pfx-passord>
   ```
2. **Aktiver system-assigned Managed Identity på SWA** (kan gjøres via
   portal → Identity → System assigned → On).
3. **Tildel MI følgende KV-roller:**
   - `Key Vault Certificate User` — for å lese sertifikatet
   - `Key Vault Secrets User` — for å lese secret-representasjonen KV
     lager automatisk for hvert sertifikat
4. **Sett env-var `AAD_CLIENT_ID`** i SWA Configuration = Client ID fra
   app-registreringen.
5. **Fyll ut `staticwebapp.config.prod.json`** i repo — bytt ut
   placeholderene:
   - `<PROD_TENANT_ID>` → prod-tenant sin ID (fra app-registrering-info)
   - `<PROD_KV_NAME>` → `fhs-kv-01`
   - `<CERT_NAME>` → `authapi`

   Dette er gjort. Fila i repoet bærer den ferdige referansen
   `.../certificates/authapi/`, og `api/src/lib/nokkelkalender-storage.js`
   forteller en administrator det samme. Sertifikatnavnet sto som
   `fhs-adminskjema-cert` her til 18.10.2026 — samme feilklasse som
   vault-navnet, i samme kommando.
6. **Commit og push** — pilot-deploy trigges automatisk (ingen effekt
   siden pilot-config er separat).
7. **Trigger prod-deploy** manuelt fra Actions-fanen.

### Verifikasjon

- Åpne prod-SWA-URL i inkognito
- Skal redirecte til Entra-login på prod-tenant
- Etter innlogging: `.auth/me` skal returnere `identityProvider: "aad"`
  med `userDetails` = UPN

### Feilsøking

Hvis auth feiler:
- Sjekk at MI har begge KV-roller (Certificate User + Secrets User)
- Sjekk at sertifikatet i KV har private key (må importeres som PFX,
  ikke bare public-cert)
- Sjekk at thumbprint i app-registreringen matcher sertifikatet i KV
- Sjekk at Application ID URI matcher redirect URI konfigurert på
  app-registreringen: `https://<swa-url>/.auth/login/aad/callback`


## Prøv innloggingen før produksjon

Auth-oppsettet i prod har aldri vært i drift: `staticwebapp.config.json` ble
aldri lest før 02.09.2026 (se `scripts/build-config.js`). Første prod-deploy
etter det tar i bruk sertifikat-basert innlogging, egen rollekilde og 29
ruteregler samtidig. Går noe galt der, kommer **ingen** inn i grensesnittet.

Derfor: kjør den samme koden i et navngitt preview-miljø først.

```
Actions → Deploy prod → Run workflow
  bekreft:  DEPLOY-PROD
  preview:  test          ← tomt felt = produksjon
```

Miljøet opprettes av kjøringen; ingenting settes opp på forhånd. Det ligger på
**samme SWA-ressurs** som produksjon og arver app settings derfra — også
Key Vault-referansen til sertifikatet. Innloggingen som testes der er altså den
samme som produksjon vil bruke, ikke en tilnærming.

URL-en blir `<navn>-<hash>-test.<region>.<slice>.azurestaticapps.net` — altså
produksjonens vertsnavn med `-test` limt på **det første leddet**, og med
region- og slice-ledd etterpå:

```
prod:     https://gentle-dune-00a313603.7.azurestaticapps.net
preview:  https://gentle-dune-00a313603-test.westeurope.7.azurestaticapps.net
```

Ikke gjett på den. Deploy-kjøringen skriver den ferdige URL-en både i
sammendraget og i loggen fra «Build And Deploy» (`Visit your site at:`) —
bruk den.

> **`ERR_CERT_COMMON_NAME_INVALID` betyr at du er på feil URL, ikke at
> deployen feilet.** Setter du `-test` etter slice-leddet i stedet
> (`gentle-dune-00a313603.7-test.azurestaticapps.net`), finnes ikke navnet.
> Det treffer da et vilkårlig SWA-endepunkt via jokeroppslaget i DNS, og
> sertifikatet der (`*.azurestaticapps.net`) dekker bare ett ledd — ikke to.
> Nettleseren stopper på sertifikatet før den rekker å si «finnes ikke».


**To ting må være på plass i app-registreringen først:**

1. **ID-token slått på** — Authentication → *Implicit grant and hybrid flows*.
   Mangler den, får du `AADSTS700054` uansett hvor redirect-URI-en peker. Se
   «Sertifikat-oppsett for prod» nedenfor.
2. **Preview-vertsnavnet som redirect-URI**, ved siden av produksjonens.

```
https://<navn>-<hash>-test.<region>.<slice>.azurestaticapps.net/.auth/login/aad/callback
```

Uten den avviser Entra innloggingen i preview-miljøet — og bare der. Det er en
forventet feil, ikke et tegn på at oppsettet er galt.

> **En allerede innlogget tester hjelper ikke.** Redirect-URI-en valideres ved
> HVER autorisasjonsforespørsel, uavhengig av sesjon — en aktiv Entra-sesjon
> sparer bare passordpromptet, selve OAuth-runden skjer likevel.
>
> Og SWA-sesjonscookien er bundet til vertsnavnet. Preview har et annet
> vertsnavn enn produksjon, så den som er innlogget i prod er ikke innlogget i
> preview: hen sendes til Entra, og da er vi tilbake til redirect-URI-en.

**Bruk samme preview-navn hver gang.** `preview`-feltet i workflowen bestemmer
vertsnavnet, så velger du «test» konsekvent, blir adressen stabil og trenger
bare registreres én gang. Et nytt navn gir et nytt vertsnavn og en ny runde i
app-registreringen — det er den eneste grunnen til at dette oppleves som
tungvint.

### Hva som skal sjekkes

| | Forventet |
|---|---|
| Innlogging | Kontovelger fra prod-tenanten, ikke `/common/` |
| `/admin.html` som admin | Kommer inn |
| `/admin.html` som ikke-admin | «Ingen tilgang»-siden, ikke Microsofts 403 |
| Forsiden | Skjemavelgeren, ikke «Mangler skjematype_id» |
| `/api/system/info` | `MILJO` = prod, `AAD_CLIENT_SECRET` merket som utenfor miljøet |

Virker alt, kjør samme workflow på nytt med tomt `preview`-felt.

### Hvis produksjon likevel låser seg

De fleste feilene ligger utenfor deployen — feil `AAD_CLIENT_ID`, manglende
Key Vault-rolle på SWA-ens managed identity, uregistrert redirect-URI,
sertifikat ikke lastet opp i Entra. Alt dette rettes i portalen uten ny
deploy, og slår gjennom i løpet av et par minutter.

Trengs likevel en tilbakerulling: SWA har ingen angreknapp, så det gjøres ved å
deploye forrige commit. Lag taggen **før** deployen, ikke etter:

```bash
# SHA-en fra Actions → Deploy prod → siste vellykkede kjøring
git tag prod-siste-gode <sha> && git push origin prod-siste-gode
```

Kjør så workflowen med taggen valgt som branch i stedet for `main`.

Merk at cron-jobbene, ekstern innsending via OTP og PA-flytene inn mot appen
går på anonyme ruter. De fortsetter å virke selv om ingen kommer inn i
grensesnittet — backup stopper altså ikke.
