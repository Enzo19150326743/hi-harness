// Keep the UTF-16 limit. In Unicode mode a full pair is a single code point,
// so this removes only orphaned halves, including ones in older saved previews.
export function notificationText(text: string, limit?: number): string {
  return text.slice(0, limit).replace(/\p{Surrogate}/gu, '');
}
