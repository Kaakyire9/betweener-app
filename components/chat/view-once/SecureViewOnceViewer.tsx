import { MaterialCommunityIcons } from '@expo/vector-icons';
import { Image as ExpoImage } from 'expo-image';
import * as Haptics from 'expo-haptics';
import { LinearGradient } from 'expo-linear-gradient';
import { useEffect, useRef } from 'react';
import { ActivityIndicator, Modal, Pressable, StyleSheet, Text, View } from 'react-native';
import Animated, { FadeIn, FadeInDown, ReduceMotion } from 'react-native-reanimated';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { ChatVideoViewer } from '@/components/chat/media/ChatVideoViewer';
import { SecureViewOnceSeal } from '@/components/chat/view-once/SecureViewOnceSeal';

type SecureViewOnceViewerProps = {
  visible: boolean;
  loading: boolean;
  mediaUri: string | null;
  isVideo: boolean;
  accentColor: string;
  onClose: () => void;
  onReact: () => void;
  onReply: () => void;
};

/** Presentation-only shell. The caller owns consume, decryption and capture protection. */
export function SecureViewOnceViewer({
  visible,
  loading,
  mediaUri,
  isVideo,
  accentColor,
  onClose,
  onReact,
  onReply,
}: SecureViewOnceViewerProps) {
  const insets = useSafeAreaInsets();
  const celebratedUri = useRef<string | null>(null);

  useEffect(() => {
    if (!visible || !mediaUri || celebratedUri.current === mediaUri) return;
    celebratedUri.current = mediaUri;
    void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success).catch(() => undefined);
  }, [mediaUri, visible]);

  useEffect(() => {
    if (!visible) celebratedUri.current = null;
  }, [visible]);

  return (
    <Modal transparent visible={visible} animationType="none" onRequestClose={onClose}>
      <LinearGradient
        colors={['#05070B', '#071A1B', '#020304']}
        locations={[0, 0.52, 1]}
        style={styles.root}
      >
        <View style={styles.ambientTop} pointerEvents="none" />
        <View style={styles.ambientBottom} pointerEvents="none" />

        <Animated.View
          entering={FadeIn.duration(220).reduceMotion(ReduceMotion.System)}
          style={[styles.header, { paddingTop: Math.max(insets.top, 14) }]}
        >
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Close view once"
            hitSlop={10}
            style={styles.roundButton}
            onPress={onClose}
          >
            <MaterialCommunityIcons name="chevron-left" size={25} color="#F8FFFD" />
          </Pressable>

          <Animated.View
            entering={FadeInDown.duration(300).reduceMotion(ReduceMotion.System)}
            style={styles.statusPill}
          >
            <SecureViewOnceSeal
              state={loading ? 'opening' : 'open'}
              color={accentColor}
              backgroundColor="#092425"
              size={32}
              iconSize={15}
              pulse={loading}
            />
            <View>
              <Text style={styles.statusTitle}>{loading ? 'Unlocking securely' : 'One private view'}</Text>
              <Text style={styles.statusMeta}>Encrypted • capture protected</Text>
            </View>
          </Animated.View>

          <View style={styles.onceBadge} accessibilityLabel="One view only">
            <Text style={styles.onceNumber}>1</Text>
          </View>
        </Animated.View>

        <View style={styles.stage} accessibilityViewIsModal>
          {loading ? (
            <Animated.View
              entering={FadeIn.duration(180).reduceMotion(ReduceMotion.System)}
              style={styles.loadingCard}
            >
              <SecureViewOnceSeal
                state="opening"
                color={accentColor}
                backgroundColor="#092425"
                size={84}
                iconSize={34}
                pulse
              />
              <ActivityIndicator size="small" color={accentColor} style={styles.spinner} />
              <Text style={styles.loadingTitle}>Preparing your private reveal</Text>
              <Text style={styles.loadingMeta}>Protection is active before the media appears.</Text>
            </Animated.View>
          ) : mediaUri ? (
            <Animated.View
              key={mediaUri}
              entering={FadeIn.duration(320).reduceMotion(ReduceMotion.System)}
              style={styles.mediaFrame}
            >
              <View style={[styles.mediaGlow, { shadowColor: accentColor }]} pointerEvents="none" />
              {isVideo ? (
                <ChatVideoViewer
                  url={mediaUri}
                  visible={visible}
                  styles={videoStyles}
                  style={styles.media}
                />
              ) : (
                <ExpoImage
                  source={{ uri: mediaUri }}
                  cachePolicy="none"
                  contentFit="contain"
                  transition={180}
                  style={styles.media}
                />
              )}
            </Animated.View>
          ) : (
            <View style={styles.loadingCard}>
              <MaterialCommunityIcons name="shield-alert-outline" size={42} color="#D9E5E2" />
              <Text style={styles.loadingTitle}>Unable to load media</Text>
            </View>
          )}
        </View>

        <Animated.View
          entering={FadeInDown.delay(100).duration(260).reduceMotion(ReduceMotion.System)}
          style={[styles.footer, { paddingBottom: Math.max(insets.bottom, 18) }]}
        >
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="React to view once media"
            disabled={loading || !mediaUri}
            style={({ pressed }) => [styles.actionButton, pressed && styles.actionButtonPressed]}
            onPress={onReact}
          >
            <MaterialCommunityIcons name="emoticon-outline" size={22} color="#F8FFFD" />
            <Text style={styles.actionLabel}>React</Text>
          </Pressable>
          <View style={styles.footerRule} />
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Reply to view once media"
            disabled={loading || !mediaUri}
            style={({ pressed }) => [styles.actionButton, pressed && styles.actionButtonPressed]}
            onPress={onReply}
          >
            <MaterialCommunityIcons name="reply-outline" size={22} color="#F8FFFD" />
            <Text style={styles.actionLabel}>Reply</Text>
          </Pressable>
        </Animated.View>
      </LinearGradient>
    </Modal>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1 },
  ambientTop: {
    position: 'absolute',
    top: -120,
    right: -90,
    width: 300,
    height: 300,
    borderRadius: 150,
    backgroundColor: 'rgba(0, 202, 190, 0.10)',
  },
  ambientBottom: {
    position: 'absolute',
    bottom: -140,
    left: -110,
    width: 340,
    height: 340,
    borderRadius: 170,
    backgroundColor: 'rgba(215, 168, 64, 0.07)',
  },
  header: {
    minHeight: 92,
    paddingHorizontal: 18,
    paddingBottom: 14,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    zIndex: 2,
  },
  roundButton: {
    width: 42,
    height: 42,
    borderRadius: 21,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: 'rgba(255,255,255,0.09)',
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: 'rgba(255,255,255,0.18)',
  },
  statusPill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 9,
    paddingVertical: 8,
    paddingHorizontal: 12,
    borderRadius: 20,
    backgroundColor: 'rgba(5,17,18,0.78)',
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: 'rgba(134,255,241,0.24)',
  },
  statusTitle: { color: '#F8FFFD', fontSize: 13, fontWeight: '700', letterSpacing: 0.15 },
  statusMeta: { color: 'rgba(226,246,241,0.64)', fontSize: 10, marginTop: 1 },
  onceBadge: {
    width: 38,
    height: 38,
    borderRadius: 19,
    alignItems: 'center',
    justifyContent: 'center',
    borderWidth: 1,
    borderColor: 'rgba(215,168,64,0.65)',
    backgroundColor: 'rgba(215,168,64,0.10)',
  },
  onceNumber: { color: '#E5C16C', fontSize: 17, fontWeight: '800' },
  stage: { flex: 1, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 12 },
  loadingCard: { alignItems: 'center', justifyContent: 'center', paddingHorizontal: 34 },
  spinner: { marginTop: 18 },
  loadingTitle: { color: '#F8FFFD', fontSize: 17, fontWeight: '700', marginTop: 17, textAlign: 'center' },
  loadingMeta: { color: 'rgba(226,246,241,0.64)', fontSize: 12, marginTop: 7, textAlign: 'center' },
  mediaFrame: {
    width: '100%',
    height: '100%',
    maxWidth: 720,
    alignItems: 'center',
    justifyContent: 'center',
  },
  mediaGlow: {
    position: 'absolute',
    width: '82%',
    height: '72%',
    borderRadius: 32,
    backgroundColor: 'rgba(15, 83, 78, 0.16)',
    shadowOpacity: 0.28,
    shadowRadius: 34,
    shadowOffset: { width: 0, height: 0 },
  },
  media: { width: '100%', height: '100%' },
  footer: {
    minHeight: 82,
    paddingTop: 12,
    paddingHorizontal: 34,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: 'rgba(2,5,6,0.62)',
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: 'rgba(255,255,255,0.12)',
  },
  footerRule: { width: StyleSheet.hairlineWidth, height: 28, backgroundColor: 'rgba(255,255,255,0.16)' },
  actionButton: { minWidth: 120, paddingVertical: 10, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 8 },
  actionButtonPressed: { opacity: 0.58 },
  actionLabel: { color: '#F8FFFD', fontSize: 13, fontWeight: '600' },
});

const videoStyles = StyleSheet.create({
  videoViewer: { width: '100%', height: '100%' },
});
