// Local proposal only. It is not wired to an Edge handler. The injected store
// must enforce these contracts with server-side authority:
// - reads stop at the supplied byte bound before buffering the full object;
// - reserve atomically allocates a fresh, exclusive, durable destination on
//   every call, including when its response is lost;
// - writeReserved is create-only and never replaces an existing object;
// - readReserved returns the exact object at that reservation; and
// - callers retain/reconcile uncertain reservations without reusing the path.
// The hash dependency must return the real SHA-256 of its input in lowercase.
// No operation here proves that bytes are encrypted, decryptable, or safe.

export type OpaqueMediaReservation = Readonly<{
  id: string;
  bucket: string;
  path: string;
}>;

export type OpaqueMediaCaptureDependencies = Readonly<{
  readSource: (maxBytes: number) => Promise<Uint8Array>;
  sha256: (bytes: Uint8Array) => Promise<string>;
  reserve: (input: Readonly<{ sha256: string; byteSize: number }>) => Promise<OpaqueMediaReservation>;
  writeReserved: (reservation: OpaqueMediaReservation, bytes: Uint8Array) => Promise<void>;
  readReserved: (reservation: OpaqueMediaReservation, maxBytes: number) => Promise<Uint8Array>;
}>;

const MAX_OPAQUE_IMAGE_BYTES = 15 * 1024 * 1024;

const sameBytes = (left: Uint8Array, right: Uint8Array): boolean => {
  if (left.length !== right.length) return false;
  let difference = 0;
  for (let index = 0; index < left.length; index += 1) difference |= left[index] ^ right[index];
  return difference === 0;
};

export async function captureOpaqueMedia(input: Readonly<{
  maxBytes: number;
  dependencies: OpaqueMediaCaptureDependencies;
}>): Promise<Readonly<{ reservation: OpaqueMediaReservation; sha256: string; byteSize: number }>> {
  const { maxBytes, dependencies } = input;
  if (!Number.isSafeInteger(maxBytes) || maxBytes < 1 || maxBytes > MAX_OPAQUE_IMAGE_BYTES) {
    throw new Error('opaque_capture_invalid_limit');
  }
  const source = await dependencies.readSource(maxBytes);
  if (!(source instanceof Uint8Array) || source.byteLength < 1 || source.byteLength > maxBytes) {
    throw new Error('opaque_capture_invalid_source');
  }

  // Detach from a mutable adapter-owned buffer, including Node Buffer slices.
  const captured = Uint8Array.from(source);
  try {
    const sha256 = await dependencies.sha256(Uint8Array.from(captured));
    if (typeof sha256 !== 'string' || !/^[0-9a-f]{64}$/.test(sha256)) {
      throw new Error('opaque_capture_invalid_hash');
    }
    const allocated = await dependencies.reserve({ sha256, byteSize: captured.byteLength });
    if (!allocated || typeof allocated.id !== 'string' || !allocated.id ||
      typeof allocated.bucket !== 'string' || !allocated.bucket ||
      typeof allocated.path !== 'string' || !allocated.path) {
      throw new Error('opaque_capture_invalid_reservation');
    }
    const reservation = Object.freeze({ id: allocated.id, bucket: allocated.bucket, path: allocated.path });

    // No retry or deletion is safe after an ambiguous write response. Recovery
    // and orphan reclamation require the durable reservation protocol.
    await dependencies.writeReserved(reservation, Uint8Array.from(captured));
    const stored = await dependencies.readReserved(reservation, maxBytes);
    if (!(stored instanceof Uint8Array) || stored.byteLength > maxBytes || !sameBytes(captured, stored)) {
      throw new Error('opaque_capture_verification_failed');
    }
    return { reservation, sha256, byteSize: captured.byteLength };
  } finally {
    captured.fill(0);
  }
}
