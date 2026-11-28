// @ts-nocheck
import test from 'node:test';
import assert from 'node:assert/strict';

import { getCanonicalOutgoingReceiptStatus } from '../lib/chat/canonical-receipts.ts';
import { mergeMessageWithMonotonicReceipt } from '../lib/chat/message-state.ts';

// These represent the database rows in the local SQL compatibility fixture;
// they are not a claim about either installed store or an OTA artifact.
const message = {
  id: 'a0000000-0000-4000-8000-000000000001',
  senderId: 'owner',
  type: 'text',
  text: 'fixture',
  timestamp: new Date('2026-11-25T10:00:00Z'),
  reactions: [],
  status: 'sent',
};

test('legacy read fields alone are not promoted into a new sender canonical receipt', () => {
  const legacyRead = {
    is_read: true,
    read_at: '2026-11-25T10:01:00Z',
    delivered_at: '2026-11-25T10:01:00Z',
    recipient_delivered_at: null,
    recipient_read_at: null,
  };
  assert.equal(getCanonicalOutgoingReceiptStatus(legacyRead), 'sent');
  const merged = mergeMessageWithMonotonicReceipt(message, {
    ...message,
    status: 'read',
    readAt: new Date(legacyRead.read_at),
  }, 'owner');
  assert.equal(merged.status, 'sent');
  assert.equal(merged.readAt, undefined);
});

test('new sender needs ordered canonical evidence to show delivery or read', () => {
  const delivery = '2026-11-25T10:01:00Z';
  const read = '2026-11-25T10:02:00Z';
  assert.equal(getCanonicalOutgoingReceiptStatus({ recipient_delivered_at: delivery }), 'delivered');
  assert.equal(getCanonicalOutgoingReceiptStatus({
    recipient_delivered_at: delivery,
    recipient_read_at: read,
  }), 'read');
  assert.equal(getCanonicalOutgoingReceiptStatus({ recipient_read_at: read }), 'sent');
  assert.equal(getCanonicalOutgoingReceiptStatus({
    recipient_delivered_at: read,
    recipient_read_at: delivery,
  }), 'delivered');
});
