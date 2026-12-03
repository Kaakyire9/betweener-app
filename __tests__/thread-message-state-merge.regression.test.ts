import test from 'node:test';
import assert from 'node:assert/strict';
import { mergeIncrementalThreadMessages } from '../lib/chat/loading/thread-message-state-merge.ts';

test('replaces a temporary message while retaining cached media and voice playback', () => {
  const previous = [{ id: 'temp-video-test', clientMessageId: 'client', text: '', senderId: 'me', timestamp: new Date(1), type: 'video', reactions: [{ userId: 'peer', emoji: '❤️' }], offlineVideoUri: 'file://video', voiceMessage: { duration: 1, waveform: [], isPlaying: true } }] as any;
  const fetched = [{ id: 'ab120000-0000-4000-8000-000000000045', clientMessageId: 'client', text: '', senderId: 'me', timestamp: new Date(2), type: 'video', reactions: [], videoUrl: 'https://video', voiceMessage: { duration: 1, waveform: [], isPlaying: false } }] as any;
  const result = mergeIncrementalThreadMessages(previous, fetched);
  assert.equal(result.length, 1);
  assert.equal(result[0].id, 'ab120000-0000-4000-8000-000000000045');
  assert.equal(result[0].offlineVideoUri, 'file://video');
  assert.equal(result[0].voiceMessage?.isPlaying, true);
  assert.equal(result[0].reactions.length, 1);
});

test('appends a newly projected incoming message in chronological order', () => {
  const previous = [{
    id: 'ab120000-0000-4000-8000-000000000041',
    text: 'existing',
    senderId: 'me',
    timestamp: new Date(2),
    type: 'text',
  }] as any;
  const projected = [{
    id: 'ab120000-0000-4000-8000-000000000042',
    text: 'incoming',
    senderId: 'peer',
    timestamp: new Date(3),
    type: 'text',
  }] as any;

  const result = mergeIncrementalThreadMessages(previous, projected, 'me');

  assert.deepEqual(result.map((message) => message.id), [
    'ab120000-0000-4000-8000-000000000041',
    'ab120000-0000-4000-8000-000000000042',
  ]);
});
