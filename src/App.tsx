import { motion } from "motion/react";
import { 
  Code, 
  Newspaper, 
  Users, 
  Terminal, 
  Globe, 
  ChevronRight, 
  Twitter, 
  Menu,
  X,
  Loader2,
  LogOut,
  PlusCircle,
  Image as ImageIcon,
  Trash2,
  Youtube,
  Facebook,
  Send,
  Video,
  Share2,
  Check,
  ExternalLink,
  Mail,
  AlertTriangle,
  Clock,
  Sparkles,
  Inbox,
  Reply,
  Copy,
  CheckCircle2,
  ChevronDown
} from "lucide-react";
import React, { useState, useEffect, useMemo, useRef } from "react";
import { signInWithPopup, signInWithRedirect, getRedirectResult, signOut, onAuthStateChanged, User } from "firebase/auth";
import { collection, addDoc, serverTimestamp, getDocs, orderBy, limit, query, doc, setDoc, increment, getDoc, deleteDoc, onSnapshot, updateDoc } from "firebase/firestore";
import { auth, googleProvider, db } from "./firebase";
import firebaseConfig from "./firebase-applet-config.json";
import { techLogo } from "./logo";

enum OperationType {
  CREATE = 'create',
  UPDATE = 'update',
  DELETE = 'delete',
  LIST = 'list',
  GET = 'get',
  WRITE = 'write',
}

interface FirestoreErrorInfo {
  error: string;
  operationType: OperationType;
  path: string | null;
  authInfo: {
    userId?: string | null;
    email?: string | null;
    emailVerified?: boolean | null;
    isAnonymous?: boolean | null;
    tenantId?: string | null;
    providerInfo?: {
      providerId?: string | null;
      email?: string | null;
    }[];
  };
}

function handleFirestoreError(error: unknown, operationType: OperationType, path: string | null) {
  const errInfo: FirestoreErrorInfo = {
    error: error instanceof Error ? error.message : String(error),
    authInfo: {
      userId: auth.currentUser?.uid,
      email: auth.currentUser?.email,
      emailVerified: auth.currentUser?.emailVerified,
      isAnonymous: auth.currentUser?.isAnonymous,
      tenantId: auth.currentUser?.tenantId,
      providerInfo: auth.currentUser?.providerData?.map(provider => ({
        providerId: provider.providerId,
        email: provider.email,
      })) || []
    },
    operationType,
    path
  };
  console.error('Firestore Error: ', JSON.stringify(errInfo));
  throw new Error(JSON.stringify(errInfo));
}

interface ContactMessage {
  id: string;
  fullName: string;
  email: string;
  category: string;
  message: string;
  status: 'new' | 'read' | 'replied';
  createdAt: string;
  repliedAt?: string;
  adminReplyNote?: string;
}

const CONTACT_CATEGORIES = [
  { value: "Advertising & Sponsorship Inquiry", label: "📢 Advertising & Sponsorship Inquiry" },
  { value: "Tech News Tip / Story Submission", label: "📰 Tech News Tip / Story Submission" },
  { value: "Partnership & Collaboration", label: "🤝 Partnership & Collaboration" },
  { value: "Website Feedback & Bug Report", label: "🐛 Website Feedback & Bug Report" },
  { value: "General Inquiry", label: "💬 General Inquiry" },
];

interface NewsItem {
  id: string | number;
  title: string;
  source: string;
  date: string;
  content: string;
  link: string;
  imageUrl?: string;
  metaDescription?: string;
  isCustom?: boolean;
}

const isCleanNewsItem = (item: any): boolean => {
  if (!item || !item.title) return false;
  const content = String(item.content || "");
  const title = String(item.title || "");
  const source = String(item.source || "");
  const link = String(item.link || "");
  const id = String(item.id || "");

  // Reject Hacker News and score/points snippets completely
  if (source === "Hacker News") return false;
  if (id.startsWith("hn-")) return false;
  if (/Score:\s*\d+\s*points/i.test(content) || /Score:\s*\d+\s*points/i.test(title)) return false;
  if (/points\s+by\s+[a-zA-Z0-9_-]+/i.test(content)) return false;

  // Never filter out admin-published custom articles
  if (item.isCustom === true) return true;

  // Reject promotional / coupon / discount / gift-guide affiliate ads from external RSS feeds
  if (/^gear\s*latest$/i.test(source.trim())) return false;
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
};

const deduplicateNewsItems = (items: NewsItem[]): NewsItem[] => {
  const seen = new Set<string>();
  const result: NewsItem[] = [];
  for (const item of items) {
    if (!item) continue;
    const primaryKey = String(item.id || item.link || item.title || "").trim();
    if (!primaryKey) continue;
    if (!seen.has(primaryKey)) {
      seen.add(primaryKey);
      if (item.link) {
        seen.add(String(item.link).trim());
      }
      result.push(item);
    }
  }
  return result;
};

const getCachedNews = (): NewsItem[] => {
  try {
    // Purge legacy cache keys
    localStorage.removeItem('cached_tech_news_v1');
    localStorage.removeItem('cached_tech_news_v2');
    localStorage.removeItem('cached_tech_news_v3');
    localStorage.removeItem('cached_tech_news_v4');
    localStorage.removeItem('cached_tech_news_v5');

    const cached = localStorage.getItem('cached_tech_news_v6');
    if (cached) {
      const parsed = JSON.parse(cached);
      if (Array.isArray(parsed) && parsed.length > 0) {
        return deduplicateNewsItems(parsed.filter(isCleanNewsItem));
      }
    }
  } catch (e) {
    console.warn("Failed to read cached news:", e);
  }
  return [];
};

const parseLinks = (text: string) => {
  if (!text) return text;
  // Matches URLs with http/https, www, or simple domain names (e.g., techhabesha.com, t.me)
  const urlRegex = /((?:https?:\/\/)?(?:www\.)?[-a-zA-Z0-9@:%._+~#=]{1,256}\.[a-z]{2,10}\b(?:[-a-zA-Z0-9@:%_+.~#?&//=]*))/gi;
  
  return text.split(urlRegex).map((part, index) => {
    if (part && part.match(urlRegex)) {
      // Ensure the URL has http/https for the link tag
      const href = part.match(/^(https?:\/\/)/i) ? part : `https://${part}`;
      return (
        <a 
          key={index} 
          href={href} 
          target="_blank" 
          rel="noopener noreferrer" 
          className="text-emerald-400 hover:text-emerald-300 underline underline-offset-2 break-all"
          onClick={(e) => e.stopPropagation()}
        >
          {part}
        </a>
      );
    }
    return part;
  });
};

const shareContent = async (title: string, content?: string, imageUrl?: string, itemId?: string | number) => {
  const articleUrl = itemId 
    ? `https://www.techhabesha.com.et/?news=${encodeURIComponent(String(itemId))}`
    : "https://www.techhabesha.com.et/";
  
  const contentText = content ? content.split('\n').slice(0, 12).join('\n') + '\n\n' : '';
  const shareText = `${title}\n\n${contentText}Read more at ${articleUrl}`;

  if (navigator.share) {
    let shareData: any = {
      title: title,
      text: shareText,
      url: articleUrl,
    };

    let sharedAsFile = false;
    if (imageUrl) {
      try {
        const controller = new AbortController();
        // Allow slightly more time (2.5s max) to fetch the image to prevent user gesture timeout
        const timeoutId = setTimeout(() => controller.abort(), 2500); 
        
        // Try direct fetch first (works for postimg and CORS-enabled hosts)
        let response = await fetch(imageUrl, { signal: controller.signal }).catch(() => null);
        
        // Fallback to allorigins proxy if direct fetch fails (wsrv.nl blocks some domains)
        if (!response || !response.ok) {
          const proxiedUrl = `https://api.allorigins.win/raw?url=${encodeURIComponent(imageUrl)}`;
          response = await fetch(proxiedUrl, { signal: controller.signal });
        }
        
        clearTimeout(timeoutId);
        
        if (response && response.ok) {
          const blob = await response.blob();
          let mimeType = blob.type;
          if (!mimeType || mimeType === 'application/octet-stream') {
            mimeType = 'image/jpeg';
          }
          const ext = mimeType.split('/')[1] || 'jpg';
          const file = new File([blob], `photo.${ext}`, { type: mimeType });
          
          if (navigator.canShare && navigator.canShare({ files: [file] })) {
            shareData.files = [file];
            // Remove the top-level URL to force native share sheets (especially Android) to share the file,
            // otherwise they often create a link preview and ignore the image completely.
            // The URL is already included in the `shareText`.
            delete shareData.url;
            sharedAsFile = true;
          }
        }
      } catch (e) {
        // Failed to fetch or timed out, we skip file attachment and just use text
      }
    }

    try {
      await navigator.share(shareData);
    } catch (err: any) {
      if (err.name !== 'AbortError') {
        console.error("Failed to share: ", err);
        // If it failed (e.g. user gesture expired because fetch took just enough time),
        // we can't do much with navigator.share anymore on this click. 
        // But we tried to limit the fetch to 1.2s to prevent this.
      }
    }
  } else {
    // Fallback to Telegram share
    window.open(`https://t.me/share/url?url=${encodeURIComponent(articleUrl)}&text=${encodeURIComponent(shareText)}`, '_blank');
  }
};

export default function App() {
  const [isMenuOpen, setIsMenuOpen] = useState(false);
  const [news, setNews] = useState<NewsItem[]>(getCachedNews);
  const [loadingNews, setLoadingNews] = useState<boolean>(() => getCachedNews().length === 0);
  const [selectedNews, setSelectedNews] = useState<NewsItem | null>(null);
  const pendingNewsParamRef = useRef<string | null>(
    typeof window !== "undefined" ? new URLSearchParams(window.location.search).get("news") : null
  );
  
  // Auth state
  const [user, setUser] = useState<User | null>(null);

  const displayedNews = useMemo(() => {
    return deduplicateNewsItems(news.filter(isCleanNewsItem));
  }, [news]);

  useEffect(() => {
    try {
      (window as any).adsbygoogle = (window as any).adsbygoogle || [];
      // (window as any).adsbygoogle.push({});
    } catch (e) {
      console.error("AdSense error", e);
    }
  }, []);
  const [showAdminModal, setShowAdminModal] = useState(false);
  const [showPrivacyPolicy, setShowPrivacyPolicy] = useState(false);
  const [showTermsOfService, setShowTermsOfService] = useState(false);
  const [showAboutUs, setShowAboutUs] = useState(false);
  const [showContactUs, setShowContactUs] = useState(false);
  const ADMIN_EMAILS = useMemo(() => [
    "gashaw7abi@gmail.com",
    "gashaw0abi@gmail.com",
    "gashaw1abi@gmail.com"
  ], []);
  const isAdmin = !!user?.email && ADMIN_EMAILS.includes(user.email.toLowerCase().trim());
  const [visits, setVisits] = useState<number | null>(null);
  const [dailyVisits, setDailyVisits] = useState<number | null>(null);
  const [loginError, setLoginError] = useState<string | null>(null);
  const [loggingIn, setLoggingIn] = useState<boolean>(false);
  const [adminPostError, setAdminPostError] = useState<string | null>(null);
  const [isPublishing, setIsPublishing] = useState<boolean>(false);

  // Admin Dashboard & Contact Us states
  const [adminTab, setAdminTab] = useState<'post' | 'messages'>('post');
  const [contactMessages, setContactMessages] = useState<ContactMessage[]>([]);
  const [loadingMessages, setLoadingMessages] = useState<boolean>(false);
  const [messageFilter, setMessageFilter] = useState<'all' | 'new' | 'replied'>('all');
  const [replyingId, setReplyingId] = useState<string | null>(null);
  const [replyDrafts, setReplyDrafts] = useState<Record<string, string>>({});
  const [copiedEmailId, setCopiedEmailId] = useState<string | null>(null);
  const [copiedOfficialEmail, setCopiedOfficialEmail] = useState<boolean>(false);

  const [contactFullName, setContactFullName] = useState<string>("");
  const [contactEmail, setContactEmail] = useState<string>("");
  const [contactCategory, setContactCategory] = useState<string>(CONTACT_CATEGORIES[0].value);
  const [contactMessage, setContactMessage] = useState<string>("");
  const [contactSubmitting, setContactSubmitting] = useState<boolean>(false);
  const [contactError, setContactError] = useState<string | null>(null);
  const [contactSuccess, setContactSuccess] = useState<boolean>(false);

  const unreadMessagesCount = useMemo(
    () => contactMessages.filter((m) => m.status === 'new').length,
    [contactMessages]
  );

  const filteredContactMessages = useMemo(() => {
    if (messageFilter === 'all') return contactMessages;
    return contactMessages.filter((m) => m.status === messageFilter);
  }, [contactMessages, messageFilter]);

  const handleModalShare = async () => {
    if (!selectedNews) return;
    await shareContent(selectedNews.title, selectedNews.content, selectedNews.imageUrl, selectedNews.id || selectedNews.link || selectedNews.title);
  };

  useEffect(() => {
    const setMeta = (selector: string, attr: string, val: string) => {
      let el = document.querySelector(selector);
      if (!el) {
        el = document.createElement(selector.startsWith('meta') ? 'meta' : 'link');
        const match = selector.match(/\[([a-zA-Z:-]+)="([^"]+)"\]/);
        if (match) el.setAttribute(match[1], match[2]);
        document.head.appendChild(el);
      }
      el.setAttribute(attr, val);
    };

    if (selectedNews) {
      const articleUrl = `https://www.techhabesha.com.et/?news=${encodeURIComponent(String(selectedNews.id || selectedNews.link || selectedNews.title))}`;
      const articleDesc = selectedNews.metaDescription || (selectedNews.content ? selectedNews.content.slice(0, 160).replace(/\s+/g, ' ') + '...' : selectedNews.title);
      const articleImg = selectedNews.imageUrl || "https://www.techhabesha.com.et/favicon-512.png";

      document.title = `${selectedNews.title} | Tech Habesha`;
      setMeta('meta[name="description"]', 'content', articleDesc);
      setMeta('meta[property="og:title"]', 'content', selectedNews.title);
      setMeta('meta[property="og:description"]', 'content', articleDesc);
      setMeta('meta[property="og:image"]', 'content', articleImg);
      setMeta('meta[property="og:url"]', 'content', articleUrl);
      setMeta('meta[property="og:type"]', 'content', 'article');
      setMeta('meta[name="twitter:title"]', 'content', selectedNews.title);
      setMeta('meta[name="twitter:description"]', 'content', articleDesc);
      setMeta('meta[name="twitter:image"]', 'content', articleImg);
      setMeta('link[rel="canonical"]', 'href', articleUrl);

      // Schema.org NewsArticle structured data for Google Discover
      let scriptLd = document.getElementById('schema-newsarticle') as HTMLScriptElement | null;
      if (!scriptLd) {
        scriptLd = document.createElement('script');
        scriptLd.id = 'schema-newsarticle';
        scriptLd.type = 'application/ld+json';
        document.head.appendChild(scriptLd);
      }
      scriptLd.textContent = JSON.stringify({
        "@context": "https://schema.org",
        "@type": "NewsArticle",
        "headline": selectedNews.title,
        "description": articleDesc,
        "image": [articleImg],
        "datePublished": selectedNews.date,
        "dateModified": selectedNews.date,
        "mainEntityOfPage": {
          "@type": "WebPage",
          "@id": articleUrl
        },
        "author": [{
          "@type": "Organization",
          "name": "Tech Habesha",
          "url": "https://www.techhabesha.com.et/"
        }],
        "publisher": {
          "@type": "Organization",
          "name": "Tech Habesha",
          "logo": {
            "@type": "ImageObject",
            "url": "https://www.techhabesha.com.et/favicon-512.png"
          }
        }
      });

      // Synchronize URL query parameter without full reload
      pendingNewsParamRef.current = null;
      try {
        const url = new URL(window.location.href);
        url.searchParams.set('news', String(selectedNews.id || selectedNews.link || selectedNews.title));
        window.history.replaceState({ newsId: selectedNews.id }, '', url.toString());
      } catch (e) {}

    } else {
      // Do not strip ?news=... or reset canonical while initial deep link is still waiting for articles to load
      if (pendingNewsParamRef.current) {
        const pendingUrl = `https://www.techhabesha.com.et/?news=${encodeURIComponent(pendingNewsParamRef.current)}`;
        setMeta('link[rel="canonical"]', 'href', pendingUrl);
        return;
      }

      document.title = "Tech Habesha";
      const siteDesc = "Tech Habesha is a leading technology news aggregator and community platform based in Ethiopia, delivering the latest global tech trends, startup news, and digital innovations.";
      const siteUrl = "https://www.techhabesha.com.et/";
      const siteImg = "https://www.techhabesha.com.et/favicon-512.png";

      setMeta('meta[name="description"]', 'content', siteDesc);
      setMeta('meta[property="og:title"]', 'content', 'Tech Habesha');
      setMeta('meta[property="og:description"]', 'content', siteDesc);
      setMeta('meta[property="og:image"]', 'content', siteImg);
      setMeta('meta[property="og:url"]', 'content', siteUrl);
      setMeta('meta[property="og:type"]', 'content', 'website');
      setMeta('meta[name="twitter:title"]', 'content', 'Tech Habesha');
      setMeta('meta[name="twitter:description"]', 'content', siteDesc);
      setMeta('meta[name="twitter:image"]', 'content', siteImg);
      setMeta('link[rel="canonical"]', 'href', siteUrl);

      const scriptLd = document.getElementById('schema-newsarticle');
      if (scriptLd) scriptLd.remove();

      try {
        const url = new URL(window.location.href);
        if (url.searchParams.has('news')) {
          url.searchParams.delete('news');
          window.history.replaceState({}, '', url.pathname + (url.search ? url.search : ''));
        }
      } catch (e) {}
    }
  }, [selectedNews]);

  // Support deep links from Google Discover or shared URLs (?news=...)
  useEffect(() => {
    if (displayedNews.length > 0 && !selectedNews) {
      try {
        const params = new URLSearchParams(window.location.search);
        const newsParam = pendingNewsParamRef.current || params.get('news');
        if (newsParam) {
          const found = displayedNews.find(n => 
            String(n.id) === newsParam || 
            String(n.link) === newsParam || 
            String(n.title).toLowerCase() === newsParam.toLowerCase()
          );
          if (found) {
            pendingNewsParamRef.current = null;
            setSelectedNews(found);
          } else if (!loadingNews) {
            pendingNewsParamRef.current = null;
          }
        }
      } catch (e) {}
    }
  }, [displayedNews, loadingNews, selectedNews]);

  useEffect(() => {
    // Handle hash links for AdSense crawlers/direct links
    if (window.location.hash === '#privacy-policy' || window.location.hash === '#privacy') {
      setShowPrivacyPolicy(true);
    }
    if (window.location.hash === '#terms' || window.location.hash === '#tos') {
      setShowTermsOfService(true);
    }
    if (window.location.hash === '#about') {
      setShowAboutUs(true);
    }
    if (window.location.hash === '#contact') {
      setShowContactUs(true);
    }
  }, []);

  useEffect(() => {
    // Record visit
    const recordVisit = async () => {
      const todayDate = new Date().toISOString().split('T')[0];
      const lastVisitDate = localStorage.getItem('lastVisitDate');
      const hasVisitedBefore = localStorage.getItem('hasVisited');

      try {
        if (!hasVisitedBefore) {
          await setDoc(doc(db, "stats", "visits"), {
            count: increment(1)
          }, { merge: true });
          localStorage.setItem('hasVisited', 'true');
        }

        if (lastVisitDate !== todayDate) {
          // Increment daily visit
          await setDoc(doc(db, "stats", `daily_visits_${todayDate}`), {
            count: increment(1)
          }, { merge: true });
          localStorage.setItem('lastVisitDate', todayDate);
        }
      } catch (error) {
        // Silently tolerate offline or transient connection state so app experience is completely unaffected
        console.warn("Notice: could not update stats visits:", error);
      }
    };
    recordVisit();
  }, []);

  useEffect(() => {
    if (isAdmin) {
      const fetchVisits = async () => {
        try {
          const docSnap = await getDoc(doc(db, "stats", "visits"));
          if (docSnap.exists()) {
            setVisits(docSnap.data().count);
          }

          const todayDate = new Date().toISOString().split('T')[0];
          const dailyDocSnap = await getDoc(doc(db, "stats", `daily_visits_${todayDate}`));
          if (dailyDocSnap.exists()) {
            setDailyVisits(dailyDocSnap.data().count);
          } else {
            setDailyVisits(0);
          }
        } catch (error) {
          console.warn("Failed to fetch visits:", error);
        }
      }
      fetchVisits();
    }
  }, [isAdmin]);

  useEffect(() => {
    if (!isAdmin || !user) {
      setContactMessages([]);
      return;
    }

    setLoadingMessages(true);
    const messagesQuery = query(
      collection(db, "contact_messages"),
      orderBy("createdAt", "desc"),
      limit(100)
    );

    const unsubscribe = onSnapshot(
      messagesQuery,
      (snapshot) => {
        const list: ContactMessage[] = snapshot.docs.map((docSnap) => {
          const data = docSnap.data();
          return {
            id: docSnap.id,
            fullName: data.fullName || "Visitor",
            email: data.email || "",
            category: data.category || "General Inquiry",
            message: data.message || "",
            status: data.status || 'new',
            createdAt: data.createdAt?.toDate?.()?.toISOString() || new Date().toISOString(),
            repliedAt: data.repliedAt?.toDate?.()?.toISOString() || undefined,
            adminReplyNote: data.adminReplyNote || undefined,
          };
        });
        setContactMessages(list);
        setLoadingMessages(false);
      },
      (error) => {
        setLoadingMessages(false);
        if (error?.message?.includes("Missing or insufficient permissions")) {
          handleFirestoreError(error, OperationType.LIST, "contact_messages");
        } else {
          console.warn("Notice: could not listen to contact_messages:", error);
        }
      }
    );

    return () => unsubscribe();
  }, [isAdmin, user]);

  const handleContactSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setContactError(null);

    const trimmedName = contactFullName.trim();
    const trimmedEmail = contactEmail.trim();
    const trimmedCategory = contactCategory.trim();
    const trimmedMessage = contactMessage.trim();

    if (trimmedName.length < 2) {
      setContactError("Please enter your full name (at least 2 characters).");
      return;
    }
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(trimmedEmail)) {
      setContactError("Please enter a valid email address.");
      return;
    }
    if (trimmedMessage.length < 5) {
      setContactError("Please write your message in detail (at least 5 characters).");
      return;
    }

    setContactSubmitting(true);
    try {
      await addDoc(collection(db, "contact_messages"), {
        fullName: trimmedName.slice(0, 120),
        email: trimmedEmail.slice(0, 180),
        category: trimmedCategory.slice(0, 100),
        message: trimmedMessage.slice(0, 5000),
        status: "new",
        createdAt: serverTimestamp(),
      });
      setContactSuccess(true);
      setContactFullName("");
      setContactEmail("");
      setContactCategory(CONTACT_CATEGORIES[0].value);
      setContactMessage("");
    } catch (error: any) {
      if (error?.message?.includes("Missing or insufficient permissions")) {
        try {
          handleFirestoreError(error, OperationType.CREATE, "contact_messages");
        } catch (wrappedErr) {
          console.error(wrappedErr);
        }
      }
      setContactError("Could not send message right now. Please check your internet connection or email us directly at gashaw7abi@gmail.com.");
    } finally {
      setContactSubmitting(false);
    }
  };

  const handleMarkMessageRead = async (msgId: string) => {
    if (!isAdmin) return;
    try {
      await updateDoc(doc(db, "contact_messages", msgId), {
        status: "read",
      });
    } catch (error: any) {
      if (error?.message?.includes("Missing or insufficient permissions")) {
        handleFirestoreError(error, OperationType.UPDATE, `contact_messages/${msgId}`);
      } else {
        console.warn("Notice: failed to mark message as read:", error);
      }
    }
  };

  const handleReplyViaEmail = async (msg: ContactMessage, customReplyText?: string) => {
    const replyText = (customReplyText ?? replyDrafts[msg.id] ?? "").trim();
    const subject = `Re: [${msg.category}] Tech Habesha`;
    const body = replyText
      ? `${replyText}\n\n---\nOn ${new Date(msg.createdAt).toLocaleString()}, ${msg.fullName} <${msg.email}> wrote:\n${msg.message}`
      : `Hello ${msg.fullName},\n\nThank you for reaching out to Tech Habesha regarding "${msg.category}".\n\n\n\nBest regards,\nTech Habesha Editorial Team\nhttps://www.techhabesha.com.et\n\n---\nOriginal message:\n${msg.message}`;

    const mailtoHref = `mailto:${encodeURIComponent(msg.email)}?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(body)}`;
    const anchor = document.createElement("a");
    anchor.href = mailtoHref;
    document.body.appendChild(anchor);
    anchor.click();
    document.body.removeChild(anchor);

    if (isAdmin) {
      try {
        await updateDoc(doc(db, "contact_messages", msg.id), {
          status: "replied",
          repliedAt: serverTimestamp(),
          adminReplyNote: (replyText || "Replied via email app").slice(0, 2000),
        });
        setReplyingId(null);
      } catch (error: any) {
        if (error?.message?.includes("Missing or insufficient permissions")) {
          handleFirestoreError(error, OperationType.UPDATE, `contact_messages/${msg.id}`);
        } else {
          console.warn("Notice: failed to update message status:", error);
        }
      }
    }
  };

  const handleDeleteContactMessage = async (msgId: string) => {
    if (!isAdmin) return;
    try {
      await deleteDoc(doc(db, "contact_messages", msgId));
    } catch (error: any) {
      if (error?.message?.includes("Missing or insufficient permissions")) {
        handleFirestoreError(error, OperationType.DELETE, `contact_messages/${msgId}`);
      } else {
        console.warn("Notice: failed to delete message:", error);
      }
    }
  };

  const handleCopySenderEmail = async (msgId: string, email: string) => {
    try {
      await navigator.clipboard.writeText(email);
      setCopiedEmailId(msgId);
      setTimeout(() => setCopiedEmailId(null), 2000);
    } catch (e) {}
  };

  const handleDeleteNews = async (id: string, isCustom?: boolean) => {
    if (!isAdmin) return;
    if (!isCustom) {
      console.warn("You cannot delete imported RSS feed news.");
      return;
    }
    
    try {
      await deleteDoc(doc(db, "custom_news", id));
      setSelectedNews(null);
      fetchUpdatedNews();
    } catch (error) {
      console.error("Error deleting news:", error);
    }
  };

  const fetchClientSideNews = async (): Promise<NewsItem[]> => {
    let combined: NewsItem[] = [];

    // RSS via public rss2json API (TechCrunch, The Verge, Engadget, Ars Technica, Wired AI/Science)
    const rssFeeds = [
      "https://techcrunch.com/feed/",
      "https://www.theverge.com/rss/index.xml",
      "https://www.engadget.com/rss.xml",
      "https://feeds.arstechnica.com/arstechnica/technology-lab",
      "https://www.wired.com/feed/tag/ai/latest/rss"
    ];

    for (const feed of rssFeeds) {
      try {
        const controller = new AbortController();
        const timeoutId = setTimeout(() => controller.abort(), 8000);
        const res = await fetch(`https://api.rss2json.com/v1/api.json?rss_url=${encodeURIComponent(feed)}`, { signal: controller.signal });
        clearTimeout(timeoutId);
        
        if (res.ok) {
          const data = await res.json();
          if (data.status === 'ok' && data.items) {
            const feedNews = data.items.map((item: any) => ({
              id: item.guid || item.link || Math.random().toString(),
              title: item.title,
              source: "Tech Habesha",
              date: item.pubDate || new Date().toISOString(),
              content: item.description?.replace(/<[^>]+>/g, '').trim(),
              link: item.link,
              imageUrl: item.thumbnail || item.enclosure?.link || undefined
            }));
            combined = combined.concat(feedNews);
          }
        }
      } catch (e) { console.warn("RSS fetch failed:", e); }
    }
    
    return deduplicateNewsItems(combined);
  };

  const fetchUpdatedNews = async () => {
    try {
      // 1. Fetch Firestore custom news (with 4s timeout and REST fallback)
      const firestorePromise = (async (): Promise<NewsItem[]> => {
        try {
          const timeoutPromise = new Promise((_, reject) => setTimeout(() => reject(new Error("Firestore timeout")), 4000));
          const q = getDocs(query(collection(db, "custom_news"), orderBy("date", "desc"), limit(50))).catch((e) => {
            console.warn("Firestore query error:", e);
            return null;
          });
          const firestoreRes = await Promise.race([q, timeoutPromise]) as any;
          if (firestoreRes && firestoreRes.docs && firestoreRes.docs.length > 0) {
            return firestoreRes.docs.map((doc: any) => {
              const data = doc.data();
              return {
                id: doc.id,
                title: data.title,
                source: data.source || "Tech Habesha",
                date: data.date?.toDate?.()?.toISOString() || new Date().toISOString(),
                content: data.content,
                metaDescription: data.metaDescription || undefined,
                link: data.link || "",
                imageUrl: data.imageUrl || undefined,
                isCustom: true
              };
            });
          }
        } catch (err) {
          console.warn("Firestore SDK fetch timeout, using REST fallback:", err);
        }

        // Fast HTTPS REST API fallback if Firestore WebChannel is blocked on mobile network
        try {
          const restUrl = `https://firestore.googleapis.com/v1/projects/${firebaseConfig.projectId}/databases/${firebaseConfig.firestoreDatabaseId}/documents:runQuery?key=${firebaseConfig.apiKey}`;
          const res = await fetch(restUrl, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              structuredQuery: {
                from: [{ collectionId: "custom_news" }],
                orderBy: [{ field: { fieldPath: "date" }, direction: "DESCENDING" }],
                limit: 50
              }
            })
          });
          if (res.ok) {
            const rows = await res.json();
            if (Array.isArray(rows)) {
              return rows
                .filter((r: any) => r.document && r.document.fields)
                .map((r: any) => {
                  const d = r.document;
                  const f = d.fields;
                  return {
                    id: d.name.split("/").pop(),
                    title: f.title?.stringValue || "Tech Habesha",
                    source: f.source?.stringValue || "Tech Habesha",
                    date: f.date?.timestampValue || d.createTime || new Date().toISOString(),
                    content: f.content?.stringValue || "",
                    metaDescription: f.metaDescription?.stringValue || undefined,
                    link: f.link?.stringValue || "",
                    imageUrl: f.imageUrl?.stringValue || undefined,
                    isCustom: true
                  };
                });
            }
          }
        } catch (restErr) {
          console.warn("Firestore REST fallback failed:", restErr);
        }
        return [];
      })();

      // 2. Fetch backend/RSS news
      const apiPromise = (async (): Promise<NewsItem[]> => {
        try {
          const controller = new AbortController();
          const timeoutId = setTimeout(() => controller.abort(), 6000);
          const beRes = await fetch("/api/news", { signal: controller.signal });
          clearTimeout(timeoutId);
          
          if (beRes.ok) {
            const data = await beRes.json();
            if (Array.isArray(data) && data.length > 0) {
              return data;
            }
          }
        } catch (err) {
          console.warn("Backend fetch failed, falling back to client-side:", err);
        }
        return fetchClientSideNews();
      })();

      // Concurrently wait for both
      const [customNewsResult, apiNewsResult] = await Promise.allSettled([firestorePromise, apiPromise]);

      let allNews: NewsItem[] = [];

      if (customNewsResult.status === 'fulfilled' && Array.isArray(customNewsResult.value)) {
        allNews = allNews.concat(customNewsResult.value);
      }

      if (apiNewsResult.status === 'fulfilled' && Array.isArray(apiNewsResult.value)) {
        allNews = allNews.concat(apiNewsResult.value);
      }

      if (allNews.length > 0) {
        const cleanList = deduplicateNewsItems(allNews.filter(isCleanNewsItem));
        cleanList.sort((a, b) => new Date(b.date).getTime() - new Date(a.date).getTime());
        setNews(cleanList);
        try {
          localStorage.setItem('cached_tech_news_v6', JSON.stringify(cleanList.slice(0, 100)));
          localStorage.removeItem('cached_tech_news_v5');
          localStorage.removeItem('cached_tech_news_v4');
          localStorage.removeItem('cached_tech_news_v3');
          localStorage.removeItem('cached_tech_news_v2');
          localStorage.removeItem('cached_tech_news_v1');
        } catch (e) {
          console.warn("Failed to cache news to localStorage:", e);
        }
      }
    } catch (error) {
      console.warn("Notice: could not refresh latest news:", error);
    } finally {
      setLoadingNews(false);
    }
  };

  const getAuthErrorMessage = (error: any) => {
    const code = error?.code || "";
    const msg = error?.message || "";
    const host = window.location.hostname;

    if (code === "auth/unauthorized-domain") {
      return `ይህ ዶሜን (${host}) በ Firebase Auth 'Authorized domains' ዝርዝር ውስጥ አልተፈቀደም።\n\nመፍትሔ፦ በ Firebase Console -> Authentication -> Settings -> Authorized domains ውስጥ '${host}' እና 'www.${host.replace('www.', '')}' መካተታቸውን ያረጋግጡ።`;
    }
    if (code === "auth/operation-not-allowed") {
      return "በ Firebase Console ውስጥ 'Google' Sign-in አልበራም (Disabled)።\n\nመፍትሔ፦ Firebase Console -> Authentication -> Sign-in method ገብተው Google Provider ን ያብሩ (Enable)።";
    }
    if (code === "auth/popup-blocked") {
      return "የብራውዘር ፖፕአፕ (Popup) ታግዷል። እባክዎ ብራውዘርዎ ፖፕአፕ እንዲከፍት ፍቃድ ይስጡ ወይም ከስር ያለውን 'በቀጥታ ሞክር (Redirect)' የሚለውን ይጫኑ።";
    }
    if (code === "auth/popup-closed-by-user") {
      return "የመግቢያ መስኮቱ ሳይጠናቀቅ ተዘግቷል። እባክዎ ደግመው ይሞክሩ።";
    }
    if (code === "auth/network-request-failed") {
      return "የኢንተርኔት ግንኙነት ችግር ተፈጥሯል፤ እባክዎ ኔትወርክዎን ፈትሸው እንደገና ይሞክሩ።";
    }
    return msg || code || "የመግባት ሂደት አልተሳካም። እባክዎ ደግመው ይሞክሩ።";
  };

  useEffect(() => {
    fetchUpdatedNews();

    // Catch any redirect sign-in result (mobile flow)
    getRedirectResult(auth)
      .then((result) => {
        if (result?.user) {
          setUser(result.user);
        }
      })
      .catch((error) => {
        console.error("Redirect login error:", error);
        setLoginError(getAuthErrorMessage(error));
      });

    const unsubscribe = onAuthStateChanged(auth, (currentUser) => {
      setUser(currentUser);
    });

    return () => unsubscribe();
  }, []);

  const handleLogin = async () => {
    setLoginError(null);
    setLoggingIn(true);
    try {
      await signInWithPopup(auth, googleProvider);
    } catch (error: any) {
      console.error("Login popup failed:", error);
      // If popup was blocked or closed on mobile, try redirect flow
      if (
        error.code === "auth/popup-blocked" ||
        error.code === "auth/popup-closed-by-user" ||
        error.code === "auth/cancelled-popup-request" ||
        /Android|iPhone|iPad|iPod|Mobile/i.test(navigator.userAgent)
      ) {
        try {
          await signInWithRedirect(auth, googleProvider);
          return;
        } catch (redirectErr: any) {
          console.error("Redirect login failed:", redirectErr);
          setLoginError(getAuthErrorMessage(redirectErr));
        }
      } else {
        setLoginError(getAuthErrorMessage(error));
      }
    } finally {
      setLoggingIn(false);
    }
  };

  const handleLogout = async () => {
    try {
      await signOut(auth);
    } catch (error) {
      console.error("Logout failed:", error);
    }
  };

  const fadeIn = {
    initial: { opacity: 0, y: 20 },
    animate: { opacity: 1, y: 0 },
    transition: { duration: 0.6 }
  };

  return (
    <div className="min-h-screen bg-slate-950 text-slate-50 font-sans selection:bg-emerald-500/30">
      {/* Login Error Modal */}
      {loginError && (
        <div className="fixed inset-0 z-[100] bg-black/80 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="bg-slate-900 border border-rose-500/50 rounded-2xl max-w-lg w-full p-6 shadow-2xl relative animate-in fade-in duration-200">
            <div className="flex items-start gap-4">
              <div className="p-3 bg-rose-500/10 rounded-xl text-rose-400 shrink-0 border border-rose-500/20">
                <AlertTriangle className="w-6 h-6" />
              </div>
              <div className="flex-1">
                <h3 className="text-lg font-bold text-white mb-2">የመግባት ስህተት (Login Error)</h3>
                <p className="text-sm text-slate-300 leading-relaxed whitespace-pre-line mb-6">
                  {loginError}
                </p>
                <div className="flex flex-wrap gap-2.5 justify-end">
                  <button
                    onClick={() => setLoginError(null)}
                    className="bg-slate-800 hover:bg-slate-700 text-slate-200 px-4 py-2 rounded-xl text-xs font-semibold transition-colors cursor-pointer"
                  >
                    እሺ ዝጋ (Close)
                  </button>
                  <button
                    onClick={() => {
                      setLoginError(null);
                      signInWithRedirect(auth, googleProvider).catch((e) => setLoginError(getAuthErrorMessage(e)));
                    }}
                    className="bg-emerald-500 hover:bg-emerald-600 text-slate-950 font-bold px-4 py-2 rounded-xl text-xs transition-colors cursor-pointer"
                  >
                    በቀጥታ ሞክር (Redirect Login)
                  </button>
                </div>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Navigation */}
      <nav className="fixed top-0 w-full z-50 bg-slate-950/80 backdrop-blur-md border-b border-slate-800 transition-all duration-300">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8">
          <div className="flex items-center justify-between h-16">
            <a href="/" className="flex items-center gap-2">
              <img src={techLogo} alt="Tech Habesha" className="w-10 h-10 rounded-full object-cover border border-slate-800" />
              <h1 className="font-bold text-xl tracking-tight uppercase m-0">Tech <span className="text-emerald-500">Habesha</span></h1>
            </a>
            
            <div className="hidden md:flex space-x-8">
              <a href="#about" className="text-sm font-medium text-slate-300 hover:text-emerald-400 transition-colors">About</a>
              <a href="#services" className="text-sm font-medium text-slate-300 hover:text-emerald-400 transition-colors">Services</a>
              <a href="#news" className="text-sm font-medium text-slate-300 hover:text-emerald-400 transition-colors">News</a>
              <a href="#community" className="text-sm font-medium text-slate-300 hover:text-emerald-400 transition-colors">Community</a>
              <a href="#contact" className="text-sm font-medium text-slate-300 hover:text-emerald-400 transition-colors">Contact</a>
            </div>

            <div className="hidden md:flex items-center gap-4">
              {isAdmin && (
                <>
                  <div className="text-slate-400 text-sm flex items-center gap-3 bg-slate-900 px-3 py-1.5 rounded-full border border-slate-800">
                    <div className="flex items-center gap-1.5" title="Total Visits">
                      <span className="w-2 h-2 rounded-full bg-emerald-500 animate-pulse"></span>
                      {visits !== null ? visits : '...'} Total
                    </div>
                    <div className="w-px h-3 bg-slate-700"></div>
                    <div className="flex items-center gap-1.5" title="Today's Visits">
                      <span className="w-2 h-2 rounded-full bg-blue-500 animate-pulse"></span>
                      {dailyVisits !== null ? dailyVisits : '...'} Today
                    </div>
                  </div>
                  <button 
                    onClick={() => { setAdminTab('messages'); setShowAdminModal(true); }}
                    className="relative bg-slate-800 hover:bg-slate-700 text-slate-200 px-3.5 py-2 rounded-full font-medium transition-colors flex items-center gap-2 text-sm border border-slate-700 cursor-pointer"
                    title="Admin Messages Inbox"
                  >
                    <Inbox className="w-4 h-4 text-emerald-400" />
                    <span>Inbox</span>
                    {unreadMessagesCount > 0 && (
                      <span className="bg-emerald-500 text-slate-950 text-xs font-bold px-1.5 py-0.5 rounded-full leading-none">
                        {unreadMessagesCount}
                      </span>
                    )}
                  </button>
                  <button 
                    onClick={() => { setAdminTab('post'); setShowAdminModal(true); }}
                    className="bg-slate-800 hover:bg-slate-700 text-emerald-400 px-4 py-2 rounded-full font-medium transition-colors flex items-center gap-2 text-sm border border-slate-700 cursor-pointer"
                  >
                    <PlusCircle className="w-4 h-4" /> Post News
                  </button>
                </>
              )}
              {user ? (
                <div className="flex items-center gap-3">
                  <span className={`text-xs px-2.5 py-1 rounded-full border truncate max-w-[170px] ${
                    isAdmin 
                      ? 'bg-emerald-500/10 border-emerald-500/30 text-emerald-300 font-semibold' 
                      : 'bg-slate-900 border-slate-800 text-slate-400'
                  }`} title={user.email || ""}>
                    {isAdmin ? 'Admin: ' : ''}{user.email}
                  </span>
                  <button 
                    onClick={handleLogout}
                    className="text-slate-400 hover:text-rose-400 flex items-center gap-2 text-sm transition-colors cursor-pointer"
                  >
                    <LogOut className="w-4 h-4" /> Logout
                  </button>
                </div>
              ) : (
                <button 
                  onClick={handleLogin}
                  disabled={loggingIn}
                  className="text-slate-400 hover:text-emerald-400 text-sm font-medium transition-colors cursor-pointer disabled:opacity-50"
                >
                  {loggingIn ? "በመግባት ላይ..." : "Admin Login"}
                </button>
              )}
            </div>

            <div className="flex md:hidden items-center justify-end flex-shrink-0 z-[60] ml-auto">
              <button 
                onClick={() => setIsMenuOpen(!isMenuOpen)} 
                className="text-slate-200 hover:text-white p-2 rounded-lg bg-slate-800/50 hover:bg-slate-700/50 border border-slate-700/50 cursor-pointer transition-all active:scale-95"
                aria-label="Toggle menu"
              >
                {isMenuOpen ? <X className="w-6 h-6" /> : <Menu className="w-6 h-6" />}
              </button>
            </div>
          </div>
        </div>

        {/* Mobile menu */}
        {isMenuOpen && (
          <div className="md:hidden bg-slate-900 border-b border-slate-800">
            <div className="px-4 py-4 space-y-4">
              <a href="#about" className="block text-sm font-medium text-slate-300 hover:text-emerald-400">About</a>
              <a href="#services" className="block text-sm font-medium text-slate-300 hover:text-emerald-400">Services</a>
              <a href="#news" className="block text-sm font-medium text-slate-300 hover:text-emerald-400">News</a>
              <a href="#community" className="block text-sm font-medium text-slate-300 hover:text-emerald-400">Community</a>
              <a href="#contact" className="block text-sm font-medium text-slate-300 hover:text-emerald-400">Contact</a>
              
              <div className="pt-4 border-t border-slate-800 mt-4">
                {isAdmin && (
                  <>
                    <div className="flex justify-center mb-3">
                      <div className="text-slate-400 text-sm flex items-center gap-3 bg-slate-900 px-3 py-1.5 rounded-full border border-slate-800">
                        <div className="flex items-center gap-1.5">
                          <span className="w-2 h-2 rounded-full bg-emerald-500 animate-pulse"></span>
                          {visits !== null ? visits : '...'} Total
                        </div>
                        <div className="w-px h-3 bg-slate-700"></div>
                        <div className="flex items-center gap-1.5">
                          <span className="w-2 h-2 rounded-full bg-blue-500 animate-pulse"></span>
                          {dailyVisits !== null ? dailyVisits : '...'} Today
                        </div>
                      </div>
                    </div>
                    <div className="grid grid-cols-2 gap-2 mb-3">
                      <button 
                        onClick={() => { setAdminTab('messages'); setShowAdminModal(true); setIsMenuOpen(false); }}
                        className="w-full bg-slate-800 text-slate-200 px-3 py-2 rounded-md font-medium cursor-pointer flex justify-center items-center gap-2 border border-slate-700 text-sm"
                      >
                        <Inbox className="w-4 h-4 text-emerald-400" />
                        <span>Inbox</span>
                        {unreadMessagesCount > 0 && (
                          <span className="bg-emerald-500 text-slate-950 text-xs font-bold px-1.5 py-0.5 rounded-full leading-none">
                            {unreadMessagesCount}
                          </span>
                        )}
                      </button>
                      <button 
                        onClick={() => { setAdminTab('post'); setShowAdminModal(true); setIsMenuOpen(false); }}
                        className="w-full bg-slate-800 text-emerald-400 px-3 py-2 rounded-md font-medium cursor-pointer flex justify-center items-center gap-2 border border-slate-700 text-sm"
                      >
                        <PlusCircle className="w-4 h-4" /> Post News
                      </button>
                    </div>
                  </>
                )}
                <a href="https://t.me/TechHabeshas" target="_blank" rel="noopener noreferrer" className="w-full bg-[#2AABEE] hover:bg-[#229ED9] text-white px-5 py-2 rounded-md font-medium cursor-pointer mb-3 flex items-center justify-center gap-2 transition-colors">
                  <Send className="w-4 h-4" /> Join Telegram
                </a>
                {user ? (
                   <div className="space-y-2 mb-2">
                     <div className={`text-center text-xs py-1.5 px-3 rounded-lg border truncate ${
                       isAdmin 
                         ? 'bg-emerald-500/10 border-emerald-500/30 text-emerald-300 font-medium' 
                         : 'bg-slate-900 border-slate-800 text-slate-400'
                     }`}>
                       {isAdmin ? 'Admin: ' : ''}{user.email}
                     </div>
                     <button onClick={handleLogout} className="w-full text-center text-rose-400 hover:text-rose-300 py-1.5 font-medium cursor-pointer">Logout</button>
                   </div>
                ) : (
                   <button 
                     onClick={handleLogin} 
                     disabled={loggingIn}
                     className="w-full text-center text-slate-400 hover:text-emerald-400 py-2 disabled:opacity-50 font-medium"
                   >
                     {loggingIn ? "በመግባት ላይ..." : "Admin Login"}
                   </button>
                )}
              </div>
            </div>
          </div>
        )}
      </nav>

      {/* News Section (API Data) */}
      <section id="news" className="pt-20 pb-12 md:pb-20 border-b border-slate-800">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8">
          <div className="flex flex-col md:flex-row justify-between items-start md:items-end pb-5 mb-8 md:mb-10 border-b border-slate-800/80 gap-2">
            <div>
              <h2 className="text-3xl md:text-4xl font-bold mb-1.5 tracking-tight">Latest Tech News</h2>
              <p className="text-emerald-400 font-medium text-base md:text-lg">ትኩስ የቴክኖሎጂ ዜናዎች</p>
            </div>
            {displayedNews.length > 0 && (
              <p className="hidden md:block text-sm text-slate-500 tabular-nums">
                {displayedNews.length} {displayedNews.length === 1 ? "article" : "articles"}
              </p>
            )}
          </div>
          
          {displayedNews.length > 0 ? (
            (() => {
              const featuredItem = displayedNews[0];
              const sideItems = displayedNews.slice(1, 5);
              const gridItems = displayedNews.slice(5);

              return (
                <div className="space-y-0 lg:space-y-10 -mx-4 sm:mx-0 bg-[#0d131f] lg:bg-transparent">
                  {/* Tier 1: Lead Story + Compact Side Headlines on PC */}
                  <div className={`grid grid-cols-1 gap-0 lg:gap-7 items-stretch ${sideItems.length > 0 ? 'lg:grid-cols-12' : ''}`}>
                    <div className={sideItems.length > 0 ? 'lg:col-span-7 flex flex-col' : 'flex flex-col'}>
                      <NewsCard
                        key={`lead-${featuredItem.id || featuredItem.link || '0'}`}
                        item={featuredItem}
                        variant={sideItems.length > 0 ? "lead" : "hero-wide"}
                        onClick={() => setSelectedNews(featuredItem)}
                      />
                    </div>
                    {sideItems.length > 0 && (
                      <div className="lg:col-span-5 flex flex-col lg:bg-slate-900/35 lg:border lg:border-slate-800 lg:rounded-2xl lg:overflow-hidden lg:divide-y lg:divide-slate-800/80">
                        {sideItems.map((item, index) => (
                          <NewsCard
                            key={`side-${item.id || item.link || index}`}
                            item={item}
                            variant="compact"
                            onClick={() => setSelectedNews(item)}
                          />
                        ))}
                      </div>
                    )}
                  </div>

                  {/* Tier 2: Balanced 3-Column News Grid on PC */}
                  {gridItems.length > 0 && (
                    <div className="lg:pt-2">
                      <div className="hidden lg:flex items-center justify-between pb-4 mb-6 border-b border-slate-800/70">
                        <h3 className="text-lg font-semibold text-slate-200 tracking-tight">More Stories</h3>
                        <span className="text-sm text-slate-500">ተጨማሪ ዜናዎች</span>
                      </div>
                      <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-0 md:gap-6">
                        {gridItems.map((item, index) => (
                          <NewsCard
                            key={`${item.id || item.link || 'item'}-${index + 5}`}
                            item={item}
                            variant="grid"
                            onClick={() => setSelectedNews(item)}
                          />
                        ))}
                      </div>
                    </div>
                  )}
                </div>
              );
            })()
          ) : loadingNews ? (
            <div className="space-y-0 lg:space-y-10 -mx-4 sm:mx-0 bg-[#0d131f] lg:bg-transparent">
              <div className="grid grid-cols-1 lg:grid-cols-12 gap-0 lg:gap-7 items-stretch">
                <div className="lg:col-span-7">
                  <NewsSkeletonCard variant="lead" />
                </div>
                <div className="hidden lg:flex lg:col-span-5 flex-col bg-slate-900/35 border border-slate-800 rounded-2xl overflow-hidden divide-y divide-slate-800/80">
                  {[...Array(4)].map((_, i) => (
                    <NewsSkeletonCard key={`sk-side-${i}`} variant="compact" />
                  ))}
                </div>
              </div>
              <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-0 md:gap-6">
                {[...Array(3)].map((_, i) => (
                  <NewsSkeletonCard key={`sk-grid-${i}`} variant="grid" />
                ))}
              </div>
            </div>
          ) : (
            <div className="text-center py-12 bg-slate-900/50 rounded-2xl border border-slate-800 text-slate-400">
              <p>No news available right now.</p>
            </div>
          )}
          
          <div className="mt-10">
            <GoogleAdPlaceholder slot="news-bottom" />
          </div>
        </div>
      </section>

      {/* Features Section */}
      <section id="services" className="py-12 md:py-16 bg-slate-900 border-y border-slate-800">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8">
          <div className="text-center mb-16">
            <h2 className="text-3xl font-bold mb-4">What We Do</h2>
            <p className="text-slate-400 max-w-2xl mx-auto">We provide the resources, network, and platforms needed to accelerate technology adoption and creation in our region.</p>
          </div>

          <div className="grid md:grid-cols-3 gap-8">
            <FeatureCard 
              icon={<Code className="w-8 h-8 text-emerald-400" />}
              title="Workshops & Coding"
              description="Hands-on learning sessions covering the latest web, mobile, and AI technologies."
            />
            <FeatureCard 
              icon={<Users className="w-8 h-8 text-cyan-400" />}
              title="Community Network"
              description="Connect with like-minded individuals, find mentors, and collaborate on open-source projects."
            />
            <FeatureCard 
              icon={<Newspaper className="w-8 h-8 text-yellow-400" />}
              title="Tech Insights"
              description="Stay updated with the latest in Ethiopian tech startup news, trends, and market analysis."
            />
          </div>
        </div>
      </section>

      {/* Stats/Highlight Section */}
      <section id="about" className="py-12 md:py-16 border-b border-slate-800 overflow-hidden">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8">
          <div className="bg-gradient-to-br from-slate-900 to-slate-800 rounded-3xl p-8 md:p-16 border border-slate-700 flex flex-col md:flex-row items-center justify-between gap-12 relative overflow-hidden">
            <div className="absolute -top-32 -right-32 w-96 h-96 bg-emerald-500/10 blur-[100px] rounded-full pointer-events-none"></div>
            <div className="md:w-1/2 relative z-10">
              <h2 className="text-3xl md:text-4xl font-bold mb-6">Bridging the Gap Between Talent and Opportunity</h2>
              <p className="text-slate-400 mb-8">
                Our mission is to cultivate world-class tech talent locally. By providing access to mentorship, tools, and a thriving ecosystem, we are shaping the next generation of tech leaders.
              </p>
              <ul className="space-y-4">
                <ListItem text="Over 5,000+ active members" />
                <ListItem text="Monthly hackathons and meetups" />
                <ListItem text="Partnerships with leading tech companies" />
              </ul>
            </div>
            <div className="md:w-1/2 grid grid-cols-2 gap-4 relative z-10">
              <StatBox number="5K+" label="Members" />
              <StatBox number="50+" label="Events Hosted" />
              <StatBox number="20+" label="Partners" />
              <StatBox number="100+" label="Projects Launched" />
            </div>
          </div>
        </div>
      </section>

      {/* Community / Events Section */}
      <section id="community" className="py-12 md:py-16 bg-slate-950 border-b border-slate-800">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8">
          <div className="flex flex-col md:flex-row justify-between items-start md:items-end mb-12">
            <div>
              <h2 className="text-3xl md:text-4xl font-bold mb-2">Upcoming Events</h2>
              <p className="text-emerald-400 font-medium text-lg">ቀጣይ ሁነቶች</p>
            </div>
            <button className="text-slate-300 hover:text-emerald-400 transition-colors flex items-center gap-2 mt-6 md:mt-0 cursor-pointer font-medium">
              View All Events <ChevronRight className="w-4 h-4" />
            </button>
          </div>
          
          <div className="grid md:grid-cols-2 gap-6">
            <EventCard 
              date="OCT 15"
              title="Addis Tech Summit 2026"
              location="Skylight Hotel, Addis Ababa"
              tags={["Conference", "Networking"]}
            />
            <EventCard 
              date="NOV 02"
              title="Habesha Hacks: AI Edition"
              location="Virtual Event / Discord"
              tags={["Hackathon", "AI/ML"]}
            />
          </div>
        </div>
      </section>

      {/* CTA Section */}
      <section id="contact" className="py-16 md:py-20 text-center px-4 relative overflow-hidden">
        <div className="absolute inset-0 bg-emerald-500/5 blur-[100px] rounded-full pointer-events-none"></div>
        <div className="max-w-3xl mx-auto relative z-10">
          <Globe className="w-16 h-16 text-emerald-500 mx-auto mb-6" />
          <h2 className="text-4xl font-bold mb-2">Ready to make an impact?</h2>
          <h3 className="text-xl font-medium text-emerald-400 mb-6">አብረውን ይስሩ</h3>
          <p className="text-lg text-slate-400 mb-10 leading-relaxed">
            Join Tech Habesha today and start building the solutions of tomorrow. <br className="hidden md:block" />
            Subscribe to our newsletter for community updates.
          </p>
          
          <form className="flex flex-col sm:flex-row gap-3 justify-center max-w-lg mx-auto" onSubmit={(e) => e.preventDefault()}>
            <input 
              type="email" 
              placeholder="Enter your email address" 
              className="bg-slate-900 border border-slate-700 text-slate-100 px-6 py-4 rounded-full flex-grow focus:outline-none focus:border-emerald-500 focus:ring-1 focus:ring-emerald-500 transition-all placeholder:text-slate-500"
              required
            />
            <button type="submit" className="bg-emerald-500 text-slate-950 hover:bg-emerald-400 px-8 py-4 rounded-full font-bold text-lg transition-all transform hover:scale-105 cursor-pointer flex items-center justify-center shadow-[0_0_20px_rgba(16,185,129,0.2)]">
              Subscribe
            </button>
          </form>

          <div className="mt-8">
            <button
              type="button"
              onClick={() => {
                setContactSuccess(false);
                setContactError(null);
                setShowContactUs(true);
              }}
              className="inline-flex items-center gap-2 px-6 py-3 rounded-full bg-slate-900 hover:bg-slate-800 border border-slate-700 hover:border-emerald-500/50 text-slate-200 hover:text-emerald-400 font-medium transition-all cursor-pointer text-sm"
            >
              <Mail className="w-4 h-4 text-emerald-400" />
              Contact Editorial Desk & Send Inquiry
            </button>
          </div>
        </div>
      </section>

      {/* Footer */}
      <footer className="bg-slate-950 border-t border-slate-800 py-12">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 flex flex-col md:flex-row justify-between items-center gap-6">
          <div className="flex items-center gap-2">
            <img src={techLogo} alt="Tech Habesha Logo" className="w-8 h-8 rounded-full object-cover border border-slate-800" />
            <span className="font-bold tracking-tight">TECH <span className="text-emerald-500">HABESHA</span></span>
          </div>
          
          <div className="flex gap-6 text-sm text-slate-400">
            <a href="#privacy" onClick={(e) => { e.preventDefault(); window.location.hash = 'privacy'; setShowPrivacyPolicy(true); }} className="hover:text-emerald-400 inline-block">Privacy Policy</a>
            <a href="#terms" onClick={(e) => { e.preventDefault(); window.location.hash = 'terms'; setShowTermsOfService(true); }} className="hover:text-emerald-400 inline-block">Terms of Service</a>
            <a href="#contact" onClick={(e) => { e.preventDefault(); window.location.hash = 'contact'; setShowContactUs(true); }} className="hover:text-emerald-400 inline-block">Contact Us</a>
            <a href="#about" onClick={(e) => { e.preventDefault(); window.location.hash = 'about'; setShowAboutUs(true); }} className="hover:text-emerald-400 inline-block">About Us</a>
          </div>

          <div className="flex gap-4">
            <a href="https://x.com/Techhabeshas" target="_blank" rel="noopener noreferrer" className="text-slate-400 hover:text-[#1DA1F2] transition-colors cursor-pointer" title="X/Twitter">
              <Twitter className="w-5 h-5" />
            </a>
            <a href="https://www.youtube.com/@TechHabeshas" target="_blank" rel="noopener noreferrer" className="text-slate-400 hover:text-[#FF0000] transition-colors cursor-pointer" title="YouTube">
              <Youtube className="w-5 h-5" />
            </a>
            <a href="https://www.facebook.com/techhabesha" target="_blank" rel="noopener noreferrer" className="text-slate-400 hover:text-[#1877F2] transition-colors cursor-pointer" title="Facebook">
              <Facebook className="w-5 h-5" />
            </a>
            <a href="https://t.me/TechHabeshas" target="_blank" rel="noopener noreferrer" className="text-slate-400 hover:text-[#0088cc] transition-colors cursor-pointer" title="Telegram Channel">
              <Send className="w-5 h-5 mx-0.5" />
            </a>
            <a href="https://t.me/TechHabeshas_bot" target="_blank" rel="noopener noreferrer" className="text-slate-400 hover:text-[#0088cc] transition-colors cursor-pointer" title="Telegram Bot">
              <span className="flex items-center gap-1 font-medium text-xs border border-current rounded-md px-1.5 py-0.5">BOT</span>
            </a>
            <a href="https://tiktok.com/@techhabeshas" target="_blank" rel="noopener noreferrer" className="text-slate-400 hover:text-white transition-colors cursor-pointer" title="TikTok">
              {/* Custom TikTok SVG */}
              <svg xmlns="http://www.w3.org/2000/svg" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className="w-5 h-5">
                <path d="M9 12a4 4 0 1 0 4 4V4a5 5 0 0 0 5 5"/>
              </svg>
            </a>
          </div>
        </div>
        <div className="text-center text-slate-600 text-sm mt-8">
          © {new Date().getFullYear()} Tech Habesha. All rights reserved.
        </div>
      </footer>

      {/* Modal for Full News reading */}
      {selectedNews && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-950/80 backdrop-blur-sm" onClick={() => setSelectedNews(null)}>
          <div 
            className="bg-slate-900 border border-slate-700 rounded-2xl w-full max-w-4xl max-h-[90vh] flex flex-col shadow-2xl relative"
            onClick={e => e.stopPropagation()}
          >
            <div className="p-5 border-b border-slate-800 flex justify-between items-start gap-4">
              <h3 className="text-xl md:text-2xl font-bold text-slate-100 pr-8 flex-grow">{selectedNews.title}</h3>
              <div className="flex gap-2 shrink-0">
                {isAdmin && selectedNews.isCustom && (
                  <button 
                    onClick={() => handleDeleteNews(String(selectedNews.id), selectedNews.isCustom)} 
                    className="text-rose-400 hover:text-white transition-colors cursor-pointer bg-rose-950/50 hover:bg-rose-900/50 p-2 rounded-full"
                    title="Delete Post"
                  >
                    <Trash2 className="w-5 h-5" />
                  </button>
                )}
                <button 
                  onClick={handleModalShare} 
                  className="text-slate-400 hover:text-emerald-400 transition-colors cursor-pointer bg-slate-800 p-2 rounded-full"
                  title="Share to social media"
                >
                  <Share2 className="w-5 h-5" />
                </button>
                <button onClick={() => setSelectedNews(null)} className="text-slate-400 hover:text-white transition-colors cursor-pointer bg-slate-800 p-2 rounded-full">
                  <X className="w-5 h-5" />
                </button>
              </div>
            </div>
            
            <div className="flex-grow overflow-hidden bg-slate-950/50 flex flex-col relative rounded-b-2xl">
              <div className="px-6 py-3 flex justify-between items-center bg-slate-900 border-b border-slate-800 shrink-0">
                <div className="flex gap-4">
                  <span className="text-sm font-medium text-emerald-400 bg-emerald-500/10 px-3 py-1 rounded-md">
                    TECH HABESHA
                  </span>
                  <span className="text-sm text-slate-400 py-1 font-medium">
                    {new Date(selectedNews.date).toLocaleDateString('en-US', { month: 'long', day: 'numeric', year: 'numeric' })}
                  </span>
                </div>
                
              </div>

              <div className="p-6 md:p-8 flex flex-col flex-grow bg-slate-950 overflow-y-auto rounded-b-2xl">
                {selectedNews.imageUrl && (
                  <div className="mb-6 rounded-2xl overflow-hidden bg-slate-900/90 border border-slate-800 flex items-center justify-center p-2">
                    <img 
                      src={decodeImageUrl(selectedNews.imageUrl)} 
                      alt={selectedNews.title} 
                      referrerPolicy="no-referrer"
                      className="w-full h-auto max-h-[500px] object-contain rounded-xl shadow-2xl"
                    />
                  </div>
                )}
                <div className="text-slate-300 text-lg leading-relaxed whitespace-pre-wrap flex-grow">
                  {parseLinks(selectedNews.content)}
                </div>
              </div>
            </div>
          </div>
        </div>
      )}
      {/* Admin Dashboard Modal (Inbox + Post News) */}
      {showAdminModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-950/80 backdrop-blur-sm" onClick={() => setShowAdminModal(false)}>
          <div 
            className="bg-slate-900 border border-slate-700 rounded-2xl w-full max-w-3xl shadow-2xl relative flex flex-col max-h-[90vh]"
            onClick={e => e.stopPropagation()}
          >
            <div className="p-4 sm:p-5 border-b border-slate-800 flex flex-wrap justify-between items-center gap-3">
              <div className="flex items-center gap-2 bg-slate-950 p-1 rounded-xl border border-slate-800">
                <button
                  type="button"
                  onClick={() => setAdminTab('messages')}
                  className={`px-3.5 py-2 rounded-lg text-sm font-semibold flex items-center gap-2 transition-colors cursor-pointer ${
                    adminTab === 'messages'
                      ? 'bg-emerald-500 text-slate-950'
                      : 'text-slate-300 hover:text-white'
                  }`}
                >
                  <Inbox className="w-4 h-4" />
                  <span>Messages</span>
                  {unreadMessagesCount > 0 && (
                    <span className={`text-xs font-bold px-1.5 py-0.5 rounded-full leading-none ${
                      adminTab === 'messages'
                        ? 'bg-slate-950 text-emerald-400'
                        : 'bg-emerald-500 text-slate-950'
                    }`}>
                      {unreadMessagesCount}
                    </span>
                  )}
                </button>
                <button
                  type="button"
                  onClick={() => setAdminTab('post')}
                  className={`px-3.5 py-2 rounded-lg text-sm font-semibold flex items-center gap-2 transition-colors cursor-pointer ${
                    adminTab === 'post'
                      ? 'bg-emerald-500 text-slate-950'
                      : 'text-slate-300 hover:text-white'
                  }`}
                >
                  <PlusCircle className="w-4 h-4" />
                  <span>Post News</span>
                </button>
              </div>
              <button onClick={() => setShowAdminModal(false)} className="text-slate-400 hover:text-white transition-colors cursor-pointer bg-slate-800 p-2 rounded-full shrink-0">
                <X className="w-5 h-5" />
              </button>
            </div>

            {adminTab === 'messages' ? (
              <div className="p-4 sm:p-6 overflow-y-auto w-full space-y-4">
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div>
                    <h3 className="text-lg font-bold text-slate-100">Contact Inquiries Inbox</h3>
                    <p className="text-xs text-slate-400">Messages submitted via Contact Us arrive here in real time. Reply directly via email.</p>
                  </div>
                  <div className="flex items-center gap-1.5 bg-slate-950 p-1 rounded-lg border border-slate-800 text-xs">
                    {(['all', 'new', 'replied'] as const).map((filterKey) => (
                      <button
                        key={filterKey}
                        type="button"
                        onClick={() => setMessageFilter(filterKey)}
                        className={`px-3 py-1.5 rounded-md font-medium capitalize transition-colors cursor-pointer ${
                          messageFilter === filterKey
                            ? 'bg-slate-800 text-emerald-400'
                            : 'text-slate-400 hover:text-slate-200'
                        }`}
                      >
                        {filterKey}
                        {filterKey === 'new' && unreadMessagesCount > 0 ? ` (${unreadMessagesCount})` : ''}
                      </button>
                    ))}
                  </div>
                </div>

                {loadingMessages ? (
                  <div className="py-12 flex flex-col items-center justify-center text-slate-400 gap-2">
                    <Loader2 className="w-6 h-6 animate-spin text-emerald-500" />
                    <span className="text-sm">Loading messages...</span>
                  </div>
                ) : filteredContactMessages.length === 0 ? (
                  <div className="py-12 text-center bg-slate-950/60 border border-slate-800 rounded-xl">
                    <Inbox className="w-10 h-10 text-slate-600 mx-auto mb-3" />
                    <p className="text-slate-300 font-medium">No {messageFilter !== 'all' ? messageFilter : ''} messages yet</p>
                    <p className="text-xs text-slate-500 mt-1">New visitor inquiries from Contact Us will appear here.</p>
                  </div>
                ) : (
                  <div className="space-y-4">
                    {filteredContactMessages.map((msg) => (
                      <div
                        key={msg.id}
                        className={`rounded-xl border p-4 sm:p-5 transition-colors ${
                          msg.status === 'new'
                            ? 'bg-slate-950 border-emerald-500/40'
                            : 'bg-slate-950/60 border-slate-800'
                        }`}
                      >
                        <div className="flex flex-wrap items-start justify-between gap-2 mb-3">
                          <div className="space-y-1">
                            <div className="flex flex-wrap items-center gap-2">
                              <span className="font-bold text-slate-100 text-base">{msg.fullName}</span>
                              {msg.status === 'new' && (
                                <span className="text-[11px] font-bold uppercase tracking-wider px-2 py-0.5 rounded-full bg-emerald-500/20 text-emerald-400 border border-emerald-500/30">
                                  New
                                </span>
                              )}
                              {msg.status === 'read' && (
                                <span className="text-[11px] font-bold uppercase tracking-wider px-2 py-0.5 rounded-full bg-slate-800 text-slate-400 border border-slate-700">
                                  Read
                                </span>
                              )}
                              {msg.status === 'replied' && (
                                <span className="text-[11px] font-bold uppercase tracking-wider px-2 py-0.5 rounded-full bg-blue-500/15 text-blue-400 border border-blue-500/30">
                                  Replied
                                </span>
                              )}
                            </div>
                            <div className="flex flex-wrap items-center gap-2 text-xs text-slate-400">
                              <a
                                href={`mailto:${msg.email}`}
                                className="text-emerald-400 hover:underline font-medium"
                              >
                                {msg.email}
                              </a>
                              <button
                                type="button"
                                onClick={() => handleCopySenderEmail(msg.id, msg.email)}
                                className="text-slate-500 hover:text-slate-200 inline-flex items-center gap-1 cursor-pointer"
                                title="Copy email"
                              >
                                {copiedEmailId === msg.id ? <Check className="w-3.5 h-3.5 text-emerald-400" /> : <Copy className="w-3.5 h-3.5" />}
                              </button>
                              <span>·</span>
                              <span>{new Date(msg.createdAt).toLocaleString()}</span>
                            </div>
                          </div>

                          <span className="text-xs font-medium text-emerald-300 bg-emerald-500/10 border border-emerald-500/25 px-2.5 py-1 rounded-lg">
                            {msg.category}
                          </span>
                        </div>

                        <div className="bg-slate-900/70 border border-slate-800/80 rounded-lg p-3.5 text-sm text-slate-200 whitespace-pre-wrap leading-relaxed mb-3">
                          {msg.message}
                        </div>

                        {msg.adminReplyNote && (
                          <div className="mb-3 p-3 rounded-lg bg-blue-500/10 border border-blue-500/20 text-xs text-blue-200">
                            <span className="font-semibold text-blue-300">Reply Note{msg.repliedAt ? ` (${new Date(msg.repliedAt).toLocaleString()})` : ''}: </span>
                            {msg.adminReplyNote}
                          </div>
                        )}

                        {replyingId === msg.id ? (
                          <div className="mt-3 space-y-2.5 bg-slate-900 border border-slate-800 rounded-xl p-3">
                            <label className="block text-xs font-semibold uppercase tracking-wider text-slate-400">
                              Write Email Reply to {msg.email}
                            </label>
                            <textarea
                              rows={3}
                              value={replyDrafts[msg.id] ?? ""}
                              onChange={(e) => setReplyDrafts((prev) => ({ ...prev, [msg.id]: e.target.value }))}
                              placeholder={`Hello ${msg.fullName}, thank you for contacting Tech Habesha...`}
                              className="w-full bg-slate-950 border border-slate-800 rounded-lg px-3 py-2 text-sm text-slate-200 focus:outline-none focus:border-emerald-500"
                            />
                            <div className="flex flex-wrap justify-end gap-2">
                              <button
                                type="button"
                                onClick={() => setReplyingId(null)}
                                className="px-3 py-1.5 rounded-lg text-xs text-slate-300 hover:bg-slate-800 cursor-pointer"
                              >
                                Cancel
                              </button>
                              <button
                                type="button"
                                onClick={() => handleReplyViaEmail(msg)}
                                className="px-4 py-1.5 rounded-lg text-xs font-bold bg-emerald-500 hover:bg-emerald-400 text-slate-950 inline-flex items-center gap-1.5 cursor-pointer"
                              >
                                <Mail className="w-3.5 h-3.5" />
                                Open Email App & Mark Replied
                              </button>
                            </div>
                          </div>
                        ) : (
                          <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
                            <div className="flex flex-wrap items-center gap-2">
                              <button
                                type="button"
                                onClick={() => setReplyingId(msg.id)}
                                className="px-3.5 py-1.5 rounded-lg bg-emerald-500 hover:bg-emerald-400 text-slate-950 text-xs font-bold inline-flex items-center gap-1.5 transition-colors cursor-pointer"
                              >
                                <Reply className="w-3.5 h-3.5" />
                                Reply via Email
                              </button>
                              {msg.status === 'new' && (
                                <button
                                  type="button"
                                  onClick={() => handleMarkMessageRead(msg.id)}
                                  className="px-3 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-200 text-xs font-medium inline-flex items-center gap-1.5 transition-colors cursor-pointer border border-slate-700"
                                >
                                  <Check className="w-3.5 h-3.5 text-emerald-400" />
                                  Mark Read
                                </button>
                              )}
                            </div>
                            <button
                              type="button"
                              onClick={() => handleDeleteContactMessage(msg.id)}
                              className="p-1.5 rounded-lg text-rose-400 hover:text-white hover:bg-rose-900/40 transition-colors cursor-pointer"
                              title="Delete message"
                            >
                              <Trash2 className="w-4 h-4" />
                            </button>
                          </div>
                        )}
                      </div>
                    ))}
                  </div>
                )}
              </div>
            ) : (
              <div className="p-6 overflow-y-auto w-full">
                {adminPostError && (
                  <div className="mb-4 p-3 bg-rose-500/10 border border-rose-500/20 rounded-lg text-rose-400 text-sm flex items-center gap-2">
                    <AlertTriangle className="w-4 h-4 shrink-0" />
                    <span>{adminPostError}</span>
                  </div>
                )}
                <form 
                  onSubmit={async (e) => {
                    e.preventDefault();
                    setAdminPostError(null);
                    setIsPublishing(true);
                    const form = e.target as HTMLFormElement;
                    const title = (form.elements.namedItem("title") as HTMLInputElement).value;
                    const content = (form.elements.namedItem("content") as HTMLTextAreaElement).value;
                    const source = (form.elements.namedItem("source") as HTMLInputElement).value;
                    const link = (form.elements.namedItem("link") as HTMLInputElement).value;
                    const imageUrl = (form.elements.namedItem("imageUrl") as HTMLInputElement).value;
                    const metaDescription = (form.elements.namedItem("metaDescription") as HTMLTextAreaElement).value;
                    
                    try {
                      await addDoc(collection(db, "custom_news"), {
                        title,
                        content,
                        source,
                        link,
                        imageUrl: imageUrl || null,
                        metaDescription: metaDescription || null,
                        date: serverTimestamp(),
                        authorId: user?.uid
                      });
                      
                      form.reset();
                      setShowAdminModal(false);
                      fetchUpdatedNews();
                    } catch (error: any) {
                      console.warn("Notice: could not publish custom news:", error);
                      setAdminPostError(error?.message || "Failed to publish news. Please check connection.");
                    } finally {
                      setIsPublishing(false);
                    }
                  }}
                  className="space-y-4"
                >
                  <div>
                    <label className="block text-sm font-medium text-slate-400 mb-1">Title</label>
                    <input type="text" name="title" required className="w-full bg-slate-950 border border-slate-800 rounded-lg px-4 py-2 text-slate-200 focus:outline-none focus:border-emerald-500" />
                  </div>
                  <div>
                    <label className="block text-sm font-medium text-slate-400 mb-1">Content/Article</label>
                    <textarea name="content" required rows={6} className="w-full bg-slate-950 border border-slate-800 rounded-lg px-4 py-2 text-slate-200 focus:outline-none focus:border-emerald-500"></textarea>
                  </div>
                  <div className="grid grid-cols-2 gap-4">
                    <div>
                      <label className="block text-sm font-medium text-slate-400 mb-1">Source Name</label>
                      <input type="text" name="source" placeholder="e.g. Habesha Tech" defaultValue="Tech Habesha" className="w-full bg-slate-950 border border-slate-800 rounded-lg px-4 py-2 text-slate-200 focus:outline-none focus:border-emerald-500" />
                    </div>
                    <div>
                      <label className="block text-sm font-medium text-slate-400 mb-1">Read More URL (optional)</label>
                      <input type="url" name="link" placeholder="https://" className="w-full bg-slate-950 border border-slate-800 rounded-lg px-4 py-2 text-slate-200 focus:outline-none focus:border-emerald-500" />
                    </div>
                  </div>
                  <div>
                    <label className="block text-sm font-medium text-slate-400 mb-1">Image URL (optional)</label>
                    <div className="relative">
                      <ImageIcon className="absolute left-3 top-2.5 w-5 h-5 text-slate-500" />
                      <input type="url" name="imageUrl" placeholder="https://" className="w-full bg-slate-950 border border-slate-800 rounded-lg pl-10 pr-4 py-2 text-slate-200 focus:outline-none focus:border-emerald-500" />
                    </div>
                  </div>
                  
                  <div>
                    <div className="flex justify-between items-center mb-1">
                      <label className="block text-sm font-medium text-slate-400">Meta Description (SEO)</label>
                      <span id="meta-counter" className="text-xs text-slate-500">0 / 160</span>
                    </div>
                    <textarea 
                      name="metaDescription" 
                      rows={2} 
                      maxLength={160}
                      onInput={(e) => {
                        const counter = document.getElementById('meta-counter');
                        if (counter) counter.innerText = `${(e.target as HTMLTextAreaElement).value.length} / 160`;
                      }}
                      placeholder="Short description for Google Search results..."
                      className="w-full bg-slate-950 border border-slate-800 rounded-lg px-4 py-2 text-slate-200 focus:outline-none focus:border-emerald-500"
                    ></textarea>
                  </div>
                  
                  <div className="pt-4 flex justify-end gap-3">
                    <button type="button" onClick={() => setShowAdminModal(false)} className="px-5 py-2 rounded-lg text-slate-300 hover:bg-slate-800 transition-colors font-medium cursor-pointer">
                      Cancel
                    </button>
                    <button 
                      type="submit" 
                      disabled={isPublishing}
                      className="bg-emerald-500 hover:bg-emerald-600 disabled:opacity-50 text-slate-950 px-6 py-2 rounded-lg font-bold transition-colors cursor-pointer flex items-center gap-2"
                    >
                      {isPublishing ? (
                        <>
                          <Loader2 className="w-4 h-4 animate-spin" /> Publishing...
                        </>
                      ) : (
                        <>
                          <PlusCircle className="w-4 h-4" /> Publish News
                        </>
                      )}
                    </button>
                  </div>
                </form>
              </div>
            )}
          </div>
        </div>
      )}
      
      {/* Terms of Service Modal */}
      {showTermsOfService && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-950/80 backdrop-blur-sm" onClick={() => setShowTermsOfService(false)}>
          <div 
            className="bg-slate-900 border border-slate-700 rounded-2xl w-full max-w-3xl shadow-2xl relative flex flex-col max-h-[90vh]"
            onClick={e => e.stopPropagation()}
          >
            <div className="p-5 border-b border-slate-800 flex justify-between items-center">
              <h3 className="text-xl font-bold text-slate-100">Terms of Service</h3>
              <button onClick={() => setShowTermsOfService(false)} className="text-slate-400 hover:text-white transition-colors cursor-pointer bg-slate-800 p-2 rounded-full shrink-0">
                <X className="w-5 h-5" />
              </button>
            </div>
            <div className="p-8 overflow-y-auto w-full text-slate-300 leading-relaxed text-sm">
              <p className="mb-4"><strong>Effective Date:</strong> {new Date().toLocaleDateString()}</p>
              
              <h4 className="text-lg text-emerald-400 font-bold mt-6 mb-2">1. Acceptance of Terms</h4>
              <p className="mb-4">By accessing or using Tech Habesha, you agree to be bound by these Terms of Service. If you disagree with any part of the terms, then you may not access our website.</p>
              
              <h4 className="text-lg text-emerald-400 font-bold mt-6 mb-2">2. Use of Content & Intellectual Property</h4>
              <p className="mb-2">Tech Habesha is a technology news aggregator. The original news articles and trademarks remain the property of their respective owners.</p>
              <ul className="list-disc pl-6 mb-4 space-y-2">
                <li>We provide links, excerpts, and summaries for informational purposes only.</li>
                <li>The Tech Habesha logo, custom design elements, and original code are our intellectual property and may not be copied without permission.</li>
              </ul>

              <h4 className="text-lg text-emerald-400 font-bold mt-6 mb-2">3. Disclaimer of Warranties</h4>
              <p className="mb-4">All information is provided "as is" and "as available". Tech Habesha makes no warranties, expressed or implied, regarding the accuracy, completeness, or reliability of the information provided by third-party news sources. We are not responsible for decisions made based on the news aggregated on our platform.</p>

              <h4 className="text-lg text-emerald-400 font-bold mt-6 mb-2">4. Limitation of Liability</h4>
              <p className="mb-4">In no event shall Tech Habesha or its administrators be liable for any indirect, incidental, special, or consequential damages arising out of or in any way connected with the use of this website or the information contained herein.</p>

              <h4 className="text-lg text-emerald-400 font-bold mt-6 mb-2">5. User Conduct</h4>
              <p className="mb-4">Users agree not to use the website for any unlawful purpose or any purpose prohibited under this clause. Users agree not to interfere with the proper functioning of the website or compromise its security.</p>
              
              <h4 className="text-lg text-emerald-400 font-bold mt-6 mb-2">6. Changes to Terms</h4>
              <p className="mb-4">We reserve the right to modify or replace these Terms at any time. We will try to provide noticeable changes when major updates occur.</p>
              
              <div className="mt-8 flex justify-end">
                <button onClick={() => setShowTermsOfService(false)} className="bg-emerald-500 hover:bg-emerald-600 text-slate-950 px-6 py-2 rounded-lg font-bold transition-colors cursor-pointer">
                  I Understand
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Privacy Policy Modal */}
      {showPrivacyPolicy && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-950/80 backdrop-blur-sm" onClick={() => setShowPrivacyPolicy(false)}>
          <div 
            className="bg-slate-900 border border-slate-700 rounded-2xl w-full max-w-3xl shadow-2xl relative flex flex-col max-h-[90vh]"
            onClick={e => e.stopPropagation()}
          >
            <div className="p-5 border-b border-slate-800 flex justify-between items-center">
              <h3 className="text-xl font-bold text-slate-100">Privacy Policy</h3>
              <button onClick={() => setShowPrivacyPolicy(false)} className="text-slate-400 hover:text-white transition-colors cursor-pointer bg-slate-800 p-2 rounded-full shrink-0">
                <X className="w-5 h-5" />
              </button>
            </div>
            <div className="p-8 overflow-y-auto w-full text-slate-300 leading-relaxed text-sm">
              <p className="mb-4"><strong>Effective Date:</strong> {new Date().toLocaleDateString()}</p>
              
              <h4 className="text-lg text-emerald-400 font-bold mt-6 mb-2">1. Introduction</h4>
              <p className="mb-4">Welcome to Tech Habesha. We respect your privacy and are committed to protecting your personal data. This privacy policy will inform you about how we look after your personal data when you visit our website.</p>
              
              <h4 className="text-lg text-emerald-400 font-bold mt-6 mb-2">2. Information We Collect</h4>
              <p className="mb-4">We do not ask for personal information unless we truly need it. We collect non-personally-identifiable information of the sort that web browsers and servers typically make available, such as the browser type, language preference, referring site, and the date and time of each visitor request.</p>

              <h4 className="text-lg text-emerald-400 font-bold mt-6 mb-2">3. Google AdSense and Cookies</h4>
              <p className="mb-2">We use Google AdSense to serve advertisements to our users. Google, as a third-party vendor, uses cookies to serve ads on our site.</p>
              <ul className="list-disc pl-6 mb-4 space-y-2">
                <li>Google's use of advertising cookies enables it and its partners to serve ads to our users based on their visit to our sites and/or other sites on the Internet.</li>
                <li>Users may opt out of personalized advertising by visiting <a href="https://myadcenter.google.com/" target="_blank" rel="noreferrer" className="text-emerald-500 hover:underline">Google's Ads Settings</a>.</li>
                <li>Alternatively, users can opt out of a third-party vendor's use of cookies for personalized advertising by visiting <a href="https://aboutads.info" target="_blank" rel="noreferrer" className="text-emerald-500 hover:underline">aboutads.info</a>.</li>
              </ul>
              
              <h4 className="text-lg text-emerald-400 font-bold mt-6 mb-2">4. Third-Party Links</h4>
              <p className="mb-4">Our website may contain links to third-party websites, plug-ins, and applications. Clicking on those links or enabling those connections may allow third parties to collect or share data about you. We do not control these third-party websites and are not responsible for their privacy statements.</p>

              <h4 className="text-lg text-emerald-400 font-bold mt-6 mb-2">5. Changes to this Privacy Policy</h4>
              <p className="mb-4">We may update this Privacy Policy from time to time. We will notify you of any changes by posting the new Privacy Policy on this page.</p>

              <h4 className="text-lg text-emerald-400 font-bold mt-6 mb-2">6. Contact Us</h4>
              <p className="mb-4">If you have any questions about this Privacy Policy, please contact us at our official Telegram channel or via administrator email.</p>
            </div>
            <div className="p-4 border-t border-slate-800 bg-slate-900/50 rounded-b-2xl flex justify-end">
              <button 
                className="px-6 py-2 bg-emerald-500 hover:bg-emerald-400 text-slate-950 font-bold rounded-lg transition-colors cursor-pointer"
                onClick={() => setShowPrivacyPolicy(false)}
              >
                Close
              </button>
            </div>
          </div>
        </div>
      )}

      {/* About Us Modal */}
      {showAboutUs && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-950/80 backdrop-blur-sm" onClick={() => setShowAboutUs(false)}>
          <div 
            className="bg-slate-900 border border-slate-700 rounded-2xl w-full max-w-3xl shadow-2xl relative flex flex-col max-h-[90vh]"
            onClick={e => e.stopPropagation()}
          >
            <div className="p-5 border-b border-slate-800 flex justify-between items-center">
              <h3 className="text-xl font-bold text-slate-100 flex items-center gap-2">About Us</h3>
              <button onClick={() => setShowAboutUs(false)} className="text-slate-400 hover:text-white transition-colors cursor-pointer bg-slate-800 p-2 rounded-full shrink-0">
                <X className="w-5 h-5" />
              </button>
            </div>
            <div className="p-8 overflow-y-auto w-full text-slate-300 leading-relaxed text-sm">
              <div className="flex justify-center mb-6">
                <img src={techLogo} alt="Tech Habesha Logo" className="w-24 h-24 rounded-full object-cover border-4 border-emerald-500/20 shadow-lg" />
              </div>
              <h4 className="text-2xl text-center font-bold text-white mb-6">Tech Habesha</h4>
              
              <div className="space-y-4 text-base">
                <p>Tech Habesha is a leading technology news aggregator and community platform based in Ethiopia, dedicated to empowering the Ethiopian tech ecosystem.</p>
                
                <p>Our mission is to bring you the latest, most relevant technological advancements, startup news, and digital trends from around the world and tailor them for our local audience. We aim to bridge the information gap and foster a thriving community of developers, innovators, tech enthusiasts, and digital creators.</p>
                
                <h4 className="text-lg font-bold text-emerald-400 pt-4">What We Do</h4>
                <ul className="list-disc pl-6 space-y-2">
                  <li><strong>News Aggregation:</strong> We curate top-tier technology news from global sources and local tech updates.</li>
                  <li><strong>Community Building:</strong> Through our Telegram channels and social media presence, we build discussions around emerging tech.</li>
                  <li><strong>Innovation Support:</strong> We spotlight local startups and digital initiatives, giving them the visibility they deserve.</li>
                </ul>

                <h4 className="text-lg font-bold text-emerald-400 pt-4">Our Vision</h4>
                <p>To be the primary digital hub and source of truth for technology, computing, and digital lifestyle in Ethiopia, inspiring the next generation of African tech leaders.</p>

                <div className="pt-6 border-t border-slate-800 mt-6 flex justify-center gap-4">
                  <a href="https://t.me/TechHabeshas" target="_blank" rel="noopener noreferrer" className="px-4 py-2 bg-[#0088cc] hover:bg-[#0077b3] text-white font-medium rounded-lg transition-colors inline-block">
                    Join Our Telegram
                  </a>
                  <a href="https://tiktok.com/@techhabeshas" target="_blank" rel="noopener noreferrer" className="px-4 py-2 bg-slate-800 hover:bg-slate-700 text-white font-medium rounded-lg transition-colors inline-block border border-slate-600">
                    Follow on TikTok
                  </a>
                </div>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Contact Us Modal */}
      {showContactUs && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-950/85 backdrop-blur-sm" onClick={() => setShowContactUs(false)}>
          <div 
            className="bg-[#0b1120] border border-slate-800 rounded-2xl w-full max-w-lg shadow-2xl relative flex flex-col max-h-[92vh]"
            onClick={e => e.stopPropagation()}
          >
            <div className="p-5 border-b border-slate-800/80 flex justify-between items-center shrink-0">
              <h3 className="text-xl font-bold text-slate-100 flex items-center gap-2.5">
                <Mail className="w-5 h-5 text-emerald-400" />
                Contact Us
              </h3>
              <button onClick={() => setShowContactUs(false)} className="text-slate-400 hover:text-white transition-colors cursor-pointer bg-slate-800/80 p-2 rounded-full shrink-0">
                <X className="w-5 h-5" />
              </button>
            </div>
            
            <div className="p-5 sm:p-6 overflow-y-auto space-y-4 text-sm">
              {/* Official Email Card */}
              <div className="bg-[#0f172a] border border-slate-800 rounded-2xl p-4 flex items-center justify-between gap-3">
                <div className="flex items-center gap-3.5 min-w-0">
                  <div className="w-11 h-11 rounded-xl bg-emerald-500/10 border border-emerald-500/25 flex items-center justify-center shrink-0">
                    <Mail className="w-5 h-5 text-emerald-400" />
                  </div>
                  <div className="min-w-0">
                    <div className="text-[11px] font-semibold text-slate-400 uppercase tracking-wider">Official Email</div>
                    <a href="mailto:gashaw7abi@gmail.com" className="text-base font-mono font-medium text-slate-100 hover:text-emerald-400 transition-colors truncate block">
                      gashaw7abi@gmail.com
                    </a>
                  </div>
                </div>
                <button
                  type="button"
                  onClick={async () => {
                    try {
                      await navigator.clipboard.writeText("gashaw7abi@gmail.com");
                      setCopiedOfficialEmail(true);
                      setTimeout(() => setCopiedOfficialEmail(false), 2000);
                    } catch (e) {}
                  }}
                  className="p-2 rounded-lg bg-slate-800/70 hover:bg-slate-800 text-slate-300 hover:text-emerald-400 transition-colors cursor-pointer shrink-0"
                  title="Copy official email"
                >
                  {copiedOfficialEmail ? <Check className="w-4 h-4 text-emerald-400" /> : <Copy className="w-4 h-4" />}
                </button>
              </div>

              {/* SLA / Editorial Desk Card */}
              <div className="bg-[#0f172a] border border-slate-800 rounded-2xl p-4 space-y-2.5">
                <div className="flex items-center gap-2.5 text-slate-300 text-sm">
                  <Clock className="w-4 h-4 text-emerald-400 shrink-0" />
                  <span>Replies within 24h</span>
                  <span className="text-slate-600">·</span>
                  <a href="https://t.me/TechHabeshas" target="_blank" rel="noopener noreferrer" className="text-blue-400 hover:underline text-xs font-medium inline-flex items-center gap-1">
                    @TechHabeshas
                  </a>
                </div>
                <div className="flex items-center gap-2.5 text-slate-300 text-sm">
                  <Sparkles className="w-4 h-4 text-amber-400 shrink-0" />
                  <span>24/7 Live Tech News Editorial Desk</span>
                </div>
              </div>

              {contactSuccess ? (
                <div className="bg-emerald-500/10 border border-emerald-500/30 rounded-2xl p-6 text-center space-y-4">
                  <div className="w-12 h-12 rounded-full bg-emerald-500/20 border border-emerald-500/40 flex items-center justify-center mx-auto">
                    <CheckCircle2 className="w-6 h-6 text-emerald-400" />
                  </div>
                  <div className="space-y-1.5">
                    <h4 className="text-lg font-bold text-white">Message Sent Successfully!</h4>
                    <p className="text-slate-300 text-sm">
                      Thank you for reaching out to Tech Habesha. Our team has received your inquiry and will reply to your email within 24 hours.
                    </p>
                  </div>
                  <div className="flex flex-wrap justify-center gap-3 pt-2">
                    <button
                      type="button"
                      onClick={() => setContactSuccess(false)}
                      className="px-4 py-2 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-200 font-medium text-xs cursor-pointer transition-colors"
                    >
                      Send Another Message
                    </button>
                    <button
                      type="button"
                      onClick={() => { setContactSuccess(false); setShowContactUs(false); }}
                      className="px-5 py-2 rounded-xl bg-emerald-500 hover:bg-emerald-400 text-slate-950 font-bold text-xs cursor-pointer transition-colors"
                    >
                      Done
                    </button>
                  </div>
                </div>
              ) : (
                <form onSubmit={handleContactSubmit} className="space-y-4 pt-1">
                  {contactError && (
                    <div className="p-3 rounded-xl bg-rose-500/10 border border-rose-500/30 text-rose-300 text-xs flex items-start gap-2">
                      <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5 text-rose-400" />
                      <span>{contactError}</span>
                    </div>
                  )}

                  <div>
                    <label className="block text-xs font-bold text-slate-300 uppercase tracking-wider mb-2">
                      Your Full Name <span className="text-emerald-400">*</span>
                    </label>
                    <input
                      type="text"
                      required
                      minLength={2}
                      maxLength={120}
                      value={contactFullName}
                      onChange={(e) => setContactFullName(e.target.value)}
                      placeholder="e.g. Abebe Bikila"
                      className="w-full bg-[#0f172a] border border-slate-800 rounded-xl px-4 py-3 text-slate-100 placeholder:text-slate-500 focus:outline-none focus:border-emerald-500 transition-colors"
                    />
                  </div>

                  <div>
                    <label className="block text-xs font-bold text-slate-300 uppercase tracking-wider mb-2">
                      Email Address <span className="text-emerald-400">*</span>
                    </label>
                    <input
                      type="email"
                      required
                      maxLength={180}
                      value={contactEmail}
                      onChange={(e) => setContactEmail(e.target.value)}
                      placeholder="you@example.com"
                      className="w-full bg-[#0f172a] border border-slate-800 rounded-xl px-4 py-3 text-slate-100 placeholder:text-slate-500 focus:outline-none focus:border-emerald-500 transition-colors"
                    />
                  </div>

                  <div>
                    <label className="block text-xs font-bold text-slate-300 uppercase tracking-wider mb-2">
                      Subject Category
                    </label>
                    <div className="relative">
                      <select
                        value={contactCategory}
                        onChange={(e) => setContactCategory(e.target.value)}
                        className="w-full appearance-none bg-[#0f172a] border-2 border-emerald-500/70 rounded-xl px-4 py-3 pr-10 text-slate-100 font-medium focus:outline-none focus:border-emerald-400 transition-colors cursor-pointer"
                      >
                        {CONTACT_CATEGORIES.map((cat) => (
                          <option key={cat.value} value={cat.value} className="bg-slate-900 text-slate-100">
                            {cat.label}
                          </option>
                        ))}
                      </select>
                      <ChevronDown className="w-4 h-4 text-slate-400 absolute right-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                    </div>
                  </div>

                  <div>
                    <label className="block text-xs font-bold text-slate-300 uppercase tracking-wider mb-2">
                      Your Message Details <span className="text-emerald-400">*</span>
                    </label>
                    <textarea
                      required
                      minLength={5}
                      maxLength={5000}
                      rows={4}
                      value={contactMessage}
                      onChange={(e) => setContactMessage(e.target.value)}
                      placeholder="Write your message, tech news tip, or feedback in detail here..."
                      className="w-full bg-[#0f172a] border border-slate-800 rounded-xl px-4 py-3 text-slate-100 placeholder:text-slate-500 focus:outline-none focus:border-emerald-500 transition-colors resize-y"
                    />
                  </div>

                  <div className="pt-2 flex flex-wrap items-center justify-between gap-3">
                    <span className="text-xs text-slate-500">Your inquiry is handled securely.</span>
                    <button
                      type="submit"
                      disabled={contactSubmitting}
                      className="px-5 py-3 rounded-xl bg-emerald-500 hover:bg-emerald-400 disabled:opacity-60 text-slate-950 font-extrabold text-xs uppercase tracking-wider inline-flex items-center gap-2 transition-all cursor-pointer shadow-[0_0_20px_rgba(16,185,129,0.25)]"
                    >
                      {contactSubmitting ? (
                        <>
                          <Loader2 className="w-4 h-4 animate-spin" />
                          Sending...
                        </>
                      ) : (
                        <>
                          <Send className="w-4 h-4" />
                          Send Message
                        </>
                      )}
                    </button>
                  </div>
                </form>
              )}
            </div>
          </div>
        </div>
      )}

    </div>
  );
}

function FeatureCard({ icon, title, description }: { icon: import("react").ReactNode, title: string, description: string }) {
  return (
    <div className="bg-slate-800/50 p-8 rounded-2xl border border-slate-700 hover:border-emerald-500/50 transition-colors group">
      <div className="w-16 h-16 bg-slate-900 rounded-xl flex items-center justify-center mb-6 group-hover:scale-110 transition-transform">
        {icon}
      </div>
      <h3 className="text-xl font-bold mb-3">{title}</h3>
      <p className="text-slate-400 leading-relaxed">{description}</p>
    </div>
  );
}

function ListItem({ text }: { text: string }) {
  return (
    <li className="flex items-center gap-3 text-slate-300">
      <div className="w-6 h-6 rounded-full bg-emerald-500/20 flex items-center justify-center flex-shrink-0">
        <ChevronRight className="w-4 h-4 text-emerald-400" />
      </div>
      {text}
    </li>
  );
}

function StatBox({ number, label }: { number: string, label: string }) {
  return (
    <div className="bg-slate-900/50 p-6 rounded-xl border border-slate-700 text-center hover:bg-slate-800/50 transition-colors">
      <div className="text-3xl font-bold text-emerald-400 mb-1">{number}</div>
      <div className="text-sm text-slate-400 font-medium uppercase tracking-wider">{label}</div>
    </div>
  );
}

function EventCard({ date, title, location, tags }: { date: string, title: string, location: string, tags: string[] }) {
  return (
    <div className="bg-slate-900 border border-slate-800 rounded-2xl p-6 flex items-start gap-4 hover:border-emerald-500/40 transition-colors group cursor-pointer h-full">
      <div className="flex flex-col items-center justify-center bg-slate-950 border border-slate-800 rounded-xl min-w-[70px] h-[70px] p-2 group-hover:bg-emerald-500/10 group-hover:border-emerald-500/30 transition-colors shrink-0">
        <span className="text-emerald-500 font-bold text-2xl leading-none">{date.split(' ')[1]}</span>
        <span className="text-slate-400 text-xs font-semibold tracking-wider mt-1">{date.split(' ')[0]}</span>
      </div>
      <div>
        <h3 className="text-lg font-bold mb-1 text-slate-100 group-hover:text-emerald-400 transition-colors">{title}</h3>
        <p className="text-slate-400 text-sm mb-3">{location}</p>
        <div className="flex flex-wrap gap-2">
          {tags.map((tag, i) => (
            <span key={i} className="text-xs font-medium px-2.5 py-1 rounded-full bg-slate-800 text-slate-300">
              {tag}
            </span>
          ))}
        </div>
      </div>
    </div>
  );
}

type NewsCardVariant = "lead" | "hero-wide" | "compact" | "grid";

const decodeImageUrl = (raw?: string): string => {
  if (!raw || typeof raw !== "string") return "";
  return raw
    .replace(/&#0*38;|&#x0*26;|&amp;/gi, "&")
    .replace(/&quot;/gi, '"')
    .replace(/&#0*39;|&apos;/gi, "'")
    .trim();
};

const NewsImage: React.FC<{ src?: string; alt: string; className?: string; imgClassName?: string }> = ({
  src,
  alt,
  className = "",
  imgClassName = "",
}) => {
  const cleanSrc = decodeImageUrl(src);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    setFailed(false);
  }, [cleanSrc]);

  if (!cleanSrc || failed) {
    return null;
  }

  return (
    <div className={`bg-slate-900 overflow-hidden relative flex items-center justify-center ${className}`}>
      <img
        src={cleanSrc}
        alt={alt}
        referrerPolicy="no-referrer"
        onError={() => setFailed(true)}
        className={`w-full h-full object-cover object-center transition-transform duration-500 group-hover:scale-105 ${imgClassName}`}
        loading="lazy"
      />
      <div className="absolute inset-0 bg-gradient-to-t from-slate-950/50 via-transparent to-transparent opacity-50 group-hover:opacity-25 transition-opacity pointer-events-none" />
    </div>
  );
};

const NewsSkeletonCard: React.FC<{ variant?: NewsCardVariant }> = ({ variant = "grid" }) => {
  if (variant === "compact") {
    return (
      <div className="flex-1 flex items-center gap-4 p-4 animate-pulse">
        <div className="flex-1 min-w-0 space-y-2.5">
          <div className="w-28 h-3 bg-slate-800/70 rounded"></div>
          <div className="w-full h-4 bg-slate-800/80 rounded"></div>
          <div className="w-3/4 h-4 bg-slate-800/80 rounded"></div>
        </div>
        <div className="w-28 h-20 rounded-lg bg-slate-800/60 shrink-0"></div>
      </div>
    );
  }

  return (
    <div className={`bg-[#0f1523] border-b border-slate-800/80 lg:bg-slate-900/40 lg:border lg:border-slate-800 lg:rounded-2xl flex flex-col h-full lg:overflow-hidden pb-4 lg:pb-0 animate-pulse`}>
      <div className={`w-full bg-slate-800/60 shrink-0 ${variant === 'lead' ? 'aspect-video lg:aspect-[16/10]' : 'aspect-video lg:aspect-[16/10]'}`}></div>
      <div className={`p-4 lg:p-6 flex flex-col flex-grow space-y-3.5`}>
        <div className="w-36 h-3.5 bg-slate-800/70 rounded"></div>
        <div className={`w-full bg-slate-800/80 rounded ${variant === 'lead' ? 'h-7' : 'h-5'}`}></div>
        <div className={`w-4/5 bg-slate-800/80 rounded ${variant === 'lead' ? 'h-7' : 'h-5'}`}></div>
        <div className="space-y-2 flex-grow pt-1">
          <div className="w-full h-3.5 bg-slate-800/40 rounded"></div>
          <div className="w-full h-3.5 bg-slate-800/40 rounded"></div>
          <div className="w-2/3 h-3.5 bg-slate-800/40 rounded"></div>
        </div>
        <div className="flex justify-between items-center pt-4 border-t border-slate-800/50">
          <div className="w-20 h-4 bg-slate-800/60 rounded"></div>
          <div className="w-8 h-8 bg-slate-800/60 rounded-full"></div>
        </div>
      </div>
    </div>
  );
};

const NewsCard: React.FC<{ item: NewsItem; onClick: () => void; variant?: NewsCardVariant }> = ({
  item,
  onClick,
  variant = "grid",
}) => {
  const handleShare = async (e: React.MouseEvent) => {
    e.stopPropagation();
    await shareContent(item.title, item.content, item.imageUrl, item.id || item.link || item.title);
  };

  const formattedDate = new Date(item.date).toLocaleDateString('en-GB', {
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
  });

  if (variant === "hero-wide") {
    return (
      <article
        onClick={onClick}
        className="bg-[#0f1523] border-b border-slate-800/80 lg:bg-slate-900/45 lg:border lg:border-slate-800 lg:rounded-2xl grid grid-cols-1 lg:grid-cols-12 hover:border-emerald-500/40 hover:bg-slate-800/40 transition-colors group h-full lg:overflow-hidden pb-4 lg:pb-0 cursor-pointer items-stretch"
      >
        <NewsImage
          src={item.imageUrl}
          alt={item.title}
          className="w-full aspect-video lg:aspect-auto lg:h-full lg:col-span-7 shrink-0"
        />
        <div className="p-4 lg:p-8 flex flex-col justify-between lg:col-span-5">
          <div>
            <div className="flex items-center gap-2 text-xs text-slate-400 mb-3">
              <span className="font-semibold text-emerald-400">Tech Habesha</span>
              <span aria-hidden="true">·</span>
              <span className="tabular-nums">{formattedDate}</span>
            </div>
            <h3 className="text-xl lg:text-3xl font-bold text-slate-100 group-hover:text-emerald-400 transition-colors leading-snug lg:leading-tight text-balance mb-3 lg:mb-4">
              {item.title}
            </h3>
            <p className="text-slate-400 text-sm lg:text-base leading-relaxed whitespace-pre-line lg:line-clamp-4 mb-6">
              {parseLinks(item.content)}
            </p>
          </div>
          <div className="flex justify-between items-center mt-auto pt-4 lg:border-t lg:border-slate-800/70">
            <span className="inline-flex items-center gap-1 text-sm font-medium text-emerald-400 group-hover:text-emerald-300 transition-colors">
              Read story <ChevronRight className="w-4 h-4 transition-transform group-hover:translate-x-0.5" />
            </span>
            <button
              onClick={handleShare}
              className="p-2.5 bg-slate-800/60 lg:bg-slate-800/40 border border-slate-700/50 rounded-full hover:bg-slate-700 text-slate-300 hover:text-emerald-400 transition-colors cursor-pointer"
              title="Share to social media"
            >
              <Share2 className="w-4 h-4" />
            </button>
          </div>
        </div>
      </article>
    );
  }

  if (variant === "lead") {
    return (
      <article
        onClick={onClick}
        className="bg-[#0f1523] border-b border-slate-800/80 lg:bg-slate-900/45 lg:border lg:border-slate-800 lg:rounded-2xl flex flex-col hover:border-emerald-500/40 hover:bg-slate-800/40 transition-colors group h-full lg:overflow-hidden pb-4 lg:pb-0 cursor-pointer"
      >
        <NewsImage
          src={item.imageUrl}
          alt={item.title}
          className="w-full aspect-video lg:aspect-[16/10] shrink-0"
        />
        <div className="p-4 lg:p-6 flex flex-col flex-grow">
          <div className="flex items-center gap-2 text-xs text-slate-400 mb-2.5 lg:mb-3">
            <span className="font-semibold text-emerald-400">Tech Habesha</span>
            <span aria-hidden="true">·</span>
            <span className="tabular-nums">{formattedDate}</span>
          </div>
          <h3 className="text-xl lg:text-2xl xl:text-[26px] font-bold text-slate-100 group-hover:text-emerald-400 transition-colors leading-snug lg:leading-tight text-balance mb-3">
            {item.title}
          </h3>
          <p className="text-slate-400 text-sm lg:text-[15px] mb-5 leading-relaxed whitespace-pre-line lg:line-clamp-3">
            {parseLinks(item.content)}
          </p>
          <div className="flex justify-between items-center mt-auto lg:pt-4 lg:border-t lg:border-slate-800/70">
            <span className="hidden lg:inline-flex items-center gap-1 text-sm font-medium text-emerald-400 group-hover:text-emerald-300 transition-colors">
              Read story <ChevronRight className="w-4 h-4 transition-transform group-hover:translate-x-0.5" />
            </span>
            <span className="lg:hidden text-sm font-semibold text-slate-500 tabular-nums">
              {formattedDate}
            </span>
            <button
              onClick={handleShare}
              className="p-2.5 lg:p-2 bg-slate-800/60 lg:bg-slate-800/40 border border-slate-700/50 rounded-full hover:bg-slate-700 text-slate-300 lg:text-slate-400 hover:text-emerald-400 transition-colors cursor-pointer"
              title="Share to social media"
            >
              <Share2 className="w-4 h-4" />
            </button>
          </div>
        </div>
      </article>
    );
  }

  if (variant === "compact") {
    return (
      <article
        onClick={onClick}
        className="bg-[#0f1523] border-b border-slate-800/80 lg:bg-transparent lg:border-b-0 flex flex-col lg:flex-row lg:items-center lg:gap-4 lg:p-4 lg:flex-1 hover:bg-slate-800/40 transition-colors group cursor-pointer pb-4 lg:pb-4"
      >
        <NewsImage
          src={item.imageUrl}
          alt={item.title}
          className="w-full aspect-video lg:w-28 lg:h-20 lg:aspect-[7/5] lg:rounded-lg lg:order-2 shrink-0"
        />
        <div className="p-4 lg:p-0 flex flex-col flex-grow min-w-0 lg:order-1">
          <div className="flex items-center gap-2 text-xs text-slate-400 mb-2 lg:mb-1.5">
            <span className="font-semibold text-emerald-400">Tech Habesha</span>
            <span aria-hidden="true">·</span>
            <span className="tabular-nums">{formattedDate}</span>
          </div>
          <h3 className="text-xl lg:text-[15px] font-bold lg:font-semibold text-slate-100 group-hover:text-emerald-400 transition-colors leading-snug lg:line-clamp-2">
            {item.title}
          </h3>
          <p className="text-slate-400 text-sm lg:text-xs mt-3 lg:mt-1.5 mb-5 lg:mb-0 leading-relaxed whitespace-pre-line lg:line-clamp-1">
            {parseLinks(item.content)}
          </p>
          <div className="flex justify-between items-center mt-auto lg:hidden">
            <span className="text-sm font-semibold text-slate-500 tabular-nums">
              {formattedDate}
            </span>
            <button
              onClick={handleShare}
              className="p-2.5 bg-slate-800/60 border border-slate-700/50 rounded-full hover:bg-slate-700 text-slate-300 hover:text-emerald-400 transition-colors cursor-pointer"
              title="Share to social media"
            >
              <Share2 className="w-4 h-4" />
            </button>
          </div>
        </div>
      </article>
    );
  }

  return (
    <article
      onClick={onClick}
      className="bg-[#0f1523] border-b border-slate-800/80 md:bg-slate-900/40 md:border md:border-slate-800 md:rounded-2xl flex flex-col hover:border-emerald-500/40 hover:bg-slate-800/40 transition-colors group h-full md:overflow-hidden pb-4 md:pb-0 cursor-pointer"
    >
      <NewsImage
        src={item.imageUrl}
        alt={item.title}
        className="w-full aspect-video md:aspect-[16/10] shrink-0"
      />
      <div className="p-4 md:p-5 flex flex-col flex-grow">
        <div className="flex items-center gap-2 text-xs text-slate-400 mb-2.5">
          <span className="font-semibold text-emerald-400">Tech Habesha</span>
          <span aria-hidden="true">·</span>
          <span className="tabular-nums">{formattedDate}</span>
        </div>
        <h3 className="text-xl md:text-lg font-bold md:mb-2.5 text-slate-100 group-hover:text-emerald-400 transition-colors leading-snug md:line-clamp-2">
          {item.title}
        </h3>
        <p className="text-slate-400 text-sm mb-5 mt-3 md:mt-0 leading-relaxed whitespace-pre-line md:line-clamp-3">
          {parseLinks(item.content)}
        </p>
        <div className="flex justify-between items-center mt-auto md:pt-3.5 md:border-t md:border-slate-800/70">
          <span className="hidden md:inline-flex items-center gap-1 text-xs font-medium text-slate-300 group-hover:text-emerald-400 transition-colors">
            Read more <ChevronRight className="w-3.5 h-3.5 transition-transform group-hover:translate-x-0.5" />
          </span>
          <span className="md:hidden text-sm font-semibold text-slate-500 tabular-nums">
            {formattedDate}
          </span>
          <button
            onClick={handleShare}
            className="p-2.5 md:p-2 bg-slate-800/60 md:bg-slate-800/40 border border-slate-700/50 rounded-full hover:bg-slate-700 text-slate-300 md:text-slate-400 hover:text-emerald-400 transition-colors cursor-pointer"
            title="Share to social media"
          >
            <Share2 className="w-4 h-4" />
          </button>
        </div>
      </div>
    </article>
  );
};

const GoogleAdPlaceholder: React.FC<{ slot?: string }> = ({ slot }) => {
  return (
    <div className="w-full bg-slate-900/50 border border-slate-800 flex flex-col items-center justify-center p-6 text-slate-500 my-6 relative overflow-hidden">
      <span className="text-xs font-medium absolute top-2 right-3 text-slate-600">Advertisement</span>
      <div className="w-full h-24 md:h-32 flex items-center justify-center">
        {/* Actual Google AdSense element */}
        {/* <ins className="adsbygoogle w-full"
             style={{ display: 'block', minHeight: '90px' }}
             data-ad-client="ca-pub-YOUR_ADSENSE_ID"
             data-ad-slot={slot || "YOUR_AD_SLOT"}
             data-ad-format="auto"
             data-full-width-responsive="true"></ins> */}
        <p className="text-sm border border-dashed border-slate-700 px-6 py-4 rounded-lg">Google Ad Space {slot ? `(${slot})` : ''} - (Add Client ID in index.html and configure slot here)</p>
      </div>
    </div>
  );
}
