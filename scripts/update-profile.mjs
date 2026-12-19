import { readFile, writeFile, mkdir } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..");
const ASSETS_DIR = path.join(ROOT, "assets");
const DOCS_DIR = path.join(ROOT, "docs");
const DATA_JSON_PATH = path.join(DOCS_DIR, "data.json");
const README_PATH = path.join(ROOT, "README.md");

const USERNAME = process.env.GITHUB_USERNAME || "amrsekilly";
const TOKEN = process.env.GITHUB_TOKEN;
const BLOG_FEED_URL = "https://amrsekilly.com/rss.xml";
const YOUTUBE_FEED_URL =
  "https://www.youtube.com/feeds/videos.xml?channel_id=UCInuN4NHVohVFjaj8qMzXKw";
const MAX_FEED_ITEMS = 3;
const MAX_TOP_REPOS = 6;
const MAX_BREAKDOWN_REPOS = 4;

const MONTHS_SHORT = [
  "Jan",
  "Feb",
  "Mar",
  "Apr",
  "May",
  "Jun",
  "Jul",
  "Aug",
  "Sep",
  "Oct",
  "Nov",
  "Dec",
];

function formatNumber(n) {
  return Number(n).toLocaleString("en-US");
}

function formatMonthYear(dateInput) {
  const d = new Date(dateInput);
  if (Number.isNaN(d.getTime())) return "";
  return `${MONTHS_SHORT[d.getUTCMonth()]} ${d.getUTCFullYear()}`;
}

function formatFullDate(dateInput) {
  const d = new Date(dateInput);
  const mon = MONTHS_SHORT[d.getUTCMonth()];
  const day = d.getUTCDate();
  const year = d.getUTCFullYear();
  return `${mon} ${day}, ${year}`;
}

function escapeXml(str) {
  return String(str)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

function decodeXmlEntities(str) {
  return String(str)
    .replaceAll("&apos;", "'")
    .replaceAll("&#39;", "'")
    .replaceAll("&quot;", '"')
    .replaceAll("&lt;", "<")
    .replaceAll("&gt;", ">")
    .replace(/&#(\d+);/g, (_, code) => String.fromCodePoint(Number(code)))
    .replace(/&#x([0-9a-fA-F]+);/g, (_, hex) =>
      String.fromCodePoint(parseInt(hex, 16))
    )
    .replaceAll("&amp;", "&");
}

function stripCdata(raw) {
  if (!raw) return "";
  return raw
    .trim()
    .replace(/^<!\[CDATA\[([\s\S]*?)\]\]>$/, "$1")
    .trim();
}

function extractTag(block, tagName) {
  const re = new RegExp(
    `<${tagName}(?:\\s[^>]*)?>([\\s\\S]*?)<\\/${tagName}>`,
    "i"
  );
  const match = block.match(re);
  return match ? decodeXmlEntities(stripCdata(match[1])) : "";
}

function extractAtomLink(block) {
  const altMatch = block.match(
    /<link[^>]*rel=["']alternate["'][^>]*href=["']([^"']+)["'][^>]*\/?>/i
  );
  if (altMatch) return decodeXmlEntities(altMatch[1]);
  const anyMatch = block.match(/<link[^>]*href=["']([^"']+)["'][^>]*\/?>/i);
  return anyMatch ? decodeXmlEntities(anyMatch[1]) : "";
}

async function graphql(query, variables = {}) {
  if (!TOKEN) {
    throw new Error("GITHUB_TOKEN environment variable is required.");
  }
  const res = await fetch("https://api.github.com/graphql", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${TOKEN}`,
      "Content-Type": "application/json",
      "User-Agent": `${USERNAME}-profile-updater`,
    },
    body: JSON.stringify({ query, variables }),
    signal: AbortSignal.timeout(15000),
  });

  if (!res.ok) {
    const body = await res.text();
    throw new Error(`GitHub GraphQL HTTP ${res.status}: ${body.slice(0, 400)}`);
  }

  const json = await res.json();
  if (json.errors?.length) {
    throw new Error(`GitHub GraphQL errors: ${JSON.stringify(json.errors)}`);
  }
  return json.data;
}

async function fetchGitHubMetrics() {
  let cursor = null;
  let hasNextPage = true;
  let totalStars = 0;
  let totalForks = 0;
  let followers = 0;
  let publicRepos = 0;
  let createdAt = "";
  const allRepos = [];

  const repoQuery = `
    query ($login: String!, $cursor: String) {
      user(login: $login) {
        createdAt
        followers {
          totalCount
        }
        repositories(
          first: 100
          after: $cursor
          ownerAffiliations: OWNER
          privacy: PUBLIC
        ) {
          totalCount
          pageInfo {
            hasNextPage
            endCursor
          }
          nodes {
            name
            url
            description
            stargazerCount
            forkCount
            isFork
            primaryLanguage {
              name
              color
            }
          }
        }
      }
    }
  `;

  while (hasNextPage) {
    const data = await graphql(repoQuery, { login: USERNAME, cursor });
    const user = data.user;
    if (!user) throw new Error(`GitHub user "${USERNAME}" not found.`);

    createdAt = user.createdAt;
    followers = user.followers.totalCount;
    publicRepos = user.repositories.totalCount;

    for (const repo of user.repositories.nodes) {
      totalStars += repo.stargazerCount;
      totalForks += repo.forkCount;
      allRepos.push(repo);
    }

    hasNextPage = user.repositories.pageInfo.hasNextPage;
    cursor = user.repositories.pageInfo.endCursor;
  }

  const topRepos = allRepos
    .filter((repo) => repo.stargazerCount > 0)
    .sort((a, b) => {
      if (b.stargazerCount !== a.stargazerCount) {
        return b.stargazerCount - a.stargazerCount;
      }
      return b.forkCount - a.forkCount;
    })
    .slice(0, MAX_TOP_REPOS)
    .map((repo) => ({
      name: repo.name,
      url: repo.url,
      description: repo.description || "",
      stars: repo.stargazerCount,
      forks: repo.forkCount,
      language: repo.primaryLanguage?.name || "",
      languageColor: repo.primaryLanguage?.color || "",
      isFork: Boolean(repo.isFork),
    }));

  const sinceYear = new Date(createdAt).getUTCFullYear();
  const currentYear = new Date().getUTCFullYear();

  const yearAliases = [];
  for (let year = sinceYear; year <= currentYear; year++) {
    yearAliases.push(`y${year}: contributionsCollection(from: "${year}-01-01T00:00:00Z", to: "${year}-12-31T23:59:59Z") {
      totalCommitContributions
      totalPullRequestContributions
      totalPullRequestReviewContributions
      totalIssueContributions
      restrictedContributionsCount
      contributionCalendar { totalContributions }
    }`);
  }

  const contribQuery = `
    query ($login: String!) {
      user(login: $login) {
        ${yearAliases.join("\n        ")}
      }
    }
  `;

  const contribData = await graphql(contribQuery, { login: USERNAME });
  const contribUser = contribData.user;

  let totalContributions = 0;
  const allYears = [];
  for (let year = sinceYear; year <= currentYear; year++) {
    const col = contribUser[`y${year}`] || {};
    const total = col.contributionCalendar?.totalContributions ?? 0;
    totalContributions += total;
    allYears.push({
      year,
      total,
      commits: col.totalCommitContributions ?? 0,
      prs: col.totalPullRequestContributions ?? 0,
      reviews: col.totalPullRequestReviewContributions ?? 0,
      issues: col.totalIssueContributions ?? 0,
      restricted: col.restrictedContributionsCount ?? 0,
    });
  }

  const startChartYear = Math.max(sinceYear, currentYear - 10);
  const chartYears = allYears.filter((entry) => entry.year >= startChartYear);

  let peak = chartYears[0] || { year: currentYear, total: 0 };
  for (const entry of chartYears) {
    if (entry.total >= peak.total) {
      peak = entry;
    }
  }

  const now = new Date();
  return {
    sinceYear,
    currentYear,
    followers,
    publicRepos,
    totalStars,
    totalForks,
    totalContributions,
    allYears,
    chartYears,
    topRepos,
    peak: { year: peak.year, count: peak.total },
    updatedAt: formatFullDate(now),
    updatedIso: now.toISOString(),
  };
}

function niceCeiling(maxValue) {
  if (maxValue <= 0) return 100;
  const halfTarget = maxValue / 2;
  const magnitude = Math.pow(10, Math.floor(Math.log10(halfTarget)));
  const normalized = halfTarget / magnitude;
  let step;
  if (normalized <= 1) step = 1 * magnitude;
  else if (normalized <= 2) step = 2 * magnitude;
  else if (normalized <= 2.5) step = 2.5 * magnitude;
  else if (normalized <= 5) step = 5 * magnitude;
  else if (normalized <= 7.5) step = 7.5 * magnitude;
  else step = 10 * magnitude;
  return Math.ceil(step * 2);
}

/**
 * Compute monotone cubic Bezier SVG path segments (Fritsch-Carlson method)
 * clamped so the curve never dips below `yFloor`.
 */
function buildMonotoneSplinePath(points, yFloor) {
  const n = points.length;
  if (n === 0) return "";
  if (n === 1) return `M ${points[0].x.toFixed(1)} ${points[0].y.toFixed(1)}`;

  const dx = [];
  const dy = [];
  const slopes = [];
  for (let i = 0; i < n - 1; i++) {
    dx.push(points[i + 1].x - points[i].x);
    dy.push(points[i + 1].y - points[i].y);
    slopes.push(dy[i] / dx[i]);
  }

  const tangents = new Array(n);
  tangents[0] = slopes[0];
  tangents[n - 1] = slopes[n - 2];

  for (let i = 1; i < n - 1; i++) {
    if (slopes[i - 1] * slopes[i] <= 0) {
      tangents[i] = 0;
    } else {
      tangents[i] = (slopes[i - 1] + slopes[i]) / 2;
    }
  }

  for (let i = 0; i < n - 1; i++) {
    if (Math.abs(slopes[i]) < 1e-6) {
      tangents[i] = 0;
      tangents[i + 1] = 0;
    } else {
      const a = tangents[i] / slopes[i];
      const b = tangents[i + 1] / slopes[i];
      const h = Math.hypot(a, b);
      if (h > 3) {
        const t = 3 / h;
        tangents[i] = t * a * slopes[i];
        tangents[i + 1] = t * b * slopes[i];
      }
    }
  }

  let d = `M ${points[0].x.toFixed(1)} ${points[0].y.toFixed(1)}`;
  for (let i = 0; i < n - 1; i++) {
    const p0 = points[i];
    const p1 = points[i + 1];
    const seg = dx[i] / 3;
    const cp1x = p0.x + seg;
    const cp1y = Math.min(yFloor, p0.y + tangents[i] * seg);
    const cp2x = p1.x - seg;
    const cp2y = Math.min(yFloor, p1.y - tangents[i + 1] * seg);
    d += ` C ${cp1x.toFixed(1)} ${cp1y.toFixed(1)}, ${cp2x.toFixed(1)} ${cp2y.toFixed(1)}, ${p1.x.toFixed(1)} ${p1.y.toFixed(1)}`;
  }
  return d;
}

const THEMES = {
  light: {
    bg: "#ffffff",
    border: "#e1e4e8",
    divider: "#e9ecf0",
    grid: "#e9ecf0",
    textPrimary: "#1a1d21",
    textSecondary: "#4d5560",
    textMuted: "#767f8c",
    accent: "#ff5100",
    gradTop: "0.18",
    gradBottom: "0.00",
    peakHalo: "0.18",
    baseline: "#c7cdd6",
  },
  dark: {
    bg: "#15181e",
    border: "#2a303b",
    divider: "#212630",
    grid: "#212630",
    textPrimary: "#f3f5f7",
    textSecondary: "#9aa3b0",
    textMuted: "#6f7886",
    accent: "#ff6a26",
    gradTop: "0.24",
    gradBottom: "0.00",
    peakHalo: "0.24",
    baseline: "#3b4352",
  },
};

function renderSvg(metrics, themeName) {
  const t = THEMES[themeName];
  const width = 840;
  const height = 276;

  const fontStack =
    "-apple-system, BlinkMacSystemFont, 'Segoe UI', 'Noto Sans', Helvetica, Arial, sans-serif";

  const kpis = [
    {
      label: "CONTRIBUTIONS",
      value: formatNumber(metrics.totalContributions),
      sub: `Since ${metrics.sinceYear}`,
    },
    {
      label: "STARS",
      value: formatNumber(metrics.totalStars),
      sub: "Across open source",
    },
    {
      label: "FORKS",
      value: formatNumber(metrics.totalForks),
      sub: "Community reuse",
    },
    {
      label: "FOLLOWERS",
      value: formatNumber(metrics.followers),
      sub: `${formatNumber(metrics.publicRepos)} public repos`,
    },
  ];

  const colLeft = 28;
  const colWidth = (width - colLeft * 2) / 4; // 196
  const kpiElements = kpis
    .map((kpi, idx) => {
      const cx = colLeft + colWidth * idx + colWidth / 2;
      const divider =
        idx > 0
          ? `<line x1="${colLeft + colWidth * idx}" y1="54" x2="${colLeft + colWidth * idx}" y2="108" stroke="${t.divider}" stroke-width="1"/>`
          : "";
      return `
  ${divider}
  <text x="${cx}" y="63" text-anchor="middle" fill="${t.textSecondary}" font-size="10.5" font-weight="600" letter-spacing="0.9">${escapeXml(kpi.label)}</text>
  <text x="${cx}" y="93" text-anchor="middle" fill="${t.textPrimary}" font-size="26" font-weight="700" letter-spacing="-0.4">${escapeXml(kpi.value)}</text>
  <text x="${cx}" y="111" text-anchor="middle" fill="${t.textMuted}" font-size="11">${escapeXml(kpi.sub)}</text>`;
    })
    .join("");

  // Chart coordinates
  const plotLeft = 60;
  const plotRight = 804;
  const plotTop = 169;
  const plotBottom = 240;
  const plotWidth = plotRight - plotLeft;
  const plotHeight = plotBottom - plotTop;

  const maxData = Math.max(...metrics.chartYears.map((d) => d.total), 0);
  const yMax = niceCeiling(maxData);
  const yMid = Math.round(yMax / 2);

  const count = metrics.chartYears.length;
  const points = metrics.chartYears.map((entry, idx) => {
    const x =
      count === 1
        ? plotLeft + plotWidth / 2
        : plotLeft + (idx / (count - 1)) * plotWidth;
    const y = plotBottom - (entry.total / yMax) * plotHeight;
    return { x, y, year: entry.year, value: entry.total };
  });

  const linePath = buildMonotoneSplinePath(points, plotBottom);
  const firstPt = points[0];
  const lastPt = points[points.length - 1];
  const areaPath = `${linePath} L ${lastPt.x.toFixed(1)} ${plotBottom.toFixed(1)} L ${firstPt.x.toFixed(1)} ${plotBottom.toFixed(1)} Z`;

  const yMidCoord = plotTop + plotHeight / 2;

  const gridLines = `
  <line x1="${plotLeft}" y1="${plotTop}" x2="${plotRight}" y2="${plotTop}" stroke="${t.grid}" stroke-width="1" stroke-dasharray="3,4"/>
  <line x1="${plotLeft}" y1="${yMidCoord.toFixed(1)}" x2="${plotRight}" y2="${yMidCoord.toFixed(1)}" stroke="${t.grid}" stroke-width="1" stroke-dasharray="3,4"/>
  <line x1="${plotLeft}" y1="${plotBottom}" x2="${plotRight}" y2="${plotBottom}" stroke="${t.baseline}" stroke-width="1"/>
  <text x="${plotLeft - 10}" y="${plotTop + 3.5}" text-anchor="end" fill="${t.textMuted}" font-size="10">${escapeXml(formatNumber(yMax))}</text>
  <text x="${plotLeft - 10}" y="${(yMidCoord + 3.5).toFixed(1)}" text-anchor="end" fill="${t.textMuted}" font-size="10">${escapeXml(formatNumber(yMid))}</text>
  <text x="${plotLeft - 10}" y="${plotBottom + 3.5}" text-anchor="end" fill="${t.textMuted}" font-size="10">0</text>`;

  const dotsAndLabels = points
    .map((pt) => {
      const isPeak = pt.year === metrics.peak.year;
      const halo = isPeak
        ? `<circle cx="${pt.x.toFixed(1)}" cy="${pt.y.toFixed(1)}" r="7.5" fill="${t.accent}" fill-opacity="${t.peakHalo}"/>`
        : "";
      const dot = isPeak
        ? `<circle cx="${pt.x.toFixed(1)}" cy="${pt.y.toFixed(1)}" r="4" fill="${t.accent}" stroke="${t.bg}" stroke-width="1.8"/>`
        : `<circle cx="${pt.x.toFixed(1)}" cy="${pt.y.toFixed(1)}" r="3" fill="${t.bg}" stroke="${t.accent}" stroke-width="1.8"/>`;
      const labelColor = isPeak ? t.accent : t.textMuted;
      const labelWeight = isPeak ? "600" : "400";
      return `
  ${halo}
  ${dot}<title>${pt.year}: ${formatNumber(pt.value)} contributions</title>
  <text x="${pt.x.toFixed(1)}" y="258" text-anchor="middle" fill="${labelColor}" font-size="10.5" font-weight="${labelWeight}">${pt.year}</text>`;
    })
    .join("");

  const firstYear = metrics.chartYears[0]?.year ?? metrics.sinceYear;
  const lastYear =
    metrics.chartYears[metrics.chartYears.length - 1]?.year ??
    metrics.currentYear;

  return `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}" role="img" aria-label="GitHub engineering footprint and annual contributions for ${escapeXml(USERNAME)}">
  <defs>
    <linearGradient id="area-grad-${themeName}" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0%" stop-color="${t.accent}" stop-opacity="${t.gradTop}"/>
      <stop offset="100%" stop-color="${t.accent}" stop-opacity="${t.gradBottom}"/>
    </linearGradient>
  </defs>
  <style>
    text { font-family: ${fontStack}; }
  </style>
  <rect x="0.5" y="0.5" width="${width - 1}" height="${height - 1}" rx="12" fill="${t.bg}" stroke="${t.border}" stroke-width="1"/>

  <text x="28" y="30" fill="${t.textSecondary}" font-size="11" font-weight="600" letter-spacing="0.8">ENGINEERING FOOTPRINT &#183; ${metrics.sinceYear}&#8211;${metrics.currentYear}</text>
  <text x="${width - 28}" y="30" text-anchor="end" fill="${t.textMuted}" font-size="11">Updated ${escapeXml(metrics.updatedAt)}</text>
  ${kpiElements}

  <line x1="28" y1="128" x2="${width - 28}" y2="128" stroke="${t.divider}" stroke-width="1"/>

  <text x="28" y="150" fill="${t.textPrimary}" font-size="12" font-weight="600">Annual Contributions (${firstYear}&#8211;${lastYear})</text>
  <text x="${width - 28}" y="150" text-anchor="end" fill="${t.textMuted}" font-size="11">Peak: ${escapeXml(formatNumber(metrics.peak.count))} (${metrics.peak.year})</text>
  ${gridLines}

  <path d="${areaPath}" fill="url(#area-grad-${themeName})"/>
  <path d="${linePath}" fill="none" stroke="${t.accent}" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/>
  ${dotsAndLabels}
</svg>
`;
}

function formatYoY(current, previous) {
  if (!previous || previous <= 0) return "—";
  const pct = Math.round(((current - previous) / previous) * 100);
  if (pct > 0) return `+${pct}%`;
  return `${pct}%`;
}

function renderBreakdownHtml(metrics) {
  const yearMap = new Map(metrics.allYears.map((y) => [y.year, y.total]));
  const yearRows = [...metrics.chartYears]
    .reverse()
    .map((entry) => {
      const prevTotal = yearMap.get(entry.year - 1);
      const yoy = formatYoY(entry.total, prevTotal);
      const isPeak = entry.year === metrics.peak.year;
      const peakBadge = isPeak ? ` <sup>Peak</sup>` : "";
      const url = `https://github.com/${USERNAME}?tab=overview&from=${entry.year}-01-01&to=${entry.year}-12-31`;
      return `      <tr><td><a href="${escapeXml(url)}">${entry.year}</a>${peakBadge}</td><td align="right">${escapeXml(formatNumber(entry.total))}</td><td align="right">${escapeXml(yoy)}</td></tr>`;
    })
    .join("\n");

  const breakdownRepos = metrics.topRepos
    .filter((r) => r.name.toLowerCase() !== USERNAME.toLowerCase())
    .slice(0, MAX_BREAKDOWN_REPOS);

  const repoRows = breakdownRepos
    .map((repo) => {
      const lang = repo.language || "—";
      return `      <tr><td><a href="${escapeXml(repo.url)}"><strong>${escapeXml(repo.name)}</strong></a></td><td>${escapeXml(lang)}</td><td align="right">${escapeXml(formatNumber(repo.stars))}</td><td align="right">${escapeXml(formatNumber(repo.forks))}</td></tr>`;
    })
    .join("\n");

  const firstYear = metrics.chartYears[0]?.year ?? metrics.sinceYear;
  const lastYear =
    metrics.chartYears[metrics.chartYears.length - 1]?.year ??
    metrics.currentYear;

  return `<table>
  <tr>
    <th align="left">Annual Contributions (${firstYear}&#8211;${lastYear})</th>
    <th align="left">Top Open-Source Repositories</th>
  </tr>
  <tr>
    <td valign="top">
      <table>
        <thead>
          <tr><th align="left">Year</th><th align="right">Contributions</th><th align="right">YoY</th></tr>
        </thead>
        <tbody>
${yearRows}
        </tbody>
      </table>
    </td>
    <td valign="top">
      <table>
        <thead>
          <tr><th align="left">Repository</th><th align="left">Language</th><th align="right">Stars</th><th align="right">Forks</th></tr>
        </thead>
        <tbody>
${repoRows}
        </tbody>
      </table>
    </td>
  </tr>
</table>`;
}

function extractAttr(block, tagName, attrName) {
  const re = new RegExp(
    `<${tagName}\\b[^>]*\\b${attrName}=["']([^"']+)["'][^>]*\\/?>`,
    "i"
  );
  const match = block.match(re);
  return match ? decodeXmlEntities(match[1]) : "";
}

async function fetchOgImage(articleUrl) {
  try {
    const res = await fetch(articleUrl, {
      headers: { "User-Agent": `${USERNAME}-profile-updater` },
      signal: AbortSignal.timeout(8000),
    });
    if (!res.ok) return "";
    const html = await res.text();
    const metaTags = html.match(/<meta\b[^>]*>/gi) || [];
    for (const key of ["og:image", "twitter:image"]) {
      for (const tag of metaTags) {
        const isMatch =
          /\b(?:property|name)=["']([^"']+)["']/i.exec(tag)?.[1]?.toLowerCase() ===
          key;
        if (!isMatch) continue;
        const content = /\bcontent=["']([^"']+)["']/i.exec(tag)?.[1];
        if (content) {
          return new URL(decodeXmlEntities(content), articleUrl).href;
        }
      }
    }
    return "";
  } catch {
    return "";
  }
}

async function fetchRssItems(url, kind) {
  const res = await fetch(url, {
    headers: { "User-Agent": `${USERNAME}-profile-updater` },
    signal: AbortSignal.timeout(10000),
  });
  if (!res.ok) {
    throw new Error(`${kind} feed HTTP ${res.status}`);
  }
  const xml = await res.text();
  const items = [];

  if (kind === "blog") {
    const blocks = xml.match(/<item\b[\s\S]*?<\/item>/gi) || [];
    for (const block of blocks) {
      const title = extractTag(block, "title");
      const link = extractTag(block, "link");
      const dateStr = extractTag(block, "pubDate");
      const dateObj = new Date(dateStr);
      if (title && link) {
        items.push({
          title,
          link,
          date: Number.isNaN(dateObj.getTime()) ? "" : dateObj.toISOString(),
          dateLabel: formatMonthYear(dateObj),
          thumbnail: "",
        });
      }
    }
  } else {
    const blocks = xml.match(/<entry\b[\s\S]*?<\/entry>/gi) || [];
    for (const block of blocks) {
      const title = extractTag(block, "title");
      const link = extractAtomLink(block);
      const dateStr =
        extractTag(block, "published") || extractTag(block, "updated");
      const dateObj = new Date(dateStr);
      const videoId = extractTag(block, "yt:videoId");
      const thumbnail = videoId
        ? `https://i.ytimg.com/vi/${videoId}/mqdefault.jpg`
        : extractAttr(block, "media:thumbnail", "url");
      if (title && link) {
        items.push({
          title,
          link,
          date: Number.isNaN(dateObj.getTime()) ? "" : dateObj.toISOString(),
          dateLabel: formatMonthYear(dateObj),
          thumbnail,
        });
      }
    }
  }

  return items
    .sort((a, b) => (Date.parse(b.date) || 0) - (Date.parse(a.date) || 0))
    .slice(0, MAX_FEED_ITEMS);
}

function renderHtmlList(items) {
  const lines = items.map((item) => {
    const dateLabel = item.dateLabel || formatMonthYear(item.date);
    const suffix = dateLabel
      ? ` <sub>${escapeXml(dateLabel).replaceAll(" ", "&#160;")}</sub>`
      : "";
    return `  <li><a dir="auto" href="${escapeXml(item.link)}">${escapeXml(item.title)}</a>${suffix}</li>`;
  });
  return `<ul>\n${lines.join("\n")}\n</ul>`;
}

function replaceSection(markdown, markerName, content) {
  const startTag = `<!-- ${markerName}:START -->`;
  const endTag = `<!-- ${markerName}:END -->`;
  const startIdx = markdown.indexOf(startTag);
  const endIdx = markdown.indexOf(endTag);
  if (startIdx === -1 || endIdx === -1 || endIdx < startIdx) {
    console.warn(
      `Markers ${startTag} / ${endTag} not found in README.md; skipping.`
    );
    return markdown;
  }
  const before = markdown.slice(0, startIdx + startTag.length);
  const after = markdown.slice(endIdx);
  return `${before}\n${content}\n${after}`;
}

async function readPreviousData() {
  try {
    const raw = await readFile(DATA_JSON_PATH, "utf8");
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

async function main() {
  await mkdir(ASSETS_DIR, { recursive: true });
  await mkdir(DOCS_DIR, { recursive: true });

  const previousData = await readPreviousData();

  console.log(`Fetching GitHub metrics for ${USERNAME}...`);
  const metrics = await fetchGitHubMetrics();
  console.log(
    `Metrics: ${metrics.totalContributions} contributions (${metrics.sinceYear}-${metrics.currentYear}), ` +
      `${metrics.totalStars} stars, ${metrics.totalForks} forks, ` +
      `${metrics.followers} followers, ${metrics.publicRepos} public repos, ` +
      `peak ${metrics.peak.count} in ${metrics.peak.year}, ` +
      `${metrics.topRepos.length} top repos`
  );

  await writeFile(
    path.join(ASSETS_DIR, "metrics-light.svg"),
    renderSvg(metrics, "light"),
    "utf8"
  );
  await writeFile(
    path.join(ASSETS_DIR, "metrics-dark.svg"),
    renderSvg(metrics, "dark"),
    "utf8"
  );
  console.log("Wrote assets/metrics-light.svg and assets/metrics-dark.svg");

  let readme = await readFile(README_PATH, "utf8");
  const originalReadme = readme;

  readme = replaceSection(
    readme,
    "METRICS-BREAKDOWN",
    renderBreakdownHtml(metrics)
  );
  console.log("Updated metrics breakdown section.");

  let articles = previousData?.articles || [];
  try {
    const blogItems = await fetchRssItems(BLOG_FEED_URL, "blog");
    if (blogItems.length > 0) {
      const prevThumbByLink = new Map(
        (previousData?.articles || []).map((item) => [item.link, item.thumbnail || ""])
      );
      articles = await Promise.all(
        blogItems.map(async (item) => {
          const fetched = await fetchOgImage(item.link);
          return {
            ...item,
            thumbnail: fetched || prevThumbByLink.get(item.link) || "",
          };
        })
      );
      const thumbCount = articles.filter((a) => Boolean(a.thumbnail)).length;
      readme = replaceSection(readme, "BLOG-POSTS", renderHtmlList(articles));
      console.log(
        `Updated blog section (${articles.length} items, ${thumbCount} thumbnails).`
      );
    } else {
      console.warn("Blog feed returned 0 items; keeping existing content.");
    }
  } catch (err) {
    console.warn(`Warning: failed to update blog feed: ${err.message}`);
  }

  let videos = previousData?.videos || [];
  try {
    const ytItems = await fetchRssItems(YOUTUBE_FEED_URL, "youtube");
    if (ytItems.length > 0) {
      videos = ytItems;
      readme = replaceSection(readme, "YOUTUBE-VIDEOS", renderHtmlList(ytItems));
      console.log(`Updated YouTube section (${ytItems.length} items).`);
    } else {
      console.warn("YouTube feed returned 0 items; keeping existing content.");
    }
  } catch (err) {
    console.warn(`Warning: failed to update YouTube feed: ${err.message}`);
  }

  const dashboardData = {
    username: USERNAME,
    sinceYear: metrics.sinceYear,
    currentYear: metrics.currentYear,
    updatedAt: metrics.updatedAt,
    updatedIso: metrics.updatedIso,
    summary: {
      totalContributions: metrics.totalContributions,
      totalStars: metrics.totalStars,
      totalForks: metrics.totalForks,
      followers: metrics.followers,
      publicRepos: metrics.publicRepos,
      peak: metrics.peak,
    },
    years: metrics.allYears,
    topRepos: metrics.topRepos,
    articles,
    videos,
  };

  await writeFile(
    DATA_JSON_PATH,
    JSON.stringify(dashboardData, null, 2) + "\n",
    "utf8"
  );
  console.log("Wrote docs/data.json");

  if (readme !== originalReadme) {
    await writeFile(README_PATH, readme, "utf8");
    console.log("Updated README.md");
  } else {
    console.log("README.md unchanged.");
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
