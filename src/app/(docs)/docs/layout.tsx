import type { ReactNode } from "react";
import { DocsLayout } from "fumadocs-ui/layouts/docs";
import { RootProvider } from "fumadocs-ui/provider/next";
import { Logo } from "@/components/logo";
import { source } from "@/lib/docs/source";

// The public integration docs (`/docs`, Fumadocs). Not gated by `src/proxy.ts`. The app's own
// ThemeProvider (AppProviders) already handles light/dark, so Fumadocs' is turned off.
export default function DocsRootLayout({ children }: { children: ReactNode }) {
  return (
    <RootProvider theme={{ enabled: false }} search={{ options: { api: "/api/docs/search" } }}>
      <DocsLayout
        tree={source.getPageTree()}
        nav={{
          title: (
            <>
              <Logo className="h-6" />
              Docs
            </>
          ),
          url: "/docs",
        }}
        links={[{ text: "OpenAPI (JSON)", url: "/openapi.json", external: true }]}
      >
        {children}
      </DocsLayout>
    </RootProvider>
  );
}
