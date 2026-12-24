import { Suspense } from "react";
import Link from "next/link";
import { getServerSession } from "next-auth";
import { redirect } from "next/navigation";
import { connection } from "next/server";
import { ArrowLeft } from "lucide-react";

import { authOptions } from "@/lib/auth-options";

import { Button } from "@tkstudio/design-system";
import { AuthPanel } from "@/components/auth-panel";
import { Logo } from "@/components/logo";

/** Redirects signed-in users away from the auth pages. Reads cookies, so it renders inside Suspense. */
async function RedirectIfSignedIn() {
  await connection();
  const session = await getServerSession(authOptions);
  if (session) redirect(session.user.isAdmin ? "/admin/disputes" : "/dashboard");
  return null;
}

export default function AuthLayout({ children }: { children: React.ReactNode }) {
  return (
    <>
      <Suspense>
        <RedirectIfSignedIn />
      </Suspense>
      <main className="relative isolate grid min-h-screen w-full overflow-x-clip lg:grid-cols-2">
        <AuthPanel />

        {/* Form column */}
        <div className="flex flex-col px-4 py-6 sm:px-8">
          <div className="flex items-center justify-between lg:justify-end">
            <Link
              href="/"
              className="rounded-md outline-none focus-visible:ring-3 focus-visible:ring-ring/50 lg:hidden"
            >
              <Logo />
            </Link>
            <Button variant="ghost" action="muted" size="sm" asChild>
              <Link href="/" aria-label="Back to home">
                <ArrowLeft />
                <span className="hidden sm:inline">Back to home</span>
                <span className="sm:hidden">Home</span>
              </Link>
            </Button>
          </div>
          <div className="flex flex-1 items-center justify-center py-12">
            <div className="w-full max-w-md">{children}</div>
          </div>
        </div>
      </main>
    </>
  );
}
