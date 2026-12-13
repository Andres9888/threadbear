# Sourced by check.sh: whether a folder needs npm ci before its checks.
#
# packages_stale <dir>: its node_modules is npm's own install (a folder, not
# a link, with npm's hidden lock file) made before package-lock.json last
# changed, as after a merge or rebase that brought new packages. Mike's
# 10 Dec release added @tanstack/oracles to runner/, and a worktree's older
# install failed the runner typecheck until npm ci was run by hand. npm
# itself trusts its hidden lock file only while it's newer than
# package-lock.json. An install main-installs.ts stamped (the main checkout's)
# is left to it, as npm never runs in that checkout.
packages_stale() {
  local m="$1/node_modules"
  [ -d "$m" ] && [ ! -L "$m" ] && [ -f "$m/.package-lock.json" ] && [ ! -e "$m/.threadbear-installed.json" ] \
    && [ "$1/package-lock.json" -nt "$m/.package-lock.json" ]
}

# needs_packages <dir>: no node_modules yet, or a stale one.
needs_packages() {
  [ ! -d "$1/node_modules" ] || packages_stale "$1"
}
