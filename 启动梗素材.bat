@echo off
cd /d "%~dp0app"
if not exist "out\main\index.js" (
  echo First launch: building...
  call npm run build
)
start "" "node_modules\electron\dist\electron.exe" .
exit