# Prepare a server for duckdock. A client runs it in a terminal through `ssh -tt` (client/hosts/prep.ts), so sudo and
# passwd can ask there. POSIX sh: dash, busybox ash, bash. A second run with the same args changes nothing.
# $1 steps (comma list: pkg, user, sudo, tailscale), $2 packages (this host's names), $3 worker user, $4 its public
# key "<type> <base64>", $5 sudo mode (nopass, pass, keep), $6 Tailscale login server, $7 Tailscale hostname, $8 an auth
# key file under /tmp or $TMPDIR (client/hosts/prep.ts's authKeyUpload wrote it). The script deletes it at the end, also
# on a failure. Empty means skip. Each step prints "@@duckdock begin <step>" and
# "@@duckdock end <step> <exit code>". The first failed step stops the run with its code. A bad arg exits 2.
LC_ALL=C
export LC_ALL
steps=$1 pkgs=$2 user=$3 key=$4 mode=$5 login=$6 tshost=$7 keyfile=$8

bad() {
  echo "duckdock: $1" >&2
  exit 2
}
say() { echo "duckdock: $*"; }

# Validate all args before any change. The same rules are in client/hosts/prep.ts. The key file goes first: its trap
# deletes it on each later exit.
if [ -n "$keyfile" ]; then
  t=${TMPDIR%/}
  case $keyfile in */../* | */.. | *[!A-Za-z0-9._/-]*) bad "bad auth key file: $keyfile" ;; esac
  case $keyfile in
    /tmp/?*) ;;
    "$t"/?*) [ -n "$t" ] || bad "the auth key file must be in /tmp: $keyfile" ;;
    *) bad "the auth key file must be in /tmp or \$TMPDIR: $keyfile" ;;
  esac
  # Only a checked path: delete the key also after a bad arg, a failed step or a step that does not use it.
  trap 'rm -f "$keyfile"' EXIT
  trap 'exit 130' INT HUP TERM
fi
for s in $(echo "$steps" | tr , ' '); do
  case $s in pkg | user | sudo | tailscale) ;; *) bad "unknown step: $s" ;; esac
done
has() { case ",$steps," in *",$1,"*) return 0 ;; esac; return 1; }
for p in $pkgs; do
  case $p in -* | *[!A-Za-z0-9.+_-]*) bad "bad package name: $p" ;; esac
done
case $pkgs in *[!A-Za-z0-9.+_\ -]*) bad 'packages must be names separated by spaces' ;; esac
if [ -n "$user" ]; then
  case $user in [!a-z_]* | *[!a-z0-9_-]*) bad "bad user name: $user" ;; esac
  [ ${#user} -le 32 ] || bad 'the user name is longer than 32 characters'
fi
if [ -n "$key" ]; then
  kt=${key%% *} kb=${key#* }
  case $kt in '' | *[!a-z0-9@.-]*) bad 'the public key must be "<type> <base64>"' ;; esac
  case $kb in '' | "$key" | *[!A-Za-z0-9+/=]*) bad 'the public key must be "<type> <base64>"' ;; esac
fi
case $mode in '' | nopass | pass | keep) ;; *) bad "bad sudo mode: $mode" ;; esac
if [ -n "$login" ]; then
  case $login in http://*) r=${login#http://} ;; https://*) r=${login#https://} ;; *) bad "bad login server: $login" ;; esac
  h=${r%%/*} path=${r#"$h"}
  case $h in '' | *[!A-Za-z0-9.:-]*) bad "bad login server: $login" ;; esac
  case $path in *[!A-Za-z0-9./_-]*) bad "bad login server: $login" ;; esac
fi
if [ -n "$tshost" ]; then
  case $tshost in -* | *[!A-Za-z0-9-]*) bad "bad hostname: $tshost" ;; esac
  [ ${#tshost} -le 63 ] || bad 'the hostname is longer than 63 characters'
fi
if has user && [ -z "$user" ]; then bad 'the step user needs a user name'; fi
if has sudo && [ -z "$mode" ]; then bad 'the step sudo needs a mode'; fi
# A system account (root, daemon) is never a worker.
if has user && id "$user" >/dev/null 2>&1 && [ "$(id -u "$user")" -lt 1000 ]; then
  bad "$user is a system account (uid below 1000): pick another user name"
fi

# Root, or sudo as the login user: one password prompt at the start. client/hosts/prep.ts's prepPrompts counts the
# prompts by this rule and by step_sudo's passwd: change them together.
R=
if [ "$(id -u)" != 0 ] && [ -n "$steps" ] && ! { [ "$steps" = sudo ] && [ "$mode" = keep ]; }; then
  command -v sudo >/dev/null || bad 'this needs root, and there is no sudo here. Connect as root'
  R=sudo
  sudo -v || exit 1
fi

step_pkg() {
  # The managers of install-cmd.ts's PKG, in its order.
  m=
  for c in apt-get dnf yum apk pacman zypper; do command -v $c >/dev/null && m=$c && break; done
  [ -n "$m" ] || {
    say 'no known package manager here'
    return 1
  }
  is() {
    case $m in
      apt-get) dpkg-query -W -f='${Status}' "$1" 2>/dev/null | grep -q 'ok installed' ;;
      apk) apk info -e "$1" >/dev/null 2>&1 ;;
      pacman) pacman -Q "$1" >/dev/null 2>&1 ;;
      *) rpm -q "$1" >/dev/null 2>&1 ;;
    esac
  }
  miss=
  for p in $pkgs; do is "$p" || miss="$miss $p"; done
  [ -n "$miss" ] || return 0
  say "install$miss"
  case $m in
    apt-get)
      $R env DEBIAN_FRONTEND=noninteractive apt-get -o DPkg::Lock::Timeout=300 update &&
        $R env DEBIAN_FRONTEND=noninteractive apt-get -o DPkg::Lock::Timeout=300 install -y $miss
      ;;
    dnf | yum | zypper) $R $m install -y $miss ;;
    apk) $R apk add -U $miss ;;
    pacman) $R pacman -Sy --noconfirm $miss ;;
  esac
}

ingroup() { id -nG "$1" | tr ' ' '\n' | grep -qx "$2"; }
hasgroup() { grep -q "^$1:" /etc/group; }

step_user() {
  if hasgroup sudo; then g=sudo; elif hasgroup wheel; then g=wheel; else
    say 'no sudo or wheel group here'
    return 1
  fi
  if ! id "$user" >/dev/null 2>&1; then
    shell=/bin/sh
    [ -x /bin/bash ] && shell=/bin/bash
    say "create the user $user"
    if command -v useradd >/dev/null; then
      $R useradd -m -s "$shell" -G "$g" "$user" || return
    else
      $R adduser -D -s "$shell" "$user" || return
    fi
    # useradd and adduser -D lock the password ("!", "!!"), and sshd without PAM then refuses keys. "*" only forbids
    # a password.
    if $R awk -F: -v u="$user" '$1 == u && $2 ~ /^!/ { f = 1 } END { exit !f }' /etc/shadow; then
      if command -v usermod >/dev/null; then $R usermod -p '*' "$user"; else echo "$user:*" | $R chpasswd -e; fi || return
    fi
  fi
  if ! ingroup "$user" "$g"; then
    say "add $user to the group $g"
    if command -v usermod >/dev/null; then $R usermod -aG "$g" "$user"; else $R adduser "$user" "$g"; fi || return
  fi
  # The worker's own PATH decides: npm may be in it and not in this one, or the reverse.
  $R su - "$user" -c 'command -v npm >/dev/null || exit 0; npm config set prefix ~/.local' || return
  [ -n "$key" ] || return 0
  home=$(awk -F: -v u="$user" '$1 == u { print $6 }' /etc/passwd)
  [ -n "$home" ] || return 1
  a=$home/.ssh/authorized_keys
  $R mkdir -p "$home/.ssh" && { $R test -e "$a" || $R touch "$a"; } || return
  # The key once: an existing line with options before it or a comment after it counts.
  if ! $R awk -v k="$key" '{ for (i = 1; i < NF; i++) if ($i " " $(i + 1) == k) f = 1 } END { exit !f }' "$a"; then
    say "add the key to $a"
    # A last line without its newline would take the key onto it.
    n=
    [ -n "$($R tail -c 1 "$a")" ] && n='\n'
    printf "$n%s\n" "$key" | $R tee -a "$a" >/dev/null || return
  fi
  $R chmod 700 "$home/.ssh" && $R chmod 600 "$a" && $R chown "$user:$(id -g "$user")" "$home/.ssh" "$a"
}

# $1 the rule. visudo checks it first. sudo skips files with a "." in sudoers.d: the half-written one is never read.
sudoers() {
  [ "$($R cat "$f" 2>/dev/null)" = "$1" ] && return 0
  command -v visudo >/dev/null || {
    say 'visudo is missing: add the package sudo'
    return 1
  }
  tmp=$(mktemp) || return
  printf '%s\n' "$1" >"$tmp"
  $R visudo -cf "$tmp" && say "write $f" && $R mkdir -p /etc/sudoers.d && $R cp "$tmp" "$f.new" &&
    $R chmod 0440 "$f.new" && $R chown 0:0 "$f.new" && $R mv "$f.new" "$f"
  r=$?
  rm -f "$tmp"
  return $r
}

# Its own rule in each mode: Alpine and Arch ship the %wheel and %sudo rules commented out.
step_sudo() {
  t=${user:-$(id -un)}
  f=/etc/sudoers.d/duckdock-$(printf %s "$t" | tr -c 'A-Za-z0-9_-' _) # sudo skips a name with a dot
  case $mode in
    nopass) sudoers "$t ALL=(ALL) NOPASSWD:ALL" ;;
    pass)
      # prepPrompts (client/hosts/prep.ts) counts this prompt
      if ! $R awk -F: -v u="$t" '$1 == u && $2 ~ /^\$/ { f = 1 } END { exit !f }' /etc/shadow; then
        say "set a password for $t"
        $R passwd "$t" || return
      fi
      sudoers "$t ALL=(ALL) ALL"
      ;;
  esac
}

step_tailscale() {
  if ! command -v tailscale >/dev/null; then
    say 'install Tailscale (https://tailscale.com/install.sh)'
    i=$(mktemp) || return
    if command -v curl >/dev/null; then curl -fsSL https://tailscale.com/install.sh -o "$i"; elif command -v wget >/dev/null; then wget -qO "$i" https://tailscale.com/install.sh; else
      say 'downloading needs curl or wget'
      false
    fi && $R sh "$i"
    r=$?
    rm -f "$i"
    [ $r = 0 ] || return $r
  fi
  $R tailscale status >/dev/null 2>&1 && return 0
  set -- up
  [ -n "$login" ] && set -- "$@" "--login-server=$login"
  [ -n "$tshost" ] && set -- "$@" "--hostname=$tshost"
  [ -n "$keyfile" ] && set -- "$@" "--auth-key=file:$keyfile"
  say "tailscale $*"
  $R tailscale "$@"
  r=$?
  [ -z "$keyfile" ] || rm -f "$keyfile"
  return $r
}

for s in pkg user sudo tailscale; do
  has $s || continue
  echo "@@duckdock begin $s"
  step_$s
  r=$?
  echo "@@duckdock end $s $r"
  [ $r = 0 ] || exit $r
done
