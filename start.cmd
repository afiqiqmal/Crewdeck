@echo off
rem Crewdeck: starts the server on this machine and opens its window. Close the window to stop.
cd /d "%~dp0"
rem A release bundle brings its own Node.js (runtime\); a clone uses the one installed.
set "NODE=node"
if exist "runtime\node.exe" set "NODE=%CD%\runtime\node.exe"
rem An update cut short between its two renames: the old Node.js is still there, and the launcher puts it back.
if not exist "runtime\node.exe" if exist "runtime\node.old.exe" set "NODE=%CD%\runtime\node.old.exe"
rem An update cut short while it swapped scripts\ (release bundle): the old folder goes back first, or nothing could run
rem the launcher that undoes the rest of it.
if not exist "scripts\desk.mjs" if exist ".update-old\scripts\desk.mjs" move ".update-old\scripts" "scripts" >nul
rem Stopped with an error: keep the window open so the reason can be read. One line, in brackets, ending in exit:
rem cmd reads it whole before running it, so it never reads this file again. An update may replace it meanwhile, and
rem cmd would carry on at the same byte in the new one.
("%NODE%" scripts\desk.mjs %* || pause) & exit /b
