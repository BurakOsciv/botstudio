@echo off
title Discord Bot Studio
cd /d "%~dp0"

if not exist node_modules (
  echo Installing dependencies...
  call npm install
)

echo Starting Discord Bot Studio on http://localhost:3000 ...
start "" http://localhost:3000
node server.js
pause
