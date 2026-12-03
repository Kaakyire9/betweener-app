export const SECURE_VIEW_ONCE_CAPTURE_KEY = 'betweener-secure-view-once';

export type SecureViewOnceCaptureLease = {
  release: () => Promise<void>;
};

export type SecureViewOnceCaptureApi = {
  isAvailableAsync: () => Promise<boolean>;
  preventScreenCaptureAsync: (key?: string) => Promise<void>;
  allowScreenCaptureAsync: (key?: string) => Promise<void>;
  enableAppSwitcherProtectionAsync: (blurIntensity?: number) => Promise<void>;
  disableAppSwitcherProtectionAsync: () => Promise<void>;
};

export const createSecureViewOnceCaptureManager = (
  api: SecureViewOnceCaptureApi,
  platform: string,
) => {
  let activeLeases = 0;
  let transition = Promise.resolve();
  const serialize = <T>(operation: () => Promise<T>): Promise<T> => {
    const result = transition.then(operation, operation);
    transition = result.then(() => undefined, () => undefined);
    return result;
  };

  return async (): Promise<SecureViewOnceCaptureLease> => {
    await serialize(async () => {
      if (activeLeases > 0) {
        activeLeases += 1;
        return;
      }
      if (!await api.isAvailableAsync()) {
        throw new Error('view_once_capture_protection_unavailable');
      }
      await api.preventScreenCaptureAsync(SECURE_VIEW_ONCE_CAPTURE_KEY);
      try {
        if (platform === 'ios') {
          await api.enableAppSwitcherProtectionAsync(1);
        }
        activeLeases = 1;
      } catch (error) {
        await api.allowScreenCaptureAsync(SECURE_VIEW_ONCE_CAPTURE_KEY).catch(() => undefined);
        throw error;
      }
    });

    let released = false;
    return {
      release: async () => {
        if (released) return;
        released = true;
        await serialize(async () => {
          if (activeLeases <= 0) return;
          activeLeases -= 1;
          if (activeLeases > 0) return;
          if (platform === 'ios') {
            await api.disableAppSwitcherProtectionAsync().catch(() => undefined);
          }
          await api.allowScreenCaptureAsync(SECURE_VIEW_ONCE_CAPTURE_KEY);
        });
      },
    };
  };
};
