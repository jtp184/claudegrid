# Open ClaudeGrid on a trusted Wi-Fi network

The optional Linux user service runs nginx alongside the [login service](../../README.md#start-at-login). It uses the same port on your Wi-Fi addresses and forwards authenticated HTTPS and WebSocket connections to the loopback server. A signed-in browser can read and control terminals. Only share the password with people who should have that access.

## Install once

Use the account running ClaudeGrid. You need a systemd user session, nginx, OpenSSL 3 or newer, Bash, iproute2, awk and `envsubst` from gettext. Leave the system nginx service stopped if you installed nginx just for ClaudeGrid.

1. Find your interface and directly connected subnets with `ip -br address`, `ip -4 route` and `ip -6 route`. Check your computer’s mDNS name with `avahi-resolve-host-name -4 "$(cat /etc/hostname).local"` if you use Avahi.
2. From the checkout, copy the files below. Replace the example hostname, interface and networks with your own. Use the same port as your local ClaudeGrid service. You can specify just the IPv4 subnet if the network has no IPv6 prefix.

```sh
umask 077
dir="$HOME/.config/claudegrid/wlan"
install -d -m 700 "$dir"
install -m 600 systemd/wlan/claudegrid-wlan.service "$HOME/.config/systemd/user/"
install -m 600 systemd/wlan/serve.sh systemd/wlan/nginx.conf.in "$dir/"
cd "$dir"
cat > network.env <<'EOF'
WLAN_HOST=sovereign.local
WLAN_INTERFACE=wlan0
WLAN_NETWORKS="192.168.1.0/24 fd12:3456:789a:1::/64"
CLAUDEGRID_PORT=3333
EOF
```

3. Create a certificate and a random password in that directory, then enable the proxy. Repeating the first three commands after loading `network.env` replaces both the certificate and the password.

```sh
. ./network.env
openssl req -x509 -newkey ec -pkeyopt ec_paramgen_curve:prime256v1 -noenc -days 365 \
  -subj "/CN=$WLAN_HOST" -addext "subjectAltName=DNS:$WLAN_HOST" \
  -addext 'basicConstraints=critical,CA:FALSE' -addext 'extendedKeyUsage=serverAuth' \
  -keyout key.pem -out cert.pem
node -p "require('node:crypto').randomBytes(15).toString('base64url')" > password
printf 'claudegrid:%s\n' "$(openssl passwd -6 -stdin < password)" > htpasswd
systemctl --user daemon-reload
systemctl --user enable --now claudegrid-wlan.service
```

## Sign in

Enter `https://sovereign.local:3333/` in a browser on the same Wi-Fi network, using your configured name and port. The self-signed certificate will trigger a browser warning. Compare its SHA-256 fingerprint with the one shown on the server before accepting it. Use the username `claudegrid` and the password displayed by the second command.

```sh
openssl x509 -in ~/.config/claudegrid/wlan/cert.pem -noout -fingerprint -sha256
cat ~/.config/claudegrid/wlan/password
```

## Manage access

- The proxy waits for an address in the configured networks and restarts when the addresses change. Access depends on the interface and IP subnets. Other Wi-Fi networks can reuse those subnets. Disable the proxy before travelling with the host.
- The certificate lasts one year. After changing `network.env`, renewing the certificate, or replacing the password and `htpasswd`, run `systemctl --user restart claudegrid-wlan`.
- Keep the whole configuration directory private. The generated `nginx.conf` and `socket-token` contain a credential for browsers that omit the password during the WebSocket handshake. Updating `htpasswd` and restarting the proxy revokes the old socket credential.
- Check `systemctl --user status claudegrid-wlan` and `ss -lnt 'sport = :3333'`. If the name fails, verify mDNS on both devices and check whether the access point isolates wireless clients. Use `http://127.0.0.1:3333/` locally.
- To remove Wi-Fi access while keeping local access, run `systemctl --user disable --now claudegrid-wlan`. Do this before uninstalling the login service.
