# Forvaltning

Inngangen for den som har ansvaret for løsningen i drift.

> **Status: forslag til innhold.** Dette dokumentet er skrevet som et skjelett
> med vilje. Hvert kapittel sier hva det skal inneholde, hva som finnes i dag
> og hvor, og hva som mangler. Det som kunne fylles ut fra koden og
> workflow-filene, er fylt ut. Det som krever en beslutning eller en
> prøvekjøring, står merket.
>
> Ved godkjenning fylles kapitlene ut ett for ett, i rekkefølgen under.
> Markeringene betyr: ✅ finnes og er dekkende · ⚠️ finnes, men spredt eller
> ufullstendig · ✗ mangler.

## 0. Hvem dette er skrevet for

Tre roller, som i dag ofte er samme person, men som har ulike oppgaver:

| Rolle | Ansvar | Trenger |
|---|---|---|
| **Forvalter** | At løsningen virker i morgen også | Dette dokumentet |
| **Skjemaeier** | Innholdet i sine egne skjematyper | Runde 3 i dokumentasjonsplanen |
| **Systemansvarlig / drift** | Azure-ressursene, tilganger, abonnementet | Kokeboka + kapittel 6 og 11 her |

Skillet betyr noe for overlevering: en ny forvalter trenger ikke å kunne sette
opp et miljø fra ingenting, men må vite hva som skjer hver natt og hva som
gjøres når det ikke skjedde.

---

## 1. Hva forvaltning av denne løsningen består i ⚠️

En kort, ærlig beskrivelse av arbeidsmengden: hva som går av seg selv, hva som
krever et menneske, og hvor ofte.

Det som går av seg selv: åtte planlagte jobber (kapittel 3), backup hver natt,
og team-synk mot Entra. Det som krever et menneske: utrulling, hemmeligheter
som utløper, nye skjematyper i produksjon, roller som skal oppdateres fra FS,
og alt som har med flytene i Power Automate å gjøre.

**Finnes i dag:** spredt i `STATUS-OKT-2026.md` og i jobbkommentarene i
`api/src/lib/jobber.js`.
**Mangler:** en samlet beskrivelse med tidsbruk.

---

## 2. Årshjul og faste oppgaver ✗

Det kapittelet en ny forvalter leser først. Forslag til innhold:

| Når | Oppgave | Hvorfor |
|---|---|---|
| Daglig | Se at nattens jobber gikk | Åtte jobber, og en stille feil ser ut som «ingen endringer» |
| Daglig | Nøkkelvarsler i innboksen | `sjekk-nokler` varsler 30/14/7/3/1 dager før utløp |
| Ukentlig | Se at full backup søndag natt gikk, og at fila er i SharePoint | En backup som ikke ble lastet opp, finnes ikke |
| Månedlig | Gå gjennom oppgavelista i Administrasjon → Oppgaver | Teknisk gjeld og brukerønsker samme sted |
| Per semester | FS-roller oppdatert etter opptak og klasseendringer | Rollene vedlikeholdes manuelt eller ved import (punkt 89) |
| Per semester | Tilgjengelighetsperioder på sesongskjemaer | Evalueringsskjemaer åpnes og stenges per termin |
| Årlig | Rotasjon av hemmeligheter som utløper | Se nøkkelkalenderen |
| Årlig | Gjennomgang av admin-UPN-er og roller | Folk bytter stilling |
| Ved behov | Gjenopprettingsprøve | Se kapittel 7 — **ikke gjennomført** |

**Mangler:** hele kapittelet, og en avgjørelse på hvem som eier hver linje.

---

## 3. De planlagte jobbene ⚠️

Hva de gjør, når de kjører, hvordan man ser at de gikk, og hva man gjør når de
feilet. Alle kjører på **timer i Function App-en**, i dev og prod. Tidspunktene
står i `api/src/lib/jobber.js` (`standardSchedule`), og kan overstyres per
jobb med en app-setting uten deploy:

| Jobb | Når (UTC) | Gjør |
|---|---|---|
| `backup-full` / `backup-delta` | 02:00 — full søndag, delta mandag–lørdag | Krypterte sikkerhetskopier |
| `refresh-fs` | 04:00 daglig | Henter emner, studenter, klasser og filterdata fra FS |
| `team-synk` | 04:30 daglig | Synkroniserer teammedlemskap fra Entra |
| `postnumre-bring` | 04:30 den 15. i jan og jul | Postnummerregisteret fra Bring |
| `send-utsendinger` | 05:00 daglig | Sender planlagte masseutsendinger |
| `oppslaglister` | 05:30 daglig | Oppdaterer oppslagslister fra skjemasvar |
| `ubrukt-varsel` | 05:33 den 1. i måneden | Spør eierne om ubrukte skjematyper med M365-kobling |
| `purre-utsendinger` | 06:00 daglig | Purrer på ubesvarte utsendinger |
| `behandlingsfrist` | 06:15 daglig | Purrer eller avgjør steg med utløpt frist, og varsler steg som har ventet på en dato (`VenterTil`) |
| `sjekk-nokler` | 07:00 daglig | Varsler om hemmeligheter som nærmer seg utløp |

To ting som må stå i dette kapittelet, fordi de har kostet tid:

* **Fram til 30.11.2026 kjørte cron-workflows i GitHub Actions jobbene mot
  pilot og v2-prod**, som ikke hadde timere. De er slettet. GitHub-cron lå 4–7
  timer etter oppgitt tidspunkt; timerne fyrer på minuttet.
* **Hvor man ser at jobben gikk:** Administrasjon → Jobber, som leser
  statusradene jobbene selv skriver. Bokføringen ligger i jobb-libene, slik at
  både timeren og «Kjør nå» skriver samme rad.

**Finnes i dag:** `jobber.js`, og Jobber-fanen i admin.
**Mangler:** feilsøkingsdelen — hva man faktisk gjør når `refresh-fs` har stått
i tre dager.

---

## 4. Hemmeligheter og nøkler som utløper ✅ (mekanisme) / ⚠️ (rutine)

Mekanismen finnes og virker: **nøkkelkalenderen** i Administrasjon svarer på
fire spørsmål per hemmelighet — når den utløper, hvor den ligger, hva som skjer
når den ryker, og hvordan den fornyes. `sjekk-nokler` varsler 30, 14, 7, 3 og 1
dag før, ett varsel per trinn.

Det som må skrives:

* **Hvilke hemmeligheter som finnes per miljø**, og hvilken av dem som tar ned
  hva. En utløpt auth-sertifikat stopper all innlogging; en utløpt
  deployment token stopper bare utrulling.
* **At utløpsdatoene føres manuelt.** Koden kan ikke spørre Key Vault — SWA
  Managed Functions har ingen managed identity. Unntaket er SAS-strenger, som
  bærer utløpet i seg selv (`se=`) og derfor aldri kan komme ut av takt.
  **En rad som ikke er ført, varsles det ikke om.**
* Rotasjonsoppskrift per type, med `config/keyvault-secrets.md` som kilde.

---

## 5. Tilgangsstyring i drift ⚠️

Hvem som har tilgang til hva, og hvordan det endres. Fire mekanismer som
virker sammen:

1. **Entra-innlogging** på SWA-en — porten.
2. **Admin** — app-rollen `Skjema.Admin` i Entra, tildelt på innloggingsappen
   (Enterprise applications → Users and groups). `ADMIN_UPNS` gir admin i
   tillegg i overgangen fra 01.12.2026, og tømmes per miljø når
   `roller-swa` ikke logger «AVVIK» for noen. **En fjernet rolle gjelder fra
   brukerens neste innlogging** — admin-rollen står i SWA-sesjonen. Haster
   det, trekk tilbake brukerens innlogginger i Entra (revoke sessions).
3. **Roller og omfang** (`Rolle(Omfang)`) — behandlere og aktører per
   skjematype og per behandlingssteg.
   **Rolleeiere** forvalter én rolle hver, uten å være admin: admin utnevner
   dem under Roller → «👑 Rolleeiere», og eieren finner «👥 Mine roller» på
   forsiden. Der kan hen legge til og fjerne innehavere, slette et omfang og
   importere fra Excel — men ikke opprette eller slette hele roller.
   `Rolleeier` og `Skjemaskaper` kan ikke eies. Se
   `VURDERING-ROLLEEIERE.md`.
4. **Team** — dynamiske Entra-grupper, synkronisert nattlig, brukt som
   publikum.

**Finnes i dag:** tilgangsmodellen er beskrevet i
`SIKKERHET-OG-ARKITEKTUR.md` for en evaluator.
**Mangler:** den operative varianten — «slik gir du Kari tilgang til å behandle
søknader for Cyberingeniørutdanningen», og hvordan man ser hvem som har noe i
dag.

---

## 6. Miljøene, utrulling og godkjenning ✅

Tre miljøer, med ulik vert for API-et og ulik utrullingsvei:

| Miljø | API-vert | Utrulling |
|---|---|---|
| **dev** | Lenket Function App | «Deploy v3 (dev eller prod)», manuelt |
| **prod** | Lenket Function App | «Deploy v3 (dev eller prod)», krever Environment approval |

Pilot (v2-dev) og v2-prod er ute av drift fra 30.11.2026.

To ting som hører i et forvaltningsdokument og som har kostet tid:

* **Frontend og API har hver sin commit-SHA.** `/api/ping` og `/js/config.js`
  bærer hver sin. «Deploy v3» ruller ut begge fra samme commit; rulles bare
  frontenden ut, beholder API-et sin.
* **En vellykket deploy-jobb er ikke bevis på at koden er ute.** Kjøring #45
  meldte suksess 12.10.2026 uten å landet. Verifiseringssteget som leser
  `/api/ping` og sammenligner med `github.sha`, kom nettopp av det.

**Finnes i dag:** `DEPLOY.md` og `KOKEBOK-PROD-V3.md` dekker dette godt.

---

## 7. Backup og gjenoppretting ⚠️

Mekanismen finnes: krypterte `.fsbk`-filer, full backup søndag natt og delta
de øvrige nettene, lastet opp til SharePoint. Gjenoppretting er implementert i
`lib/restore.js` og er destruktiv og idempotent.

Backupen kjører på timer i Function App-en i dev og prod (`backup-full` og
`backup-delta` i kapittel 3), og status står i Administrasjon → Jobber. Til
30.11.2026 sto det her at to kilder var uenige om prod-backup — en
GitHub-workflow og `SIKKERHET-OG-ARKITEKTUR.md`. Workflowen er slettet, og
timeren er den eneste veien.

**Det som må stå tydelig, og som er ubehagelig:**

* **Gjenoppretting er ikke prøvd ende til ende i noe miljø.** Koden finnes,
  den er enhetstestet (`backup-delta`, `backup-strom`, `backup-verifiser`), og
  formatet er verifisert — men det finnes ingen `restore`-test og ingen
  dokumentert prøvekjøring i repoet. Til det er gjort, er «vi har backup» en
  påstand om filer, ikke om gjenoppretting.
* **Hva en gjenoppretting krever:** `BACKUP_PASSPHRASE` fra det miljøet
  backupen ble tatt i. Uten passfrasen er fila støy.
* **Delvis feilet restore etterlater systemet inkonsistent** og må kjøres på
  nytt.
* Arkiv-JSON-en skrives **dekryptert** og inneholder personopplysninger i
  klartekst. Hvor den havner, er en vurdering hver gang.

**Mangler:** en prøvekjøring med dato, og en oppskrift skrevet etter at den er
gjort — ikke før.

---

## 8. Feilsøking: symptom → hvor man ser ⚠️

Tabellform, ordnet etter hva brukeren rapporterer. Utgangspunkt:

| Symptom | Se først | Vanlig årsak |
|---|---|---|
| «Jeg kommer ikke inn» | `/api/whoami` | Mangler rolle, eller auth-sertifikatet er utløpt |
| «Skjemaet mitt er ikke der» | Tilgjengelighetsperiode og publikum | Stengt skjema, eller team-synk som ikke gikk |
| «FS-data er gamle» | Administrasjon → Jobber, `refresh-fs` | Jobben feilet, eller FS svarte tomt |
| «Behandleren fikk ingen e-post» | Administrasjon → Jobber, og flytens historikk | En 401 fra en flyt lager **ingen** kjøring i historikken — tom historikk betyr ikke at kallet uteble |
| «Rettelsen min er ikke ute» | `/api/ping` og `/js/config.js` | Deploy som meldte suksess uten å landet |

**Finnes i dag:** `LOGGING.md` og diagnoseendepunktene.
**Mangler:** selve tabellen, og en liste over hvilke diagnoseendepunkter som
finnes og hva de svarer.

---

## 9. Integrasjonene og hvem som eier dem ⚠️

For hver integrasjon: hva den gjør, hvem som eier den, hva som skjer når den
er nede, og hvem man ringer.

| Integrasjon | Eier | Når den er nede |
|---|---|---|
| **FS** (emner, studenter, klasser) | FS-forvalter hos FHS | Gamle data vises, ingen feil i grensesnittet |
| **Power Automate-flytene** | Power Platform-miljøadministrator | E-post, Teams-varsler og SharePoint-skriving stopper |
| **Servicebrukeren** som eier connectorene | Teameier | Alle flyter som bruker connectoren stopper |
| **SharePoint** (backup, oppslagslister) | Områdeeier | Backup lastes ikke opp; oppslagslister blir gamle |
| **Power BI** | Rapporteier | Rapportene viser gamle tall |

**Det viktigste å skrive ned:** at flytene eies utenfor dette repoet. En
flytendring er ikke en kodeendring, går ikke gjennom deploy, og kan ikke rulles
tilbake av oss.

### Hvor servicebrukeren er medlem — og når den kan meldes ut

Servicebrukeren skriver til SharePoint-lister, Planner og Teams-kanaler som et
vanlig medlem, invitert av teameieren. Den har ingen rettigheter ut over det
(vurdert 23.11.2026: tilgang per team, gitt og tatt av teameieren, er tryggere
enn brede rettigheter for brukeren eller for appen).

Ulempen er at medlemskapet blir liggende når skjematypen slutter å brukes.
**Administrasjon → Skjematyper → M365-koblinger** viser hvert team og område
skjematypene skriver til, hvilke skjematyper det gjelder, og når de sist ble
brukt (`lib/m365-koblinger.js`). Lengst ubrukt står først, og over 180 dager
uten aktivitet merkes raden «kan ryddes».

Flere skjematyper kan dele et team. Servicebrukeren kan meldes ut først når
**ingen** av dem på raden er i bruk. Et team som hentes fra et svar (`{2-01}`)
står som én rad med merknad: det kan være flere team, og hvilke vises ikke.

**Månedsvarselet** (jobben `ubrukt-varsel`, den første i måneden, timer i
v3) spør eierne av skjematyper med M365-kobling som verken er brukt eller
endret på 180 dager, om de kan arkiveres (`lib/ubrukt-varsel.js`). Det samme
spørsmålet kommer hver måned til noen har tatt stilling. «Kan ryddes» i
oversikten bruker samme regel, regnet ut på serveren.

**Testskjemaer** som ligger igjen i et miljø, skal ikke gi varsel: fjern haken
«Varsle eier» i oversikten, eller bruk «Skru av alle». Hakene lagres i
SystemInnstillinger (`UbruktVarsel.Av`), ikke i skjematypen, så de endrer
ikke «sist endret». Hver endring står i Hendelser (`m365-koblinger.varsling`).

### Gevinstoppfølging: hvem har levert baseline og rapportering

**Administrasjon → Skjematyper** har en kolonne **Gevinst** for skjematyper i
produksjon (`lib/gevinst-status.js`):

| Ikon | Betyr | Trykk |
|---|---|---|
| 🟢 | Baseline og gevinstrapportering er sendt inn | — |
| 🟡 | Baseline er sendt inn, rapporteringen ikke | Lenke til gevinstrapporteringen |
| 🔴 | Ingen baseline er sendt inn | Lenke til baseline-skjemaet |
| ⚪ | Admin har slått av kravet | — |

Et skjema regnes som sendt inn for skjematype X når felt 1-01 har X — samme
regel for begge (`lib/gevinst-sjekk.js`). Hvilke skjematyper som er baseline
og rapportering, settes under Administrasjon → Gevinstoppfølging.

**Lenka** er forhåndsutfylt med skjematypen og personlig: den som åpner den,
sender inn som mottakeren. Admin velger mottaker (forslaget er første eier med
e-post), lenka legges på utklippstavla, og admin sender den selv. Det er den
manuelle purringen.

**Avkrysningen «Krav»** slår kravet av for skjematyper der gevinstskjemaene
ikke er relevante. Lagres i SystemInnstillinger (`Gevinst.Fritatt`), ikke i
skjematypen, og hver endring står i Hendelser (`gevinst.fritak`).

**Ingen automatisk purring av gevinstskjemaene** (besluttet 24.11.2026).
Lenkene i editoren («for-meg») og lenkene herfra er ikke utsendinger, og
purrejobben hopper over dem (`purresperre` i `lib/utsending-storage.js`). Før
dette ble alle som hadde åpnet editoren, purret hvert tredje døgn.

---

## 10. Endringshåndtering ⚠️

Hva man må vite før man endrer noe i produksjon.

Det ene som må stå øverst, fordi det er stille og uopprettelig:
**feltnummer tildeles etter posisjon.** Slettes eller flyttes et felt i en
skjematype som alt har innsendte svar, forskyves svarene i de gamle skjemaene
— de havner under nabospørsmålet, og det ser riktig ut. Nye skjemaer bærer
feltets Id og tåler flyttingen; eldre gjør det ikke. Editoren advarer, og
advarselen må forstås.

**Mangler:** resten av kapittelet — faser (Utkast/Produksjon), hvordan en
skjematype flyttes mellom miljøer, og hva som skjer med skjemaer under
behandling når typen endres.

---

## 11. Beredskap: hva ryker, og hva virker da ikke ✗

Et kapittel som kan leses under press. For hver komponent: hva som slutter å
virke, hva som fortsatt virker, og hva som er første handling.

Forslag til rader: lagringskontoen, Key Vault, SWA-en, Function App-en (dev),
auth-app-registreringen, flytene, servicebrukeren, FS, abonnementet.

**Mangler:** hele kapittelet. Det bør skrives etter gjenopprettingsprøven i
kapittel 7, ikke før — ellers beskriver det en reserveløsning ingen har prøvd.

---

## 12. Overlevering: dag én for en ny forvalter ✗

Sjekklista for den som overtar: hvilke tilganger som må være på plass, hvilke
fem dokumenter som skal leses i hvilken rekkefølge, hvilke varsler som skal
komme i innboksen, og de tre tingene som er ikke-åpenbare og koster en dag
hver.

**Mangler:** hele kapittelet. Det skrives sist, fordi det er et sammendrag av
de elleve over.

---

## Rekkefølge, hvis dette godkjennes

1. Kapittel 2 (årshjul) og 3 (jobbene) — det en forvalter trenger i morgen.
2. Kapittel 8 (feilsøking) — mest spart tid per side.
3. Kapittel 4 og 5 (hemmeligheter, tilgang i drift) — der feilene blir dyre.
4. Gjenopprettingsprøven, og deretter kapittel 7 og 11.
5. Kapittel 10 og 12.

Kapittel 6 er dekket av `DEPLOY.md` og kokeboka, og bør **lenke** dit framfor
å gjenta dem. To beskrivelser av samme utrulling svarer ulikt innen et kvartal.
