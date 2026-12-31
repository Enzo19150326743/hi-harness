export const kimiCliVersion = '2.11.0';

// Official binary release manifest from https://code.kimi.com/kimi-code/binaries/2.11.0/manifest.json.
// code.kimi.com is reachable from both mainland China and global networks.
const releaseUrl = 'https://code.kimi.com/kimi-code/binaries/' + kimiCliVersion + '/';

const assets: Record<string, { artifact: string; binary: string; sha256: string }> = {
  'darwin-arm64': {
    artifact: 'kimi-code-darwin-arm64.tar.gz',
    binary: 'kimi',
    sha256: 'fece4e3622a0cd430a1b6745be428b2b7391d12b3b7d8c98edfcd7723f988d11',
  },
  'darwin-x64': {
    artifact: 'kimi-code-darwin-x64.tar.gz',
    binary: 'kimi',
    sha256: '770b499ae85c395eb0d34551f11da247b4a1a87f74a5f21581d6abfd46624971',
  },
  'linux-arm64': {
    artifact: 'kimi-code-linux-arm64.tar.gz',
    binary: 'kimi',
    sha256: '1a404e7b5918590c03454d99b323cdffb8334752fef20bee955000f7dbf557e3',
  },
  'linux-x64': {
    artifact: 'kimi-code-linux-x64.tar.gz',
    binary: 'kimi',
    sha256: '6c2beb8e2c9aa8f5e98e5d0aca1be6e760a489943ad859946ae5bb61939210f6',
  },
  'windows-arm64': {
    artifact: 'kimi-code-win32-arm64.tar.gz',
    binary: 'kimi.exe',
    sha256: '60306586c7252a99fac41a4b6d94161c5f8b88df96eb66bceb1d112b18bdb575',
  },
  'windows-x64': {
    artifact: 'kimi-code-win32-x64.tar.gz',
    binary: 'kimi.exe',
    sha256: 'd5b0dc1a4a83796f17c4d8e05e960734178964acdc0037b87c173171566b2db8',
  },
};

export function kimiRelease(platform: string) {
  const asset = assets[platform];
  if (!asset) throw new Error('harness_install_unsupported');
  return {
    url: releaseUrl + asset.artifact,
    binary: asset.binary,
    sha256: asset.sha256,
  };
}
