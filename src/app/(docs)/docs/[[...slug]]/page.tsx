import { Suspense } from "react";
import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { createRelativeLink } from "fumadocs-ui/mdx";
import { DocsBody, DocsDescription, DocsPage, DocsTitle } from "fumadocs-ui/page";
import { getMDXComponents } from "@/components/docs/mdx";
import { OpenAPIPage } from "@/components/docs/openapi-page";
import { Skeleton } from "@/components/ui/skeleton";
import { source } from "@/lib/docs/source";

type Props = { params: Promise<{ slug?: string[] }> };

// Thin: the params promise is read inside `DocsContent`, behind Suspense, so the route keeps one
// shared App Shell (instant navigations). Every page is prerendered from `generateStaticParams`.
export default function Page({ params }: Props) {
  return (
    <Suspense fallback={<Skeleton className="m-8 h-96" />}>
      <DocsContent params={params} />
    </Suspense>
  );
}

async function DocsContent({ params }: Props) {
  const { slug } = await params;
  const page = source.getPage(slug);
  if (!page) notFound();

  // A page of the generated API reference (public/openapi.json).
  if ("getOpenAPIPageProps" in page.data) {
    return (
      <DocsPage full={page.data.full} toc={page.data.toc}>
        <DocsTitle>{page.data.title}</DocsTitle>
        {/* The operation's description is rendered by OpenAPIPage itself (as Markdown). */}
        <DocsBody>
          <OpenAPIPage {...page.data.getOpenAPIPageProps()} />
        </DocsBody>
      </DocsPage>
    );
  }

  // A guide of content/docs.
  const { body: MDX, toc } = await page.data.load();
  return (
    <DocsPage toc={toc}>
      <DocsTitle>{page.data.title}</DocsTitle>
      <DocsDescription>{page.data.description}</DocsDescription>
      <DocsBody>
        <MDX components={getMDXComponents({ a: createRelativeLink(source, page) })} />
      </DocsBody>
    </DocsPage>
  );
}

export function generateStaticParams() {
  return source.generateParams();
}

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const { slug } = await params;
  const page = source.getPage(slug);
  if (!page) notFound();
  return { title: page.data.title, description: page.data.description };
}
