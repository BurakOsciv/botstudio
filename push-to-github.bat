@echo off
setlocal
title Push BotStudio to GitHub
cd /d "%~dp0"

echo ============================================
echo   Push BotStudio to GitHub


echo ============================================
echo.
echo 1) Create a NEW empty repository on github.com (no README, no .gitignore).
echo 2) Paste its URL below (e.g. https://github.com/BurakOsciv/botstudio.git)
echo.
set /p REPO_URL="Repo URL: "

if "%REPO_URL%"=="" (
  echo No URL entered. Aborting.
  pause
  exit /b 1
)

git --version >nul 2>&1
if errorlevel 1 (
  echo Git is not installed. Download it from https://git-scm.com/download/win
  pause
  exit /b 1
)

if not exist .git (
  git init
  git branch -M main
)

git config user.email >nul 2>&1 || git config user.email "burak@local"
git config user.name >nul 2>&1 || git config user.name "BurakOsciv"

git add -A
git commit -m "BotStudio: local Discord bot IDE and host"
git remote remove origin >nul 2>&1
git remote add origin %REPO_URL%
git branch -M main
git push -u origin main

echo.
echo Done! Check: %REPO_URL%
pause
