import Crypto from 'react-native-quick-crypto';
import * as bip39 from 'bip39';

import {getItem, resetItem, setItem} from '../utils/keychain';
import {
  deriveAustraliaCashAddress,
  getAustraliaCashMasterKey,
  AustraliaCashNetworkName,
  AustraliaCashOutputType,
} from '../utils/derivation';

const AUS_MNEMONIC_KEY = 'AUS_BIP39_MNEMONIC';
const AUS_SETUP_COMPLETE_KEY = 'AUS_WALLET_SETUP_COMPLETE';
const AUS_BIP39_PASSPHRASE_KEY = 'AUS_BIP39_PASSPHRASE';

export type {AustraliaCashNetworkName, AustraliaCashOutputType};

const normalizeMnemonic = (mnemonic: string): string =>
  mnemonic.normalize('NFKD').trim().toLowerCase().split(/\s+/).join(' ');

/**
 * Create a 12-word BIP39 phrase using 128 bits of device-generated entropy.
 * The phrase is written to Keychain/Keystore, never Redux or AsyncStorage.
 * The caller must display it once and require a confirmation step.
 */
export async function createWalletMnemonic(bip39Passphrase = ''): Promise<string> {
  if (await getItem(AUS_MNEMONIC_KEY)) {
    throw new Error('An AustraliaCash wallet is already stored on this device');
  }

  const entropy = Crypto.randomBytes(16);
  const mnemonic = bip39.entropyToMnemonic(Buffer.from(entropy).toString('hex'));
  await storeWalletMnemonic(mnemonic);
  try {
    await storeWalletPassphrase(bip39Passphrase);
  } catch (error) {
    await resetItem(AUS_MNEMONIC_KEY);
    throw error;
  }
  return mnemonic;
}

/**
 * Restore a wallet from a user-entered BIP39 phrase. The optional passphrase
 * is stored in the device Keychain/Keystore alongside the mnemonic; users must
 * still record it separately for recovery on another device.
 */
export async function restoreWalletMnemonic(mnemonicInput: string, bip39Passphrase = ''): Promise<void> {
  if (await getItem(AUS_MNEMONIC_KEY)) {
    throw new Error('A wallet is already stored. Delete it explicitly before restoring another phrase');
  }
  const mnemonic = normalizeMnemonic(mnemonicInput);
  if (!bip39.validateMnemonic(mnemonic)) {
    throw new Error('Invalid BIP39 recovery phrase or checksum');
  }
  await storeWalletMnemonic(mnemonic);
  try {
    await storeWalletPassphrase(bip39Passphrase);
  } catch (error) {
    await resetItem(AUS_MNEMONIC_KEY);
    throw error;
  }
}

async function storeWalletMnemonic(mnemonicInput: string): Promise<void> {
  const mnemonic = normalizeMnemonic(mnemonicInput);
  if (!bip39.validateMnemonic(mnemonic)) {
    throw new Error('Invalid BIP39 recovery phrase or checksum');
  }
  await setItem(AUS_MNEMONIC_KEY, mnemonic);
}

async function storeWalletPassphrase(passphrase: string): Promise<void> {
  const normalized = passphrase.normalize('NFKD');
  if (normalized.length === 0) {
    await resetItem(AUS_BIP39_PASSPHRASE_KEY);
  } else {
    await setItem(AUS_BIP39_PASSPHRASE_KEY, normalized);
  }
}

export async function getStoredWalletPassphrase(): Promise<string> {
  return (await getItem(AUS_BIP39_PASSPHRASE_KEY)) || '';
}

export async function hasStoredWalletMnemonic(): Promise<boolean> {
  return Boolean(await getItem(AUS_MNEMONIC_KEY));
}

export async function hasCompletedWalletSetup(): Promise<boolean> {
  return (await getItem(AUS_SETUP_COMPLETE_KEY)) === 'true';
}

export async function completeWalletSetup(): Promise<void> {
  if (!(await hasStoredWalletMnemonic())) {
    throw new Error('No AustraliaCash wallet phrase is stored');
  }
  await setItem(AUS_SETUP_COMPLETE_KEY, 'true');
}

export async function getStoredWalletMnemonic(): Promise<string> {
  const mnemonic = await getItem(AUS_MNEMONIC_KEY);
  if (!mnemonic || !bip39.validateMnemonic(mnemonic)) {
    throw new Error('No valid AustraliaCash recovery phrase is stored');
  }
  return mnemonic;
}

export async function deriveStoredWalletAddress(
  network: AustraliaCashNetworkName,
  outputType: AustraliaCashOutputType,
  internal = false,
  index = 0,
  bip39Passphrase?: string,
): Promise<{address: string; path: string; publicKey: Uint8Array}> {
  const mnemonic = await getStoredWalletMnemonic();
  const passphrase = bip39Passphrase ?? await getStoredWalletPassphrase();
  const masterKey = getAustraliaCashMasterKey(mnemonic, passphrase, network);
  return deriveAustraliaCashAddress(masterKey, network, outputType, internal, index);
}

export async function deleteStoredWallet(): Promise<void> {
  await resetItem(AUS_MNEMONIC_KEY);
  await resetItem(AUS_SETUP_COMPLETE_KEY);
  await resetItem(AUS_BIP39_PASSPHRASE_KEY);
  const networks: AustraliaCashNetworkName[] = ['mainnet', 'testnet', 'regtest'];
  const outputTypes: AustraliaCashOutputType[] = ['legacy', 'p2sh-segwit', 'bech32', 'bech32m'];
  await Promise.all(
    networks.flatMap(network =>
      outputTypes.flatMap(outputType =>
        ['RECEIVE', 'CHANGE'].map(branch =>
          resetItem(`AUS_${network}_${outputType}_${branch}_INDEX`),
        ),
      ),
    ),
  );
}
