import React, {useCallback, useEffect, useRef, useState} from 'react';
import {
  ActivityIndicator,
  Alert,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  TouchableOpacity,
  View,
} from 'react-native';
import Clipboard from '@react-native-clipboard/clipboard';
import QRCode from 'react-native-qrcode-svg';

import {ElectrumTcpBackend} from '../../backend/ElectrumTcpBackend';
import {CoreApiBackend} from '../../backend/CoreApiBackend';
import type {WalletBackend} from '../../backend/WalletBackend';
import type {AustraliaCashOutputType} from '../../utils/derivation';
import {AUSTRALIACASH_GENESIS_HASH} from '../../utils/australiacash';
import {AustraliaCashWalletService, WalletSummary} from '../../wallet/WalletService';
import {
  completeWalletSetup,
  createWalletMnemonic,
  deleteStoredWallet,
  getStoredWalletMnemonic,
  getStoredWalletPassphrase,
  hasCompletedWalletSetup,
  hasStoredWalletMnemonic,
  restoreWalletMnemonic,
  deriveStoredWalletAddress,
} from '../../wallet/WalletVault';
import {getItem, setItem} from '../../utils/keychain';

type NetworkName = 'mainnet' | 'testnet';
type ScreenMode = 'loading' | 'welcome' | 'backup' | 'restore' | 'wallet';

const outputTypeKey = (network: NetworkName) => `AUS_${network}_OUTPUT_TYPE`;
const parseElectrumEndpoint = (value: string): {host: string; port: number} => {
  const match = value.trim().match(/^([a-zA-Z0-9.-]+):(\d{1,5})$/);
  if (!match) {
    throw new Error('Enter Electrum as hostname:port, for example electrum.example.com:50002');
  }
  const port = Number(match[2]);
  if (!Number.isSafeInteger(port) || port < 1 || port > 65535) {
    throw new Error('Electrum TLS port must be between 1 and 65535');
  }
  return {host: match[1], port};
};

const formatAUS = (satoshis: number): string =>
  (satoshis / 100000000).toFixed(8);

const parseAUS = (value: string): number => {
  const normalized = value.trim();
  if (!/^\d+(?:\.\d{1,8})?$/.test(normalized)) {
    throw new Error('Enter an amount with up to 8 decimal places');
  }
  const [whole, fraction = ''] = normalized.split('.');
  const satoshis = BigInt(whole) * 100000000n + BigInt(fraction.padEnd(8, '0') || '0');
  if (satoshis <= 0n || satoshis > BigInt(Number.MAX_SAFE_INTEGER)) {
    throw new Error('Amount is outside the supported range');
  }
  return Number(satoshis);
};

const shortHash = (value: string) =>
  value.length > 20 ? `${value.slice(0, 10)}…${value.slice(-8)}` : value;

const AustraliaCashWalletScreen: React.FC = () => {
  const [mode, setMode] = useState<ScreenMode>('loading');
  const [network] = useState<NetworkName>('mainnet');
  const [outputType, setOutputType] = useState<AustraliaCashOutputType>('bech32');
  const [phrase, setPhrase] = useState('');
  const [bip39Passphrase, setBip39Passphrase] = useState('');
  const [recoveryInput, setRecoveryInput] = useState('');
  const [address, setAddress] = useState('');
  const [balance, setBalance] = useState({confirmed: 0, unconfirmed: 0});
  const [history, setHistory] = useState<WalletSummary['history']>([]);
  const [tipHeight, setTipHeight] = useState<number | null>(null);
  const [serverVersion, setServerVersion] = useState('');
  const [sendAddress, setSendAddress] = useState('');
  const [sendAmount, setSendAmount] = useState('');
  const [backend, setBackend] = useState<WalletBackend | null>(null);
  const backendRef = useRef<WalletBackend | null>(null);
  const [walletService, setWalletService] = useState<AustraliaCashWalletService | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [status, setStatus] = useState('Connecting securely');

  const loadSummary = useCallback(async (service: AustraliaCashWalletService) => {
    const summary = await service.getWalletSummary();
    const receiveAddress = await service.getNewReceiveAddress();
    setBalance(summary.balance);
    setHistory(summary.history);
    setAddress(receiveAddress);
    return summary;
  }, []);

  const connectBackend = useCallback(async () => {
    if (backendRef.current) return;
    setBusy(true);
    setError('');
    let nextBackend: WalletBackend | null = null;
    try {
      const electrum = new ElectrumTcpBackend('207.148.87.64', 50002, 'mainnet');
      nextBackend = electrum;
      await electrum.connect();
      const version = await electrum.getServerVersion();
      const genesisHash = await electrum.getGenesisHash();
      if (genesisHash !== AUSTRALIACASH_GENESIS_HASH.mainnet) {
        throw new Error('The AustraliaCash server returned an unexpected blockchain identity');
      }
      const tip = await electrum.getTipHeight();
      const service = new AustraliaCashWalletService(electrum, 'mainnet', outputType);
      await loadSummary(service);
      backendRef.current = electrum;
      setBackend(electrum);
      setWalletService(service);
      setServerVersion(Array.isArray(version) ? String(version[0]) : 'Electrum');
      setTipHeight(tip);
      setStatus('Securely connected');
    } catch (e) {
      nextBackend?.close?.();
      setError(e instanceof Error ? e.message : String(e));
      setStatus('Reconnecting');
    } finally {
      setBusy(false);
    }
  }, [outputType, loadSummary]);

  const refreshWallet = useCallback(async () => {
    if (!walletService || !backend) return;
    setBusy(true);
    setError('');
    try {
      const [tip] = await Promise.all([
        backend.getTipHeight(),
        loadSummary(walletService),
      ]);
      setTipHeight(tip);
      setStatus('Connected');
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
      setStatus('Refresh failed');
    } finally {
      setBusy(false);
    }
  }, [walletService, backend, loadSummary]);

  useEffect(() => {
    let active = true;
    const initialize = async () => {
      try {
        const savedOutputTypeValue = await getItem(outputTypeKey('mainnet'));
        const selectedOutputType: AustraliaCashOutputType =
          savedOutputTypeValue === 'legacy' || savedOutputTypeValue === 'p2sh-segwit' || savedOutputTypeValue === 'bech32m'
            ? savedOutputTypeValue
            : 'bech32';
        const hasWallet = await hasStoredWalletMnemonic();
        if (!active) return;
        setOutputType(selectedOutputType);
        if (!hasWallet) {
          setMode('welcome');
          return;
        }
        const setupComplete = await hasCompletedWalletSetup();
        if (!setupComplete) {
          setPhrase(await getStoredWalletMnemonic());
          setBip39Passphrase(await getStoredWalletPassphrase());
          setMode('backup');
          return;
        }
        const firstAddress = await deriveStoredWalletAddress('mainnet', selectedOutputType, false, 0);
        if (!active) return;
        setAddress(firstAddress.address);
        setMode('wallet');
      } catch (e) {
        if (active) {
          setError(e instanceof Error ? e.message : String(e));
          setMode('welcome');
        }
      }
    };
    initialize();
    return () => {
      active = false;
      backendRef.current?.close?.();
      backendRef.current = null;
    };
  }, []);

  // Connect to the AustraliaCash ElectrumX TLS endpoint automatically.
  // Retry in the background until the verified mainnet backend is available.
  useEffect(() => {
    if (mode !== 'wallet' || backend) return;
    let active = true;
    let retryTimer: ReturnType<typeof setTimeout> | undefined;
    const attempt = async () => {
      await connectBackend();
      if (active && !backendRef.current) {
        retryTimer = setTimeout(attempt, 15000);
      }
    };
    attempt().catch(() => undefined);
    return () => {
      active = false;
      if (retryTimer) clearTimeout(retryTimer);
    };
  }, [mode, backend, connectBackend]);

  const beginCreate = async () => {
    setBusy(true);
    setError('');
    try {
      const newPhrase = await createWalletMnemonic(bip39Passphrase);
      setPhrase(newPhrase);
      setMode('backup');
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  const finishBackup = async () => {
    setBusy(true);
    try {
      await completeWalletSetup();
      setBip39Passphrase('');
      const firstAddress = await deriveStoredWalletAddress(network, outputType, false, 0);
      setAddress(firstAddress.address);
      setMode('wallet');
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  const restore = async () => {
    setBusy(true);
    setError('');
    try {
      await restoreWalletMnemonic(recoveryInput, bip39Passphrase);
      await completeWalletSetup();
      setRecoveryInput('');
      setBip39Passphrase('');
      const firstAddress = await deriveStoredWalletAddress(network, outputType, false, 0);
      setAddress(firstAddress.address);
      setMode('wallet');
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  const changeOutputType = async (nextOutputType: AustraliaCashOutputType) => {
    setOutputType(nextOutputType);
    await setItem(outputTypeKey(network), nextOutputType);
    if (!backend) {
      try {
        const nextAddress = await deriveStoredWalletAddress(network, nextOutputType, false, 0);
        setAddress(nextAddress.address);
      } catch (e) {
        setError(e instanceof Error ? e.message : String(e));
      }
      return;
    }
    setBusy(true);
    try {
      const service = new AustraliaCashWalletService(backend, network, nextOutputType);
      await loadSummary(service);
      setWalletService(service);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  const newReceiveAddress = async () => {
    if (!walletService) return;
    setBusy(true);
    try {
      setAddress(await walletService.getNewReceiveAddress());
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  const broadcastPrepared = async (signed: Awaited<ReturnType<AustraliaCashWalletService['prepareSend']>>) => {
    if (!walletService) return;
    setBusy(true);
    setError('');
    try {
      const txid = await walletService.broadcastPreparedTransaction(signed);
      Alert.alert('Transaction broadcast', `Transaction ID:\\n${txid}`);
      setSendAddress('');
      setSendAmount('');
      await refreshWallet();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  const send = async () => {
    if (!walletService) return;
    setBusy(true);
    setError('');
    try {
      const value = parseAUS(sendAmount);
      const signed = await walletService.prepareSend([{address: sendAddress.trim(), value}]);
      const isMainnet = network === 'mainnet';
      Alert.alert(
        isMainnet ? 'Review MAINNET transaction' : 'Review AUS transaction',
        `Network: ${network.toUpperCase()}
Recipient: ${sendAddress.trim()}
Amount: ${formatAUS(value)} AUS
Fee: ${formatAUS(signed.fee)} AUS
Change: ${formatAUS(signed.change)} AUS
Inputs: ${signed.inputCount}

${isMainnet ? 'This will broadcast a real AUS transaction. It cannot be reversed.' : 'Verify the recipient and amount before broadcasting.'}`,
        [
          {text: 'Cancel', style: 'cancel'},
          {
            text: isMainnet ? 'Broadcast real AUS' : 'Broadcast',
            style: 'destructive',
            onPress: () => {
              broadcastPrepared(signed).catch(() => undefined);
            },
          },
        ],
      );
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  const deleteWallet = () => {
    Alert.alert(
      'Delete this wallet?',
      'This removes the recovery phrase from this device. Continue only if you have safely backed it up and can restore it.',
      [
        {text: 'Cancel', style: 'cancel'},
        {
          text: 'Delete wallet',
          style: 'destructive',
          onPress: () => {
            (async () => {
              setBusy(true);
              try {
                backendRef.current?.close?.();
                backendRef.current = null;
                setBackend(null);
                setWalletService(null);
                await deleteStoredWallet();
                setAddress('');
                setPhrase('');
                setBip39Passphrase('');
                setRecoveryInput('');
                setBalance({confirmed: 0, unconfirmed: 0});
                setHistory([]);
                setTipHeight(null);
                setMode('welcome');
              } catch (e) {
                setError(e instanceof Error ? e.message : String(e));
              } finally {
                setBusy(false);
              }
            })().catch(() => undefined);
          },
        },
      ],
    );
  };

  const copyAddress = () => {
    if (address) {
      Clipboard.setString(address);
      Alert.alert('Copied', 'Receive address copied to clipboard.');
    }
  };

  const renderButton = (label: string, onPress: () => void, disabled = false) => (
    <TouchableOpacity
      accessibilityRole="button"
      disabled={disabled || busy}
      onPress={onPress}
      style={[styles.button, (disabled || busy) && styles.buttonDisabled]}>
      <Text style={styles.buttonText}>{label}</Text>
    </TouchableOpacity>
  );

  if (mode === 'loading') {
    return <View style={styles.center}><ActivityIndicator color="#f5b942" /></View>;
  }

  return (
    <ScrollView style={styles.screen} contentContainerStyle={styles.content} keyboardShouldPersistTaps="handled">
      <Text style={styles.brand}>AUSTRALIACASH</Text>
      <Text style={styles.subtitle}>Self-custody mobile wallet</Text>

      {mode === 'welcome' && (
        <View style={styles.panel}>
          <Text style={styles.heading}>Your AUS wallet</Text>
          <Text style={styles.body}>Create a new 12-word recovery phrase or restore an existing BIP39 wallet. Your recovery phrase is stored in the device Keychain/Keystore.</Text>
          <TextInput
            value={bip39Passphrase}
            onChangeText={setBip39Passphrase}
            placeholder="Optional BIP39 passphrase"
            placeholderTextColor="#7f8792"
            autoCapitalize="none"
            autoCorrect={false}
            secureTextEntry
            style={styles.input}
          />
          {renderButton('Create new wallet', beginCreate)}
          <TouchableOpacity onPress={() => setMode('restore')} style={styles.secondaryButton}>
            <Text style={styles.secondaryButtonText}>I already have a recovery phrase</Text>
          </TouchableOpacity>
        </View>
      )}

      {mode === 'backup' && (
        <View style={styles.panel}>
          <Text style={styles.heading}>Write down your recovery phrase</Text>
          <Text style={styles.warning}>Anyone with these words can spend your AUS. Never share them or enter them into a website.</Text>
          {bip39Passphrase.length > 0 ? (
            <Text style={styles.warning}>BIP39 passphrase (also required to restore): {bip39Passphrase}. Record it separately and exactly.</Text>
          ) : null}
          <View style={styles.words}>
            {phrase.split(' ').map((word, index) => (
              <View key={index} style={styles.word}>
                <Text style={styles.wordNumber}>{index + 1}</Text>
                <Text style={styles.wordText}>{word}</Text>
              </View>
            ))}
          </View>
          {renderButton('I have safely backed up these words', finishBackup)}
        </View>
      )}

      {mode === 'restore' && (
        <View style={styles.panel}>
          <Text style={styles.heading}>Restore wallet</Text>
          <Text style={styles.body}>Enter your BIP39 recovery phrase. The app validates the phrase checksum before storing it securely.</Text>
          <TextInput
            value={recoveryInput}
            onChangeText={setRecoveryInput}
            placeholder="Enter recovery words separated by spaces"
            placeholderTextColor="#7f8792"
            multiline
            autoCapitalize="none"
            autoCorrect={false}
            style={[styles.input, styles.recoveryInput]}
          />
          <TextInput
            value={bip39Passphrase}
            onChangeText={setBip39Passphrase}
            placeholder="Optional BIP39 passphrase"
            placeholderTextColor="#7f8792"
            autoCapitalize="none"
            autoCorrect={false}
            secureTextEntry
            style={styles.input}
          />
          {renderButton('Restore wallet', restore, recoveryInput.trim().length === 0)}
          <TouchableOpacity onPress={() => setMode('welcome')} style={styles.secondaryButton}>
            <Text style={styles.secondaryButtonText}>Back</Text>
          </TouchableOpacity>
        </View>
      )}

      {mode === 'wallet' && (
        <>
          <View style={styles.panel}>
            <View style={styles.row}>
              <Text style={styles.heading}>AustraliaCash</Text>
              <View style={styles.networkPill}><Text style={styles.networkText}>MAINNET</Text></View>
            </View>
            <Text style={styles.muted}>Your self-custody AUS wallet</Text>
            <Text style={styles.label}>Receive address</Text>
            {address ? (
              <View style={styles.qrWrap}>
                <QRCode value={address} size={180} backgroundColor="#ffffff" color="#090d12" />
              </View>
            ) : null}
            <Text selectable style={styles.address}>{address || 'Deriving address…'}</Text>
            <View style={styles.row}>
              {renderButton('Copy address', copyAddress, !address)}
              {renderButton('New address', newReceiveAddress, !walletService)}
            </View>
            <Text style={styles.label}>Balance</Text>
            <Text style={styles.balance}>{walletService ? `${formatAUS(balance.confirmed + balance.unconfirmed)} AUS` : 'Connecting…'}</Text>
            <Text style={styles.muted}>{walletService ? `Confirmed: ${formatAUS(balance.confirmed)} · Pending: ${formatAUS(balance.unconfirmed)}` : 'Connecting securely to the AustraliaCash network…'}</Text>
          </View>

          <View style={styles.panel}>
            <Text style={styles.heading}>Send AUS</Text>
            <TextInput
              value={sendAddress}
              onChangeText={setSendAddress}
              placeholder="Recipient AUS address"
              placeholderTextColor="#7f8792"
              autoCapitalize="none"
              autoCorrect={false}
              style={styles.input}
            />
            <TextInput
              value={sendAmount}
              onChangeText={setSendAmount}
              placeholder="Amount in AUS"
              placeholderTextColor="#7f8792"
              keyboardType="decimal-pad"
              style={styles.input}
            />
            {renderButton('Review and broadcast', send, !walletService || outputType === 'bech32m' || !sendAddress.trim() || !sendAmount.trim())}
            <Text style={styles.warning}>{outputType === 'bech32m' ? 'Taproot spending is not yet enabled. Use another script type for spending.' : network === 'mainnet' ? 'MAINNET: real AUS will be spent. Check the recipient, amount and fee carefully before confirming. Transactions cannot be reversed.' : 'Transactions are irreversible. Verify the destination and amount in the confirmation prompt. Use testnet funds.'}</Text>
          </View>

          <View style={styles.panel}>
            <View style={styles.row}>
              <Text style={styles.heading}>Recent transactions</Text>
              {renderButton('Refresh', refreshWallet, !walletService)}
            </View>
            {!walletService ? (
              <Text style={styles.muted}>Connect a backend to load transaction history.</Text>
            ) : history.length === 0 ? (
              <Text style={styles.muted}>No transaction history found for the scanned address range.</Text>
            ) : history.slice(0, 12).map(tx => (
              <View key={tx.txid} style={styles.transaction}>
                <Text style={styles.transactionHash}>{shortHash(tx.txid)}</Text>
                <Text style={styles.muted}>{tx.confirmations} confirmations · height {tx.height || 'unconfirmed'}</Text>
              </View>
            ))}
          </View>
          <TouchableOpacity onPress={deleteWallet} style={styles.secondaryButton}>
            <Text style={styles.dangerText}>Delete wallet from this device</Text>
          </TouchableOpacity>
        </>
      )}

      {!!error && <Text style={styles.error}>{error}</Text>}
      {busy && <ActivityIndicator style={styles.spinner} color="#f5b942" />}
      <Text style={styles.footer}>Experimental port · Not audited · Do not use real funds</Text>
    </ScrollView>
  );
};

const styles = StyleSheet.create({
  screen: {flex: 1, backgroundColor: '#090d12'},
  content: {padding: 20, paddingTop: 58, paddingBottom: 50},
  center: {flex: 1, backgroundColor: '#090d12', alignItems: 'center', justifyContent: 'center'},
  brand: {color: '#f5b942', fontSize: 24, fontWeight: '900', letterSpacing: 2},
  subtitle: {color: '#aab2bd', fontSize: 14, marginTop: 5, marginBottom: 24},
  panel: {backgroundColor: '#151c25', borderRadius: 14, padding: 16, marginBottom: 16, borderWidth: 1, borderColor: '#273241'},
  heading: {color: '#fff', fontSize: 19, fontWeight: '700', marginBottom: 12},
  body: {color: '#c0c8d2', fontSize: 14, lineHeight: 21, marginBottom: 16},
  warning: {color: '#f2c46d', fontSize: 13, lineHeight: 19, marginVertical: 12},
  button: {backgroundColor: '#d99c2b', paddingVertical: 13, paddingHorizontal: 16, borderRadius: 9, alignItems: 'center', justifyContent: 'center', flex: 1, marginTop: 10, marginHorizontal: 3},
  buttonDisabled: {opacity: 0.4},
  buttonText: {color: '#10151b', fontWeight: '800', fontSize: 14},
  secondaryButton: {padding: 13, alignItems: 'center'},
  secondaryButtonText: {color: '#e6b550', fontWeight: '600'},
  dangerText: {color: '#ff8a80', fontWeight: '600'},
  words: {flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'space-between', marginVertical: 10},
  word: {width: '31%', flexDirection: 'row', alignItems: 'center', backgroundColor: '#202b38', padding: 9, borderRadius: 7, marginBottom: 7},
  wordNumber: {color: '#8793a1', width: 20, fontSize: 11},
  wordText: {color: '#fff', fontSize: 13, fontWeight: '700'},
  input: {backgroundColor: '#0d131b', borderWidth: 1, borderColor: '#334154', color: '#fff', borderRadius: 8, paddingHorizontal: 12, paddingVertical: 12, marginVertical: 6},
  recoveryInput: {minHeight: 120, textAlignVertical: 'top'},
  row: {flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 8},
  networkPill: {backgroundColor: '#263443', borderRadius: 20, paddingHorizontal: 10, paddingVertical: 5},
  networkText: {color: '#f5c15c', fontSize: 11, fontWeight: '800'},
  networkButtons: {flexDirection: 'row', gap: 7, marginBottom: 16},
  networkButton: {paddingVertical: 7, paddingHorizontal: 10, borderRadius: 7, backgroundColor: '#202b38'},
  networkButtonSelected: {backgroundColor: '#71511c'},
  networkButtonText: {color: '#e4e9ef', fontSize: 12, textTransform: 'capitalize'},
  label: {color: '#9aa6b4', fontSize: 12, textTransform: 'uppercase', marginTop: 10, marginBottom: 6, letterSpacing: 1},
  qrWrap: {alignSelf: 'center', backgroundColor: '#fff', padding: 12, borderRadius: 10, marginVertical: 10},
  address: {color: '#fff', fontSize: 13, lineHeight: 20, backgroundColor: '#0d131b', borderRadius: 8, padding: 10},
  balance: {color: '#fff', fontSize: 28, fontWeight: '800'},
  muted: {color: '#8d9aa8', fontSize: 12, lineHeight: 18, marginTop: 6},
  transaction: {paddingVertical: 10, borderTopWidth: 1, borderTopColor: '#293442'},
  transactionHash: {color: '#e9edf2', fontSize: 14, fontWeight: '600'},
  error: {color: '#ff8a80', backgroundColor: '#3b1e22', borderRadius: 8, padding: 12, marginVertical: 8},
  spinner: {marginVertical: 12},
  footer: {color: '#6d7885', fontSize: 11, textAlign: 'center', marginTop: 14},
});

export default AustraliaCashWalletScreen;
