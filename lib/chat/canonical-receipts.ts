export type CanonicalReceiptColumns = {
  recipient_delivered_at?: string | null;
  recipient_read_at?: string | null;
};

export type CanonicalReceipt = { deliveredAt?: string; readAt?: string };

export const CANONICAL_RECEIPT_SELECT = 'recipient_delivered_at,recipient_read_at';

const validTimestamp = (value: unknown): string | undefined =>
  typeof value === 'string' && Number.isFinite(Date.parse(value)) ? value : undefined;

export const normalizeCanonicalReceipt = (receipt?: CanonicalReceipt | null): CanonicalReceipt | undefined => {
  const deliveredAt = validTimestamp(receipt?.deliveredAt);
  if (!deliveredAt) return undefined;
  const readAt = validTimestamp(receipt?.readAt);
  return readAt && Date.parse(readAt) >= Date.parse(deliveredAt)
    ? { deliveredAt, readAt }
    : { deliveredAt };
};

export const getCanonicalReceipt = (row: CanonicalReceiptColumns): CanonicalReceipt | undefined =>
  normalizeCanonicalReceipt({ deliveredAt: row.recipient_delivered_at ?? undefined, readAt: row.recipient_read_at ?? undefined });

export const getCanonicalReceiptStatus = (receipt?: CanonicalReceipt): 'sent' | 'delivered' | 'read' =>
  receipt?.readAt ? 'read' : receipt?.deliveredAt ? 'delivered' : 'sent';

export const getCanonicalOutgoingReceiptStatus = (row: CanonicalReceiptColumns) =>
  getCanonicalReceiptStatus(getCanonicalReceipt(row));

export const mergeCanonicalReceipts = (previous?: CanonicalReceipt, next?: CanonicalReceipt) => {
  const current = normalizeCanonicalReceipt(previous);
  const incoming = normalizeCanonicalReceipt(next);
  return normalizeCanonicalReceipt({
    deliveredAt: current?.deliveredAt ?? incoming?.deliveredAt,
    readAt: current?.readAt ?? incoming?.readAt,
  });
};

export const isCanonicalReceiptColumnsUnavailable = (error: { code?: string; message?: string } | null) =>
  (error?.code === '42703' || error?.code === 'PGRST204')
  && /\brecipient_(delivered|read)_at\b/i.test(error?.message ?? '');
