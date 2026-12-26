# Nexus to AustraliaCash Mobile — Porting Assessment

## Scope and decisions

- Source application: `AustraliaCash/nexus` (React Native / TypeScript).
- Destination application: `AustraliaCash/AustraliaCash-Mobile`.
- Target Core branch: `AustraliaCash-Core:dev4`.
- Initial network support: AustraliaCash mainnet and testnet.
- Backends: AUS Electrum-compatible server and a secured Core-backed API.
- Lightning: excluded from the initial release; remove LND and Lightning-specific functionality.

## Nexus areas requiring audit

Nexus is a Litecoin-derived React Native wallet. A ticker or endpoint replacement is not sufficient. Review network constants, address validation, BIP32 versions, derivation paths, fees, explorer URLs, Electrum endpoints, sweep logic and transaction construction.

Key source areas:
- `src/utils/litecoin.ts` — message prefix, HRP, BIP32 versions and Base58 prefixes.
- `src/utils/hdWallets.ts` — network object, derivation and address discovery.
- `src/utils/recovery.ts` and onboarding screens — recovery phrase lifecycle.
- `src/utils/config.ts` — backend and Lightning configuration.
- `src/utils/fetch.ts` — network requests.
- `src/utils/sweep.ts` — key import and sweep logic.
- `src/utils/validate.ts` — address/network validation.
- `src/utils/tor.ts` — assess generic privacy transport for reuse.
- Native Android/iOS projects, services, protobufs and dependencies — audit for LND coupling.

## AustraliaCash-Core dev4 compatibility

The inspected Core source has BIP39 entropy-to-mnemonic, mnemonic-to-entropy and mnemonic-to-seed primitives, including 12-word and 24-word tests. Wallet creation/recovery integration uses optional `mnemonic` and `mnemonic_passphrase` parameters on `createwallet`; phrase creation returns the phrase once.

Current parameters observed in `src/kernel/chainparams.cpp`:

| Parameter | Mainnet | Testnet | Regtest |
|---|---:|---:|---:|
| P2PKH | 23 | 23 | 23 |
| P2SH | 63 | 5 | 5 |
| WIF | 23 | 23 | 23 |
| Bech32 HRP | `aus` | `taus` | `raus` |
| BIP32 public version | `0777c31d` | verify in source | verify in source |
| BIP32 private version | `0566aaf2` | verify in source | verify in source |

This is a reference, not a substitute for extracting all parameters from the target branch. Confirm testnet extended-key versions, supported script types and derivation paths before coding.

Core supports `legacy`, `p2sh-segwit`, `bech32` and `bech32m` output types. Mobile and Core must agree on account paths, receive/change branches, script types, serialization and address discovery.

## Backend architecture

Create a provider interface consumed by wallet and transaction code.

### AUS Electrum provider
Support address script-hash history/balance, UTXOs, fee estimates, transaction broadcast, server version and chain status. Deploy and monitor an AUS-compatible Electrum server; do not assume another coin's server is automatically compatible.

### Secured Core-backed API
Use an authenticated HTTPS gateway to private AustraliaCash-Core RPC and an address/transaction indexer. Never embed Core RPC credentials in the app or expose them to mobile clients. Core's standard REST/RPC interfaces alone do not provide complete general address history and balance indexing.

### Local key custody
Generate/store the mnemonic securely on-device; derive keys and sign locally. Send only public queries and signed raw transactions to backends. Never send mnemonic, seed or private key to a backend.

## Lightning removal

Remove LND configuration/lifecycle, native libraries and platform build integration, protobufs, services, background tasks, invoices, channels, routing, Lightning balances/screens/settings, Lightning-only dependencies and tests. Retain generic Tor/privacy transport only if independently useful and separable.

## Implementation sequence

1. Establish an imported Nexus baseline and build it.
2. Complete a file-by-file audit of Litecoin and Lightning coupling.
3. Extract exact network parameters from Core dev4.
4. Define BIP39/BIP32/address/script test vectors and compare mobile derivation with Core.
5. Remove Lightning/LND and Litecoin-specific defaults.
6. Implement AUS configuration, validation, address encoding and transaction construction.
7. Implement the shared backend interface and both providers.
8. Test recovery, receive/change derivation, balances, history, UTXOs, fees, signing and broadcast on testnet.
9. Harden secure storage, transport, logging, backups and release builds.
10. Conduct independent security review before mainnet release.

## Release gates

Do not call the wallet production-ready until Core/mobile derive identical addresses from shared vectors; paths and script types are documented; recovery works on clean installs and supported platforms; signing is verified against Core; both providers pass testnet end-to-end tests; unintended LND/Lightning and Litecoin defaults are removed; secrets are neither logged nor transmitted; and Android/iOS builds plus dependency/licence reviews pass.

## Licensing

The source repository contains a GPLv3 `LICENSE` while package metadata has been observed to declare MIT. Treat the repository's GPLv3 licence file as operative unless maintainers establish otherwise. Preserve notices, audit dependencies and resolve the metadata inconsistency before distribution. Do not copy GPL application code into AustraliaCash-Core.
