#!/usr/bin/env bash
# Run as the login user, alongside the loopback-only ClaudeGrid service.
set -eu
umask 077
export CLAUDEGRID_PORT=${CLAUDEGRID_PORT:-3333}
: "${WLAN_INTERFACE:?}" "${WLAN_HOST:?}" "${WLAN_NETWORKS:?}"
read -ra networks <<< "$WLAN_NETWORKS"

listeners() {
  for network in "${networks[@]}"; do
    ip -o address show dev "$WLAN_INTERFACE" scope global to "$network" 2>/dev/null |
      awk -v port="$CLAUDEGRID_PORT" '$3 == "inet" || $3 == "inet6" {
        split($4, addr, "/")
        host = $3 == "inet6" ? "[" addr[1] "]" : addr[1]
        print "        listen " host ":" port " ssl;"
      }'
  done
}

# No listen directive would give nginx a wildcard listener. Wait for Wi-Fi.
while ! bindings=$(listeners) || [[ -z $bindings ]]; do sleep 5; done
access=$(printf '        allow %s;\n' "${networks[@]}")
# Keep reconnects working across DHCP changes, and revoke the socket cookie
# when the password is replaced. Never render an empty credential.
if [[ ! -s socket-token || htpasswd -nt socket-token ]]; then
  openssl rand -hex 32 > socket-token
fi
token=$(<socket-token)
[[ $token =~ ^[0-9a-f]{64}$ ]] || exit 1
export bindings access token
envsubst '$bindings $access $token $WLAN_HOST $CLAUDEGRID_PORT' < nginx.conf.in > nginx.conf
unset token

# A DHCP change needs new sockets. systemd restarts the whole unit, including
# this watcher, and closes the old sockets and WebSockets together.
nginx -p "$PWD/" -e stderr -c nginx.conf -g 'daemon off;' &
proxy=$!
(
  while sleep 10; do
    if [[ $(listeners) != "$bindings" ]]; then
      kill -TERM "$proxy"
      exit
    fi
  done
) &
wait "$proxy"
