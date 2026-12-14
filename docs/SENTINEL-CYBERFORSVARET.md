# FHS Skjema i Microsoft Sentinel

**Til Cyberforsvaret · 14.12.2026**

Cyberforsvaret har bedt om å få loggene fra FHS Skjema inn i Microsoft
Sentinel. Her står hvordan vi foreslår å gjøre det, hva vi trenger å vite fra
dere, og hva loggene kan og ikke kan brukes til. Ingenting er satt opp ennå.

---

## Spørsmål til Cyberforsvaret

Svarene avgjør hvilken løsning vi velger.

| Spørsmål | Hvorfor vi spør |
|---|---|
| **1. Ligger deres Sentinel i samme Entra-tenant som FHS Skjema?** | Samme tenant: vi kan sende en kopi av loggene til deres workspace. Ulik tenant: vi gir dere lesetilgang med Azure Lighthouse (se under) |
| **2. Vil dere ha en kopi, eller lese dataene der de ligger?** | Avgjør hvem som eier dataene, hvor lenge de lagres og hva det koster |
| **3. Hvilke loggkilder ønsker dere?** | Applikasjonsloggen alene er en svak sikkerhetskilde. Vi anbefaler flere (se under) |
| **4. Ønsker dere applikasjonens revisjonslogg?** | Den ligger i dag ikke i Azure Monitor, og må legges dit først |
| **5. Hvilken gruppe hos dere skal ha tilgang?** | Vi gir tilgang til en navngitt gruppe, ikke til enkeltpersoner |
| **6. Hvordan behandler dere personopplysningene i loggene?** | Loggene inneholder brukernavn. Det må stå i avtalen mellom oss og i personvernkonsekvensvurderingen (DPIA) |

Vi foreslår at dere ser på produksjonsmiljøet. FHS Skjema har også et
forhåndsvisningsmiljø som bruker de samme dataene, og som kan tas med hvis
dere ønsker det. Utviklingsmiljøet har bare testdata.

---

## Om løsningen

FHS Skjema kjører i Azure: en Static Web App, en Function App med en
administrert identitet, Azure Storage (tabeller og blob) og Key Vault.
Brukerne logger inn med Entra ID. Applikasjonen sender telemetri til
Application Insights, som skriver til et Log Analytics-workspace.

Sentinel kobles ikke direkte til Application Insights. Sentinel ligger oppå et
Log Analytics-workspace. Spørsmålet er derfor hvordan dataene våre blir
synlige i det workspacet deres Sentinel bruker.

## Tre måter å koble til

### A. Kopi til deres workspace (samme tenant)

Vi legger diagnostiske innstillinger (diagnostic settings) på ressursene våre
som sender loggene til deres workspace.

- Krever at deres workspace ligger i samme tenant som oss, eller er delegert
  til oss med Azure Lighthouse.
- Vi trenger skriverett på deres workspace når vi setter det opp.
- Dataene lagres både hos oss og hos dere. Lagringstiden hos dere styrer dere selv.

### B. Lesetilgang med Azure Lighthouse (ulik tenant)

Vi delegerer leserett på vårt workspace til en gruppe hos dere, med rollen
*Microsoft Sentinel Reader* eller *Log Analytics Reader*. Dere spør mot
workspacet vårt fra deres egen Sentinel, og dataene blir liggende hos oss.

- Dette er vanlig for en sentral SOC som overvåker flere tenanter.
- Ingen kopi, og ingen ekstra lagringskostnad.
- Vi kan trekke delegeringen tilbake når som helst.
- Lagringstiden er vår, så dere må si fra hvis dere trenger lengre historikk
  enn vi har i dag.

### C. Sentinel på vårt workspace

Sentinel slås på for workspacet vårt. Dette passer bare hvis dere drifter
Sentinel i vårt abonnement, og er neppe aktuelt.

**Vår anbefaling:** A hvis vi deler tenant, ellers B.

---

## Hva applikasjonsloggen kan brukes til

Application Insights er laget for drift, ikke for sikkerhetsovervåkning. Dere
bør vite tre ting før dere lager regler på den.

**Sampling.** Alle HTTP-forespørsler (`AppRequests`) blir med. Applikasjonens
egne loggmeldinger (`AppTraces`) kan bli droppet under last. En regel som ser
etter én bestemt melding, kan derfor bomme uten at noe sier fra.

**Revisjonsloggen er ikke der.** Applikasjonen har sin egen hendelseslogg med
rolleendringer, administrative handlinger og import. Den lagres i dag i Azure
Table Storage, og Sentinel ser den ikke. Ønsker dere den, kan vi skrive hver
hendelse også til Application Insights som egne hendelser (`customEvents`),
uten sampling. Det er en liten endring hos oss, men innholdet har brukernavn i
seg, så det bør avtales først.

**Personopplysninger.** Loggmeldingene inneholder brukernavn (UPN), blant
annet ved innlogging.

## Kilder vi anbefaler i tillegg

Disse er mer verdt for sikkerhetsovervåkning enn applikasjonsloggen. Alle kan
sendes eller deles på samme måte som over.

| Kilde | Hva den viser |
|---|---|
| Entra ID-innloggingslogg for applikasjonen | Hvem logger inn, hvorfra, og mislykkede forsøk. Ligger på tenant-nivå, så dere har den kanskje allerede |
| Azure Storage (`StorageTableLogs`, `StorageBlobLogs`) | Hvem leser og skriver data, også applikasjonens egen identitet. Viser tilgang som går utenom applikasjonen |
| Key Vault (`AuditEvent`) | Hvem henter hemmeligheter og sertifikater |
| Function App (`FunctionAppLogs`) | Plattformens logg for applikasjonen |
| Azure-aktivitetsloggen | Endringer i ressursene: konfigurasjon, roller og nettverk |

---

## Neste steg

1. Dere svarer på spørsmålene øverst, særlig om tenant.
2. Vi avtaler kilder og om revisjonsloggen skal med.
3. Personopplysningene kommer inn i avtalen og i DPIA-en før noe deles.
4. Vi setter opp koblingen, og verifiserer sammen med dere at dataene kommer fram.
