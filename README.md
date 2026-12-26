# AustraliaCash Mobile

AustraliaCash Mobile is the Android and iOS self-custody wallet for the AustraliaCash (AUS) network. It is an AustraliaCash-maintained adaptation of the Nexus React Native application.

> **Experimental development build. Not production-ready. Do not store real funds in it. Mainnet transaction signing is disabled.**

## Implemented foundation

- 12-word BIP39 wallet creation and phrase recovery, including optional BIP39 passphrases.
- Secure BIP39 phrase and optional passphrase storage through iOS Keychain / Android Keystore using `react-native-keychain`; passphrases must also be backed up separately.
- Core dev4-compatible BIP32 descriptor paths and AUS address derivation for legacy, wrapped SegWit, native SegWit and Taproot.
- AUS Base58 and Bech32/Bech32m address validation.
- AUS Electrum JSON-RPC over a WSS gateway, including script-hash balance/history/UTXOs, fee estimates, raw transaction retrieval, broadcast and genesis-chain verification.
- Authenticated AustraliaCash Core API adapter contract.
- Local PSBT transaction construction and signature verification for legacy, P2SH-P2WPKH and P2WPKH inputs.
- Explicit transaction review prompt before broadcasting.
- Android and iOS app shell rebranded for AustraliaCash; LND package and native static-library links removed from the active app build.

## Current limitations

- Mainnet transaction signing is deliberately disabled.
- Taproot addresses can be derived and validated, but Taproot spending is disabled pending verified BIP86 key-tweak signing.
- The Electrum adapter requires a trusted WSS-to-Electrum gateway. It does not connect directly to a raw Electrum TCP/TLS port.
- No AUS Electrum gateway is configured by default. Operators must deploy and verify one.
- The Core API adapter is implemented against the contract in [MOBILE-BACKEND-API.md](doc/MOBILE-BACKEND-API.md), but no production service is deployed.
- Electrum history supplies transaction IDs/heights but not net wallet values; detailed transaction amounts require an indexed backend.
- The app currently has no independent security audit, hardware-wallet integration, app PIN/biometric lock, or verified Android/iOS release builds.
- The former Nexus Litecoin/LND source files remain in the repository as unreferenced legacy source; the active `App.tsx` does not load those screens or reducers.

## Core compatibility

Network constants are mirrored from `AustraliaCash-Core:dev4` in `src/utils/australiacash.ts`.

The current descriptor paths in Core's `DescriptorScriptPubKeyMan::SetupDescriptorGeneration` are:

- Mainnet: `m/<purpose>'/0'/0'/<change>/<index>`
- Testnet and regtest: `m/<purpose>'/1'/0'/<change>/<index>`

Purpose values are 44 (legacy), 49 (wrapped SegWit), 84 (native SegWit) and 86 (Taproot). Receive uses change branch 0; internal/change uses branch 1. Mainnet and testnet/regtest use different coin-type values.

The app verifies the configured Electrum endpoint's genesis hash against Core dev4 for mainnet and testnet before using it.

## Backend design

Two providers share the `WalletBackend` interface:

1. **AUS Electrum WSS gateway** — script-hash history, balances, UTXOs, fee estimates, previous transaction retrieval and broadcast.
2. **Secured Core API** — authenticated gateway to private Core RPC plus an address/transaction indexer.

Core RPC credentials must never be embedded in the app or exposed to mobile clients. See [the backend API contract](doc/MOBILE-BACKEND-API.md).

## Security requirements before release

- Compare mobile BIP39/BIP32/address vectors with Core-created wallets.
- Verify transaction signing and fee calculation with Core on testnet.
- Add app lock / biometric authorization and secure lifecycle handling.
- Test recovery and address discovery across clean installs and both mobile platforms.
- Deploy and independently audit the Electrum or Core-backed indexer.
- Verify reorg, mempool, server-failure and malicious-backend behaviour.
- Complete dependency/licence review and independent wallet security review.
- Keep mainnet signing disabled until all release gates pass.

## Licensing

The upstream repository contains a GPLv3 `LICENSE` file while its original package metadata declared MIT. This port conservatively preserves GPLv3 and records `GPL-3.0-only` in package metadata pending confirmation from the original rights holders. Preserve upstream notices and review every dependency before distribution.

## Development

- Working branch: `aus-mobile-dev4`
- Target node compatibility: `AustraliaCash-Core:dev4`
- Source project: [AustraliaCash/nexus](https://github.com/AustraliaCash/nexus)
- Backend contract: `doc/MOBILE-BACKEND-API.md`

The active wallet implementation is under `src/wallet` and `src/backend`. Do not use this build with real funds.
