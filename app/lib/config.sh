# Sourced by app/install and app/uninstall: careful edits of config files that belong to the user.

omatask_begin_marker="-- BEGIN omatask-app"
omatask_end_marker="-- END omatask-app"

# Prints the file without the managed block. Fails, and prints nothing useful, unless the markers
# are absent or one BEGIN line is followed by one END line: anything else means that the lines
# between them are not surely ours.
without_managed_block() {
  awk -v begin="$omatask_begin_marker" -v end="$omatask_end_marker" '
    {
      line = $0
      gsub(/^[ \t]+|[ \t\r]+$/, "", line)
    }
    line == begin { if (begins++ || ends) bad = 1; inside = 1; next }
    line == end { if (ends++ || !inside) bad = 1; inside = 0; next }
    !inside { print }
    END { exit (bad || begins != ends) ? 1 : 0 }
  ' "$1"
}

# Replaces the text of a file in one step, so that a failure leaves the old one whole.
# Keeps its permissions, and follows a symlink instead of replacing it.
# Each step checks for failure itself: "set -e" does nothing in a function that is called in a
# condition or before "||". The parentheses make a subshell, so "exit" only leaves the function.
replace_file() ( # file, text
  target="$(readlink -f -- "$1")" && [[ -n "$target" ]] || exit 1
  if [[ -e "$target" && ! -f "$target" ]]; then
    echo "$target is not a regular file" >&2
    exit 1
  fi
  tmp="$(mktemp -- "$(dirname -- "$target")/.$(basename -- "$target").XXXXXX")" && [[ -n "$tmp" ]] || exit 1
  trap 'rm -f -- "$tmp"' EXIT
  if [[ -e "$target" ]]; then
    # Attributes that the file system lacks are no reason to stop. The mode is.
    cp --attributes-only --preserve=ownership,xattr -- "$target" "$tmp" 2>/dev/null || true
    printf '%s' "$2" > "$tmp" || exit 1
    chmod --reference="$target" -- "$tmp" || exit 1
  else
    printf '%s' "$2" > "$tmp" || exit 1
    chmod "$(printf '%o' $((0666 & ~$(umask))))" -- "$tmp" || exit 1
  fi
  mv -fT -- "$tmp" "$target" || exit 1
)

# Puts the managed block, or nothing when the second argument is empty, at the end of the file.
# Leaves a file with unexpected markers as it is, says so, and returns 1. Also returns 1, with the
# file as it was, when it cannot be replaced.
set_managed_block() {
  local file="$1" block="$2" old="" kept=""
  if [[ -e "$file" && ! -f "$file" ]]; then
    echo "$file is not a regular file" >&2
    return 1
  fi
  if [[ -e "$file" ]]; then
    if ! kept="$(without_managed_block "$file")"; then
      echo "Left $file as it is: its \"$omatask_begin_marker\" and \"$omatask_end_marker\" lines do not form one block. Fix or remove them by hand." >&2
      return 1
    fi
    # The x keeps the newlines at the end, which $(...) drops.
    old="$(cat -- "$file"; printf x)"
    old="${old%x}"
  fi

  local next="$kept"
  if [[ -n "$block" ]]; then
    next="${kept:+$kept$'\n\n'}$block"
  elif [[ "$old" != *"$omatask_begin_marker"* ]]; then
    return 0
  fi
  [[ -n "$next" ]] && next+=$'\n'
  [[ "$next" == "$old" ]] && return 0
  replace_file "$file" "$next"
}
