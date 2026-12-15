@echo off
setlocal
pushd "%~dp0" || exit /b 1
if defined VERSIONSPORT_VENV (
    set "server_python=%VERSIONSPORT_VENV%\Scripts\python.exe"
) else (
    set "server_python=%LOCALAPPDATA%\VersionSport\venv\Scripts\python.exe"
    if not exist "%LOCALAPPDATA%\VersionSport\venv\Scripts\python.exe" set "server_python=.venv\Scripts\python.exe"
)
if not exist "%server_python%" (
    echo Create the Python 3.12 virtual environment and install requirements first.
    echo See VersionSport\SETUP_GUIDE.md.
    popd
    exit /b 1
)
"%server_python%" -X utf8 -u api_server.py
set "server_exit_code=%errorlevel%"
popd
exit /b %server_exit_code%
