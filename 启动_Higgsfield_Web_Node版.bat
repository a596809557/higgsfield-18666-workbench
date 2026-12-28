@echo off
cd /d "%~dp0"
set "NODE_EXE=%~dp0node\node.exe"
if not exist "%NODE_EXE%" set "NODE_EXE=node.exe"
start "Higgsfield Web Node Server - Keep Open" "%NODE_EXE%" "%~dp0web_higgsfield\server.mjs"
timeout /t 1 /nobreak >nul
start "" "http://127.0.0.1:18666"
