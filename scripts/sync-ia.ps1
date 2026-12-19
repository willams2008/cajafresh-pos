<#
.SYNOPSIS
    Sincronizacion segura Multi-IA / Multi-PC para Caja Fresh POS via GitHub.
.PARAMETER Action
    Accion a ejecutar: status (default), pull o push.
.PARAMETER Message
    Mensaje del commit (requerido para push; si se omite se solicita por consola).
.PARAMETER SkipTests
    Omite la ejecucion de `npm test` durante push (no recomendado).
#>

[CmdletBinding()]
param(
    [ValidateSet('status', 'pull', 'push')]
    [string]$Action = 'status',

    [string]$Message = '',

    [switch]$SkipTests
)

$ErrorActionPreference = 'Stop'

# Resolver la raiz del repositorio a partir de la ubicacion de este script (scripts/)
$repoRoot = Split-Path -Parent $PSScriptRoot
Push-Location -LiteralPath $repoRoot

function Show-BuzonIA {
    $handoffPath = Join-Path $repoRoot 'AI_HANDOFF.md'
    Write-Host ""
    Write-Host "=== BUZON DE MENSAJES ENTRE IAs (AI_HANDOFF.md) ===" -ForegroundColor Cyan
    if (-not (Test-Path -LiteralPath $handoffPath)) {
        Write-Host "[AVISO] No se encontro AI_HANDOFF.md en la raiz del repositorio." -ForegroundColor Yellow
        return
    }

    $lines = Get-Content -LiteralPath $handoffPath -Encoding UTF8
    $inSection = $false
    $foundAny = $false
    foreach ($line in $lines) {
        if ($line -match '^##\s+Buz.n de Mensajes entre IAs') {
            $inSection = $true
            $foundAny = $true
            continue
        }
        if ($inSection -and $line -match '^##\s+') {
            break
        }
        if ($inSection) {
            Write-Host $line
        }
    }
    if (-not $foundAny) {
        Write-Host "[AVISO] No se encontro la seccion '## Buzon de Mensajes entre IAs' en AI_HANDOFF.md." -ForegroundColor Yellow
    }
}

function Get-CurrentBranch {
    $branch = (& git rev-parse --abbrev-ref HEAD 2>$null).Trim()
    if (-not $branch -or $LASTEXITCODE -ne 0) {
        throw "No se pudo determinar la rama actual de Git."
    }
    return $branch
}

try {
    switch ($Action) {
        'status' {
            $branch = Get-CurrentBranch
            Write-Host "=== ESTADO MULTI-IA (CAJA FRESH POS) ===" -ForegroundColor Cyan
            Write-Host ("Repositorio : " + $repoRoot)
            Write-Host ("Rama actual : " + $branch) -ForegroundColor Green
            Write-Host ""
            Write-Host "--- git status -sb ---" -ForegroundColor Gray
            & git status -sb
            $porcelain = @(& git status --porcelain)
            $count = ($porcelain | Where-Object { $_ -and $_.Trim().Length -gt 0 }).Count
            Write-Host ""
            Write-Host ("Archivos modificados / sin seguimiento: " + $count) -ForegroundColor Yellow
            Show-BuzonIA
        }

        'pull' {
            $dirty = @(& git status --porcelain | Where-Object { $_ -and $_.Trim().Length -gt 0 })
            if ($dirty.Count -gt 0) {
                Write-Host "[BLOQUEADO] Hay $($dirty.Count) archivo(s) con cambios locales sin confirmar." -ForegroundColor Yellow
                Write-Host "Para evitar perder trabajo, primero haz commit/push o guarda los cambios antes de ejecutar -Action pull." -ForegroundColor Yellow
                exit 1
            }

            Write-Host "Obteniendo cambios remotos (git fetch origin)..." -ForegroundColor Cyan
            & git fetch origin
            if ($LASTEXITCODE -ne 0) {
                throw "Fallo 'git fetch origin'."
            }

            $branch = Get-CurrentBranch
            Write-Host ("Actualizando rama '$branch' (git pull --rebase)...") -ForegroundColor Cyan
            & git pull --rebase origin $branch
            if ($LASTEXITCODE -ne 0) {
                throw "Fallo 'git pull --rebase origin $branch'. Revisa conflictos antes de continuar."
            }

            Write-Host "[OK] Repositorio actualizado correctamente." -ForegroundColor Green
            Show-BuzonIA
        }

        'push' {
            if ([string]::IsNullOrWhiteSpace($Message)) {
                $Message = Read-Host "Ingresa el mensaje de commit"
            }
            if ([string]::IsNullOrWhiteSpace($Message)) {
                Write-Host "[CANCELADO] Se requiere un mensaje de commit para hacer push." -ForegroundColor Yellow
                exit 1
            }

            # Verificar archivos sensibles ya rastreados (permitiendo plantillas .env.example)
            $trackedSensitive = @(& git ls-files | Where-Object {
                $_ -match '(^|/)(\.env(\..+)?|.*\.db(-wal|-shm|-journal)?)$' -and
                $_ -notmatch '(^|/)\.env\.(example|sample|template)$'
            })
            if ($trackedSensitive.Count -gt 0) {
                Write-Host "[BLOQUEADO] Se detectaron archivos prohibidos rastreados por Git:" -ForegroundColor Red
                $trackedSensitive | ForEach-Object { Write-Host ("  - " + $_) -ForegroundColor Red }
                exit 1
            }

            # Ejecutar pruebas unitarias antes de publicar (salvo -SkipTests)
            if (-not $SkipTests) {
                Write-Host "Ejecutando pruebas unitarias (npm test)..." -ForegroundColor Cyan
                $npmExe = Get-Command npm.cmd -ErrorAction SilentlyContinue
                if ($npmExe) {
                    & $npmExe.Source test
                } else {
                    npm test
                }
                if ($LASTEXITCODE -ne 0) {
                    Write-Host "[BLOQUEADO] 'npm test' fallo. Corrige los errores antes de hacer push." -ForegroundColor Red
                    exit 1
                }
                Write-Host "[OK] Pruebas unitarias en verde." -ForegroundColor Green
            } else {
                Write-Host "[AVISO] -SkipTests activado: se omitio npm test." -ForegroundColor Yellow
            }

            # Preparar staging respetando .gitignore
            Write-Host "Preparando archivos (git add -A)..." -ForegroundColor Cyan
            & git add -A
            if ($LASTEXITCODE -ne 0) {
                throw "Fallo 'git add -A'."
            }

            # Bloquear archivos .env o *.db en staging
            $stagedFiles = @(& git diff --cached --name-only | Where-Object { $_ -and $_.Trim().Length -gt 0 })
            if ($stagedFiles.Count -eq 0) {
                Write-Host "[INFO] No hay cambios en staging para confirmar." -ForegroundColor Yellow
                exit 0
            }

            $stagedSensitive = @($stagedFiles | Where-Object {
                $_ -match '(^|/)(\.env(\..+)?|.*\.db(-wal|-shm|-journal)?)$' -and
                $_ -notmatch '(^|/)\.env\.(example|sample|template)$'
            })
            if ($stagedSensitive.Count -gt 0) {
                & git reset --quiet
                Write-Host "[BLOQUEADO] Intento de subir archivos sensibles (.env o *.db):" -ForegroundColor Red
                $stagedSensitive | ForEach-Object { Write-Host ("  - " + $_) -ForegroundColor Red }
                exit 1
            }

            # Bloquear llaves secretas reales en lineas agregadas (evita falsos positivos en SQL GRANT ... service_role)
            $diffCheckFiles = @($stagedFiles | Where-Object {
                $_ -ne 'AI_HANDOFF.md' -and $_ -ne 'scripts/sync-ia.ps1'
            })
            if ($diffCheckFiles.Count -gt 0) {
                $diffLines = & git diff --cached --unified=0 -- @diffCheckFiles
                $secretPattern = '^\+[^+].*(sb_secret_[A-Za-z0-9_-]+|SUPABASE_SERVICE_ROLE_KEY\s*=\s*[''"]?eyJ|service_role[''"]?\s*[:=]\s*[''"]?eyJ)'
                $leakedLines = @($diffLines | Where-Object { $_ -match $secretPattern })
                if ($leakedLines.Count -gt 0) {
                    & git reset --quiet
                    Write-Host "[BLOQUEADO] Se detecto una llave privada/secret en el diff staged. Revisa y eliminala:" -ForegroundColor Red
                    $leakedLines | Select-Object -First 5 | ForEach-Object { Write-Host ("  " + $_) -ForegroundColor Red }
                    exit 1
                }
            }

            $branch = Get-CurrentBranch
            Write-Host ("Creando commit en '$branch'...") -ForegroundColor Cyan
            & git commit -m $Message
            if ($LASTEXITCODE -ne 0) {
                throw "Fallo 'git commit'."
            }

            Write-Host ("Publicando en origin/$branch...") -ForegroundColor Cyan
            & git push -u origin $branch
            if ($LASTEXITCODE -ne 0) {
                throw "Fallo 'git push -u origin $branch'."
            }

            Write-Host "[OK] Cambios publicados correctamente en origin/$branch." -ForegroundColor Green
        }
    }
} finally {
    Pop-Location
}
