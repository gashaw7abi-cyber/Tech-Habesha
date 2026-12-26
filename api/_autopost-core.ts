import crypto from "crypto";
import fs from "fs/promises";
import path from "path";
import Parser from "rss-parser";
import firebaseConfig from "../firebase-applet-config.json";

export interface AutopostArticle {
  id: string;
  title: string;
  content: string;
  link: string;
  imageUrl: string | null;
  date: string;
  isCustom?: boolean;
}

interface AutopostState {
  dateKey: string;
  postedCount: number;
  postedKeys: string[];
  postedSlots: number[];
  recentKeys: string[];
  lastRunAt: string;
}

const STATE_FILE = path.join("/tmp", "techhabesha_autopost_state.json");
const MAX_RECENT_KEYS = 200;
const DEFAULT_SITE_URL = "https://www.techhabesha.com.et";
const DEFAULT_DAILY_LIMIT = 3;
const DEFAULT_TIMEZONE = "Africa/Addis_Ababa";

const RSS_FEEDS = [
  "https://techcrunch.com/feed/",
  "https://techcrunch.com/category/artificial-intelligence/feed/",
  "https://www.theverge.com/rss/index.xml",
  "https://www.engadget.com/rss.xml",
  "https://feeds.arstechnica.com/arstechnica/technology-lab",
  "https://www.wired.com/feed/tag/ai/latest/rss",
  "https://www.wired.com/feed/category/science/latest/rss",
];

const rssParser = new Parser({
  timeout: 6000,
  headers: {
    "User-Agent": "Mozilla/5.0 (compatible; TechHabeshaBot/1.0; +https://www.techhabesha.com.et/)",
  },
  customFields: {
    item: ["media:content", "media:thumbnail", "content:encoded", "description"],
  },
});

function getSiteUrl(): string {
  const raw = (process.env.SITE_URL || DEFAULT_SITE_URL).trim().replace(/\/+$/, "");
  return /^https?:\/\//i.test(raw) ? raw : DEFAULT_SITE_URL;
}

function getDailyLimit(): number {
  const n = Number(process.env.AUTOPOST_DAILY_LIMIT || DEFAULT_DAILY_LIMIT);
  if (!Number.isFinite(n) || n < 1 || n > 10) return DEFAULT_DAILY_LIMIT;
  return Math.floor(n);
}

function getTimezone(): string {
  return (process.env.AUTOPOST_TIMEZONE || DEFAULT_TIMEZONE).trim() || DEFAULT_TIMEZONE;
}

export function getDateKey(date: Date = new Date(), timeZone: string = getTimezone()): string {
  try {
    return new Intl.DateTimeFormat("en-CA", {
      timeZone,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    }).format(date);
  } catch {
    return date.toISOString().slice(0, 10);
  }
}

export function getCurrentHourInTimezone(date: Date = new Date(), timeZone: string = getTimezone()): number {
  try {
    const hourStr = new Intl.DateTimeFormat("en-US", {
      timeZone,
      hour: "2-digit",
      hour12: false,
    }).format(date);
    const parsed = Number(hourStr);
    return Number.isFinite(parsed) ? parsed % 24 : date.getUTCHours();
  } catch {
    return date.getUTCHours();
  }
}

export function isCronAuthorized(authHeader?: string | string[] | null): { ok: boolean; status: number; reason: string } {
  const secret = (process.env.CRON_SECRET || "").trim();
  if (!secret) {
    return { ok: false, status: 503, reason: "CRON_SECRET is not configured" };
  }
  const raw = Array.isArray(authHeader) ? authHeader[0] : authHeader || "";
  const match = raw.match(/^Bearer\s+(.+)$/i);
  if (!match) {
    return { ok: false, status: 401, reason: "Missing bearer token" };
  }
  const providedBuf = Buffer.from(match[1].trim(), "utf8");
  const expectedBuf = Buffer.from(secret, "utf8");
  if (providedBuf.length !== expectedBuf.length || !crypto.timingSafeEqual(providedBuf, expectedBuf)) {
    return { ok: false, status: 401, reason: "Invalid bearer token" };
  }
  return { ok: true, status: 200, reason: "ok" };
}

function decodeHtmlEntities(input: string): string {
  return input
    .replace(/&#0*38;|&#x0*26;|&amp;/gi, "&")
    .replace(/&quot;/gi, '"')
    .replace(/&#0*39;|&apos;/gi, "'")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&nbsp;/gi, " ")
    .trim();
}

function stripHtml(input: string): string {
  return decodeHtmlEntities(input.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ")).trim();
}

function escapeTelegramHtml(input: string): string {
  return input
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

function isSafePublicHttpsUrl(raw?: string | null): boolean {
  if (!raw || typeof raw !== "string") return false;
  try {
    const parsed = new URL(raw);
    if (parsed.protocol !== "https:" && parsed.protocol !== "http:") return false;
    const host = parsed.hostname.toLowerCase();
    if (
      host === "localhost" ||
      host === "127.0.0.1" ||
      host === "0.0.0.0" ||
      host === "::1" ||
      host === "[::1]" ||
      host.endsWith(".local") ||
      host.endsWith(".internal") ||
      /^10\./.test(host) ||
      /^192\.168\./.test(host) ||
      /^169\.254\./.test(host) ||
      /^172\.(1[6-9]|2\d|3[01])\./.test(host)
    ) {
      return false;
    }
    return true;
  } catch {
    return false;
  }
}

function normalizeImageUrl(raw?: string | null): string | null {
  if (!raw || typeof raw !== "string") return null;
  const decoded = decodeHtmlEntities(raw);
  return isSafePublicHttpsUrl(decoded) ? decoded : null;
}

function isCleanArticle(item: { title?: string; content?: string; link?: string; source?: string; isCustom?: boolean }): boolean {
  if (!item || !item.title) return false;
  if (item.isCustom) return true;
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

  for (const html of [item["content:encoded"], item.content, item.description, item.summary]) {
    if (typeof html !== "string" || !html) continue;
    const match = html.match(/<img[^>]+src=["']([^"']+)["']/i);
    if (match?.[1]) {
      const url = normalizeImageUrl(match[1]);
      if (url) return url;
    }
  }
  return null;
}

async function fetchOgImage(articleUrl: string): Promise<string | null> {
  if (!isSafePublicHttpsUrl(articleUrl)) return null;
  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), 3500);
  try {
    const res = await fetch(articleUrl, {
      signal: controller.signal,
      headers: {
        "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36",
        "Accept": "text/html,application/xhtml+xml",
      },
    });
    if (!res.ok) return null;
    const html = await res.text();
    const match =
      html.match(/<meta[^>]+property=["']og:image["'][^>]+content=["']([^"']+)["']/i) ||
      html.match(/<meta[^>]+content=["']([^"']+)["'][^>]+property=["']og:image["']/i) ||
      html.match(/<meta[^>]+name=["']twitter:image["'][^>]+content=["']([^"']+)["']/i) ||
      html.match(/<meta[^>]+content=["']([^"']+)["'][^>]+name=["']twitter:image["']/i);
    return match?.[1] ? normalizeImageUrl(match[1]) : null;
  } catch {
    return null;
  } finally {
    clearTimeout(timeoutId);
  }
}

function makeArticleKey(item: AutopostArticle): string {
  const base = `${item.id || ""}|${item.link || ""}|${item.title.toLowerCase().trim()}`;
  return crypto.createHash("sha256").update(base).digest("hex").slice(0, 24);
}

function buildArticleUrl(item: AutopostArticle): string {
  const site = getSiteUrl();
  const ref = String(item.id || item.link || item.title);
  return `${site}/?news=${encodeURIComponent(ref)}`;
}

async function fetchCustomNewsFromFirestore(): Promise<AutopostArticle[]> {
  try {
    const url = `https://firestore.googleapis.com/v1/projects/${firebaseConfig.projectId}/databases/${firebaseConfig.firestoreDatabaseId}/documents:runQuery?key=${firebaseConfig.apiKey}`;
    const res = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        structuredQuery: {
          from: [{ collectionId: "custom_news" }],
          orderBy: [{ field: { fieldPath: "date" }, direction: "DESCENDING" }],
          limit: 20,
        },
      }),
    });
    if (!res.ok) return [];
    const data = await res.json();
    if (!Array.isArray(data)) return [];
    return data
      .filter((row: any) => row.document?.fields)
      .map((row: any) => {
        const doc = row.document;
        const fields = doc.fields;
        const docId = doc.name.split("/").pop();
        return {
          id: docId,
          title: stripHtml(fields.title?.stringValue || "Tech Habesha News"),
          content: stripHtml(fields.content?.stringValue || ""),
          link: fields.link?.stringValue || "",
          imageUrl: normalizeImageUrl(fields.imageUrl?.stringValue || null),
          date: fields.date?.timestampValue || doc.createTime || new Date().toISOString(),
          isCustom: true,
        };
      });
  } catch {
    return [];
  }
}

async function fetchCandidateArticles(): Promise<AutopostArticle[]> {
  const [customItems, ...rssResults] = await Promise.all([
    fetchCustomNewsFromFirestore(),
    ...RSS_FEEDS.map(async (feedUrl) => {
      try {
        const feed = await rssParser.parseURL(feedUrl);
        return (feed.items || []).slice(0, 10).map((item: any) => ({
          id: String(item.guid || item.link || item.title || ""),
          title: stripHtml(String(item.title || "")),
          content: stripHtml(String(item.contentSnippet || item.description || item["content:encoded"] || item.content || "")),
          link: String(item.link || ""),
          imageUrl: extractRssImage(item),
          date: String(item.isoDate || item.pubDate || new Date().toISOString()),
          isCustom: false,
        }));
      } catch {
        return [] as AutopostArticle[];
      }
    }),
  ]);

  const seen = new Set<string>();
  const merged: AutopostArticle[] = [];

  for (const item of [...customItems, ...rssResults.flat()]) {
    if (!isCleanArticle(item)) continue;
    const key = String(item.link || item.id || item.title).trim().toLowerCase();
    if (!key || seen.has(key)) continue;
    seen.add(key);
    merged.push(item);
  }

  merged.sort((a, b) => new Date(b.date).getTime() - new Date(a.date).getTime());

  // Enrich top items missing images so both Facebook and Telegram receive article photos
  const topMissing = merged.filter((x) => !x.imageUrl && x.link).slice(0, 10);
  if (topMissing.length > 0) {
    await Promise.allSettled(
      topMissing.map(async (item) => {
        const og = await fetchOgImage(item.link);
        if (og) item.imageUrl = og;
      })
    );
  }

  return merged;
}

async function loadState(todayKey: string): Promise<AutopostState> {
  try {
    const raw = await fs.readFile(STATE_FILE, "utf8");
    const parsed = JSON.parse(raw) as Partial<AutopostState>;
    const recentKeys = Array.isArray(parsed.recentKeys) ? parsed.recentKeys.slice(-MAX_RECENT_KEYS) : [];
    if (parsed.dateKey === todayKey) {
      return {
        dateKey: todayKey,
        postedCount: Number(parsed.postedCount) || 0,
        postedKeys: Array.isArray(parsed.postedKeys) ? parsed.postedKeys : [],
        postedSlots: Array.isArray(parsed.postedSlots) ? parsed.postedSlots : [],
        recentKeys,
        lastRunAt: typeof parsed.lastRunAt === "string" ? parsed.lastRunAt : "",
      };
    }
    return {
      dateKey: todayKey,
      postedCount: 0,
      postedKeys: [],
      postedSlots: [],
      recentKeys,
      lastRunAt: "",
    };
  } catch {
    return {
      dateKey: todayKey,
      postedCount: 0,
      postedKeys: [],
      postedSlots: [],
      recentKeys: [],
      lastRunAt: "",
    };
  }
}

async function saveState(state: AutopostState): Promise<void> {
  try {
    await fs.writeFile(STATE_FILE, JSON.stringify(state), "utf8");
  } catch {
    // Non-fatal in read-only environments
  }
}

async function inspectRecentFacebookPosts(todayKey: string): Promise<{ countToday: number; messages: string[] }> {
  const pageId = (process.env.FACEBOOK_PAGE_ID || "").trim();
  const pageToken = (process.env.FACEBOOK_PAGE_ACCESS_TOKEN || "").trim();
  if (!pageId || !pageToken) return { countToday: 0, messages: [] };

  try {
    const url = `https://graph.facebook.com/v21.0/${encodeURIComponent(pageId)}/published_posts?fields=message,created_time&limit=25&access_token=${encodeURIComponent(pageToken)}`;
    const res = await fetch(url);
    if (!res.ok) return { countToday: 0, messages: [] };
    const json: any = await res.json();
    const posts = Array.isArray(json?.data) ? json.data : [];
    const messages: string[] = [];
    let countToday = 0;
    for (const post of posts) {
      if (typeof post?.message === "string") {
        messages.push(post.message.toLowerCase());
      }
      if (post?.created_time) {
        const postDay = getDateKey(new Date(post.created_time));
        if (postDay === todayKey) countToday++;
      }
    }
    return { countToday, messages };
  } catch {
    return { countToday: 0, messages: [] };
  }
}

function truncateText(text: string, maxLen: number): string {
  const clean = text.replace(/\s+/g, " ").trim();
  if (clean.length <= maxLen) return clean;
  const sliced = clean.slice(0, maxLen - 1);
  const lastSpace = sliced.lastIndexOf(" ");
  return `${(lastSpace > maxLen * 0.6 ? sliced.slice(0, lastSpace) : sliced).trim()}…`;
}

function buildTelegramCaption(article: AutopostArticle, articleUrl: string, maxTotalLen: number): string {
  const safeTitle = escapeTelegramHtml(truncateText(article.title, 220));
  const footer = `\n\n🌐 <a href="${escapeTelegramHtml(articleUrl)}">www.techhabesha.com.et</a>`;
  const overhead = `<b></b>\n\n`.length + safeTitle.length + footer.length;
  const remaining = Math.max(0, maxTotalLen - overhead);
  const summary = remaining > 20 ? escapeTelegramHtml(truncateText(article.content, Math.min(remaining, 480))) : "";
  if (!summary) {
    return `<b>${safeTitle}</b>${footer}`;
  }
  return `<b>${safeTitle}</b>\n\n${summary}${footer}`;
}

function buildFacebookMessage(article: AutopostArticle, articleUrl: string): string {
  const summary = truncateText(article.content, 650);
  const parts = [article.title];
  if (summary) parts.push(summary);
  parts.push(`Read more: ${articleUrl}`);
  return parts.join("\n\n");
}

async function postToTelegram(article: AutopostArticle, articleUrl: string): Promise<{ sent: boolean; mode?: string; error?: string }> {
  const botToken = (process.env.TELEGRAM_BOT_TOKEN || "").trim();
  const channelId = (process.env.TELEGRAM_CHANNEL_ID || "").trim();
  if (!botToken || !channelId) {
    return { sent: false, error: "not_configured" };
  }

  const baseUrl = `https://api.telegram.org/bot${botToken}`;

  if (article.imageUrl) {
    const caption = buildTelegramCaption(article, articleUrl, 1020);
    try {
      const res = await fetch(`${baseUrl}/sendPhoto`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          chat_id: channelId,
          photo: article.imageUrl,
          caption,
          parse_mode: "HTML",
        }),
      });
      if (res.ok) return { sent: true, mode: "photo" };
    } catch {
      // Fall through to text message fallback
    }
  }

  try {
    const text = buildTelegramCaption(article, articleUrl, 4000);
    const res = await fetch(`${baseUrl}/sendMessage`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        chat_id: channelId,
        text,
        parse_mode: "HTML",
        disable_web_page_preview: false,
      }),
    });
    if (res.ok) return { sent: true, mode: "message" };
    return { sent: false, error: `telegram_http_${res.status}` };
  } catch {
    return { sent: false, error: "telegram_request_failed" };
  }
}

async function postToFacebook(article: AutopostArticle, articleUrl: string): Promise<{ sent: boolean; mode?: string; error?: string }> {
  const pageId = (process.env.FACEBOOK_PAGE_ID || "").trim();
  const pageToken = (process.env.FACEBOOK_PAGE_ACCESS_TOKEN || "").trim();
  if (!pageId || !pageToken) {
    return { sent: false, error: "not_configured" };
  }

  const message = buildFacebookMessage(article, articleUrl);

  // Prefer posting the news photo with full caption on Facebook Page
  if (article.imageUrl) {
    try {
      const res = await fetch(`https://graph.facebook.com/v21.0/${encodeURIComponent(pageId)}/photos`, {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({
          url: article.imageUrl,
          caption: message,
          access_token: pageToken,
        }),
      });
      if (res.ok) return { sent: true, mode: "photo" };
    } catch {
      // Fall through to feed link post
    }
  }

  try {
    const res = await fetch(`https://graph.facebook.com/v21.0/${encodeURIComponent(pageId)}/feed`, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        message,
        link: articleUrl,
        access_token: pageToken,
      }),
    });
    if (res.ok) return { sent: true, mode: "feed" };
    return { sent: false, error: `facebook_http_${res.status}` };
  } catch {
    return { sent: false, error: "facebook_request_failed" };
  }
}

export function hasAutopostCredentials(): boolean {
  const hasTg = Boolean((process.env.TELEGRAM_BOT_TOKEN || "").trim() && (process.env.TELEGRAM_CHANNEL_ID || "").trim());
  const hasFb = Boolean((process.env.FACEBOOK_PAGE_ID || "").trim() && (process.env.FACEBOOK_PAGE_ACCESS_TOKEN || "").trim());
  return hasTg || hasFb;
}

export async function runAutopostJob(slotParam?: number): Promise<{
  ok: boolean;
  skipped?: boolean;
  reason?: string;
  postedCountToday?: number;
  dailyLimit?: number;
  articleTitle?: string;
  telegram?: { sent: boolean; mode?: string; error?: string };
  facebook?: { sent: boolean; mode?: string; error?: string };
}> {
  const dailyLimit = getDailyLimit();
  if (!hasAutopostCredentials()) {
    return { ok: true, skipped: true, reason: "no_credentials_configured", dailyLimit };
  }

  const todayKey = getDateKey();
  const state = await loadState(todayKey);
  const slot =
    typeof slotParam === "number" && Number.isInteger(slotParam) && slotParam >= 1 && slotParam <= dailyLimit
      ? slotParam
      : null;

  if (slot && state.postedSlots.includes(slot)) {
    return {
      ok: true,
      skipped: true,
      reason: `slot_${slot}_already_posted`,
      postedCountToday: state.postedCount,
      dailyLimit,
    };
  }

  const fbSnapshot = await inspectRecentFacebookPosts(todayKey);
  const effectiveCountToday = Math.max(state.postedCount, fbSnapshot.countToday);
  if (effectiveCountToday >= dailyLimit) {
    return {
      ok: true,
      skipped: true,
      reason: "daily_limit_reached",
      postedCountToday: effectiveCountToday,
      dailyLimit,
    };
  }

  const candidates = await fetchCandidateArticles();
  const recentKeySet = new Set([...state.recentKeys, ...state.postedKeys]);

  const unposted = candidates.filter((item) => {
    const key = makeArticleKey(item);
    if (recentKeySet.has(key)) return false;
    const titleLower = item.title.toLowerCase().trim();
    if (titleLower.length >= 12 && fbSnapshot.messages.some((m) => m.includes(titleLower))) {
      return false;
    }
    return true;
  });

  if (unposted.length === 0) {
    return { ok: true, skipped: true, reason: "no_new_articles", postedCountToday: effectiveCountToday, dailyLimit };
  }

  // Spread selection cleanly across fresh slots even after cold starts
  let selected = unposted[0];
  if (slot && state.postedKeys.length === 0 && fbSnapshot.countToday === 0) {
    const idx = Math.min(slot - 1, unposted.length - 1);
    selected = unposted[idx];
  } else {
    // Prefer an article that has a photo when available
    const withPhoto = unposted.slice(0, 6).find((a) => Boolean(a.imageUrl));
    if (withPhoto) selected = withPhoto;
  }

  const articleUrl = buildArticleUrl(selected);
  const [telegram, facebook] = await Promise.all([
    postToTelegram(selected, articleUrl),
    postToFacebook(selected, articleUrl),
  ]);

  const anySent = telegram.sent || facebook.sent;
  if (anySent) {
    const key = makeArticleKey(selected);
    state.postedCount = effectiveCountToday + 1;
    state.postedKeys = [...new Set([...state.postedKeys, key])];
    state.recentKeys = [...new Set([...state.recentKeys, key])].slice(-MAX_RECENT_KEYS);
    if (slot && !state.postedSlots.includes(slot)) {
      state.postedSlots.push(slot);
    }
    state.lastRunAt = new Date().toISOString();
    await saveState(state);
  }

  return {
    ok: anySent,
    postedCountToday: anySent ? effectiveCountToday + 1 : effectiveCountToday,
    dailyLimit,
    articleTitle: selected.title,
    telegram,
    facebook,
  };
}
