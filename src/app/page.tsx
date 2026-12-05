import { H1, P } from "@/components/ui/typography";

export default function Home() {
  return (
    <main className="mx-auto flex max-w-3xl flex-col gap-4 px-6 py-24">
      <H1>Antigone Pay</H1>
      <P>Non-custodial Bitcoin payments on Arkade.</P>
    </main>
  );
}
