import { Eyebrow } from "./section";

type Step = { title: string; description: string };

/** Things done in order, one per row. */
export function NumberedSteps({ steps }: { steps: Step[] }) {
  return (
    <ol className="border-t border-dashed">
      {steps.map((step, index) => (
        <li
          key={step.title}
          className="grid grid-cols-[2.5rem_1fr] gap-x-2 border-b border-dashed py-6"
        >
          <Eyebrow aria-hidden className="pt-1.5 text-primary-text">
            {index + 1}
          </Eyebrow>
          <div>
            <h3 className="text-xl font-semibold">{step.title}</h3>
            <p className="mt-1 text-pretty text-muted-foreground">{step.description}</p>
          </div>
        </li>
      ))}
    </ol>
  );
}
