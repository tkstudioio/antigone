import { Logo } from "@/components/ui/logo";

/** Hosted checkout and receipt pages: public (no session), one narrow column. */
export default function CheckoutLayout({ children }: { children: React.ReactNode }) {
  return (
    <main className="mx-auto flex min-h-screen w-full max-w-lg flex-col gap-8 px-4 py-8">
      <header className="flex items-center justify-between">
        <Logo className="h-6 w-auto" />
        <span className="font-mono text-xs tracking-widest text-muted-foreground uppercase">
          Checkout
        </span>
      </header>
      {children}
      <footer className="mt-auto text-center text-xs text-muted-foreground">
        Non-custodial: the payment sits in an Arkade contract this page verified in your browser.
      </footer>
    </main>
  );
}
