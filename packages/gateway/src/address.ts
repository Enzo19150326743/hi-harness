import { isIP } from 'node:net';
import type { GatewayOptions } from './api.js';

export function loopbackHost(host: string): boolean {
  return host === '127.0.0.1' || host === '::1';
}

function privateIp(host: string) {
  const [a, b = 0] = host.split('.').map(Number);
  return (
    isIP(host) === 4 &&
    (a === 10 ||
      (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && b === 168) ||
      (a === 100 && b >= 64 && b <= 127))
  );
}

/** A listen address is never used as a public credential destination. */
export function validateGatewayAddress(
  options: Pick<GatewayOptions, 'host' | 'publicUrl' | 'tls' | 'surface' | 'exposure'>,
) {
  if (!isIP(options.host)) throw new Error('Gateway host must be an IP address');
  const mode = options.exposure ?? 'loopback';
  if (mode !== 'loopback') {
    if (mode !== 'trusted-proxy' && mode !== 'lan') throw new Error('Invalid gateway exposure');
    const url = URL.parse(options.publicUrl ?? '');
    if (
      options.surface === 'direct_access' ||
      options.tls ||
      !url ||
      url.origin !== options.publicUrl ||
      !/^(https?):$/.test(url.protocol) ||
      ['0.0.0.0', '[::]'].includes(url.hostname)
    )
      throw new Error('Exposed Gateway requires an exact publicUrl and plain HTTP listener');
    if (mode === 'trusted-proxy' && url.protocol !== 'https:')
      throw new Error('Trusted proxy requires HTTPS publicUrl');
    if (mode === 'lan') {
      if (options.host !== '0.0.0.0' && !privateIp(options.host))
        throw new Error('LAN requires private bind address');
      if (
        !privateIp(url.hostname) &&
        !/^(?:[a-z0-9][a-z0-9-]*\.)+[a-z][a-z0-9-]*$/.test(url.hostname)
      )
        throw new Error('LAN requires private IP or explicit DNS name');
    }
    return;
  }
  if (options.surface === 'direct_access') {
    if (!options.tls) throw new Error('Direct-access Gateway requires TLS');
    if (options.publicUrl !== undefined) {
      const url = URL.parse(options.publicUrl);
      if (
        !url ||
        url.protocol !== 'https:' ||
        url.origin !== options.publicUrl ||
        ['0.0.0.0', '[::]'].includes(url.hostname)
      )
        throw new Error('Gateway publicUrl must be an exact HTTPS origin');
    }
    return;
  }
  if (!loopbackHost(options.host) && !(options.tls && options.publicUrl))
    throw new Error('Non-loopback Gateway requires TLS and an explicit public HTTPS origin');
  if (options.tls && !options.publicUrl)
    throw new Error('Gateway TLS requires a public HTTPS origin');
  if (options.publicUrl !== undefined) {
    const url = URL.parse(options.publicUrl);
    if (
      !url ||
      url.protocol !== 'https:' ||
      url.origin !== options.publicUrl ||
      ['0.0.0.0', '[::]'].includes(url.hostname)
    )
      throw new Error('Gateway publicUrl must be an exact HTTPS origin');
  }
}
