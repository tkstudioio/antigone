"use client";

import { useEffect } from "react";
import { useRouter } from "next/navigation";

import { Muted, Typography } from "@tkstudio/design-system";
import { KeyCoin } from "@/components/key-coin";

const HOLD_MS = 2600;
const HOLD_REDUCED_MS = 1200;

/**
 * Closing scene of the account creation: the coin is struck whole over the full screen, then the
 * dashboard opens. The account is already registered, stored and signed in when it mounts, so
 * leaving or reloading during it loses nothing. It stays up until the dashboard replaces it.
 */
export function AccountCreatedScene({ username }: { username: string }) {
  const router = useRouter();

  useEffect(() => {
    router.prefetch("/dashboard");
    const reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    const timer = setTimeout(() => router.push("/dashboard"), reduced ? HOLD_REDUCED_MS : HOLD_MS);
    return () => clearTimeout(timer);
  }, [router]);

  return (
    <div
      role="status"
      className="fixed inset-0 z-50 flex flex-col items-center justify-center gap-12 overflow-hidden bg-background px-4 duration-500 motion-safe:animate-in motion-safe:fade-in-0"
    >
      <KeyCoin stage={5} className="w-[min(24rem,70vw,50vh)]" />
      <div className="flex flex-col items-center gap-3 text-center delay-1000 duration-700 fill-mode-both motion-safe:animate-in motion-safe:fade-in-0 motion-safe:slide-in-from-bottom-4">
        <Typography as="p" variant="h2" className="text-balance">
          Your account is ready
        </Typography>
        <Muted className="max-w-full break-words">Welcome, {username}</Muted>
      </div>
    </div>
  );
}
