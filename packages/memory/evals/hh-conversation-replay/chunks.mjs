import { rows } from './common.mjs';
export const chunks = [];
for (const row of rows) {
  const chars = Array.from(row.text);
  for (let i = 0; i < chars.length; i += 1200) {
    const text = chars.slice(i, i + 1200).join('');
    if (text.trim())
      chunks.push({
        id: chunks.length,
        source: row.id,
        offset: i,
        time: row.available_at,
        conversation: row.conversation_id,
        role: row.role ?? 'event',
        text,
      });
  }
}
