"use client";

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { NuqsAdapter } from "nuqs/adapters/next/app";
import { ThemeProvider } from "next-themes";
import { SessionProvider } from "next-auth/react";
import { WalletRuntime } from "@/components/wallet-runtime";
import { UnlockDialog } from "@/components/unlock-dialog";
import { Toaster } from "@tkstudio/design-system";

import { ReactNode, useState } from "react";

export function AppProviders({ children }: { children: ReactNode }) {
  // A single instance for the app lifetime: recreating it on every render would reset the cache.
  const [queryClient] = useState(() => new QueryClient());

  return (
    <ThemeProvider attribute="class" defaultTheme="dark" enableSystem disableTransitionOnChange>
      <QueryClientProvider client={queryClient}>
        <SessionProvider>
          <NuqsAdapter>
            {children}
            <UnlockDialog />
            <WalletRuntime />
            <Toaster />
          </NuqsAdapter>
        </SessionProvider>
      </QueryClientProvider>
    </ThemeProvider>
  );
}
