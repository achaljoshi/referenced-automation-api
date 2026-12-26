@echo off
REM ============================================================================
REM One-shot setup: installs this repo's dependencies. Pure API testing needs no browser binaries (no `page`/`browser` fixture is used here), so there is no `playwright install` step.
REM
REM Packages - the @automation\* ones too - are installed BY VERSION from the npm registry in NPM_REGISTRY_URL: the
REM versions are the ones in package.json. To pick up a newer version of a package, change its version there and run
REM `npm install` (README: Upgrading a package).
REM
REM Without these packages in a registry yet - or to try a change you have not published - use local mode:
REM   .\scripts\setup.bat --local
REM It builds the sibling repos this one depends on (referenced-automation-utils), keeps their .tgz
REM files in ..\shared-packages and installs those instead. Nothing in package.json or package-lock.json changes. The
REM sibling repos must be checked out next to this one. (USE_LOCAL_PACKAGES=1 does the same.)
REM
REM Usage: .\scripts\setup.bat [--local]   (PowerShell needs the .\ ; plain scripts\setup.bat works only in cmd.exe)
REM        Set the registry first: PowerShell  $env:NPM_REGISTRY_URL = "YOUR_REGISTRY_URL"   cmd.exe  set NPM_REGISTRY_URL=YOUR_REGISTRY_URL
REM ============================================================================
setlocal enabledelayedexpansion
cd /d "%~dp0\.."

set "LOCAL=0"
set "EXTENSIONS=1"
for %%A in (%*) do (
  if "%%~A"=="--local" set "LOCAL=1"
  if "%%~A"=="--no-extensions" set "EXTENSIONS=0"
)
if "%USE_LOCAL_PACKAGES%"=="1" set "LOCAL=1"
set "SHARED_PACKAGES_DIR=..\shared-packages"

REM Every npm command below fetches packages from this registry.
if defined NPM_REGISTRY_URL (
  call npm config set registry "%NPM_REGISTRY_URL%"
) else (
  echo NOTE: NPM_REGISTRY_URL is not set - npm keeps using the registry it is already configured with.
)

REM Fail early, with the fix, if Node does not trust the HTTPS certificate of the registry - usually a company proxy that
REM re-signs HTTPS. The fix is NODE_EXTRA_CA_CERTS, never NODE_TLS_REJECT_UNAUTHORIZED=0.
call node scripts\check-tls.js
if errorlevel 1 exit /b 1

if "%LOCAL%"=="1" (
  echo.
  echo == Local mode: making sure the @automation packages exist in %SHARED_PACKAGES_DIR% ==
  call :ensure_package referenced-automation-utils
  if errorlevel 1 exit /b 1
  call :latest_tarball referenced-automation-utils TARBALL_0
  echo.
  echo == Installing dependencies ^(the @automation packages from %SHARED_PACKAGES_DIR%; package.json and the lockfile stay as they are^) ==
  call npm install --no-save --no-audit --no-fund "!TARBALL_0!"
  if errorlevel 1 exit /b 1
) else (
  echo.
  echo == Installing dependencies from the registry ==========================
  call npm ci
  if errorlevel 1 (
    echo. 1>&2
    echo npm ci failed. If it stopped on an @automation\* package, that version is not in the registry yet: 1>&2
    echo publish it ^(see the README: Publishing a package^) or run .\scripts\setup.bat --local. 1>&2
    exit /b 1
  )
)

if "%EXTENSIONS%"=="1" (
  echo.
  echo == VS Code extensions ^(optional: a failure here never stops setup^) ==
  call node scripts\install-vscode-extensions.js
)

echo.
echo Setup complete. Try: npm test
endlocal
exit /b 0

:ensure_package
set "REPO_NAME=%~1"
set "FOUND="
call :latest_tarball %REPO_NAME% FOUND
set "REPO_DIR=..\%REPO_NAME%"
if not defined FOUND goto :build_package
if not exist "!FOUND!" goto :build_package
REM Without the sibling checkout there is nothing to compare with or to build from.
if not exist "%REPO_DIR%\package.json" goto :package_ready
node scripts\package-source.js check "%REPO_DIR%" "!FOUND!"
if not errorlevel 1 goto :package_ready
echo == %REPO_NAME%: the packaged file was not built from the source in %REPO_DIR%: building it again ==
goto :build_package

:package_ready
echo == %REPO_NAME%: already packaged ==
exit /b 0

:build_package
if not exist "%REPO_DIR%" (
  echo ERROR: %REPO_NAME% is not packaged and not checked out at %REPO_DIR%. 1>&2
  echo Clone it as a sibling of this repo first: 1>&2
  echo   git clone ^<internal-git-server-url^>/%REPO_NAME%.git %REPO_DIR% 1>&2
  echo Clone from your internal Git server: the network here does not reach public GitHub. 1>&2
  exit /b 1
)
echo == Building %REPO_NAME% (dependency) ==
pushd "%REPO_DIR%"
REM %REPO_DIR% is a sibling of this repo at the same depth, so the relative path to the shared packages folder is
REM unchanged after pushd. Its own create-package --local builds the packages IT depends on first.
call scripts\create-package.bat --local "%SHARED_PACKAGES_DIR%"
set "BUILD_RESULT=%ERRORLEVEL%"
popd
exit /b %BUILD_RESULT%

REM The tarball setup installs for a package: the one of the version its sibling checkout has NOW. An older tarball left in
REM %SHARED_PACKAGES_DIR% is ignored - it could carry a bug that a newer version fixed. Without the sibling checkout, the
REM newest tarball there is (last in name order).
:latest_tarball
set "LATEST="
if exist "..\%~1\package.json" (
  for /f "delims=" %%V in ('node scripts\package-version.js "..\%~1"') do set "LATEST=%SHARED_PACKAGES_DIR%\automation-%~1-%%V.tgz"
) else (
  for /f "delims=" %%F in ('dir /b /o:n "%SHARED_PACKAGES_DIR%\automation-%~1-*.tgz" 2^>nul') do set "LATEST=%SHARED_PACKAGES_DIR%\%%F"
)
set "%~2=%LATEST%"
exit /b 0
