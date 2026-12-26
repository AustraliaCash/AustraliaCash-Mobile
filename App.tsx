import 'react-native-gesture-handler';

import React, {useEffect} from 'react';
import {StatusBar, StyleSheet} from 'react-native';
import {GestureHandlerRootView} from 'react-native-gesture-handler';
import {SafeAreaProvider} from 'react-native-safe-area-context';
import BootSplash from 'react-native-bootsplash';

import AustraliaCashWalletScreen from './src/screens/AustraliaCash/AustraliaCashWalletScreen';

const App: React.FC = () => {
  useEffect(() => {
    BootSplash.hide({fade: true}).catch(() => undefined);
  }, []);

  return (
    <GestureHandlerRootView style={styles.root}>
      <SafeAreaProvider>
        <StatusBar barStyle="light-content" backgroundColor="#090d12" />
        <AustraliaCashWalletScreen />
      </SafeAreaProvider>
    </GestureHandlerRootView>
  );
};

const styles = StyleSheet.create({
  root: {flex: 1},
});

export default App;
