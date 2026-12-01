const coachText = {
  fa: {
    loginError: "ورود انجام نشد.",
    loading: "در حال بارگذاری ورزشکاران…",
    noAthletes: "ورزشکاری پیدا نشد.",
    filterAll: "همه ورزشکاران",
    filterActive: "اشتراک فعال",
    filterExpired: "اشتراک پایان‌یافته",
    filterNone: "بدون اشتراک",
    loadError: "بارگذاری ورزشکاران ناموفق بود.",
    noSubscription: "اشتراک فعالی وجود ندارد.",
    expired: "پایان‌یافته",
    daysLeft: "روز باقی‌مانده",
    daysEnrolled: "روز عضویت",
    started: "شروع",
    ends: "پایان",
    lastUpdated: "آخرین به‌روزرسانی مربی",
    notUpdated: "هنوز ارزیابی یا پیامی ثبت نشده است.",
    saving: "در حال ذخیره…",
    saved: "امتیازها و پیام برای این ورزشکار ذخیره شد و در داشبورد او نمایش داده می‌شود.",
    saveError: "ذخیره تغییرات ناموفق بود.",
    completeScores: "برای ثبت امتیاز، هر شش عدد را وارد کنید.",
    emptyUpdate: "برای ذخیره، امتیاز یا پیام وارد کنید.",
    logoutError: "خروج ناموفق بود.",
    hideAthletes: "بستن فهرست",
    showAthletes: "نمایش فهرست",
    joined: "عضویت از",
    activeStatus: "فعال",
    expiringStatus: "رو به پایان",
    expiredStatus: "پایان‌یافته",
    inactiveStatus: "غیرفعال",
    revenue: "درآمد",
    revenueOverview: "نمای ماهانه",
    revenueNote: "برآورد بر اساس اشتراک‌های ثبت‌شده است؛ پرداخت واقعی در این نسخه ثبت نمی‌شود.",
    revenuePeriod: "بازه گزارش",
    thisMonth: "این ماه",
    revenueLoading: "در حال بارگذاری درآمد…",
    revenueUnavailable: "اطلاعات درآمد در دسترس نیست.",
    revenueBookings: "اشتراک",
    revenueChartLabel: "نمودار ارزش اشتراک‌های ماهانه",
  },
  en: {
    loginError: "Sign in failed.",
    loading: "Loading athletes…",
    noAthletes: "No athletes found.",
    filterAll: "All athletes",
    filterActive: "Active subscription",
    filterExpired: "Expired subscription",
    filterNone: "No subscription",
    loadError: "Could not load athletes.",
    noSubscription: "No active subscription.",
    expired: "Expired",
    daysLeft: "days left",
    daysEnrolled: "days enrolled",
    started: "Started",
    ends: "Ends",
    lastUpdated: "Coach last updated",
    notUpdated: "No coach assessment or message yet.",
    saving: "Saving…",
    saved: "Scores and message were saved for this athlete and will appear in their dashboard.",
    saveError: "Could not save changes.",
    completeScores: "Enter all six scores to save an assessment.",
    emptyUpdate: "Enter scores or a message before saving.",
    logoutError: "Sign out failed.",
    hideAthletes: "Hide list",
    showAthletes: "Show list",
    joined: "Joined",
    activeStatus: "Active",
    expiringStatus: "Expiring soon",
    expiredStatus: "Expired",
    inactiveStatus: "Inactive",
    revenue: "Revenue",
    revenueOverview: "Monthly Overview",
    revenueNote: "Estimated from subscription bookings; this demo does not record collected payments.",
    revenuePeriod: "Report period",
    thisMonth: "This Month",
    revenueLoading: "Loading revenue…",
    revenueUnavailable: "Revenue data is unavailable.",
    revenueBookings: "subscriptions",
    revenueChartLabel: "Monthly subscription value chart",
  },
};

let coachLanguage = "fa";
let athletes = [];
let selectedAthleteId = null;
const revenueReports = new Map();
let revenueRequest = null;

const byId = (id) => document.getElementById(id);
const t = (key) => coachText[coachLanguage][key];

function updateAthleteListToggle() {
  const button = byId("athlete-list-toggle");
  const expanded = button.getAttribute("aria-expanded") === "true";
  const label = t(expanded ? "hideAthletes" : "showAthletes");
  byId("athlete-list-toggle-label").textContent = label;
  button.setAttribute("aria-label", label);
  byId("athlete-list-toggle-chevron").textContent = expanded ? "⌃" : "⌄";
}

function scoreRatingClass(value) {
  const score = Number(value);
  if (!Number.isFinite(score) || score <= 0) return "";
  if (score <= 25) return "rating-25";
  if (score <= 50) return "rating-50";
  if (score <= 75) return "rating-75";
  return "rating-99";
}

function updateScoreSelect(select) {
  select.classList.remove("rating-25", "rating-50", "rating-75", "rating-99");
  const ratingClass = scoreRatingClass(select.value);
  if (ratingClass) select.classList.add(ratingClass);
}

function escapeHTML(value) {
  return String(value ?? "").replace(/[&<>"']/g, (character) => ({
    "&": "&amp;",
    "<": "&lt;",
    ">": "&gt;",
    '"': "&quot;",
    "'": "&#39;",
  })[character]);
}

async function coachRequest(url, options = {}) {
  const { headers = {}, ...requestOptions } = options;
  const response = await fetch(url, {
    credentials: "same-origin",
    ...requestOptions,
    headers: { "Content-Type": "application/json", ...headers },
  });
  let payload = {};
  try {
    payload = await response.json();
  } catch {
    throw new Error("The server returned an invalid response.");
  }
  if (!response.ok) {
    throw Object.assign(new Error(payload.error || `Request failed (${response.status}).`), { status: response.status });
  }
  return payload;
}

function showCoachWorkspace() {
  byId("coach-login-panel").classList.add("hidden");
  byId("coach-workspace").classList.remove("hidden");
  byId("coach-logout").classList.remove("hidden");
}

function setLanguage(language) {
  const draft = selectedAthleteId
    ? Object.fromEntries(new FormData(byId("coach-assessment-form")).entries())
    : null;
  coachLanguage = language;
  document.documentElement.lang = language;
  byId("coach-language").textContent = language === "fa" ? "EN" : "فا";
  document.querySelectorAll("[data-fa][data-en]").forEach((element) => {
    element.textContent = element.dataset[language];
  });
  const search = byId("athlete-search");
  search.placeholder = search.dataset[language === "fa" ? "placeholderFa" : "placeholderEn"];
  updateAthleteListToggle();
  renderCoachStats();
  if (selectedAthleteId) {
    renderAthleteDetail();
    if (draft) {
      for (const [field, value] of Object.entries(draft)) {
        byId("coach-assessment-form").elements[field].value = value;
        const element = byId("coach-assessment-form").elements[field];
        if (element.matches("select")) updateScoreSelect(element);
      }
    }
  }
  renderAthleteList();
}

function normalizedSearch(value) {
  return String(value || "")
    .replace(/[۰-۹]/g, (digit) => String("۰۱۲۳۴۵۶۷۸۹".indexOf(digit)))
    .replace(/[٠-٩]/g, (digit) => String("٠١٢٣٤٥٦٧٨٩".indexOf(digit)))
    .toLocaleLowerCase()
    .trim();
}

function formatCoachUpdateDate(value) {
  if (!value) return t("notUpdated");
  return new Intl.DateTimeFormat("fa-IR-u-ca-persian", {
    dateStyle: "medium",
    timeStyle: "short",
    timeZone: "Asia/Tehran",
  }).format(new Date(value));
}

function formatCoachJoinDate(value) {
  if (!value) return "—";
  return new Intl.DateTimeFormat(coachLanguage === "fa" ? "fa-IR-u-ca-persian" : "en-US", {
    year: "numeric",
    month: "short",
    timeZone: "Asia/Tehran",
  }).format(new Date(value));
}

function getAthleteMembershipCategory(athlete) {
  const subscriptions = athlete.subscriptions || [];
  if (subscriptions.some((subscription) => subscription.status === "active")) return "active";
  if (subscriptions.some((subscription) => subscription.status === "expired")) return "expired";
  return "none";
}

function athleteHasExpiringSubscription(athlete) {
  return athlete.subscriptions?.some((subscription) =>
    subscription.status === "active" && Number(subscription.daysLeft) >= 0 && Number(subscription.daysLeft) <= 7,
  ) || false;
}

function renderCoachStats() {
  const numberFormat = new Intl.NumberFormat(coachLanguage === "fa" ? "fa-IR" : "en-US");
  const activeCount = athletes.filter((athlete) => getAthleteMembershipCategory(athlete) === "active").length;
  const expiringCount = athletes.filter(athleteHasExpiringSubscription).length;

  byId("coach-stat-total").textContent = numberFormat.format(athletes.length);
  byId("coach-stat-active").textContent = numberFormat.format(activeCount);
  byId("coach-stat-expiring").textContent = numberFormat.format(expiringCount);
  updateRevenueStat();
}

function currentTehranMonth() {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: "Asia/Tehran",
    year: "numeric",
    month: "2-digit",
  }).formatToParts(new Date());
  const year = parts.find((part) => part.type === "year").value;
  const month = parts.find((part) => part.type === "month").value;
  return `${year}-${month}`;
}

function formatRevenueAmount(amount, compact = true) {
  const options = compact
    ? { notation: "compact", maximumFractionDigits: 1 }
    : { maximumFractionDigits: 0 };
  return new Intl.NumberFormat(coachLanguage === "fa" ? "fa-IR" : "en-US", options)
    .format(Math.max(0, Number(amount) || 0));
}

function updateRevenueStat() {
  const report = revenueReports.get(currentTehranMonth());
  byId("coach-stat-revenue").textContent = report ? formatRevenueAmount(report.total) : "—";
}

async function loadRevenueAmount() {
  const month = currentTehranMonth();
  if (revenueReports.has(month)) {
    updateRevenueStat();
    return;
  }
  if (revenueRequest) return revenueRequest;
  revenueRequest = (async () => {
    try {
      const report = await coachRequest(`/api/coach/revenue?month=${encodeURIComponent(month)}`);
      revenueReports.set(month, report);
      updateRevenueStat();
    } catch {
      byId("coach-stat-revenue").textContent = "—";
    } finally {
      revenueRequest = null;
    }
  })();
  await revenueRequest;
}

function renderAthleteList() {
  const query = normalizedSearch(byId("athlete-search").value);
  const filter = byId("athlete-filter").value;
  const statusOrder = { active: 0, expired: 1, none: 2 };
  const visibleAthletes = athletes.filter((athlete) => {
    const nameAndPhone = normalizedSearch(`${athlete.firstName} ${athlete.lastName} ${athlete.phone}`);
    const category = getAthleteMembershipCategory(athlete);
    const matchesFilter = filter === "all" || filter === category || (filter === "expiring" && athleteHasExpiringSubscription(athlete));
    return nameAndPhone.includes(query) && matchesFilter;
  }).sort((first, second) => {
    const difference = statusOrder[getAthleteMembershipCategory(first)] - statusOrder[getAthleteMembershipCategory(second)];
    if (difference) return difference;
    const firstUpdated = first.coachUpdatedAt ? new Date(first.coachUpdatedAt).getTime() : 0;
    const secondUpdated = second.coachUpdatedAt ? new Date(second.coachUpdatedAt).getTime() : 0;
    if (firstUpdated !== secondUpdated) return secondUpdated - firstUpdated;
    return `${first.firstName} ${first.lastName}`.localeCompare(`${second.firstName} ${second.lastName}`, coachLanguage);
  });
  byId("athlete-count").textContent = new Intl.NumberFormat(coachLanguage === "fa" ? "fa-IR" : "en-US").format(visibleAthletes.length);
  byId("coach-athlete-list").innerHTML = visibleAthletes.length
    ? visibleAthletes.map((athlete) => {
      const membership = athlete.subscriptions?.[0];
      const category = getAthleteMembershipCategory(athlete);
      const status = membership
        ? membership.status === "active" ? `${membership.daysLeft} ${escapeHTML(t("daysLeft"))}` : escapeHTML(t("expired"))
        : escapeHTML(t("noSubscription"));
      const className = membership
        ? coachLanguage === "fa" ? membership.classNameFa || membership.classNameEn : membership.classNameEn || membership.classNameFa
        : "";
      return `<button class="coach-athlete-card${athlete.id === selectedAthleteId ? " selected" : ""}" type="button" data-athlete-id="${escapeHTML(athlete.id)}">
        <span class="coach-athlete-identity"><span class="coach-athlete-avatar" aria-hidden="true">${escapeHTML(`${athlete.firstName?.[0] || ""}${athlete.lastName?.[0] || ""}`)}</span><span class="coach-athlete-info"><strong class="coach-athlete-name">${escapeHTML(`${athlete.firstName} ${athlete.lastName}`)}</strong><span class="coach-athlete-phone" dir="ltr">${escapeHTML(athlete.phone)}</span></span></span>
        <span class="coach-athlete-membership coach-membership-${category}"><strong>${status}</strong>${className ? `<small>${escapeHTML(className)}</small>` : ""}</span>
        <span class="coach-athlete-updated"><span>${escapeHTML(t("lastUpdated"))}</span><time>${escapeHTML(athlete.coachUpdatedAt ? formatCoachUpdateDate(athlete.coachUpdatedAt) : t("notUpdated"))}</time></span>
      </button>`;
    }).join("")
    : `<p class="coach-muted coach-list-empty">${escapeHTML(t("noAthletes"))}</p>`;
  byId("coach-athlete-list").querySelectorAll("[data-athlete-id]").forEach((button) => {
    button.addEventListener("click", () => selectAthlete(button.dataset.athleteId));
  });
}
function renderAthleteDetail() {
  const athlete = athletes.find((item) => item.id === selectedAthleteId);
  if (!athlete) return;
  byId("coach-empty-state").classList.add("hidden");
  byId("coach-athlete-detail").classList.remove("hidden");
  byId("athlete-detail-title").textContent = `${athlete.firstName} ${athlete.lastName}`;
  byId("athlete-avatar").textContent = [...String(athlete.firstName || "").trim()][0] || "—";
  byId("athlete-phone").textContent = athlete.phone || "";
  const lastUpdated = byId("athlete-last-updated");
  lastUpdated.textContent = `${t("lastUpdated")}: ${formatCoachUpdateDate(athlete.coachUpdatedAt)}`;
  lastUpdated.classList.remove("hidden");
  byId("athlete-subscriptions").innerHTML = athlete.subscriptions?.length
    ? athlete.subscriptions.map((subscription) => {
      const className = coachLanguage === "fa"
        ? subscription.classNameFa || subscription.classNameEn
        : subscription.classNameEn || subscription.classNameFa;
      const status = subscription.status === "active" ? `${subscription.daysLeft} ${t("daysLeft")}` : t("expired");
      const started = subscription.startedAt ? new Date(subscription.startedAt).toLocaleDateString(coachLanguage === "fa" ? "fa-IR" : "en") : "—";
      const ends = subscription.endsAt ? new Date(subscription.endsAt).toLocaleDateString(coachLanguage === "fa" ? "fa-IR" : "en") : "—";
      return `<article class="coach-subscription-card">
        <div class="coach-subscription-heading"><strong>${escapeHTML(className || "Boxing subscription")}</strong><span class="${subscription.status === "active" ? "subscription-active" : "subscription-expired"}">${escapeHTML(status)}</span></div>
        <div class="coach-subscription-days"><strong>${subscription.daysEnrolled}</strong><span>${escapeHTML(t("daysEnrolled"))}</span></div>
        <p>${escapeHTML(t("started"))}: <time>${escapeHTML(started)}</time><span aria-hidden="true"> · </span>${escapeHTML(t("ends"))}: <time>${escapeHTML(ends)}</time></p>
      </article>`;
    }).join("")
    : `<p class="coach-muted">${escapeHTML(t("noSubscription"))}</p>`;

  const form = byId("coach-assessment-form");
  for (const field of ["cardio", "power", "speed", "technique", "defense", "footwork"]) {
    form.elements[field].value = athlete[field] ?? "";
    updateScoreSelect(form.elements[field]);
  }
  form.elements.message.value = athlete.message || "";
}

function selectAthlete(id) {
  selectedAthleteId = id;
  byId("coach-assessment-form").classList.remove("hidden");
  byId("coach-edit-assessment").classList.add("hidden");
  byId("coach-save-result").textContent = "";
  byId("coach-save-result").classList.remove("is-visible", "is-error");
  byId("coach-save-feedback").textContent = "";
  byId("coach-save-feedback").classList.remove("is-visible", "is-error");
  renderAthleteList();
  renderAthleteDetail();
}

async function loadAthletes() {
  byId("athlete-list-feedback").textContent = t("loading");
  try {
    const result = await coachRequest("/api/coach/athletes");
    athletes = result.athletes || [];
    renderCoachStats();
    void loadRevenueAmount();
    byId("athlete-list-feedback").textContent = "";
    if (!athletes.some((athlete) => athlete.id === selectedAthleteId)) {
      selectedAthleteId = null;
      byId("coach-athlete-detail").classList.add("hidden");
      byId("coach-empty-state").classList.remove("hidden");
    }
    renderAthleteList();
  } catch (error) {
    if (error.status === 401) {
      byId("coach-workspace").classList.add("hidden");
      byId("coach-login-panel").classList.remove("hidden");
      byId("coach-logout").classList.add("hidden");
    }
    byId("athlete-list-feedback").textContent = error.message || t("loadError");
  }
}

byId("coach-language").addEventListener("click", () => {
  setLanguage(coachLanguage === "fa" ? "en" : "fa");
});

byId("athlete-list-toggle").addEventListener("click", (event) => {
  const button = event.currentTarget;
  const expanded = button.getAttribute("aria-expanded") !== "true";
  const content = byId("coach-athletes-content");
  button.setAttribute("aria-expanded", String(expanded));
  content.setAttribute("aria-hidden", String(!expanded));
  content.inert = !expanded;
  byId("coach-athletes-panel").classList.toggle("is-collapsed", !expanded);
  byId("coach-grid").classList.toggle("is-athletes-collapsed", !expanded);
  updateAthleteListToggle();
});

function applyCoachAthleteFilter(filter, revealList = false) {
  byId("athlete-filter").value = filter;
  if (revealList) {
    byId("athlete-search").value = "";
    const panel = byId("coach-athletes-panel");
    const content = byId("coach-athletes-content");
    const toggle = byId("athlete-list-toggle");
    panel.classList.remove("is-collapsed");
    byId("coach-grid").classList.remove("is-athletes-collapsed");
    content.setAttribute("aria-hidden", "false");
    content.inert = false;
    toggle.setAttribute("aria-expanded", "true");
    updateAthleteListToggle();
    window.setTimeout(() => panel.scrollIntoView({
      behavior: window.matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth",
      block: "start",
    }), 80);
  }
  renderAthleteList();
}

document.querySelectorAll("[data-coach-filter]").forEach((button) => {
  button.addEventListener("click", () => applyCoachAthleteFilter(button.dataset.coachFilter, true));
});
document.querySelectorAll("[data-athlete-filter]").forEach((button) => {
  button.addEventListener("click", () => applyCoachAthleteFilter(button.dataset.athleteFilter));
});

byId("coach-assessment-form").querySelectorAll(".coach-score-grid select").forEach((select) => {
  select.addEventListener("change", () => updateScoreSelect(select));
});

byId("coach-login-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  const formElement = event.currentTarget;
  const feedback = byId("coach-login-feedback");
  const button = formElement.querySelector("button[type=submit]");
  feedback.textContent = "";
  button.disabled = true;
  try {
    await coachRequest("/api/coach/login", {
      method: "POST",
      body: JSON.stringify({
        phone: byId("coach-phone").value,
        password: byId("coach-password").value,
      }),
    });
    formElement.reset();
    showCoachWorkspace();
    await loadAthletes();
  } catch (error) {
    feedback.textContent = error.message || t("loginError");
  } finally {
    button.disabled = false;
  }
});

byId("coach-logout").addEventListener("click", async () => {
  try {
    await coachRequest("/api/coach/logout", { method: "POST", body: "{}" });
    athletes = [];
    selectedAthleteId = null;
    revenueReports.clear();
    updateRevenueStat();
    byId("coach-workspace").classList.add("hidden");
    byId("coach-login-panel").classList.remove("hidden");
    byId("coach-logout").classList.add("hidden");
  } catch (error) {
    window.alert(error.message || t("logoutError"));
  }
});

byId("athlete-search").addEventListener("input", renderAthleteList);
byId("athlete-filter").addEventListener("change", renderAthleteList);

byId("coach-edit-assessment").addEventListener("click", () => {
  byId("coach-assessment-form").classList.remove("hidden");
  byId("coach-edit-assessment").classList.add("hidden");
  byId("coach-save-result").textContent = "";
  byId("coach-save-result").classList.remove("is-visible", "is-error");
});

byId("coach-assessment-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  const form = event.currentTarget;
  const feedback = byId("coach-save-feedback");
  const button = byId("coach-save-button");
  const scoreFields = ["cardio", "power", "speed", "technique", "defense", "footwork"];
  const scoreValues = scoreFields.map((field) => form.elements[field].value.trim());
  const hasAnyScores = scoreValues.some(Boolean);
  feedback.textContent = "";
  feedback.classList.remove("is-error", "is-visible");
  if (hasAnyScores && scoreValues.some((value) => !value)) {
    feedback.textContent = t("completeScores");
    feedback.classList.add("is-error", "is-visible");
    return;
  }
  const body = { message: form.elements.message.value };
  if (hasAnyScores) {
    scoreFields.forEach((field, index) => { body[field] = Number(scoreValues[index]); });
  }
  if (!hasAnyScores && !body.message.trim()) {
    feedback.textContent = t("emptyUpdate");
    feedback.classList.add("is-error", "is-visible");
    return;
  }
  button.disabled = true;
  feedback.textContent = t("saving");
  feedback.classList.add("is-visible");
  try {
    const updated = await coachRequest(`/api/coach/athletes/${encodeURIComponent(selectedAthleteId)}`, {
      method: "PUT",
      body: JSON.stringify(body),
    });
    const prior = athletes.find((athlete) => athlete.id === selectedAthleteId);
    Object.assign(updated, { subscriptions: prior?.subscriptions || [] });
    athletes = athletes.map((athlete) => athlete.id === selectedAthleteId ? updated : athlete);
    renderAthleteList();
    renderAthleteDetail();
    form.classList.add("hidden");
    byId("coach-edit-assessment").classList.remove("hidden");
    byId("coach-save-result").textContent = t("saved");
    byId("coach-save-result").classList.add("is-visible");
  } catch (error) {
    feedback.textContent = error.message || t("saveError");
    feedback.classList.add("is-error", "is-visible");
    console.error("Coach assessment save failed:", error);
  } finally {
    button.disabled = false;
  }
});

setLanguage("fa");
coachRequest("/api/coach/session")
  .then(async ({ coach }) => {
    if (coach) {
      showCoachWorkspace();
      await loadAthletes();
    }
  })
  .catch((error) => {
    byId("coach-login-feedback").textContent = error.message || t("loginError");
  });
