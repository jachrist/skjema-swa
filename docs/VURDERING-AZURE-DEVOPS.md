# Vurdering: GitHub eid av Forsvaret, eller Azure DevOps

**Status: diskusjon.** Ingenting er besluttet. Notatet er skrevet 10.12.2026
som grunnlag for valget mellom to veier for kildekoden:

1. et nytt GitHub-repo som **Forsvaret eier**, eller
2. å flytte til **Azure DevOps (ADO)** i tenanten Forsvaret kontrollerer.

Det bygger videre på [Vurdering: tilgang til kildekoden](VURDERING-REPO-TILGANG.md).

Det som gjelder **dette repoet** (workflows, tester, hemmeligheter), er lest ut
av repoet 10.12.2026. Det som gjelder ADO, GitHub og Entra, er **ikke målt mot
Forsvarets oppsett**. Det er slik produktene virker som standard, og må
bekreftes med Forsvarets IT før valget tas. Punktene som må avklares, står
samlet under [Spørsmål til Forsvarets IT](#sporsmal-til-forsvarets-it).

Begge repoene gjelder: `skjema-swa` og `FHSMasterdata`.

---

## Det viktigste først

- **Driften påvirkes ikke.** Function App-ene, SWA-ene og lagringen står der de
  står. Det som flyttes, er hvor koden bor og hvordan den rulles ut.
- **Verken en ADO-organisasjon eller en GitHub-organisasjon er en ressurs i en
  ressursgruppe.** Rollene i ressursgruppa gir ingen rettigheter der. Det
  trengs egne roller i ADO eller GitHub, og trolig noe fra Forsvarets IT.
- **Deploy-identiteten er den samme i begge alternativene**, og kan lages i
  ressursgruppa nå (se under). Den er ikke en grunn til å velge det ene.
- **Forskjellen er flyttearbeidet og arbeidsmåten.** Et GitHub-repo er nesten
  bare en overføring. ADO er 2–4 dagers omskriving per repo, og
  Claude Code-skyøktene som brukes i dag, virker trolig ikke mot ADO.

---

## Hva ressursgruppa dekker, og hva den ikke dekker

### Deploy-identiteten: det eneste som hører til ressursgruppa

I dag rulles API-et ut med en publiseringsprofil
(`AZURE_FUNCAPP_PUBLISH_PROFILE`) eller et tjenestehovedobjekt med
klienthemmelighet (`AZURE_FUNCAPP_CREDENTIALS`). Begge er hemmeligheter som må
roteres (se nøkkelkalenderen).

Både ADO og GitHub kan i stedet logge inn **uten hemmelighet**, med en
*federated credential*: Azure stoler på et token som ADO eller GitHub utsteder
for akkurat denne pipelinen.

**Anbefalt form: en user-assigned managed identity i ressursgruppa.**

| Steg | Rettighet som trengs |
|---|---|
| Lage identiteten | *Managed Identity Contributor* eller *Contributor* på ressursgruppa |
| Legge federated credential på den | Samme |
| Gi den *Website Contributor* på Function App-ene | **Owner**, *User Access Administrator* eller *Role Based Access Control Administrator* på ressursgruppa. **Contributor er ikke nok** |

Ingen app-registrering i Entra trengs. Det er poenget: i en låst tenant er det
ofte stengt for vanlige brukere å registrere apper.

**Alternativet ADO foreslår selv** («Workload identity federation,
automatic») lager en app-registrering i Entra. Den stopper hvis brukere ikke
får registrere apper; da trengs Entra-rollen *Application Developer* eller
hjelp fra IT. Velg «manual» med managed identity i stedet.

**To tenanter:** dev ligger i `jccodevel`, prod og preview i prod-tenanten. Det
trengs én identitet i hver. ADO og GitHub kan begge bruke en identitet i en
annen tenant enn den organisasjonen er koblet til, når den settes opp manuelt.

SWA-ene rulles fortsatt ut med **deployment token** (`AZURE_STATIC_WEB_APPS_API_TOKEN_*`)
i begge alternativene. Det er en hemmelighet som må ligge i pipelinens
hemmelighetslager.

### ADO-organisasjonen: utenfor ressursgruppa

- Kobles til en **Entra-tenant**, ikke til et abonnement eller en ressursgruppe.
- Rettighetene ligger i ADO selv: organisasjonseier, *Project Collection
  Administrators*, prosjektadministratorer.
- **Opprettelse:** alle i tenanten kan opprette en organisasjon, med mindre
  tenanten har slått på *Restrict organization creation*. Den styres av den
  som har Entra-rollen *Azure DevOps Administrator*. I Forsvaret er det
  sannsynlig at den er på.
- **Betaling** kobles til et abonnement, og krever *Owner* eller
  *Contributor* på **abonnementet** (ikke bare ressursgruppa), og
  administratorrolle i ADO.
- **Lisenser:** de fem første brukerne er gratis (*Basic*). Deretter per
  bruker, med mindre de har Visual Studio-abonnement.
- **Byggekapasitet:** nye organisasjoner får ikke automatisk gratis
  Microsoft-hostede agenter. Det må søkes om, kjøpes, eller dere kjører en
  egen agent.

### GitHub-organisasjonen: også utenfor ressursgruppa

- Rettighetene ligger i GitHub: organisasjonseier og repo-roller.
- **Hvem som styrer identitetene** avhenger av oppsettet. Med *GitHub
  Enterprise Cloud* og *Enterprise Managed Users* er brukerne styrt fra
  Forsvarets Entra. I en vanlig organisasjon har hver sin private
  GitHub-konto.
- Med *data residency* (adresser på `ghe.com`) ligger dataene i valgt region.
- **Claude Code:** skyøktene som brukes i dag, krever at Claude GitHub-appen
  installeres i organisasjonen. Det må Forsvaret godta. Med Enterprise Managed
  Users eller `ghe.com` må det sjekkes særskilt.

---

## De to alternativene side om side

| | Nytt GitHub-repo eid av Forsvaret | ADO i Forsvarets tenant |
|---|---|---|
| Identitetene | Forsvarets Entra med Enterprise Managed Users; ellers private kontoer | Forsvarets Entra direkte |
| Det Forsvaret må gjøre | Opprette organisasjonen (helst under en eksisterende enterprise) og gjøre dere til eiere | Opprette organisasjonen eller gi unntak, betaling, lisenser, byggekapasitet |
| Flyttearbeid | Lite. Repoet overføres med historikk, PR-er og issues. Workflows og tester virker uendret. Regn med å legge inn hemmeligheter og miljøer på nytt | 2–4 dager per repo, se [oppskriften](#oppskrift-flytting-til-ado) |
| Deploy uten hemmeligheter | OIDC med managed identity | Workload identity federation med managed identity |
| Claude Code i skyen | Trolig, hvis appen godtas | Trolig ikke. Lokal Claude Code (CLI, desktop, VS Code) virker mot alle git-remoter |
| Løpende kostnad | GitHub-lisenser, hvis ikke enterprise finnes | ADO-lisenser over fem brukere, og byggekapasitet |
| Avhengighetsoppdateringer | Dependabot, som i dag | Ikke innebygd for npm. Renovate, eller GitHub Advanced Security for Azure DevOps (koster) |

---

## Hva som må skrives om ved ADO

Lest ut av `skjema-swa` 10.12.2026.

| I dag (GitHub) | I ADO |
|---|---|
| `ci.yml`, `deploy-v3.yml`, `deploy-v2-videresending.yml` | Pipeline-YAML. Videresendingen kan trolig droppes når v2-prod rives |
| `.github/actions/dokumentasjon` | En pipeline-mal, med `Cache@2` for pandoc |
| GitHub-miljøene `dev`, `prod`, `preview`, med godkjenning på `prod` | ADO-miljøer med *Approvals and checks* |
| `AZURE_FUNCAPP_PUBLISH_PROFILE`, `AZURE_FUNCAPP_CREDENTIALS` | Service connection med managed identity |
| `AZURE_STATIC_WEB_APPS_API_TOKEN_DEV`, `_PROD_V3`, `_PREVIEW` | Variable groups med hemmelige verdier, gjerne koblet til Key Vault |
| `GITHUB_SHA`, `GITHUB_RUN_NUMBER` i `scripts/build-config.js` | `BUILD_SOURCEVERSION`, `BUILD_BUILDNUMBER`. Det er SHA-en `/api/ping` og `/js/config.js` viser |
| `::error::`, `$GITHUB_STEP_SUMMARY` i verifiseringssteget | `##vso[task.logissue type=error]`, `##vso[task.uploadsummary]` |
| `CODEOWNERS` | Branch policies med påkrevd godkjenner per sti |
| Dependabot | Renovate e.l. |

**Det som er lett å overse:**

1. **Sju testfiler leser `.github/`:** `arbeidsflyter`, `timer-trigger`,
   `ingen-scheduler-nokkel`, `dokumentasjon-bygg`, `env-inventar`, `kokebok`
   og `byggstempel`. De vokter blant annet at ingen cron-workflow kommer
   tilbake, at dokumentasjonen bygges strict i CI, og at `MILJO` er satt i CI.
   Peker de ikke på pipelinefilene etterpå, vokter de ingenting — og de blir
   ikke røde av det.
2. **Nøkkelkalenderen** (`api/src/lib/nokkelkalender-storage.js`) sier at
   tokenene ligger i GitHub, og hvordan de roteres der.
3. **Dokumentasjonen:** CLAUDE.md («Deploy»), `DEPLOY.md`, kokeboka og rundt
   20 dokumenter til nevner GitHub.
4. **Arbeidsmåten:** PR-er lages med `az repos pr create` i stedet for `gh`.
   GitHub-appene for kodegjennomgang og godkjenning følger ikke med.

`FHSMasterdata` har to workflows (`ci.yml`, `deploy.yml`) og er rundt én dag.

---

## Oppskrift: flytting til ADO

1. **Forberedelse.** Organisasjon og prosjekt i ADO, koblet til Forsvarets
   Entra. Avklar tilgang, lisenser og byggekapasitet.
2. **Repoene.** Importer begge med historikk (*Import repository*, eller
   `git push --mirror`). Sett GitHub-repoene til kun lesing, men ikke arkiver
   dem ennå. Branch policies på `main`: krav om godkjenning, CI som *build
   validation*, påkrevd godkjenner for pipelinefilene, `/config` og
   `staticwebapp.config.*`.
3. **Deploy-identiteten.** Én managed identity per tenant, med federated
   credential mot ADO, og *Website Contributor* på Function App-ene. Lag
   service connections av dem.
4. **Hemmelighetene.** SWA-tokenene i variable groups per miljø.
5. **Miljøene.** `dev`, `prod`, `preview` i ADO, med godkjenning på `prod` og
   `preview`.
6. **Pipelines.**
   - CI for PR-validering, med de samme stegene som `ci.yml`: `npm ci`,
     `npm test`, testene uten pakker med `MILJO=prod`, `build-config.js dev`,
     dokumentasjonen strict.
   - Deploy kjøres manuelt med parametrene `miljo` og `deployApi`, med
     `AzureFunctionApp@2` og `AzureStaticWebApp@0`. Verifiseringssteget som
     sjekker SHA-en, flyttes nesten uendret.
7. **Kodeendringer, i én PR.** `build-config.js` leser begge sett variabler i
   overgangen. De sju testene leser pipelinefilene. Nøkkelkalenderen og
   dokumentasjonen oppdateres.
8. **Prøv i rekkefølge:** dev, preview, prod. `/api/ping` og `/js/config.js`
   skal vise SHA-en som ble rullet ut.
9. **Overgangen.** Slå av GitHub-workflowene. Slett hemmelighetene i GitHub.
   **Roter SWA-tokenene**, fordi de har ligget i GitHub. Tilbakestill
   publiseringsprofilene og slett klienthemmeligheten til
   tjenestehovedobjektet. Arkiver GitHub-repoene.
10. **Avhengigheter.** Renovate eller et annet alternativ til Dependabot.

## Oppskrift: nytt GitHub-repo eid av Forsvaret

1. Forsvaret oppretter organisasjonen, helst under en eksisterende enterprise,
   og gjør dere til eiere.
2. Overfør repoene (*Settings → Transfer ownership*) i stedet for å kopiere:
   historikk, PR-er og issues følger med, og gamle adresser videresendes.
3. Legg inn miljøene (`dev`, `prod`, `preview`, med godkjenning på `prod`),
   hemmelighetene og branch protection på nytt, og sjekk `CODEOWNERS`.
4. Bytt API-deployen til OIDC med managed identity (som steg 3 over), og slett
   publiseringsprofilen og klienthemmeligheten.
5. Installer Claude GitHub-appen, hvis Forsvaret godtar det.
6. Kjør «Deploy v3» mot dev og sjekk SHA-en.

---

## Anbefaling

**Spør Forsvarets IT først** (under). Svarene avgjør det meste:

- **Har Forsvaret GitHub Enterprise**, er et repo der klart billigst: nesten
  bare en overføring, og arbeidsmåten beholdes.
- **Er ADO standarden**, eller finnes det en organisasjon dere kan få et
  prosjekt i, er ADO riktig, og omskrivingen over er prisen.

**Uansett valg:** lag deploy-identiteten som en managed identity i
ressursgruppa. Det kan gjøres nå, på GitHub, fjerner to hemmeligheter fra
nøkkelkalenderen, og blir med videre.

## Spørsmål til Forsvarets IT

1. Har Forsvaret GitHub Enterprise Cloud, eventuelt med Enterprise Managed
   Users eller data residency? Kan Claude GitHub-appen installeres der?
2. Er opprettelse av ADO-organisasjoner begrenset i tenanten? Finnes det en
   etablert organisasjon dere kan få et prosjekt i?
3. Hva er standarden for kode og CI/CD?
4. Kan brukere registrere apper i Entra, eller må managed identity brukes?
5. Har dere *Owner* (eller *User Access Administrator*) på ressursgruppene,
   eller bare *Contributor*?
6. Hvem betaler lisenser og byggekapasitet?
