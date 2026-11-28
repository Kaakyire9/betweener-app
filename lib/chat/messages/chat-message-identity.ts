import { randomUUID } from 'expo-crypto';

export const createChatClientMessageId = (kind: string) => `temp-${kind}-${randomUUID()}`;
