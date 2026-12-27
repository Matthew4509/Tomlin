@echo off
rem Starts TOMLIN without installing it and opens it in its own window (Install TOMLIN.cmd installs it
rem instead, with a Start menu entry and no console window). Nothing loads until you press Connect. Closing this window stops TOMLIN and every model it loaded, and frees the memory.
title TOMLIN
cd /d "%~dp0"
rem The copy's own Node.js (runtime\node) first, so a PC without Node.js runs it too.
if exist "%~dp0runtime\node\node.exe" set "PATH=%~dp0runtime\node;%PATH%"
where node >nul 2>nul || (echo Node.js is not installed. Install it from https://nodejs.org ^(version 22.18 or newer^), then start TOMLIN again. & pause & exit /b 1)
node -e "const [a,b]=process.versions.node.split('.').map(Number);process.exit(a>22||(a===22&&b>=18)?0:1)" || (echo This Node.js is too old for TOMLIN. Install version 22.18 or newer from https://nodejs.org, then start TOMLIN again. & pause & exit /b 1)
rem sharp's Windows build is an optional package of its own: without it TOMLIN stops at start, so both are looked for.
set SM_NO_PIC=
if not exist node_modules\sharp set SM_NO_PIC=1
if not exist node_modules\@img\sharp-win32-x64\lib set SM_NO_PIC=1
if defined SM_NO_PIC (echo Installing the picture tools ^(one time^)... & call npm install --omit=dev --include=optional --no-audit --no-fund || (pause & exit /b 1))
rem A missing model runner is downloaded once; when that fails (offline, or a virus scanner took it) TOMLIN still starts.
set SM_FETCHED=
if not exist runtime\llama-cpu\llama-server.exe (echo The model runners ^(the small programs that load a model and make it write or draw^) are missing. Downloading them now... & set "SM_FETCHED=1" & call npm run fetch || (echo The model runners could not be downloaded ^(no internet, or a virus scanner took one^). TOMLIN starts without them: no model loads until they are back. Start TOMLIN again when online, or use Repair install.))
if not defined SM_FETCHED if not exist runtime\sd-cpu\sd-server.exe (echo The model runners ^(the small programs that load a model and make it write or draw^) are missing. Downloading them now... & call npm run fetch || (echo The model runners could not be downloaded ^(no internet, or a virus scanner took one^). TOMLIN starts without them: no model loads until they are back. Start TOMLIN again when online, or use Repair install.))
rem The model runners need Microsoft's Visual C++ Runtime (src/vcrt.ts); a clean Windows lacks it. Said, not stopped.
set SM_NO_VCRT=
for %%f in (vcruntime140.dll vcruntime140_1.dll msvcp140.dll msvcp140_1.dll msvcp140_atomic_wait.dll msvcp140_codecvt_ids.dll vcomp140.dll) do if not exist "%SystemRoot%\System32\%%f" set SM_NO_VCRT=1
if defined SM_NO_VCRT (echo. & echo  This PC does not have the Microsoft Visual C++ Runtime, which the model runners ^(the small programs that load a model and make it write or draw^) need: TOMLIN opens, but no model will load. & echo  Install it from Microsoft: https://aka.ms/vc14/vc_redist.x64.exe ^(or run "Install TOMLIN.cmd", which offers it^), then press Connect. & echo.)
rem The browser opens once TOMLIN is ready (src/server.ts), not before.
if not defined TOMLIN_NO_BROWSER set TOMLIN_OPEN=1
rem TOMLIN ends with code 75 to start again (to bring in an older copy's data, or put a backup back), and with
rem code 76 to start a newer copy beside this one (an update from GitHub, a zip or a linked PC): its folder is in next-copy.txt.
set TOMLIN_LOOP=1
:run
node src/server.ts
set "TOMLIN_CODE=%errorlevel%"
rem A new copy that answered once (src/server.ts leaves .started-ok) is the one to keep: no going back from here on.
if exist ".started-ok" (del ".started-ok" & set TOMLIN_PREV=& set TOMLIN_FAILED=)
rem 78: the installed program (TOMLIN.exe) took over from this one (My PC, Repair install): this window closes.
if %TOMLIN_CODE%==78 exit /b 0
rem 77: TOMLIN already runs (its lines above say where): nothing to start again.
if %TOMLIN_CODE%==77 (pause & exit /b 1)
if %TOMLIN_CODE%==75 (set TOMLIN_OPEN=& echo Starting TOMLIN again... & goto run)
if %TOMLIN_CODE%==76 goto next
if defined TOMLIN_PREV goto back
pause
exit /b
:back
rem The new copy (pushed from a linked PC) ended before it ever answered: the copy before it starts again.
echo The new version did not start. Starting the version before it again...
set "TOMLIN_FAILED=%CD%"
cd /d "%TOMLIN_PREV%"
if exist "%CD%\runtime\node\node.exe" set "PATH=%CD%\runtime\node;%PATH%"
set TOMLIN_PREV=
set TOMLIN_OPEN=
goto run
:next
rem With no new copy to start (its folder not named, or gone: a virus scanner can take it), this copy starts again.
if not exist next-copy.txt (echo The new version's folder was not named. Starting this version again... & set TOMLIN_OPEN=& goto run)
rem next-copy.txt is UTF-8 (src/server/core.ts): read in that code page, so a folder with an accented letter is found.
set SM_CP=
for /f "tokens=2 delims=:." %%c in ('chcp') do set "SM_CP=%%c"
chcp 65001 >nul
set /p TOMLIN_NEXT=<next-copy.txt
if defined SM_CP chcp %SM_CP% >nul
if not exist "%TOMLIN_NEXT%\src\server.ts" (echo The new version is not in "%TOMLIN_NEXT%". Starting this version again... & del next-copy.txt & set TOMLIN_OPEN=& goto run)
del next-copy.txt
set "TOMLIN_PREV=%CD%"
cd /d "%TOMLIN_NEXT%"
rem The new copy runs on its own Node.js when it has one (the PATH above named the first copy's).
if exist "%CD%\runtime\node\node.exe" set "PATH=%CD%\runtime\node;%PATH%"
set TOMLIN_OPEN=
echo TOMLIN was updated. Starting the new version in "%CD%" ...
goto run
