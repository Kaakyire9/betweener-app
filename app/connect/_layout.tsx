import { Redirect, Stack } from 'expo-router';
import { useConnectProduct } from '@/features/connect/components/ConnectProductProvider';

export default function ConnectLayout() {
  const { ui } = useConnectProduct();
  if (!ui) return <Redirect href="/(tabs)/chat" />;

  return <Stack screenOptions={{ headerShown: false, gestureEnabled: false }} />;
}
