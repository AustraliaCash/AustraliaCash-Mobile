# AustraliaCash Mobile backend contract

The mobile app supports two chain-data adapters. Neither adapter receives a mnemonic, seed or private key. Transaction signing happens locally; providers receive signed raw transaction hex only.

## AUS Electrum-compatible service

```ts
const backend = new ElectrumWebSocketBackend(
  'wss://electrum-gateway.example.org/electrum',
  'testnet',
);
```

The client speaks Electrum JSON-RPC over WebSocket. Standard Electrum servers generally expose TCP/TLS with newline-delimited JSON, not WebSocket. The configured endpoint must therefore be a trusted WSS gateway that forwards Electrum methods unchanged.

Required methods:
- `server.version`
- `blockchain.headers.subscribe`
- `blockchain.scripthash.get_balance`
- `blockchain.scripthash.get_history`
- `blockchain.scripthash.listunspent`
- `blockchain.transaction.get`
- `blockchain.estimatefee`
- `blockchain.transaction.broadcast`

The app computes script hashes locally from the requested AUS address and network parameters. Verify the gateway against a self-hosted AUS indexer before production use.

## Authenticated Core API gateway

The `CoreApiBackend` expects an HTTPS service with bearer-token authentication and sends the selected chain in the `X-AUS-Network` header (`mainnet`, `testnet` or `regtest`). This service is not AustraliaCash-Core RPC and must not expose node RPC credentials to the client.

| Method | Path | Expected response |
|---|---|---|
| GET | `/v1/chain/genesis` | `{ "hash": 64-character genesis block hash }` |
| GET | `/v1/chain/tip` | `{ "height": number }` |
| GET | `/v1/address/{address}/balance` | `{ "confirmed": sats, "unconfirmed": sats }` |
| GET | `/v1/address/{address}/history` | `{ "transactions": [{ "txid", "height", "confirmations", "value?", "fee?", "timestamp?" }] }` |
| GET | `/v1/address/{address}/utxos` | `{ "utxos": [{ "txid", "vout", "value", "height", "scriptPubKey" }] }` |
| GET | `/v1/fees/estimate?targetBlocks=N` | `{ "satoshisPerVbyte": number }` |
| GET | `/v1/transactions/{txid}/hex` | `{ "hex": raw_transaction_hex }` |
| POST | `/v1/transactions/broadcast` | request `{ "hex": signed_raw_transaction }`, response `{ "txid": string }` |

All monetary values are integer satoshis. Transaction history `value` is the signed net value in satoshis for the requested address; timestamps are Unix seconds. Unconfirmed entries use height 0. The API must verify network selection and authenticate/rate-limit clients. Address history, balances and UTXOs require an indexer; Core's standard RPC/REST interfaces alone are not a general address index.

## Wallet and transaction behaviour

- The wallet derives addresses locally from BIP39/BIP32.
- Address discovery scans receive and change branches with a configurable gap limit.
- Before signing, the transaction signer fetches each previous transaction and checks its txid, output index, value and script against the candidate UTXO.
- P2PKH, P2SH-P2WPKH and P2WPKH inputs are supported by the current signer.
- Taproot address derivation is implemented, but Taproot spending is intentionally blocked pending BIP86 key-tweak signing and independent vectors.
- Electrum history provides txid/height metadata; it does not provide net wallet value or timestamps. Those fields remain absent unless supplied by the indexed Core API.
- Fee estimates are estimates. The final transaction fee and virtual size must be reviewed in testnet integration tests.

## Deployment checklist

- Use TLS/WSS with valid certificates.
- Operate an AUS-aware Electrum indexer or an authenticated Core API plus indexer.
- Keep Core RPC bound to a private network/interface and firewall it from mobile clients.
- Never put RPC username/password, wallet passphrase or private key in app configuration.
- Validate chain identity, genesis hash, network, reorg handling and server consistency.
- Rate-limit requests and avoid logging address histories or authentication tokens unnecessarily.
