import { File, Paths } from 'expo-file-system';

export interface ChatImageSource {
  readonly uri: string;
  readonly label: string;
  readonly sourceKey: string;
  readonly attachmentId?: string;
  readonly thumbnailUri?: string;
}

// Only use the bytes already delivered by the connected Runtime. Never resolve a
// Markdown URL, artifact path or image label against the device's filesystem.
export function imageBytes({ uri, label }: ChatImageSource) {
  const match = /^data:image\/(jpeg|png|webp|gif);base64,/i.exec(uri);
  if (!match || match[0].length === uri.length) throw new Error('Invalid chat image');
  const format = match[1]!.toLowerCase();
  const ext = format === 'jpeg' ? 'jpg' : format;
  const name = label
    .replace(/\.(jpe?g|png|webp|gif)$/i, '')
    .replace(/[^a-zA-Z0-9_\u3400-\u9fff-]+/g, ' ')
    .trim()
    .slice(0, 60);
  return { base64: uri.slice(match[0].length), filename: `${name || 'image'}.${ext}` };
}

export async function withImageFile<T>(
  image: ChatImageSource,
  useFile: (file: File, name: string) => Promise<T>,
): Promise<T> {
  const { base64, filename } = imageBytes(image);
  const file = new File(
    Paths.cache,
    `chat-${Date.now()}-${Math.random().toString(36).slice(2)}-${filename}`,
  );
  try {
    file.write(base64, { encoding: 'base64' });
    return await useFile(file, filename);
  } finally {
    if (file.exists) file.delete();
  }
}
