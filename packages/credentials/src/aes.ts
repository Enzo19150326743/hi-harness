import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import { isAbsolute } from 'node:path';
import { readLocalConfigText, updatePrivateTextFile } from '@hi-harness/fs';

function parseKey(value: string) {
  if (/^[a-f0-9]{64}$/i.test(value)) return Buffer.from(value, 'hex');
  const bytes = Buffer.from(value, 'base64');
  if (bytes.length === 32 && bytes.toString('base64') === value) return bytes;
  throw new Error('invalid_credential_key');
}

export function credentialCipher(file: string) {
  const key = process.env.HH_CREDENTIAL_KEY;
  const path = process.env.HH_CREDENTIAL_KEY_FILE;
  if (key === undefined && path === undefined) return;
  if (key === undefined && (!path || !isAbsolute(path) || path === file))
    throw new Error('invalid_credential_key_file');
  const configured = key === undefined ? undefined : parseKey(key);
  async function master(create: boolean) {
    if (configured) return configured;
    let value = await readLocalConfigText(path!, { optional: true });
    if (value === undefined && create) {
      await updatePrivateTextFile(
        path!,
        (current) => (value = current ?? randomBytes(32).toString('hex')),
      );
    }
    if (!value) throw new Error('credential_key_missing');
    return parseKey(value.trim());
  }
  return {
    async encrypt(text: string) {
      const iv = randomBytes(12);
      const cipher = createCipheriv('aes-256-gcm', await master(true), iv);
      const data = Buffer.concat([
        iv,
        cipher.update(text, 'utf8'),
        cipher.final(),
        cipher.getAuthTag(),
      ]);
      return JSON.stringify({ v: 1, aes256gcm: data.toString('base64') }) + '\n';
    },
    async decrypt(text: string | undefined) {
      if (text === undefined) return;
      let envelope;
      try {
        envelope = JSON.parse(text);
      } catch {
        return text;
      }
      if (envelope?.v !== 1) return text;
      const secret = await master(false);
      try {
        const data = Buffer.from(envelope.aes256gcm, 'base64');
        if (data.length < 28 || data.toString('base64') !== envelope.aes256gcm) throw new Error();
        const cipher = createDecipheriv('aes-256-gcm', secret, data.subarray(0, 12));
        cipher.setAuthTag(data.subarray(-16));
        return Buffer.concat([cipher.update(data.subarray(12, -16)), cipher.final()]).toString(
          'utf8',
        );
      } catch {
        throw new Error('credential_decryption_failed');
      }
    },
  };
}
