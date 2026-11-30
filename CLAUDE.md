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
  og `lib/blob.js`. **To veier inn, og valget står ett sted:**
  `lib/lagringsvalg.js` velger managed identity når `STORAGE_ACCOUNT_NAME` er
  satt og `STORAGE_CONNECTION_STRING` ikke er det — ellers tilkoblingsstreng.
  Dev går på identitet; pilot og prod har strengen, og den vinner. Gaffelen
  rives i steg 6. `*Fra`-variantene går alltid på delt nøkkel: de peker på en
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
- **Hemmeligheter:** app settings i SWA Configuration. Verdiene hentes manuelt
  fra Key Vault når de settes — koden slår ikke opp i Key Vault selv.

> **Managed Identity er ikke tilgjengelig for koden vår i pilot og prod.** SWA
> Managed Functions eksponerer ingen MI-token, så `DefaultAzureCredential` får
> ikke tak i noe. `lib/keyvault.js` er død kode og importeres ingen steder.
>
> **I dev er det omvendt:** API-et er en frittstående Function App med en
> user-assigned identitet, og lagringen går på den. Det er målt, ikke antatt —
> se 8e, 8f og 8j i `docs/BESLUTNING-EGEN-FUNCTION-APP.md`. En påstand om MI i
> dette repoet må derfor si HVILKET miljø den gjelder.
>
> Den ene MI-en som faktisk brukes, ligger på SWA-ressursen i prod og slås opp
> av *plattformen*, ikke av oss: auth-sertifikatet hentes fra Key Vault via
> `clientSecretCertificateKeyVaultReference` i `staticwebapp.config.prod.json`.
> Den identiteten trenger bare **Key Vault Secrets User** og **Key Vault
> Certificate User** på `fhs-kv-01` — ingen storage-roller.
>
> Pilot-SWA-en har storage-roller på sin MI. De er levninger fra det
> opprinnelige designet og brukes ikke; ikke kopier dem til nye miljøer.
- **Auth:** Static Web Apps innebygd Entra ID — UPN leses fra `x-ms-client-principal`-header via `api/src/lib/auth.js`.
- **Deploy:** GitHub Actions → SWA, med Environments (`pilot`, `prod`).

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
  skråstrek bakerst. Standard er uendret: uten `FLYT_AUTH` ser kallet ut som
  før, og pilot og prod har ingen identitet å hente et token med.
- Autorisasjon på ruter håndteres primært deklarativt i `staticwebapp.config.json`. Fininnstilt admin-sjekk gjøres i handler via `erAdmin(upn)`.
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

**Fire verter, fire navn.** Så lenge v2 står parallelt med v3, er dette
navnene vi bruker om dem — i samtale, i dokumentasjon og i kommentarer.
`MILJO` er pinget, ikke lest av inventaret:

| Navn | Hva | Vert | `MILJO` | Inventar |
|---|---|---|---|---|
| **v2-dev** | «pilot» | SWA Managed Functions | `pilot` | `env.pilot.json` |
| **v3-dev** | «dev» | lenket Function App | `dev` | `env.dev.json` |
| **v2-prod** | prod i drift | SWA Managed Functions | `Production` | — |
| **v3-prod** | prod v3 | lenket Function App | `prod` | `env.prod.json` |

v2-versjonene legges ned når cutover er kjørt og v3-prod er bekreftet. v3-dev
blir stående: det er der testbrukere med ulike roller finnes.

`MILJO`-verdiene skal **ikke** byttes til de fire navnene. Verdien er
partisjonsnøkkel i nøkkelkalenderen, `miljø` i hvert flytkall og prefiks på
backupfilene — et bytte er en datamigrering på fire verter, for å rydde i to
som skal bort. Se «Miljønavnet skifter» i kapittel 10 i
`docs/KOKEBOK-PROD-V3.md`.

- **dev** — `config/env.dev.json`. Dev-tenanten. **Lenket Function App**, ikke
  SWA Managed Functions: her har koden en managed identity, og lagringen går
  uten tilkoblingsstreng. Deploy er manuell: «Deploy v3 (dev eller prod)»
  (`deploy-v3.yml`) ruller ut API-et og frontenden fra samme commit, med en
  bryter for API-et. Samme arbeidsflyt for v3-prod.
- **pilot** — `config/env.pilot.json` + Key Vault `kv-fhsskjema-pilot`.
- **prod** — `config/env.prod.json` + Key Vault `fhs-kv-01`. Deploy krever Environment approval.

Dev kom til 15.10.2026, som steg 0 i `docs/BESLUTNING-EGEN-FUNCTION-APP.md`.
**Pilot og prod er uendret** og kjører fortsatt på tilkoblingsstreng; koden
bærer begge veier og velger på konfigurasjon. Den gaffelen skal bort i steg 6.

**`production` er v2-prod, ikke pilot.** Repoet trodde det motsatte til
27.10.2026, fordi `env.pilot.json` sa `MILJO=production` — pilot svarte
`pilot`. `miljonavn()` leser likevel `production` som pilot, og det er
riktig: v2-prod er en SWA Managed Functions-vert og skal ha pilots regler
(ingen timere, fire-and-forget), ikke v3-prods. Det som skal skille v2-prod
fra pilot — backupnavn, nøkkelkalender, flytkall — leser `MILJO` rått.
`build-config.js` godtar verken `production` eller `development`: begge
rutet til pilot, og begge lignet på et annet miljø. Begge listene over miljønavn
(`build-config.js` og `system.js`) leses av `api/test/system-miljo.test.js`,
som krever at de svarer likt.

`config/env.*.json` er en **inventarliste**, ikke en kilde: ingenting der
settes automatisk. Hemmelige verdier bor i Key Vault og limes manuelt inn i
app settings. `api/test/env-inventar.test.js` krever at hver `process.env` i
`api/src` står i alle tre filene — ellers driver lista, og en oversikt som ser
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
