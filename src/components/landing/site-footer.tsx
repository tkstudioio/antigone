import Link from "next/link";

import { Logo } from "@/components/logo";
import { Eyebrow } from "./section";
import { siteLinks } from "./site-links";

const groups = [
  { title: "Products", links: siteLinks.filter((link) => link.href.startsWith("/products/")) },
  {
    title: "Resources",
    links: [
      { label: "Documentation", href: "/docs" },
      { label: "API reference", href: "/docs/reference" },
      { label: "Sign in", href: "/login" },
      { label: "Create account", href: "/create" },
    ],
  },
];

/** Bottom of the public site: logo, network notice, the products and the other links. */
export function SiteFooter() {
  return (
    <footer className="border-t border-dashed">
      <div className="mx-auto flex max-w-6xl flex-col gap-10 px-4 py-12 sm:px-8 md:flex-row md:justify-between">
        <div className="space-y-2">
          <Logo className="h-7" />
          <p className="font-mono text-xs text-muted-foreground">
            Running on mutinynet (Bitcoin signet): test sats only.
          </p>
        </div>
        <div className="grid grid-cols-2 gap-8 sm:gap-16">
          {groups.map((group) => (
            <nav key={group.title} aria-label={group.title}>
              <Eyebrow>{group.title}</Eyebrow>
              <ul className="mt-3 space-y-2 text-sm">
                {group.links.map((link) => (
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
          ))}
        </div>
      </div>
    </footer>
  );
}
