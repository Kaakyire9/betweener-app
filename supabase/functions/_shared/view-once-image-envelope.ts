// These checks validate the declared wire format only. They do not prove that
// the object bytes are ciphertext, that keys belong to either participant, or
// that the content is safe or decryptable.
const IMAGE_MIMES = new Set(['image/jpeg', 'image/png', 'image/webp', 'image/gif']);

const isCanonicalBase64OfLength = (value: unknown, byteLength: number): boolean => {
  if (typeof value !== 'string' || value.length !== 4 * Math.ceil(byteLength / 3) ||
      !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(value)) {
    return false;
  }
  try {
    const decoded = atob(value);
    return decoded.length === byteLength && btoa(decoded) === value;
  } catch {
    return false;
  }
};

export const isViewOnceImageEnvelope = (input: unknown): boolean => {
  if (input === null || typeof input !== 'object' || Array.isArray(input)) return false;
  const envelope = input as Record<string, unknown>;
  return envelope.isViewOnce === true && envelope.attachmentType === 'image' &&
    typeof envelope.mimeType === 'string' && IMAGE_MIMES.has(envelope.mimeType) &&
    envelope.encryptedMediaAlg === 'nacl-secretbox' &&
    isCanonicalBase64OfLength(envelope.encryptedKeySender, 48) &&
    isCanonicalBase64OfLength(envelope.encryptedKeyReceiver, 48) &&
    isCanonicalBase64OfLength(envelope.encryptedKeyNonce, 24) &&
    isCanonicalBase64OfLength(envelope.encryptedMediaNonce, 24) &&
    isCanonicalBase64OfLength(envelope.senderPublicKey, 32);
};
