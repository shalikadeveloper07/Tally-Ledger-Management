@echo off
title Tally Ledger Management Server
echo ========================================================
echo  Stopping old Node.js processes and starting fresh...
echo ========================================================
taskkill /F /IM node.exe >nul 2>&1
timeout /t 1 /nobreak >nul
echo.
echo Starting Node.js Server on port 3501...
echo.
node Index.js
pause
