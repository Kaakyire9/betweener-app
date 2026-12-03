import { MaterialCommunityIcons } from '@expo/vector-icons';
import { useEffect } from 'react';
import { StyleSheet, View } from 'react-native';
import Animated, {
  Easing,
  ReduceMotion,
  cancelAnimation,
  useAnimatedStyle,
  useReducedMotion,
  useSharedValue,
  withRepeat,
  withTiming,
  ZoomIn,
} from 'react-native-reanimated';

export type SecureViewOnceSealState = 'idle' | 'armed' | 'opening' | 'open' | 'consumed';

type SecureViewOnceSealProps = {
  state: SecureViewOnceSealState;
  color: string;
  backgroundColor: string;
  size?: number;
  iconSize?: number;
  pulse?: boolean;
};

const ICONS: Record<SecureViewOnceSealState, keyof typeof MaterialCommunityIcons.glyphMap> = {
  idle: 'shield-lock-outline',
  armed: 'shield-lock',
  opening: 'shield-sync-outline',
  open: 'shield-check',
  consumed: 'shield-check-outline',
};

/** Decorative secure-media seal. It never owns playback or security state. */
export function SecureViewOnceSeal({
  state,
  color,
  backgroundColor,
  size = 34,
  iconSize = 17,
  pulse = false,
}: SecureViewOnceSealProps) {
  const reduceMotion = useReducedMotion();
  const progress = useSharedValue(0);
  const shouldPulse = pulse && !reduceMotion && (state === 'armed' || state === 'opening');

  useEffect(() => {
    cancelAnimation(progress);
    progress.value = 0;
    if (shouldPulse) {
      progress.value = withRepeat(
        withTiming(1, { duration: 1800, easing: Easing.inOut(Easing.quad) }),
        -1,
        true,
      );
    }
    return () => cancelAnimation(progress);
  }, [progress, shouldPulse]);

  const haloStyle = useAnimatedStyle(() => ({
    opacity: shouldPulse ? 0.16 + progress.value * 0.3 : 0,
    transform: [{ scale: 0.88 + progress.value * 0.34 }],
  }));
  const orbitStyle = useAnimatedStyle(() => ({
    opacity: shouldPulse ? 0.35 + progress.value * 0.35 : 0,
    transform: [{ rotate: `${progress.value * 180}deg` }],
  }));

  return (
    <View style={[styles.frame, { width: size, height: size }]} pointerEvents="none">
      <Animated.View
        style={[
          styles.halo,
          { width: size, height: size, borderRadius: size / 2, backgroundColor: color },
          haloStyle,
        ]}
      />
      <Animated.View
        style={[
          styles.orbit,
          {
            width: size,
            height: size,
            borderRadius: size / 2,
            borderColor: color,
            borderTopColor: 'transparent',
          },
          orbitStyle,
        ]}
      />
      <Animated.View
        entering={ZoomIn.duration(260).reduceMotion(ReduceMotion.System)}
        style={[
          styles.seal,
          {
            width: size * 0.78,
            height: size * 0.78,
            borderRadius: size,
            backgroundColor,
            borderColor: `${color}55`,
          },
        ]}
      >
        <MaterialCommunityIcons name={ICONS[state]} size={iconSize} color={color} />
      </Animated.View>
    </View>
  );
}

const styles = StyleSheet.create({
  frame: {
    alignItems: 'center',
    justifyContent: 'center',
  },
  halo: {
    position: 'absolute',
  },
  orbit: {
    position: 'absolute',
    borderWidth: 1,
  },
  seal: {
    alignItems: 'center',
    justifyContent: 'center',
    borderWidth: StyleSheet.hairlineWidth,
  },
});
