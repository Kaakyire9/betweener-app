import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

import {
  acknowledgeBackgroundChatDelivery,
  extractBackgroundChatDeliveryIdentity,
} from '../lib/chat/background-delivery-receipt.ts';

const owner = '10000000-0000-4000-8000-000000000001';
const peer = '10000000-0000-4000-8000-000000000002';
const messageId = '10000000-0000-4000-8000-000000000003';

test('registers the notification task before Router and enables iOS background notifications', () => {
  const entry = readFileSync('index.js', 'utf8');
  assert.ok(entry.indexOf('require("./lib/notifications/chat-delivery-background-task")') <
    entry.indexOf('require("expo-router/entry")'));
  const app = JSON.parse(readFileSync('app.json', 'utf8'));
  assert.ok(app.expo.plugins.some((plugin: unknown) => Array.isArray(plugin) &&
    plugin[0] === 'expo-notifications' && plugin[1]?.enableBackgroundRemoteNotifications === true));
});

test('extracts only exact message push identities from foreground and native task payloads', () => {
  const expected = { messageId, peerUserId: peer };
  assert.deepEqual(extractBackgroundChatDeliveryIdentity({
    notification: { request: { content: { data: { type: 'message', message_id: messageId, peer_user_id: peer } } } },
  }), expected);
  assert.deepEqual(extractBackgroundChatDeliveryIdentity({
    notification: null,
    data: { dataString: JSON.stringify({ type: 'message', message_id: messageId, peer_user_id: peer }) },
  }), expected);
  assert.equal(extractBackgroundChatDeliveryIdentity({
    data: { dataString: JSON.stringify({ type: 'message_reaction', message_id: messageId, peer_user_id: peer }) },
  }), null);
  assert.equal(extractBackgroundChatDeliveryIdentity({
    actionIdentifier: 'OPEN_CHAT',
    notification: { request: { content: { data: { type: 'message', message_id: messageId, peer_user_id: peer } } } },
  }), null);
});

const fixture = ({
  receiverId = owner,
  senderId = peer,
  deliveredAt = null as string | null,
  switchSession = false,
  rpcError = null as null | { code: string },
} = {}) => {
  const calls: { kind: string; value?: unknown }[] = [];
  let sessionRead = 0;
  const queryResult = {
    data: {
      id: messageId,
      sender_id: senderId,
      receiver_id: receiverId,
      deleted_for_all: false,
      deleted_at: null,
      recipient_delivered_at: deliveredAt,
    },
    error: null,
    status: 200,
  };
  const query: any = {
    select: () => query,
    eq: (column: string, value: string) => { calls.push({ kind: 'eq', value: [column, value] }); return query; },
    maybeSingle: async () => queryResult,
  };
  const client: any = {
    from: (table: string) => { calls.push({ kind: 'from', value: table }); return query; },
    rpc: async (name: string, args: unknown) => {
      calls.push({ kind: 'rpc', value: [name, args] });
      return rpcError ? { data: null, error: rpcError, status: 503 } : { data: 1, error: null, status: 200 };
    },
  };
  return {
    calls,
    dependencies: {
      getSession: async () => {
        sessionRead += 1;
        return { userId: owner, accessToken: switchSession && sessionRead > 1 ? 'token-b' : 'token-a' };
      },
      createClient: (accessToken: string) => {
        calls.push({ kind: 'client', value: accessToken });
        return client;
      },
    },
  };
};

test('acknowledges only the verified recipient envelope and never publishes Read', async () => {
  const current = fixture();
  assert.equal(await acknowledgeBackgroundChatDelivery({ messageId, peerUserId: peer }, current.dependencies), 'acknowledged');
  const rpc = current.calls.find((call) => call.kind === 'rpc')?.value;
  assert.deepEqual(rpc, ['rpc_ack_chat_receipts', {
    p_peer_user_id: peer,
    p_message_ids: [messageId],
    p_read: false,
  }]);

  const wrongPeer = fixture({ senderId: '10000000-0000-4000-8000-000000000004' });
  assert.equal(await acknowledgeBackgroundChatDelivery({ messageId, peerUserId: peer }, wrongPeer.dependencies), 'ignored');
  assert.equal(wrongPeer.calls.some((call) => call.kind === 'rpc'), false);
});

test('is idempotent, retires an account switch, and leaves transient failures retryable', async () => {
  const duplicate = fixture({ deliveredAt: '2026-12-03T18:00:00.000Z' });
  assert.equal(await acknowledgeBackgroundChatDelivery({ messageId, peerUserId: peer }, duplicate.dependencies), 'already_acknowledged');
  assert.equal(duplicate.calls.some((call) => call.kind === 'rpc'), false);

  const retired = fixture({ switchSession: true });
  assert.equal(await acknowledgeBackgroundChatDelivery({ messageId, peerUserId: peer }, retired.dependencies), 'ignored');
  assert.equal(retired.calls.some((call) => call.kind === 'rpc'), false);

  const transient = fixture({ rpcError: { code: '57P03' } });
  assert.equal(await acknowledgeBackgroundChatDelivery({ messageId, peerUserId: peer }, transient.dependencies), 'retry');
});

