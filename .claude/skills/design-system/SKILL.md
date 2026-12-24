---
name: design-system
description: How to build UI in this project with @tkstudio/design-system (the only UI kit; there is no local src/components/ui). Use it whenever you build or change UI — pages, forms, cards, dialogs, tables, buttons, badges, alerts, the app shell — or when unsure which component exists or what its props are.
---

# UI kit: `@tkstudio/design-system`

Every primitive comes from the published design system (source: sibling checkout `../tksystem`,
Storybook `pnpm -C ../tksystem dev`). **There is no `src/components/ui/`: never add a local
primitive.** If the design system lacks something, compose it from its components inside the feature
file (or `src/components/common/`) and tell the user it is missing so it can be added upstream.

```tsx
import {
  Button,
  Card,
  CardHeader,
  CardTitle,
  Field,
  FieldLabel,
  Input,
} from "@tkstudio/design-system";
```

`cn` stays `@/lib/utils`; icons are `lucide-react`.

## Before using a component

Read its source, never guess props: `../tksystem/src/components/<name>/<name>.tsx` (+
`<name>.variants.ts`), its story `../tksystem/src/stories/<Name>.stories.tsx`, and the example pages
`../tksystem/src/stories/examples/` (dashboard, landing). Overview: `../tksystem/README.md`.

## Theme

`src/app/globals.css` only imports `@tkstudio/design-system/brands/antigone.css` (tokens, light in
`:root`, dark in `.dark`) and `@tkstudio/design-system/theme.css` (Tailwind mapping, overlay
animations, `@source` for the package, `font-<family>-<weight>` utilities). Never redefine a token in
the app: change the brand file in the design system and publish.

## Components

Accordion, Alert, AlertDialog, Avatar, Badge, Breadcrumb, Button, ButtonGroup, Calendar, Card,
Checkbox, Chip, Collapsible, Combobox, DateInput, Dialog, Drawer, DropdownMenu, Field, FileDropzone,
Input, InputGroup, Label, Popover, QuantityStepper, RadioGroup, ScrollArea, SearchSelectDialog,
SegmentedControl, Select, Separator, Sheet, Sidebar, Skeleton, Spinner, Switch, Table, Tabs,
Textarea, Toast (`Toaster`, `toast`), Typography (`Typography`, `Heading`, `H1`..`H4`, `P`, `Lead`,
`Small`, `Muted`, `Eyebrow`, `Quote`, `Code`, `Amount`).

Not in the design system (0.5.0): Slider (the verdict form uses a native `input type="range"`),
Pagination (`DataPagination` in `src/components/common/`), Tooltip, Progress, a stepper, a labelled
divider.

## Rules

- `Button`: `variant` solid | outline | ghost | link, `action` primary | positive | negative |
  warning | muted, `size` sm | md | lg | icon | icon-sm | stacked, `loading` (never a hand-made spinner or a
  "Saving…" label swap), `asChild`.
- `Badge`: `variant` solid | soft | outline + `action`. Status pills in lists are `soft`.
- `Alert`: `action` + the `icon` prop.
- `AlertDialogAction` / `AlertDialogCancel` are unstyled: wrap a `Button` with `asChild`.
- `Field` wires label, description and error to the control (no `id` / `htmlFor` / `aria-describedby`
  by hand); `invalid` goes on the `Field`; `<FieldError errors={[fieldState.error]} />`.
- `InputGroup` = `InputGroupInput` + `InputGroupAddon` (leading or trailing by DOM order); a button in
  an addon is `<Button size="sm" variant="ghost" action="muted">`. `mono` on Input / Textarea /
  InputGroupInput for keys, addresses and txids.
- `Dialog` / `AlertDialog`: `dismissible` on the root, `showCloseButton` on `DialogContent`.
- `SegmentedControl` takes `SegmentedControlItem` children.
- Visual language: token classes only (no raw palette colours, no hex except a QR's black on white);
  an action colour as text is `text-<action>-text`, its tint `bg-<action>/10`; neutral hover is
  `bg-muted`; controls `rounded-md`, surfaces `rounded-lg`.

## App building blocks (`src/components/`)

- `app-shell.tsx` (`AppShell`): the signed-in shell (collapsible sidebar from `lg`, top bar + left
  sheet below, user menu). `merchant-shell.tsx` / `admin-shell.tsx` hold each area's navigation.
- `logo.tsx` (`Logo`): `variant` wordmark | lockup | stacked | mark. Letters in `currentColor`,
  medallion and "Pay" box in the primary token; never recolour it with a hex.
- `page-header.tsx` (`PageHeader`): the `h1`, description, actions and back link of every signed-in page.
- `common/`: `EmptyState`, `DataPagination`, `TableSkeleton`, `CopyButton`, `CopyText`,
  `DetailList` / `DetailRow`, `formatDateTime`.
