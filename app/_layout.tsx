import { useEffect } from "react";
import { Platform } from "react-native";
import { Stack } from "expo-router";
import * as SplashScreen from "expo-splash-screen";
import { useIsRestoring } from "@tanstack/react-query";
import { createAppQueryClient } from "@/lib/queryClient";
import { ReactQueryDevtools } from "@tanstack/react-query-devtools";
import { StatusBar } from "expo-status-bar";
import {
  useFonts,
  GeistMono_400Regular,
  GeistMono_500Medium,
  GeistMono_700Bold,
} from "@expo-google-fonts/geist-mono";

import { PersistQueryClientProvider } from "@tanstack/react-query-persist-client";

import { startOnlineStatus } from "@/lib/onlineStatus";
import { configureNotificationHandler } from "@/lib/push";
import { asyncStoragePersister } from "@/lib/queryPersister";
import { useForgetTapsWhileSignedOut } from "@/hooks/useNotificationTaps";
import { useSupabase } from "@/hooks/useSupabase";
import { useTheme } from "@/hooks/useTheme";
import { useUpdatePrompt } from "@/hooks/useUpdatePrompt";
import { SupabaseProvider } from "@/providers/supabase-provider";
import { ThemeProvider } from "@/providers/theme-provider";

SplashScreen.setOptions({
  duration: 500,
  fade: true,
});

SplashScreen.preventAutoHideAsync();

// Module scope, like the splash calls above: without a handler iOS suppresses
// foreground notifications entirely, and a push sent while the app is open
// looks like it was never delivered.
configureNotificationHandler();

// The phone's connection drives TanStack's online state, so habit changes made
// offline queue at once instead of each failing first.
startOnlineStatus();

const queryClient = createAppQueryClient();

export default function RootLayout() {
  const [fontsLoaded] = useFonts({
    GeistMono_400Regular,
    GeistMono_500Medium,
    GeistMono_700Bold,
  });

  if (!fontsLoaded) return null;

  return (
    <PersistQueryClientProvider
      client={queryClient}
      persistOptions={{ persister: asyncStoragePersister }}
      // Habit changes queued offline were saved with the cache. Restored, they
      // sit paused until told to go; this sends them (or keeps them waiting,
      // if the phone is still offline).
      onSuccess={() => queryClient.resumePausedMutations()}
    >
      <SupabaseProvider>
        <ThemeProvider>
          <RootNavigator />
        </ThemeProvider>
      </SupabaseProvider>
      {Platform.OS === "web" && <ReactQueryDevtools initialIsOpen={false} />}
    </PersistQueryClientProvider>
  );
}

function RootNavigator() {
  const { isLoaded, session } = useSupabase();
  const isRestoring = useIsRestoring();
  // `hydrated` keeps the splash up until the stored accent and appearance are
  // known, so the first painted frame is already the user's colours rather
  // than the defaults.
  const { hydrated, colors, scheme } = useTheme();
  const isAppReady = isLoaded && !isRestoring && hydrated;
  useForgetTapsWhileSignedOut();
  // Here rather than behind the session guard, so a signed-out tester still
  // gets the fix to the sign-in screen.
  useUpdatePrompt(isAppReady);
  useEffect(() => {
    if (isAppReady) {
      setTimeout(() => {
        SplashScreen.hideAsync();
      }, 50);
    }
  }, [isAppReady]);

  if (!isAppReady) {
    return null;
  }

  return (
    <>
      {/* Edge-to-edge is mandatory from SDK 55, so the status bar is always
          translucent over a transparent background; both props were removed.
          Its style is the content's colour: light text over the dark theme. */}
      <StatusBar style={scheme === "dark" ? "light" : "dark"} />
      <Stack
        screenOptions={{
          headerShown: false,
          gestureEnabled: false,
          animation: "none",
          animationDuration: 0,
          contentStyle: { backgroundColor: colors.background },
        }}
      >
        <Stack.Protected guard={!!session}>
          <Stack.Screen name="(protected)" />
        </Stack.Protected>

        <Stack.Protected guard={!session}>
          <Stack.Screen name="(public)" />
        </Stack.Protected>
      </Stack>
    </>
  );
}
