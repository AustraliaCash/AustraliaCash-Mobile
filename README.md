# AustraliaCash Mobile

AustraliaCash Mobile is the Android and iOS wallet project for the AustraliaCash (AUS) network.

The application is being adapted from the AustraliaCash organisation's Nexus React Native wallet codebase. The initial release targets on-chain AUS payments only; Lightning Network functionality is out of scope.

## Project status

**Early port / architecture assessment.** This repository is not yet a production wallet. Do not use it to store real funds.

## Planned capabilities

- Create and recover wallets using a 12-word BIP39 recovery phrase.
- Derive and validate AustraliaCash mainnet and testnet addresses.
- Query balances, transaction history and UTXOs through either:
  - an AUS Electrum-compatible backend; or
  - a secured AustraliaCash-Core-backed API.
- Sign transactions locally on the device and broadcast signed transactions through the selected backend.
- Support Android and iOS.

## Security principles

- Recovery phrases and private keys remain on the device.
- Never ship AustraliaCash-Core RPC credentials in the mobile application.
- The Core-backed service is an authenticated API gateway; Core RPC remains private.
- Backend providers return public chain data and accept signed raw transactions only.
- Mainnet release requires independent review, reproducible test vectors and end-to-end testing.

## Development

The initial development branch is `nexus-aus-dev4`, based on the Nexus application source and targeting AustraliaCash-Core `dev4`.

See [the porting assessment](doc/NEXUS-AUS-PORT-ASSESSMENT.md) for architecture, compatibility requirements and the implementation plan.
