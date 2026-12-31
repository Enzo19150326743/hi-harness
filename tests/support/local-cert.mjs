import { generateKeyPairSync, randomBytes } from 'node:crypto';
import { createRequire } from 'node:module';
const runtimeRequire = createRequire(
  new URL('../../apps/runtime-service/package.json', import.meta.url),
);
const forge = runtimeRequire('node-forge');

export function createLocalCaAndLeafCert() {
  const caPair = generateKeyPairSync('rsa', {
    modulusLength: 2048,
    privateKeyEncoding: { type: 'pkcs1', format: 'pem' },
    publicKeyEncoding: { type: 'spki', format: 'pem' },
  });
  const leafPair = generateKeyPairSync('rsa', {
    modulusLength: 2048,
    privateKeyEncoding: { type: 'pkcs1', format: 'pem' },
    publicKeyEncoding: { type: 'spki', format: 'pem' },
  });
  const now = Date.now();
  const caCert = forge.pki.createCertificate();
  caCert.publicKey = forge.pki.publicKeyFromPem(caPair.publicKey);
  caCert.serialNumber = '01' + randomBytes(15).toString('hex');
  caCert.validity.notBefore = new Date(now - 60_000);
  caCert.validity.notAfter = new Date(now + 365 * 24 * 60 * 60 * 1000);
  const caAttrs = [{ name: 'commonName', value: 'hi-harness-test-root-ca' }];
  caCert.setSubject(caAttrs);
  caCert.setIssuer(caAttrs);
  caCert.setExtensions([
    { name: 'basicConstraints', cA: true, critical: true },
    { name: 'keyUsage', keyCertSign: true, cRLSign: true, critical: true },
  ]);
  caCert.sign(forge.pki.privateKeyFromPem(caPair.privateKey), forge.md.sha256.create());

  const leafCert = forge.pki.createCertificate();
  leafCert.publicKey = forge.pki.publicKeyFromPem(leafPair.publicKey);
  leafCert.serialNumber = '01' + randomBytes(15).toString('hex');
  leafCert.validity.notBefore = new Date(now - 60_000);
  leafCert.validity.notAfter = new Date(now + 365 * 24 * 60 * 60 * 1000);
  leafCert.setSubject([{ name: 'commonName', value: 'localhost' }]);
  leafCert.setIssuer(caAttrs);
  leafCert.setExtensions([
    { name: 'basicConstraints', cA: false, critical: true },
    { name: 'keyUsage', digitalSignature: true, keyEncipherment: true, critical: true },
    { name: 'extKeyUsage', serverAuth: true },
    {
      name: 'subjectAltName',
      altNames: [
        { type: 2, value: 'localhost' },
        { type: 7, ip: '127.0.0.1' },
      ],
    },
  ]);
  leafCert.sign(forge.pki.privateKeyFromPem(caPair.privateKey), forge.md.sha256.create());

  return {
    caPem: forge.pki.certificateToPem(caCert),
    leafCertPem: forge.pki.certificateToPem(leafCert),
    leafKeyPem: leafPair.privateKey,
  };
}
