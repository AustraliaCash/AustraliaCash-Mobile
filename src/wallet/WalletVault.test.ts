import Crypto from 'react-native-quick-crypto';
import {getItem, resetItem, setItem} from '../utils/keychain';
import {
  createWalletMnemonic,
  deleteStoredWallet,
  getStoredWalletMnemonic,
  getStoredWalletPassphrase,
  restoreWalletMnemonic,
} from './WalletVault';

jest.mock('../utils/keychain', () => ({
  getItem: jest.fn(),
  setItem: jest.fn(),
  resetItem: jest.fn(),
}));

const getItemMock = getItem as jest.MockedFunction<typeof getItem>;
const setItemMock = setItem as jest.MockedFunction<typeof setItem>;
const resetItemMock = resetItem as jest.MockedFunction<typeof resetItem>;

const VALID_MNEMONIC =
  'abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about';

describe('AustraliaCash BIP39 wallet vault', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    getItemMock.mockResolvedValue(null);
    setItemMock.mockResolvedValue(undefined);
    resetItemMock.mockResolvedValue(undefined);
  });

  it('creates and securely stores a 12-word phrase from 128-bit entropy', async () => {
    (Crypto.randomBytes as jest.Mock).mockReturnValue(Buffer.alloc(16));

    const mnemonic = await createWalletMnemonic();

    expect(mnemonic).toBe(VALID_MNEMONIC);
    expect(setItemMock).toHaveBeenCalledWith('AUS_BIP39_MNEMONIC', VALID_MNEMONIC);
  });

  it('normalizes and validates a recovery phrase before storing it', async () => {
    await restoreWalletMnemonic(`  ${VALID_MNEMONIC.toUpperCase().replaceAll(' ', '   ')}  `);

    expect(setItemMock).toHaveBeenCalledWith('AUS_BIP39_MNEMONIC', VALID_MNEMONIC);
  });

  it('stores an optional BIP39 passphrase in secure storage', async () => {
    await restoreWalletMnemonic(VALID_MNEMONIC, 'TREZOR');

    expect(setItemMock).toHaveBeenCalledWith('AUS_BIP39_MNEMONIC', VALID_MNEMONIC);
    expect(setItemMock).toHaveBeenCalledWith('AUS_BIP39_PASSPHRASE', 'TREZOR');
  });

  it('loads the stored BIP39 passphrase', async () => {
    getItemMock.mockImplementation(async key =>
      key === 'AUS_BIP39_PASSPHRASE' ? 'TREZOR' : VALID_MNEMONIC,
    );
    await expect(getStoredWalletPassphrase()).resolves.toBe('TREZOR');
  });

  it('rejects invalid recovery phrases', async () => {
    await expect(restoreWalletMnemonic('not a valid recovery phrase')).rejects.toThrow(
      'Invalid BIP39 recovery phrase or checksum',
    );
    expect(setItemMock).not.toHaveBeenCalled();
  });

  it('refuses to overwrite an existing wallet during restore', async () => {
    getItemMock.mockResolvedValue(VALID_MNEMONIC);

    await expect(restoreWalletMnemonic(VALID_MNEMONIC)).rejects.toThrow(
      'A wallet is already stored',
    );
    expect(setItemMock).not.toHaveBeenCalled();
  });

  it('loads only a valid stored phrase', async () => {
    getItemMock.mockResolvedValue(VALID_MNEMONIC);
    await expect(getStoredWalletMnemonic()).resolves.toBe(VALID_MNEMONIC);
  });

  it('deletes the phrase and persisted derivation cursors', async () => {
    await deleteStoredWallet();

    expect(resetItemMock).toHaveBeenCalledWith('AUS_BIP39_MNEMONIC');
    expect(resetItemMock).toHaveBeenCalledWith('AUS_BIP39_PASSPHRASE');
    expect(resetItemMock).toHaveBeenCalledWith('AUS_mainnet_bech32_RECEIVE_INDEX');
    expect(resetItemMock).toHaveBeenCalledWith('AUS_regtest_bech32m_CHANGE_INDEX');
  });
});
