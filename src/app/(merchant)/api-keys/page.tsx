import type { Metadata } from "next";

import { ApiKeysTable } from "@/components/api-keys-table";
import { CreateApiKeyDialog } from "@/components/create-api-key-dialog";
import { PageHeader } from "@/components/page-header";

export const metadata: Metadata = { title: "API keys" };

export default function ApiKeysPage() {
  return (
    <>
      <PageHeader
        title="API keys"
        description="Let your server create payments and read their status. Keys are shown once; only a hash is stored."
        actions={<CreateApiKeyDialog />}
      />
      <ApiKeysTable />
    </>
  );
}
