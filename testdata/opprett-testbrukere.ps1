<#
.SYNOPSIS
    Oppretter syntetiske testbrukere i Entra ID, fra brukere.json eller fra
    fila i -BrukerFil (testbrukere-dev.json i FHSMasterdata).

.DESCRIPTION
    Rolle- og teamlogikken kan ikke testes med én bruker. Dette skriptet lager
    kontoene som befolker rollene og de syntetiske teamene i dev-tenanten.

    Alle brukerne legges i en sikkerhetsgruppe (standard: FHS-Testbrukere).
    Grunnen er MFA: kravet kan ikke slås av per bruker, bare via Security
    Defaults eller en betinget tilgang-policy. Med en gruppe blir unntaket én
    operasjon i stedet for femti — og opprydding likeså.

    Skriptet er idempotent. Kjør det om igjen; brukere som finnes hoppes over.

.PARAMETER Passord
    Felles passord for alle testbrukerne. Utelates det, spørres det om.
    Passordet vises aldri i klartekst og lagres ingen steder.

.PARAMETER Gruppe
    Sikkerhetsgruppa testbrukerne legges i. Opprettes hvis den ikke finnes.

.PARAMETER Torrkjor
    Vis hva som ville blitt gjort, uten å endre noe.

.PARAMETER Fjern
    Slett testbrukerne og gruppa igjen. Femti kontoer du ikke blir kvitt er
    et problem i seg selv.

.PARAMETER BrukerFil
    JSON-lista med UPN, Fornavn, Etternavn og Navn. Standard er brukere.json
    her. Studentene og lærerne i dev ligger i FHSMasterdata-repoet:
    <FHSMasterdata>\testdata\testbrukere-dev.json.

.PARAMETER Tenant
    Tenanten kontoene opprettes i. Standard er domenet i UPN-ene (for
    testbrukere-dev.json: jccodevel.onmicrosoft.com), så innloggingen går dit
    uansett hvilken konto PowerShell sist var logget inn med.

.EXAMPLE
    .\opprett-testbrukere.ps1 -Torrkjor
    .\opprett-testbrukere.ps1
    .\opprett-testbrukere.ps1 -Fjern

.NOTES
    Krever Microsoft.Graph-modulen og en konto som kan opprette brukere og
    grupper — User Administrator eller Global Administrator.

    Skriptet gir ingen lisens. Studentene og lærerne fra FHSMasterdata trenger
    en med postkasse for å få varslingene; de i brukere.json trenger ingen.
#>
[CmdletBinding()]
param(
    [securestring]$Passord,
    [string]$Gruppe = 'FHS-Testbrukere',
    [string]$BrukerFil = (Join-Path $PSScriptRoot 'brukere.json'),
    [string]$Tenant,
    [switch]$Torrkjor,
    [switch]$Fjern
)

$ErrorActionPreference = 'Stop'

function Skriv-Steg  { param([string]$T) Write-Host "  $T" }
function Skriv-Ok    { param([string]$T) Write-Host "  $T" -ForegroundColor Green }
function Skriv-Hopp  { param([string]$T) Write-Host "  $T" -ForegroundColor DarkGray }
function Skriv-Advar { param([string]$T) Write-Host "  $T" -ForegroundColor Yellow }
function Skriv-Tittel {
    param([string]$T)
    Write-Host ""
    Write-Host "── $T $('─' * [Math]::Max(0, 58 - $T.Length))" -ForegroundColor Cyan
}

# ---------- forutsetninger ----------
if (-not (Get-Module -ListAvailable -Name Microsoft.Graph.Users)) {
    Write-Host "Microsoft.Graph-modulen mangler. Installer den med:" -ForegroundColor Red
    Write-Host "  Install-Module Microsoft.Graph -Scope CurrentUser"
    exit 1
}
if (-not (Test-Path $BrukerFil)) {
    Write-Host "Fant ikke $BrukerFil (lest fra $((Get-Location).Path))." -ForegroundColor Red
    if ($PSBoundParameters.ContainsKey('BrukerFil')) {
        Write-Host "  Sjekk stien. testbrukere-dev.json ligger i FHSMasterdata-repoet, under testdata."
    } else {
        Write-Host "  Kjør 'node testdata/generer.js' først."
    }
    exit 1
}

$brukere = Get-Content $BrukerFil -Raw -Encoding UTF8 | ConvertFrom-Json
if (-not $brukere -or $brukere.Count -eq 0) {
    Write-Host "Brukerlista er tom." -ForegroundColor Red
    exit 1
}

# Graph-modulene krever NØYAKTIG samme versjon av Microsoft.Graph.Authentication
# som seg selv. Er flere versjoner installert, eller en annen allerede lastet i
# økta, feiler Import-Module med «The required module ... is not loaded». Velg
# derfor versjonen til Users og last alle i den, Authentication først.
$graphVersjon = (Get-Module -ListAvailable -Name Microsoft.Graph.Users |
    Sort-Object Version -Descending | Select-Object -First 1).Version
$lastetAuth = Get-Module -Name Microsoft.Graph.Authentication
if ($lastetAuth -and $lastetAuth.Version -ne $graphVersjon) {
    Write-Host "Microsoft.Graph.Authentication $($lastetAuth.Version) er allerede lastet i denne økta," -ForegroundColor Red
    Write-Host "  men Microsoft.Graph.Users $graphVersjon krever $graphVersjon. Kjør skriptet i et nytt PowerShell-vindu."
    exit 1
}
$mangler = @('Microsoft.Graph.Authentication', 'Microsoft.Graph.Users', 'Microsoft.Graph.Groups') | Where-Object {
    -not (Get-Module -ListAvailable -Name $_ | Where-Object Version -eq $graphVersjon)
}
if ($mangler) {
    Write-Host "Microsoft.Graph.Users er versjon $graphVersjon, men disse mangler i samme versjon: $($mangler -join ', ')" -ForegroundColor Red
    Write-Host "  Installer dem med:"
    foreach ($m in $mangler) { Write-Host "  Install-Module $m -RequiredVersion $graphVersjon -Scope CurrentUser" }
    Write-Host "  eller oppdater alt med:  Update-Module Microsoft.Graph"
    exit 1
}
foreach ($m in 'Microsoft.Graph.Authentication', 'Microsoft.Graph.Users', 'Microsoft.Graph.Groups') {
    Import-Module -Name $m -RequiredVersion $graphVersjon -ErrorAction Stop
}

# Alle kontoene skal i samme domene, og innloggingen går til tenanten som eier
# det. Uten -TenantId logger Connect-MgGraph inn der PowerShell sist var, og
# det kan være en helt annen tenant.
$domener = @($brukere | ForEach-Object { ($_.UPN -split '@')[1] } | Sort-Object -Unique)
if ($domener.Count -ne 1) {
    Write-Host "UPN-ene i fila har flere domener: $($domener -join ', '). Én tenant per kjøring." -ForegroundColor Red
    exit 1
}
$domene = $domener[0]
if (-not $Tenant) { $Tenant = $domene }
Connect-MgGraph -TenantId $Tenant -Scopes 'User.Read', 'User.ReadWrite.All', 'Group.ReadWrite.All' -NoWelcome

$kontekst = Get-MgContext
Skriv-Tittel 'Tenant'
Skriv-Steg "Innlogget som : $($kontekst.Account)"
Skriv-Steg "Tenant        : $($kontekst.TenantId)"
Skriv-Steg "Brukere i fila : $($brukere.Count)"
if ($Torrkjor) { Skriv-Advar 'TØRRKJØRING — ingenting endres' }

# Domenet i UPN-ene må være verifisert i tenanten vi er logget inn i. Ellers
# er det feil tenant, eller hver oppretting avvises med en melding som ikke
# sier hvorfor. Sjekken stopper skriptet hvis den ikke kan gjøres: å opprette
# kontoer i feil tenant er verre enn å ikke opprette dem.
#
# Domenene leses fra /organization med Invoke-MgGraphRequest, som bor i
# Authentication-modulen. Get-MgDomain krever en egen modul i samme versjon,
# og den kunne ikke lastes (04.12.2026).
try {
    $org = Invoke-MgGraphRequest -Method GET -Uri 'v1.0/organization?$select=displayName,verifiedDomains' -ErrorAction Stop
    $verifiserte = @($org.value | ForEach-Object { $_.verifiedDomains } | ForEach-Object { $_.name })
    $tenantNavn = ($org.value | Select-Object -First 1).displayName
} catch {
    Write-Host "Kunne ikke lese domenene i tenanten: $($_.Exception.Message)" -ForegroundColor Red
    Write-Host "  Stopper: uten den sjekken vet skriptet ikke om det er i riktig tenant."
    exit 1
}
Skriv-Steg "Tenantnavn    : $tenantNavn"
if ($domene -notin $verifiserte) {
    Write-Host ""
    Write-Host "Domenet '$domene' er ikke verifisert i denne tenanten." -ForegroundColor Red
    Write-Host "  Verifiserte domener: $($verifiserte -join ', ')"
    Write-Host "  Er det feil tenant, angi riktig med -Tenant. Ellers: endre domenet i generatoren, eller verifiser det."
    exit 1
}
Skriv-Ok "Domenet $domene er verifisert her"

# ---------- fjerning ----------
if ($Fjern) {
    Skriv-Tittel 'Fjerner testbrukere'
    $slettet = 0
    foreach ($b in $brukere) {
        $finnes = Get-MgUser -Filter "userPrincipalName eq '$($b.UPN)'" -ErrorAction SilentlyContinue
        if (-not $finnes) { Skriv-Hopp "$($b.UPN) — finnes ikke"; continue }
        if ($Torrkjor) { Skriv-Advar "[tørrkjøring] ville slettet $($b.UPN)"; continue }
        Remove-MgUser -UserId $finnes.Id -Confirm:$false
        Skriv-Ok "$($b.UPN) — slettet"
        $slettet++
    }
    $g = Get-MgGroup -Filter "displayName eq '$Gruppe'" -ErrorAction SilentlyContinue
    if ($g -and -not $Torrkjor) {
        Remove-MgGroup -GroupId $g.Id -Confirm:$false
        Skriv-Ok "Gruppa $Gruppe — slettet"
    }
    Write-Host ""
    Write-Host "Ferdig. $slettet bruker(e) slettet." -ForegroundColor Green
    Write-Host "Merk: slettede kontoer ligger 30 dager i papirkurven før de fjernes permanent."
    exit 0
}

# ---------- passord ----------
if (-not $Passord) {
    Write-Host ""
    $Passord = Read-Host -AsSecureString "Felles passord for testbrukerne"
}
$klartekst = [Runtime.InteropServices.Marshal]::PtrToStringBSTR(
    [Runtime.InteropServices.Marshal]::SecureStringToBSTR($Passord))
if ($klartekst.Length -lt 8) {
    Write-Host "Passordet er for kort — Entra krever minst 8 tegn." -ForegroundColor Red
    exit 1
}

# ---------- gruppe ----------
Skriv-Tittel "Gruppe: $Gruppe"
$gruppeObj = Get-MgGroup -Filter "displayName eq '$Gruppe'" -ErrorAction SilentlyContinue
if ($gruppeObj) {
    Skriv-Hopp "Finnes fra før ($($gruppeObj.Id))"
} elseif ($Torrkjor) {
    Skriv-Advar "[tørrkjøring] ville opprettet gruppa"
} else {
    $gruppeObj = New-MgGroup -DisplayName $Gruppe `
        -MailEnabled:$false -MailNickname ($Gruppe -replace '[^a-zA-Z0-9]', '') `
        -SecurityEnabled:$true `
        -Description 'Syntetiske testbrukere for skjemaløsningen. Ingen ekte personer.'
    Skriv-Ok "Opprettet ($($gruppeObj.Id))"
}

# ---------- brukere ----------
Skriv-Tittel 'Brukere'
$opprettet = 0; $fantes = 0; $lagtIGruppe = 0

foreach ($b in $brukere) {
    $finnes = Get-MgUser -Filter "userPrincipalName eq '$($b.UPN)'" -ErrorAction SilentlyContinue
    if ($finnes) {
        Skriv-Hopp "$($b.UPN) — finnes fra før"
        $fantes++
    } elseif ($Torrkjor) {
        Skriv-Advar "[tørrkjøring] ville opprettet $($b.UPN) ($($b.Navn))"
        continue
    } else {
        # ForceChangePasswordNextSignIn = $false: hensikten er å kunne logge inn
        # som hvem som helst av dem uten en passordbytte-runde først.
        $profil = @{
            Password                      = $klartekst
            ForceChangePasswordNextSignIn = $false
        }
        $finnes = New-MgUser -UserPrincipalName $b.UPN `
            -DisplayName $b.Navn `
            -GivenName $b.Fornavn `
            -Surname $b.Etternavn `
            -MailNickname (($b.UPN -split '@')[0]) `
            -AccountEnabled:$true `
            -UsageLocation 'NO' `
            -PasswordProfile $profil
        Skriv-Ok "$($b.UPN) — opprettet"
        $opprettet++
    }

    if ($gruppeObj -and -not $Torrkjor) {
        $erMedlem = Get-MgGroupMember -GroupId $gruppeObj.Id -Filter "id eq '$($finnes.Id)'" -ErrorAction SilentlyContinue
        if (-not $erMedlem) {
            New-MgGroupMember -GroupId $gruppeObj.Id -DirectoryObjectId $finnes.Id
            $lagtIGruppe++
        }
    }
}

$klartekst = $null

# ---------- oppsummering ----------
Skriv-Tittel 'Oppsummering'
Skriv-Steg "Opprettet     : $opprettet"
Skriv-Steg "Fantes fra før: $fantes"
Skriv-Steg "Lagt i gruppa : $lagtIGruppe"

if (-not $Torrkjor) {
    Write-Host ""
    Write-Host "── Gjenstår manuelt $('─' * 42)" -ForegroundColor Cyan
    Write-Host @"
  MFA kan ikke slås av per bruker. Velg én av disse, én gang, for gruppa
  '$Gruppe':

  a) Har tenanten Security Defaults på, må de skrus av for at
     passordinnlogging skal virke i det hele tatt. Det gjelder HELE tenanten,
     også din egen konto — vurder heller (b).

  b) Betinget tilgang: lag en policy som krever MFA for alle, og EKSKLUDER
     '$Gruppe'. Da beholder du kravet der det betyr noe.

  Entra ID → Protection → Conditional Access.

  Skriptet gir ingen lisens. Skal kontoene få varslinger (studentene og
  lærerne fra FHSMasterdata), må de få en lisens med postkasse.

  Rydd opp med:  .\opprett-testbrukere.ps1 -Fjern  (med samme -BrukerFil)
"@
}
