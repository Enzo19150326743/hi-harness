import { credentialCipher } from './aes.js';
import { isAbsolute } from 'node:path';
import {
  isInvalidConfigContentError,
  readLocalConfigText,
  updatePrivateTextFile,
} from '@hi-harness/fs';
import { transformWindowsSecret } from './dpapi.js';
import type { SecretStore } from './ports.js';

interface RuntimeSecretStore extends SecretStore {
  /** Only for an explicit reset of a file dedicated to one credential. */
  delete(key: string, options?: { resetInvalidFile?: boolean }): Promise<void>;
}

export function isUnreadableCredentialError(error: unknown): boolean {
  return (
    error instanceof Error &&
    (error.message === 'credential_file_invalid' ||
      error.message === 'windows_credential_unavailable' ||
      isInvalidConfigContentError(error))
  );
}

const maxBytes = 1_048_576;

type Stored = string | { dpapi: string };
function decode(text: string | undefined, encrypted: boolean): Record<string, Stored> {
  if (text === undefined) return {};
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    throw new Error('credential_file_invalid');
  }
  if (
    value === null ||
    typeof value !== 'object' ||
    Array.isArray(value) ||
    Object.values(value).some(
      (item) =>
        typeof item !== 'string' &&
        !(encrypted && item && typeof item.dpapi === 'string' && Object.keys(item).length === 1),
    )
  )
    throw new Error('credential_file_invalid');
  return value as Record<string, Stored>;
}

/** Credentials in an application-owned private file; apply scoped stores as usual. */
export function createFileSecretStore(file: string): SecretStore {
  return openStore(file);
}

export function createRuntimeSecretStore(file: string): RuntimeSecretStore {
  const helper = process.platform === 'win32' ? process.env.HH_WINDOWS_SECRET_HELPER : undefined;
  if (helper && !isAbsolute(helper)) throw new Error('invalid_windows_credential_helper');
  return openStore(file, helper);
}

function openStore(file: string, helper?: string): RuntimeSecretStore {
  if (!isAbsolute(file)) throw new Error('credential_file_absolute_path_required');
  const cipher = helper ? undefined : credentialCipher(file);
  const load = async (text: string | undefined) =>
    decode(cipher ? await cipher.decrypt(text) : text, Boolean(helper));
  const save = async (values: Record<string, Stored>) => {
    const text = JSON.stringify(values, null, 2) + '\n';
    const serialized = cipher ? await cipher.encrypt(text) : text;
    if (Buffer.byteLength(serialized, 'utf8') > maxBytes)
      throw new Error('credential_file_too_large');
    return serialized;
  };
  return {
    async read(key) {
      const values = await load(await readLocalConfigText(file, { optional: true, maxBytes }));
      if (!Object.hasOwn(values, key)) return null;
      const stored = values[key]!;
      if (typeof stored === 'string') return stored;
      return (
        await transformWindowsSecret(helper!, false, key, Buffer.from(stored.dpapi, 'base64'))
      ).toString('utf8');
    },
    async write(key, value) {
      const stored = helper
        ? {
            dpapi: (await transformWindowsSecret(helper, true, key, Buffer.from(value))).toString(
              'base64',
            ),
          }
        : value;
      await updatePrivateTextFile(
        file,
        async (current) => save({ ...(await load(current)), [key]: stored }),
        { maxBytes },
      );
    },
    async delete(key, options) {
      const reset = options?.resetInvalidFile === true;
      await updatePrivateTextFile(
        file,
        async (current) => {
          let values: Record<string, Stored>;
          try {
            values = await load(current);
          } catch (error) {
            if (!reset || !isUnreadableCredentialError(error)) throw error;
            values = {};
          }
          delete values[key];
          return save(values);
        },
        { maxBytes, resetInvalidContent: reset },
      );
    },
  };
}
