---
name: fe-patterns
description: Rigid frontend conventions for this project — page/table/hook layering, URL state with nuqs, search debounce, pagination, ts-pattern rendering, English-only UI, satoshi formatting, shadcn theme and typography. Use before building or changing any page, list/table, data hook, or UI component.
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

Ported from Antigone (`../antigone/src/components/ui`, `../antigone/src/app/globals.css`).

- UI primitives: shadcn (`style: radix-vega`, base `neutral`, lucide icons) in `src/components/ui/`
  (see the `shadcn-ui` skill).
- Theme colors in `src/app/globals.css` come from the TKStudio Design System (Figma) primitives —
  each value is commented with the primitive it resolves to; only the existing variables are used,
  none added.
- Typography (loaded with `next/font` in `src/app/layout.tsx`): Noto Sans for the UI (`font-sans`),
  Noto Sans Mono for pubkeys/addresses/txids (`font-mono`), Cinzel for display headings only — `H1`,
  section `h2`s, hero (`font-serif`, `font-semibold`). Never use Cinzel for numbers, amounts or body
  text (it has no true lowercase).
- Aliases: `@/components`, `@/lib`, `@/hooks`, `@/components/ui`.

Forms: see the `react-hook-form` skill. Server state: see the `tanstack-query` skill.
