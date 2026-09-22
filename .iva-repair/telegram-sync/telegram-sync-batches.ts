export type SyncMessage = { id: number; text?: unknown; [key: string]: unknown };

export function messageBatches<T extends SyncMessage>(messages: T[], cursor: number, maxBytes = 40_000): T[][] {
  const batches: T[][] = [];
  let batch: T[] = [];
  let bytes = 2;
  for (const message of [...messages].filter((item) => item.id > cursor).sort((a, b) => a.id - b.id)) {
    const size = Buffer.byteLength(JSON.stringify(message), "utf8");
    if (size + 2 > maxBytes) throw new Error(`Message ${message.id} exceeds sync batch budget; cursor preserved`);
    if (bytes + size + (batch.length ? 1 : 0) > maxBytes) {
      batches.push(batch);
      batch = [];
      bytes = 2;
    }
    bytes += size + (batch.length ? 1 : 0);
    batch.push(message);
  }
  if (batch.length) batches.push(batch);
  return batches;
}
