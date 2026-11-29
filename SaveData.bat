@echo off
title SaveData Server
cd /d "%~dp0"

:: Check if port 3456 is already running
netstat -ano | findstr ":3456 " | findstr "LISTENING" >nul
if %errorlevel% neq 0 (
  start "SaveData Server" /min cmd /c "node server.js"
  timeout /t 2 /nobreak >nul
)

:: Open SaveData as a standalone app window (Edge or Chrome)
where msedge >nul 2>&1
if %errorlevel%==0 (
  start "" msedge --app=http://localhost:3456
  exit /b
)

where chrome >nul 2>&1
if %errorlevel%==0 (
  start "" chrome --app=http://localhost:3456
  exit /b
)

start "" http://localhost:3456
