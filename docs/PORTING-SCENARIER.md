# Porting-scenarier — Ubuntu og lukket MS-miljø

Notat om hva som må endres for å flytte FHS Skjema til to andre plattformer:

1. **Ren Ubuntu**: ingen Microsoft-avhengigheter.
2. **Lukket Microsoft-miljø**: Windows Server og AD on-prem, uten Azure-sky og
   uten internett.

| | |
|---|---|
| Første versjon | 26.10.2026, da løsningen var en pilot på SWA Managed Functions |
| Oppdatert | 17.12.2026, mot v3 i drift (dev, prod og preview) |
| Formål | Grunnlag for å diskutere scenariene. Ingen av dem er besluttet |

Tallene i notatet (tabeller, filer, jobber) er telt i koden 17.12.2026. De
endrer seg med koden. Anslagene i ukesverk er grove, og de er ment for å
sammenligne scenariene med hverandre, ikke for å planlegge etter.

## Hva er endret siden første versjon

Første versjon beskrev piloten. Siden da er løsningen satt i drift, og flere
av forutsetningene er endret. Det meste trekker i samme retning: **flere
Microsoft-avhengigheter, men hver av dem står fortsatt i én modul.**

| Område | 26.10.2026 | 17.12.2026 |
|---|---|---|
| Kjøremiljø | SWA Managed Functions (pilot, v2-prod) | SWA lenket til en frittstående Function App per miljø (v3). Pilot og v2 er lagt ned 30.11.2026 |
| Miljøer | pilot og prod | dev, prod og preview (preview mot de ekte prod-dataene, bare admin) |
| Tilgang til lagring | Tilkoblingsstreng med kontonøkkel | Brukertildelt managed identity. Tilkoblingsstrengen finnes bare lokalt (Azurite). Valget står i `lib/lagringsvalg.js` |
| SAS-lenker | Signert med kontonøkkel | Signert med en delegeringsnøkkel fra identiteten (`lib/blob.js`) |
| Bakgrunnsjobber | Cron-workflows i GitHub Actions | 13 timere i Function App-en (`lib/jobber.js`). Workflows slettet |
| Hemmeligheter | Lest fra Key Vault i koden (`lib/keyvault.js`) | Key Vault-referanser som plattformen løser. `lib/keyvault.js` er død kode |
| Admin | `ADMIN_UPNS` | Entra-rollen `Skjema.Admin` ved innlogging (`adminVedInnlogging()`), med `ADMIN_UPNS` i en overgang. Rolleeiere (`lib/rolleeier.js`) |
| FS-data | Direkte fra FS (GraphQL) | FS selv eller FHSMasterdata (`FS_KILDE`), lest med identiteten mot en annen lagringskonto |
| HR-data | Ingen | Ansatte og enheter fra FHSMasterdata (`HrAnsatte`, `HrEnheter`). Brukes av innsenders leder, felttypen Innsenderdata og masseutsending |
| Kall til flyter | `x-flow-key` | `x-flow-key` og et Entra-token fra identiteten (`FLYT_AUTH=entra`) |
| E-post | Via varslingsflyten | Via flyten, eller direkte via Graph (`EPOST_VEI=graph`, i drift i dev). Plan om å ta flytene inn i API-et (`VURDERING-FLYTER.md`). Logic Apps er prøvd og lagt bort |
| Backup | Via PA-flyt til OneDrive | Kryptert zip, lastet opp til SharePoint via Graph med sertifikat (`lib/graph-opplast.js`) |
| Eksterne brukere | OTP | OTP, sak-token og utsendingstoken (`lib/ekstern-auth.js`). Uavhengig av Entra |
| Nye integrasjoner | – | Power BI-kobling med token, AI-analyse (Anthropic-API-et), Teams/Planner/SharePoint-lister via flyter (`lib/m365-koblinger.js`), postnumre (Bring), land (SSB), stedsnavn (Kartverket) |
| Dokumentasjon | Bare i repoet | Bygges og serveres bak Entra (`/dokumentasjon/`) |

To påstander i første versjon holder ikke lenger, og er rettet her:

- **«Med Azure Stack Hub kjører piloten uendret».** Det gjaldt piloten med
  tilkoblingsstreng. Dagens løsning bruker managed identity, Entra-token mot
  flytene, Graph og Power Automate, og ingen av dem følger med Azure Stack Hub
  uten videre. Se del 2.
- **«Power Automate on-prem har begrenset connector-støtte».** Power Automate
  finnes ikke on-prem. I et lukket miljø må alt flytene gjør i dag, bygges i
  API-et eller erstattes av noe annet.

## Hvor avhengighetene sitter

Det viktigste for begge scenariene er uendret: **forretningslogikken er ren
Node.js, og plattformen sitter i et lite antall moduler.** Skjematyper,
behandling, vilkår, kryptering, kompakt format, PDF, Excel, rapporter og
datauttrekk bruker ingen plattform-SDK.

API-et har fire tredjepartsbiblioteker som ikke er Azure: `jszip`, `pdf-lib`
og `xlsx`, pluss Node sin egen `crypto`. Frontend er ren HTML/CSS/JS uten
byggsteg og uten rammeverk.

| Lag | Modul(er) | Avhengighet i dag | Omfang |
|---|---|---|---|
| Kjøremiljø | 47 filer i `api/src/functions/` | `@azure/functions` (`app.http`, `app.timer`) | Alle handlerne har samme form: `(request, context) → { status, jsonBody }` |
| Tabeller | `lib/storage.js`, `lib/lagringsvalg.js` | `@azure/data-tables`, managed identity | Rundt 30 tabeller. OData-filtre i 27 filer, batch-transaksjoner i 6 |
| Filer | `lib/blob.js` | `@azure/storage-blob`, SAS med delegeringsnøkkel | Fem containere: vedlegg, logoer, backup, AI-resultater og oppgavevedlegg |
| Innlogging, interne brukere | `lib/auth.js`, `staticwebapp.config.*.json` | SWA-innlogging mot Entra (`x-ms-client-principal`, `/.auth/*`) | `/.auth/*` brukes i 18 filer i frontend. 30 ruteregler gir deklarativ tilgang |
| Admin-rollen | `adminVedInnlogging()` i `lib/auth.js` | Entra-approllen `Skjema.Admin` | Én funksjon |
| Innlogging, eksterne | `lib/ekstern-auth.js`, `otp*.js`, `sak-token.js`, `utsending-token.js` | Ingen. HMAC-tokener med egne nøkler | Kan flyttes uendret, men trenger e-post |
| Token til plattformen | `lib/plattform-token.js` | Identitets-endepunktet i Function App-en | Brukes mot storage, Graph og flyter |
| Flyter | `lib/flyt-kaller.js` | Power Automate (åtte sentrale flyter, pluss én per behandlingssteg med `Flyt_url`) | Varsling, OTP-e-post, SharePoint-lister, Teams, Planner, team-synk, backup-kvittering |
| E-post | `lib/graph-epost.js` | Microsoft Graph `sendMail` | Én funksjon: `sendEnEpost` |
| Backup | `lib/graph-opplast.js`, `lib/backup*.js` | Graph mot SharePoint | Formatet er eget: kryptert zip med JSON per tabell |
| Masterdata | `lib/fs-fra-masterdata.js`, `lib/hr-fra-masterdata.js` | En annen lagringskonto (FHSMasterdata) | Leser tabeller. Kontrakten står i FHSMasterdata |
| FS direkte | `lib/fs-client.js` | FS sitt GraphQL-API på internett | Alternativ til masterdata |
| Offentlige API-er | `bring-postnummer.js`, `ssb-land.js`, `stedsnavn.js` | Bring, SSB, Kartverket | Referansedata, hentet av jobber |
| AI-analyse | `functions/ai-analyser.js` | Anthropic-API-et | Valgfri funksjon |
| Power BI | `functions/power-bi.js` | Ingen på serversiden: Power BI henter JSON med token | Klienten er Power BI |
| Hemmeligheter | app settings | Key Vault-referanser løst av plattformen | Koden leser bare miljøvariabler |
| Deploy | `.github/workflows/deploy-v3.yml` | GitHub Actions med Environments | Én workflow |

Det som gjør porting enklere enn tallene tilsier:

- **Lagringen går gjennom én inngang.** Tabeller og containere hentes fra
  `storage.js` og `blob.js`, og testene bytter ut lagringslaget gjennom de
  samme modulene. To unntak: `functions/mi-diagnose.js` lager egne klienter
  med vilje (den måler identiteten), og `skjema-forekomst-storage.js` og
  `functions/skjemaer.js` henter `odata` rett fra SDK-en i stedet for fra
  `storage.js`.
- **Backupformatet er plattformnøytralt.** En backup er en kryptert zip med én
  JSON-fil per tabell og filene i hver container (`lib/backup.js`). Den er
  allerede veien inn i et nytt lager: les zipen, skriv radene.
- **Eksterne brukere er ikke knyttet til Entra.** OTP og lenketokenene er
  HMAC med våre egne nøkler.
- **Koden leser bare miljøvariabler.** Hvor hemmelighetene kommer fra, er
  plattformens sak. `config/env.*.json` er en inventarliste over alle variablene.

Det som gjør det vanskeligere:

- **Tilgangsreglene står delvis i SWA-konfigurasjonen.** Rundt 30 ruteregler
  avgjør hvem som slipper inn før koden kjører. Utenfor SWA må de bli
  mellomvare, og ingen regel kan glemmes.
- **Tabellforespørslene er skrevet i OData.** Et nytt lager må enten forstå de
  samme filtrene, eller forespørslene i 27 filer må skrives om.
- **Flytene gjør mer enn e-post.** SharePoint-lister, Planner, Teams-kanaler,
  team-synk og direktemeldinger har ingen erstatning utenfor Microsoft 365.

## Del 1: Ren Ubuntu-plattform

All Microsoft-avhengighet fjernes. Kjernekoden beholdes; kjøremiljøet,
lagringen, innloggingen og integrasjonene byttes ut.

### Kjøremiljø

**Anbefalt: en adapter, ikke en omskriving av handlerne.** En tynn modul som
tilbyr `app.http(navn, { methods, route, handler })` og
`app.timer(navn, { schedule, handler })`, men registrerer rutene i **Fastify**
eller **Express** og timerne i **node-cron** eller systemd-timere. Da kan de
47 filene i `functions/` stå urørt.

- Forespørselsobjektet må ha samme form: `request.params`, `request.query.get()`,
  `request.headers.get()`, `request.json()`. Svaret er allerede et rent objekt.
- Timerne er allerede samlet i `lib/jobber.js`, med navn og schedule.
- Drift: Node.js som systemd-tjeneste, eller Docker Compose (nginx + API).
  Kubernetes bare hvis det trengs flere instanser. Da må jobbene kjøre på én
  av dem.

**Frontend:** nginx eller Caddy serverer `frontend/` statisk og sender `/api/*`
videre til Node. `scripts/build-config.js` lager fortsatt `config.js`.

### Innlogging og tilgang

**Bytt Entra med:**
- **Keycloak**: moden, og vanligst. Hovedkandidat.
- **Authelia** eller **authentik**: lettere, hvis bare web-innlogging trengs.
- **FreeIPA**: hvis LDAP og Kerberos også trengs til annen infrastruktur.

**Effekt:**
- `lib/auth.js` leser i dag en principal som SWA har lagt i en header. Ny
  vei: OIDC Authorization Code Flow i API-et (eller en proxy som
  `oauth2-proxy` foran), og en sesjonscookie. Resten av koden spør `auth.js`
  og merker ikke forskjellen.
- `/.auth/login`, `/.auth/logout` og `/.auth/me` må finnes, eller frontend
  endres i 18 filer. **Å etterligne de tre rutene er minst arbeid.**
- **Ruteregler:** de rundt 30 reglene i `staticwebapp.config.*.json` blir
  mellomvare. `api/test/swa-config.test.js` leser dem i dag; samme test kan
  kreve at mellomvaren har de samme reglene.
- **Admin:** `adminVedInnlogging()` leser en rolle i stedet for
  `Skjema.Admin`. Roller i Keycloak eller gruppe i LDAP.
- **Eksterne brukere:** uendret, men trenger SMTP for OTP-koden.

### Lagring

**Tabeller → PostgreSQL.** Én tabell per dagens tabell, med
`(partition_key, row_key)` som primærnøkkel og radene som JSONB. Det bevarer
datamodellen og gjør migreringen rett fram.

Det som krever arbeid:
- **OData-filtrene.** To veier:
  1. Et lite oversettelseslag fra OData-filtrene vi faktisk bruker, til SQL.
     Filtrene er enkle: likhet og sammenligning på nøkler og felter, `and`,
     `or`.
  2. Skrive om forespørslene i de 27 filene til et eget, lite spørre-API.
  Vei 1 er minst inngripende. Vei 2 gir renere kode over tid.
- **Batch-transaksjoner (6 filer):** blir SQL-transaksjoner.
- **Optimistisk låsing:** Table Storage bruker ETag. Postgres kan gjøre det
  samme med en versjonskolonne.
- SQLite er et alternativ for en liten installasjon, men samtidig skriving fra
  jobber og brukere taler for Postgres.

**Filer → MinIO** (S3-kompatibelt) eller lokalt filsystem.
- `lib/blob.js` er eneste inngang. SAS-lenkene blir presignerte URL-er i
  MinIO, eller en egen nedlastingsrute med tilgangssjekk på filsystem.

**Lagringsvalget:** `lib/lagringsvalg.js` svarer i dag på «managed identity
eller tilkoblingsstreng». Den blir stedet som velger Postgres og MinIO.

### E-post og varsling

- **E-post:** `sendEnEpost` i `lib/graph-epost.js` byttes mot nodemailer og
  SMTP (Postfix, eller en tjeneste som Mailjet eller Mailgun). Malene i
  `lib/epost-maler.js` er allerede ferdig HTML, uten flyt. Signaturen kan stå.
- **Varslingsflyten:** `VURDERING-FLYTER.md` planlegger allerede å ta
  e-posten inn i API-et. Med den gjennomført er resten av varslingen samme
  kall som over.
- **Teams, Planner og SharePoint-lister** har ingen motpart. Alternativer:
  Mattermost eller Matrix for meldinger, en webhook for oppgaver, og
  CSV-eksport eller direkte databasetilgang i stedet for lister. Skjematyper
  som bruker disse kanalene, må endres (`lib/m365-koblinger.js` lister dem).
- **Team-synk** forsvinner. Roller og grupper hentes fra katalogen i stedet.
- **SMS:** leverandør direkte (Sveve, LinkMobility), som HTTP-kall.

### Data inn

- **FS og HR:** FHSMasterdata er i dag en lagringskonto i Azure. Utenfor Azure
  blir den enten en database (Postgres) som jobben leser, eller filer
  (CSV/JSON) som legges et avtalt sted. Omformingen står i
  `fs-fra-masterdata.js` og `hr-fra-masterdata.js`, så bare lesingen endres.
- **FS direkte:** `lib/fs-client.js` virker uendret, så lenge det er
  internettilgang.
- **Postnumre, land og stedsnavn:** uendret med internett.

### Hemmeligheter og nøkler

- Koden leser bare miljøvariabler. Key Vault-referansene blir en `.env`-fil
  med riktige rettigheter, systemd-credentials, eller **HashiCorp Vault** /
  **OpenBao**.
- **Krypteringsnøklene** til skjematypene ligger i tabellen `Kryptonokler`,
  og det er den eneste kopien. Ved porting bør de flyttes til Vault, ikke bare
  kopieres til en ny tabell.

### Fjernes eller erstattes

| I dag | Ubuntu |
|---|---|
| SharePoint-backup via Graph | Kryptert zip til MinIO, eller til en ekstern lagringsplass med restic/borg |
| Power BI-kobling | Virker uendret hvis Power BI fortsatt brukes. Ellers Metabase eller Grafana direkte mot Postgres |
| AI-analyse | Valgfri: Anthropic-API-et over internett, eller slås av |
| Hendelseslogg (`Hendelser`) | Uendret, i Postgres. Videre til Loki, Graylog eller en SIEM via syslog |
| GitHub Actions | Kan beholdes, eller Gitea/GitLab CI. Deploy med Ansible |

### Omfang

| Del | Grovt anslag |
|---|---|
| Adapter for `@azure/functions` (HTTP og timere) | 1 uke |
| Innlogging (OIDC, sesjon, `/.auth/*`, ruteregler som mellomvare) | 2–3 uker |
| Tabeller mot Postgres, med OData-oversettelse | 2–3 uker |
| Filer mot MinIO | 3–5 dager |
| E-post via SMTP, og erstatning for M365-kanalene | 1–2 uker |
| Datamigrering fra backup | 1 uke |
| Test og herding | 3–4 uker |
| **Sum** | **rundt 3 måneder** |

Første versjon anslo rundt 2 måneder. Det som har kommet til, er først og
fremst innloggingen (admin-rolle, ruteregler), flere M365-kanaler og HR-dataene.

## Del 2: Lukket Microsoft-miljø

Microsoft-økosystemet beholdes, men uten Azure-sky og uten internett:
Windows Server, AD og eventuelt Exchange og SharePoint Server, on-prem. Typisk
et gradert miljø.

### Først: hvilket miljø er det?

Svaret avgjør det meste av arbeidet, og bør avklares før noe annet:

| Spørsmål | Hvorfor |
|---|---|
| Finnes **Azure Stack Hub**? | Gir Storage (tabeller og blobber) og App Service med samme API-er. Men ikke SWA, ikke Power Automate, og identiteten er ADFS. Hvilke API-versjoner som støttes, må sjekkes mot SDK-ene vi bruker |
| Finnes **Exchange on-prem**? | Bestemmer om e-post er SMTP til Exchange, eller noe annet |
| Finnes **SharePoint Server** og **Teams**? | Bestemmer om noen av M365-kanalene kan beholdes |
| **ADFS** eller bare Kerberos? | Bestemmer innloggingen |
| Kan **Node.js** kjøres? | Hvis ikke, er det en omskriving til .NET, ikke en porting |
| Hvordan kommer **FS- og HR-data** inn? | Uten internett: filer fra en eksportjobb |

### Med Azure Stack Hub

Tabeller og blobber virker, men det er mindre enn første versjon antok:

- **Lagring:** `lagringsvalg.js` må kunne velge Stack Hub-endepunktet. Managed
  identity kan ikke tas for gitt, og da er tilkoblingsstrengen tilbake. Den
  veien ble revet i drift 30.11.2026 og finnes nå bare lokalt.
- **Kjøremiljø:** Functions på App Service, hvis Stack Hub tilbyr det. Ellers
  adapteren fra del 1, på IIS eller som Windows-tjeneste.
- **Frontend og innlogging:** SWA finnes ikke. Samme arbeid som uten Stack
  Hub (under).
- **Flyter og Graph:** finnes ikke. Samme arbeid som uten Stack Hub.

**Stack Hub sparer altså lagringslaget, ikke mer.** Anslaget i første versjon
(rundt 1 uke) gjaldt piloten, og holder ikke lenger.

### Uten Azure Stack Hub

**Kjøremiljø og frontend:**
- Node.js som Windows-tjeneste bak **IIS** som reverse proxy (ARR og URL
  Rewrite), eller iisnode. Adapteren fra del 1.
- `staticwebapp.config.*.json` blir `web.config` (rewrite og statiske filer)
  og mellomvaren fra del 1 (tilgang).

**Innlogging:**
- **ADFS** med OIDC: samme vei som Keycloak i del 1. Minst arbeid.
- **Windows-integrert (Kerberos):** IIS autentiserer og sender brukeren videre
  i en header. Enkelt for brukeren, men API-et må stole på IIS, og det må
  være låst.
- **Admin og roller:** AD-grupper. En `ad-sync`-jobb kan fylle
  `Rollemedlemskap` fra AD med LDAP, i samme mønster som HR-jobben.
  Rolleeiere og manuell import kan stå ved siden av.

**Lagring:**
- **SQL Server.** Samme løsning som Postgres i del 1, med JSON-kolonner.
  OData-oversettelsen og transaksjonene er de samme.
- **Filer:** filsystem eller SMB-share, bak en nedlastingsrute med
  tilgangssjekk.

**E-post og M365:**
- **E-post:** SMTP til Exchange on-prem via nodemailer. Samme bytte som i del 1.
- **SharePoint Server:** REST-API-et ligner, men det finnes ingen Power
  Automate on-prem. `sp-liste.js` må skrive til lista selv, med en
  tjenestekonto.
- **Teams og Planner on-prem** finnes ikke. Kanalene faller bort.
- **Backup:** til en filshare, i stedet for SharePoint Online.

**Data inn:**
- **FS:** ikke tilgjengelig uten internett. En eksportjobb utenfor leverer
  filer, som lastes inn. FHSMasterdata-kontrakten (`skjema-kontrakt.js`) er
  et godt format å eksportere i.
- **HR:** fra AD (LDAP) eller som fil fra HR-systemet.
- **Postnumre, land og stedsnavn:** lastes inn som filer. Endres sjelden.
- **AI-analyse:** slås av.

### Ingen internett-tilgang

- **Avhengigheter** bundles ved bygging. Ingen `npm install` i produksjon.
  API-et har bare fem Azure-pakker og tre andre, så pakken er liten.
- **Frontend** har ingen CDN-avhengigheter i app-sidene. Dokumentasjonen
  (MkDocs) bygges utenfor og kopieres inn.
- **Pakkespeil** (Verdaccio eller Nexus) hvis bygging skjer innenfor.
- **Sertifikater** fra intern PKI (AD CS).
- **Deploy** som signert pakke (zip og signatur) i planlagte vinduer. Bygging
  og test på en maskin med begrenset tilgang utenfor.

### Omfang

| Del | Med Stack Hub | Uten Stack Hub |
|---|---|---|
| Adapter for kjøremiljø, IIS | 1 uke | 1–2 uker |
| Innlogging med ADFS/Kerberos, ruteregler som mellomvare | 2–3 uker | 2–3 uker |
| AD-synk til roller og admin | 1 uke | 1 uke |
| Lagring | 3–5 dager (endepunkt og nøkkel) | 2–3 uker (SQL Server) |
| E-post via Exchange, SharePoint uten flyt | 1–2 uker | 1–2 uker |
| FS- og HR-data som filer | 1 uke | 1 uke |
| Bygge- og deploykjede uten internett | 1–2 uker | 1–2 uker |
| Test i lukket miljø | 4 uker | 4–6 uker |
| **Sum** | **rundt 3 måneder** | **rundt 4 måneder** |

## Sammenligning

| Komponent | Ubuntu | Lukket MS |
|---|---|---|
| Kjøremiljø | Adapter + Fastify/Express, systemd eller Docker | Adapter bak IIS, eller Functions på Stack Hub |
| Innlogging | Keycloak (OIDC) | ADFS (OIDC) eller Kerberos via IIS |
| Admin og roller | Roller i Keycloak / LDAP-grupper | AD-grupper, synket |
| Tabeller | PostgreSQL (JSONB) | SQL Server, eller Stack Hub Storage |
| Filer | MinIO eller filsystem | SMB-share, eller Stack Hub Blob |
| E-post | SMTP | SMTP til Exchange |
| Teams, Planner, SP-lister | Faller bort / Mattermost | SP Server uten flyt; Teams og Planner faller bort |
| FS-data | FS direkte eller FHSMasterdata i Postgres | Filer fra eksport |
| HR-data | FHSMasterdata i Postgres, eller fil | AD eller fil |
| Hemmeligheter | Vault / OpenBao | Windows-sertifikatlager, eller Vault |
| Backup | MinIO / restic | Filshare |
| Eksterne brukere (OTP, lenker) | Uendret, med SMTP | Bare hvis eksterne skal inn i det lukkede miljøet |
| Forretningslogikk, PDF, Excel, kryptering | Ingen endring | Ingen endring |
| **Grovt anslag** | **rundt 3 måneder** | **3–4 måneder** |

## Anbefalinger

**Uansett scenario: arbeid som også lønner seg der løsningen står i dag.**

1. **Ta flytene inn i API-et**, som `VURDERING-FLYTER.md` allerede
   planlegger. E-post via Graph er i drift i dev. Uten flyter er det ett
   e-postkall å bytte, ikke åtte flyter.
2. **Lag adapteren for `@azure/functions` tidlig.** Den kan testes mot dagens
   kode uten å endre noe i drift, og den beviser at handlerne er portable.
3. **Flytt tilgangsreglene fra SWA-konfigurasjonen til koden**, eller få en
   test til å kreve at de finnes begge steder. Det er den største risikoen i
   en porting: en regel som stille forsvinner.
4. **Prøv en restore av en backup til et annet lager.** Det viser at
   datamigreringen virker, og at backupen er komplett.

**For Ubuntu:** lagring (Postgres) først, siden det bevarer datamodellen og
kan testes med en restore. Så innlogging, så kjøremiljø.

**For lukket MS:** avklar spørsmålene i del 2 før noe annet. Svaret på Stack
Hub og Node.js avgjør om det er en porting eller en omskriving. Deretter
innlogging mot AD, som bevis på at det går.

## Konklusjon

Løsningen er ikke Azure-låst i forretningslogikken, men den er tettere knyttet
til Microsoft-plattformen enn den var som pilot: managed identity, Entra-roller,
Graph, flere M365-kanaler og to Azure-lagringskontoer (vår egen og
FHSMasterdata).

Hver avhengighet står likevel i én modul:

- `lib/storage.js`, `lib/blob.js`, `lib/lagringsvalg.js`: lagring
- `lib/auth.js` og `staticwebapp.config.*.json`: innlogging og tilgang
- `lib/plattform-token.js`: tokenet fra identiteten
- `lib/flyt-kaller.js`: Power Automate
- `lib/graph-epost.js`, `lib/graph-opplast.js`: Graph
- `lib/fs-fra-masterdata.js`, `lib/hr-fra-masterdata.js`: masterdata

Å bytte disse er avgrenset arbeid. Det som tar tid, er tilgangsreglene, de
M365-kanalene som ikke har noen motpart, og testingen i det nye miljøet.
