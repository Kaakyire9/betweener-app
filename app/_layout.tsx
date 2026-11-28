import { LinearGradient } from "expo-linear-gradient";
import * as Linking from "expo-linking";
import { Slot, usePathname, useRouter, useSegments } from "expo-router";
import * as SplashScreen from "expo-splash-screen";
import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { Animated, AppState, Easing, StyleSheet, Text, View } from "react-native";
import { GestureHandlerRootView } from "react-native-gesture-handler";
import { SafeAreaView } from "react-native-safe-area-context";
import * as Notifications from "expo-notifications";
import AsyncStorage from "@react-native-async-storage/async-storage";
import { addEventListener as addNetInfoListener, fetch as fetchNetInfo } from '@react-native-community/netinfo';

import { Colors } from "@/constants/theme";
import { useColorScheme } from "@/hooks/use-color-scheme";

import { useAppFonts } from "@/constants/fonts";
import { AuthProvider, useAuth, useAuthGuard } from "@/lib/auth-context";
import { scheduleIdleTask } from "@/lib/scheduling/idle-task";
import AccountRecoveryNotice from "@/components/AccountRecoveryNotice";
import RecoveryMergeSuggestionNotice from "@/components/RecoveryMergeSuggestionNotice";
import InAppToasts from "@/components/InAppToasts";
import { ConnectProductProvider } from '@/features/connect/components/ConnectProductProvider';
import { ConnectionJournalProvider } from '@/features/connect/journal/ConnectionJournalProvider';
import IntentResponseReminder from "@/components/IntentResponseReminder";
import NetworkStatusBanner from "@/components/NetworkStatusBanner";
import AppVersionGateHost from "@/components/updates/AppVersionGateHost";
import BetweenerAlertHost from "@/components/ui/BetweenerAlertHost";
import ScreenAwakeSafetyGuard from "@/components/system/ScreenAwakeSafetyGuard";
import ChatRealtimeHydrator from "@/components/ChatRealtimeHydrator";
import {
  drainOfflineMutationQueue,
  migrateLegacyChatSendMutationsToSQLiteOutbox,
  startOfflineMutationQueueAutoDrain,
} from "@/lib/offline/mutation-queue";
import { ChatOutboxService } from "@/lib/chat/outbox/chat-outbox-service";
import { getChatGenerationAdmission, subscribeChatGenerationAdmission } from '@/lib/chat/sync/chat-generation-admission';
import { getApplicationChatSession } from "@/lib/auth/application-chat-owner";
import { emitNetworkRestored } from "@/lib/network-recovery";
import { isNetworkConnectionAvailable } from "@/lib/network-state";
import { startVibesTelemetryAutoDrain } from '@/lib/vibes/telemetry-queue';
import { captureException, initSentry, wrapWithSentry } from "@/lib/telemetry/sentry";
import { logger } from "@/lib/telemetry/logger";
import { recoverSupabaseConnectivity, SUPABASE_IS_CONFIGURED } from "@/lib/supabase";
import { initPushNotificationUX } from "@/lib/notifications/push";
import { SparkWalletProvider } from "@/lib/economy/wallet/use-spark-wallet";
import {
  buildNotificationRoute,
  clearPendingNotificationRoute,
  getNotificationResponseKey,
  getPendingNotificationRouteVersion,
  peekPendingNotificationRoute,
  persistPendingNotificationRoute,
  shouldDeferNotificationNavigation,
  subscribePendingNotificationRouteChanges,
} from "@/lib/notifications/notification-routing";
import {
  getFreshPendingIdentityLink,
  isTrustedAuthCallbackUrl,
  LAST_DEEP_LINK_URL_KEY,
  urlHasAuthPayload,
} from "@/lib/auth-callback";

// Keep native splash visible until we decide
SplashScreen.preventAutoHideAsync().catch(() => {});

// Initialize telemetry as early as possible (safe no-op if DSN isn't set).
initSentry();

function PendingNotificationRouteHydrator() {
  const { isLoading, canAccessApp } = useAuthGuard();
  const { nativeSessionOwner } = useAuth();
  const pathname = usePathname();
  const segments = useSegments();
  const router = useRouter();
  const inFlightRef = useRef(false);
  const routeRef = useRef<{ pathname: string; currentScreen: string | null }>({
    pathname: "",
    currentScreen: null,
  });
  const pendingRouteVersion = useSyncExternalStore(
    subscribePendingNotificationRouteChanges,
    getPendingNotificationRouteVersion,
    getPendingNotificationRouteVersion,
  );
  const debugNotificationHydrator = useCallback((event: string, payload?: Record<string, unknown>) => {
    if (!(typeof __DEV__ !== "undefined" && __DEV__)) return;
    console.log("[notif-hydrator]", {
      event,
      ...(payload ?? {}),
    });
  }, []);

  useEffect(() => {
    routeRef.current = {
      pathname: typeof pathname === "string" ? pathname : "",
      currentScreen: segments.length > 0 ? segments[segments.length - 1] : null,
    };
  }, [pathname, segments]);

  const hydratePendingRoute = useCallback(async (reason: string) => {
    if (isLoading || !canAccessApp || inFlightRef.current) return;

    const { pathname: currentPath, currentScreen } = routeRef.current;
    const isAuthRecoveryScreen =
      currentScreen === "gate" ||
      currentScreen === "callback" ||
      currentScreen === "verify-phone" ||
      currentScreen === "verify-email" ||
      currentScreen === "welcome";

    if (isAuthRecoveryScreen) return;

    inFlightRef.current = true;

    try {
      const target = await peekPendingNotificationRoute();
      if (!target) return;
      if (target.pathname === '/connect/voice') {
        const { connectNotificationAccountAllowed } = await import('@/features/connect/domain/notification-binding');
        if (!connectNotificationAccountAllowed(target.pathname, target.params, nativeSessionOwner.snapshot()?.userId ?? null)) {
          await clearPendingNotificationRoute(); return;
        }
        // Each notification selects a specific call even when /connect/voice is open.
        await clearPendingNotificationRoute();
        router.replace(target as any); return;
      }

      debugNotificationHydrator("target", {
        reason,
        pathname: currentPath,
        currentScreen,
        target,
      });

      const samePath = currentPath === target.pathname;
      const sameId =
        target.params?.id &&
        typeof currentPath === "string" &&
        currentPath.endsWith(`/${target.params.id}`);
      const hasTargetedPulseParams = Boolean(
        target.params?.openPulseItemId ||
        target.params?.openPulseCommentId ||
        target.params?.openPulseParentCommentId
      );

      if ((samePath || sameId) && !hasTargetedPulseParams) {
        debugNotificationHydrator("clear_already_at_target", {
          pathname: currentPath,
          target,
        });
        await clearPendingNotificationRoute();
        return;
      }

      if (typeof __DEV__ !== "undefined" && __DEV__) {
        console.log("[root] hydrating pending notification route", target);
      }
      debugNotificationHydrator("replace", {
        pathname: currentPath,
        target,
      });
      router.replace(target as any);
    } finally {
      inFlightRef.current = false;
    }
  }, [canAccessApp, debugNotificationHydrator, isLoading, nativeSessionOwner, router]);

  useEffect(() => {
    void hydratePendingRoute("pending_route_changed");
  }, [hydratePendingRoute, pendingRouteVersion]);

  useEffect(() => {
    const subscription = AppState.addEventListener("change", (state) => {
      if (state === "active") {
        setTimeout(() => {
          void hydratePendingRoute("app_active");
        }, 250);
      }
    });
    return () => {
      subscription.remove();
    };
  }, [hydratePendingRoute]);

  return null;
}

function OfflineMutationQueueHydrator() {
  useEffect(() => {
    let cancelled = false;
    let stopAutoDrain: (() => void) | null = null;

    void migrateLegacyChatSendMutationsToSQLiteOutbox()
      .catch((error) => {
        if (typeof __DEV__ !== "undefined" && __DEV__) {
          console.log("[offline-queue] legacy chat migration error", error);
        }
      })
      .finally(() => {
        if (cancelled) return;
        stopAutoDrain = startOfflineMutationQueueAutoDrain();
      });

    const subscription = AppState.addEventListener('change', (state) => {
      if (state === 'active') {
        void migrateLegacyChatSendMutationsToSQLiteOutbox().finally(() => {
          void drainOfflineMutationQueue();
        });
      }
    });

    return () => {
      cancelled = true;
      stopAutoDrain?.();
      subscription.remove();
    };
  }, []);

  return null;
}

function VibesTelemetryQueueHydrator() {
  useEffect(() => startVibesTelemetryAutoDrain(), []);
  return null;
}

function ChatOutboxHydrator() {
  const { user } = useAuth();
  const { canAccessApp, isLoading } = useAuthGuard();

  useEffect(() => {
    if (isLoading || !canAccessApp || !user?.id) return;
    const sessionOwner = getApplicationChatSession().owner;
    let stopped = false;
    let lastReachable: boolean | null = null;

    const flush = (reason: string) => {
      const session = sessionOwner.snapshot();
      if (stopped || session?.userId !== user.id) return;
      return (async () => {
        await migrateLegacyChatSendMutationsToSQLiteOutbox(user.id).catch((error) => {
          captureException(error, { where: 'ChatOutboxHydrator.migrateLegacyChatSends' });
        });
        const state = await fetchNetInfo();
        if (stopped || sessionOwner.snapshot()?.generation !== session.generation ||
          !isNetworkConnectionAvailable(state)) return;
        const result = await ChatOutboxService.flushPending(user.id);
        if (typeof __DEV__ !== "undefined" && __DEV__ && result.attemptedCount > 0) {
          console.log("[chat-outbox]", {
            reason,
            attempted: result.attemptedCount,
            sent: result.sentCount,
            failed: result.failedCount,
          });
        }
      })()
        .catch((error) => {
          if (typeof __DEV__ !== "undefined" && __DEV__) {
            console.log("[chat-outbox] flush error", error);
          }
        });
    };

    const unsubscribeGeneration = subscribeChatGenerationAdmission(() => {
      if (AppState.currentState === 'active' && getChatGenerationAdmission(user.id).permitted) {
        void flush('generation_verified');
      }
    });
    void flush("mount");
    const unsubscribeSession = sessionOwner.subscribe(() => {
      if (AppState.currentState === "active") void flush("session_available");
    });

    const netInfoSubscription = addNetInfoListener((state) => {
      const reachable = isNetworkConnectionAvailable(state);
      const previous = lastReachable;
      lastReachable = reachable;
      if (previous === false && reachable) {
        setTimeout(() => {
          void flush("network_restored");
        }, 600);
      }
    });
    fetchNetInfo().then((state) => {
      lastReachable = isNetworkConnectionAvailable(state);
    }).catch(() => undefined);

    const appStateSubscription = AppState.addEventListener("change", (state) => {
      if (state === "active") {
        setTimeout(() => {
          void flush("app_active");
        }, 400);
      }
    });

    return () => {
      stopped = true;
      unsubscribeGeneration();
      unsubscribeSession();
      netInfoSubscription();
      appStateSubscription.remove();
    };
  }, [canAccessApp, isLoading, user?.id]);

  return null;
}

function NetworkRecoveryHydrator() {
  const recoveryInFlightRef = useRef(false);
  const lastReachableRef = useRef<boolean | null>(null);

  useEffect(() => {
    const runRecovery = async (reason: string) => {
      if (recoveryInFlightRef.current) return;
      recoveryInFlightRef.current = true;
      try {
        const state = await fetchNetInfo();
        if (!isNetworkConnectionAvailable(state)) return;

        await recoverSupabaseConnectivity(reason);
        await drainOfflineMutationQueue();
        emitNetworkRestored({ reason, at: Date.now() });
      } finally {
        setTimeout(() => {
          recoveryInFlightRef.current = false;
        }, 1500);
      }
    };

    const scheduleRecovery = (reason: string, delayMs: number) => {
      setTimeout(() => {
        void runRecovery(reason);
      }, delayMs);
    };

    const handleNetInfoState = (state: {
      isConnected: boolean | null;
      isInternetReachable: boolean | null;
    }) => {
      const reachable = isNetworkConnectionAvailable(state);
      const previous = lastReachableRef.current;
      lastReachableRef.current = reachable;

      if (previous === false && reachable) {
        scheduleRecovery('netinfo_restored', 700);
      }
    };

    const netInfoSubscription = addNetInfoListener(handleNetInfoState);
    fetchNetInfo().then(handleNetInfoState).catch(() => undefined);

    const appStateSubscription = AppState.addEventListener('change', (state) => {
      if (state === 'active') {
        scheduleRecovery('app_active_probe', 500);
      }
    });

    return () => {
      netInfoSubscription();
      appStateSubscription.remove();
    };
  }, []);

  return null;
}

function RootLayout() {
  const fontsLoaded = useAppFonts();
  const router = useRouter();

  const colorScheme = useColorScheme();

  const [showSplash, setShowSplash] = useState(true);
  const [allowRender, setAllowRender] = useState(false);

  const splashOpacity = useRef(new Animated.Value(1)).current;
  const splashShift = useRef(new Animated.Value(0)).current;
  const ambienceOpacity = useRef(new Animated.Value(0)).current;

  // Logo animations
  const logoScale = useRef(new Animated.Value(0.94)).current;
  const logoFloat = useRef(new Animated.Value(0)).current;
  const frameOpacity = useRef(new Animated.Value(0)).current;

  // Text animations
  const textTranslate = useRef(new Animated.Value(56)).current;
  const textScale = useRef(new Animated.Value(0.82)).current;

  // Glow and accent effects
  const glowOpacity = useRef(new Animated.Value(0)).current;
  const glowScale = useRef(new Animated.Value(0.76)).current;
  const shimmerTranslate = useRef(new Animated.Value(-240)).current;
  const footerTranslate = useRef(new Animated.Value(34)).current;
  const footerScale = useRef(new Animated.Value(0.94)).current;
  const underlineScale = useRef(new Animated.Value(0.08)).current;
  const orbDrift = useRef(new Animated.Value(0)).current;
  const authCallbackRouteInFlightRef = useRef(false);
  const lastHandledNotificationKeyRef = useRef<string | null>(null);

  // Handle deep links
  useEffect(() => {
    // Be defensive: any uncaught exception during startup can crash a release build (TestFlight)
    // before we can render a fallback UI.
    try {
      const maybeStoreAuthCallbackUrl = async (url: string, source: "initial" | "listener") => {
        if (!urlHasAuthPayload(url) || !isTrustedAuthCallbackUrl(url)) {
          return;
        }

        const pendingIdentityLink = await getFreshPendingIdentityLink();
        if (pendingIdentityLink) {
          if (typeof __DEV__ !== "undefined" && __DEV__) {
            console.log("[root] identity link callback ignored by global auth route", {
              provider: pendingIdentityLink.provider,
              source,
            });
          }
          return;
        }

        await AsyncStorage.setItem(LAST_DEEP_LINK_URL_KEY, url);

        if (typeof __DEV__ !== "undefined" && __DEV__) {
          console.log("[root] trusted auth callback captured", { source, url });
        }

        if (!authCallbackRouteInFlightRef.current) {
          authCallbackRouteInFlightRef.current = true;
          requestAnimationFrame(() => {
            try {
              router.replace("/(auth)/callback");
            } finally {
              setTimeout(() => {
                authCallbackRouteInFlightRef.current = false;
              }, 1200);
            }
          });
        }
      };

      Linking.getInitialURL()
        .then((url) => {
          if (url) {
            void maybeStoreAuthCallbackUrl(url, "initial").catch(() => {});
          }
        })
        .catch((e) => captureException(e, { where: "Linking.getInitialURL" }));

      const subscription = Linking.addEventListener("url", ({ url }) => {
        try {
          if (url) {
            void maybeStoreAuthCallbackUrl(url, "listener").catch(() => {});
          }
        } catch (e) {
          captureException(e, { where: "Linking.urlListener" });
        }
      });

      return () => {
        try {
          subscription.remove();
        } catch (e) {
          captureException(e, { where: "Linking.subscription.remove" });
        }
      };
    } catch (e) {
      captureException(e, { where: "Linking.useEffect" });
      return;
    }
  }, [router]);

  useEffect(() => {
    try {
      // Make sure channels/categories exist before any push arrives (esp. Android channels).
      initPushNotificationUX().catch(() => {});
    } catch (e) {
      captureException(e, { where: "initPushNotificationUX" });
    }
  }, []);

  useEffect(() => {
    // Same reasoning as deep links: don't let a notification handler crash a release build.
    try {
      const handleResponse = async (
        response: Notifications.NotificationResponse,
        options?: { deferNavigation?: boolean }
      ) => {
        try {
          const responseKey = getNotificationResponseKey({
            requestIdentifier: response.notification.request.identifier,
            actionIdentifier: response.actionIdentifier,
          });
          if (lastHandledNotificationKeyRef.current === responseKey) {
            return;
          }

          const target = buildNotificationRoute({
            requestIdentifier: response.notification.request.identifier,
            actionIdentifier: response.actionIdentifier,
            date: response.notification.date,
            data: response.notification.request.content.data as Record<string, unknown> | undefined,
          });
          if (!target) {
            return;
          }
          if (target.pathname === '/connect/voice') {
            lastHandledNotificationKeyRef.current = responseKey;
            await persistPendingNotificationRoute(target);
            return;
          }

          if (
            typeof target.params?.openPulseItemId === "string" ||
            typeof target.params?.openPulseCommentId === "string" ||
            typeof target.params?.openPulseParentCommentId === "string"
          ) {
            logger.info("[notifications] pulse_discussion_target_built", {
              pathname: target.pathname,
              params: target.params,
              responseKey,
              deferNavigation: options?.deferNavigation === true,
            });
          }

          lastHandledNotificationKeyRef.current = responseKey;

          if (options?.deferNavigation) {
            await persistPendingNotificationRoute(target);
            return;
          }

          const hasTargetedPulseParams = Boolean(
            target.params?.openPulseItemId ||
            target.params?.openPulseCommentId ||
            target.params?.openPulseParentCommentId
          );
          if (hasTargetedPulseParams) {
            router.replace(target as any);
            return;
          }

          router.push(target as any);
        } catch (e) {
          captureException(e, { where: "Notifications.responseListener" });
        }
      };

      let interactionHandle: { cancel?: () => void } | null = null;
      let bootstrapTimer: ReturnType<typeof setTimeout> | null = null;

      // Handle taps that launched the app from a terminated state,
      // but only after the initial render/interaction cycle settles.
      if (allowRender) {
        interactionHandle = scheduleIdleTask(() => {
          bootstrapTimer = setTimeout(() => {
            Notifications.getLastNotificationResponseAsync()
              .then((initial) => {
                if (!initial) return;
                void handleResponse(initial, {
                  deferNavigation: shouldDeferNotificationNavigation({
                    requestIdentifier: initial.notification.request.identifier,
                    actionIdentifier: initial.actionIdentifier,
                    date: initial.notification.date,
                    data: initial.notification.request.content.data as Record<string, unknown> | undefined,
                  }),
                });
              })
              .catch((e) => captureException(e, { where: "Notifications.getLastNotificationResponseAsync" }));
          }, 350);
        });
      }

      const subscription = Notifications.addNotificationResponseReceivedListener(handleResponse);

      return () => {
        if (bootstrapTimer) clearTimeout(bootstrapTimer);
        interactionHandle?.cancel?.();
        try {
          subscription.remove();
        } catch (e) {
          captureException(e, { where: "Notifications.subscription.remove" });
        }
      };
    } catch (e) {
      captureException(e, { where: "Notifications.useEffect" });
      return;
    }
  }, [allowRender, router]);

  // Always release native splash even if fonts hang.
  useEffect(() => {
    const timer = setTimeout(() => {
      setAllowRender(true);
    }, 1200);

    if (fontsLoaded) {
      setAllowRender(true);
    }

    return () => clearTimeout(timer);
  }, [fontsLoaded]);

  useEffect(() => {
    if (!allowRender) return;
    const hideTimer = setTimeout(() => {
      SplashScreen.hideAsync().catch(() => {});
    }, 120);
    return () => clearTimeout(hideTimer);
  }, [allowRender]);

  useEffect(() => {
    if (!allowRender || !showSplash) return;

    const entrance = Animated.parallel([
      Animated.timing(ambienceOpacity, {
        toValue: 1,
        duration: 720,
        delay: 120,
        easing: Easing.out(Easing.cubic),
        useNativeDriver: true,
      }),
      Animated.timing(frameOpacity, {
        toValue: 1,
        duration: 700,
        delay: 140,
        easing: Easing.out(Easing.cubic),
        useNativeDriver: true,
      }),
      Animated.timing(glowOpacity, {
        toValue: 1,
        duration: 900,
        delay: 180,
        easing: Easing.out(Easing.cubic),
        useNativeDriver: true,
      }),
      Animated.timing(glowScale, {
        toValue: 1,
        duration: 1100,
        delay: 140,
        easing: Easing.out(Easing.exp),
        useNativeDriver: true,
      }),
      Animated.spring(logoScale, {
        toValue: 1,
        friction: 8,
        tension: 44,
        useNativeDriver: true,
      }),
      Animated.timing(textTranslate, {
        toValue: 0,
        duration: 980,
        delay: 540,
        easing: Easing.out(Easing.exp),
        useNativeDriver: true,
      }),
      Animated.spring(textScale, {
        toValue: 1,
        friction: 9,
        tension: 36,
        useNativeDriver: true,
      }),
      Animated.timing(underlineScale, {
        toValue: 1,
        duration: 760,
        delay: 1380,
        easing: Easing.out(Easing.cubic),
        useNativeDriver: true,
      }),
      Animated.timing(footerTranslate, {
        toValue: 0,
        duration: 760,
        delay: 1280,
        easing: Easing.out(Easing.exp),
        useNativeDriver: true,
      }),
      Animated.spring(footerScale, {
        toValue: 1,
        friction: 9,
        tension: 40,
        useNativeDriver: true,
      }),
    ]);

    const floatLoop = Animated.loop(
      Animated.sequence([
        Animated.parallel([
          Animated.timing(logoFloat, {
            toValue: 1,
            duration: 2200,
            easing: Easing.inOut(Easing.sin),
            useNativeDriver: true,
          }),
          Animated.timing(glowScale, {
            toValue: 1.08,
            duration: 2200,
            easing: Easing.inOut(Easing.sin),
            useNativeDriver: true,
          }),
        ]),
        Animated.parallel([
          Animated.timing(logoFloat, {
            toValue: 0,
            duration: 2200,
            easing: Easing.inOut(Easing.sin),
            useNativeDriver: true,
          }),
          Animated.timing(glowScale, {
            toValue: 1,
            duration: 2200,
            easing: Easing.inOut(Easing.sin),
            useNativeDriver: true,
          }),
        ]),
      ])
    );

    const orbLoop = Animated.loop(
      Animated.sequence([
        Animated.timing(orbDrift, {
          toValue: 1,
          duration: 3600,
          easing: Easing.inOut(Easing.sin),
          useNativeDriver: true,
        }),
        Animated.timing(orbDrift, {
          toValue: 0,
          duration: 3600,
          easing: Easing.inOut(Easing.sin),
          useNativeDriver: true,
        }),
      ])
    );

    const shimmerLoop = Animated.loop(
      Animated.timing(shimmerTranslate, {
        toValue: 240,
        duration: 1700,
        delay: 620,
        easing: Easing.inOut(Easing.quad),
        useNativeDriver: true,
      })
    );

    entrance.start();
    floatLoop.start();
    orbLoop.start();
    shimmerLoop.start();

    const exitTimer = setTimeout(() => {
      Animated.parallel([
        Animated.timing(splashOpacity, {
          toValue: 0,
          duration: 480,
          easing: Easing.inOut(Easing.cubic),
          useNativeDriver: true,
        }),
        Animated.timing(splashShift, {
          toValue: -12,
          duration: 480,
          easing: Easing.inOut(Easing.cubic),
          useNativeDriver: true,
        }),
      ]).start(({ finished }) => {
        if (finished) {
          setShowSplash(false);
        }
      });
    }, 4400);

    return () => {
      clearTimeout(exitTimer);
      entrance.stop();
      floatLoop.stop();
      orbLoop.stop();
      shimmerLoop.stop();
    };
  }, [
    ambienceOpacity,
    frameOpacity,
    allowRender,
    footerScale,
    footerTranslate,
    glowOpacity,
    glowScale,
    logoFloat,
    logoScale,
    orbDrift,
    shimmerTranslate,
    showSplash,
    splashOpacity,
    splashShift,
    textScale,
    textTranslate,
    underlineScale,
  ]);

  if (!allowRender) return null;

  const logoLift = logoFloat.interpolate({
    inputRange: [0, 1],
    outputRange: [0, -10],
  });

  const orbLift = orbDrift.interpolate({
    inputRange: [0, 1],
    outputRange: [0, -18],
  });

  const orbDrop = orbDrift.interpolate({
    inputRange: [0, 1],
    outputRange: [0, 16],
  });

  return (
    <GestureHandlerRootView style={{ flex: 1 }}>
      <AuthProvider>
        <ConnectionJournalProvider>
        <ConnectProductProvider>
        <SparkWalletProvider>
          <View style={{ flex: 1, backgroundColor: Colors[colorScheme].background }}>
          <OfflineMutationQueueHydrator />
          <VibesTelemetryQueueHydrator />
          <ChatOutboxHydrator />
          <NetworkRecoveryHydrator />
          <ScreenAwakeSafetyGuard />
          <ChatRealtimeHydrator />
          <PendingNotificationRouteHydrator />
          <Slot />
          <BetweenerAlertHost />
          <InAppToasts />
          <IntentResponseReminder />
          <NetworkStatusBanner />
          <AccountRecoveryNotice />
          <RecoveryMergeSuggestionNotice />
          <AppVersionGateHost />

          {!SUPABASE_IS_CONFIGURED && (
            <View style={styles.envBanner} pointerEvents="none">
              <Text style={styles.envBannerText}>
                Backend configuration missing (Supabase). Reinstall this build or contact support.
              </Text>
            </View>
          )}

          {showSplash && (
            <View style={styles.splashOverlay}>
              <Animated.View
                style={[
                  styles.splashScene,
                  {
                    opacity: splashOpacity,
                    transform: [{ translateY: splashShift }],
                  },
                ]}
              >
                <LinearGradient
                  colors={["#03060F", "#09111F", "#101A2E", "#05070D"]}
                  start={{ x: 0.08, y: 0 }}
                  end={{ x: 0.92, y: 1 }}
                  style={StyleSheet.absoluteFill}
                />
                <Animated.View
                  pointerEvents="none"
                  style={[
                    styles.orbPrimary,
                    {
                      opacity: ambienceOpacity,
                      transform: [{ translateY: orbLift }],
                    },
                  ]}
                >
                  <LinearGradient
                    colors={["rgba(46,196,182,0.34)", "rgba(46,196,182,0)"]}
                    start={{ x: 0.3, y: 0.2 }}
                    end={{ x: 0.8, y: 0.95 }}
                    style={StyleSheet.absoluteFill}
                  />
                </Animated.View>
                <Animated.View
                  pointerEvents="none"
                  style={[
                    styles.orbSecondary,
                    {
                      opacity: ambienceOpacity,
                      transform: [{ translateY: orbDrop }],
                    },
                  ]}
                >
                  <LinearGradient
                    colors={["rgba(124,58,237,0.24)", "rgba(251,191,36,0)"]}
                    start={{ x: 0.15, y: 0.15 }}
                    end={{ x: 0.9, y: 0.85 }}
                    style={StyleSheet.absoluteFill}
                  />
                </Animated.View>
                <View style={styles.vignette} pointerEvents="none" />

                <SafeAreaView style={styles.splashShell}>
                  <View style={styles.heroSpacer} />

                  <View style={styles.center}>
                    <Animated.View
                      pointerEvents="none"
                      style={[
                        styles.glow,
                        {
                          opacity: glowOpacity,
                          transform: [{ scale: glowScale }],
                        },
                      ]}
                    >
                      <LinearGradient
                        colors={[
                          "rgba(46,196,182,0.34)",
                          "rgba(124,58,237,0.26)",
                          "rgba(251,191,36,0.08)",
                          "rgba(0,0,0,0)",
                        ]}
                        start={{ x: 0.18, y: 0.16 }}
                        end={{ x: 0.86, y: 0.9 }}
                        style={StyleSheet.absoluteFill}
                      />
                    </Animated.View>

                    <View style={styles.logoStage}>
                      <Animated.View
                        pointerEvents="none"
                        style={[
                          styles.logoFrame,
                          {
                            opacity: frameOpacity,
                            transform: [{ scale: logoScale }, { translateY: logoLift }],
                          },
                        ]}
                      >
                        <LinearGradient
                          colors={["rgba(255,255,255,0.14)", "rgba(255,255,255,0.05)"]}
                          start={{ x: 0.15, y: 0 }}
                          end={{ x: 0.85, y: 1 }}
                          style={StyleSheet.absoluteFill}
                        />
                      </Animated.View>
                      <Animated.Image
                        source={require("../assets/images/foreground-icon.png")}
                        resizeMode="contain"
                        style={[
                          styles.logo,
                          {
                            transform: [{ translateY: logoLift }],
                          },
                        ]}
                      />
                      <Animated.View
                        pointerEvents="none"
                        style={[
                          styles.shimmer,
                          {
                            opacity: frameOpacity,
                            transform: [{ translateX: shimmerTranslate }, { rotate: "18deg" }],
                          },
                        ]}
                      >
                        <LinearGradient
                          colors={["rgba(255,255,255,0)", "rgba(255,255,255,0.28)", "rgba(255,255,255,0)"]}
                          start={{ x: 0, y: 0.5 }}
                          end={{ x: 1, y: 0.5 }}
                          style={StyleSheet.absoluteFill}
                        />
                      </Animated.View>
                    </View>

                    <Animated.View
                      style={[
                        styles.brandLockup,
                        {
                          transform: [{ translateY: textTranslate }, { scale: textScale }],
                        },
                      ]}
                    >
                      <Text style={styles.nameShadow}>Betweener</Text>
                      <Text style={styles.name}>Betweener</Text>
                      <View style={styles.underlineWrap}>
                        <Animated.View
                          style={[
                            styles.underline,
                            {
                              transform: [{ scaleX: underlineScale }],
                            },
                          ]}
                        />
                      </View>
                    </Animated.View>
                  </View>

                  <Animated.View
                    style={[
                      styles.footer,
                      {
                        transform: [{ translateY: footerTranslate }, { scale: footerScale }],
                      },
                    ]}
                  >
                    <View style={styles.footerBadge}>
                      <View style={styles.footerDot} />
                      <Text style={styles.footerText}>2026 Nyansapa Ltd</Text>
                    </View>
                  </Animated.View>
                </SafeAreaView>
              </Animated.View>
            </View>
          )}
          </View>
        </SparkWalletProvider>
        </ConnectProductProvider>
        </ConnectionJournalProvider>
      </AuthProvider>
    </GestureHandlerRootView>
  );
}

const styles = StyleSheet.create({
  splashOverlay: {
    ...StyleSheet.absoluteFill,
    zIndex: 9999,
  },

  splashScene: {
    flex: 1,
  },

  splashShell: {
    flex: 1,
    paddingHorizontal: 28,
    paddingTop: 18,
    paddingBottom: 26,
  },

  heroSpacer: {
    height: 24,
  },

  center: {
    flex: 1,
    alignItems: "center",
    justifyContent: "center",
    paddingBottom: 8,
  },

  glow: {
    position: "absolute",
    width: 360,
    height: 360,
    borderRadius: 360,
    overflow: "hidden",
  },

  vignette: {
    ...StyleSheet.absoluteFill,
    backgroundColor: "rgba(0,0,0,0.22)",
  },

  orbPrimary: {
    position: "absolute",
    top: -80,
    left: -56,
    width: 280,
    height: 280,
    borderRadius: 280,
    overflow: "hidden",
  },

  orbSecondary: {
    position: "absolute",
    right: -42,
    bottom: 180,
    width: 260,
    height: 260,
    borderRadius: 260,
    overflow: "hidden",
  },

  logoStage: {
    width: 208,
    height: 188,
    alignItems: "center",
    justifyContent: "center",
  },

  logoFrame: {
    position: "absolute",
    width: 198,
    height: 198,
    borderRadius: 34,
    alignItems: "center",
    justifyContent: "center",
    overflow: "hidden",
    borderWidth: 1,
    borderColor: "rgba(255,255,255,0.12)",
    backgroundColor: "rgba(11,18,33,0.52)",
    shadowColor: "#2EC4B6",
    shadowOpacity: 0.18,
    shadowRadius: 22,
    shadowOffset: { width: 0, height: 14 },
    elevation: 10,
  },

  shimmer: {
    position: "absolute",
    top: 4,
    bottom: 4,
    width: 110,
  },

  logo: {
    width: 184,
    height: 184,
  },

  brandLockup: {
    marginTop: 4,
    alignItems: "center",
    minWidth: 280,
  },

  nameShadow: {
    position: "absolute",
    top: 5,
    color: "rgba(17,197,198,0.26)",
    fontSize: 48,
    fontFamily: "PlayfairDisplay_700Bold",
    letterSpacing: 0.2,
    lineHeight: 56,
  },

  name: {
    color: "#F7F5EF",
    fontSize: 48,
    fontFamily: "PlayfairDisplay_700Bold",
    letterSpacing: 0.2,
    lineHeight: 56,
    textAlign: "center",
    textShadowColor: "rgba(0,0,0,0.34)",
    textShadowOffset: { width: 0, height: 10 },
    textShadowRadius: 22,
  },

  underlineWrap: {
    marginTop: 8,
    width: 136,
    alignItems: "center",
  },

  underline: {
    width: "100%",
    height: 3,
    borderRadius: 999,
    backgroundColor: "#E7C78D",
  },

  footer: {
    alignItems: "center",
    justifyContent: "flex-end",
    paddingBottom: 42,
  },

  footerBadge: {
    flexDirection: "row",
    alignItems: "center",
    paddingHorizontal: 16,
    paddingVertical: 8,
    borderRadius: 999,
    borderWidth: 1,
    borderColor: "rgba(255,255,255,0.16)",
    backgroundColor: "rgba(12,20,34,0.46)",
  },

  footerDot: {
    width: 6,
    height: 6,
    borderRadius: 999,
    backgroundColor: "rgba(231,199,141,0.82)",
    marginRight: 8,
  },

  footerText: {
    color: "rgba(244,239,230,0.9)",
    fontSize: 12,
    fontFamily: "Manrope_600SemiBold",
    letterSpacing: 0.9,
  },

  envBanner: {
    position: "absolute",
    left: 12,
    right: 12,
    bottom: 12,
    paddingVertical: 10,
    paddingHorizontal: 12,
    borderRadius: 12,
    backgroundColor: "rgba(220,38,38,0.92)",
  },

  envBannerText: {
    color: "white",
    fontSize: 12,
    fontWeight: "700",
    textAlign: "center",
  },

});

export default wrapWithSentry(RootLayout);
