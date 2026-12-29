# AustraliaCash ElectrumX TCP/TLS for the mobile wallet

The mobile wallet connects directly to ElectrumX using newline-delimited Electrum JSON-RPC over native TCP with TLS. It does not use WebSockets or a proxy.

## Required server endpoint

Use a DNS hostname with a publicly trusted TLS certificate. The certificate must contain that hostname in its Subject Alternative Name (SAN). Do not connect the wallet to the plain TCP listener or to the ElectrumX admin RPC listener.

The default secure Electrum port is `50002`.

## ElectrumX configuration

Add the following variables to the environment file loaded by the existing `electrumx.service`. Keep the existing database, coin, daemon and RPC settings unchanged:

```ini
SERVICES=tcp://:50001,ssl://:50002,rpc://
REPORT_SERVICES=tcp://<electrum-hostname>:50001,ssl://<electrum-hostname>:50002
SSL_CERTFILE=/etc/electrumx/tls/fullchain.pem
SSL_KEYFILE=/etc/electrumx/tls/privkey.pem
```

Replace `<electrum-hostname>` with the DNS name that points to the ElectrumX server. If plain TCP should not be public, remove it from `REPORT_SERVICES` and bind the TCP listener to localhost instead. The RPC service must remain localhost-only.

The TLS certificate and private key must be readable by the ElectrumX service account. Keep the private key out of the repository and do not make it world-readable.

## Certificate and firewall

1. Create a DNS A record for the chosen Electrum hostname pointing to the VPS public IP.
2. Issue a CA-trusted certificate for that hostname (for example, with Let's Encrypt).
3. Install the certificate chain and private key at the paths configured above. Ensure the ElectrumX service account can read them without exposing the private key to other users.
4. Allow inbound TCP port `50002` in the VPS firewall and provider firewall.
5. Restart ElectrumX after changing its environment:
   ```sh
   sudo systemctl restart electrumx
   sudo systemctl status electrumx --no-pager
   ```

If the certificate is renewed, refresh the files used by ElectrumX and restart the service. Do not disable certificate validation in the mobile client to work around certificate or hostname errors.

## Verify TLS before using the wallet

Run this from a machine outside the VPS:

```sh
openssl s_client \
  -connect <electrum-hostname>:50002 \
  -servername <electrum-hostname> \
  -verify_hostname <electrum-hostname> \
  -verify_return_error
```

The certificate chain and hostname verification must succeed. The endpoint should then accept a normal Electrum request:

```sh
printf '%s\n' '{"id":1,"method":"server.version","params":["AUS mobile","1.4"]}' | \
  openssl s_client -quiet \
    -connect <electrum-hostname>:50002 \
    -servername <electrum-hostname> \
    -verify_hostname <electrum-hostname> \
    -verify_return_error
```

A valid response is JSON containing the ElectrumX server version and negotiated protocol version.

## Wallet connection

In AustraliaCash Nexus, choose **Electrum TCP/TLS** and enter:

```text
<electrum-hostname>:50002
```

The client validates the CA chain and hostname on both platforms. Android's native TLS socket is patched to enable HTTPS endpoint identification and SNI before the handshake; iOS uses the TLS peer hostname. The app also checks the server's genesis hash against the selected AUS network before it enables wallet data operations.

## Mainnet spending test

Mainnet P2PKH and SegWit signing are enabled in this development branch. Taproot (BIP86) spending remains disabled. Before a live test, confirm all of the following:

- The app is connected to the mainnet genesis hash, not testnet.
- The receive address shown by Nexus matches the expected address derived by AustraliaCash Core from the same recovery phrase and derivation path.
- The displayed UTXOs and balance agree with Core.
- The transaction review shows the intended recipient, amount, fee and change.
- The broadcast transaction ID is returned by ElectrumX and the transaction is visible in Core.

Use a small controlled transaction first. A mainnet broadcast is irreversible.
