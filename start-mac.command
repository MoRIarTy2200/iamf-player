#!/bin/zsh
export PATH="/opt/homebrew/bin:/usr/local/bin:$PATH"
D="${0:A:h}"
# Uses Python if available, otherwise the Perl included in macOS.
# (/usr/bin/python3 without Apple's developer tools would only open an install prompt.)
if P=$(command -v python3) && { [[ "$P" != /usr/bin/python3 ]] || xcode-select -p >/dev/null 2>&1 }; then
  exec "$P" "$D/server.py" "$@"
fi
exec /usr/bin/perl "$D/server.pl"
