import { MerchantShell } from "@/components/merchant-shell";

// Pages under this group are gated by `src/proxy.ts` (session required). The shell's navigation
// reads the pathname, which on a dynamic route (`/payments/[id]`) is only known at request time:
// `AppShell` keeps that part behind its own Suspense.
export default function MerchantLayout({ children }: { children: React.ReactNode }) {
  return <MerchantShell>{children}</MerchantShell>;
}
