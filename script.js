const STATUS_API = "https://www.githubstatus.com/api/v2";
const CACHE_KEY = "gitpulse-cache-v1";
const CHECKS_KEY = "gitpulse-local-checks-v1";
const CACHE_TTL = 60 * 1000; 
const CHECK_TIMEOUT = 8000;
const CHECK_HISTORY_LIMIT = 1440;
const CHECK_SERVICES = [
  { id: "github", name: "GitHub.com", url: "https://github.com/robots.txt" },
  { id: "api", name: "GitHub API", url: "https://api.github.com/" },
  { id: "raw", name: "Raw content", url: "https://raw.githubusercontent.com/github/gitignore/main/README.md" },
  { id: "assets", name: "GitHub Assets", url: "https://github.githubassets.com/favicons/favicon.svg" },
  { id: "gist", name: "GitHub Gist", url: "https://gist.github.com/" },
  { id: "pages", name: "GitHub Pages", url: "https://github.io/" }
];

let currentRange = 90; // Default range: 90 days

const $ = (sel) => document.querySelector(sel);
const el = (id) => document.getElementById(id);
let checkHistory = JSON.parse(localStorage.getItem(CHECKS_KEY) || "{}");
let checksRunning = false;

const formatTime = (dateStr) => {
  if (!dateStr) return "—";
  const d = new Date(dateStr);
  return d.toLocaleString(undefined, { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" });
};

const relativeTime = (dateStr) => {
  if (!dateStr) return "";
  const diff = Date.now() - new Date(dateStr).getTime();
  const mins = Math.round(diff / 60000);
  if (mins < 1) return "just now";
  if (mins < 60) return `${mins} min ago`;
  const hrs = Math.round(mins / 60);
  if (hrs < 24) return `${hrs} h ago`;
  const days = Math.round(hrs / 24);
  return `${days} d ago`;
};

const toneFor = (indicator) => {
  switch ((indicator || "").toLowerCase()) {
    case "none": return "green";
    case "minor": return "amber";
    case "major":
    case "critical": return "red";
    default: return "neutral";
  }
};

async function fetchJSON(url, timeoutMs = 10000) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(url, { signal: controller.signal, cache: "no-store" });
    if (!res.ok) throw new Error(`${res.status} ${res.statusText}`);
    return await res.json();
  } finally {
    clearTimeout(timer);
  }
}

async function loadLiveData(force = false) {
  try {
    const cached = JSON.parse(localStorage.getItem(CACHE_KEY) || "null");
    if (!force && cached && Date.now() - cached.ts < CACHE_TTL) {
      render(cached.summary, cached.incidents, cached.ts);
      return cached;
    }

    const [summary, incidents] = await Promise.all([
      fetchJSON(`${STATUS_API}/summary.json`),
      fetchJSON(`${STATUS_API}/incidents.json`)
    ]);

    const payload = { ts: Date.now(), summary, incidents };
    localStorage.setItem(CACHE_KEY, JSON.stringify(payload));
    render(summary, incidents, payload.ts);
    setLiveState("live");
    return payload;
  } catch (err) {
    console.error("[GitPulse] live data failed:", err);
    setLiveState("error");
    const cached = JSON.parse(localStorage.getItem(CACHE_KEY) || "null");
    if (cached) render(cached.summary, cached.incidents, cached.ts, { stale: true });
    return null;
  }
}

function setLiveState(state) {
  const label = el("liveLabel");
  const wrap = el("liveIndicator");
  wrap.dataset.state = state;
  if (state === "live") label.textContent = "Live";
  else if (state === "error") label.textContent = "Offline";
  else label.textContent = "Connecting…";
}

function computeUptimeMap(incidents, days) {
  const today = new Date();
  today.setHours(0, 0, 0, 0);
  const dayKeys = [];
  for (let i = days - 1; i >= 0; i--) {
    const d = new Date(today.getTime() - i * 86400000);
    dayKeys.push(d.toISOString().slice(0, 10));
  }
  const map = {}; 
  const severity = { none: 0, minor: 1, major: 2, critical: 3 };

  for (const inc of incidents) {
    const start = inc.created_at ? new Date(inc.created_at) : null;
    const end = inc.resolved_at ? new Date(inc.resolved_at) : new Date();
    if (!start) continue;

    let tone = "degraded";
    const updates = inc.incident_updates || [];
    const worst = updates.reduce((acc, u) => {
      const ind = (u.status || "").toLowerCase();
      const s = ind === "major_outage" ? 3 : ind === "partial_outage" ? 2 : ind === "degraded_performance" ? 1 : 0;
      return Math.max(acc, s);
    }, inc.status === "major" ? 2 : 1);
    if (worst >= 2) tone = "down";

    const comps = (inc.components || []).map((c) => c.name);
    if (comps.length === 0) continue;

    for (let t = start.getTime(); t <= end.getTime(); t += 86400000) {
      const key = new Date(t).toISOString().slice(0, 10);
      if (!dayKeys.includes(key)) continue;
      for (const name of comps) {
        map[name] = map[name] || {};
        const prev = map[name][key];
        if (!prev || severity[tone] > severity[prev]) map[name][key] = tone;
      }
    }
  }
  return { map, dayKeys };
}

function uptimePercent(componentName, map, dayKeys) {
  const comp = map[componentName] || {};
  let up = 0;
  for (const k of dayKeys) if (!comp[k]) up++;
  return (up / dayKeys.length) * 100;
}

function render(summary, incidents, timestamp, opts = {}) {
  const overall = summary.status || {};
  const components = (summary.components || []).filter((c) => c.showcase !== false);
  const active = summary.incidents || [];
  const incidentsList = incidents.incidents || [];

  // Header / Hero
  const tone = toneFor(overall.indicator);
  const overallLabel = {
    green: "All systems operational",
    amber: "Minor service issues",
    red: "Major service outage",
    neutral: "Status unavailable"
  }[tone];
  el("overallLabel").textContent = overallLabel;
  el("pulseDot").style.background = `var(--${tone === "neutral" ? "muted" : tone})`;
  el("pulseDot").style.boxShadow = `0 0 0 5px var(--${tone === "neutral" ? "panel-soft" : tone + "-soft"})`;

  if (tone === "green") el("heroTitle").innerHTML = `GitHub is <span>running smoothly.</span>`;
  else if (tone === "amber") el("heroTitle").innerHTML = `GitHub is <span>experiencing minor issues.</span>`;
  else if (tone === "red") el("heroTitle").innerHTML = `GitHub is <span>having a major outage.</span>`;
  else el("heroTitle").innerHTML = `GitHub status <span>unavailable.</span>`;

  // Show the actual update time.
  if (timestamp) {
    const timeStr = new Date(timestamp).toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' });
    el("lastUpdated").textContent = opts.stale ? `Cached (${timeStr})` : `Today at ${timeStr}`;
  }

  // Metrics
  el("metricServices").textContent = CHECK_SERVICES.length;
  const { map, dayKeys } = computeUptimeMap(incidentsList, currentRange);

  const activeCount = active.length;
  el("metricIncidents").textContent = activeCount;
  el("metricIncidents").style.color = activeCount ? "var(--amber)" : "var(--text)";

  // Service List
  const serviceList = el("serviceList");
  if (!components.length) {
    serviceList.innerHTML = `<div class="service-skeleton">No components returned by the API.</div>`;
  } else {
    serviceList.innerHTML = components.map((c) => {
      const status = (c.status || "operational").toLowerCase();
      const statusTone = status === "operational" ? "green" : status === "degraded_performance" ? "amber" : "red";
      const label = status === "operational" ? "Operational" : status === "degraded_performance" ? "Degraded" : status === "partial_outage" ? "Partial outage" : "Major outage";

      // Draw the chart for the selected range.
      const bars = dayKeys.map((k) => {
        const day = (map[c.name] || {})[k];
        const cls = day === "down" ? "red" : day === "degraded" ? "warning" : "";
        const title = day ? `${k}: ${day}` : `${k}: operational`;
        return `<span class="uptime-bar ${cls}" title="${title}"></span>`;
      }).join("");

      const uptime = uptimePercent(c.name, map, dayKeys).toFixed(2);
      const code = c.name.replace(/[^A-Za-z]/g, "").slice(0, 2).toUpperCase() || "GH";

      return `
        <article class="service-row">
          <div class="service-name">
            <span class="service-logo">${code}</span>
            <span>${c.name}</span>
          </div>
          <div class="uptime-bars" aria-label="${c.name} availability">${bars}</div>
          <div class="uptime-status ${statusTone}" title="Uptime ${currentRange}d: ${uptime}%">
            <span></span>${label}
          </div>
        </article>
      `;
    }).join("");
  }

  const activity = el("activityList");
  const recent = [...incidentsList]
    .sort((a, b) => new Date(b.created_at) - new Date(a.created_at))
    .slice(0, 5);

  if (!recent.length) {
    activity.innerHTML = `<div class="service-skeleton">No incidents recorded.</div>`;
  } else {
    activity.innerHTML = recent.map((inc) => {
      const isResolved = inc.status === "resolved" || !!inc.resolved_at;
      const activityTone = isResolved ? "success" : "neutral";
      const icon = isResolved
        ? `<svg viewBox="0 0 24 24"><path d="M20 6 9 17l-5-5"/></svg>`
        : `<svg viewBox="0 0 24 24"><path d="M12 8v4M12 16h.01"/><circle cx="12" cy="12" r="9"/></svg>`;
      const name = inc.name || "Incident";
      const comps = (inc.components || []).map((c) => c.name).join(", ") || "GitHub Services";
      return `
        <article class="activity-item">
          <span class="activity-icon ${activityTone}">${icon}</span>
          <div>
            <strong>${name}</strong>
            <p>${comps}</p>
            <time>${formatTime(inc.created_at)} · ${relativeTime(inc.created_at)}</time>
          </div>
        </article>
      `;
    }).join("");
  }
}

function recentSamples(serviceId) {
  const samples = checkHistory[serviceId];
  if (!Array.isArray(samples)) return [];
  const cutoff = Date.now() - 24 * 60 * 60 * 1000;
  return samples.filter((sample) =>
    sample && typeof sample.at === "number" && sample.at >= cutoff &&
    typeof sample.online === "boolean"
  );
}

function renderLocalChecks() {
  const serviceSamples = CHECK_SERVICES.map((service) => ({
    service,
    samples: recentSamples(service.id)
  }));
  const allSamples = serviceSamples.reduce((all, item) => all.concat(item.samples), []);
  const successfulSamples = allSamples.filter((sample) => sample.online);
  const availability = allSamples.length
    ? (successfulSamples.length / allSamples.length) * 100
    : null;
  const responseTimes = allSamples
    .filter((sample) => sample.online && Number.isFinite(sample.latency))
    .map((sample) => sample.latency);

  el("metricAvailability").textContent = availability === null ? "—" : `${availability.toFixed(2)}%`;
  el("metricAvailabilityTrend").textContent = allSamples.length ? "Last 24 hours" : "No samples yet";
  el("metricResponse").textContent = responseTimes.length
    ? `${Math.round(responseTimes.reduce((sum, latency) => sum + latency, 0) / responseTimes.length)} ms`
    : "—";

  const list = el("checkList");
  list.innerHTML = serviceSamples.map(({ service, samples }) => {
    const latest = samples[samples.length - 1];
    const uptime = samples.length
      ? `${((samples.filter((sample) => sample.online).length / samples.length) * 100).toFixed(1)}%`
      : "—";
    const state = !latest ? "Not checked" : latest.online ? "Reachable" : latest.error;
    const stateClass = !latest ? "neutral" : latest.online ? "success" : "failure";
    const latency = latest && latest.online ? `${latest.latency} ms` : "—";

    return `
      <article class="check-row">
        <div class="check-service">
          <strong>${service.name}</strong>
          <span class="check-state ${stateClass}">${state}</span>
        </div>
        <div class="check-values">
          <span><strong>${latency}</strong> response</span>
          <span><strong>${uptime}</strong> availability</span>
        </div>
      </article>
    `;
  }).join("");
}

async function probeService(service) {
  const controller = new AbortController();
  const startedAt = performance.now();
  const timer = setTimeout(() => controller.abort(), CHECK_TIMEOUT);

  try {
    const response = await fetch(service.url, {
      method: "GET",
      mode: "no-cors",
      signal: controller.signal,
      cache: "no-store"
    });
    const latency = Math.round(performance.now() - startedAt);
    const statusVisible = response.type !== "opaque";
    const online = statusVisible ? response.ok : true;
    return {
      at: Date.now(),
      online,
      latency,
      error: online ? "" : `HTTP ${response.status}`
    };
  } catch (error) {
    return {
      at: Date.now(),
      online: false,
      latency: null,
      error: error.name === "AbortError" ? "Timed out" : "No response"
    };
  } finally {
    clearTimeout(timer);
  }
}

async function runLocalChecks() {
  if (checksRunning) return;
  checksRunning = true;
  const button = el("runChecksButton");
  button.disabled = true;
  button.textContent = "Checking…";
  el("checkSummary").textContent = "Testing GitHub endpoints from this browser…";

  try {
    const results = await Promise.all(CHECK_SERVICES.map(async (service) => ({
      service,
      sample: await probeService(service)
    })));

    for (const { service, sample } of results) {
      const history = Array.isArray(checkHistory[service.id]) ? checkHistory[service.id] : [];
      const cutoff = Date.now() - 24 * 60 * 60 * 1000;
      checkHistory[service.id] = [...history, sample]
        .filter((entry) => entry.at >= cutoff)
        .slice(-CHECK_HISTORY_LIMIT);
    }

    renderLocalChecks();
    el("checkSummary").textContent = `Last checked at ${new Date().toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit" })} · stored locally`;
    try {
      localStorage.setItem(CHECKS_KEY, JSON.stringify(checkHistory));
    } catch (error) {
      console.error("[GitPulse] local check history could not be saved:", error);
      el("checkSummary").textContent = "Checks complete, but browser storage is unavailable.";
    }
  } finally {
    checksRunning = false;
    button.disabled = false;
    button.innerHTML = `<svg viewBox="0 0 24 24"><path d="M21 12a9 9 0 1 1-9-9c2.52 0 4.93 1 6.74 2.74L21 8"/><path d="M21 3v5h-5"/></svg>Run local checks`;
  }
}

// Initialize the time-range switcher.
document.getElementById("rangeButton").addEventListener("click", () => {
  const ranges = [30, 60, 90];
  const nextIndex = (ranges.indexOf(currentRange) + 1) % ranges.length;
  currentRange = ranges[nextIndex];
  
  document.getElementById("rangeLabel").textContent = `${currentRange} days`;
  
  // Re-render cached data without another request.
  const cached = JSON.parse(localStorage.getItem(CACHE_KEY) || "null");
  if (cached) render(cached.summary, cached.incidents, cached.ts);
});

// Initialize the refresh button.
document.getElementById("refreshBtn").addEventListener("click", () => {
  el("refreshBtn").style.transform = "rotate(180deg)";
  setTimeout(() => el("refreshBtn").style.transform = "", 300);
  loadLiveData(true);
  runLocalChecks();
});

// Clicking the live indicator also refreshes the data.
document.getElementById("liveIndicator").addEventListener("click", () => loadLiveData(true));

// Theme controls.
const themeToggle = el("themeToggle");
if (localStorage.getItem("gitpulse-theme") === "dark") {
  document.documentElement.dataset.theme = "dark";
}
themeToggle.addEventListener("click", () => {
  const next = document.documentElement.dataset.theme === "dark" ? "light" : "dark";
  if (next === "light") document.documentElement.removeAttribute("data-theme");
  else document.documentElement.dataset.theme = "dark";
  localStorage.setItem("gitpulse-theme", next);
});

el("runChecksButton").addEventListener("click", runLocalChecks);

// Start the monitors.
setLiveState("connecting");
loadLiveData().finally(() => {
  setInterval(() => loadLiveData(true), CACHE_TTL);
});
renderLocalChecks();
runLocalChecks();
setInterval(runLocalChecks, CACHE_TTL);
