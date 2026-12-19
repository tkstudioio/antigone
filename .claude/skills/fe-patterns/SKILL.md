---
name: fe-patterns
description: Rigid frontend conventions for this project — page/table/hook layering, URL state with nuqs, search debounce, pagination, ts-pattern rendering, English-only UI, satoshi formatting, design-system UI kit, theme and typography. Use before building or changing any page, list/table, data hook, or UI component.
---

# Frontend patterns

Ported from Antigone's `CLAUDE.md` ("Frontend conventions"). Antigone's code is the reference
implementation: `../antigone/src/components/*-table.tsx`, `../antigone/src/hooks/`.

## Layering

- Pages = thin server components; logic lives in `src/components/<resource>-table.tsx` client components.
- Data hooks are grouped by domain in `src/hooks/<resource>.ts` (one file per domain, e.g.
  `payments.ts`, `merchant.ts`, `admin.ts`, `chat.ts` — no `use-` prefix; `use-mobile.ts` is a UI
  utility exception).
- Always go through the `backend` axios instance from `src/lib/backend/index.ts` (`baseURL: "/api"`).
  Axios wraps the response in `.data` — destructure list responses as `data.data.{data,total,pageSize}`.

## Lists and tables

- URL state via a single `useQueryStates` (nuqs) call, never separate `useQueryState` calls.
- Search debounce: `useDebounceValue` from `usehooks-ts` (NOT `useDebounceCallback` — closure
  instability bug). Compare `debouncedInput === query.search` instead of an `isMounted` ref pattern.
- `totalPages` is always `Math.ceil(total / pageSize)`.
- Render with `match()` from `ts-pattern` over the react-query result.

## Text and numbers

- **English is the only language for everything** — UI strings, code, comments, identifiers,
  documentation. Never introduce Italian (or any other language) in user-facing text or code.
- Numbers: `toLocaleString("en-US")`. Null → `"—"`.
- **Amounts are in satoshi (integer, no decimals).** Always use `formatPrice()` from
  `src/lib/utils.ts` — outputs `"1,234 sats"` via `Intl.NumberFormat("en-US")`. Never use `€` or
  float formatting.

## UI kit, theme, typography

- UI primitives: **only** `@tkstudio/design-system` (see the `design-system` skill). There is no
  `src/components/ui/`; never add a local primitive. Icons: `lucide-react`.
- Theme: `src/app/globals.css` imports the design system's `antigone` brand and shared theme; tokens
  are never redefined in the app.
- Every signed-in page starts with `PageHeader` (`src/components/page-header.tsx`) inside the
  `AppShell` column (`max-w-6xl`, `gap-6`); forms sit in a `max-w-2xl` column of `Card`s. Lists are one
  `Card` with a toolbar, the `Table`, `TableSkeleton` / `EmptyState` and `DataPagination`
  (`src/components/common/`).
- Typography (loaded with `next/font` in `src/app/layout.tsx`): Noto Sans for the UI (`font-sans`),
  Noto Sans Mono for pubkeys/addresses/txids (`font-mono`), Cinzel for display headings only (the
  design system's `h1` / `h2` variants). Never use Cinzel for numbers, amounts or body text (it has
  no true lowercase). Weights: `font-sans-medium|semibold|bold` utilities.
- Aliases: `@/components`, `@/lib`, `@/hooks`.

Forms: see the `react-hook-form` skill. Server state: see the `tanstack-query` skill.
