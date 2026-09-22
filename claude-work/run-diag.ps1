# Iva: сбор диагностики с VPS. Запуск: правой кнопкой -> "Выполнить с помощью PowerShell"
# Скрипт только читает состояние сервера. Ничего не перезапускает и не меняет.

$ErrorActionPreference = 'Continue'
$dir = Split-Path -Parent $MyInvocation.MyCommand.Path
$key = Join-Path $env:USERPROFILE ".ssh\iva_codex_20260711"
$sh  = Join-Path $dir "remote-diag.sh"
$out = Join-Path $dir ("diag-" + (Get-Date -Format "yyyyMMdd-HHmm") + ".txt")

if (-not (Test-Path $key)) { Write-Host "Не найден ключ: $key" -ForegroundColor Red; Read-Host "Enter"; exit 1 }
if (-not (Test-Path $sh))  { Write-Host "Не найден remote-diag.sh рядом со скриптом" -ForegroundColor Red; Read-Host "Enter"; exit 1 }

Write-Host "Подключаюсь к 89.208.96.210 и собираю диагностику..." -ForegroundColor Cyan
Write-Host "Это займёт примерно 1-3 минуты (iva doctor небыстрый)." -ForegroundColor DarkGray

cmd /c "ssh -i ""$key"" -o StrictHostKeyChecking=accept-new -o ConnectTimeout=20 root@89.208.96.210 ""bash -s"" < ""$sh"" > ""$out"" 2>&1"

if (Test-Path $out) {
    $size = (Get-Item $out).Length
    Write-Host ""
    Write-Host "Готово. Файл: $out" -ForegroundColor Green
    Write-Host "Размер: $size байт" -ForegroundColor Green
    Write-Host ""
    Write-Host "Теперь просто напишите в чат Клоду: 'диагностика готова'." -ForegroundColor Yellow
} else {
    Write-Host "Файл не создан — что-то пошло не так с подключением." -ForegroundColor Red
}
Read-Host "Нажмите Enter, чтобы закрыть"
