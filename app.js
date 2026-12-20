// =========================================================
// 설정 (비밀키 없음 — Supabase 공개 URL & Publishable 키만 사용)
// =========================================================
const SUPABASE_URL = "https://yuroowdlvmztnidckklk.supabase.co";
const SUPABASE_PUBLISHABLE_KEY = "sb_publishable_MLgTUGNGRyDfLdc2ad782w_xKt-0faZ";

const LIVE_SIGNAL_ID = "usd-krw";
const LIVE_SOURCE_NAME = "Frankfurter API";
const LIVE_SOURCE_URL = "https://api.frankfurter.dev/v2/rate/usd/krw";
const TIMEZONE = "Asia/Seoul";
const FIXTURE_BASE = "./fixtures/aleph-04/fixtures";

const sb =
  window.supabase &&
  SUPABASE_PUBLISHABLE_KEY.startsWith("sb_publishable_")
    ? window.supabase.createClient(SUPABASE_URL, SUPABASE_PUBLISHABLE_KEY)
    : null;

// =========================================================
// 공통 유틸 (날짜 키 생성 · 정규화 · 변화량 계산)
// =========================================================
function getKstDateString(date = new Date()) {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: TIMEZONE,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(date);
  const y = parts.find((p) => p.type === "year").value;
  const m = parts.find((p) => p.type === "month").value;
  const d = parts.find((p) => p.type === "day").value;
  return `${y}-${m}-${d}`;
}

function formatKstTimestamp(isoOrDate) {
  const d = typeof isoOrDate === "string" ? new Date(isoOrDate) : isoOrDate;
  if (Number.isNaN(d.getTime())) return String(isoOrDate);
  return (
    new Intl.DateTimeFormat("ko-KR", {
      timeZone: TIMEZONE,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
      hour12: false,
    }).format(d) + " KST"
  );
}

function calculateDelta(rows) {
  if (rows.length < 2) return null;
  const sorted = [...rows].sort((a, b) =>
    a.record_date.localeCompare(b.record_date)
  );
  const prev = sorted[sorted.length - 2];
  const curr = sorted[sorted.length - 1];
  const diff = Number((curr.value - prev.value).toFixed(4));
  const pct =
    prev.value !== 0
      ? Number(((diff / prev.value) * 100).toFixed(2))
      : null;
  return { prev, curr, diff, pct };
}

// =========================================================
// 공통 오류 안내 문구 (5종 실패 구분)
// =========================================================
const ERROR_GUIDE = {
  timeout: {
    label: "외부 응답 지연 (timeout)",
    action: "네트워크 상태를 확인하고 잠시 후 [재시도] 버튼을 눌러 다시 조회하세요.",
  },
  auth_401: {
    label: "외부 데이터 소스 401/403 거부 (auth_401)",
    action: "외부 API의 인증 정책 또는 접근 권한을 확인한 뒤 재시도하세요. (이 앱 자체의 로그인 오류가 아닙니다.)",
  },
  rate_429: {
    label: "호출 제한 초과 (rate_429)",
    action: "외부 API 호출 한도가 일시적으로 초과되었습니다. 몇 분 후 다시 시도하세요.",
  },
  offline: {
    label: "오프라인 상태 (offline)",
    action: "인터넷 연결을 확인한 뒤 다시 조회하세요. 복구 전까지 마지막 정상값을 유지합니다.",
  },
  schema_break: {
    label: "응답 형식 변경 (schema_break)",
    action: "외부 API의 응답 스키마가 예상과 다릅니다. 필수 필드(값·단위·시각)를 점검하세요.",
  },
};

// =========================================================
// 섹션 1: 실제 공개 데이터 (USD/KRW) + Supabase 일별 저장
// =========================================================
let liveRows = [];
let lastLiveRaw = null;

async function loadLiveHistory() {
  if (!sb) {
    setLiveStatus("stale", "config_missing", "Supabase Publishable 키가 아직 app.js에 입력되지 않았습니다.");
    return;
  }
  const { data, error } = await sb
    .from("live_daily_readings")
    .select("*")
    .eq("signal_id", LIVE_SIGNAL_ID)
    .order("record_date", { ascending: true });

  if (error) {
    setLiveStatus("stale", "db_error", `저장소 조회 오류: ${error.message}`);
    return;
  }
  liveRows = data || [];
  renderLiveHistory();

  if (liveRows.length > 0) {
    const latest = liveRows[liveRows.length - 1];
    renderLiveCurrent(latest, latest.raw_payload || lastLiveRaw, "fresh", "none");
  } else {
    setLiveStatus("neutral", "none", "저장된 실제 기록이 없습니다. [실제 환율 지금 조회]를 눌러 1일차 기록을 저장하세요.");
  }
}

async function fetchLiveRate() {
  const fetchedAtIso = new Date().toISOString();
  const recordDate = getKstDateString(new Date(fetchedAtIso));

  if (!navigator.onLine) {
    handleLiveFailure("offline");
    return;
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 8000);

  try {
    const res = await fetch(LIVE_SOURCE_URL, { signal: controller.signal });
    clearTimeout(timer);

    if (res.status === 401 || res.status === 403) {
      handleLiveFailure("auth_401");
      return;
    }
    if (res.status === 429) {
      handleLiveFailure("rate_429");
      return;
    }
    if (!res.ok) {
      handleLiveFailure("schema_break", `HTTP ${res.status}`);
      return;
    }

    const raw = await res.json();
    lastLiveRaw = raw;

    // 스키마 검증 및 정규화
    if (
      typeof raw?.rate !== "number" ||
      !Number.isFinite(raw.rate) ||
      typeof raw?.date !== "string" ||
      typeof raw?.quote !== "string"
    ) {
      handleLiveFailure("schema_break");
      return;
    }

    const normalized = {
      signal_id: LIVE_SIGNAL_ID,
      record_date: recordDate,
      value: Number(raw.rate.toFixed(4)),
      unit: raw.quote,
      source_name: LIVE_SOURCE_NAME,
      source_url: LIVE_SOURCE_URL,
      source_observed_at: raw.date,
      fetched_at: fetchedAtIso,
      timezone: TIMEZONE,
      status: "fresh",
      error_code: "none",
      raw_payload: raw,
    };

    if (sb) {
      const { error } = await sb
        .from("live_daily_readings")
        .upsert(normalized, { onConflict: "signal_id,record_date" });
      if (error) {
        handleLiveFailure("db_error", `저장 실패: ${error.message}`);
        return;
      }
      await loadLiveHistory();
    } else {
      liveRows = [
        ...liveRows.filter((r) => r.record_date !== recordDate),
        normalized,
      ].sort((a, b) => a.record_date.localeCompare(b.record_date));
      renderLiveHistory();
      renderLiveCurrent(normalized, raw, "fresh", "none");
    }
  } catch (err) {
    clearTimeout(timer);
    if (err.name === "AbortError") {
      handleLiveFailure("timeout");
    } else {
      handleLiveFailure("offline");
    }
  }
}

function handleLiveFailure(code, extraMsg = "") {
  const guide = ERROR_GUIDE[code] || {
    label: code,
    action: "잠시 후 다시 시도하세요.",
  };
  setLiveStatus("stale", code, `${guide.label} — ${guide.action} ${extraMsg}`);
}

function setLiveStatus(state, errorCode, message) {
  const pill = document.getElementById("live-status-pill");
  const alertBox = document.getElementById("live-fallback-box");
  document.getElementById("live-error-code").textContent = `${state} / ${errorCode}`;

  pill.className = "pill";
  if (state === "fresh") {
    pill.classList.add("pill-fresh");
    pill.textContent = "fresh · 정상";
    alertBox.classList.add("hidden");
  } else if (state === "stale") {
    pill.classList.add("pill-stale");
    pill.textContent = `stale · ${errorCode}`;
    alertBox.classList.remove("hidden");
    alertBox.textContent = `${message} (마지막 정상값은 유지됩니다.)`;
  } else {
    pill.classList.add("pill-neutral");
    pill.textContent = "대기 중";
    if (message) {
      alertBox.classList.remove("hidden");
      alertBox.className = "alert alert-info";
      alertBox.textContent = message;
    }
  }
}

function renderLiveCurrent(row, raw, state, errorCode) {
  document.getElementById("live-value").textContent = Number(row.value).toLocaleString("ko-KR", {
    minimumFractionDigits: 2,
    maximumFractionDigits: 4,
  });
  document.getElementById("live-unit").textContent = row.unit;
  document.getElementById("live-source").textContent = row.source_name;
  document.getElementById("live-source-url").textContent = row.source_url;
  document.getElementById("live-source-url").href = row.source_url;
  document.getElementById("live-observed-at").textContent = row.source_observed_at;
  document.getElementById("live-fetched-at").textContent = formatKstTimestamp(row.fetched_at);
  document.getElementById("live-timezone").textContent = `${row.timezone} (KST)`;

  setLiveStatus(state, errorCode, "");

  document.getElementById("live-raw-json").textContent = JSON.stringify(raw ?? row.raw_payload, null, 2);
  document.getElementById("live-stored-json").textContent = JSON.stringify(
    {
      signal_id: row.signal_id,
      record_date: row.record_date,
      value: row.value,
      unit: row.unit,
      source_url: row.source_url,
      source_observed_at: row.source_observed_at,
      fetched_at: row.fetched_at,
      timezone: row.timezone,
    },
    null,
    2
  );
  document.getElementById("live-display-json").textContent = JSON.stringify(
    {
      displayed_value: `${row.value} ${row.unit}`,
      source: row.source_name,
      source_observed_at: row.source_observed_at,
      fetched_at_kst: formatKstTimestamp(row.fetched_at),
      timezone: `${row.timezone} (KST)`,
    },
    null,
    2
  );
}

function renderLiveHistory() {
  const tbody = document.getElementById("live-history-body");
  const deltaEl = document.getElementById("live-delta");
  const recalcEl = document.getElementById("live-recalc-note");

  if (!liveRows.length) {
    tbody.innerHTML =
      '<tr><td colspan="6" class="empty">저장된 기록이 아직 없습니다. 위 버튼을 눌러 조회하세요.</td></tr>';
    deltaEl.textContent = "전일 대비: 기록 2건 이상 필요";
    recalcEl.textContent = "";
    return;
  }

  tbody.innerHTML = liveRows
    .map(
      (r) => `
      <tr>
        <td>${r.record_date}</td>
        <td><strong>${r.value}</strong></td>
        <td>${r.unit}</td>
        <td>${r.source_observed_at}</td>
        <td>${formatKstTimestamp(r.fetched_at)}</td>
        <td>${r.status} / ${r.error_code}</td>
      </tr>`
    )
    .join("");

  const d = calculateDelta(liveRows);
  if (!d) {
    deltaEl.textContent = "전일 대비: 다른 KST 날짜의 2일차 기록을 기다리는 중";
    recalcEl.textContent = "현재 1건 저장됨. 내일 이후 다시 조회하면 전일 대비 변화가 자동 계산됩니다.";
  } else {
    const sign = d.diff > 0 ? "+" : "";
    deltaEl.textContent = `전일 대비: ${sign}${d.diff} ${d.curr.unit} (${sign}${d.pct}%)`;
    recalcEl.textContent = `재계산 확인: ${d.curr.record_date}(${d.curr.value}) - ${d.prev.record_date}(${d.prev.value}) = ${sign}${d.diff} ${d.curr.unit}`;
  }
}

// =========================================================
// 섹션 2: 합성 Fixture 재현 (실제 기록과 완전 분리)
// =========================================================
const fxState = {
  rows: new Map(), // key: record_date
  lastReading: null,
  status: "idle",
  errorCode: "none",
};

function resetFx() {
  fxState.rows.clear();
  fxState.lastReading = null;
  fxState.status = "idle";
  fxState.errorCode = "none";
  renderFx("합성 평가 상태가 초기화되었습니다. D1-A → D1-B 순서로 눌러 주세요.", "info");
}

async function applyFixture(name) {
  if (name === "reset") {
    resetFx();
    return;
  }

  try {
    const res = await fetch(`${FIXTURE_BASE}/${name}.json`);
    if (!res.ok) throw new Error(`fixture 로드 실패 (${res.status})`);
    const fx = await res.json();

    // 정상 / 복구 fixture 처리
    if (
      name === "normal-d1-a" ||
      name === "normal-d1-b" ||
      name === "normal-d2" ||
      name === "recover-d2"
    ) {
      const p = fx.payload || {};
      const e = fx.expected || {};

      const value = p.normalized_value ?? e.stored_value;
      const unit = p.unit ?? "pt";
      const recordDate =
        p.record_date ??
        e.record_date ??
        (name === "normal-d2" || name === "recover-d2" ? "2026-08-25" : "2026-08-24");
      const signalId = p.signal_id ?? "aleph-demo-index";
      const recordId = `${signalId}:${recordDate}`;
      const observedAt = p.source_time ?? recordDate;
      const fetchedAt = p.fetched_at ?? fx.virtual_now ?? new Date().toISOString();

      const normalized = {
        record_date: recordDate,
        record_id: recordId,
        value: Number(value),
        unit,
        source_observed_at: observedAt,
        fetched_at: fetchedAt,
      };

      // 같은 합성 날짜면 기존 행 원자적 갱신 (행 수 1건 유지)
      const prev = fxState.rows.get(recordDate);
      if (prev) normalized.record_id = prev.record_id;
      fxState.rows.set(recordDate, normalized);
      fxState.lastReading = normalized;
      fxState.status = "fresh";
      fxState.errorCode = "none";

      renderFx(
        `[${fx.fixture_id || name}] 정상 반영 완료 — 상태: fresh / none, 저장값: ${normalized.value} ${normalized.unit}`,
        "success"
      );
      return;
    }

    // 실패 5종 fixture 처리 (마지막 정상값 보존 + stale 표시)
    const errorCodeMap = {
      timeout: "timeout",
      "auth-401": "auth_401",
      "rate-429": "rate_429",
      offline: "offline",
      "schema-break": "schema_break",
    };
    const errorCode = errorCodeMap[name] || fx.expected?.error_code || name;
    fxState.status = fxState.lastReading ? "stale" : "error";
    fxState.errorCode = errorCode;

    const guide = ERROR_GUIDE[errorCode] || {
      label: errorCode,
      action: "재시도 버튼을 눌러 복구하세요.",
    };
    const keptText = fxState.lastReading
      ? `마지막 정상값(${fxState.lastReading.value} ${fxState.lastReading.unit})과 기존 행(${fxState.rows.size}건)을 유지했습니다.`
      : "저장된 이전 정상값이 없습니다.";

    renderFx(
      `[${fx.fixture_id || name}] ${guide.label} — ${keptText} 다음 조치: ${guide.action}`,
      "error"
    );
  } catch (err) {
    renderFx(`fixture 실행 오류: ${err.message}`, "error");
  }
}

function renderFx(message, alertType) {
  const pill = document.getElementById("fx-status-pill");
  const alertEl = document.getElementById("fx-alert");
  pill.className = "pill";

  if (fxState.status === "fresh") {
    pill.classList.add("pill-fresh");
    pill.textContent = "fresh / none";
  } else if (fxState.status === "stale" || fxState.status === "error") {
    pill.classList.add("pill-stale");
    pill.textContent = `${fxState.status} / ${fxState.errorCode}`;
  } else {
    pill.classList.add("pill-neutral");
    pill.textContent = "대기 중";
  }

  document.getElementById("fx-last-value").textContent = fxState.lastReading
    ? fxState.lastReading.value
    : "-";
  document.getElementById("fx-last-unit").textContent = fxState.lastReading
    ? fxState.lastReading.unit
    : "";
  document.getElementById("fx-state").textContent = fxState.status;
  document.getElementById("fx-error-code").textContent = fxState.errorCode;
  document.getElementById("fx-row-count").textContent = fxState.rows.size;

  const sortedRows = [...fxState.rows.values()].sort((a, b) =>
    a.record_date.localeCompare(b.record_date)
  );
  const d = calculateDelta(sortedRows);
  document.getElementById("fx-delta").textContent = d
    ? `${d.diff > 0 ? "+" : ""}${d.diff}`
    : "-";

  const tbody = document.getElementById("fx-history-body");
  if (!sortedRows.length) {
    tbody.innerHTML =
      '<tr><td colspan="6" class="empty">합성 기록이 비어 있습니다.</td></tr>';
  } else {
    tbody.innerHTML = sortedRows
      .map(
        (r) => `
        <tr>
          <td>${r.record_date}</td>
          <td><code>${r.record_id}</code></td>
          <td><strong>${r.value}</strong></td>
          <td>${r.unit}</td>
          <td>${r.source_observed_at}</td>
          <td>${r.fetched_at}</td>
        </tr>`
      )
      .join("");
  }

  alertEl.className = `alert alert-${alertType}`;
  alertEl.textContent = message;
}

// =========================================================
// 이벤트 연결 및 초기 실행
// =========================================================
document.getElementById("btn-fetch-live").addEventListener("click", fetchLiveRate);
document.querySelectorAll("[data-fx]").forEach((btn) => {
  btn.addEventListener("click", () => applyFixture(btn.dataset.fx));
});

loadLiveHistory();