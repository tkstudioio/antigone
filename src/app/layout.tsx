import type { Metadata } from "next";
import { Cinzel, Geist, Geist_Mono } from "next/font/google";
import "./globals.css";
import { cn } from "@/lib/utils";
import { AppProviders } from "@/providers";

// Brand typography: Geist for the UI, Geist Mono for keys/addresses, Cinzel for display
// headings. globals.css maps them onto --font-sans / --font-mono / --font-serif.
const geist = Geist({ subsets: ["latin"], variable: "--font-geist" });
const geistMono = Geist_Mono({ subsets: ["latin"], variable: "--font-geist-mono" });
const cinzel = Cinzel({ subsets: ["latin"], variable: "--font-cinzel" });

export const metadata: Metadata = {
  title: {
    default: "Antigone Pay",
    template: "%s · Antigone Pay",
  },
};

export default function RootLayout({ children }: LayoutProps<"/">) {
  return (
    <html
      lang="en"
      suppressHydrationWarning
      className={cn(
        "h-full",
        "antialiased",
        geist.variable,
        geistMono.variable,
        cinzel.variable,
        "font-sans"
      )}
    >
      <body className="min-h-screen bg-background">
        <AppProviders>{children}</AppProviders>
      </body>
    </html>
  );
}
