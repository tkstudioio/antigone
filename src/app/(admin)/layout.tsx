import { getServerSession } from "next-auth";
import { notFound } from "next/navigation";

import { authOptions } from "@/lib/auth-options";

// `src/proxy.ts` already redirects non-admins to /login; this is the second, server-side gate so the
// area never renders for anyone but the admin session.
export default async function AdminLayout({ children }: { children: React.ReactNode }) {
  const session = await getServerSession(authOptions);
  if (session?.user.isAdmin !== true) notFound();

  return <div className="mx-auto w-full max-w-3xl space-y-6 px-4 py-8 md:py-12">{children}</div>;
}
