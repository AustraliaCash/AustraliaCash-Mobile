const fs = require('fs');
const path = require('path');

const sourcePath = path.join(
  __dirname,
  '..',
  'node_modules',
  'react-native-tcp-socket',
  'android',
  'src',
  'main',
  'java',
  'com',
  'asterinet',
  'react',
  'tcpsocket',
  'TcpSocketClient.java',
);

if (!fs.existsSync(sourcePath)) {
  throw new Error('react-native-tcp-socket Android source was not installed');
}

let source = fs.readFileSync(sourcePath, 'utf8');
const marker = 'sslSocketFactory.createSocket(socket, address, port, true)';
if (source.includes(marker)) {
  process.exit(0);
}

const imports = 'import java.util.Arrays;\n';
if (!source.includes(imports)) {
  throw new Error('Unexpected react-native-tcp-socket imports; refusing to apply TLS patch');
}
source = source.replace(
  imports,
  imports + 'import java.util.Collections;\n',
);

const sslImports = 'import javax.net.ssl.SSLSocket;\n';
if (!source.includes(sslImports)) {
  throw new Error('Unexpected react-native-tcp-socket TLS imports; refusing to apply TLS patch');
}
source = source.replace(
  sslImports,
  'import javax.net.ssl.SSLParameters;\n' +
    'import javax.net.ssl.SNIHostName;\n' +
    sslImports,
);

const oldSocketSetup = `        if (tlsOptions != null) {
            SSLSocketFactory ssf = getSSLSocketFactory(context, tlsOptions);
            socket = ssf.createSocket();
            ((SSLSocket) socket).setUseClientMode(true);
        } else {
            socket = new Socket();
        }`;
if (!source.includes(oldSocketSetup)) {
  throw new Error('Unexpected react-native-tcp-socket socket setup; refusing to apply TLS patch');
}
source = source.replace(
  oldSocketSetup,
  `        SSLSocketFactory sslSocketFactory = null;
        socket = new Socket();
        if (tlsOptions != null) {
            sslSocketFactory = getSSLSocketFactory(context, tlsOptions);
        }`,
);

const oldHandshake = '        if (socket instanceof SSLSocket) ((SSLSocket) socket).startHandshake();';
if (!source.includes(oldHandshake)) {
  throw new Error('Unexpected react-native-tcp-socket handshake; refusing to apply TLS patch');
}
const verifiedHandshake = `        if (sslSocketFactory != null) {
            // Wrap the connected TCP socket with its original DNS peer name. This is
            // required for SNI and certificate hostname verification on Android.
            SSLSocket sslSocket = (SSLSocket) sslSocketFactory.createSocket(socket, address, port, true);
            sslSocket.setUseClientMode(true);
            SSLParameters sslParameters = sslSocket.getSSLParameters();
            sslParameters.setEndpointIdentificationAlgorithm("HTTPS");
            if (!address.matches("^[0-9.]+$")) {
                sslParameters.setServerNames(Collections.singletonList(new SNIHostName(address)));
            }
            sslSocket.setSSLParameters(sslParameters);
            socket = sslSocket;
            sslSocket.startHandshake();
        }`;
source = source.replace(oldHandshake, verifiedHandshake);
fs.writeFileSync(sourcePath, source);
