// Historical evidence must remain searchable without competing for automatic context.
export function originalDocument(chunk) {
  const memoryId = 'raw-' + chunk.id;
  return {
    memoryId,
    operationId: memoryId,
    expectedRevision: null,
    content: '[' + chunk.time + ' ' + chunk.source + ' ' + chunk.role + ']\n' + chunk.text,
    format: 'text',
    source: {
      kind: 'original',
      id: chunk.role === 'event' ? 'event:' + chunk.source : chunk.source,
      occurredAt: chunk.time,
      ...(chunk.conversation ? { conversationId: chunk.conversation } : {}),
    },
    buildGraph: false,
  };
}

export function generatedDocument(record) {
  const memoryId = 'gen-' + record.memory_path.split('/').pop().split('.')[0];
  return {
    memoryId,
    operationId: memoryId,
    expectedRevision: null,
    // Retain evidence locators, without copying verbatim quotes into the auto-ranked text.
    content: [
      record.memory_path + ' ' + record.title,
      record.content,
      ...new Set(record.evidence.map(({ sourceId }) => sourceId)),
    ].join('\n'),
    format: 'text',
    source: { kind: 'document', id: memoryId },
  };
}
