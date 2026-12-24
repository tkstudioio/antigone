import { Button } from "@tkstudio/design-system";
import { cn } from "@/lib/utils";

/**
 * The footer row of a paginated card: "Page x of y" (with the total when given), and Previous / Next.
 * The design system has no Pagination, so this is composed from buttons.
 */
export function DataPagination({
  page,
  totalPages,
  total,
  noun,
  hideOnSinglePage = false,
  onPageChange,
  className,
}: {
  page: number;
  totalPages: number;
  total?: number;
  /** Singular and plural of what is listed, e.g. ["payment", "payments"]. Needs `total`. */
  noun?: [string, string];
  /** Render nothing when there is a single page. */
  hideOnSinglePage?: boolean;
  onPageChange: (page: number) => void;
  /** E.g. another horizontal padding, to line up with the card's own. */
  className?: string;
}) {
  if (hideOnSinglePage && totalPages <= 1) return null;
  return (
    <nav
      aria-label="Pagination"
      className={cn(
        "flex flex-wrap items-center justify-between gap-3 border-t border-border px-4 py-3",
        className
      )}
    >
      <p className="text-sm text-muted-foreground tabular-nums">
        Page {page} of {Math.max(1, totalPages)}
        {total !== undefined && (
          <>
            {" "}
            · {total.toLocaleString("en-US")}
            {noun ? ` ${total === 1 ? noun[0] : noun[1]}` : ""}
          </>
        )}
      </p>
      <div className="flex gap-2">
        <Button
          variant="outline"
          action="muted"
          size="sm"
          disabled={page <= 1}
          onClick={() => onPageChange(page - 1)}
        >
          Previous
        </Button>
        <Button
          variant="outline"
          action="muted"
          size="sm"
          disabled={page >= totalPages}
          onClick={() => onPageChange(page + 1)}
        >
          Next
        </Button>
      </div>
    </nav>
  );
}
