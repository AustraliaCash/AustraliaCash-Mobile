// AustraliaCash address validation.
// Network prefixes are sourced from AustraliaCash-Core src/kernel/chainparams.cpp.
import {base58_to_binary} from 'base58-js';
import {bech32, bech32m} from 'bech32';
import {createHash} from 'sha256-uint8array';

const sha256 = (payload: Uint8Array) => createHash().update(payload).digest();

export enum Network {
  mainnet = 'mainnet',
  testnet = 'testnet',
  regtest = 'regtest',
}

export enum AddressType {
  p2pkh = 'p2pkh',
  p2sh = 'p2sh',
  p2wpkh = 'p2wpkh',
  p2wsh = 'p2wsh',
  p2tr = 'p2tr',
}

export type AddressInfo = {
  bech32: boolean;
  network: Network;
  address: string;
  type: AddressType;
};

const HRP_NETWORK: Record<string, Network> = {
  aus: Network.mainnet,
  taus: Network.testnet,
  raus: Network.regtest,
};

const parseWitnessAddress = (address: string): AddressInfo => {
  let decoded: {prefix: string; words: number[]};
  let isBech32m = false;

  try {
    decoded = bech32.decode(address);
  } catch {
    try {
      decoded = bech32m.decode(address);
      isBech32m = true;
    } catch {
      throw new Error('Invalid address');
    }
  }

  const network = HRP_NETWORK[decoded.prefix];
  if (!network || decoded.words.length < 1) {
    throw new Error('Invalid address');
  }

  const witnessVersion = decoded.words[0];
  if (witnessVersion < 0 || witnessVersion > 16) {
    throw new Error('Invalid address');
  }
  if ((witnessVersion === 0 && isBech32m) || (witnessVersion !== 0 && !isBech32m)) {
    throw new Error('Invalid address checksum encoding');
  }

  const data = isBech32m
    ? bech32m.fromWords(decoded.words.slice(1))
    : bech32.fromWords(decoded.words.slice(1));

  if (witnessVersion === 0 && data.length === 20) {
    return {bech32: true, network, address, type: AddressType.p2wpkh};
  }
  if (witnessVersion === 0 && data.length === 32) {
    return {bech32: true, network, address, type: AddressType.p2wsh};
  }
  if (witnessVersion === 1 && data.length === 32) {
    return {bech32: true, network, address, type: AddressType.p2tr};
  }
  throw new Error('Unsupported witness program');
};

const getAddressInfo = (address: string): AddressInfo => {
  if (typeof address !== 'string' || address.length === 0) {
    throw new Error('Invalid address');
  }

  const normalized = address.toLowerCase();
  if (normalized.startsWith('aus1') || normalized.startsWith('taus1') || normalized.startsWith('raus1')) {
    if (address !== normalized || address.length < 14 || address.length > 90) {
      throw new Error('Invalid address');
    }
    return parseWitnessAddress(address);
  }

  let decoded: Uint8Array;
  try {
    decoded = base58_to_binary(address);
  } catch {
    throw new Error('Invalid address');
  }

  if (decoded.length !== 25) {
    throw new Error('Invalid address');
  }

  const version = decoded[0];
  const body = decoded.slice(0, 21);
  const checksum = decoded.slice(21);
  const expectedChecksum = sha256(sha256(body)).slice(0, 4);

  if (checksum.some((value, index) => value !== expectedChecksum[index])) {
    throw new Error('Invalid address');
  }

  // AUS mainnet and testnet intentionally share P2PKH version 23.
  // A Base58 P2PKH address alone cannot identify which network it belongs to.
  if (version === 23) {
    return {bech32: false, network: Network.mainnet, address, type: AddressType.p2pkh};
  }
  if (version === 63) {
    return {bech32: false, network: Network.mainnet, address, type: AddressType.p2sh};
  }
  if (version === 5) {
    return {bech32: false, network: Network.testnet, address, type: AddressType.p2sh};
  }
  throw new Error('Invalid address');
};

const validate = (address: string, network?: Network): boolean => {
  try {
    const info = getAddressInfo(address);
    if (!network) return true;

    // Prefix 23 is shared by AUS mainnet and testnet P2PKH.
    if (!info.bech32 && info.type === AddressType.p2pkh && info.address === address) {
      return network === Network.mainnet || network === Network.testnet;
    }
    return info.network === network;
  } catch {
    return false;
  }
};

export {getAddressInfo};
export default validate;
