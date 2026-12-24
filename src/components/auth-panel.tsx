"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { Fingerprint, KeyRound, ShieldCheck } from "lucide-react";

import { Typography } from "@tkstudio/design-system";
import { KeyCoin } from "@/components/key-coin";
import { Logo } from "@/components/logo";
import useCreateStage, { type CreateStage } from "@/stores/create-stage";

const HEADLINE = "Get paid in Bitcoin. Keep control.";

const benefits = [
  { icon: <Fingerprint />, label: "No email, no password" },
  { icon: <KeyRound />, label: "Your keys stay with you" },
  { icon: <ShieldCheck />, label: "Nobody can freeze your funds" },
];

const STAGE_LINE: Record<CreateStage, string> = {
  1: HEADLINE,
  2: "Twelve words. One key.",
  3: "On paper, and in your hands.",
  4: "Sealed by you alone.",
  5: "The key is yours.",
};

/** Brand half of the auth pages (desktop only). On `/create` it follows the wizard. */
export function AuthPanel() {
  const creating = usePathname() === "/create";

  return (
    <aside className="relative isolate hidden flex-col justify-between gap-10 overflow-hidden border-r border-border bg-card p-12 lg:flex">
      <Link
        href="/"
        className="w-fit rounded-md outline-none focus-visible:ring-3 focus-visible:ring-ring/50"
      >
        <Logo variant="lockup" className="h-20" />
      </Link>
      {creating ? <CreateScene /> : <Benefits />}
    </aside>
  );
}

function CreateScene() {
  const stage = useCreateStage((s) => s.stage);

  return (
    <>
      <div className="flex flex-col items-center gap-10">
        <KeyCoin stage={stage} className="w-[min(26rem,38vh,100%)]" />
        <Typography
          key={stage}
          as="p"
          variant="h2"
          className="min-h-[2lh] text-center text-balance duration-700 motion-safe:animate-in motion-safe:fade-in-0 motion-safe:slide-in-from-bottom-3"
        >
          {STAGE_LINE[stage]}
        </Typography>
      </div>
      <ul className="flex flex-wrap justify-center gap-x-6 gap-y-2 text-sm text-muted-foreground">
        {benefits.map((benefit) => (
          <li
            key={benefit.label}
            className="flex items-center gap-2 [&_svg]:size-4 [&_svg]:text-primary-text"
          >
            <span aria-hidden>{benefit.icon}</span>
            {benefit.label}
          </li>
        ))}
      </ul>
    </>
  );
}

function Benefits() {
  return (
    <>
      <div
        aria-hidden
        className="pointer-events-none absolute -top-32 -left-32 -z-10 size-[32rem] rounded-full bg-glow-primary blur-3xl"
      />
      <div className="flex max-w-md flex-col gap-10">
        <Typography as="p" variant="h2" className="text-balance">
          {HEADLINE}
        </Typography>
        <ul className="flex flex-col gap-4">
          {benefits.map((benefit) => (
            <li key={benefit.label} className="flex items-center gap-4">
              <span
                aria-hidden
                className="flex size-10 shrink-0 items-center justify-center rounded-md bg-primary/10 text-primary-text [&_svg]:size-5"
              >
                {benefit.icon}
              </span>
              <p className="font-semibold text-heading">{benefit.label}</p>
            </li>
          ))}
        </ul>
      </div>
      <span aria-hidden />
    </>
  );
}
