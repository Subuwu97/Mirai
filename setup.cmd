@echo off
REM One-time setup (Windows). Extra options are passed through, e.g. setup.cmd --host fukuoka
cd /d "%~dp0"
where node >nul 2>nul || (echo Install Node.js 20.19+ first: https://nodejs.org & pause & exit /b 1)
where ffmpeg >nul 2>nul || echo Note: ffmpeg is needed for video. Install it with:  winget install Gyan.FFmpeg
call npm run setup -- %*
pause
