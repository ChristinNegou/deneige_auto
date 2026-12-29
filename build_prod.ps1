# =============================================================================
# Build de PRODUCTION de Deneige Auto (Windows)
# =============================================================================
# Usage :
#   .\build_prod.ps1                  # Android App Bundle (.aab) pour Google Play
#   .\build_prod.ps1 -Target apk      # APK signe (installation directe)
#   .\build_prod.ps1 -SkipTests       # sans relancer analyze + tests
#   .\build_prod.ps1 -Force           # accepte une branche autre que main
#                                     # ou des changements non commites
#
# Le script impose ENV=production : l'app vise l'API Railway et la cle Stripe
# live. Les cles viennent de env.prod (copie de env.prod.example).
# iOS se construit sur un Mac : flutter build ipa avec les memes --dart-define.
# =============================================================================

param(
    [ValidateSet('appbundle', 'apk')]
    [string]$Target = 'appbundle',
    [switch]$SkipTests,
    [switch]$Force
)

$ErrorActionPreference = 'Stop'
Set-Location $PSScriptRoot

function Stop-Build([string]$message) {
    Write-Host ""
    Write-Host "X $message" -ForegroundColor Red
    Write-Host ""
    exit 1
}

function Write-Ok([string]$message) {
    Write-Host "   OK  $message" -ForegroundColor Green
}

Write-Host ""
Write-Host "Build de production - Deneige Auto" -ForegroundColor Cyan
Write-Host "==================================" -ForegroundColor Cyan
Write-Host ""

# --- 1. Cles de production -----------------------------------------------------
$envFile = 'env.prod'
if (-not (Test-Path $envFile)) {
    Stop-Build "env.prod introuvable. Copiez env.prod.example vers env.prod et remplissez les cles."
}

$envVars = [ordered]@{}
Get-Content $envFile | ForEach-Object {
    if ($_ -match '^\s*([^#][^=]*)=(.*)$') {
        $envVars[$matches[1].Trim()] = $matches[2].Trim()
    }
}

if ($envVars.Contains('API_URL')) {
    Stop-Build "Retirez API_URL de env.prod : en production l'app doit viser l'API Railway."
}
if ($envVars.Contains('ENV') -and $envVars['ENV'] -ne 'production') {
    Stop-Build "env.prod contient ENV=$($envVars['ENV']). Retirez la ligne (le script impose production)."
}
$stripeKey = $envVars['STRIPE_PUBLISHABLE_KEY_LIVE']
if (-not $stripeKey -or -not $stripeKey.StartsWith('pk_live_') -or $stripeKey -like '*votre_cle*') {
    Stop-Build "STRIPE_PUBLISHABLE_KEY_LIVE doit etre une vraie cle pk_live_ (mode live de Stripe)."
}
$weatherKey = $envVars['OPENWEATHER_API_KEY']
if (-not $weatherKey -or $weatherKey -like 'votre_*') {
    Stop-Build "OPENWEATHER_API_KEY manquante dans env.prod."
}
Write-Ok "Cles de production (Stripe live, meteo)"

# --- 2. Signature Android ------------------------------------------------------
# Sans key.properties, Gradle signe avec la cle de debug : Google Play refuse
if (-not (Test-Path 'android/key.properties')) {
    Stop-Build "android/key.properties introuvable : l'app serait signee avec la cle de debug."
}
Write-Ok "Signature Android (android/key.properties)"

# --- 3. Etat du depot ----------------------------------------------------------
$branch = (git rev-parse --abbrev-ref HEAD).Trim()
$dirty = git status --porcelain --untracked-files=no
if ($branch -ne 'main' -or $dirty) {
    $reason = @()
    if ($branch -ne 'main') { $reason += "branche '$branch' au lieu de main" }
    if ($dirty) { $reason += "changements non commites" }
    if (-not $Force) {
        Stop-Build ("Depot pas pret : " + ($reason -join ', ') + ". Relancez avec -Force pour passer outre.")
    }
    Write-Host "   !!  $($reason -join ', ') (accepte avec -Force)" -ForegroundColor Yellow
} else {
    Write-Ok "Branche main, aucun changement en attente"
}
$commit = (git rev-parse --short HEAD).Trim()

# --- 4. Version ----------------------------------------------------------------
$versionLine = Select-String -Path 'pubspec.yaml' -Pattern '^version:\s*(.+)$' | Select-Object -First 1
$version = $versionLine.Matches[0].Groups[1].Value.Trim()
Write-Ok "Version $version (commit $commit)"
Write-Host "        Google Play refuse un numero de build deja envoye : augmentez" -ForegroundColor DarkGray
Write-Host "        le chiffre apres le + dans pubspec.yaml a chaque envoi." -ForegroundColor DarkGray

# --- 5. Verifications ----------------------------------------------------------
if (-not $SkipTests) {
    Write-Host ""
    Write-Host "Analyse du code..." -ForegroundColor Cyan
    flutter analyze --no-fatal-infos lib/
    if ($LASTEXITCODE -ne 0) { Stop-Build "flutter analyze a trouve des erreurs." }

    Write-Host ""
    Write-Host "Tests..." -ForegroundColor Cyan
    flutter test
    if ($LASTEXITCODE -ne 0) { Stop-Build "Des tests echouent." }
    Write-Ok "Analyse et tests"
}

# --- 6. Build ------------------------------------------------------------------
$defines = @('--dart-define=ENV=production')
foreach ($key in $envVars.Keys) {
    $value = $envVars[$key]
    if ($value -ne '' -and $key -ne 'ENV') {
        $defines += "--dart-define=$key=$value"
    }
}

Write-Host ""
Write-Host "Construction ($Target, release)..." -ForegroundColor Cyan
flutter build $Target --release @defines
if ($LASTEXITCODE -ne 0) { Stop-Build "Le build a echoue." }

$output = if ($Target -eq 'appbundle') {
    'build\app\outputs\bundle\release\app-release.aab'
} else {
    'build\app\outputs\flutter-apk\app-release.apk'
}

Write-Host ""
Write-Host "Build de production pret" -ForegroundColor Green
Write-Host "   Fichier : $output"
Write-Host "   Version : $version (commit $commit)"
Write-Host "   API     : https://deneigeauto-production.up.railway.app/api"
Write-Host ""
