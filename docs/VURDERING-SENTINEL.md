# Vurdering: Skjema-loggene inn i Microsoft Sentinel

**Status: vurdert 14.12.2026. Ingenting er satt opp.**
Cyberforsvaret ønsker å koble Application Insights for Skjema til sin Sentinel.
Dette dokumentet sier hvordan det kan gjøres, hva som må avklares med dem
først, og hva dataene våre kan og ikke kan brukes til.

Versjonen som er skrevet til Cyberforsvaret, uten henvisninger til repoet og
med spørsmålene til dem først, er `SENTINEL-CYBERFORSVARET.md`. Endres
vurderingen, endres den også.

Det som står om Skjema, er lest ut av repoet 14.12.2026. Det som står om
Azure, er ikke prøvd mot våre ressurser.

---

## Kort svar

Sentinel kobles ikke direkte til Application Insights. Sentinel ligger oppå et
**Log Analytics-workspace**. Application Insights er i dag alltid
*workspace-basert* (den klassiske typen er avviklet), og skriver telemetrien
til et slikt workspace, i tabellene `AppRequests`, `AppTraces`,
`AppExceptions`, `AppDependencies` og så videre.

Spørsmålet er derfor ikke *hvordan* vi kobler til, men **hvilket workspace
Cyberforsvarets Sentinel ligger i**, og hvordan dataene våre kommer dit.

## Tre måter

### 1. Sentinel på vårt eget workspace

Sentinel slås på for workspace-et Application Insights allerede skriver til.
Dataene er der fra før, og ingenting kopieres.

Dette passer bare hvis Cyberforsvaret drifter Sentinel i vårt abonnement. Det
er sjelden slik en sentral SOC jobber: de har ett workspace (eller noen få), og
henter kildene inn dit.

### 2. Kopi til deres workspace (diagnostic setting)

Vi legger en *diagnostic setting* på Application Insights-ressursen som sender
loggene videre til deres workspace:

```bash
az monitor diagnostic-settings create --name til-sentinel \
  --resource <ressurs-ID til vår Application Insights> \
  --workspace <ressurs-ID til Cyberforsvarets workspace> \
  --logs '[{"categoryGroup":"allLogs","enabled":true}]'
```

- Vi trenger *Monitoring Contributor* på vår ressurs. Den som kjører
  kommandoen, trenger i tillegg skriverett på deres workspace.
- Dataene lagres to ganger, og det koster to ganger: én gang hos oss og én
  gang hos dem.
- **Fungerer bare innenfor samme tenant**, med mindre deres workspace er
  delegert til oss gjennom Azure Lighthouse.
- Lagringstiden hos dem styres av dem, ikke av oss.

### 3. Lesetilgang på tvers av tenanter (Azure Lighthouse)

Vi delegerer **leserett** på vårt workspace, eller på ressursgruppa, til en
gruppe hos Cyberforsvaret, typisk med rollen *Log Analytics Reader* eller
*Microsoft Sentinel Reader*. De spør direkte mot vårt workspace fra sin
Sentinel (`workspace("…")` i KQL, eller Sentinels visning av flere
workspaces), og dataene blir liggende hos oss.

- Dette er standardveien for en sentral SOC som overvåker flere tenanter.
- Ingen kopi, og ingen ekstra lagringskostnad.
- Utrullingen av Lighthouse-tilbudet (en ARM-mal) skjer **på
  abonnementsnivå**, selv om delegeringen bare gjelder ressursgruppa. Den
  krever altså Owner på abonnementet, og blir en bestilling, akkurat som
  `az group create` (0.1 B i `KOKEBOK-PROD-V3.md`). Rettighetene vi har i
  ressursgruppa, er ikke nok.
- Delegeringen kan trekkes tilbake av oss, når som helst.

## Hva som må avklares med Cyberforsvaret

| Spørsmål | Hvorfor det betyr noe |
|---|---|
| **Står deres Sentinel i samme tenant som Skjema prod?** | Samme tenant: valg 2 er enklest. Ulik tenant: valg 3 |
| Vil de ha en kopi, eller lese hos oss? | Kostnad, lagringstid og hvem som eier dataene |
| Hvilke miljøer? | Prod. Trolig også preview, som går mot ekte prod-data. Dev neppe |
| Hvilke kilder ut over Application Insights? | Se under: de beste sikkerhetskildene er andre |
| Hvem hos dem får lesetilgang? | Navngitt gruppe, ikke enkeltpersoner, og med Lighthouse som skal kunne revideres |

Før noe settes opp: sjekk hvilket workspace prod faktisk skriver til. Det kan
stå to Application Insights-ressurser i gruppa (se merknaden «To Application
Insights-ressurser i samme gruppe» i `KOKEBOK-PROD-V3.md`). Den riktige er den
`APPLICATIONINSIGHTS_CONNECTION_STRING` på `fa-skjema-3-prod` peker på:

```bash
az monitor app-insights component show --app <navn> -g <ressursgruppe> \
  --query "{workspace:workspaceResourceId, modus:ingestionMode}"
```

## Hva Application Insights kan og ikke kan brukes til

**Application Insights er en driftslogg, ikke en sikkerhetslogg.** Tre ting
Cyberforsvaret bør vite før de lager varslingsregler på den:

**Sampling.** `api/host.json` har sampling slått på:

```json
"samplingSettings": { "isEnabled": true, "excludedTypes": "Request" }
```

Forespørslene (`AppRequests`) kommer alltid med. Loggmeldingene våre
(`AppTraces`, det vi skriver med `context.log`) kan droppes under last. En
regel som leter etter én bestemt linje, kan bomme uten at noe sier fra. Se
også `LOGGING.md`.

**Revisjonsloggen ligger ikke der.** Appens egen hendelseslogg, «Hendelser» i
adminportalen, skrives til tabellen `Hendelser` i Table Storage
(`lib/hendelser-storage.js`). Det er der rolleendringer, adminhandlinger,
import og det rolleeiere gjør (`somEier: true`) står. Sentinel ser den ikke i
dag.

Vil de ha den, kan vi skrive hver hendelse også som en egen hendelse
(`customEvents`) i Application Insights, og ta den typen ut av sampling. Det er
en liten endring i `logg()`, men den betyr at innholdet i hendelsene, med
UPN-er, havner i Sentinel. Det bør avtales først.

**Personopplysninger.** Loggmeldingene inneholder UPN-er, for eksempel
`roller-swa: <upn> → admin` ved hver innlogging. Med valg 2 gjelder deres
lagringstid og tilgangsstyring for disse opplysningene. Det bør stå i avtalen
med Cyberforsvaret og i DPIA-en, og gjelder også for valg 3, der de leser dem.

## Bedre sikkerhetskilder ved siden av

Skal Cyberforsvaret overvåke Skjema, er disse kildene mer verdt enn
Application Insights. Alle sendes på samme måte, med diagnostic settings:

| Kilde | Hva den viser |
|---|---|
| Entra-innloggingsloggen for innloggingsappen | Hvem logger inn, hvorfra, og mislykkede forsøk. Ligger på tenant-nivå, så de har den kanskje allerede |
| Storage-kontoen (`StorageTableLogs`, `StorageBlobLogs`) | Hvem leser og skriver data, også identiteten til Function App-en. Avslører tilgang utenom appen |
| Key Vault (`AuditEvent`) | Hvem henter hemmeligheter og sertifikater |
| Function App (`FunctionAppLogs`) | Det samme som `AppTraces`, sett fra plattformen |
| Aktivitetsloggen i Azure | Endringer i ressursene: app settings, roller, nettverk |

## Anbefaling

1. Avklar tenant-spørsmålet med Cyberforsvaret. Det avgjør valg 2 eller 3.
2. Tilby **storage-, Key Vault- og aktivitetsloggen** sammen med Application
   Insights, ikke Application Insights alene.
3. Avtal om revisjonsloggen skal med. Gjør den det, legger vi den inn som egne
   hendelser i Application Insights uten sampling, i en egen PR.
4. Få personopplysningene inn i avtalen og DPIA-en før noe sendes.
