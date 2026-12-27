import { Logo } from "@/components/logo";

/** The single hosted pay page: public (no session), one narrow column. */
export default function CheckoutLayout({ children }: { children: React.ReactNode }) {
  return (
    <main className="mx-auto flex min-h-dvh w-full max-w-lg flex-col gap-6 px-4 py-6 sm:py-10">
      <header className="flex justify-center">
        <Logo className="h-7" />
      </header>
      {children}
    </main>
  );
}
