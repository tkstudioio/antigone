import { Suspense } from "react";

import { MerchantSidebar } from "@/components/merchant-sidebar";
import { SidebarInset, SidebarProvider, SidebarTrigger } from "@/components/ui/sidebar";

// Pages under this group are gated by `src/proxy.ts` (session required). The sidebar reads the
// pathname, which on a dynamic route (`/payments/[id]`) is only known at request time: it streams
// in behind Suspense.
export default function MerchantLayout({ children }: { children: React.ReactNode }) {
  return (
    <SidebarProvider>
      <Suspense fallback={null}>
        <MerchantSidebar />
      </Suspense>
      <SidebarInset>
        <header className="flex items-center px-4 py-3 md:hidden">
          <SidebarTrigger />
        </header>
        <div className="mx-auto w-full max-w-3xl space-y-6 px-4 py-8 md:py-12">{children}</div>
      </SidebarInset>
    </SidebarProvider>
  );
}
