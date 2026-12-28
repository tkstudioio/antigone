export interface SiteLink {
  label: string;
  href: string;
}

/** The main navigation of the public site: one page per product, then the docs. */
export const siteLinks: SiteLink[] = [
  { label: "Dashboard", href: "/products/dashboard" },
  { label: "API", href: "/products/api" },
  { label: "Mobile app", href: "/products/app" },
  { label: "Docs", href: "/docs" },
];
