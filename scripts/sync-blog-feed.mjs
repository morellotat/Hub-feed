import { readFile, rename, writeFile } from "node:fs/promises";
import path from "node:path";

const blogRoot = "https://www.onlyoffice.com/blog";
const outputPath = path.resolve("blog-feed.json");
const temporaryPath = `${outputPath}.tmp`;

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

const response = await fetch(blogRoot, {
  headers: {
    Accept: "text/html,application/xhtml+xml",
    "User-Agent": "ONLYOFFICE-HUB-Blog-Sync/1.0"
  }
});
if (!response.ok) {
  throw new Error(`ONLYOFFICE Blog returned HTTP ${response.status}.`);
}

const html = await response.text();
const nextDataMatch = html.match(
  /<script[^>]+id=["']__NEXT_DATA__["'][^>]*>([\s\S]*?)<\/script>/i
);
if (!nextDataMatch) {
  throw new Error("ONLYOFFICE Blog no longer exposes __NEXT_DATA__.");
}

const nextData = JSON.parse(nextDataMatch[1]);
const edges = nextData?.props?.pageProps?.allPosts?.edges;
const posts = (Array.isArray(edges) ? edges : [])
  .map(({ node }) => node)
  .filter((node) => node?.title && node?.uri)
  .slice(0, 6)
  .map((node) => {
    const publishedAt = normalizedDate(node.date);
    return {
      id: String(node.id || node.slug || node.uri),
      title: String(node.title || "").trim(),
      url: absoluteBlogUrl(node.uri),
      image: absoluteBlogUrl(
        node.featuredImage?.node?.sourceUrl || node.firstImgPost || ""
      ),
      publishedAt,
      publishedDate: publishedAt.slice(0, 10),
      author: String(node.author?.node?.name || "ONLYOFFICE").trim(),
      excerpt: ""
    };
  });

if (posts.length < 3) {
  throw new Error(`Expected at least 3 Blog posts, received ${posts.length}.`);
}

let previousPostsJson = "";
try {
  const existing = JSON.parse(await readFile(outputPath, "utf8"));
  previousPostsJson = JSON.stringify(existing?.posts || []);
} catch {}

if (previousPostsJson === JSON.stringify(posts)) {
  console.log("Blog posts unchanged; skipping write.");
  process.exit(0);
}

const feed = {
  version: 1,
  source: blogRoot,
  fetchedAt: new Date().toISOString(),
  posts
};

await writeFile(temporaryPath, `${JSON.stringify(feed, null, 2)}\n`, "utf8");
await rename(temporaryPath, outputPath);
console.log(`Synced ${posts.length} posts to ${outputPath}`);
