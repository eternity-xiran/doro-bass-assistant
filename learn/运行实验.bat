@echo off
chcp 65001 >nul
cd /d "%~dp0"
title YIN pitch lab

echo ==========================================
echo   YIN pitch detection - hands-on lab
echo ==========================================
echo.

where node >nul 2>nul
if errorlevel 1 (
  echo [ERROR] node not found.
  echo.
  echo Install Node.js LTS from https://nodejs.org
  echo Then close this window and double-click again.
  echo.
  pause
  exit /b 1
)

node yin-lab.mjs

echo.
echo ==========================================
echo   Done. This window stays open.
echo ==========================================
pause
