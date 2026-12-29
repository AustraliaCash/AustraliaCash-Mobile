# AustraliaCash ElectrumX TCP/TLS for the mobile wallet

The mobile wallet connects directly to ElectrumX using newline-delimited Electrum JSON-RPC over native TCP with TLS. It does not use WebSockets or a proxy.

The initial mobile deployment uses the VPS **public IP address**, so no DNS record is required. The certificate must contain that IP address as an IP Subject Alternative Name (SAN).

## Required server endpoint

- ElectrumX TLS listener: TCP port `50002`
- Wallet endpoint: `<VPS_PUBLIC_IP>:50002`
- TLS certificate: publicly trusted certificate with the VPS public IP in its IP SAN
- Keep ElectrumX admin RPC on localhost port `8000` and AustraliaCash Core RPC private.

Do not point the TLS client at the existing plain TCP listener on port `50001`.

## Issue a publicly trusted certificate for the VPS IP

Let's Encrypt now issues IP-address certificates using its `shortlived` profile. These certificates are valid for 160 hours (just over six days), so renewal must be automated. Certbot 5.3 or later supports IP certificates with the standalone plugin; Certbot 5.4 or later also supports webroot.

Check the installed version:

```sh
certbot --version
```

The standalone method needs inbound TCP port `80` available during HTTP-01 validation. Test against staging first:

```sh
sudo certbot certonly --staging \
  --preferred-profile shortlived \
  --standalone \
  --ip-address <VPS_PUBLIC_IP>
```

Once staging succeeds, request the publicly trusted certificate by repeating the command without `--staging`:

```sh
sudo certbot certonly \
  --preferred-profile shortlived \
  --standalone \
  --ip-address <VPS_PUBLIC_IP>
```

Certbot currently obtains these IP certificates but does not automatically install them into ElectrumX. The certificate and key are normally stored under:

```text
/etc/letsencrypt/live/<VPS_PUBLIC_IP>/fullchain.pem
/etc/letsencrypt/live/<VPS_PUBLIC_IP>/privkey.pem
```

## Make the certificate readable by ElectrumX

The ElectrumX systemd service runs as user `oem`, group `users`. Keep the private key root-owned and group-readable only:

```sh
sudo install -d -o root -g users -m 0750 /etc/electrumx/tls
sudo install -o root -g users -m 0640 \
  /etc/letsencrypt/live/<VPS_PUBLIC_IP>/fullchain.pem \
  /etc/electrumx/tls/fullchain.pem
sudo install -o root -g users -m 0640 \
  /etc/letsencrypt/live/<VPS_PUBLIC_IP>/privkey.pem \
  /etc/electrumx/tls/privkey.pem
```

Add a Certbot deploy hook so every successful renewal copies the new files and restarts ElectrumX:

```sh
sudo tee /etc/letsencrypt/renewal-hooks/deploy/20-electrumx-tls >/dev/null <<'EOF'
#!/bin/sh
set -eu
install -d -o root -g users -m 0750 /etc/electrumx/tls
install -o root -g users -m 0640 "$CERTBOT_RENEWED_LINEAGE/fullchain.pem" /etc/electrumx/tls/fullchain.pem
install -o root -g users -m 0640 "$CERTBOT_RENEWED_LINEAGE/privkey.pem" /etc/electrumx/tls/privkey.pem
systemctl restart electrumx
EOF
sudo chmod 0755 /etc/letsencrypt/renewal-hooks/deploy/20-electrumx-tls
```

Ensure the Certbot renewal timer is enabled. Do not rely on manually renewing a six-day certificate.

## ElectrumX configuration

Add the following variables to the environment file loaded by the existing `electrumx.service`. Keep the existing database, coin, daemon and RPC settings unchanged:

```ini
SERVICES=tcp://:50001,ssl://:50002,rpc://
REPORT_SERVICES=tcp://<VPS_PUBLIC_IP>:50001,ssl://<VPS_PUBLIC_IP>:50002
SSL_CERTFILE=/etc/electrumx/tls/fullchain.pem
SSL_KEYFILE=/etc/electrumx/tls/privkey.pem
```

If plain TCP should not be public, remove it from `REPORT_SERVICES` and bind the TCP listener to localhost instead. The RPC service must remain localhost-only.

Allow inbound TCP port `50002` in the VPS firewall and provider firewall. Port `80` must also be reachable while Certbot performs standalone HTTP-01 validation and during renewal.

Restart ElectrumX after changing its environment:

```sh
sudo systemctl restart electrumx
sudo systemctl status electrumx --no-pager
```

## Verify TLS before using the wallet

Run this from a machine outside the VPS. The IP address must match the certificate's IP SAN and verification must succeed:

```sh
openssl s_client \
  -connect <VPS_PUBLIC_IP>:50002 \
  -verify_ip <VPS_PUBLIC_IP> \
  -verify_return_error
```

Then test an Electrum request:

```sh
printf '%s\\n' '{"id":1,"method":"server.version","params":["AUS mobile","1.4"]}' | \
  openssl s_client -quiet \
    -connect <VPS_PUBLIC_IP>:50002 \
    -verify_ip <VPS_PUBLIC_IP> \
    -verify_return_error
```

A valid response is JSON containing the ElectrumX server version and negotiated protocol version.

## Wallet connection

In AustraliaCash Nexus, choose **Electrum TCP/TLS** and enter:

```text
<VPS_PUBLIC_IP>:50002
```

The client validates the CA chain and IP SAN on both platforms. Android's native TCP socket is patched to wrap the connected socket with the original peer IP and enable HTTPS endpoint identification before the TLS handshake. iOS validates the TLS peer IP. The app also checks the server's genesis hash against the selected AUS network before it enables wallet data operations.

## Mainnet spending test

Mainnet P2PKH and SegWit signing are enabled in this development branch. Taproot (BIP86) spending remains disabled. Before a live test, confirm all of the following:

- The app is connected to the mainnet genesis hash, not testnet.
- The receive address shown by Nexus matches the expected address derived by AustraliaCash Core from the same recovery phrase and derivation path.
- The displayed UTXOs and balance agree with Core.
- The transaction review shows the intended recipient, amount, fee and change.
- The broadcast transaction ID is returned by ElectrumX and the transaction is visible in Core.

Use a small controlled transaction first. A mainnet broadcast is irreversible.
