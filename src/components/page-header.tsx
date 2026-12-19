import Link from "next/link";
import { ArrowLeft } from "lucide-react";
import { Button, Muted, Typography } from "@tkstudio/design-system";

type PageHeaderProps = {
  title: React.ReactNode;
  /** One line under the title: what the page is for. */
  description?: React.ReactNode;
  /** Primary actions of the page, right-aligned on desktop, full width below `sm`. */
  actions?: React.ReactNode;
  /** A detail page's way back to its list, shown above the title. */
  back?: { href: string; label: string };
};

/**
 * The heading of every signed-in page (merchant and admin): the page's only `h1`, an optional
 * description, the way back to the list on a detail page and the page's actions.
 */
export function PageHeader({ title, description, actions, back }: PageHeaderProps) {
  return (
    <header className="flex flex-col gap-3">
      {back && (
        <Button variant="link" action="muted" size="sm" className="-ml-3 self-start" asChild>
          <Link href={back.href}>
            <ArrowLeft />
            {back.label}
          </Link>
        </Button>
      )}
      <div className="flex flex-col gap-4 sm:flex-row sm:items-end sm:justify-between">
        <div className="flex min-w-0 flex-col gap-1">
          <Typography as="h1" variant="h2" className="text-balance">
            {title}
          </Typography>
          {description && <Muted className="text-pretty">{description}</Muted>}
        </div>
        {actions && (
          <div className="flex flex-wrap gap-2 [&>*]:flex-1 sm:[&>*]:flex-none">{actions}</div>
        )}
      </div>
    </header>
  );
}
