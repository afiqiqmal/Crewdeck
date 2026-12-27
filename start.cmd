@echo off
rem Crewdeck: starts the server on this machine and opens its window. Close the window to stop.
cd /d "%~dp0"
rem A release bundle brings its own Node.js (runtime\); a clone uses the one installed.
set "NODE=node"
if exist "runtime\node.exe" set "NODE=%CD%\runtime\node.exe"
rem An update cut short between its two renames: the old Node.js is still there, and the launcher puts it back.
if not exist "runtime\node.exe" if exist "runtime\node.old.exe" set "NODE=%CD%\runtime\node.old.exe"
rem Stopped with an error: keep the window open so the reason can be read.
"%NODE%" scripts\desk.mjs %* || pause
