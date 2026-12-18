import Link from "next/link";

import { Logo } from "@/components/ui/logo";

const links = [
  { label: "Documentation", href: "/docs" },
  { label: "API reference", href: "/docs/api" },
  { label: "Sign in", href: "/login" },
  { label: "Create account", href: "/create" },
];

/** Bottom of the public landing page: logo, main links and the network notice. */
export function SiteFooter() {
  return (
    <footer className="border-t border-dashed">
      <div className="mx-auto flex max-w-6xl flex-col gap-6 px-4 py-10 sm:flex-row sm:items-center sm:justify-between sm:px-8">
        <div className="space-y-2">
          <Logo className="h-5 text-muted-foreground" />
          <p className="font-mono text-xs text-muted-foreground">
            Running on mutinynet (Bitcoin signet): test sats only.
          </p>
        </div>
        <nav aria-label="Footer">
          <ul className="flex flex-wrap gap-x-6 gap-y-2 text-sm">
            {links.map((link) => (
              <li key={link.href}>
                <Link
                  href={link.href}
                  className="text-muted-foreground transition-colors hover:text-foreground"
                >
                  {link.label}
                </Link>
              </li>
            ))}
          </ul>
        </nav>
      </div>
    </footer>
  );
}
