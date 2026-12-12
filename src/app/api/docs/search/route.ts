import { createFromSource } from "fumadocs-core/search/server";
import { source } from "@/lib/docs/source";

// GET /api/docs/search?query=… — full-text search of the integration docs (`/docs`), public and
// read-only, built from the same pages the docs render.
export const { GET } = createFromSource(source, { language: "english" });
