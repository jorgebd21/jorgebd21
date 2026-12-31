import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';

const LAT = 37.1773;
const LON = -3.5986;
const DEFAULT_USER = 'jorgebd';
const TIMEOUT_MS = 8000;
const ASSETS_DIR = path.resolve(process.cwd(), 'assets');

const WMO_LABELS = new Map([
  [0, 'Clear'],
  [1, 'Mainly clear'],
  [2, 'Partly cloudy'],
  [3, 'Overcast'],
  [45, 'Fog'],
  [48, 'Rime fog'],
  [51, 'Light drizzle'],
  [53, 'Drizzle'],
  [55, 'Dense drizzle'],
  [56, 'Freezing drizzle'],
  [57, 'Freezing drizzle'],
  [61, 'Light rain'],
  [63, 'Rain'],
  [65, 'Heavy rain'],
  [66, 'Freezing rain'],
  [67, 'Freezing rain'],
  [71, 'Light snow'],
  [73, 'Snow'],
  [75, 'Heavy snow'],
  [77, 'Snow grains'],
  [80, 'Rain showers'],
  [81, 'Rain showers'],
  [82, 'Heavy showers'],
  [85, 'Snow showers'],
  [86, 'Snow showers'],
  [95, 'Thunderstorm'],
  [96, 'Thunderstorm'],
  [99, 'Thunderstorm'],
]);

const THEMES = {
  dark: {
    name: 'dark',
    bg: '#0d1117',
    bgHeader: '#161b22',
    border: '#30363d',
    divider: '#21262d',
    text: '#e6edf3',
    textMuted: '#8b949e',
    prompt: '#58a6ff',
    ok: '#3fb950',
    warn: '#d29922',
    info: '#58a6ff',
    accent: '#3fb950',
    accentAlt: '#58a6ff',
    radarGrid: '#238636',
    radarRing: '#30363d',
    radarBg: '#0b1512',
    dotClose: '#ff5f56',
    dotMin: '#ffbd2e',
    dotMax: '#27c93f',
    pillBg: 'rgba(63, 185, 80, 0.12)',
    pillBorder: 'rgba(63, 185, 80, 0.35)',
    labelKey: '#8b949e',
    labelVal: '#e6edf3',
    sweepColor: '#3fb950',
  },
  light: {
    name: 'light',
    bg: '#f6f8fa',
    bgHeader: '#eaeef2',
    border: '#d0d7de',
    divider: '#d8dee4',
    text: '#1f2328',
    textMuted: '#57606a',
    prompt: '#0969da',
    ok: '#1a7f37',
    warn: '#9a6700',
    info: '#0969da',
    accent: '#1a7f37',
    accentAlt: '#0969da',
    radarGrid: '#1a7f37',
    radarRing: '#b7c2cc',
    radarBg: '#eef6f0',
    dotClose: '#ff5f56',
    dotMin: '#ffbd2e',
    dotMax: '#27c93f',
    pillBg: 'rgba(26, 127, 55, 0.10)',
    pillBorder: 'rgba(26, 127, 55, 0.30)',
    labelKey: '#57606a',
    labelVal: '#1f2328',
    sweepColor: '#1a7f37',
  },
};

function escapeXml(value) {
  return String(value)
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&apos;');
}

function sanitizeUser(rawUser) {
  const candidate = String(rawUser || '').trim();
  if (/^[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,38})$/.test(candidate)) {
    return candidate;
  }
  return DEFAULT_USER;
}

function formatRelativeTime(isoTimestamp) {
  const parsed = Date.parse(isoTimestamp);
  if (!Number.isFinite(parsed)) {
    return 'unknown';
  }

  const diffSec = Math.max(0, Math.floor((Date.now() - parsed) / 1000));
  if (diffSec < 60) return 'just now';

  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) return `${diffMin}m ago`;

  const diffHr = Math.floor(diffMin / 60);
  if (diffHr < 48) return `${diffHr}h ago`;

  const diffDay = Math.floor(diffHr / 24);
  if (diffDay < 60) return `${diffDay}d ago`;

  const diffMonth = Math.floor(diffDay / 30);
  return `${diffMonth}mo ago`;
}

async function fetchJson(url, headers = {}) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
  try {
    const res = await fetch(url, {
      headers,
      signal: controller.signal,
    });
    if (!res.ok) {
      throw new Error(`HTTP ${res.status}`);
    }
    return await res.json();
  } finally {
    clearTimeout(timer);
  }
}

async function getGranadaWeather() {
  const url =
    `https://api.open-meteo.com/v1/forecast` +
    `?latitude=${LAT}&longitude=${LON}` +
    `&current=temperature_2m,weather_code&timezone=Europe%2FMadrid`;

  try {
    const data = await fetchJson(url, {
      Accept: 'application/json',
      'User-Agent': 'profile-telemetry-svg/1.0',
    });

    const temp = data?.current?.temperature_2m;
    const code = data?.current?.weather_code;

    if (typeof temp !== 'number' || !Number.isFinite(temp)) {
      throw new Error('Invalid temperature payload');
    }

    const roundedTemp = `${Math.round(temp)}`;
    const condition = WMO_LABELS.get(code) ?? 'Clear';
    return { temp: roundedTemp, condition, ok: true };
  } catch (err) {
    console.warn(`[fallback] Open-Meteo unavailable: ${err?.message || 'error'}`);
    return { temp: '--', condition: 'Offline', ok: false };
  }
}

async function getLastPublicPush(user) {
  const url = `https://api.github.com/users/${encodeURIComponent(user)}/events/public?per_page=30`;
  const headers = {
    Accept: 'application/vnd.github+json',
    'User-Agent': 'profile-telemetry-svg/1.0',
    'X-GitHub-Api-Version': '2022-11-28',
  };

  if (process.env.GITHUB_TOKEN) {
    headers.Authorization = `Bearer ${process.env.GITHUB_TOKEN}`;
  }

  try {
    const events = await fetchJson(url, headers);
    if (!Array.isArray(events)) {
      throw new Error('Unexpected GitHub events payload');
    }

    // Strictly consider public events only; never expose repository names or paths.
    const publicEvents = events.filter((ev) => ev && ev.public === true && typeof ev.created_at === 'string');
    const latestPush = publicEvents.find((ev) => ev.type === 'PushEvent');
    const chosen = latestPush ?? publicEvents[0];

    if (!chosen) {
      return { lastPush: 'recent', ok: true };
    }

    return { lastPush: formatRelativeTime(chosen.created_at), ok: true };
  } catch (err) {
    console.warn(`[fallback] GitHub public events unavailable: ${err?.message || 'error'}`);
    return { lastPush: 'n/a', ok: false };
  }
}

function renderSvg(theme, telemetry) {
  const tempText = escapeXml(`${telemetry.temp}°C`);
  const conditionText = escapeXml(telemetry.condition);
  const lastPushText = escapeXml(telemetry.lastPush);
  const sweepId = `sweep-grad-${theme.name}`;
  const clipId = `radar-clip-${theme.name}`;
  const panelClipId = `panel-clip-${theme.name}`;
  const statusLabel = telemetry.weatherOk && telemetry.githubOk ? 'SYS: NOMINAL' : 'SYS: DEGRADED';

  return `<?xml version="1.0" encoding="UTF-8"?>
<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 840 220" width="840" height="220" role="img" aria-label="Systems telemetry profile header for Jorge Baeza Díaz">
  <title>Systems Telemetry Header</title>
  <desc>Low-level C++, Algorithmics, and Defense Systems profile status for Granada, Spain.</desc>
  <defs>
    <clipPath id="${panelClipId}">
      <rect x="0.5" y="0.5" width="839" height="219" rx="10" ry="10"/>
    </clipPath>
    <clipPath id="${clipId}">
      <circle cx="0" cy="0" r="36"/>
    </clipPath>
    <linearGradient id="${sweepId}" x1="0%" y1="0%" x2="100%" y2="0%">
      <stop offset="0%" stop-color="${theme.sweepColor}" stop-opacity="0"/>
      <stop offset="100%" stop-color="${theme.sweepColor}" stop-opacity="0.42"/>
    </linearGradient>
    <style>
      .mono {
        font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, "Liberation Mono", "Courier New", monospace;
      }
      .title-text {
        font-size: 11px;
        fill: ${theme.textMuted};
        letter-spacing: 0.2px;
      }
      .pill-text {
        font-size: 9.5px;
        font-weight: 600;
        fill: ${theme.accent};
        letter-spacing: 0.5px;
      }
      .cmd {
        font-size: 12.2px;
        font-weight: 600;
        fill: ${theme.text};
      }
      .line {
        font-size: 11.4px;
        fill: ${theme.text};
      }
      .muted {
        fill: ${theme.textMuted};
      }
      .prompt {
        fill: ${theme.prompt};
        font-weight: 700;
      }
      .tag-ok {
        fill: ${theme.ok};
        font-weight: 700;
      }
      .tag-warn {
        fill: ${theme.warn};
        font-weight: 700;
      }
      .tag-info {
        fill: ${theme.info};
        font-weight: 700;
      }
      .metric-key {
        font-size: 10.2px;
        fill: ${theme.labelKey};
        letter-spacing: 0.4px;
      }
      .metric-val {
        font-size: 10.2px;
        font-weight: 700;
        fill: ${theme.labelVal};
      }
      .metric-ok {
        fill: ${theme.ok};
      }
      .metric-alt {
        fill: ${theme.accentAlt};
      }
      .radar-caption {
        font-size: 8.8px;
        fill: ${theme.textMuted};
        letter-spacing: 1px;
      }
      .cursor {
        fill: ${theme.accent};
        animation: blink 1.05s steps(1, end) infinite;
      }
      .radar-sweep {
        animation: sweep 5.5s linear infinite;
      }
      .radar-blip {
        animation: blip 5.5s ease-in-out infinite;
      }
      .pulse-dot {
        animation: pulse 2.4s ease-in-out infinite;
      }
      @keyframes blink {
        0%, 49% { opacity: 1; }
        50%, 100% { opacity: 0; }
      }
      @keyframes sweep {
        from { transform: rotate(0deg); }
        to { transform: rotate(360deg); }
      }
      @keyframes blip {
        0%, 12% { opacity: 0.2; }
        22% { opacity: 1; }
        45%, 100% { opacity: 0.18; }
      }
      @keyframes pulse {
        0%, 100% { opacity: 1; }
        50% { opacity: 0.4; }
      }
      @media (prefers-reduced-motion: reduce) {
        .cursor,
        .radar-sweep,
        .radar-blip,
        .pulse-dot {
          animation: none !important;
        }
        .cursor { opacity: 1; }
        .radar-blip { opacity: 0.75; }
        .pulse-dot { opacity: 1; }
      }
    </style>
  </defs>

  <g clip-path="url(#${panelClipId})">
    <!-- Background -->
    <rect x="0" y="0" width="840" height="220" fill="${theme.bg}"/>

    <!-- Terminal header bar -->
    <rect x="0" y="0" width="840" height="32" fill="${theme.bgHeader}"/>
    <line x1="0" y1="32" x2="840" y2="32" stroke="${theme.border}" stroke-width="1"/>

    <!-- Window control dots -->
    <circle cx="18" cy="16" r="4.5" fill="${theme.dotClose}" opacity="0.85"/>
    <circle cx="33" cy="16" r="4.5" fill="${theme.dotMin}" opacity="0.85"/>
    <circle cx="48" cy="16" r="4.5" fill="${theme.dotMax}" opacity="0.85"/>

    <!-- Header title -->
    <text x="68" y="20" class="mono title-text">jorgebd@ugr-systems: ~/profile --telemetry</text>

    <!-- Status pill -->
    <rect x="716" y="7" width="108" height="18" rx="9" ry="9" fill="${theme.pillBg}" stroke="${theme.pillBorder}" stroke-width="1"/>
    <circle cx="728" cy="16" r="2.8" fill="${theme.accent}" class="pulse-dot"/>
    <text x="736" y="19.5" class="mono pill-text">${statusLabel}</text>

    <!-- Left column: Terminal diagnostics -->
    <g transform="translate(26, 62)" class="mono">
      <text x="0" y="0" class="cmd">
        <tspan class="prompt">$</tspan>
        <tspan> ./whoami --target=low-level</tspan>
      </text>
      <rect x="220" y="-10" width="7.5" height="13" rx="1" class="cursor"/>

      <text x="0" y="34" class="line">
        <tspan class="tag-ok">[OK]</tspan>
        <tspan xml:space="preserve">  C++ / Systems core loaded (RAII &gt; raw pointers)</tspan>
      </text>

      <text x="0" y="61" class="line">
        <tspan class="tag-ok">[OK]</tspan>
        <tspan xml:space="preserve">  Focus: Low-level C++, Algorithmics &amp; Defense Systems</tspan>
      </text>

      <text x="0" y="88" class="line">
        <tspan class="tag-warn">[WARN]</tspan>
        <tspan xml:space="preserve"> Brain running in -O0 during UGR exam season</tspan>
      </text>

      <text x="0" y="115" class="line">
        <tspan class="tag-info">[INFO]</tspan>
        <tspan xml:space="preserve"> Granada telemetry: </tspan>
        <tspan fill="${theme.accent}" font-weight="600">${tempText}</tspan>
        <tspan class="muted"> · </tspan>
        <tspan>${conditionText}</tspan>
        <tspan class="muted"> | Last push: </tspan>
        <tspan fill="${theme.accentAlt}" font-weight="600">${lastPushText}</tspan>
      </text>

      <line x1="0" y1="133" x2="556" y2="133" stroke="${theme.divider}" stroke-width="1" stroke-dasharray="3 4"/>
      <text x="0" y="147" class="title-text" font-size="9.5">
        <tspan>*within statistically acceptable margins</tspan>
      </text>
    </g>

    <!-- Vertical divider -->
    <line x1="612" y1="46" x2="612" y2="202" stroke="${theme.divider}" stroke-width="1"/>

    <!-- Right column: Mini-radar & telemetry indicators -->
    <g transform="translate(726, 86)">
      <circle cx="0" cy="0" r="36" fill="${theme.radarBg}" stroke="${theme.radarGrid}" stroke-width="1" opacity="0.9"/>
      <circle cx="0" cy="0" r="24" fill="none" stroke="${theme.radarRing}" stroke-width="0.9" stroke-dasharray="2 3"/>
      <circle cx="0" cy="0" r="12" fill="none" stroke="${theme.radarRing}" stroke-width="0.9"/>
      <line x1="-36" y1="0" x2="36" y2="0" stroke="${theme.radarRing}" stroke-width="0.8"/>
      <line x1="0" y1="-36" x2="0" y2="36" stroke="${theme.radarRing}" stroke-width="0.8"/>

      <!-- Radar sweep rotated around (0, 0) -->
      <g clip-path="url(#${clipId})">
        <g class="radar-sweep">
          <path d="M 0 0 L 0 -36 A 36 36 0 0 1 31.18 -18 Z" fill="url(#${sweepId})"/>
          <line x1="0" y1="0" x2="31.18" y2="-18" stroke="${theme.sweepColor}" stroke-width="1.3" stroke-linecap="round"/>
        </g>
      </g>

      <!-- Subtle target blip -->
      <circle cx="15" cy="-14" r="2.4" fill="${theme.accent}" class="radar-blip"/>
      <circle cx="0" cy="0" r="2" fill="${theme.accent}"/>
    </g>

    <text x="726" y="136" text-anchor="middle" class="mono radar-caption">SIGNAL SWEEP</text>

    <!-- 3 micro-indicators -->
    <g transform="translate(636, 158)" class="mono">
      <text x="0" y="0" class="metric-key">SEGFAULTS:</text>
      <text x="180" y="0" text-anchor="end" class="metric-val metric-ok">0*</text>

      <text x="0" y="19" class="metric-key">UB_RISK:</text>
      <text x="180" y="19" text-anchor="end" class="metric-val metric-ok">LOW</text>

      <text x="0" y="38" class="metric-key">COFFEE_BUF:</text>
      <text x="180" y="38" text-anchor="end" class="metric-val metric-alt">84%</text>
    </g>
  </g>

  <!-- Crisp outer border -->
  <rect x="0.5" y="0.5" width="839" height="219" rx="10" ry="10" fill="none" stroke="${theme.border}" stroke-width="1"/>
</svg>
`;
}

async function main() {
  const ghUser = sanitizeUser(process.env.GH_USER);

  const [weather, github] = await Promise.all([
    getGranadaWeather(),
    getLastPublicPush(ghUser),
  ]);

  const telemetry = {
    temp: weather.temp,
    condition: weather.condition,
    weatherOk: weather.ok,
    lastPush: github.lastPush,
    githubOk: github.ok,
  };

  await mkdir(ASSETS_DIR, { recursive: true });

  const darkPath = path.join(ASSETS_DIR, 'scene-dark.svg');
  const lightPath = path.join(ASSETS_DIR, 'scene-light.svg');

  await Promise.all([
    writeFile(darkPath, renderSvg(THEMES.dark, telemetry), 'utf8'),
    writeFile(lightPath, renderSvg(THEMES.light, telemetry), 'utf8'),
  ]);

  console.log(
    `Generated telemetry SVGs for ${ghUser}: ` +
      `${telemetry.temp}°C · ${telemetry.condition} | Last push: ${telemetry.lastPush}`
  );
}

main().catch((err) => {
  console.error(`Fatal error generating telemetry SVGs: ${err?.message || err}`);
  process.exitCode = 1;
});
