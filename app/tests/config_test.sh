#!/bin/bash
# Tests app/lib/config.sh, and app/uninstall as a whole, on files in a temporary folder.
set -uo pipefail

app_dir="$(cd "$(dirname "$0")/.." && pwd)"
source "$app_dir/lib/config.sh"
dir="$(mktemp -d)"
trap 'rm -rf "$dir"' EXIT
file="$dir/bindings.lua"
begin="$omatask_begin_marker"
end="$omatask_end_marker"
block="$begin"$'\nbind\n'"$end"
failures=0

check() { # name, expected, actual
  [[ "$2" == "$3" ]] && return
  printf 'FAILED: %s\n--- expected\n%s\n--- actual\n%s\n' "$1" "$2" "$3" >&2
  failures=$((failures + 1))
}
content() { cat -- "$1"; printf x; }

# Installing adds one block, and again changes nothing, not even the file itself.
printf 'one\ntwo\n' > "$file"
chmod 640 "$file"
set_managed_block "$file" "$block"
check "adds the block" $'one\ntwo\n\n'"$block"$'\nx' "$(content "$file")"
check "keeps the mode" 640 "$(stat -c %a "$file")"
inode="$(stat -c %i "$file")"
set_managed_block "$file" "$block"
check "leaves a file that is right" "$inode" "$(stat -c %i "$file")"

# An update replaces the block and keeps what comes after it.
printf 'one\n%s\nold\n%s\r\nafter\n' "$begin" "$end" > "$file"
set_managed_block "$file" "$block"
check "updates the block" $'one\nafter\n\n'"$block"$'\nx' "$(content "$file")"
set_managed_block "$file" ""
check "removes the block" $'one\nafter\nx' "$(content "$file")"
check "keeps the mode on removal" 640 "$(stat -c %a "$file")"

# A file without the block is not touched by a removal, also when it ends in an odd way.
printf 'one\n\n\n' > "$file"
set_managed_block "$file" ""
check "leaves a file without a block" $'one\n\n\nx' "$(content "$file")"

# Markers that do not form one block: the file stays, byte for byte.
broken() { # name, content
  printf '%s' "$2" > "$file"
  set_managed_block "$file" "$block" 2>"$dir/err" && check "$1: install fails" 1 0
  check "$1: install" "$2x" "$(content "$file")"
  check "$1: says why" 1 "$(grep -c 'Left .* as it is' "$dir/err")"
  set_managed_block "$file" "" 2>/dev/null && check "$1: removal fails" 1 0
  check "$1: removal" "$2x" "$(content "$file")"
}
broken "no end" $'one\n'"$begin"$'\nbind\nmine\n'
broken "no begin" $'one\n'"$end"$'\nmine\n'
broken "wrong order" "$end"$'\nmine\n'"$begin"$'\n'
broken "two begins" "$begin"$'\n'"$begin"$'\nmine\n'"$end"$'\n'
broken "two blocks" "$block"$'\nmine\n'"$block"$'\n'

# A symlink stays one, and its target gets the change.
printf 'one\n' > "$dir/target.lua"
ln -s target.lua "$dir/link.lua"
set_managed_block "$dir/link.lua" "$block"
check "keeps a symlink" target.lua "$(readlink "$dir/link.lua")"
check "writes through a symlink" $'one\n\n'"$block"$'\nx' "$(content "$dir/target.lua")"

# A new file gets the usual mode, and holds only the block.
(umask 022 && set_managed_block "$dir/new.lua" "$block")
check "makes a new file" "$block"$'\nx' "$(content "$dir/new.lua")"
check "gives a new file the usual mode" 644 "$(stat -c %a "$dir/new.lua")"

# A step that fails leaves the file whole, also when the caller handles the failure, which turns
# "set -e" off. Functions stand in for the commands that fail.
fails() { # name, setup
  printf 'one\ntwo\n' > "$file"
  (
    set -e
    eval "$2"
    set_managed_block "$file" "$block" 2>/dev/null || exit 7
  )
  check "$1: is reported" 7 $?
  check "$1: leaves the file" $'one\ntwo\nx' "$(content "$file")"
}
fails "no temporary file" 'mktemp() { return 1; }'
fails "no room for the text" 'trap "" XFSZ; ulimit -f 0'
fails "no mode" 'chmod() { return 1; }'
fails "no rename" 'mv() { return 1; }'

# Only a regular file is replaced, and nothing is moved into a folder.
mkdir "$dir/folder"
replace_file "$dir/folder" text 2>/dev/null && check "refuses a folder" 1 0
set_managed_block "$dir/folder" "$block" 2>/dev/null && check "refuses a folder with a block" 1 0
check "leaves the folder empty" "" "$(ls -A "$dir/folder")"

# The real uninstall, in a home of its own and without Hyprland.
home="$dir/home"
mkdir -p "$home/.config/hypr" "$home/.config/omarchy"
printf 'mine\n\n%s\n' "$block" > "$home/.config/hypr/bindings.lua"
printf '{"bar":{"layout":{"right":["clock",{"id":"omatask.bar"},{}],"left":["omatask.bar"]}}}\n' > "$home/.config/omarchy/shell.json"
chmod 600 "$home/.config/omarchy/shell.json"
env -i PATH=/usr/bin HOME="$home" bash "$app_dir/uninstall" >/dev/null
check "uninstall exits with 0" 0 $?
check "uninstall removes the binding" $'mine\nx' "$(content "$home/.config/hypr/bindings.lua")"
if command -v jq >/dev/null; then
  check "uninstall removes only the widget entries" '{"right":["clock",{}],"left":[]}' "$(jq -c .bar.layout "$home/.config/omarchy/shell.json")"
  inode="$(stat -c %i "$home/.config/omarchy/shell.json")"
  env -i PATH=/usr/bin HOME="$home" bash "$app_dir/uninstall" >/dev/null
  check "uninstall leaves the layout file alone once removed" "$inode" "$(stat -c %i "$home/.config/omarchy/shell.json")"
fi
check "uninstall keeps the mode" 600 "$(stat -c %a "$home/.config/omarchy/shell.json")"
printf 'mine\n%s\nalso mine\n' "$begin" > "$home/.config/hypr/bindings.lua"
env -i PATH=/usr/bin HOME="$home" bash "$app_dir/uninstall" >/dev/null 2>&1
check "uninstall goes on when it leaves the bindings" 0 $?
check "uninstall leaves odd bindings" $'mine\n'"$begin"$'\nalso mine\nx' "$(content "$home/.config/hypr/bindings.lua")"

if command -v jq >/dev/null; then
  fake="$dir/fake"
  mkdir "$fake"
  printf '#!/bin/sh\nexit 0\n' > "$fake/cmake"
  cat > "$fake/omarchy" <<'SH'
#!/bin/sh
case "$1 $2" in
  "plugin validate") exit 0 ;;
  "bar put")
    printf 'put\n' >> "$HOME/omarchy.log"
    if [ -n "$RETRY_PUT" ]; then
      if [ ! -e "$HOME/put-attempted" ]; then
        : > "$HOME/put-attempted"
        exit 1
      fi
      printf '{"bar":{"layout":{"right":["omatask.bar"]}}}\n' > "$HOME/.config/omarchy/shell.json"
    fi
    ;;
  *) exit 1 ;;
esac
SH
  chmod +x "$fake/cmake" "$fake/omarchy"
  install_widget() {
    env -i PATH="$fake:/usr/bin" HOME="$home" OMATASK_SKIP_BINDING=1 "$@" /usr/bin/bash "$app_dir/install" > /dev/null 2> "$dir/install.err"
  }
  shell_json="$home/.config/omarchy/shell.json"
  printf '{"plugins":{"omatask.bar":{"enabled":true}},"bar":{"layout":{"right":[]}}}\n' > "$shell_json"
  install_widget
  check "install with an absent shell exits with 0" 0 $?
  check "settings alone do not count as a bar entry, and absent shell is tried once" $'put\nx' "$(content "$home/omarchy.log")"
  check "install explains how to place the widget" 1 "$(grep -c 'omarchy bar put omatask.bar' "$dir/install.err")"

  printf '{"bar":{"layout":{"left":[{"id":"omatask.bar"}]}}}\n' > "$shell_json"
  widget_file="$home/.config/omarchy/plugins/omatask.bar/BarWidget.qml"
  touch -t 202001010000 "$widget_file"
  modified="$(stat -c %Y "$widget_file")"
  install_widget
  check "update keeps the widget in place" $'put\nx' "$(content "$home/omarchy.log")"
  check "update reports no placement error" '' "$(cat "$dir/install.err")"
  check "update does not rewrite unchanged widget files" "$modified" "$(stat -c %Y "$widget_file")"

  printf '{"bar":{"layout":{"left":["omatask.bar"]}}}\n' > "$shell_json"
  install_widget
  check "update recognizes string-form widgets" $'put\nx' "$(content "$home/omarchy.log")"

  printf '{"bar":{"layout":{"right":[]}}}\n' > "$shell_json"
  : > "$home/omarchy.log"
  install_widget RETRY_PUT=1
  check "install retries once the widget is discovered" $'put\nput\nx' "$(content "$home/omarchy.log")"
  check "successful retry reports no placement error" '' "$(cat "$dir/install.err")"

  # Give the installer the tools it needs without adding jq to PATH.
  for tool in bash dirname nproc mkdir cmp cp; do ln -s "/usr/bin/$tool" "$fake/$tool"; done
  install_widget PATH="$fake"
  check "install without jq succeeds" 0 $?
  check "successful put without jq reports no placement error" '' "$(cat "$dir/install.err")"

  printf 'mine\n' > "$home/.config/hypr/bindings.lua"
  env -i PATH="$fake:/usr/bin" HOME="$home" OMATASK_SKIP_BAR_PUT=1 PREFIX='/opt/Oma "Task"' bash "$app_dir/install" >/dev/null
  check "binding preserves spaces and quotes in the prefix" \
    "o.rebind(\"SUPER + SHIFT + K\", \"OmaTask\", \"'/opt/Oma \\\"Task\\\"/bin/omatask-app' toggle\")" \
    "$(grep '^o.rebind' "$home/.config/hypr/bindings.lua")"

  env -i PATH="$fake:/usr/bin" HOME="$home" OMATASK_SKIP_BAR_PUT=1 PREFIX=$'/opt/Oma\'s \\tasks\nnew\rline' bash "$app_dir/install" >/dev/null
  check "binding escapes single quotes, backslashes and line breaks in the prefix" \
    "o.rebind(\"SUPER + SHIFT + K\", \"OmaTask\", \"'/opt/Oma'\\\\''s \\\\tasks\\nnew\\rline/bin/omatask-app' toggle\")" \
    "$(grep '^o.rebind' "$home/.config/hypr/bindings.lua")"
fi

check "leaves no temporary files" "" "$(find "$dir" -name '.*.??????' -type f)"
((failures == 0)) && echo "All config checks passed"
exit $((failures > 0))
