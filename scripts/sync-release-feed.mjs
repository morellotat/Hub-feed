import { readFile, rename, writeFile } from "node:fs/promises";
import path from "node:path";

const blogRoot = "https://www.onlyoffice.com/blog";
const outputPath = path.resolve("release-feed.json");
const temporaryPath = `${outputPath}.tmp`;

const ghHeaders = {
  Accept: "application/vnd.github+json",
  "User-Agent": "ONLYOFFICE-HUB-Release-Sync/1.0",
  ...(process.env.GITHUB_TOKEN
    ? { Authorization: `Bearer ${process.env.GITHUB_TOKEN}` }
    : {})
};

function absoluteBlogUrl(value) {
  const text = String(value || "").trim();
  if (!text) return "";
  if (/^https:\/\//i.test(text)) return text;
  return `${blogRoot}${text.startsWith("/") ? text : `/${text}`}`;
}

function normalizedDate(value) {
  const text = String(value || "").trim();
  if (!text) return "";
  return /(?:Z|[+-]\d{2}:\d{2})$/i.test(text) ? text : `${text}Z`;
}

function detectProduct(text) {
  const lower = String(text || "").toLowerCase();
  const hasDocSpace = /\bdocspace\b/.test(lower);
  const hasDocs =
    /\bonlyoffice\s+docs\b|\bdocument\s*server\b|\bspreadsheet\b|\bpdf\s+editor\b|\bdocument\s+editor\b|\bpresentation\s+editor\b/.test(
      lower
    );
  if (hasDocSpace && hasDocs) return "both";
  if (hasDocSpace) return "docspace";
  return "docs";
}

function extractVersion(text) {
  const match = String(text || "").match(/\bv?(\d+\.\d+(?:\.\d+)?)\b/i);
  return match ? match[1] : "";
}

function htmlToPlainText(html) {
  return String(html || "")
    .replace(/<script[\s\S]*?<\/script>/gi, " ")
    .replace(/<style[\s\S]*?<\/style>/gi, " ")
    .replace(/<\/(h[1-6]|p|li|tr|div|section|article|blockquote)>/gi, "\n")
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<li[^>]*>/gi, "- ")
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/[ \t]+/g, " ")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

async function fetchBlogReleaseItems() {
  const items = [];
  try {
    const res = await fetch(blogRoot, {
      headers: {
        Accept: "text/html,application/xhtml+xml",
        "User-Agent": "ONLYOFFICE-HUB-Release-Sync/1.0"
      }
    });
    if (!res.ok) return items;
    const html = await res.text();
    const match = html.match(
      /<script[^>]+id=["']__NEXT_DATA__["'][^>]*>([\s\S]*?)<\/script>/i
    );
    if (!match) return items;
    const nextData = JSON.parse(match[1]);
    const edges = nextData?.props?.pageProps?.allPosts?.edges || [];
    const candidates = edges
      .map((e) => e?.node)
      .filter((n) => n?.title && n?.uri)
      .filter((n) =>
        /docspace|docs\s+\d|what'?s\s+new|release|update|version\s+\d|ai|pdf|form|editor/i.test(
          n.title
        )
      )
      .slice(0, 8);

    for (const node of candidates) {
      const url = absoluteBlogUrl(node.uri);
      const publishedAt = normalizedDate(node.date);
      let content = "";
      try {
        const postRes = await fetch(url, {
          headers: {
            Accept: "text/html,application/xhtml+xml",
            "User-Agent": "ONLYOFFICE-HUB-Release-Sync/1.0"
          }
        });
        if (postRes.ok) {
          const postHtml = await postRes.text();
          const postNext = postHtml.match(
            /<script[^>]+id=["']__NEXT_DATA__["'][^>]*>([\s\S]*?)<\/script>/i
          );
          if (postNext) {
            const pData = JSON.parse(postNext[1]);
            const rawContent =
              pData?.props?.pageProps?.post?.content ||
              pData?.props?.pageProps?.postData?.content ||
              "";
            if (rawContent) content = htmlToPlainText(rawContent);
          }
          if (!content) {
            const articleMatch = postHtml.match(/<article[\s\S]*?<\/article>/i);
            content = htmlToPlainText(articleMatch ? articleMatch[0] : postHtml);
          }
        }
      } catch {}

      const cleanContent = content.slice(0, 14000);
      const summary = cleanContent
        .split("\n")
        .map((l) => l.trim())
        .filter((l) => l.length > 24)
        .slice(0, 2)
        .join(" ")
        .slice(0, 260);

      items.push({
        id: `blog:${String(node.id || node.slug || node.uri)}`,
        sourceType: "blog",
        product: detectProduct(`${node.title} ${summary}`),
        title: String(node.title || "").trim(),
        version: extractVersion(node.title),
        publishedAt,
        publishedDate: publishedAt.slice(0, 10),
        url,
        summary,
        content: cleanContent
      });
    }
  } catch (err) {
    console.warn("Blog release fetch warning:", err.message);
  }
  return items;
}

async function fetchGithubReleases(repo, product) {
  const items = [];
  try {
    const res = await fetch(
      `https://api.github.com/repos/ONLYOFFICE/${repo}/releases?per_page=6`,
      { headers: ghHeaders }
    );
    if (!res.ok) return items;
    const releases = await res.json();
    if (!Array.isArray(releases)) return items;
    for (const rel of releases) {
      if (rel?.draft) continue;
      const body = String(rel?.body || "").trim();
      const title = String(rel?.name || rel?.tag_name || "").trim();
      if (!title) continue;
      const publishedAt = normalizedDate(rel?.published_at || rel?.created_at || "");
      const summary = body
        .replace(/[#>*`]+/g, " ")
        .replace(/\s+/g, " ")
        .trim()
        .slice(0, 240);
      items.push({
        id: `github:${repo}:${rel.id || rel.tag_name}`,
        sourceType: "github",
        product,
        title: `${product === "docspace" ? "ONLYOFFICE DocSpace" : "ONLYOFFICE Docs"} ${title}`.replace(
          /\s+/g,
          " "
        ),
        version: extractVersion(rel?.tag_name || title),
        publishedAt,
        publishedDate: publishedAt.slice(0, 10),
        url: String(rel?.html_url || ""),
        summary,
        content: body.slice(0, 14000)
      });
    }
  } catch (err) {
    console.warn(`GitHub ${repo} release fetch warning:`, err.message);
  }
  return items;
}

const [blogItems, docsReleases, docspaceReleases] = await Promise.all([
  fetchBlogReleaseItems(),
  fetchGithubReleases("DocumentServer", "docs"),
  fetchGithubReleases("DocSpace", "docspace")
]);

const items = [...blogItems, ...docsReleases, ...docspaceReleases].sort((a, b) =>
  String(b.publishedAt || "").localeCompare(String(a.publishedAt || ""))
);

if (!items.length) {
  throw new Error("No release or blog update items could be fetched.");
}

let previousItemsJson = "";
try {
  const existing = JSON.parse(await readFile(outputPath, "utf8"));
  previousItemsJson = JSON.stringify(existing?.items || []);
} catch {}

if (previousItemsJson === JSON.stringify(items)) {
  console.log("Release feed unchanged; skipping write.");
  process.exit(0);
}

const feed = {
  version: 1,
  fetchedAt: new Date().toISOString(),
  items
};

await writeFile(temporaryPath, `${JSON.stringify(feed, null, 2)}\n`, "utf8");
await rename(temporaryPath, outputPath);
console.log(`Synced ${items.length} release items to ${outputPath}`);
