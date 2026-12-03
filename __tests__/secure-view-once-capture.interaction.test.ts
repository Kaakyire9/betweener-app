import { describe, expect, it, jest } from '@jest/globals';

import { createSecureViewOnceCaptureManager } from '@/lib/chat/view-once/secure-view-once-capture-manager';

const createApi = (available = true) => ({
  isAvailableAsync: jest.fn(async () => available),
  preventScreenCaptureAsync: jest.fn(async () => undefined),
  allowScreenCaptureAsync: jest.fn(async () => undefined),
  enableAppSwitcherProtectionAsync: jest.fn(async (_blurIntensity?: number) => undefined),
  disableAppSwitcherProtectionAsync: jest.fn(async () => undefined),
});

describe('secure view-once capture manager', () => {
  it('fails closed before media is claimed when capture protection is unavailable', async () => {
    const api = createApi(false);
    const acquire = createSecureViewOnceCaptureManager(api, 'android');

    await expect(acquire()).rejects.toThrow('view_once_capture_protection_unavailable');
    expect(api.preventScreenCaptureAsync).not.toHaveBeenCalled();
  });

  it('holds capture protection until every overlapping lease is released', async () => {
    const api = createApi();
    const acquire = createSecureViewOnceCaptureManager(api, 'android');
    const first = await acquire();
    const second = await acquire();

    expect(api.preventScreenCaptureAsync).toHaveBeenCalledTimes(1);
    await first.release();
    expect(api.allowScreenCaptureAsync).not.toHaveBeenCalled();
    await second.release();
    await second.release();
    expect(api.allowScreenCaptureAsync).toHaveBeenCalledTimes(1);
  });

  it('protects and clears iOS app-switcher snapshots with the capture lease', async () => {
    const api = createApi();
    const acquire = createSecureViewOnceCaptureManager(api, 'ios');
    const lease = await acquire();

    expect(api.enableAppSwitcherProtectionAsync).toHaveBeenCalledWith(1);
    await lease.release();
    expect(api.disableAppSwitcherProtectionAsync).toHaveBeenCalledTimes(1);
  });
});
