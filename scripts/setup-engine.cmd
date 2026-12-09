@echo off
setlocal EnableExtensions DisableDelayedExpansion
chcp 65001 >nul
set "PYTHONUTF8=1"
set "setup=%~dp0scripts\setup_engine.py"
if not exist "%setup%" set "setup=%~dp0setup_engine.py"
set "userPython=%LocalAppData%\Programs\Python\Python313\python.exe"

echo 한겹 엔진 설정
echo 처음 한 번 모델과 실행 환경을 내려받습니다. 설치하는 동안 이 창을 열어 두세요.
call :findPython
if not errorlevel 1 goto install
where winget >nul 2>nul
if errorlevel 1 goto missing
echo Python 3.13을 현재 사용자 계정에 설치합니다.
winget install --id Python.Python.3.13 --exact --source winget --scope user --architecture x64
if errorlevel 1 goto missing
call :findPython
if errorlevel 1 goto missing

:install
"%runner%" %versionArg% -X utf8 "%setup%"
set "result=%errorlevel%"
if "%result%"=="0" echo 한겹에서 곡을 열 수 있어요.
pause
exit /b %result%

:missing
echo python.org에서 Windows용 Python 3.13 x64를 설치한 뒤 한겹 엔진 설정을 다시 열어 주세요.
pause
exit /b 1

:findPython
set "versionArg="
set "runner=%userPython%"
if not exist "%runner%" goto checkLauncher
call :checkPython
if not errorlevel 1 exit /b 0
:checkLauncher
py -3.13 -c "import sys,sysconfig; sys.exit(sysconfig.get_platform() != 'win-amd64')" >nul 2>nul
if errorlevel 1 goto checkPath
set "runner=py"
set "versionArg=-3.13"
exit /b 0
:checkPath
set "runner=python"
:checkPython
"%runner%" -c "import sys,sysconfig; sys.exit(sys.version_info[:2] != (3,13) or sysconfig.get_platform() != 'win-amd64')" >nul 2>nul
exit /b %errorlevel%
