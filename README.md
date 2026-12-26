# AustraliaCash Mobile

AustraliaCash Mobile is the Android and iOS self-custody wallet for the AustraliaCash (AUS) network. This project is an AustraliaCash-maintained adaptation of the Nexus React Native application.

> **Development status:** experimental port. Not production-ready. Do not store real funds in this build.

## Scope

The initial release targets on-chain AustraliaCash payments. Lightning/LND functionality is being removed and replaced with AUS-native wallet and backend services.

Planned capabilities:
- 12-word BIP39 wallet creation and recovery.
- Core-compatible BIP32 descriptor derivation for legacy, wrapped SegWit, native SegWit and Taproot.
- Local private-key custody and transaction signing.
- Address balances, UTXOs and transaction history through an AUS Electrum-compatible backend.
- An alternative authenticated AustraliaCash-Core-backed API.
- Android and iOS support.

## Security requirements

- Mnemonics, seeds and private keys stay on the device.
- Never embed AustraliaCash-Core RPC credentials in the mobile application.
- The Core-backed service must be an authenticated API gateway with an address/transaction indexer; Core RPC remains private.
- Backends receive public chain queries and signed raw transactions only.
- Mainnet use is blocked until test vectors, testnet end-to-end coverage and an independent security review are complete.

## Core compatibility

Network constants and descriptor paths are being aligned with `AustraliaCash-Core:dev4`.

The current descriptor derivation scheme in Core is:
- Mainnet: `m/<purpose>'/0'/0'/0'/<change>/<index>`
- Testnet and regtest: `m/<purpose>'/1'/0'/0'/<change>/<index>`

Purpose values are 44 (legacy), 49 (wrapped SegWit), 84 (native SegWit) and 86 (Taproot). Receive uses change branch 0; internal/change uses branch 1.

These paths must remain covered by shared Core/mobile test vectors before funds are considered safe.

## Backend design

Two providers are planned behind one wallet backend interface:
1. **AUS Electrum-compatible server** — script-hash history, balances, UTXOs, fee estimates and transaction broadcast.
2. **Secured Core API** — authenticated gateway to private Core RPC plus an address/transaction indexer.

No public AUS Electrum endpoint is assumed to exist until one is deployed and verified.

## Licensing

The upstream repository contains a GPLv3 `LICENSE` file while its original package metadata declared MIT. This port preserves the GPLv3 license and records `GPL-3.0-only` in package metadata pending confirmation from the original rights holders. Preserve upstream notices and review every dependency before distribution.

## Development

- Working branch: `aus-mobile-dev4`
- Target node compatibility: `AustraliaCash-Core:dev4`
- Source project: [AustraliaCash/nexus](https://github.com/AustraliaCash/nexus)

See `src/utils/derivation.ts` and its tests for the current Core-compatible derivation implementation. This port is incomplete; the original Litecoin backend and Lightning code must not be used for AUS funds.
