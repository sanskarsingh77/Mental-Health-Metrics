/* =========================================================
   Headspace Meter – frontend logic (talks to POST /predict)
   ========================================================= */

// ---- Configuration ---------------------------------------
const API_BASE_URL = "https://mental-health-metrics-d155.onrender.com"; // change if your FastAPI runs elsewhere
const SCORE_MAX = 10;                         // upper bound of the dial (visual only)
const REQUEST_TIMEOUT_MS = 20000;

const COUNTRIES = [
  "India", "USA", "Canada", "Australia", "UK", "Germany", "Mexico", "Turkey", "France",
  "Afghanistan", "Albania", "Algeria", "Argentina", "Austria", "Bangladesh", "Belgium",
  "Brazil", "Chile", "China", "Colombia", "Denmark", "Egypt", "Finland", "Greece",
  "Indonesia", "Ireland", "Israel", "Italy", "Japan", "Kenya", "Malaysia", "Nepal",
  "Netherlands", "New Zealand", "Nigeria", "Norway", "Pakistan", "Peru", "Philippines",
  "Poland", "Portugal", "Russia", "Saudi Arabia", "Singapore", "South Africa",
  "South Korea", "Spain", "Sri Lanka", "Sweden", "Switzerland", "Thailand", "UAE",
  "Ukraine", "Vietnam", "Other",
];

// ---- DOM helpers -----------------------------------------
const $ = (sel, root = document) => root.querySelector(sel);
const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];

const form = $("#predictForm");
const submitBtn = $("#submitBtn");
const formError = $("#formError");
const states = {
  idle: $("#stateIdle"),
  loading: $("#stateLoading"),
  result: $("#stateResult"),
  error: $("#stateError"),
};

// ---- Field rules (mirror the Pydantic model) --------------
const FIELDS = {
  Age:                     { type: "int",    min: 10, max: 100 },
  Gender:                  { type: "choice", radio: true },
  Country:                 { type: "text" },
  Academic_Level:          { type: "choice" },
  Most_Used_Platform:      { type: "choice" },
  Purpose_Of_Use:          { type: "choice" },
  Avg_Daily_Usage_Hours:   { type: "float",  min: 0, max: 24 },
  Daily_Unlocks:           { type: "int",    min: 0 },
  Study_Hours:             { type: "float",  min: 0, max: 24 },
  Physical_Activity_Hours: { type: "float",  min: 0, max: 24 },
  Sleep_Hours_Per_Night:   { type: "float",  min: 0, max: 24 },
  Stress_Level:            { type: "choice", radio: true },
};

// ---- UI state --------------------------------------------
function showState(name) {
  Object.entries(states).forEach(([key, el]) => (el.hidden = key !== name));
  if (name !== "idle" && matchMedia("(max-width: 980px)").matches) {
    $("#resultPanel").scrollIntoView({ behavior: "smooth", block: "start" });
  }
}

const fieldEl = (name) => $(`.field[data-field="${name}"]`);

function setFieldError(name, message) {
  const el = fieldEl(name);
  if (!el) return false;
  el.classList.add("invalid");
  $(".error-msg", el).textContent = message;
  return true;
}

function clearErrors() {
  $$(".field.invalid").forEach((el) => el.classList.remove("invalid"));
  formError.hidden = true;
  formError.textContent = "";
}

function showFormError(message) {
  formError.textContent = message;
  formError.hidden = false;
  formError.classList.remove("shake");
  void formError.offsetWidth;
  formError.classList.add("shake");
}

function setLoading(on) {
  submitBtn.disabled = on;
  submitBtn.classList.toggle("loading", on);
  $(".btn-label", submitBtn).textContent = on ? "Reading…" : "Check my headspace";
}

// ---- Validation ------------------------------------------
function collectAndValidate() {
  const payload = {};
  let firstInvalid = null;

  for (const [name, rule] of Object.entries(FIELDS)) {
    const raw = String(
      rule.radio ? $(`input[name="${name}"]:checked`)?.value ?? "" : form.elements[name].value
    ).trim();

    const fail = (msg) => { setFieldError(name, msg); firstInvalid ??= name; };

    if (raw === "") { fail(rule.type === "choice" ? "Please choose an option." : "This field is required."); continue; }
    if (rule.type === "text" || rule.type === "choice") { payload[name] = raw; continue; }

    const num = Number(raw);
    if (!Number.isFinite(num)) { fail("Enter a valid number."); continue; }
    if (rule.type === "int" && !Number.isInteger(num)) { fail("Enter a whole number."); continue; }
    if (rule.min !== undefined && num < rule.min) { fail(`Must be at least ${rule.min}.`); continue; }
    if (rule.max !== undefined && num > rule.max) { fail(`Must be at most ${rule.max}.`); continue; }
    payload[name] = num;
  }

  if (firstInvalid) {
    const target = fieldEl(firstInvalid);
    target.scrollIntoView({ behavior: "smooth", block: "center" });
    $("input:not([type=radio]), select", target)?.focus({ preventScroll: true });
    return null;
  }
  return payload;
}

// ---- API -------------------------------------------------
async function requestPrediction(payload) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
  try {
    const res = await fetch(`${API_BASE_URL}/predict`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Accept: "application/json" },
      body: JSON.stringify(payload),
      signal: controller.signal,
    });
    let body = null;
    try { body = await res.json(); } catch { /* not JSON */ }
    if (!res.ok) {
      const err = new Error("API error");
      err.status = res.status;
      err.body = body;
      throw err;
    }
    return body;
  } finally {
    clearTimeout(timer);
  }
}

function setApiStatus(online) {
  $("#apiDot").className = `dot ${online ? "online" : "offline"}`;
  $("#apiStatus").textContent = online ? "API online" : "API unreachable";
}

async function checkApi() {
  try {
    const res = await fetch(`${API_BASE_URL}/`, { signal: AbortSignal.timeout(5000) });
    setApiStatus(res.ok);
  } catch {
    setApiStatus(false);
  }
}

// ---- Error handling --------------------------------------
function handleError(err) {
  console.error(err);

  // 422 → map FastAPI/Pydantic errors onto the matching fields
  if (err.status === 422 && Array.isArray(err.body?.detail)) {
    const unmapped = [];
    err.body.detail.forEach((d) => {
      const name = d.loc?.[d.loc.length - 1];
      if (!(typeof name === "string" && setFieldError(name, d.msg))) unmapped.push(d.msg);
    });
    showState("idle");
    showFormError(unmapped.length
      ? `Validation failed: ${unmapped.join("; ")}`
      : "Some answers need another look — please fix the highlighted fields.");
    formError.scrollIntoView({ behavior: "smooth", block: "center" });
    return;
  }

  let title = "Something went wrong";
  let message = "An unexpected error occurred. Please try again.";

  if (err.name === "AbortError") {
    title = "That took too long";
    message = "The server didn't respond in time. Please try again in a moment.";
  } else if (err.status) {
    const detail = typeof err.body?.detail === "string" ? err.body.detail : "";
    if (err.status >= 500) {
      title = "Server error";
      message = detail || "The model couldn't produce a score. An unrecognised country can cause this — try one from the suggestions.";
    } else {
      title = `Request failed (${err.status})`;
      message = detail || "The server rejected the request.";
    }
  } else if (err instanceof TypeError) {
    title = "Can't reach the server";
    message = `Couldn't connect to ${API_BASE_URL}. Make sure your FastAPI server is running.`;
    setApiStatus(false);
  }

  $("#errorTitle").textContent = title;
  $("#errorMessage").textContent = message;
  showState("error");
}

// ---- Gauge -----------------------------------------------
const CX = 120, CY = 140, R = 90;

function buildTicks() {
  const parts = [];
  for (let i = 0; i <= 10; i++) {
    const a = Math.PI - (i / 10) * Math.PI;
    const major = i % 5 === 0;
    const r1 = R + 14, r2 = R + (major ? 22 : 19);
    const x1 = CX + r1 * Math.cos(a), y1 = CY - r1 * Math.sin(a);
    const x2 = CX + r2 * Math.cos(a), y2 = CY - r2 * Math.sin(a);
    parts.push(`<line x1="${x1.toFixed(1)}" y1="${y1.toFixed(1)}" x2="${x2.toFixed(1)}" y2="${y2.toFixed(1)}"/>`);
    if (major) {
      const rt = R + 36;
      parts.push(`<text x="${(CX + rt * Math.cos(a)).toFixed(1)}" y="${(CY - rt * Math.sin(a)).toFixed(1)}">${Math.round((i / 10) * SCORE_MAX)}</text>`);
    }
  }
  $$(".g-ticks").forEach((g) => (g.innerHTML = parts.join("")));
}

function describeScore(score) {
  const ratio = score / SCORE_MAX;
  if (ratio >= 0.7) return { cls: "", label: "Bright & balanced", text: "Your habits point to a healthy headspace. Keep protecting your sleep and downtime." };
  if (ratio >= 0.5) return { cls: "mid", label: "Holding steady", text: "A middling score. Small shifts — a little more sleep, movement or screen-free time — could lift it." };
  return { cls: "low", label: "Running low", text: "Your habits suggest your mind may be under strain. Trimming screen time and prioritising rest and stress relief could help." };
}

function animateGauge(score) {
  const track = $("#gTrack"), fill = $("#gFill"), marker = $("#gMarker"), num = $("#scoreValue");
  const len = track.getTotalLength();
  const target = Math.max(0, Math.min(score / SCORE_MAX, 1));
  fill.style.strokeDasharray = len;

  const duration = 1400;
  const start = performance.now();
  const frame = (now) => {
    const t = Math.min((now - start) / duration, 1);
    const eased = 1 - Math.pow(1 - t, 4);
    const ratio = target * eased;
    fill.style.strokeDashoffset = len * (1 - ratio);
    const p = track.getPointAtLength(len * ratio);
    marker.setAttribute("cx", p.x);
    marker.setAttribute("cy", p.y);
    num.textContent = (score * eased).toFixed(2);
    if (t < 1) requestAnimationFrame(frame);
  };
  fill.style.strokeDashoffset = len;
  requestAnimationFrame(frame);
}

function renderGlance(payload) {
  const items = [
    [`${payload.Avg_Daily_Usage_Hours}h`, "screen"],
    [`${payload.Sleep_Hours_Per_Night}h`, "sleep"],
    [`${payload.Physical_Activity_Hours}h`, "activity"],
  ];
  $("#glance").innerHTML = items.map(([v, l]) => `<li><b>${v}</b><span>${l}</span></li>`).join("");
}

function renderResult(score, payload) {
  const info = describeScore(score);
  $("#scoreMax").textContent = `/ ${SCORE_MAX}`;
  $("#scoreBand").textContent = info.label;
  $("#scoreBand").className = `band ${info.cls}`;
  $("#scoreText").textContent = info.text;
  $("#scoreValue").textContent = "0.00";
  renderGlance(payload);
  showState("result");
  requestAnimationFrame(() => animateGauge(score));
}

// ---- Events ----------------------------------------------
form.addEventListener("submit", async (e) => {
  e.preventDefault();
  clearErrors();
  const payload = collectAndValidate();
  if (!payload) return;

  setLoading(true);
  showState("loading");
  try {
    const data = await requestPrediction(payload);
    const score = Number(data?.predicted_mental_health_score);
    if (!Number.isFinite(score)) throw new Error("Unexpected response from server.");
    setApiStatus(true);
    renderResult(score, payload);
  } catch (err) {
    handleError(err);
  } finally {
    setLoading(false);
  }
});

const unflag = (e) => e.target.closest(".field")?.classList.remove("invalid");
form.addEventListener("input", unflag);
form.addEventListener("change", unflag);

function startOver() {
  form.reset();
  clearErrors();
  showState("idle");
  window.scrollTo({ top: 0, behavior: "smooth" });
}
$("#clearBtn").addEventListener("click", () => { form.reset(); clearErrors(); showState("idle"); });
$("#againBtn").addEventListener("click", startOver);
$("#retryBtn").addEventListener("click", () => { showState("idle"); form.requestSubmit(); });

// ---- Init ------------------------------------------------
$("#countryList").innerHTML = COUNTRIES.map((c) => `<option value="${c}"></option>`).join("");
$("#apiUrlLabel").textContent = API_BASE_URL;
buildTicks();
checkApi();
