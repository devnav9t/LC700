@echo off
rem Starts the LC750 tracker on Windows and opens it in your browser.
rem   start.bat                 local only (this computer)
rem   start.bat --lan           also reachable from phones / tablets on your Wi-Fi
rem   start.bat --lan --https   same, over HTTPS (needed to install the app on Android; see README)
cd /d "%~dp0"
where node >nul 2>nul
if errorlevel 1 (
  echo Node.js was not found. Install it from https://nodejs.org and try again.
  pause
  exit /b 1
)
if "%PORT%"=="" set PORT=3000
set SCHEME=http
for %%A in (%*) do if /i "%%A"=="--https" set SCHEME=https
if "%SCHEME%"=="https" (
  if not exist "certs\cert.pem" (
    echo No certificate found in certs\ - creating one...
    node scripts\make_cert.js
    if errorlevel 1 (
      pause
      exit /b 1
    )
  )
)
start "" /b cmd /c "timeout /t 2 /nobreak >nul & start %SCHEME%://localhost:%PORT%"
node server.js %*
pause
