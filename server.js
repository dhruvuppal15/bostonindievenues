const express = require("express");
const cheerio = require("cheerio");
const fs = require("node:fs/promises");
const path = require("node:path");

const app = express();
const PORT = process.env.PORT || 8000;
const ROOT_DIR = __dirname;
const VENUES_PATH = path.join(ROOT_DIR, "venues.json");
const EVENT_BLOCKLIST_PATH = path.join(ROOT_DIR, "event-blocklist.json");
const SPOTIFY_CLIENT_ID = process.env.SPOTIFY_CLIENT_ID || "";
const SPOTIFY_CLIENT_SECRET = process.env.SPOTIFY_CLIENT_SECRET || "";

const USER_AGENT =
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36";

const EVENT_KEYWORD_REGEX = /\b(tonight|today|show|shows|concert|live|doors|tickets?|starts?|pm|am)\b/i;
const GENERIC_EVENT_LINE_REGEX = /^(show:?|doors:?|all ages|18 and up|21 and up)$/i;
const NOISE_LINE_REGEX =
  /^(events?|shows?|private events?|event search|buy tickets?|purchase tickets?|live events|view all events|don't miss another show!?)$/i;
const CODEY_OR_NAV_REGEX = /(\$\(|tour-|click here|read more|javascript|cookie|subscribe)/i;
const CROSSROADS_NOISE_REGEX = /^(big night live|citizens live)$/i;
const BANNED_EVENT_TITLE_REGEX =
  /^(all ages|18 and up|21 and up|52 church|church 52|the lady in red tour|in your face 40th anniversary tour|10 years of glitter)$/i;
const WEEKDAY_SHORT = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const WEEKDAY_LONG = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
const MONTH_LOOKUP = {
  jan: 0,
  january: 0,
  feb: 1,
  february: 1,
  mar: 2,
  march: 2,
  apr: 3,
  april: 3,
  may: 4,
  jun: 5,
  june: 5,
  jul: 6,
  july: 6,
  aug: 7,
  august: 7,
  sep: 8,
  sept: 8,
  september: 8,
  oct: 9,
  october: 9,
  nov: 10,
  november: 10,
  dec: 11,
  december: 11
};

function getTodayPatterns() {
  const now = new Date();
  const weekdayLong = now.toLocaleDateString("en-US", { weekday: "long" });
  const weekdayShort = now.toLocaleDateString("en-US", { weekday: "short" });
  const monthLong = now.toLocaleDateString("en-US", { month: "long" });
  const monthShort = now.toLocaleDateString("en-US", { month: "short" });
  const day = now.getDate().toString();
  return [
    weekdayLong,
    weekdayShort,
    monthLong,
    monthShort,
    `${monthShort} ${day}`,
    `${monthLong} ${day}`,
    `${weekdayShort} ${monthShort} ${day}`
  ];
}

function getTomorrowPatterns() {
  const tomorrow = new Date();
  tomorrow.setDate(tomorrow.getDate() + 1);
  const weekdayLong = tomorrow.toLocaleDateString("en-US", { weekday: "long" });
  const weekdayShort = tomorrow.toLocaleDateString("en-US", { weekday: "short" });
  const monthLong = tomorrow.toLocaleDateString("en-US", { month: "long" });
  const monthShort = tomorrow.toLocaleDateString("en-US", { month: "short" });
  const day = tomorrow.getDate().toString();
  return [
    weekdayLong,
    weekdayShort,
    monthLong,
    monthShort,
    `${monthShort} ${day}`,
    `${monthLong} ${day}`,
    `${weekdayShort} ${monthShort} ${day}`
  ];
}

function getTodayAndTomorrowShortWeekdays() {
  const now = new Date();
  const tomorrow = new Date();
  tomorrow.setDate(now.getDate() + 1);
  return [WEEKDAY_SHORT[now.getDay()], WEEKDAY_SHORT[tomorrow.getDay()]];
}

function normalizeLine(value) {
  return value.replace(/\s+/g, " ").replace(/\u00a0/g, " ").trim();
}

function toTitleCase(value) {
  const smallWords = new Set(["a", "an", "and", "as", "at", "for", "in", "of", "on", "or", "the", "to", "vs"]);
  return normalizeLine(value)
    .toLowerCase()
    .split(" ")
    .map((word, index) => {
      if (!word) {
        return word;
      }
      if (index > 0 && smallWords.has(word)) {
        return word;
      }
      return word.charAt(0).toUpperCase() + word.slice(1);
    })
    .join(" ");
}

function getTimeFragment(value) {
  const match = value.match(/\b(?:show|doors|starts?)[:\s-]*\d{1,2}(?::\d{2})?\s?(?:am|pm)\b/i);
  if (match) {
    return match[0];
  }

  const genericTime = value.match(/\b\d{1,2}(?::\d{2})?\s?(?:am|pm)\b/i);
  return genericTime ? genericTime[0] : "";
}

function cleanEventTitle(value) {
  return normalizeLine(value)
    .replace(/^the middle east (?:&\s*zuzu)? presents:?\s*/i, "")
    .replace(/\s*\|\s*buy tickets?.*$/i, "")
    .replace(/\s*buy tickets?.*$/i, "")
    .replace(/\s*pre-sales for this event have ended.*$/i, "")
    .trim();
}

function buildNextSevenDays() {
  const days = [];
  const now = new Date();
  for (let index = 0; index < 7; index += 1) {
    const date = new Date(now);
    date.setHours(0, 0, 0, 0);
    date.setDate(now.getDate() + index);
    days.push({
      key: date.toISOString().slice(0, 10),
      date,
      label: date.toLocaleDateString("en-US", { weekday: "short", month: "short", day: "numeric" })
    });
  }
  return days;
}

function buildUpcomingDateKeySet(days = 7) {
  return new Set(buildNextSevenDays().slice(0, days).map((item) => item.key));
}

function normalizeForLookup(value) {
  return normalizeLine(value).toLowerCase();
}

async function loadGlobalEventBlocklistPhrases() {
  try {
    const raw = await fs.readFile(EVENT_BLOCKLIST_PATH, "utf8");
    const data = JSON.parse(raw);
    const list = data.titlePhrases;
    if (!Array.isArray(list)) {
      return [];
    }
    return list.map((item) => String(item).trim()).filter(Boolean);
  } catch {
    return [];
  }
}

function titleMatchesGlobalBlocklist(title, phrases) {
  if (!phrases.length || !title) {
    return false;
  }
  const normalized = normalizeForLookup(title);
  return phrases.some((phrase) => normalized.includes(phrase.toLowerCase()));
}

function extractTitleFromEventLine(line) {
  const normalized = normalizeLine(line);
  const parts = normalized.split(" - ");
  return parts.length > 1 ? parts[0] : normalized;
}

function applyGlobalEventBlocklist(venueResult, phrases) {
  if (!phrases.length || !venueResult || venueResult.error) {
    return venueResult;
  }
  const structured = Array.isArray(venueResult.structuredEvents) ? venueResult.structuredEvents : [];
  const filteredStructured = structured.filter(
    (record) => !titleMatchesGlobalBlocklist(record.title || "", phrases)
  );
  const events = Array.isArray(venueResult.events) ? venueResult.events : [];
  const filteredEvents = events.filter(
    (line) => !titleMatchesGlobalBlocklist(extractTitleFromEventLine(line), phrases)
  );
  return { ...venueResult, structuredEvents: filteredStructured, events: filteredEvents };
}

function extractPrimaryArtistToken(title) {
  const cleaned = normalizeLine(title)
    .replace(/\(.*?\)/g, "")
    .replace(/\b(sold out|presented by|show)\b/gi, "")
    .trim();
  const separators = [" w/ ", " with ", " / ", ", ", " & ", " x "];
  for (const separator of separators) {
    const index = cleaned.toLowerCase().indexOf(separator);
    if (index > 0) {
      return cleaned.slice(0, index).trim();
    }
  }
  return cleaned;
}

async function verifyWithAppleMusic(artistName) {
  const url = `https://itunes.apple.com/search?term=${encodeURIComponent(
    artistName
  )}&entity=musicArtist&limit=3`;
  const response = await fetch(url, { headers: { "User-Agent": USER_AGENT, Accept: "application/json" } });
  if (!response.ok) {
    return { matched: false, reason: `apple_http_${response.status}` };
  }
  const payload = await response.json();
  const results = Array.isArray(payload.results) ? payload.results : [];
  const probe = normalizeForLookup(artistName);
  const matched = results.some((item) => normalizeForLookup(item.artistName || "").includes(probe));
  return { matched, reason: matched ? "apple_match" : "apple_no_match" };
}

let spotifyTokenCache = { token: "", expiresAt: 0 };
async function getSpotifyAccessToken() {
  if (!SPOTIFY_CLIENT_ID || !SPOTIFY_CLIENT_SECRET) {
    return "";
  }
  const now = Date.now();
  if (spotifyTokenCache.token && spotifyTokenCache.expiresAt > now + 30000) {
    return spotifyTokenCache.token;
  }
  const creds = Buffer.from(`${SPOTIFY_CLIENT_ID}:${SPOTIFY_CLIENT_SECRET}`).toString("base64");
  const response = await fetch("https://accounts.spotify.com/api/token", {
    method: "POST",
    headers: {
      Authorization: `Basic ${creds}`,
      "Content-Type": "application/x-www-form-urlencoded"
    },
    body: "grant_type=client_credentials"
  });
  if (!response.ok) {
    return "";
  }
  const payload = await response.json();
  spotifyTokenCache = {
    token: payload.access_token || "",
    expiresAt: now + (Number(payload.expires_in || 0) * 1000)
  };
  return spotifyTokenCache.token;
}

async function verifyWithSpotify(artistName) {
  const token = await getSpotifyAccessToken();
  if (!token) {
    return { matched: false, reason: "spotify_unconfigured" };
  }
  const url = `https://api.spotify.com/v1/search?q=${encodeURIComponent(artistName)}&type=artist&limit=5`;
  const response = await fetch(url, {
    headers: { Authorization: `Bearer ${token}`, Accept: "application/json" }
  });
  if (!response.ok) {
    return { matched: false, reason: `spotify_http_${response.status}` };
  }
  const payload = await response.json();
  const items = payload?.artists?.items || [];
  const probe = normalizeForLookup(artistName);
  const matched = items.some((item) => normalizeForLookup(item.name || "").includes(probe));
  return { matched, reason: matched ? "spotify_match" : "spotify_no_match" };
}

async function filterStructuredEventsByStreaming(records, venueId) {
  if (!Array.isArray(records) || records.length === 0) {
    return [];
  }
  const verified = [];
  for (const record of records) {
    const query = extractPrimaryArtistToken(record.title);
    if (!query || query.length < 2) {
      continue;
    }
    let apple = { matched: false, reason: "apple_skipped" };
    let spotify = { matched: false, reason: "spotify_skipped" };
    try {
      [apple, spotify] = await Promise.all([verifyWithAppleMusic(query), verifyWithSpotify(query)]);
    } catch {
      // If verification is unavailable, skip the record rather than polluting "music-only" output.
    }
    const keep = apple.matched || spotify.matched;
    console.log(
      `[verification:${venueId}] title="${record.title}" query="${query}" keep=${keep} apple=${apple.reason} spotify=${spotify.reason}`
    );
    if (keep) {
      verified.push(record);
    }
  }
  return verified;
}

function formatEventRecord(record) {
  const parts = [record.title];
  if (record.dateText) {
    parts.push(record.dateText);
  }
  if (record.timeText) {
    parts.push(record.timeText);
  }
  return parts.join(" - ");
}

function normalizeRecordTitle(value) {
  return toTitleCase(cleanEventTitle(value).replace(/\*+/g, ""));
}

function parseDateFromText(value, windowDays) {
  const text = normalizeLine(value);
  const now = new Date();
  const year = now.getFullYear();

  if (/\(Tomorrow\)/i.test(text)) {
    const tomorrow = new Date(now);
    tomorrow.setHours(0, 0, 0, 0);
    tomorrow.setDate(now.getDate() + 1);
    return tomorrow;
  }

  const isoMatch = text.match(/\b(\d{4})-(\d{2})-(\d{2})\b/);
  if (isoMatch) {
    const parsed = new Date(`${isoMatch[1]}-${isoMatch[2]}-${isoMatch[3]}T00:00:00`);
    if (!Number.isNaN(parsed.getTime())) {
      return parsed;
    }
  }

  const monthDayMatch = text.match(/\b([A-Za-z]{3,9})\.?,?\s+(\d{1,2})(?:,\s*(\d{4}))?\b/);
  if (monthDayMatch) {
    const monthToken = monthDayMatch[1].toLowerCase();
    const monthIndex = MONTH_LOOKUP[monthToken];
    if (monthIndex !== undefined) {
      const parsedYear = monthDayMatch[3] ? Number(monthDayMatch[3]) : year;
      const parsed = new Date(parsedYear, monthIndex, Number(monthDayMatch[2]));
      if (!Number.isNaN(parsed.getTime())) {
        return parsed;
      }
    }
  }

  const weekdayMatch = text.match(/\b(Sunday|Monday|Tuesday|Wednesday|Thursday|Friday|Saturday|Sun|Mon|Tue|Wed|Thu|Fri|Sat)\b/i);
  if (weekdayMatch) {
    const token = weekdayMatch[1].toLowerCase().slice(0, 3);
    const weekdayIndex = WEEKDAY_SHORT.findIndex((day) => day.toLowerCase() === token);
    if (weekdayIndex >= 0) {
      const hit = windowDays.find((day) => day.date.getDay() === weekdayIndex);
      if (hit) {
        return new Date(hit.date);
      }
    }
  }

  return null;
}

function extractTimeText(value) {
  const text = normalizeLine(value);
  const match = text.match(/\b(\d{1,2}(?::\d{2})?\s?(?:am|pm))\b/i);
  return match ? match[1].toUpperCase() : "";
}

function parseTimeTextToMinutes(value) {
  const normalized = normalizeLine(value || "");
  const match = normalized.match(/^(\d{1,2})(?::(\d{2}))?\s?(AM|PM)$/i);
  if (!match) {
    return Number.POSITIVE_INFINITY;
  }
  let hour = Number(match[1]) % 12;
  const minute = Number(match[2] || 0);
  const meridiem = (match[3] || "").toUpperCase();
  if (meridiem === "PM") {
    hour += 12;
  }
  return hour * 60 + minute;
}

function normalizeEventTitleFromLine(value) {
  const text = normalizeLine(value).replace(/^\(Tomorrow\)\s*/i, "");
  const parts = text.split(" - ");
  const titlePart = parts.length > 1 ? parts[0] : text;
  const cleaned = cleanEventTitle(titlePart).replace(/\*+/g, "").trim();
  return toTitleCase(cleaned);
}

function buildCalendarFromResults(results) {
  const dayWindow = buildNextSevenDays();
  const dayMap = new Map(dayWindow.map((day) => [day.key, { date: day.key, label: day.label, events: [] }]));

  results.forEach((venueResult) => {
    const structured = Array.isArray(venueResult.structuredEvents) ? venueResult.structuredEvents : [];
    const fallbackLines = Array.isArray(venueResult.events) ? venueResult.events : [];
    const entries = structured.length
      ? structured.map((record) => ({
          line: formatEventRecord(record),
          title: record.title,
          timeText: record.timeText || ""
        }))
      : fallbackLines.map((line) => ({ line, title: normalizeEventTitleFromLine(line), timeText: extractTimeText(line) }));

    entries.forEach((entry) => {
      const parsedDate = parseDateFromText(entry.line, dayWindow);
      if (!parsedDate) {
        return;
      }
      parsedDate.setHours(0, 0, 0, 0);
      const dayKey = parsedDate.toISOString().slice(0, 10);
      const bucket = dayMap.get(dayKey);
      if (!bucket) {
        return;
      }

      const title = entry.title;
      if (!title) {
        return;
      }

      bucket.events.push({
        venueId: venueResult.id,
        venueName: venueResult.name,
        venueCity: venueResult.city,
        website: venueResult.website,
        title,
        timeText: entry.timeText,
        sourceUsed: venueResult.sourceUsed || "venue website"
      });
    });
  });

  dayMap.forEach((bucket) => {
    bucket.events.sort(
      (a, b) =>
        parseTimeTextToMinutes(a.timeText) - parseTimeTextToMinutes(b.timeText) ||
        a.venueName.localeCompare(b.venueName) ||
        a.title.localeCompare(b.title)
    );
  });

  return dayWindow.map((day) => dayMap.get(day.key));
}

function isUsefulEventLine(value) {
  const line = normalizeLine(value);
  if (!line) {
    return false;
  }
  if (NOISE_LINE_REGEX.test(line) || CODEY_OR_NAV_REGEX.test(line)) {
    return false;
  }
  if (/[{};$<>]/.test(line) || /\b(var|const|function)\b/i.test(line)) {
    return false;
  }
  if (line.includes("\"image\":") || line.includes("http://") || line.includes("https://")) {
    return false;
  }
  if (!/[a-z]/i.test(line)) {
    return false;
  }
  if (line.length < 6 || line.length > 180) {
    return false;
  }
  const words = line.split(/\s+/).filter(Boolean);
  return words.length >= 2 && !BANNED_EVENT_TITLE_REGEX.test(line);
}

function parseJsonLdEvents($) {
  const events = [];
  $("script[type='application/ld+json']").each((_, element) => {
    const raw = $(element).contents().text();
    if (!raw) {
      return;
    }

    try {
      const parsed = JSON.parse(raw);
      const flattened = Array.isArray(parsed)
        ? parsed
        : [parsed, ...(Array.isArray(parsed?.["@graph"]) ? parsed["@graph"] : [])];

      flattened.forEach((item) => {
        if (!item || item["@type"] !== "Event" || !item.name) {
          return;
        }

        const startDate = item.startDate ? new Date(item.startDate) : null;
        const timeLabel =
          startDate && !Number.isNaN(startDate.getTime())
            ? startDate.toLocaleString("en-US", {
                weekday: "short",
                month: "short",
                day: "numeric",
                hour: "numeric",
                minute: "2-digit"
              })
            : "";

        const title = cleanEventTitle(item.name);
        if (!title) {
          return;
        }

        events.push(timeLabel ? `${title} - ${timeLabel}` : title);
      });
    } catch {
      // Ignore malformed JSON-LD chunks.
    }
  });

  return events;
}

function getTextFromNearestContainer($, element) {
  let node = $(element);
  for (let depth = 0; depth < 5; depth += 1) {
    const text = normalizeLine(node.text());
    const isReasonableSize = text.length >= 25 && text.length <= 450;
    const hasEventSignal =
      /\b(show|doors|tickets?|pm|am|sat|sun|mon|tue|wed|thu|fri)\b/i.test(text) ||
      /@/.test(text);
    if (isReasonableSize && hasEventSignal) {
      return text;
    }
    node = node.parent();
    if (!node || !node.length) {
      break;
    }
  }
  return "";
}

function parseLinkedEvents($) {
  const events = [];
  $("a[href]").each((_, element) => {
    const href = ($(element).attr("href") || "").toLowerCase();
    if (!href || href.startsWith("#") || href.startsWith("javascript:")) {
      return;
    }
    if (!/(ticket|event|show|concert)/.test(href)) {
      return;
    }

    const rawTitle = cleanEventTitle($(element).text());
    if (!isUsefulEventLine(rawTitle)) {
      return;
    }

    const contextText = getTextFromNearestContainer($, element);
    const timeFragment = getTimeFragment(contextText);
    const eventLine = timeFragment ? `${rawTitle} - ${timeFragment}` : rawTitle;
    if (!isUsefulEventLine(eventLine)) {
      return;
    }
    events.push(eventLine);
  });

  return events;
}

function getCandidateLines($) {
  const bodyText = $("body").text();
  const bodyLines = bodyText.split(/\n+/).map(normalizeLine);
  const linkLines = $("a")
    .map((_, element) => normalizeLine($(element).text()))
    .get();

  return [...bodyLines, ...linkLines]
    .filter(Boolean)
    .filter((line) => line.length >= 10 && line.length <= 170);
}

function scoreLine(line, todayPatterns) {
  let score = 0;
  if (EVENT_KEYWORD_REGEX.test(line)) {
    score += 3;
  }
  if (todayPatterns.some((pattern) => line.toLowerCase().includes(pattern.toLowerCase()))) {
    score += 2;
  }
  if (/\b\d{1,2}:\d{2}\s?(am|pm)\b/i.test(line) || /\b\d{1,2}\s?(am|pm)\b/i.test(line)) {
    score += 2;
  }
  if (GENERIC_EVENT_LINE_REGEX.test(line)) {
    score -= 4;
  }
  if (line.length > 140) {
    score -= 1;
  }
  if (/[a-z]/i.test(line) && /\b(Show|Doors)\b/i.test(line) && /\b[A-Za-z]{4,}\b/.test(line)) {
    score += 1;
  }
  return score;
}

function dedupeAndLimit(lines, max = 5) {
  const seen = new Set();
  const unique = [];
  lines.forEach((line) => {
    const normalized = normalizeLine(line);
    if (!isUsefulEventLine(normalized)) {
      return;
    }
    const key = normalized.toLowerCase();
    if (seen.has(key)) {
      return;
    }
    seen.add(key);
    unique.push(normalized);
  });
  return unique.slice(0, max);
}

function getTomorrowFallbackEvents($, tomorrowPatterns) {
  return dedupeAndLimit(
    getCandidateLines($)
      .map((line) => ({ line, score: scoreLine(line, tomorrowPatterns) }))
      .filter((item) => {
        const normalized = normalizeLine(item.line);
        const hasTomorrowPattern = tomorrowPatterns.some((pattern) =>
          normalized.toLowerCase().includes(pattern.toLowerCase())
        );
        return item.score >= 4 && hasTomorrowPattern;
      })
      .sort((a, b) => b.score - a.score)
      .slice(0, 8)
      .map((item) => `(Tomorrow) ${item.line}`),
    5
  );
}

function parseCrystalBallroomEvents($) {
  const events = [];
  const selectors = [
    "#events h2",
    "#events h3",
    "a[href*='/events/']",
    "main h2",
    "main h3"
  ];

  $(selectors.join(",")).each((_, element) => {
    const title = cleanEventTitle($(element).text()).replace(/\*+/g, "").trim();
    if (!isUsefulEventLine(title) || NOISE_LINE_REGEX.test(title)) {
      return;
    }

    const containerText = normalizeLine($(element).parent().text());
    const dateMatch = containerText.match(
      /\b(?:Mon|Tue|Wed|Thu|Fri|Sat|Sun),?\s+[A-Za-z]{3,9}\s+\d{1,2},\s+\d{4}\b/i
    );
    const showMatch = containerText.match(/\bShow[:\s]*\d{1,2}(?::\d{2})?\s?(?:am|pm)\b/i);

    let details = "";
    if (dateMatch && showMatch) {
      details = `${dateMatch[0]} ${showMatch[0]}`;
    } else if (dateMatch) {
      details = dateMatch[0];
    } else if (showMatch) {
      details = showMatch[0];
    }

    events.push(details ? `${title} - ${details}` : title);
  });

  return dedupeAndLimit(events);
}

function parseCrystalFromBodyText($) {
  const bodyLines = $("body")
    .text()
    .split(/\n+/)
    .map(normalizeLine)
    .filter(Boolean);
  const events = [];

  for (let i = 0; i < bodyLines.length; i += 1) {
    const line = bodyLines[i];
    const hasDateAndShow =
      /\b(?:Mon|Tue|Wed|Thu|Fri|Sat|Sun),?\s+[A-Za-z]{3,9}\s+\d{1,2},\s+\d{4}\b/i.test(line) &&
      /\bShow[:\s]*\d{1,2}(?::\d{2})?\s?(?:am|pm)\b/i.test(line);
    if (!hasDateAndShow) {
      continue;
    }

    let title = "";
    for (let back = i - 1; back >= Math.max(0, i - 4); back -= 1) {
      const candidate = cleanEventTitle(bodyLines[back]).replace(/\*+/g, "").trim();
      if (!isUsefulEventLine(candidate) || NOISE_LINE_REGEX.test(candidate)) {
        continue;
      }
      title = candidate;
      break;
    }

    if (!title) {
      continue;
    }

    const compactDetails = line.replace(/\*+/g, "").trim();
    events.push(`${title} - ${compactDetails}`);
  }

  return dedupeAndLimit(events);
}

function parseCrossroadsEvents($) {
  const events = [];

  $("a[href]").each((_, element) => {
    const href = ($(element).attr("href") || "").toLowerCase();
    if (!href || href.startsWith("#") || href.startsWith("javascript:")) {
      return;
    }
    if (!/(event|show|concert|ticket|product)/.test(href)) {
      return;
    }

    const title = cleanEventTitle($(element).text());
    if (!isUsefulEventLine(title) || CROSSROADS_NOISE_REGEX.test(title)) {
      return;
    }

    const contextText = getTextFromNearestContainer($, element);
    const hasDateOrTime =
      /\b(?:mon|tue|wed|thu|fri|sat|sun)\b/i.test(contextText) ||
      /\b\d{1,2}(?::\d{2})?\s?(?:am|pm)\b/i.test(contextText);

    if (!hasDateOrTime && title.split(/\s+/).length < 3) {
      return;
    }

    const timeFragment = getTimeFragment(contextText);
    const eventLine = timeFragment ? `${title} - ${timeFragment}` : title;
    if (!isUsefulEventLine(eventLine) || CROSSROADS_NOISE_REGEX.test(eventLine)) {
      return;
    }
    events.push(eventLine);
  });

  return dedupeAndLimit(events);
}

function extractRockwellEventsFromCalendarDom($, days = 7) {
  const events = [];
  const allowedDates = buildUpcomingDateKeySet(days);
  let currentDate = "";

  $("a[href*='/calendar/']").each((_, element) => {
    const href = ($(element).attr("href") || "").trim();
    const text = cleanEventTitle($(element).text());

    const dateMatch = href.match(/\/calendar\/(\d{4}-\d{2}-\d{2})\/?$/);
    if (dateMatch) {
      currentDate = dateMatch[1];
      return;
    }

    const isEventLink = /\/calendar\/[^/]+\/?$/.test(href) && !/\/calendar\/(month|list)\//.test(href);
    if (!isEventLink || !allowedDates.has(currentDate)) {
      return;
    }
    if (!isUsefulEventLine(text) || /sold out/i.test(text)) {
      return;
    }

    events.push({
      title: normalizeRecordTitle(text),
      dateText: currentDate,
      timeText: ""
    });
  });

  return events.slice(0, 20);
}

function extractBurrenBackroomEventsFromText(text) {
  const events = [];
  const lines = text.split(/\n+/).map(normalizeLine).filter(Boolean);
  const validDays = getTodayAndTomorrowShortWeekdays();
  let currentDay = "";
  let inBackRoom = false;
  let pendingTime = "";

  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];

    const dayMatch = line.match(
      /^(MONDAY|TUESDAY|WEDNESDAY|THURSDAY|FRIDAY|SATURDAY|SUNDAY)\s+[A-Z]+\s+\d{1,2}$/i
    );
    if (dayMatch) {
      currentDay = dayMatch[1];
      inBackRoom = false;
      pendingTime = "";
      continue;
    }

    if (!currentDay) {
      continue;
    }

    if (/^THE BACK ROOM$/i.test(line)) {
      inBackRoom = true;
      pendingTime = "";
      continue;
    }

    if (/^THE FRONT ROOM$/i.test(line)) {
      inBackRoom = false;
      pendingTime = "";
      continue;
    }

    if (!inBackRoom) {
      continue;
    }

    if (/^\d{1,2}(?::\d{2})?\s?(?:am|pm):$/i.test(line)) {
      pendingTime = line.replace(/:$/, "");
      continue;
    }

    const dayShort = currentDay.slice(0, 3).toLowerCase();
    const isRelevantDay = validDays.some((d) => d.toLowerCase() === dayShort);
    if (!isRelevantDay) {
      continue;
    }

    const title = cleanEventTitle(line);
    if (!isUsefulEventLine(title) || /^(---|events calendar)$/i.test(title)) {
      continue;
    }
    if (title.split(/\s+/).length > 10) {
      continue;
    }
    if (/^(cover band|college night|free show|trivia night in)/i.test(title)) {
      continue;
    }

    const taggedDay = currentDay.charAt(0) + currentDay.slice(1).toLowerCase();
    const detail = pendingTime ? `${taggedDay} ${pendingTime}` : taggedDay;
    events.push(`${title} - ${detail}`);
    pendingTime = "";
  }

  return dedupeAndLimit(events);
}

function extractDeepCutsFromBostonShows(text) {
  const events = [];
  const lines = text.split(/\n+/).map(normalizeLine).filter(Boolean);
  let pendingDate = "";
  let pendingTime = "";

  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    if (/^(Mon|Tue|Wed|Thu|Fri|Sat|Sun),\s+[A-Za-z]{3}\s+\d{1,2}$/i.test(line)) {
      pendingDate = line;
      pendingTime = "";
      continue;
    }
    if (/^\d{1,2}(?::\d{2})?\s?(am|pm)$/i.test(line)) {
      pendingTime = line;
      continue;
    }
    if (line.startsWith("$") || /\/\s*18\+/.test(line)) {
      continue;
    }
    if (!pendingDate) {
      continue;
    }

    const title = cleanEventTitle(line);
    if (!isUsefulEventLine(title)) {
      continue;
    }
    const detail = pendingTime ? `${pendingDate} ${pendingTime}` : pendingDate;
    events.push(`${title} - ${detail}`);
    pendingDate = "";
    pendingTime = "";
  }

  return dedupeAndLimit(events);
}

function extractOnceFromDicePromoter(text) {
  const events = [];
  const lines = text.split(/\n+/).map(normalizeLine).filter(Boolean);
  let sawUpcoming = false;

  for (const line of lines) {
    if (/^Upcoming events$/i.test(line)) {
      sawUpcoming = true;
      continue;
    }
    if (!sawUpcoming) {
      continue;
    }
    if (/^Stay in the know$/i.test(line)) {
      break;
    }
    if (!isUsefulEventLine(line)) {
      continue;
    }
    if (/^(promoter|follow|upcoming events)$/i.test(line)) {
      continue;
    }
    events.push(line);
  }

  return dedupeAndLimit(events);
}

const SECTION_HEADING_BOUNDARY_DEFAULT = ["h1", "h2"];

function headingMatchesConfiguredKeyword(headingText, keyword) {
  const h = normalizeLine(headingText).toLowerCase();
  const k = normalizeLine(keyword).toLowerCase();
  if (!h || !k) {
    return false;
  }
  return h.includes(k);
}

function applySectionHeadingBoundary(phaseState, headingText, headingsConfig) {
  const allowed = Array.isArray(headingsConfig.allowed) ? headingsConfig.allowed : [];
  const excluded = Array.isArray(headingsConfig.excluded) ? headingsConfig.excluded : [];
  const normalizedHeading = normalizeLine(headingText);
  if (!normalizedHeading) {
    return;
  }
  for (const phrase of excluded) {
    if (headingMatchesConfiguredKeyword(normalizedHeading, phrase)) {
      phaseState.phase = "excluded";
      return;
    }
  }
  for (const phrase of allowed) {
    if (headingMatchesConfiguredKeyword(normalizedHeading, phrase)) {
      phaseState.phase = "collecting";
      return;
    }
  }
}

/**
 * Walks the DOM in document order and concatenates text only while `phase` is `collecting`.
 * Section boundaries are elements whose tag is in `headingsConfig.boundaryTags` (default h1–h2);
 * their text is matched against `allowed` / `excluded` phrase lists (see venues.json).
 */
function collectTextRespectingSectionHeadings($, headingsConfig) {
  if (!headingsConfig || typeof headingsConfig !== "object") {
    return "";
  }
  const boundaryList = Array.isArray(headingsConfig.boundaryTags)
    ? headingsConfig.boundaryTags
    : SECTION_HEADING_BOUNDARY_DEFAULT;
  const boundary = new Set(boundaryList.map((tag) => String(tag).toLowerCase()));
  const body = $("body").get(0);
  if (!body) {
    return "";
  }
  const phaseState = { phase: "waiting" };
  const chunks = [];
  const skipSubtreeTypes = new Set(["script", "style", "comment", "directive", "doctype", "cdata"]);

  function walkNode(node) {
    if (!node || !node.type) {
      return;
    }
    if (skipSubtreeTypes.has(node.type)) {
      return;
    }
    if (node.type === "text") {
      if (phaseState.phase !== "collecting") {
        return;
      }
      const piece = node.data || "";
      const trimmed = normalizeLine(piece);
      if (trimmed) {
        chunks.push(trimmed);
      }
      return;
    }
    if (node.type === "tag") {
      const tagName = (node.name || "").toLowerCase();
      if (boundary.has(tagName)) {
        const headingText = normalizeLine($(node).text());
        applySectionHeadingBoundary(phaseState, headingText, headingsConfig);
        return;
      }
    }
    const children = node.children || [];
    for (let i = 0; i < children.length; i += 1) {
      walkNode(children[i]);
    }
  }

  walkNode(body);
  return chunks.join("\n");
}

function extractSinclairEventsFromText(text) {
  const events = [];
  const lines = text.split(/\n+/).map(normalizeLine).filter(Boolean);
  let pendingTitle = "";

  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];

    const isDateLine = /^(Sun|Mon|Tue|Wed|Thu|Fri|Sat),\s+[A-Za-z]{3,9}\s+\d{1,2},\s+\d{4}$/i.test(line);
    if (isDateLine) {
      if (pendingTitle && isUsefulEventLine(pendingTitle)) {
        events.push({
          title: normalizeRecordTitle(pendingTitle),
          dateText: line,
          timeText: ""
        });
      }
      pendingTitle = "";
      continue;
    }

    if (/^Doors\s+\d{1,2}(?::\d{2})?\s?(AM|PM)\b/i.test(line)) {
      continue;
    }
    if (/^(Upcoming Events|Just Added|Search|Close|Sinclair Cambridge)$/i.test(line)) {
      continue;
    }

    if (isUsefulEventLine(line)) {
      if (!pendingTitle) {
        pendingTitle = cleanEventTitle(line);
      }
    }
  }

  return events.slice(0, 8);
}

function extractObriensEventsFromText(text) {
  const events = [];
  const lines = text.split(/\n+/).map(normalizeLine).filter(Boolean);
  const dateRegex =
    /^(Sunday|Monday|Tuesday|Wednesday|Thursday|Friday|Saturday),?\s+[A-Za-z]+\s+\d{1,2}(?:st|nd|rd|th)?(?:,\s*\d{4})?\s+\d{1,2}(?::\d{2})?\s?(am|pm)\b/i;

  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    if (!dateRegex.test(line)) {
      continue;
    }

    let title = "";
    for (let back = i - 1; back >= Math.max(0, i - 3); back -= 1) {
      const candidate = cleanEventTitle(lines[back]);
      if (!isUsefulEventLine(candidate)) {
        continue;
      }
      if (/^(Broken String Booking Presents|Mass Concerts Presents|Singout Presents|The Sound Cover Presents|Orchard Skateshop Presents|TCB Hardcore Presents|ANTI PSYCHOTICS PRESENTS|Lower Worlds Booking Presents|Winteroad Institute Presents|Illegally Blind Presents)$/i.test(candidate)) {
        continue;
      }
      title = candidate;
      break;
    }

    if (!title) {
      continue;
    }
    const normalizedDate = line.replace(/(\d{1,2})(st|nd|rd|th)/gi, "$1");
    events.push(`${title} - ${normalizedDate}`);
  }

  return dedupeAndLimit(events);
}

function extractObriensEventsFromDo617Html(html) {
  const events = [];
  const now = new Date();
  const start = new Date(now);
  start.setHours(0, 0, 0, 0);
  const end = new Date(start);
  end.setDate(start.getDate() + 7);
  const $ = cheerio.load(html);

  $("a[href*='/events/']").each((_, element) => {
    const href = ($(element).attr("href") || "").trim();
    const title = cleanEventTitle($(element).text());
    if (!isUsefulEventLine(title)) {
      return;
    }
    const dateMatch = href.match(/\/events\/(\d{4})\/(\d{1,2})\/(\d{1,2})\//);
    if (!dateMatch) {
      return;
    }

    const year = Number(dateMatch[1]);
    const month = Number(dateMatch[2]) - 1;
    const day = Number(dateMatch[3]);
    const date = new Date(year, month, day);
    if (date < start || date > end) {
      return;
    }
    const dateLabel = date.toLocaleDateString("en-US", {
      weekday: "short",
      month: "short",
      day: "numeric",
      year: "numeric"
    });
    events.push({ date, line: `${title} - ${dateLabel}` });
  });

  return dedupeAndLimit(
    events.sort((a, b) => a.date - b.date).map((item) => item.line),
    8
  );
}

function extractStructuredEventsFromDo617VenueHtml(html) {
  const records = [];
  const now = new Date();
  const start = new Date(now);
  start.setHours(0, 0, 0, 0);
  const end = new Date(start);
  end.setDate(start.getDate() + 7);
  const $ = cheerio.load(html);

  $("a[href*='/events/']").each((_, element) => {
    const href = ($(element).attr("href") || "").trim();
    const title = normalizeRecordTitle($(element).text());
    if (!isUsefulEventLine(title)) {
      return;
    }
    const dateMatch = href.match(/\/events\/(\d{4})\/(\d{1,2})\/(\d{1,2})\//);
    if (!dateMatch) {
      return;
    }

    const year = Number(dateMatch[1]);
    const month = Number(dateMatch[2]) - 1;
    const day = Number(dateMatch[3]);
    const date = new Date(year, month, day);
    if (date < start || date > end) {
      return;
    }

    const dateText = date.toLocaleDateString("en-US", {
      weekday: "short",
      month: "short",
      day: "numeric",
      year: "numeric"
    });

    let timeText = "";
    const parentText = normalizeLine($(element).parent().text());
    const timeMatch = parentText.match(/\b\d{1,2}:\d{2}\s?(?:AM|PM)\b/i);
    if (timeMatch) {
      timeText = timeMatch[0].toUpperCase();
    }

    records.push({ date, title, dateText, timeText });
  });

  return records
    .sort((a, b) => a.date - b.date)
    .slice(0, 10)
    .map(({ title, dateText, timeText }) => ({ title, dateText, timeText }));
}

function extractMiddleEastStructuredEvents(text) {
  const lines = text.split(/\n+/).map(normalizeLine).filter(Boolean);
  const records = [];
  let currentDate = "";
  let currentTitle = "";
  let currentShowTime = "";

  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    if (/^(Sun|Mon|Tue|Wed|Thu|Fri|Sat)\s+\d{1,2}\.\d{1,2}$/i.test(line)) {
      const parts = line.split(/\s+/);
      const weekday = parts[0];
      const [month, day] = parts[1].split(".");
      currentDate = `${weekday}, ${Number(month)}/${Number(day)}`;
      currentTitle = "";
      currentShowTime = "";
      continue;
    }

    if (!currentDate) {
      continue;
    }

    if (line.startsWith("@ ")) {
      continue;
    }

    if (/^Show:\s*\d{1,2}:\d{2}(AM|PM)?$/i.test(line) || /^Show:\s*\d{1,2}:\d{2}\s?(am|pm)$/i.test(line)) {
      currentShowTime = line.replace(/^Show:\s*/i, "").toUpperCase();
      if (currentTitle) {
        records.push({
          title: normalizeRecordTitle(currentTitle),
          dateText: currentDate,
          timeText: currentShowTime
        });
      }
      continue;
    }

    if (/^(The Middle East presents:|The Middle East & ZuZu present:|All Ages|18 and up|21 and up)$/i.test(line)) {
      continue;
    }

    if (isUsefulEventLine(line) && line.length >= 5 && line.length <= 120) {
      currentTitle = line;
    }
  }

  return records.slice(0, 10);
}

function extractCrystalStructuredEvents(text) {
  const lines = text.split(/\n+/).map(normalizeLine).filter(Boolean);
  const records = [];
  for (let i = 0; i < lines.length; i += 1) {
    const titleLine = lines[i];
    if (!isUsefulEventLine(titleLine)) {
      continue;
    }

    const next = lines[i + 1] || "";
    const dateMatch = next.match(/\b(Sun|Mon|Tue|Wed|Thu|Fri|Sat),\s+[A-Za-z]{3,9}\s+\d{1,2},\s+\d{4}\b/i);
    const showMatch = next.match(/\bShow\s+(\d{1,2}:\d{2}\s?(?:am|pm))\b/i);
    if (!dateMatch) {
      continue;
    }

    records.push({
      title: normalizeRecordTitle(titleLine),
      dateText: dateMatch[0],
      timeText: showMatch ? showMatch[1].toUpperCase() : ""
    });
  }
  return records.slice(0, 10);
}

function extractCrystalStructuredEventsFromBody(bodyText) {
  const records = [];
  const normalized = normalizeLine(bodyText);
  const pattern =
    /([A-Za-z0-9&:'.,!()\-\/\u2013\u2014 ]{4,120}?)\s+(Sun|Mon|Tue|Wed|Thu|Fri|Sat),\s+([A-Za-z]{3,9}\s+\d{1,2},\s+\d{4})\s+Show\s+(\d{1,2}:\d{2}\s?(?:am|pm))/gi;
  let match = pattern.exec(normalized);
  while (match) {
    const title = normalizeRecordTitle(match[1]);
    if (isUsefulEventLine(title) && !/^(Event Search|Buy Tickets|Live Events)$/i.test(title)) {
      records.push({
        title,
        dateText: `${match[2]}, ${match[3]}`,
        timeText: match[4].toUpperCase()
      });
    }
    match = pattern.exec(normalized);
  }
  return records.slice(0, 10);
}

async function scrapeVenueTonight(venue) {
  const todayPatterns = getTodayPatterns();
  const tomorrowPatterns = getTomorrowPatterns();
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 12000);

  try {
    const response = await fetch(venue.website, {
      headers: { "User-Agent": USER_AGENT, Accept: "text/html" },
      signal: controller.signal
    });

    if (!response.ok) {
      return {
        id: venue.id,
        name: venue.name,
        city: venue.city,
        website: venue.website,
        events: [],
        error: `Website responded ${response.status}`
      };
    }

    const html = await response.text();
    const $ = cheerio.load(html);
    const websiteHost = new URL(venue.website).hostname.toLowerCase();
    const isCrossroadsSite =
      websiteHost.includes("crossroadspresents.com") || websiteHost.includes("brightonmusichall.com");
    const isCrystalSite = websiteHost.includes("crystalballroomboston.com");
    const isRockwellSite = websiteHost.includes("therockwell.org");
    const isBurrenSite = websiteHost.includes("burren.com");
    const isSinclairSite = websiteHost.includes("sinclaircambridge.com");
    const isObriensSite = websiteHost.includes("obrienspubboston.com");

    let venueSpecificEvents = [];
    let structuredEvents = [];
    let sourceUsed = "venue website";
    const sinclairSectionHeadings = isSinclairSite ? venue.scrape?.sectionHeadings : null;
    if (isSinclairSite) {
      const sinclairSourceText = sinclairSectionHeadings
        ? collectTextRespectingSectionHeadings($, sinclairSectionHeadings)
        : $("body").text();
      structuredEvents = extractSinclairEventsFromText(sinclairSourceText);
      venueSpecificEvents = structuredEvents.map((record) => formatEventRecord(record));
      if (structuredEvents.length > 0) {
        sourceUsed = sinclairSectionHeadings ? "Sinclair public listings" : "Sinclair events list";
      }
    }

    if (isObriensSite) {
      venueSpecificEvents = extractObriensEventsFromText($("body").text());
      if (venueSpecificEvents.length > 0) {
        sourceUsed = "O'Brien's schedule list";
      }
      if (venueSpecificEvents.length === 0) {
        const do617Response = await fetch("https://www.do617.com/venues/o-brien-s-pub/month_events", {
          headers: { "User-Agent": USER_AGENT, Accept: "text/html" }
        });
        if (do617Response.ok) {
          const do617Html = await do617Response.text();
          const do617Records = extractStructuredEventsFromDo617VenueHtml(do617Html);
          venueSpecificEvents = do617Records.map((record) => formatEventRecord(record));
          if (do617Records.length > 0) {
            structuredEvents = do617Records;
            sourceUsed = "Do617 venue calendar";
          }
        }
      }
    }

    if (isRockwellSite) {
      const calendarResponse = await fetch("https://therockwell.org/calendar/month/", {
        headers: { "User-Agent": USER_AGENT, Accept: "text/html" }
      });
      if (calendarResponse.ok) {
        const calendarHtml = await calendarResponse.text();
        const calendarDom = cheerio.load(calendarHtml);
        const allRockwellRecords = extractRockwellEventsFromCalendarDom(calendarDom, 7);
        const musicOnlyRockwellRecords = await filterStructuredEventsByStreaming(
          allRockwellRecords,
          "rockwell"
        );
        structuredEvents = musicOnlyRockwellRecords;
        venueSpecificEvents = musicOnlyRockwellRecords.map((record) => formatEventRecord(record));
        if (musicOnlyRockwellRecords.length > 0) {
          sourceUsed = "Rockwell calendar";
        }
      }
    }

    if (isBurrenSite) {
      const musicResponse = await fetch("https://burren.com/music.html", {
        headers: { "User-Agent": USER_AGENT, Accept: "text/html" }
      });
      if (musicResponse.ok) {
        const musicHtml = await musicResponse.text();
        const musicText = cheerio.load(musicHtml)("body").text();
        venueSpecificEvents = extractBurrenBackroomEventsFromText(musicText);
        if (venueSpecificEvents.length > 0) {
          sourceUsed = "Burren music calendar";
        }
      }
    }

    if (venue.id === "deep-cuts" && venueSpecificEvents.length === 0) {
      const altResponse = await fetch("https://bostonshows.org/venues/deep-cuts.html", {
        headers: { "User-Agent": USER_AGENT, Accept: "text/html" }
      });
      if (altResponse.ok) {
        const altHtml = await altResponse.text();
        const altText = cheerio.load(altHtml)("body").text();
        venueSpecificEvents = extractDeepCutsFromBostonShows(altText);
        if (venueSpecificEvents.length > 0) {
          sourceUsed = "BostonShows venue calendar";
        }
      }
    }

    if (venue.id === "once-somerville" && venueSpecificEvents.length === 0) {
      const diceResponse = await fetch("https://dice.fm/promoters/once-ebod?lng=en-US", {
        headers: { "User-Agent": USER_AGENT, Accept: "text/html" }
      });
      if (diceResponse.ok) {
        const diceHtml = await diceResponse.text();
        const diceText = cheerio.load(diceHtml)("body").text();
        venueSpecificEvents = extractOnceFromDicePromoter(diceText);
        if (venueSpecificEvents.length > 0) {
          sourceUsed = "DICE promoter page";
        }
      }
    }

    if (venue.id === "middle-east-upstairs") {
      structuredEvents = extractMiddleEastStructuredEvents($("body").text());
      if (structuredEvents.length > 0) {
        venueSpecificEvents = structuredEvents.map((record) => formatEventRecord(record));
        sourceUsed = "Middle East events list";
      } else {
        const do617Response = await fetch("https://www.do617.com/venues/the-middle-east-upstairs", {
          headers: { "User-Agent": USER_AGENT, Accept: "text/html" }
        });
        if (do617Response.ok) {
          const do617Html = await do617Response.text();
          const do617Records = extractStructuredEventsFromDo617VenueHtml(do617Html);
          if (do617Records.length > 0) {
            structuredEvents = do617Records;
            venueSpecificEvents = do617Records.map((record) => formatEventRecord(record));
            sourceUsed = "Do617 venue calendar";
          }
        }
      }
    }

    if (venue.id === "crystal-ballroom") {
      structuredEvents = extractCrystalStructuredEvents($("body").text());
      if (structuredEvents.length > 0) {
        venueSpecificEvents = structuredEvents.map((record) => formatEventRecord(record));
        sourceUsed = "Crystal Ballroom events list";
      } else {
        const fallbackRecords = extractCrystalStructuredEventsFromBody($("body").text());
        if (fallbackRecords.length > 0) {
          structuredEvents = fallbackRecords;
          venueSpecificEvents = fallbackRecords.map((record) => formatEventRecord(record));
          sourceUsed = "Crystal Ballroom events list";
        }
      }
    }

    const crystalEvents = isCrystalSite ? parseCrystalBallroomEvents($) : [];
    const crossroadsEvents = isCrossroadsSite ? parseCrossroadsEvents($) : [];
    const jsonLdEvents = parseJsonLdEvents($);
    const linkedEvents = parseLinkedEvents($);
    const fallbackEvents = getCandidateLines($)
      .map((line) => ({ line, score: scoreLine(line, todayPatterns) }))
      .filter((item) => item.score >= 3)
      .sort((a, b) => b.score - a.score)
      .slice(0, 12)
      .map((item) => item.line);

    // For known JS-heavy Crossroads pages, prefer explicit selectors and skip noisy fallback text.
    const crystalTextEvents = isCrystalSite ? parseCrystalFromBodyText($) : [];

    const sinclairUsesSectionHeadingsOnly = Boolean(isSinclairSite && sinclairSectionHeadings);
    const uniqueEvents = isCrossroadsSite
      ? dedupeAndLimit([...crossroadsEvents, ...jsonLdEvents]).filter(
          (line) => !CROSSROADS_NOISE_REGEX.test(line)
        )
      : sinclairUsesSectionHeadingsOnly
        ? dedupeAndLimit([...venueSpecificEvents])
        : dedupeAndLimit([
            ...venueSpecificEvents,
            ...crystalEvents,
            ...crystalTextEvents,
            ...jsonLdEvents,
            ...linkedEvents,
            ...fallbackEvents
          ]);

    const finalEvents =
      uniqueEvents.length > 0 ? uniqueEvents : getTomorrowFallbackEvents($, tomorrowPatterns);
    if (finalEvents.length > 0 && sourceUsed === "venue website" && venueSpecificEvents.length === 0) {
      sourceUsed = "venue website";
    }

    return {
      id: venue.id,
      name: venue.name,
      city: venue.city,
      website: venue.website,
      events: finalEvents,
      structuredEvents,
      sourceUsed
    };
  } catch (error) {
    return {
      id: venue.id,
      name: venue.name,
      city: venue.city,
      website: venue.website,
      events: [],
      error: "Scrape failed"
    };
  } finally {
    clearTimeout(timeout);
  }
}

app.get("/api/tonight", async (_, res) => {
  try {
    const rawVenues = await fs.readFile(VENUES_PATH, "utf8");
    const venues = JSON.parse(rawVenues);
    const blocklistPhrases = await loadGlobalEventBlocklistPhrases();
    const rawResults = await Promise.all(venues.map((venue) => scrapeVenueTonight(venue)));
    const results = rawResults.map((venueResult) => applyGlobalEventBlocklist(venueResult, blocklistPhrases));
    const calendarDays = buildCalendarFromResults(results);

    res.json({
      generatedAt: new Date().toISOString(),
      results,
      days: calendarDays
    });
  } catch (error) {
    res.status(500).json({
      generatedAt: new Date().toISOString(),
      results: [],
      error: "Failed to load tonight data"
    });
  }
});

app.use(express.static(ROOT_DIR));

app.listen(PORT, () => {
  console.log(`Server running at http://localhost:${PORT}`);
});
