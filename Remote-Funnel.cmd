@echo off
setlocal
set "TS=%ProgramFiles%\Tailscale\tailscale.exe"

echo ========================================================================================================================
echo WARNING: Tailscale Funnel!
echo ========================================================================================================================
echo This exposes your SillyTavern to the public Internet over HTTPS through Tailscale Funnel.
echo Anyone who knows the URL can reach it while Funnel is active. Enable basic auth or a whitelist in config.yaml first.
echo.
echo Requirements: Tailscale installed and logged in, MagicDNS and HTTPS Certificates enabled, and the funnel ACL attribute.
echo See https://tailscale.com/kb/1223/funnel for details.
echo.
echo To abort, press Ctrl+C or close this window now!
echo.

if not exist "%TS%" (
    echo ERROR: Tailscale not found at "%TS%".
    echo Install it from https://tailscale.com/download and run this script again.
    pause
    exit /b 1
)

netstat -ano | findstr /R /C:":8000 .*LISTENING" >nul
if errorlevel 1 echo WARNING: nothing is listening on port 8000. Start SillyTavern first, then run this script.
echo.
pause

echo Starting Tailscale Funnel for localhost:8000 ^(press Ctrl+C to stop^)...
"%TS%" funnel 8000

echo.
echo Resetting Tailscale Funnel...
"%TS%" funnel reset
pause
