import ecc from '@bitcoinerlab/secp256k1';
import * as bitcoin from 'bitcoinjs-lib';
import {BIP32Factory, BIP32Interface} from 'bip32';
import * as bip39 from 'bip39';
import {AUSTRALIACASH_MAINNET, AUSTRALIACASH_TESTNET, AUSTRALIACASH_REGTEST} from './australiacash';

const bip32 = BIP32Factory(ecc);
bitcoin.initEccLib(ecc);

export type AustraliaCashNetworkName = 'mainnet' | 'testnet' | 'regtest';
export type AustraliaCashOutputType = 'legacy' | 'p2sh-segwit' | 'bech32' | 'bech32m';

const NETWORKS = {
  mainnet: AUSTRALIACASH_MAINNET,
  testnet: AUSTRALIACASH_TESTNET,
  regtest: AUSTRALIACASH_REGTEST,
} as const;

const PURPOSE: Record<AustraliaCashOutputType, number> = {
  legacy: 44,
  'p2sh-segwit': 49,
  bech32: 84,
  bech32m: 86,
};

/**
 * Mirrors AustraliaCash-Core dev4 DescriptorScriptPubKeyMan::SetupDescriptorGeneration:
 * mainnet m/<purpose>'/0'/0'/<0 receive | 1 change>/<index>
 * testnet/regtest m/<purpose>'/1'/0'/<0 receive | 1 change>/<index>
 */
export function getAustraliaCashDerivationPath(
  network: AustraliaCashNetworkName,
  outputType: AustraliaCashOutputType,
  internal = false,
  index = 0,
): string {
  if (!Number.isSafeInteger(index) || index < 0 || index >= 0x80000000) {
    throw new Error('Invalid derivation index');
  }
  const coinType = network === 'mainnet' ? 0 : 1;
  return `m/${PURPOSE[outputType]}'/${coinType}'/0'/${internal ? 1 : 0}/${index}`;
}

export function mnemonicToAustraliaCashSeed(mnemonic: string, passphrase = ''): Uint8Array {
  if (!bip39.validateMnemonic(mnemonic)) {
    throw new Error('Invalid BIP39 recovery phrase');
  }
  return bip39.mnemonicToSeedSync(mnemonic, passphrase);
}

export function getAustraliaCashMasterKey(
  mnemonic: string,
  passphrase = '',
  network: AustraliaCashNetworkName = 'mainnet',
): BIP32Interface {
  return bip32.fromSeed(Buffer.from(mnemonicToAustraliaCashSeed(mnemonic, passphrase)), NETWORKS[network]);
}

export function deriveAustraliaCashAddress(
  masterKey: BIP32Interface,
  network: AustraliaCashNetworkName,
  outputType: AustraliaCashOutputType,
  internal = false,
  index = 0,
): {address: string; path: string; publicKey: Uint8Array} {
  const path = getAustraliaCashDerivationPath(network, outputType, internal, index);
  const child = masterKey.derivePath(path);
  const pubkey = Buffer.from(child.publicKey);
  const bitcoinNetwork = NETWORKS[network];
  let address: string | undefined;

  switch (outputType) {
    case 'legacy':
      address = bitcoin.payments.p2pkh({pubkey, network: bitcoinNetwork}).address;
      break;
    case 'p2sh-segwit':
      address = bitcoin.payments.p2sh({
        redeem: bitcoin.payments.p2wpkh({pubkey, network: bitcoinNetwork}),
        network: bitcoinNetwork,
      }).address;
      break;
    case 'bech32':
      address = bitcoin.payments.p2wpkh({pubkey, network: bitcoinNetwork}).address;
      break;
    case 'bech32m':
      address = bitcoin.payments.p2tr({
        internalPubkey: pubkey.subarray(1, 33),
        network: bitcoinNetwork,
      }).address;
      break;
  }

  if (!address) throw new Error('AustraliaCash address derivation failed');
  return {address, path, publicKey: child.publicKey};
}
