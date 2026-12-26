#!/usr/bin/env bash
# ============================================================================
# One-shot setup: installs this repo's dependencies. Pure API testing needs no browser binaries (no `page`/`browser` fixture is used here), so there is no `playwright install` step.
#
# Packages - the @automation/* ones too - are installed BY VERSION from the npm registry in NPM_REGISTRY_URL: the
# versions are the ones in package.json. To pick up a newer version of a package, change its version there and run
# `npm install` (README: Upgrading a package).
#
# Without these packages in a registry yet - or to try a change you have not published - use local mode:
#   ./scripts/setup.sh --local
# It builds the sibling repos this one depends on (referenced-automation-utils), keeps their .tgz files in
# ../shared-packages and installs those instead. Nothing in package.json or package-lock.json changes. The sibling
# repos must be checked out next to this one. (USE_LOCAL_PACKAGES=1 does the same.)
#
# Usage: ./scripts/setup.sh [--local] [--no-extensions]
#   --no-extensions  do not install the recommended VS Code extensions (create-package uses it: building a package must not touch your editor)
# ============================================================================
set -euo pipefail
cd "$(dirname "$0")/.."

LOCAL=0
EXTENSIONS=1
for arg in "$@"; do
  if [ "$arg" = "--local" ]; then LOCAL=1; fi
  if [ "$arg" = "--no-extensions" ]; then EXTENSIONS=0; fi
done
if [ "${USE_LOCAL_PACKAGES:-}" = "1" ]; then LOCAL=1; fi

# Every npm command below fetches packages from this registry.
if [ -n "${NPM_REGISTRY_URL:-}" ]; then
  npm config set registry "$NPM_REGISTRY_URL"
else
  echo "NOTE: NPM_REGISTRY_URL is not set - npm keeps using the registry it is already configured with ($(npm config get registry))."
fi

# Fail early, with the fix, if Node does not trust the HTTPS certificate of the registry - usually a company proxy that
# re-signs HTTPS. The fix is NODE_EXTRA_CA_CERTS, never NODE_TLS_REJECT_UNAUTHORIZED=0 (scripts/check-tls.js explains).
node scripts/check-tls.js || exit 1

SHARED_PACKAGES_DIR="../shared-packages"

# Builds <repo_name> into $SHARED_PACKAGES_DIR unless a tarball built from its current source is there. Needs <repo_name> checked out as a
# sibling of this repo; its own create-package.sh --local builds the packages IT depends on first.
ensure_package() {
  local repo_name="$1"
  local wanted
  wanted="$(latest_tarball "$repo_name")"
  local repo_dir="../${repo_name}"
  if [ -n "$wanted" ] && [ -f "$wanted" ]; then
    # Without the sibling checkout there is nothing to compare with or to build from.
    if [ ! -f "$repo_dir/package.json" ] || node scripts/package-source.js check "$repo_dir" "$wanted"; then
      echo "== ${repo_name}: already packaged ($(basename "$wanted")) =="
      return
    fi
    echo "== ${repo_name}: $(basename "$wanted") was not built from the source in ${repo_dir}: building it again =="
  fi
  if [ ! -d "$repo_dir" ]; then
    echo "ERROR: ${repo_name} is not packaged and not checked out at ${repo_dir}." >&2
    echo "Clone it as a sibling of this repo first (from your internal Git server - the network here does not reach public GitHub):" >&2
    echo "  git clone <internal-git-server-url>/${repo_name}.git ${repo_dir}" >&2
    exit 1
  fi
  echo "== Building ${repo_name} (dependency) =="
  ( cd "$repo_dir" && ./scripts/create-package.sh --local "$SHARED_PACKAGES_DIR" )
}

# The tarball setup installs for a package: the one of the version its sibling checkout has NOW. An older tarball left in
# $SHARED_PACKAGES_DIR is ignored - it could carry a bug that a newer version fixed. Without the sibling checkout, the
# newest tarball there is.
latest_tarball() {
  local repo_name="$1"
  if [ -f "../${repo_name}/package.json" ]; then
    echo "$SHARED_PACKAGES_DIR/automation-${repo_name}-$(node scripts/package-version.js "../${repo_name}").tgz"
  else
    ls "$SHARED_PACKAGES_DIR"/automation-"$repo_name"-*.tgz 2>/dev/null | sort -V | tail -1 || true
  fi
}

if [ "$LOCAL" = "1" ]; then
  echo ""
  echo "== Local mode: making sure the @automation packages exist in ${SHARED_PACKAGES_DIR} =="
  ensure_package referenced-automation-utils
  echo ""
  echo "== Installing dependencies (the @automation packages from ${SHARED_PACKAGES_DIR}; package.json and the lockfile stay as they are) =="
  npm install --no-save --no-audit --no-fund "$(latest_tarball referenced-automation-utils)"
else
  echo ""
  echo "== Installing dependencies from the registry =========================="
  npm ci || {
    echo "" >&2
    echo "npm ci failed. If it stopped on an @automation/* package, that version is not in the registry yet:" >&2
    echo "publish it (see the README: Publishing a package) or run ./scripts/setup.sh --local." >&2
    exit 1
  }
fi

if [ "$EXTENSIONS" = "1" ]; then
  echo ""
  echo "== VS Code extensions (optional: a failure here never stops setup) =="
  node scripts/install-vscode-extensions.js || true
fi

echo ""
echo "Setup complete. Try: npm test"
