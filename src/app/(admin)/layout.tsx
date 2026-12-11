import { Suspense } from "react";
import { getServerSession } from "next-auth";
import { notFound } from "next/navigation";

import { AdminSidebar } from "@/components/admin-sidebar";
import { Skeleton } from "@/components/ui/skeleton";
import { SidebarInset, SidebarProvider, SidebarTrigger } from "@/components/ui/sidebar";
import { authOptions } from "@/lib/auth-options";

/**
 * The server-side admin gate. It reads the session (cookies), which is request-time data: under
 * `cacheComponents` it must render inside `<Suspense>`, so the static shell holds only the
 * fallback. The whole admin shell (sidebar and pages) renders inside this component, after the check.
 */
async function AdminGate({ children }: { children: React.ReactNode }) {
  const session = await getServerSession(authOptions);
  if (session?.user.isAdmin !== true) notFound();
  return <>{children}</>;
}

// `src/proxy.ts` already redirects non-admins to /login; this is the second, server-side gate so the
// area never renders for anyone but the admin session.
export default function AdminLayout({ children }: { children: React.ReactNode }) {
  return (
    <Suspense fallback={<Skeleton className="h-screen w-full" />}>
      <AdminGate>
        <SidebarProvider>
          <Suspense fallback={null}>
            <AdminSidebar />
          </Suspense>
          <SidebarInset>
            <header className="flex items-center px-4 py-3 md:hidden">
              <SidebarTrigger />
            </header>
            <div className="mx-auto w-full max-w-3xl space-y-6 px-4 py-8 md:py-12">{children}</div>
          </SidebarInset>
        </SidebarProvider>
      </AdminGate>
    </Suspense>
  );
}
