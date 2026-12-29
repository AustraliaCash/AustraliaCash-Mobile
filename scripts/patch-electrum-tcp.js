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
const marker = 'sslParameters.setEndpointIdentificationAlgorithm("HTTPS");';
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

const oldHandshake = '        if (socket instanceof SSLSocket) ((SSLSocket) socket).startHandshake();';
if (!source.includes(oldHandshake)) {
  throw new Error('Unexpected react-native-tcp-socket handshake; refusing to apply TLS patch');
}
const verifiedHandshake = `        if (socket instanceof SSLSocket) {
            SSLSocket sslSocket = (SSLSocket) socket;
            SSLParameters sslParameters = sslSocket.getSSLParameters();
            // SSLSocket does not verify the peer hostname unless this is set.
            // Enforce RFC-compliant hostname verification against certificate SANs.
            sslParameters.setEndpointIdentificationAlgorithm("HTTPS");
            // Preserve the original DNS name for virtual hosting and certificate selection.
            if (!address.matches("^[0-9.]+$")) {
                sslParameters.setServerNames(Collections.singletonList(new SNIHostName(address)));
            }
            sslSocket.setSSLParameters(sslParameters);
            sslSocket.startHandshake();
        }`;
source = source.replace(oldHandshake, verifiedHandshake);
fs.writeFileSync(sourcePath, source);
