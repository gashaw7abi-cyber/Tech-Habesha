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
          let imageUrl = null;
          if (item["media:content"]?.$?.url) {
            imageUrl = item["media:content"].$.url;
          } else if (item["media:thumbnail"]?.$?.url) {
            imageUrl = item["media:thumbnail"].$.url;
          } else if (item["content:encoded"] || item.content) {
            const htmlContent = item["content:encoded"] || item.content || "";
            const imgMatch = htmlContent.match(/<img[^>]+src="([^">]+)"/);
            if (imgMatch) {
              imageUrl = imgMatch[1];
            }
          }

          let cleanDesc = item.contentSnippet || "";
          if (!cleanDesc && (item.description || item["content:encoded"] || item.content)) {
            const rawDesc = item.description || item["content:encoded"] || item.content || "";
            cleanDesc = rawDesc.replace(/<[^>]+>/g, "").trim();
          }

          return {
            id: item.guid || item.link || Math.random().toString(),
            title: item.title,
            source: feed.title || "Tech Habesha",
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

    res.status(200).json(combinedNews.slice(0, 150));
  } catch (error) {
    console.error("Error fetching tech news:", error);
    res.status(500).json({ error: "Failed to fetch tech news" });
  }
}
