// Keep the original authority until validation. URL alone rewrites octal and shorthand IPv4.
export function gatewayOrigin(input: string): string | undefined {
  const raw = input.trim().replace(/\/+$/, '');
  const match = /^(?:(https?):\/\/)?(\[[\da-f:]+\]|[a-z\d.-]+)(?::(\d{1,5}))?$/i.exec(raw);
  if (!match) return;
  const [, scheme, host, port] = match;
  if (!host || (port && (+port < 1 || +port > 65535))) return;
  try {
    const url = new URL(raw.includes('://') ? raw : 'https://' + raw);
    const name = url.hostname;
    if (
      !host.startsWith('[') &&
      (name !== host.toLowerCase() ||
        name.split('.').some((part) => !part || part.startsWith('-') || part.endsWith('-')))
    )
      return;
    const [a, b = 0] = name.split('.').map(Number);
    const privateIP =
      /^\d+\.\d+\.\d+\.\d+$/.test(name) &&
      (a === 10 ||
        a === 127 ||
        (a === 192 && b === 168) ||
        (a === 172 && b >= 16 && b <= 31) ||
        (a === 100 && b >= 64 && b <= 127) ||
        (a === 169 && b === 254));
    const lan =
      privateIP ||
      name === 'localhost' ||
      /\.(lan|local|internal)$/.test(name) ||
      name === '[::1]' ||
      /^\[(?:f[cd][\da-f]{2}|fe[89ab][\da-f]):/.test(name);
    if (scheme?.toLowerCase() === 'http' && !lan) return;
    // Preserve explicit default ports for stored credential binding.
    return (scheme?.toLowerCase() ?? 'https') + '://' + name + (port ? ':' + Number(port) : '');
  } catch {
    return;
  }
}
