import type { Metadata } from "next";

import { ApiKeysTable } from "@/components/api-keys-table";
import { H1 } from "@/components/ui/typography";

export const metadata: Metadata = { title: "API keys" };

export default function ApiKeysPage() {
  return (
    <>
      <H1 className="text-3xl">API keys</H1>
      <ApiKeysTable />
    </>
  );
}
