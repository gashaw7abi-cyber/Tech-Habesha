import Parser from "rss-parser";

const parser = new Parser({
  timeout: 6000,
  headers: {
    "User-Agent": "Mozilla/5.0 (compatible; TechHabeshaBot/1.0; +https://www.techhabesha.com.et/)",
  },
  customFields: {
    item: ["media:content", "media:thumbnail", "content:encoded", "description"],
  },
});

function isCleanRssItem(item: any): boolean {
  if (!item || !item.title) return false;
  const title = String(item.title || "");
  const content = String(item.content || "");
  const link = String(item.link || "");
  const source = String(item.source || "");

  if (/^gear\s*latest$/i.test(source.trim()) || source === "Hacker News") return false;

  if (/\/(coupons?|promo-codes?|discount-codes?|vouchers?)\b/i.test(link)) return false;
  if (/wired\.com\/story\/[^/]*(coupon|promo-code|discount-code|-deal\/?)/i.test(link)) return false;

  const text = `${title}\n${content}`;
  if (/\b(promo\s*codes?|discount\s*codes?|coupon\s*(codes?|offers?|deals?)?)\b/i.test(text)) return false;
  if (/\b\d+%\s*off\b|\$\d[\d,]*\s*off\b|\bup\s+to\s+\d+%\s*off\b|\bhalf[- ]price\b/i.test(title)) return false;
  if (/\b(sponsored\s*(post|content)|paid\s*post|partner\s*content)\b/i.test(text)) return false;
  if (/\b(gift\s*guide|last-minute\s+gifts?|best\s+(\d+\s+)?gifts?\s+for)\b/i.test(title)) return false;
  if (/\b(lovehoney|naturepedic|ruggable|barkbox|vivid\s+seats|comfrt|lingerie|couples['’]?\s*play)\b/i.test(text)) return false;
  if (/^shop\s+the\s+.*\bsale\b/i.test(content.trim())) return false;

  return true;
}

const ogImageCache = new Map<string, string | null>();

function decodeHtmlEntities(input: string): string {
  return input
    .replace(/&#0*38;|&#x0*26;|&amp;/gi, "&")
    .replace(/&quot;/gi, '"')
    .replace(/&#0*39;|&apos;/gi, "'")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .trim();
}

function normalizeImageUrl(raw?: string | null): string | null {
  if (!raw || typeof raw !== "string") return null;
  const decoded = decodeHtmlEntities(raw);
  if (!/^https?:\/\//i.test(decoded)) return null;
  return decoded;
}

function extractRssImage(item: any): string | null {
  const mediaContent = item["media:content"];
  if (Array.isArray(mediaContent)) {
    const hit = mediaContent.find((m: any) => m?.$?.url && normalizeImageUrl(m.$.url));
    if (hit) return normalizeImageUrl(hit.$.url);
  } else if (mediaContent?.$?.url) {
    const url = normalizeImageUrl(mediaContent.$.url);
    if (url) return url;
  }

  const mediaThumb = item["media:thumbnail"];
  if (Array.isArray(mediaThumb)) {
    const hit = mediaThumb.find((m: any) => m?.$?.url && normalizeImageUrl(m.$.url));
    if (hit) return normalizeImageUrl(hit.$.url);
  } else if (mediaThumb?.$?.url) {
    const url = normalizeImageUrl(mediaThumb.$.url);
    if (url) return url;
  }

  if (item.enclosure?.url) {
    const isImg =
      /^image\//i.test(String(item.enclosure.type || "")) ||
      /\.(jpe?g|png|webp|gif|avif)(\?|$)/i.test(String(item.enclosure.url));
    if (isImg) {
      const url = normalizeImageUrl(item.enclosure.url);
      if (url) return url;
    }
  }

  const htmlSources = [
    item["content:encoded"],
    item.content,
    item.description,
    item.summary,
  ];
  for (const html of htmlSources) {
    if (typeof html !== "string" || !html) continue;
    const imgMatch = html.match(/<img[^>]+src=["']([^"']+)["']/i);
    if (imgMatch?.[1]) {
      const url = normalizeImageUrl(imgMatch[1]);
      if (url) return url;
    }
  }

  return null;
}

async function fetchOgImage(articleUrl: string): Promise<string | null> {
  if (!articleUrl || !/^https?:\/\//i.test(articleUrl)) return null;
  if (ogImageCache.has(articleUrl)) return ogImageCache.get(articleUrl) ?? null;

  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), 2500);
  try {
    const res = await fetch(articleUrl, {
      signal: controller.signal,
      headers: {
        "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36",
        "Accept": "text/html,application/xhtml+xml",
      },
    });
    if (!res.ok) {
      ogImageCache.set(articleUrl, null);
      return null;
    }
    const html = await res.text();
    const match =
      html.match(/<meta[^>]+property=["']og:image["'][^>]+content=["']([^"']+)["']/i) ||
      html.match(/<meta[^>]+content=["']([^"']+)["'][^>]+property=["']og:image["']/i) ||
      html.match(/<meta[^>]+name=["']twitter:image["'][^>]+content=["']([^"']+)["']/i) ||
      html.match(/<meta[^>]+content=["']([^"']+)["'][^>]+name=["']twitter:image["']/i);
    const resolved = match?.[1] ? normalizeImageUrl(match[1]) : null;
    if (ogImageCache.size > 500) ogImageCache.clear();
    ogImageCache.set(articleUrl, resolved);
    return resolved;
  } catch {
    return null;
  } finally {
    clearTimeout(timeoutId);
  }
}

export default async function handler(req: any, res: any) {
  res.setHeader("Access-Control-Allow-Origin", "*");
  res.setHeader("Cache-Control", "s-maxage=300, stale-while-revalidate=600");

  try {
    const rssFeeds = [
      "https://techcrunch.com/feed/",
      "https://techcrunch.com/category/artificial-intelligence/feed/",
      "https://www.theverge.com/rss/index.xml",
      "https://www.engadget.com/rss.xml",
      "https://feeds.arstechnica.com/arstechnica/technology-lab",
      "https://www.wired.com/feed/tag/ai/latest/rss",
      "https://www.wired.com/feed/category/science/latest/rss",
    ];

    const rssPromises = rssFeeds.map(async (feedUrl) => {
      try {
        const feed = await parser.parseURL(feedUrl);
        return (feed.items || []).map((item: any) => {
          const imageUrl = extractRssImage(item);

          let cleanDesc = item.contentSnippet || "";
          if (!cleanDesc && (item.description || item["content:encoded"] || item.content)) {
            const rawDesc = item.description || item["content:encoded"] || item.content || "";
            cleanDesc = rawDesc.replace(/<[^>]+>/g, "").trim();
          }

          return {
            id: item.guid || item.link || Math.random().toString(),
            title: item.title,
            source: "Tech Habesha",
            date: item.isoDate || item.pubDate || new Date().toISOString(),
            content: cleanDesc,
            link: item.link,
            imageUrl: imageUrl,
          };
        });
      } catch (feedErr) {
        console.warn("Error fetching feed:", feedUrl, feedErr);
        return [];
      }
    });

    const rssResults = await Promise.all(rssPromises);
    const seenKeys = new Set<string>();
    const combinedNews: any[] = [];

    for (const feedItems of rssResults) {
      for (const item of feedItems) {
        if (!isCleanRssItem(item)) continue;
        const uniqueKey = String(item.id || item.link || item.title || "").trim();
        if (uniqueKey && !seenKeys.has(uniqueKey)) {
          seenKeys.add(uniqueKey);
          if (item.link) seenKeys.add(String(item.link).trim());
          combinedNews.push(item);
        }
      }
    }

    combinedNews.sort((a, b) => new Date(b.date).getTime() - new Date(a.date).getTime());

    const missingImgItems = combinedNews
      .filter((item) => !item.imageUrl && item.link && /^https?:\/\//i.test(item.link))
      .slice(0, 16);
    if (missingImgItems.length > 0) {
      await Promise.allSettled(
        missingImgItems.map(async (item) => {
          const og = await fetchOgImage(item.link);
          if (og) item.imageUrl = og;
        })
      );
    }

    res.status(200).json(combinedNews.slice(0, 150));
  } catch (error) {
    console.error("Error fetching tech news:", error);
    res.status(500).json({ error: "Failed to fetch tech news" });
  }
}
