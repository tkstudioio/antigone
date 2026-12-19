import { Logo } from "@/components/logo";

/** The single hosted pay page: public (no session), one narrow column. */
export default function CheckoutLayout({ children }: { children: React.ReactNode }) {
  return (
    <main className="mx-auto flex min-h-dvh w-full max-w-lg flex-col gap-6 px-4 py-6 sm:py-10">
      <header className="flex items-center justify-between">
        <Logo className="h-6 w-auto" />
        <span className="font-mono text-xs tracking-widest text-muted-foreground uppercase">
          Checkout
        </span>
      </header>
      {children}
      <footer className="mt-auto pt-4 text-center text-xs text-muted-foreground">
        Powered by Antigone Pay
      </footer>
    </main>
  );
}
