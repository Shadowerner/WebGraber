@echo off
cd /d "%~dp0"
where node >nul 2>nul || (echo Node.js 20+ est requis pour ce mode : https://nodejs.org & pause & exit /b 1)
node src\server.js --open
