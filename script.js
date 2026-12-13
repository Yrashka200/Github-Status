const STATUS_API = "https://www.githubstatus.com/api/v2";
const CACHE_KEY = "gitpulse-cache-v1";
const CACHE_TTL = 60 * 1000; 

let currentRange = 90; // По умолчанию 90 дней

const $ = (sel) => document.querySelector(sel);
const el = (id) => document.getElementById(id);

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

  // Last Updated реальное время
  if (timestamp) {
    const timeStr = new Date(timestamp).toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' });
    el("lastUpdated").textContent = opts.stale ? `Cached (${timeStr})` : `Today at ${timeStr}`;
  }

  // Metrics
  el("metricServices").textContent = components.length;
  const { map, dayKeys } = computeUptimeMap(incidentsList, currentRange);
  
  const avg = components.length
    ? components.reduce((sum, c) => sum + uptimePercent(c.name, map, dayKeys), 0) / components.length
    : 0;
  el("metricAvailability").textContent = components.length ? `${avg.toFixed(2)}%` : "—";

  const activeCount = active.length;
  el("metricIncidents").textContent = activeCount;
  el("metricIncidents").style.color = activeCount ? "var(--amber)" : "var(--text)";

  const resolved = incidentsList.filter((i) => i.resolved_at);
  const avgResolveMs = resolved.length
    ? resolved.reduce((s, i) => s + (new Date(i.resolved_at) - new Date(i.created_at)), 0) / resolved.length
    : 0;
  const avgHours = avgResolveMs / 3600000;
  el("metricResponse").textContent = resolved.length
    ? avgHours < 1 ? `${Math.round(avgResolveMs / 60000)} min` : `${avgHours.toFixed(1)} h`
    : "—";

  // Service List
  const serviceList = el("serviceList");
  if (!components.length) {
    serviceList.innerHTML = `<div class="service-skeleton">No components returned by the API.</div>`;
  } else {
    serviceList.innerHTML = components.map((c) => {
      const status = (c.status || "operational").toLowerCase();
      const statusTone = status === "operational" ? "green" : status === "degraded_performance" ? "amber" : "red";
      const label = status === "operational" ? "Operational" : status === "degraded_performance" ? "Degraded" : status === "partial_outage" ? "Partial outage" : "Major outage";

      // Отрисовка графиков исходя из выбранного диапазона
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

  // Activity List
  const activity = el("activityList");
  const recent = [...incidentsList]
    .sort((a, b) => new Date(b.created_at) - new Date(a.created_at))
    .slice(0, 5);

  if (!recent.length) {
    activity.innerHTML = `<div class="service-skeleton">No incidents recorded.</div>`;
  } else {
    activity.innerHTML = recent.map((inc) => {
      const isResolved = inc.status === "resolved" || !!inc.resolved_at;
      const tone = isResolved ? "success" : "neutral";
      const icon = isResolved
        ? `<svg viewBox="0 0 24 24"><path d="M20 6 9 17l-5-5"/></svg>`
        : `<svg viewBox="0 0 24 24"><path d="M12 8v4M12 16h.01"/><circle cx="12" cy="12" r="9"/></svg>`;
      const name = inc.name || "Incident";
      const comps = (inc.components || []).map((c) => c.name).join(", ") || "GitHub Services";
      return `
        <article class="activity-item">
          <span class="activity-icon ${tone}">${icon}</span>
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

// Инициализация переключателя периода
document.getElementById("rangeButton").addEventListener("click", () => {
  const ranges = [30, 60, 90];
  const nextIndex = (ranges.indexOf(currentRange) + 1) % ranges.length;
  currentRange = ranges[nextIndex];
  
  document.getElementById("rangeLabel").textContent = `${currentRange} days`;
  
  // Перерисовываем данные из кэша без запроса к серверу
  const cached = JSON.parse(localStorage.getItem(CACHE_KEY) || "null");
  if (cached) render(cached.summary, cached.incidents, cached.ts);
});

// Инициализация кнопки обновления
document.getElementById("refreshBtn").addEventListener("click", () => {
  el("refreshBtn").style.transform = "rotate(180deg)";
  setTimeout(() => el("refreshBtn").style.transform = "", 300);
  loadLiveData(true);
});

// Клик по Live-индикатору тоже обновляет
document.getElementById("liveIndicator").addEventListener("click", () => loadLiveData(true));

// Тема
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

// Модальное окно
const backdrop = el("modalBackdrop");
const openModal = () => {
  backdrop.hidden = false;
  document.body.style.overflow = "hidden";
  backdrop.querySelector("select").focus();
};
const closeModal = () => {
  backdrop.hidden = true;
  document.body.style.overflow = "";
};
el("reportButton").addEventListener("click", openModal);
el("modalClose").addEventListener("click", closeModal);
el("cancelButton").addEventListener("click", closeModal);
backdrop.addEventListener("click", (e) => { if (e.target === backdrop) closeModal(); });
document.addEventListener("keydown", (e) => {
  if (e.key === "Escape" && !backdrop.hidden) closeModal();
});

el("reportForm").addEventListener("submit", (e) => {
  e.preventDefault();
  closeModal();
  e.currentTarget.reset();
  const toast = el("toast");
  toast.classList.add("show");
  setTimeout(() => toast.classList.remove("show"), 3000);
});

// Запуск
setLiveState("connecting");
loadLiveData().finally(() => {
  setInterval(() => loadLiveData(true), CACHE_TTL);
});
