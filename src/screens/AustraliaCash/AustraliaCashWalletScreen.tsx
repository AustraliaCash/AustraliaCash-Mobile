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

type NetworkName = 'mainnet';
type ScreenMode = 'loading' | 'welcome' | 'backup' | 'restore' | 'wallet';

const DEFAULT_ELECTRUM_HOST = '207.148.87.64';
const DEFAULT_ELECTRUM_PORT = 50002;
const electrumServerKey = 'AUS_MAINNET_ELECTRUM_SERVER';
const outputTypeKey = (network: NetworkName) => `AUS_${network}_OUTPUT_TYPE`;
const walletCacheKey = (network: NetworkName, outputType: AustraliaCashOutputType) =>
  `AUS_${network}_${outputType}_WALLET_CACHE_V1`;

interface WalletDisplayCache {
  version: 1;
  savedAt: number;
  balance: {confirmed: number; unconfirmed: number};
  history: WalletSummary['history'];
  address: string;
  tipHeight: number | null;
}

const isWalletDisplayCache = (value: unknown): value is WalletDisplayCache => {
  if (!value || typeof value !== 'object') return false;
  const cache = value as Partial<WalletDisplayCache>;
  return cache.version === 1 &&
    typeof cache.savedAt === 'number' &&
    !!cache.balance &&
    typeof cache.balance.confirmed === 'number' &&
    typeof cache.balance.unconfirmed === 'number' &&
    Array.isArray(cache.history) &&
    typeof cache.address === 'string' &&
    (cache.tipHeight === null || typeof cache.tipHeight === 'number');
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
  const [activeTab, setActiveTab] = useState<'home' | 'activity' | 'settings' | 'send' | 'receive'>('home');
  const [network] = useState<NetworkName>('mainnet');
  const [outputType, setOutputType] = useState<AustraliaCashOutputType>('bech32');
  const [serverHost, setServerHost] = useState(DEFAULT_ELECTRUM_HOST);
  const [serverPort, setServerPort] = useState(String(DEFAULT_ELECTRUM_PORT));
  const [phrase, setPhrase] = useState('');
  const [bip39Passphrase, setBip39Passphrase] = useState('');
  const [recoveryInput, setRecoveryInput] = useState('');
  const [address, setAddress] = useState('');
  const [balance, setBalance] = useState({confirmed: 0, unconfirmed: 0});
  const [history, setHistory] = useState<WalletSummary['history']>([]);
  const [tipHeight, setTipHeight] = useState<number | null>(null);
  const [sendAddress, setSendAddress] = useState('');
  const [sendAmount, setSendAmount] = useState('');
  const [backend, setBackend] = useState<WalletBackend | null>(null);
  const backendRef = useRef<WalletBackend | null>(null);
  const [walletService, setWalletService] = useState<AustraliaCashWalletService | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const loadSummary = useCallback(async (service: AustraliaCashWalletService) => {
    const summary = await service.getWalletSummary();
    setBalance(summary.balance);
    setHistory(summary.history);
    // The receive address is allocated separately. Refreshing the wallet must
    // never consume another unused address.
    const cache: WalletDisplayCache = {
      version: 1,
      savedAt: Date.now(),
      balance: summary.balance,
      history: summary.history,
      address,
      tipHeight,
    };
    await setItem(walletCacheKey(network, outputType), JSON.stringify(cache));
    return summary;
  }, [address, network, outputType, tipHeight]);

  const connectBackend = useCallback(async () => {
    if (backendRef.current) return;
    setBusy(true);
    setError('');
    let nextBackend: WalletBackend | null = null;
    try {
      const parsedPort = Number(serverPort.trim());
      const electrum = new ElectrumTcpBackend(serverHost.trim(), parsedPort, 'mainnet');
      nextBackend = electrum;
      await electrum.connect();
      // Electrum requires client identification before any blockchain RPC.
      // Keep this as the first request after the TLS socket is established.
      await electrum.getServerVersion();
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
      setTipHeight(tip);
    } catch (e) {
      nextBackend?.close?.();
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }, [outputType, loadSummary, serverHost, serverPort]);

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
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }, [walletService, backend, loadSummary]);

  useEffect(() => {
    if (mode !== 'wallet' || !walletService || !backend) return;
    const refreshTimer = setInterval(() => {
      refreshWallet().catch(() => undefined);
    }, 60000);
    return () => clearInterval(refreshTimer);
  }, [mode, walletService, backend, refreshWallet]);

  useEffect(() => {
    let active = true;
    const initialize = async () => {
      try {
        const savedOutputTypeValue = await getItem(outputTypeKey('mainnet'));
        const selectedOutputType: AustraliaCashOutputType =
          savedOutputTypeValue === 'legacy' || savedOutputTypeValue === 'p2sh-segwit' || savedOutputTypeValue === 'bech32m'
            ? savedOutputTypeValue
            : 'bech32';
        const savedServerValue = await getItem(electrumServerKey);
        if (savedServerValue) {
          try {
            const savedServer: unknown = JSON.parse(savedServerValue);
            if (
              savedServer && typeof savedServer === 'object' &&
              typeof (savedServer as {host?: unknown}).host === 'string' &&
              typeof (savedServer as {port?: unknown}).port === 'number'
            ) {
              setServerHost((savedServer as {host: string}).host);
              setServerPort(String((savedServer as {port: number}).port));
            }
          } catch {
            // Ignore invalid saved server settings and use the AustraliaCash default.
          }
        }
        const hasWallet = await hasStoredWalletMnemonic();
        if (!active) return;
        setOutputType(selectedOutputType);
        if (hasWallet) {
          const cachedValue = await getItem(walletCacheKey('mainnet', selectedOutputType));
          if (cachedValue) {
            try {
              const parsed: unknown = JSON.parse(cachedValue);
              if (isWalletDisplayCache(parsed)) {
                setBalance(parsed.balance);
                setHistory(parsed.history);
                if (parsed.address) setAddress(parsed.address);
                setTipHeight(parsed.tipHeight);
              }
            } catch {
              // A corrupt or obsolete display cache is ignored; Electrum rebuilds it.
            }
          }
        }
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
        const cachedAddressValue = await getItem(walletCacheKey('mainnet', selectedOutputType));
        let cachedAddress = '';
        if (cachedAddressValue) {
          try {
            const parsed: unknown = JSON.parse(cachedAddressValue);
            if (isWalletDisplayCache(parsed)) cachedAddress = parsed.address;
          } catch {
            // Ignore an unreadable cache and derive the first address below.
          }
        }
        if (!active) return;
        if (cachedAddress) {
          setAddress(cachedAddress);
        } else {
          const firstAddress = await deriveStoredWalletAddress('mainnet', selectedOutputType, false, 0);
          setAddress(firstAddress.address);
        }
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

  const saveElectrumServer = async () => {
    const host = serverHost.trim();
    const port = Number(serverPort.trim());
    if (!host || /[/:\\s]/.test(host)) {
      setError('Enter a hostname or IP address without https:// or other URL details.');
      return;
    }
    if (!/^\\d+$/.test(serverPort.trim()) || !Number.isSafeInteger(port) || port < 1 || port > 65535) {
      setError('Enter a valid TLS port between 1 and 65535.');
      return;
    }
    setBusy(true);
    setError('');
    try {
      backendRef.current?.close?.();
      backendRef.current = null;
      setBackend(null);
      setWalletService(null);
      await setItem(electrumServerKey, JSON.stringify({host, port}));
      setServerHost(host);
      setServerPort(String(port));
      setTipHeight(null);
      setActiveTab('home');
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  const resetElectrumServer = async () => {
    setServerHost(DEFAULT_ELECTRUM_HOST);
    setServerPort(String(DEFAULT_ELECTRUM_PORT));
    setBusy(true);
    setError('');
    try {
      backendRef.current?.close?.();
      backendRef.current = null;
      setBackend(null);
      setWalletService(null);
      await setItem(electrumServerKey, JSON.stringify({
        host: DEFAULT_ELECTRUM_HOST,
        port: DEFAULT_ELECTRUM_PORT,
      }));
      setTipHeight(null);
      setActiveTab('home');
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
      const nextAddress = await walletService.getNewReceiveAddress();
      setAddress(nextAddress);
      const cache: WalletDisplayCache = {
        version: 1,
        savedAt: Date.now(),
        balance,
        history,
        address: nextAddress,
        tipHeight,
      };
      await setItem(walletCacheKey(network, outputType), JSON.stringify(cache));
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
      {mode !== 'wallet' && (
        <>
          <Text style={styles.brand}>AUSTRALIACASH</Text>
          <Text style={styles.subtitle}>Self-custody mobile wallet</Text>
        </>
      )}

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
        <View style={styles.walletShell}>
          <View style={styles.topBar}>
            <View>
              <Text style={styles.brand}>AUSTRALIACASH</Text>
              <Text style={styles.subtitle}>Your money. Your control.</Text>
            </View>
            <View style={styles.networkPill}>
              <View style={[styles.onlineDot, !backend && styles.offlineDot]} />
              <Text style={styles.networkText}>{backend ? 'AUS MAINNET' : 'CONNECTING'}</Text>
            </View>
          </View>

          {activeTab === 'home' && (
            <>
              <View style={styles.heroCard}>
                <Text style={styles.heroEyebrow}>TOTAL BALANCE</Text>
                <Text style={styles.heroBalance}>{walletService ? formatAUS(balance.confirmed + balance.unconfirmed) : '—'}</Text>
                <Text style={styles.heroCurrency}>AUS</Text>
                <View style={styles.heroDivider} />
                <View style={styles.balanceDetails}>
                  <View>
                    <Text style={styles.detailLabel}>AVAILABLE</Text>
                    <Text style={styles.detailValue}>{formatAUS(balance.confirmed)} AUS</Text>
                  </View>
                  <View>
                    <Text style={styles.detailLabel}>PENDING</Text>
                    <Text style={styles.detailValue}>{formatAUS(balance.unconfirmed)} AUS</Text>
                  </View>
                </View>
              </View>

              <View style={styles.actionRow}>
                <TouchableOpacity style={styles.primaryAction} onPress={() => setActiveTab('send')}>
                  <Text style={styles.actionIcon}>↑</Text>
                  <Text style={styles.primaryActionText}>Send</Text>
                </TouchableOpacity>
                <TouchableOpacity style={styles.secondaryAction} onPress={() => setActiveTab('receive')}>
                  <Text style={styles.actionIcon}>↓</Text>
                  <Text style={styles.secondaryActionText}>Receive</Text>
                </TouchableOpacity>
              </View>

              <View style={styles.sectionHeader}>
                <Text style={styles.sectionTitle}>Recent activity</Text>
                <TouchableOpacity onPress={() => setActiveTab('activity')}>
                  <Text style={styles.seeAll}>See all</Text>
                </TouchableOpacity>
              </View>
              <View style={styles.listCard}>
                {history.length === 0 ? (
                  <View style={styles.emptyState}>
                    <Text style={styles.emptyTitle}>Nothing here yet</Text>
                    <Text style={styles.emptyText}>Your AUS transactions will appear here.</Text>
                  </View>
                ) : history.slice(0, 4).map(tx => (
                  <View key={tx.txid} style={styles.activityRow}>
                    <View style={styles.activityIcon}><Text style={styles.activityIconText}>↔</Text></View>
                    <View style={styles.activityInfo}>
                      <Text style={styles.activityTitle}>AUS transaction</Text>
                      <Text style={styles.activitySub}>{tx.confirmations > 0 ? `${tx.confirmations} confirmations` : 'Unconfirmed'} · ${shortHash(tx.txid)}</Text>
                    </View>
                    <Text style={styles.activityAmount}>View</Text>
                  </View>
                ))}
              </View>
            </>
          )}

          {activeTab === 'send' && (
            <>
              <TouchableOpacity onPress={() => setActiveTab('home')} style={styles.backLink}>
                <Text style={styles.seeAll}>← Wallet</Text>
              </TouchableOpacity>
              <Text style={styles.pageTitle}>Send AUS</Text>
              <Text style={styles.pageSubtitle}>Send AustraliaCash to another wallet.</Text>
              <View style={styles.formCard}>
                <Text style={styles.formLabel}>RECIPIENT ADDRESS</Text>
                <TextInput
                  value={sendAddress}
                  onChangeText={setSendAddress}
                  placeholder="Enter AUS address"
                  placeholderTextColor="#748092"
                  autoCapitalize="none"
                  autoCorrect={false}
                  style={styles.modernInput}
                />
                <Text style={styles.formLabel}>AMOUNT</Text>
                <View style={styles.amountInputWrap}>
                  <TextInput
                    value={sendAmount}
                    onChangeText={setSendAmount}
                    placeholder="0.00000000"
                    placeholderTextColor="#748092"
                    keyboardType="decimal-pad"
                    style={styles.amountInput}
                  />
                  <Text style={styles.amountCurrency}>AUS</Text>
                </View>
                <Text style={styles.availableText}>Available: {formatAUS(balance.confirmed)} AUS</Text>
                {renderButton('Review transaction', send, !walletService || outputType === 'bech32m' || !sendAddress.trim() || !sendAmount.trim())}
                <Text style={styles.warning}>{outputType === 'bech32m' ? 'Taproot spending is not yet enabled. Choose another address type in Settings.' : 'Check the recipient and amount carefully. Mainnet transactions cannot be reversed.'}</Text>
              </View>
            </>
          )}

          {activeTab === 'receive' && (
            <>
              <TouchableOpacity onPress={() => setActiveTab('home')} style={styles.backLink}>
                <Text style={styles.seeAll}>← Wallet</Text>
              </TouchableOpacity>
              <Text style={styles.pageTitle}>Receive AUS</Text>
              <Text style={styles.pageSubtitle}>Share this address to receive AustraliaCash.</Text>
              <View style={styles.receiveCard}>
                <View style={styles.qrWrap}>
                  {address ? <QRCode value={address} size={204} backgroundColor="#ffffff" color="#090d12" /> : <ActivityIndicator color="#d9a441" />}
                </View>
                <Text style={styles.receiveLabel}>YOUR AUS ADDRESS</Text>
                <Text selectable style={styles.receiveAddress}>{address || 'Preparing address…'}</Text>
                {renderButton('Copy address', copyAddress, !address)}
                <TouchableOpacity onPress={newReceiveAddress} disabled={!walletService || busy} style={styles.newAddressButton}>
                  <Text style={styles.newAddressText}>Generate a new address</Text>
                </TouchableOpacity>
              </View>
            </>
          )}

          {activeTab === 'activity' && (
            <>
              <View style={styles.activityHeader}>
                <View>
                  <Text style={styles.pageTitle}>Activity</Text>
                  <Text style={styles.pageSubtitle}>Your recent AUS transactions.</Text>
                </View>
                <TouchableOpacity onPress={refreshWallet} disabled={!walletService || busy} style={styles.refreshButton}>
                  <Text style={styles.seeAll}>Refresh</Text>
                </TouchableOpacity>
              </View>
              <View style={styles.listCard}>
                {history.length === 0 ? (
                  <View style={styles.emptyState}>
                    <Text style={styles.emptyTitle}>No transactions yet</Text>
                    <Text style={styles.emptyText}>When you send or receive AUS, activity will show here.</Text>
                  </View>
                ) : history.map(tx => (
                  <View key={tx.txid} style={styles.activityRow}>
                    <View style={styles.activityIcon}><Text style={styles.activityIconText}>↔</Text></View>
                    <View style={styles.activityInfo}>
                      <Text style={styles.activityTitle}>AUS transaction</Text>
                      <Text style={styles.activitySub}>{tx.confirmations > 0 ? `${tx.confirmations} confirmations` : 'Unconfirmed'}</Text>
                      <Text style={styles.activityHash}>{tx.txid}</Text>
                    </View>
                  </View>
                ))}
              </View>
            </>
          )}

          {activeTab === 'settings' && (
            <>
              <Text style={styles.pageTitle}>Settings</Text>
              <Text style={styles.pageSubtitle}>Wallet preferences and security.</Text>
              <View style={styles.settingsCard}>
                <Text style={styles.settingsHeading}>Address format</Text>
                <Text style={styles.settingsDescription}>Choose the address type used for new receive addresses.</Text>
                {([
                  ['bech32', 'Native SegWit', 'Recommended · AUS1 addresses'],
                  ['legacy', 'Legacy', 'Traditional address format'],
                  ['p2sh-segwit', 'Wrapped SegWit', 'Compatibility format'],
                ] as [AustraliaCashOutputType, string, string][]).map(([value, title, description]) => (
                  <TouchableOpacity key={value} onPress={() => changeOutputType(value)} style={styles.settingOption}>
                    <View style={styles.settingCopy}>
                      <Text style={styles.settingTitle}>{title}</Text>
                      <Text style={styles.settingDescription}>{description}</Text>
                    </View>
                    <View style={[styles.radioOuter, outputType === value && styles.radioSelected]}>
                      {outputType === value ? <View style={styles.radioInner} /> : null}
                    </View>
                  </TouchableOpacity>
                ))}
              </View>
              <View style={styles.settingsCard}>
                <Text style={styles.settingsHeading}>Electrum server</Text>
                <Text style={styles.settingsDescription}>Connect to the AustraliaCash default server or use your own ElectrumX-compatible mainnet server. TLS certificate validation and the AUS mainnet genesis check remain enabled.</Text>
                <Text style={styles.formLabel}>SERVER HOSTNAME OR IP</Text>
                <TextInput
                  value={serverHost}
                  onChangeText={setServerHost}
                  placeholder="electrum.example.com"
                  placeholderTextColor="#748092"
                  autoCapitalize="none"
                  autoCorrect={false}
                  keyboardType="url"
                  style={styles.modernInput}
                />
                <Text style={styles.formLabel}>TLS PORT</Text>
                <TextInput
                  value={serverPort}
                  onChangeText={setServerPort}
                  placeholder="50002"
                  placeholderTextColor="#748092"
                  keyboardType="number-pad"
                  style={styles.modernInput}
                />
                {renderButton('Save server and reconnect', saveElectrumServer)}
                <TouchableOpacity onPress={resetElectrumServer} disabled={busy} style={styles.newAddressButton}>
                  <Text style={styles.newAddressText}>Restore AustraliaCash default server</Text>
                </TouchableOpacity>
                <View style={styles.networkStatusRow}>
                  <View style={styles.onlineDot} />
                  <Text style={styles.settingTitle}>AustraliaCash Mainnet</Text>
                  <Text style={styles.networkStatus}>{backend ? 'Connected' : 'Connecting'}</Text>
                </View>
                <Text style={styles.settingDescription}>Active endpoint: {serverHost}:{serverPort}</Text>
                {tipHeight !== null ? <Text style={styles.settingDescription}>Block height: {tipHeight.toLocaleString()}</Text> : null}
              </View>
              <View style={styles.settingsCard}>
                <Text style={styles.settingsHeading}>Network</Text>
                <View style={styles.networkStatusRow}>
                  <View style={styles.onlineDot} />
                  <Text style={styles.settingTitle}>AustraliaCash Mainnet</Text>
                  <Text style={styles.networkStatus}>{backend ? 'Connected' : 'Connecting'}</Text>
                </View>
                <Text style={styles.settingDescription}>The selected endpoint is checked against the AustraliaCash mainnet genesis block before wallet data is used.</Text>
              </View>
              <View style={styles.settingsCard}>
                <Text style={styles.settingsHeading}>Wallet security</Text>
                <Text style={styles.settingsDescription}>Keep your recovery phrase somewhere safe. Anyone with it can access your funds.</Text>
                <TouchableOpacity onPress={deleteWallet} style={styles.deleteButton}>
                  <Text style={styles.dangerText}>Delete wallet from this device</Text>
                </TouchableOpacity>
              </View>
            </>
          )}

          <View style={styles.bottomTabs}>
            {([
              ['home', '⌂', 'Home'],
              ['activity', '↔', 'Activity'],
              ['settings', '⚙', 'Settings'],
            ] as ['home' | 'activity' | 'settings', string, string][]).map(([tab, symbol, label]) => (
              <TouchableOpacity key={tab} onPress={() => setActiveTab(tab)} style={styles.bottomTab}>
                <Text style={[styles.bottomTabIcon, activeTab === tab && styles.bottomTabActive]}>{symbol}</Text>
                <Text style={[styles.bottomTabLabel, activeTab === tab && styles.bottomTabActive]}>{label}</Text>
              </TouchableOpacity>
            ))}
          </View>
          <Text style={styles.footer}>AustraliaCash · Self-custody wallet</Text>
        </View>
      )}

      {!!error && <Text style={styles.error}>{error}</Text>}
      {busy && <ActivityIndicator style={styles.spinner} color="#f5b942" />}
    </ScrollView>
  );
};

const styles = StyleSheet.create({
  screen: {flex: 1, backgroundColor: '#090d12'},
  content: {paddingHorizontal: 20, paddingTop: 26, paddingBottom: 30},
  center: {flex: 1, backgroundColor: '#090d12', alignItems: 'center', justifyContent: 'center'},
  walletShell: {width: '100%'},
  topBar: {flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginBottom: 24},
  brand: {color: '#f0bd58', fontSize: 19, fontWeight: '900', letterSpacing: 2},
  subtitle: {color: '#929eae', fontSize: 12, marginTop: 5},
  networkPill: {flexDirection: 'row', alignItems: 'center', gap: 7, backgroundColor: '#17251f', borderRadius: 20, paddingHorizontal: 11, paddingVertical: 8},
  onlineDot: {width: 7, height: 7, borderRadius: 4, backgroundColor: '#59c78b'},
  offlineDot: {backgroundColor: '#e2b458'},
  backLink: {marginBottom: 13, alignSelf: 'flex-start'},
  networkText: {color: '#9dd9b8', fontSize: 10, fontWeight: '800', letterSpacing: 0.6},
  heroCard: {backgroundColor: '#17212c', borderRadius: 22, padding: 23, borderWidth: 1, borderColor: '#2b3948', marginBottom: 17},
  heroEyebrow: {color: '#9aa8b8', fontSize: 11, fontWeight: '700', letterSpacing: 1.5},
  heroBalance: {color: '#fff', fontSize: 37, fontWeight: '700', letterSpacing: -1, marginTop: 16},
  heroCurrency: {color: '#e2b458', fontSize: 14, fontWeight: '800', marginTop: 2, letterSpacing: 1},
  heroDivider: {height: 1, backgroundColor: '#344251', marginVertical: 20},
  balanceDetails: {flexDirection: 'row', justifyContent: 'space-between'},
  detailLabel: {color: '#8290a0', fontSize: 10, fontWeight: '700', letterSpacing: 1},
  detailValue: {color: '#dce3eb', fontSize: 13, fontWeight: '600', marginTop: 7},
  actionRow: {flexDirection: 'row', gap: 12, marginBottom: 28},
  primaryAction: {flex: 1, flexDirection: 'row', justifyContent: 'center', alignItems: 'center', gap: 9, backgroundColor: '#e2b458', borderRadius: 14, paddingVertical: 16},
  secondaryAction: {flex: 1, flexDirection: 'row', justifyContent: 'center', alignItems: 'center', gap: 9, backgroundColor: '#1a2632', borderRadius: 14, paddingVertical: 16, borderWidth: 1, borderColor: '#344251'},
  actionIcon: {color: '#111820', fontSize: 20, fontWeight: '800'},
  primaryActionText: {color: '#111820', fontSize: 15, fontWeight: '800'},
  secondaryActionText: {color: '#f1f4f7', fontSize: 15, fontWeight: '700'},
  sectionHeader: {flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginBottom: 12},
  sectionTitle: {color: '#f2f4f7', fontSize: 18, fontWeight: '700'},
  seeAll: {color: '#e4b85d', fontSize: 13, fontWeight: '700'},
  listCard: {backgroundColor: '#141d27', borderRadius: 17, paddingHorizontal: 15, borderWidth: 1, borderColor: '#263341'},
  emptyState: {alignItems: 'center', paddingVertical: 28},
  emptyTitle: {color: '#e8edf3', fontSize: 15, fontWeight: '700'},
  emptyText: {color: '#8996a5', fontSize: 12, marginTop: 7, textAlign: 'center', lineHeight: 18},
  activityRow: {flexDirection: 'row', alignItems: 'center', paddingVertical: 15, borderBottomWidth: 1, borderBottomColor: '#263341'},
  activityIcon: {width: 38, height: 38, borderRadius: 13, backgroundColor: '#263443', alignItems: 'center', justifyContent: 'center', marginRight: 12},
  activityIconText: {color: '#e5b95d', fontSize: 19, fontWeight: '700'},
  activityInfo: {flex: 1},
  activityTitle: {color: '#edf1f5', fontSize: 13, fontWeight: '700'},
  activitySub: {color: '#8e9baa', fontSize: 11, marginTop: 4},
  activityHash: {color: '#687789', fontSize: 10, marginTop: 4},
  activityAmount: {color: '#e6bb64', fontSize: 12, fontWeight: '700'},
  pageTitle: {color: '#f5f7fa', fontSize: 27, fontWeight: '800', letterSpacing: -0.5, marginBottom: 6},
  pageSubtitle: {color: '#93a0af', fontSize: 13, lineHeight: 19, marginBottom: 22},
  formCard: {backgroundColor: '#151f2a', borderRadius: 19, borderWidth: 1, borderColor: '#293847', padding: 17},
  formLabel: {color: '#9aa7b6', fontSize: 10, fontWeight: '800', letterSpacing: 1.2, marginTop: 10, marginBottom: 8},
  modernInput: {backgroundColor: '#0d141d', borderWidth: 1, borderColor: '#344251', color: '#fff', borderRadius: 11, paddingHorizontal: 13, paddingVertical: 15, fontSize: 14},
  amountInputWrap: {flexDirection: 'row', alignItems: 'center', backgroundColor: '#0d141d', borderWidth: 1, borderColor: '#344251', borderRadius: 11, paddingHorizontal: 13},
  amountInput: {flex: 1, color: '#fff', paddingVertical: 15, fontSize: 21, fontWeight: '700'},
  amountCurrency: {color: '#e2b458', fontSize: 13, fontWeight: '800'},
  availableText: {color: '#8492a2', fontSize: 11, marginTop: 10},
  receiveCard: {alignItems: 'center', backgroundColor: '#151f2a', borderRadius: 19, borderWidth: 1, borderColor: '#293847', padding: 18},
  qrWrap: {alignSelf: 'center', backgroundColor: '#fff', padding: 12, borderRadius: 13, marginVertical: 12},
  receiveLabel: {color: '#9aa7b6', fontSize: 10, fontWeight: '800', letterSpacing: 1.2, marginTop: 12},
  receiveAddress: {color: '#e9eef4', fontSize: 12, lineHeight: 19, textAlign: 'center', marginTop: 9, paddingHorizontal: 4},
  newAddressButton: {padding: 13, marginTop: 4},
  newAddressText: {color: '#e2b458', fontSize: 13, fontWeight: '700'},
  activityHeader: {flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center'},
  refreshButton: {padding: 10},
  settingsCard: {backgroundColor: '#151f2a', borderRadius: 17, borderWidth: 1, borderColor: '#293847', padding: 16, marginBottom: 13},
  settingsHeading: {color: '#f0f3f6', fontSize: 15, fontWeight: '800', marginBottom: 7},
  settingsDescription: {color: '#8e9baa', fontSize: 12, lineHeight: 18, marginBottom: 7},
  settingOption: {flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingVertical: 13, borderTopWidth: 1, borderTopColor: '#293847'},
  settingCopy: {flex: 1},
  settingTitle: {color: '#e9edf2', fontSize: 13, fontWeight: '700'},
  settingDescription: {color: '#8492a2', fontSize: 11, marginTop: 4},
  radioOuter: {width: 19, height: 19, borderRadius: 10, borderWidth: 1.5, borderColor: '#687789', alignItems: 'center', justifyContent: 'center'},
  radioSelected: {borderColor: '#e2b458'},
  radioInner: {width: 9, height: 9, borderRadius: 5, backgroundColor: '#e2b458'},
  networkStatusRow: {flexDirection: 'row', alignItems: 'center', gap: 8, marginVertical: 8},
  networkStatus: {color: '#9dd9b8', fontSize: 11, marginLeft: 'auto'},
  deleteButton: {paddingVertical: 13, marginTop: 8, borderTopWidth: 1, borderTopColor: '#293847'},
  dangerText: {color: '#ff8a80', fontWeight: '700', fontSize: 13},
  bottomTabs: {flexDirection: 'row', justifyContent: 'space-around', backgroundColor: '#141d27', borderRadius: 16, borderWidth: 1, borderColor: '#293847', paddingVertical: 10, marginTop: 28},
  bottomTab: {alignItems: 'center', justifyContent: 'center', minWidth: 70, paddingVertical: 4},
  bottomTabIcon: {color: '#788697', fontSize: 19, fontWeight: '700'},
  bottomTabLabel: {color: '#788697', fontSize: 10, fontWeight: '600', marginTop: 3},
  bottomTabActive: {color: '#e2b458'},
  panel: {backgroundColor: '#151c25', borderRadius: 14, padding: 16, marginBottom: 16, borderWidth: 1, borderColor: '#273241'},
  heading: {color: '#fff', fontSize: 19, fontWeight: '700', marginBottom: 12},
  body: {color: '#c0c8d2', fontSize: 14, lineHeight: 21, marginBottom: 16},
  warning: {color: '#f2c46d', fontSize: 13, lineHeight: 19, marginVertical: 12},
  button: {backgroundColor: '#d99c2b', paddingVertical: 14, paddingHorizontal: 16, borderRadius: 11, alignItems: 'center', justifyContent: 'center', flex: 1, marginTop: 16, marginHorizontal: 0},
  buttonDisabled: {opacity: 0.4},
  buttonText: {color: '#10151b', fontWeight: '800', fontSize: 14},
  secondaryButton: {padding: 13, alignItems: 'center'},
  secondaryButtonText: {color: '#e6b550', fontWeight: '600'},
  words: {flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'space-between', marginVertical: 10},
  word: {width: '31%', flexDirection: 'row', alignItems: 'center', backgroundColor: '#202b38', padding: 9, borderRadius: 7, marginBottom: 7},
  wordNumber: {color: '#8793a1', width: 20, fontSize: 11},
  wordText: {color: '#fff', fontSize: 13, fontWeight: '700'},
  input: {backgroundColor: '#0d131b', borderWidth: 1, borderColor: '#334154', color: '#fff', borderRadius: 8, paddingHorizontal: 12, paddingVertical: 12, marginVertical: 6},
  recoveryInput: {minHeight: 120, textAlignVertical: 'top'},
  row: {flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 8},
  networkButtons: {flexDirection: 'row', gap: 7, marginBottom: 16},
  networkButton: {paddingVertical: 7, paddingHorizontal: 10, borderRadius: 7, backgroundColor: '#202b38'},
  networkButtonSelected: {backgroundColor: '#71511c'},
  networkButtonText: {color: '#e4e9ef', fontSize: 12, textTransform: 'capitalize'},
  label: {color: '#9aa6b4', fontSize: 12, textTransform: 'uppercase', marginTop: 10, marginBottom: 6, letterSpacing: 1},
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
