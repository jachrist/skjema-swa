# skjema-swa

SWA-basert reimplementasjon av FHS Skjema-løsningen.
Språk: **norsk** i kode, kommentarer, API-feltnavn og brukergrensesnitt.

## Arkitektur

- **Frontend:** ren HTML/CSS/JS med ES-moduler i `frontend/`. Ingen byggsteg
  — med to avtalte unntak, og begge skriver bare til filer som er gitignorert:
  `scripts/build-config.js` (config.js og staticwebapp.config.json) og
  `scripts/bygg-dokumentasjon.sh` (docs/*.md → `frontend/dokumentasjon/`,
  servert bak Entra, runde 2 i `docs/DOKUMENTASJONSPLAN.md`). Selve
  app-sidene skal fortsatt kunne åpnes og endres uten verktøykjede.
- **Backend:** Azure Functions v4 i `api/`, kun HTTP-triggere.
- **Datalagring:** Azure Table Storage + Blob Storage, lest i `lib/storage.js`
  og `lib/blob.js`. **Valget står ett sted:** `lib/lagringsvalg.js`. I drift
  (`DRIFTSMILJOER` i `lib/plattform.js`: dev, prod, preview) går lagringen
  alltid på managed identity med `STORAGE_ACCOUNT_NAME`;
  `STORAGE_CONNECTION_STRING` leses ikke der, og helsesjekken sier fra hvis
  den står. Tilkoblingsstrengen var v2 sin vei, og gaffelen ble revet
  30.11.2026 — den lever bare lokalt, der `func start` peker på Azurite. `*Fra`-variantene går alltid på delt nøkkel: de peker på en
  annen tenant, der en MI ikke kan få rolle.
  - **SAS-signering** ligger i `lib/blob.js` (`sasUrl`), også begge veier:
    delt nøkkel signerer lokalt, identiteten må hente en delegeringsnøkkel
    først (`async`, og krever rollen `Storage Blob Delegator`).
  - **«Hvilken konto er vår egen»** svares av `miljoetsKonto()` i
    `lagringsvalg.js`, aldri ved å lese tilkoblingsstrengen. Tre vakter
    avhenger av det svaret, og alle tre var stille slått av i dev før dette.
  - **Oppgavelista og nøkkelkalenderen** velger lager i `lib/delt-lager.js`:
    den delte SAS-en hvis `TODO_STORAGE_CONNECTION_STRING` er satt, ellers
    miljøets eget lager — og da er listene lokale for miljøet.
- **FS-dataene** hentes av FS-jobben (`lib/refresh-fs.js`), fra FS selv eller
  fra FHSMasterdata (`FS_KILDE=masterdata`, `lib/fs-fra-masterdata.js`, steg C
  i `docs/FORSLAG-MASTERDATA.md`). FHSMasterdata-radene gjøres om til FS sin
  form, så omformingen og skrivingen står ett sted. Kolonnene som leses, er
  kontrakten i FHSMasterdata (`skjema-kontrakt.js`), og de to listene endres
  sammen.
- **HR-dataene** (ansatte og enheter) kopieres av HR-jobben
  (`lib/refresh-hr-jobb.js`) fra FHSMasterdata til `HrAnsatte` og `HrEnheter`
  (`lib/hr-storage.js`), steg G i `docs/FORSLAG-MASTERDATA.md`. Uten
  `MASTERDATA_ACCOUNT_NAME` gjør jobben ingenting. Datakilden `Ansatte` gir
  bare navn og e-post, og **bare til innloggede** (`KREVER_INNLOGGING` i
  `lib/faste-data.js`): aldri til et åpent skjema eller en utsendingslenke.
  Felttypen **Innsenderdata** (`lib/innsenderdata.js`) viser opplysninger om
  den innloggede innsenderen fra HR og FS, låst: serveren fyller dem ved GET
  og slår opp på nytt ved lagring, og klientens verdi brukes aldri. Katalogen
  har en tvilling i `frontend/js/innsenderdata.js`.
- **Rolleeiere** (`lib/rolleeier.js`): `forvalterSom(request, rolle)` er den
  ene sjekken for hvem som får endre en rolle — admin, eller eier via rollen
  `Rolleeier` med rollenavnet som omfang. Hver skrivende rute i
  `functions/roller.js` går gjennom den eller `erAdmin`, og en test krever det.
- **Hemmeligheter:** app settings på Function App-en, som
  `@Microsoft.KeyVault(...)`-referanser plattformen løser — koden slår ikke opp
  i Key Vault selv. Hvilke som er referanser og hvilke som settes direkte,
  står i inventaret (`config/env.*.json`).

> **Begge miljøene (v3-dev og v3-prod) er en frittstående Function App med en
> user-assigned identitet**, lenket til SWA-en. Lagringen går på den — målt i
> dev (8e, 8f og 8j i `docs/BESLUTNING-EGEN-FUNCTION-APP.md`), og satt opp i
> prod ved cutover (trinn 10 i kapittel 10 i `docs/KOKEBOK-PROD-V3.md`).
> `lib/keyvault.js` er død kode og importeres ingen steder: Key
> Vault-referansene løses av plattformen, ikke av oss.
>
> Til 30.11.2026 kjørte pilot (v2-dev) og v2-prod på SWA Managed Functions,
> som ikke eksponerer noen MI-token til koden. Det er derfor repoet har to
> veier inn til lagringen.
>
> SWA-ressursen i prod har sin egen identitet, som slås opp av *plattformen*:
> auth-sertifikatet hentes fra Key Vault via
> `clientSecretCertificateKeyVaultReference` i `staticwebapp.config.prod.json`.
> Den trenger bare **Key Vault Secrets User** og **Key Vault Certificate User**
> på `fhs-kv-01` — ingen storage-roller.
- **Auth:** Static Web Apps innebygd Entra ID — UPN leses fra `x-ms-client-principal`-header via `api/src/lib/auth.js`.
- **Deploy:** GitHub Actions, «Deploy v3 (dev, prod eller preview)» (`deploy-v3.yml`),
  med Environments (`dev`, `prod`, `preview`). Den eneste deploy-veien.

## Viktige konvensjoner

- Ingen hemmeligheter i kode eller i env-JSON. Kun Key Vault-referanser (`{"keyvault": "secret-navn"}`) eller ikke-sensitive verdier (`{"value": "...", "public": true|false}`).
- Ikke-hemmelige verdier med `"public": true` eksponeres til frontend via `frontend/js/config.js` (bygget av `scripts/build-config.js`).
- **Bakgrunnsjobbene kjører på timer** i Function App-en, i dev og prod.
  Registeret står i `lib/jobber.js`. Vakten er `stotterTimere()` i
  `lib/plattform.js`, og den står rundt `app.timer(...)` ved modullast — en
  timer registrert på en vert som ikke støtter dem kan velte oppstarten for
  hele appen. Jobben selv ligger i en lib med bokføringen i seg, slik at
  timeren og «Kjør nå» (HTTP-ruta) skriver samme statusrad. Cron-workflowene i
  GitHub Actions, som kjørte jobbene mot pilot og v2-prod, ble slettet
  30.11.2026; `api/test/timer-trigger.test.js` krever at ingen kommer tilbake.
- **Utgående flyt-kall** går alltid gjennom `flytHeadere()` i
  `lib/flyt-kaller.js` — aldri håndskrevne headere. Den er `async`, og setter
  `x-flow-key` (det er oss) og, når `FLYT_AUTH=entra`, `Authorization: Bearer`
  (vi har lov). Tokenveien bor i `lib/plattform-token.js`, og ressursen må ha
  skråstrek bakerst. Uten `FLYT_AUTH` sendes bare `x-flow-key`.
- Autorisasjon på ruter håndteres primært deklarativt i `staticwebapp.config.json`. Fininnstilt admin-sjekk gjøres i handler via `erAdmin(request)` — den tar forespørselen, ikke UPN-en, og kaster på en streng. **Hvem som er admin** avgjøres ved innlogging av `adminVedInnlogging()` i `lib/auth.js` (Entra-rollen `Skjema.Admin`, og `ADMIN_UPNS` i overgangen fra 01.12.2026), og står deretter som SWA-rollen `admin` i principal-headeren.
- HTML-filene har inline CSS/JS — samme mønster som referanse-appen. Ikke trekk ut felles CSS uten eksplisitt avtale.
- Felles JS som flere sider trenger, bor som ES-modul i `frontend/js/` og
  importeres — `escape.js` og `storrelse.js` er der fordi de samme reglene
  fanst i fem og ni eksemplarer som svarte ulikt. Trenger backend den samme
  regelen, får den en tvilling i `api/src/lib/` og en test som kjører BEGGE og
  krever samme svar.
- Tester: `npm test` fra `api/` kjører alt via `scripts/kjor-tester.js` — alle
  `*.test.js` i `api/test/` og `frontend/test/`. Testene skal kunne kjøre **uten**
  `node_modules`; derfor lastes Azure-SDK-ene lat i `storage.js` og `blob.js`.
  Frontend-tester klipper ut den aktuelle seksjonen fra HTML-fila og kjører den
  mot stubbet DOM. Deploy kjører testene før utrulling og stopper på rødt.

## Arbeidsmåte

Disse er lært av feil som faktisk har skjedd her, ikke av prinsipp.

**Én regel, ett sted.** Den tilbakevendende feilklassen i dette repoet er at
samme regel finnes i to eksemplarer som svarer ulikt. Felttypen diagnosen
godtar mot den ekspansjonen avviser. Editorens «hva er en feltreferanse» mot
API-ets. «Har steget en avhengighet» i behandlingen mot den samme i diagnosen.
Må en regel finnes to steder — frontend kan ikke `require` backend — skal en
test lese BEGGE og kreve likt svar.

**Test ved å bryte koden.** En grønn test beviser ingenting før du har sett den
bli rød. Bryt regelen med vilje, i flere retninger, og se at riktig test
feiler.

**Verifiser at mutasjonen faktisk ble påført.** `sed` med feil flagg og
python-ankre som treffer feil forekomst gir en no-op som ser ut som et hull i
testdekningen. Det har skjedd tre ganger og ført til gale konklusjoner begge
veier. Sjekk at endringen står i fila før du tolker resultatet.

**Gjenopprett fra kopi, aldri med `git checkout`.** Under mutasjonstesting er
det fristende å rulle tilbake med `git checkout -- fil`. Den kommandoen kjenner
ikke forskjell på mutasjonen og arbeidet som ikke er committet ennå, og tar
begge. Det har skjedd tre ganger i samme økt. Ta en kopi av fila FØR
mutasjonen, og legg den tilbake derfra.

**Test mot den ekte formen.** Flere feil har overlevd fordi testen brukte et
feltnavn eller en returform som ble funnet opp i testen. Les navnet ut av
modulen som produserer det, eller kjør den ekte funksjonen.

**En nøkkel som kan forsvinne kan ikke feilsøkes.** `JSON.stringify` dropper
`undefined`, og en stille `catch` gjør det samme. Da er «det gikk galt» umulig
å skille fra «koden er ikke deployet». Sett feltet alltid, med årsaken i det
når noe feilet.

**Ikke anta at deployet kode er gjeldende.** `/api/ping` og `/js/config.js`
bærer commit-SHA-en de kjører. Sjekk den før du feilsøker en rettelse du tror
er ute.

**Fjern død kode i stedet for å kommentere den.** En vakt ingen test kan skille
fra ingenting, er ingenting — med en kommentar som påstår det motsatte.

**Avslutt hver runde med én tydelig linje:** «klar til merge: PR #N», eller
«ikke ferdig ennå» med hva som gjenstår. Arbeid som ikke er i en PR når
brukeren merger, blir liggende igjen.

## Miljøer

**To miljøer, begge v3** fra 30.11.2026:

| Navn | Vert | `MILJO` | Inventar | Key Vault |
|---|---|---|---|---|
| **dev** | lenket Function App (`fa-skjema-3-dev`) | `dev` | `env.dev.json` | se inventaret |
| **prod** | lenket Function App (`fa-skjema-3-prod`) | `prod` | `env.prod.json` | `fhs-kv-01` |
| **preview** | lenket Function App (`fa-skjema-3-preview-we`) | `preview` | `env.preview.json` | `fhs-kv-01` |

Dev er der testbrukere med ulike roller finnes. Prod er www.fskjema.no,
preview er pre.fskjema.no.
**Preview** (besluttet 30.11.2026, `docs/FORSLAG-PREVIEW-MILJO.md`) er en egen
stabel i prod-tenanten mot de **ekte prod-dataene**, for å prøve endringer og
nye flytversjoner. Bare admin kommer inn — SWA-konfigurasjonen avledes av prod
sin i `scripts/preview-swa-config.js`, uten egen fil. **Preview kjører aldri
timere** (`preview` står ikke i `KJORER_TIMERE`); jobbene kjøres med «Kjør nå».
Deploy er manuell, med «Deploy v3» (`deploy-v3.yml`): API-et
og frontenden fra samme commit, med en bryter for API-et. Prod krever
Environment approval.

**v2 er lagt ned.** Pilot (v2-dev, `MILJO=pilot`) og v2-prod (`MILJO=Production`)
kjørte på SWA Managed Functions. v2-prod-SWA-en (gentle-dune) står fortsatt,
men viser bare en videresending til www (`videresending-v2/`). Når den kan
rives, står i «Når kan v2-prod rives?» i kapittel 10 i
`docs/KOKEBOK-PROD-V3.md`. Ryddelista for resten står i kapittel 13 der.

`MILJO`-verdiene er partisjonsnøkkel i nøkkelkalenderen, `miljø` i hvert
flytkall og prefiks på backupfilene. De byttes ikke — se «Miljønavnet
skifter» i kapittel 10 i kokeboka. `miljonavn()` i `lib/plattform.js` leser
dem som de står, uten alias (aliaset `production` → pilot ble fjernet
30.11.2026). Listene over miljønavn i `lib/plattform.js` og
`scripts/build-config.js` leses av `api/test/system-miljo.test.js`, som krever
at de svarer likt.

`config/env.*.json` er en **inventarliste**, ikke en kilde: ingenting der
settes automatisk. Hemmelige verdier bor i Key Vault og limes manuelt inn i
app settings. `api/test/env-inventar.test.js` krever at hver `process.env` i
`api/src` står i begge filene — ellers driver lista, og en oversikt som ser
komplett ut og ikke er det, er verre enn ingen.

Unntaket er variabler **plattformen** setter, som `IDENTITY_ENDPOINT` og
`IDENTITY_HEADER`. De er erklært i `SATT_AV_PLATTFORMEN` i koden som leser
dem. `AZURE_CLIENT_ID` er motsatt: den er påkrevd i dev, men leses av
`@azure/identity` og ikke av vår kode, så inventartesten ser den ikke.

## Referanse-app

Den opprinnelige Function App-versjonen ligger i en separat mappe utenfor dette repoet.
Mønstre gjenbrukes (dispatcher, DNF-vilkår, kompakt format), men koden reimplementeres for SWA-arkitektur.
Rør ikke referanse-appen fra dette repoet.

## Gjenstående arbeid

Lista over utestående punkter — brukerønsker og teknisk gjeld — ligger i appen
under **Administrasjon → ✅ Oppgaver**, ikke i repoet. `docs/TODO.md` er tømt og
peker bare dit.

Den lista er ikke lesbar herfra. Trenger du den i en økt, be om en eksport fra
*Kopier som Markdown* / *Last ned .md* i samme fane. Numrene er stabile: nye
punkter legges nederst, og «punkt 17» betyr det samme over tid.
