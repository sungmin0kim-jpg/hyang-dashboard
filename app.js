/* ==========================================================================
 * 향뜰리에 운영 대시보드
 *   · 비로그인/미설정: data.json 만 읽는 기존 읽기 전용 대시보드 (그대로 동작)
 *   · 관리 로그인 후 : Supabase(blog_posts · visitor_stats · dashboard_settings ·
 *                      ai_generations) 로 발행 계획 배정 · 글감/초안 CRUD · 백업/복원
 *
 * 빌드 도구 없이 도는 순수 바닐라 JS 입니다. (GitHub Pages 호환)
 * ========================================================================== */
(function () {
  "use strict";

  /* ─────────────────────────── 설정 ─────────────────────────── */
  var CFG = window.HYANG_CONFIG || {};
  var SUPABASE_URL = String(CFG.SUPABASE_URL || "").trim().replace(/\/+$/, "");
  var SUPABASE_ANON_KEY = String(CFG.SUPABASE_ANON_KEY || "").trim();
  var SUPABASE_JS_CDN = "https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2/dist/umd/supabase.js";
  var TABLE_KEYS = [
    "blog_posts",
    "dashboard_settings",
    "visitor_stats",
    "ai_generations"
  ];
  var PAGE_SIZE = 60;

  var STATUS_CLASS = {
    "예정": "st-planned",
    "임시저장": "st-draft",
    "임시저장·서식수정": "st-draft",
    "방문": "st-visit",
    "미정": "st-tbd",
    "발행완료": "st-done",
    "글감": "st-idea",
    "초안": "st-draft2",
    "예약": "st-sched",
    "발행": "st-pub"
  };

  var SCHED_LABEL = { idea: "글감", draft: "임시저장", scheduled: "예정", published: "발행완료" };
  var POST_LABEL = { idea: "글감", draft: "초안", scheduled: "예약", published: "발행" };
  var POST_CLASS = { idea: "st-idea", draft: "st-draft2", scheduled: "st-sched", published: "st-pub" };
  var DOW = ["일", "월", "화", "수", "목", "금", "토"];

  var state = {
    configured: false,
    sb: null,
    session: null,
    admin: false,
    view: "dashboard",
    schedView: "calendar",
    calYear: new Date().getFullYear(),
    calMonth: new Date().getMonth(),
    staticData: null,
    posts: [],
    visitors: [],
    settings: null,
    editingPostId: null,
    lastAI: null,
    postFilter: "all",
    postShown: PAGE_SIZE,
    assignDate: null,
    assignFilter: "all",
    busy: false
  };

  var chartInst = null;
  var aiChartInst = null;
  var aiChartMode = "daily";

  /* ─────────────────────────── 작은 도구들 ─────────────────────────── */
  function $(id) {
    return document.getElementById(id);
  }

  function el(tag, cls, text) {
    var n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text !== undefined && text !== null) n.textContent = text;
    return n;
  }

  function pad2(n) {
    return (n < 10 ? "0" : "") + n;
  }

  function badge(status) {
    return el("span", "badge " + (STATUS_CLASS[status] || "st-tbd"), status);
  }

  function fmtDateParts(s) {
    var p = String(s).split("-");
    return { md: Number(p[1]) + "/" + Number(p[2]), ymd: p.join(".") };
  }

  function isoOf(d) {
    return d.getFullYear() + "-" + pad2(d.getMonth() + 1) + "-" + pad2(d.getDate());
  }

  function todayISO() {
    return isoOf(new Date());
  }

  function dateOf(v) {
    if (!v) return null;
    var p = String(v).slice(0, 10).split("-");
    if (p.length !== 3) return null;
    var d = new Date(Number(p[0]), Number(p[1]) - 1, Number(p[2]));
    return isNaN(d.getTime()) ? null : d;
  }

  function atLabel(v) {
    if (!v) return "—";
    var d = new Date(v);
    if (isNaN(d.getTime())) return "—";
    return pad2(d.getMonth() + 1) + "/" + pad2(d.getDate()) + " " + pad2(d.getHours()) + ":" + pad2(d.getMinutes());
  }

  function toLocalInput(v) {
    if (!v) return "";
    var d = new Date(v);
    if (isNaN(d.getTime())) return "";
    return d.getFullYear() + "-" + pad2(d.getMonth() + 1) + "-" + pad2(d.getDate()) +
      "T" + pad2(d.getHours()) + ":" + pad2(d.getMinutes());
  }

  function fromLocalInput(v) {
    if (!v) return null;
    var d = new Date(v);
    return isNaN(d.getTime()) ? null : d.toISOString();
  }

  function num(v) {
    var n = Number(v);
    return isFinite(n) ? n : 0;
  }

  function msgOf(e) {
    if (!e) return "알 수 없는 오류";
    if (typeof e === "string") return e;
    return e.message || e.error_description || e.details || e.hint || JSON.stringify(e);
  }

  function toast(text) {
    var t = $("toast");
    if (!t) return;
    t.textContent = text;
    t.hidden = false;
    t.classList.add("is-on");
    clearTimeout(toast._t);
    toast._t = setTimeout(function () {
      t.classList.remove("is-on");
      setTimeout(function () { t.hidden = true; }, 220);
    }, 2400);
  }

  function notice(text) {
    var n = $("adminNotice");
    if (!n) return;
    if (!text) { n.hidden = true; n.textContent = ""; return; }
    n.hidden = false;
    n.textContent = text;
  }

  function emptyRow(text) {
    return el("div", "empty", text);
  }

  /* ═══════════════════════ 대시보드 렌더링 ═══════════════════════
     data.json 과 DB 양쪽을 같은 renderDashboard(viewModel) 로 그린다. */
  function renderKpis(list) {
    var box = $("kpis");
    if (!box) return;
    box.innerHTML = "";
    (list || []).forEach(function (k) {
      var c = el("div", "card kpi " + (k.tone || ""));
      c.appendChild(el("div", "k-label", k.label));
      var v = el("div", "k-value", k.value);
      if (k.unit) v.appendChild(el("span", "u", k.unit));
      c.appendChild(v);
      if (k.note) c.appendChild(el("div", "k-note", k.note));
      box.appendChild(c);
    });
  }

  function itemsForCalendarDate(isoDate) {
    if (state.admin) {
      var order = { published: 0, scheduled: 1, draft: 2, idea: 3 };
      return (state.posts || [])
        .filter(function (p) { return postDate(p) === isoDate; })
        .slice()
        .sort(function (a, b) {
          return (order[a.status] === undefined ? 9 : order[a.status]) - (order[b.status] === undefined ? 9 : order[b.status]);
        })
        .map(function (p) {
          return {
            title: p.title || "(제목 없음)",
            region: p.region || "",
            status: SCHED_LABEL[p.status] || "미정",
            comments: p.status === "published" ? num(p.comment_count) : 0
          };
        });
    }
    var st = state.staticData || {};
    var map = {};
    var out = [];
    (st.schedule || []).forEach(function (d) {
      if (d.date !== isoDate) return;
      (d.items || []).forEach(function (it) {
        if (!it || it.status === "미정") return;
        map[it.title] = true;
        out.push(it);
      });
    });
    (st.posts_since_1109 || st.posts_since_1112 || []).forEach(function (p) {
      if (p.date !== isoDate || map[p.title]) return;
      out.push({ title: p.title, region: p.region || "", status: "발행완료", comments: num(p.comments) });
    });
    return out;
  }

  function renderCalendar(box) {
    box.innerHTML = "";
    var y = state.calYear;
    var m = state.calMonth;
    var today = todayISO();

    var head = el("div", "cal-head");
    var nav = el("div", "cal-nav");
    var prevBtn = el("button", "cal-btn", "‹");
    prevBtn.type = "button";
    prevBtn.setAttribute("aria-label", "이전 달");
    prevBtn.addEventListener("click", function () {
      if (state.calMonth === 0) { state.calYear -= 1; state.calMonth = 11; }
      else { state.calMonth -= 1; }
      renderCalendar(box);
    });

    var title = el("span", "cal-title", y + "년 " + (m + 1) + "월");

    var nextBtn = el("button", "cal-btn", "›");
    nextBtn.type = "button";
    nextBtn.setAttribute("aria-label", "다음 달");
    nextBtn.addEventListener("click", function () {
      if (state.calMonth === 11) { state.calYear += 1; state.calMonth = 0; }
      else { state.calMonth += 1; }
      renderCalendar(box);
    });

    var todayBtn = el("button", "cal-btn", "오늘");
    todayBtn.type = "button";
    todayBtn.addEventListener("click", function () {
      var now = new Date();
      state.calYear = now.getFullYear();
      state.calMonth = now.getMonth();
      renderCalendar(box);
    });

    nav.appendChild(prevBtn);
    nav.appendChild(title);
    nav.appendChild(nextBtn);
    nav.appendChild(todayBtn);
    head.appendChild(nav);

    var legend = el("div", "cal-legend");
    [
      { label: "발행완료", color: "#0f766e" },
      { label: "예정", color: "var(--blue)" },
      { label: "임시저장", color: "var(--amber)" },
      { label: "글감", color: "var(--violet)" }
    ].forEach(function (lg) {
      var sp = el("span", "cal-legend-dot");
      var dot = document.createElement("i");
      dot.style.background = lg.color;
      sp.appendChild(dot);
      sp.appendChild(document.createTextNode(lg.label));
      legend.appendChild(sp);
    });
    head.appendChild(legend);
    box.appendChild(head);

    var grid = el("div", "cal-grid");
    DOW.forEach(function (d, idx) {
      var cls = "cal-dow" + (idx === 0 ? " is-sun" : idx === 6 ? " is-sat" : "");
      grid.appendChild(el("div", cls, d));
    });

    var firstDow = new Date(y, m, 1).getDay();
    var daysInMonth = new Date(y, m + 1, 0).getDate();
    var totalCells = Math.ceil((firstDow + daysInMonth) / 7) * 7;
    var startDate = new Date(y, m, 1 - firstDow);

    for (var i = 0; i < totalCells; i++) {
      (function (offset) {
        var cur = new Date(startDate.getFullYear(), startDate.getMonth(), startDate.getDate() + offset);
        var iso = isoOf(cur);
        var dow = cur.getDay();
        var isOther = cur.getMonth() !== m;
        var cls = "cal-cell"
          + (isOther ? " is-other" : "")
          + (iso === today ? " is-today" : "")
          + (dow === 0 ? " is-sun" : dow === 6 ? " is-sat" : "")
          + (state.admin ? " is-editable" : "");

        var cell = el("div", cls);
        var top = el("div", "cal-cell-top");
        top.appendChild(el("span", "cal-daynum", String(cur.getDate())));
        if (state.admin) top.appendChild(el("span", "cal-add-hint", "+"));
        cell.appendChild(top);

        var items = itemsForCalendarDate(iso);
        if (items.length) {
          var chips = el("div", "cal-chips");
          items.forEach(function (it) {
            var chip = el("div", "cal-chip " + (STATUS_CLASS[it.status] || "st-tbd"));
            chip.title = "[" + it.status + "] " + it.title + (it.comments ? " (댓글 " + it.comments + "건)" : "");
            chip.appendChild(el("span", "cal-chip-t", it.title));
            chips.appendChild(chip);
          });
          cell.appendChild(chips);
        }

        if (state.admin) {
          cell.addEventListener("click", function () { openAssign(iso); });
        }
        grid.appendChild(cell);
      })(i);
    }
    box.appendChild(grid);
  }

  function renderSchedule(days) {
    var box = $("schedule");
    if (!box) return;
    box.innerHTML = "";
    if (state.schedView === "calendar") {
      renderCalendar(box);
      return;
    }
    (days || []).forEach(function (d) {
      var row = el("div", "day" + (d.today ? " is-today" : ""));
      var date = el("div", "day-date");
      var parts = fmtDateParts(d.date);
      date.appendChild(el("b", null, parts.md));
      date.appendChild(document.createTextNode(d.dow + "요일"));
      if (d.today) date.appendChild(el("span", "today-tag", "오늘"));

      if (state.admin) {
        var addBtn = el("button", "day-add", "+ 배정");
        addBtn.type = "button";
        addBtn.setAttribute("aria-label", parts.md + " 일정 배정");
        addBtn.addEventListener("click", function (ev) {
          ev.stopPropagation();
          openAssign(d.date);
        });
        date.appendChild(addBtn);
        row.classList.add("is-editable");
        row.addEventListener("click", function () { openAssign(d.date); });
      }
      row.appendChild(date);

      var items = el("div", "day-items");
      (d.items || []).forEach(function (it) {
        var r = el("div", "row-item");
        r.appendChild(el("span", "t", it.title));
        if (it.region) r.appendChild(el("span", "region", it.region));
        r.appendChild(badge(it.status));
        if (it.comments) r.appendChild(el("span", "region", "댓글 " + it.comments + "건"));
        items.appendChild(r);
        if (it.candidates && it.candidates.length) {
          var cands = el("div", "cands");
          it.candidates.forEach(function (c) { cands.appendChild(el("span", "cand", c)); });
          items.appendChild(cands);
        }
      });
      row.appendChild(items);
      box.appendChild(row);
    });
  }

  function renderNeighbors(n) {
    var box = $("neighbors");
    if (!box) return;
    box.innerHTML = "";
    n = n || {};
    var disc = n.discovery || {};
    var total = num(disc.total);
    var done = num(disc.done);
    var pct = total ? Math.round((done / total) * 100) : 0;

    var top = el("div", "prog-top");
    var big = el("div", "big", String(done));
    big.appendChild(el("span", null, " / " + total + "명"));
    top.appendChild(big);
    top.appendChild(el("div", "pct", pct + "%"));
    box.appendChild(top);
    box.appendChild(el("div", "mini-title", "신규 이웃 발굴 진행률"));

    var bar = el("div", "bar");
    var fill = el("i");
    fill.style.width = pct + "%";
    bar.appendChild(fill);
    box.appendChild(bar);

    var foot = el("div", "prog-foot");
    foot.appendChild(el("span", null, "다음 " + (disc.next_index || "-") + "번부터"));
    foot.appendChild(el("span", null, "전체 누적 방문(답방+발굴) " + num(n.completed) + "명"));
    box.appendChild(foot);

    box.appendChild(el("hr", "hr"));
    box.appendChild(el("div", "mini-title", "최근 답방 마감"));

    (n.recent_rounds || []).forEach(function (r) {
      var row = el("div", "round");
      row.appendChild(el("span", "n", r.name));
      row.appendChild(el("span", "c", r.count + "건 · " + r.status));
      box.appendChild(row);
    });

    if (n.next_target) {
      var nt = el("div", "next-target");
      nt.appendChild(el("span", "lbl", "다음 대상"));
      nt.appendChild(el("span", "v", n.next_target));
      box.appendChild(nt);
    }

    var excl = el("div", "prog-foot");
    excl.style.marginTop = "10px";
    excl.appendChild(el("span", null, "업체·스킵 제외 " + num(n.excluded) + "건"));
    box.appendChild(excl);
  }

  function renderDrafts(d) {
    var box = $("drafts");
    if (!box) return;
    box.innerHTML = "";
    d = d || {};
    (d.recent || []).forEach(function (item) {
      var row = el("div", "draft");
      row.appendChild(el("div", "d-time", item.at_label));
      row.appendChild(el("div", "d-title", item.title));
      row.appendChild(el("div", "d-region", item.region || "—"));
      box.appendChild(row);
    });
    if (!(d.recent || []).length) box.appendChild(emptyRow("임시저장 글이 없습니다."));
    var hint = $("draftHint");
    if (hint) hint.textContent = "전체 " + num(d.total) + "개 중 최근 " + (d.recent || []).length + "건";
  }

  /* ── AI 브리핑 인용수 ──────────────────────────────────────────
     data.json 의 ai_briefing 을 그린다.
       as_of · total_citations("1만") · dec_citations("2.1천") · oct_baseline(408)
       history: [{ date, month, total }]  ← 매일 아침 전일 스냅샷이 쌓인다 */
  function parseCount(v) {
    if (v === null || v === undefined || v === "") return null;
    if (typeof v === "number") return isFinite(v) ? Math.round(v) : null;
    var s = String(v).trim().replace(/,/g, "").replace(/\s+/g, "");
    var m = s.match(/^([0-9]*\.?[0-9]+)(만|천)?$/);
    if (!m) return null;
    var n = parseFloat(m[1]);
    if (!isFinite(n)) return null;
    if (m[2] === "만") n *= 10000;
    else if (m[2] === "천") n *= 1000;
    return Math.round(n);
  }

  function fmtShortCount(n) {
    if (n === null || n === undefined || !isFinite(n)) return "—";
    var a = Math.abs(n);
    if (a >= 10000) return (n / 10000).toFixed(1).replace(/\.0$/, "") + "만";
    if (a >= 100) return (n / 1000).toFixed(1).replace(/\.0$/, "") + "천";
    return String(Math.round(n));
  }

  function mdLabel(iso) {
    var p = String(iso || "").slice(0, 10).split("-");
    return p.length === 3 ? p[1] + "/" + p[2] : String(iso || "");
  }

  var aiBlogMode = "hyang";

  function renderAIBriefing(hyangB, largegomB) {
    var sec = $("aiBriefSection");
    if (!sec) return;

    var sw = document.querySelectorAll("#aiBlogSwitch button");
    for (var sIdx = 0; sIdx < sw.length; sIdx++) {
      sw[sIdx].onclick = function () {
        aiBlogMode = this.getAttribute("data-aiblog") || "hyang";
        for (var k = 0; k < sw.length; k++) {
          if (sw[k] === this) sw[k].classList.add("is-active");
          else sw[k].classList.remove("is-active");
        }
        renderAIBriefing(hyangB, largegomB);
      };
    }

    var b = (aiBlogMode === "largegom" ? largegomB : hyangB) || {};

    var hist = (b.history || [])
      .filter(function (h) { return h && h.date; })
      .slice()
      .sort(function (a, c) { return String(a.date).localeCompare(String(c.date)); });

    if (!b.total_citations && !b.dec_citations && !b.oct_baseline && !hist.length) {
      sec.hidden = true;
      return;
    }
    sec.hidden = false;

    /* 기준일 배지 — as_of 가 있으면 그 날짜를, 없으면 마지막 스냅샷 날짜를 쓴다 */
    var asOf = String(b.as_of || (hist.length ? hist[hist.length - 1].date : "")).slice(0, 10);
    var asOfBox = $("aiBriefAsOf");
    if (asOfBox) asOfBox.textContent = asOf ? asOf + " 기준" : "기준일 미정";

    /* 전일 대비 — 마지막 두 스냅샷의 월 누적 차이 */
    var deltaBox = $("aiBriefDelta");
    if (deltaBox) {
      var last = hist[hist.length - 1];
      var prev = hist[hist.length - 2];
      var lastN = last ? (typeof last.month_num === "number" ? last.month_num : parseCount(last.month)) : null;
      var prevN = prev ? (typeof prev.month_num === "number" ? prev.month_num : parseCount(prev.month)) : null;
      if (lastN !== null && prevN !== null) {
        var diff = lastN - prevN;
        deltaBox.textContent = "전일 대비 " + (diff > 0 ? "+" : diff < 0 ? "-" : "±") + fmtShortCount(Math.abs(diff));
        deltaBox.title = mdLabel(prev.date) + " " + (prev.month || "—") + " → " + mdLabel(last.date) + " " + (last.month || "—");
        deltaBox.hidden = false;
      } else {
        deltaBox.hidden = true;
      }
    }

    /* 3개 지표 */
    var box = $("aiBriefStats");
    if (box) {
      box.innerHTML = "";
      var stats = [
        {
          cls: "is-main",
          label: "누적 인용수",
          value: b.total_citations || "—",
          note: b.total_visitors ? "블로그 전체 방문 " + Number(b.total_visitors).toLocaleString() + "명" : "",
          title: ""
        },
        {
          cls: "is-month",
          label: "12월 인용수",
          value: b.dec_citations || "—",
          note: b.dec_label || "12월 누적 · 매일 갱신",
          title: ""
        },
        {
          cls: "is-base",
          label: "10월 인용수",
          value: (b.oct_baseline === null || b.oct_baseline === undefined) ? "—" : String(b.oct_baseline),
          note: "12월 대상자 선정 기준",
          title: b.oct_label || ""
        }
      ];
      stats.forEach(function (s) {
        var c = el("div", "ai-stat " + s.cls);
        if (s.title) c.title = s.title;
        c.appendChild(el("div", "s-label", s.label));
        c.appendChild(el("div", "s-value", s.value));
        if (s.note) c.appendChild(el("div", "s-note", s.note));
        box.appendChild(c);
      });
    }

    /* 최근 기록 — 2건 이상일 때만. 최신이 앞. */
    var hbox = $("aiBriefHist");
    if (hbox) {
      hbox.innerHTML = "";
      hbox.hidden = hist.length < 2;
      if (hist.length >= 2) {
        hbox.appendChild(el("span", "hist-lbl", "최근 기록"));
        var from = Math.max(0, hist.length - 7);
        for (var i = hist.length - 1; i >= from; i--) {
          var h = hist[i];
          var p = i > 0 ? hist[i - 1] : null;
          var chip = el("span", "hist-chip" + (i === hist.length - 1 ? " is-latest" : ""));
          chip.appendChild(el("b", null, mdLabel(h.date)));
          chip.appendChild(document.createTextNode(h.month || "—"));
          var hN = typeof h.month_num === "number" ? h.month_num : parseCount(h.month);
          var pN = p ? (typeof p.month_num === "number" ? p.month_num : parseCount(p.month)) : null;
          if (hN !== null && pN !== null) {
            var d = hN - pN;
            chip.appendChild(el("i", null, (d > 0 ? "+" : d < 0 ? "-" : "±") + fmtShortCount(Math.abs(d))));
            chip.title = mdLabel(p.date) + " " + (p.month || "—") + " → " + mdLabel(h.date) + " " + (h.month || "—");
          }
          hbox.appendChild(chip);
        }
      }
    }

    renderAIBriefChart(hist, b);

    var note = $("aiBriefNote");
    if (note) {
      note.innerHTML = "";
      if (b.note) {
        note.hidden = false;
        note.appendChild(el("span", "ico", "📈"));
        note.appendChild(el("span", null, b.note));
      } else {
        note.hidden = true;
      }
    }
  }

  function renderAIBriefChart(hist, b) {
    var wrap = $("aiBriefChartWrap");
    var canvas = $("aiBriefChart");
    if (!wrap || !canvas) return;

    if (!hist || hist.length < 2) {
      wrap.hidden = true;
      if (aiChartInst) { aiChartInst.destroy(); aiChartInst = null; }
      return;
    }
    wrap.hidden = false;

    /* 모드 버튼 바인딩 (한 번만) */
    var chips = document.querySelectorAll("#aiChartMode button");
    for (var m = 0; m < chips.length; m++) {
      chips[m].onclick = function () {
        aiChartMode = this.getAttribute("data-aimode");
        for (var k = 0; k < chips.length; k++) {
          if (chips[k] === this) chips[k].classList.add("is-active");
          else chips[k].classList.remove("is-active");
        }
        renderAIBriefChart(hist, b);
      };
    }

    if (aiChartInst) { aiChartInst.destroy(); aiChartInst = null; }
    if (typeof window.Chart === "undefined") return;

    var dark = window.matchMedia && window.matchMedia("(prefers-color-scheme: dark)").matches;
    var purpleLine = dark ? "#c084fc" : "#7c3aed";
    var purpleFill = dark ? "rgba(192,132,252,.18)" : "rgba(124,58,237,.12)";

    var labels = [];
    var points = [];
    var displayUnits = [];

    if (aiChartMode === "daily") {
      /* 일별 순증가분 */
      for (var i = 1; i < hist.length; i++) {
        var curr = hist[i];
        var prev = hist[i - 1];
        var cN = typeof curr.month_num === "number" ? curr.month_num : parseCount(curr.month);
        var pN = typeof prev.month_num === "number" ? prev.month_num : parseCount(prev.month);
        labels.push(mdLabel(curr.date));
        if (cN !== null && pN !== null) {
          var delta = cN - pN;
          points.push(delta);
          displayUnits.push((delta > 0 ? "+" : "") + delta.toLocaleString() + "회");
        } else {
          points.push(0);
          displayUnits.push("—");
        }
      }
    } else if (aiChartMode === "monthly") {
      /* 당월(12월) 누적 */
      hist.forEach(function (h) {
        labels.push(mdLabel(h.date));
        var val = typeof h.month_num === "number" ? h.month_num : parseCount(h.month);
        points.push(val !== null ? val : 0);
        displayUnits.push(h.month || "—");
      });
    } else {
      /* 전체 누적 (스냅샷이 없으면 당월 누적 기반 추정) */
      hist.forEach(function (h) {
        labels.push(mdLabel(h.date));
        var totVal = typeof h.total_num === "number" ? h.total_num : parseCount(h.total);
        if (totVal === null) {
          var mVal = typeof h.month_num === "number" ? h.month_num : parseCount(h.month);
          totVal = mVal;
        }
        points.push(totVal !== null ? totVal : 0);
        displayUnits.push(h.total || h.month || "—");
      });
    }

    if (labels.length > 10) {
      labels = labels.slice(-10);
      points = points.slice(-10);
      displayUnits = displayUnits.slice(-10);
    }

    var ctx = canvas.getContext("2d");
    var isBar = aiChartMode === "daily";

    var aiValueLabels = {
      id: "aiValueLabels",
      afterDatasetsDraw: function (chart) {
        var c = chart.ctx;
        var meta = chart.getDatasetMeta(0);
        c.save();
        c.font = "700 11px Pretendard, system-ui, sans-serif";
        c.fillStyle = dark ? "#e8edf9" : "#16203a";
        c.textAlign = "center";
        meta.data.forEach(function (pt, idx) {
          var y = isBar ? pt.y - 6 : pt.y - 10;
          c.fillText(displayUnits[idx] || "", pt.x, y);
        });
        c.restore();
      }
    };

    aiChartInst = new window.Chart(ctx, {
      type: isBar ? "bar" : "line",
      data: {
        labels: labels,
        datasets: [{
          data: points,
          borderColor: purpleLine,
          backgroundColor: isBar ? purpleLine : purpleFill,
          borderWidth: isBar ? 0 : 2.5,
          borderRadius: isBar ? 6 : 0,
          barThickness: isBar ? 12 : undefined,
          maxBarThickness: 16,
          fill: !isBar,
          tension: 0.35,
          pointRadius: 4.5,
          pointHoverRadius: 6.5,
          pointBackgroundColor: dark ? "#0b1020" : "#ffffff",
          pointBorderColor: purpleLine,
          pointBorderWidth: 2.5
        }]
      },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        layout: { padding: { top: 22, right: 12, left: 6, bottom: 0 } },
        plugins: {
          legend: { display: false },
          tooltip: {
            backgroundColor: dark ? "#1c2740" : "#101b33",
            padding: 8,
            displayColors: false,
            callbacks: {
              label: function (c) {
                return displayUnits[c.dataIndex] || (c.parsed.y + "회");
              }
            }
          }
        },
        scales: {
          x: {
            grid: { display: false },
            ticks: { color: dark ? "#9aa7c2" : "#6b7794", font: { size: 11 } }
          },
          y: {
            display: false,
            suggestedMin: 0
          }
        }
      },
      plugins: [aiValueLabels]
    });
  }

  function renderChart(v) {
    var canvas = $("visitorChart");
    var fallback = $("chartFallback");
    if (!canvas) return;
    var holder = canvas.parentNode;
    var days = ((v && v.days) || []).slice(-10);
    var note = $("visitorNote");
    if (note) note.textContent = (v && v.note) || "";

    if (chartInst) { chartInst.destroy(); chartInst = null; }
    if (fallback) { fallback.innerHTML = ""; fallback.hidden = true; }

    if (!days.length) {
      holder.style.display = "none";
      return;
    }
    holder.style.display = "";

    if (typeof window.Chart === "undefined") {
      holder.style.display = "none";
      if (fallback) {
        fallback.hidden = false;
        var max = Math.max.apply(null, days.map(function (d) { return d.count; })) || 1;
        days.forEach(function (d) {
          var row = el("div", "cf-row");
          row.appendChild(el("span", null, d.label));
          var b = el("div", "cf-bar");
          var i2 = el("i");
          i2.style.width = Math.round((d.count / max) * 100) + "%";
          b.appendChild(i2);
          row.appendChild(b);
          row.appendChild(el("span", null, d.count + "명"));
          fallback.appendChild(row);
        });
      }
      return;
    }

    var dark = window.matchMedia && window.matchMedia("(prefers-color-scheme: dark)").matches;
    var line = dark ? "#7ee7dc" : "#0f766e";
    var grid = dark ? "rgba(255,255,255,.08)" : "rgba(16,27,51,.08)";
    var tick = dark ? "#9aa7c2" : "#6b7794";

    var ctx = canvas.getContext("2d");
    var grad = ctx.createLinearGradient(0, 0, 0, 230);
    grad.addColorStop(0, dark ? "rgba(126,231,220,.30)" : "rgba(15,118,110,.18)");
    grad.addColorStop(1, dark ? "rgba(126,231,220,0)" : "rgba(15,118,110,0)");

    var valueLabels = {
      id: "valueLabels",
      afterDatasetsDraw: function (chart) {
        var c = chart.ctx;
        var meta = chart.getDatasetMeta(0);
        c.save();
        c.font = "700 12px Pretendard, system-ui, sans-serif";
        c.fillStyle = dark ? "#e8edf9" : "#16203a";
        c.textAlign = "center";
        meta.data.forEach(function (pt, i) {
          var y = chart.config.type === "bar" ? pt.y - 8 : pt.y - 12;
          c.fillText(days[i].count + "명", pt.x, y);
        });
        c.restore();
      }
    };

    var isBar = days.length <= 3;

    chartInst = new window.Chart(ctx, {
      type: isBar ? "bar" : "line",
      data: {
        labels: days.map(function (d) { return d.label; }),
        datasets: [{
          data: days.map(function (d) { return d.count; }),
          borderColor: line,
          backgroundColor: isBar ? line : grad,
          borderWidth: isBar ? 0 : 2.5,
          borderRadius: isBar ? 10 : 0,
          barThickness: isBar ? 46 : undefined,
          maxBarThickness: 60,
          fill: !isBar,
          tension: 0.35,
          pointRadius: 5,
          pointHoverRadius: 7,
          pointBackgroundColor: dark ? "#0b1020" : "#ffffff",
          pointBorderColor: line,
          pointBorderWidth: 2.5
        }]
      },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        layout: { padding: { top: 26, right: 12, left: 4, bottom: 0 } },
        plugins: {
          legend: { display: false },
          tooltip: {
            backgroundColor: dark ? "#1c2740" : "#101b33",
            padding: 10,
            displayColors: false,
            callbacks: { label: function (c) { return c.parsed.y + "명"; } }
          }
        },
        scales: {
          x: {
            grid: { display: false },
            ticks: { color: tick, font: { size: 12, weight: "600" } },
            border: { color: grid }
          },
          y: {
            beginAtZero: isBar,
            grace: isBar ? "8%" : "18%",
            grid: { color: grid, drawTicks: false, display: true },
            border: { display: false },
            ticks: { color: tick, font: { size: 11 }, maxTicksLimit: 5 }
          }
        }
      },
      plugins: [valueLabels]
    });
  }

  function renderAlarm(c) {
    var card = $("alarmCard");
    var icon = $("alarmIcon");
    var title = $("alarmTitle");
    var sub = $("alarmSub");
    var list = $("alarmList");
    if (!card || !c) return;

    var alarms = c.alarms || [];
    if (alarms.length) {
      card.classList.add("is-on");
      icon.textContent = "🔔";
      title.textContent = "새 댓글 " + num(c.new_total) + "건 · 답방 대기";
      sub.textContent = "답방 완료한 글 " + alarms.length + "곳에서 댓글이 늘었습니다 · 최근 확인 " + (c.checked_label || "-");
      list.hidden = false;
      list.innerHTML = "";
      alarms.forEach(function (a) {
        var row = el("div", "alarm-item");
        row.appendChild(el("span", "at", "+" + a.delta + " NEW"));
        row.appendChild(el("span", "tt", a.title));
        row.appendChild(el("span", "dd", "기록 " + a.prev_comments + " → 현재 " + a.comments));
        list.appendChild(row);
      });
    } else {
      card.classList.remove("is-on");
      icon.textContent = "✅";
      title.textContent = "현재 배치 기준 새 댓글 변동 없음";
      sub.textContent = "최근 확인 " + (c.checked_label || "-") + " · " + num(c.count) + "편 댓글 " + num(c.total) + "건 집계";
      list.hidden = true;
      list.innerHTML = "";
    }
  }

  function renderPosts(list, c) {
    var box = $("posts");
    if (!box) return;
    box.innerHTML = "";
    (list || []).forEach(function (p) {
      var row = el("div", "post" + (p.has_new ? " is-new" : ""));

      var dateText = p.date ? String(p.date).slice(5).replace("-", "/") : "—";
      row.appendChild(el("div", "p-date", dateText));

      var wrap = el("div", "p-titlewrap");
      wrap.appendChild(el("div", "p-title", p.title || "(제목 없음)"));
      if (p.new_comment_note) {
        wrap.appendChild(el("div", "p-note" + (p.has_new ? " hot" : ""), p.new_comment_note));
      }
      row.appendChild(wrap);

      var meta = el("div", "p-meta");
      var cmt = el("div", "p-cmt");
      cmt.appendChild(document.createTextNode(String(num(p.comments))));
      cmt.appendChild(el("small", null, "개"));
      meta.appendChild(cmt);

      var d = el("span", "delta" + (p.delta > 0 ? " up" : (p.delta < 0 ? " down" : "")));
      if (p.delta > 0) {
        d.appendChild(document.createTextNode("+" + p.delta + " "));
        d.appendChild(el("b", "new", "NEW"));
      } else if (p.delta < 0) {
        d.textContent = String(p.delta);
      } else {
        d.textContent = "–";
      }
      meta.appendChild(d);

      meta.appendChild(el("span", "p-status " + (p.reply_status === "수집중" ? "collect" : "done"), p.reply_status || "—"));
      row.appendChild(meta);
      box.appendChild(row);
    });

    if (!(list || []).length) box.appendChild(emptyRow("표시할 글이 없습니다."));

    var hint = $("postsHint");
    if (hint) {
      var n = (list || []).length;
      var tot = (list || []).reduce(function (s, p) { return s + num(p.comments); }, 0);
      var nw = (c && c.new_total) || 0;
      hint.textContent = n + "편 · 총 댓글 " + tot.toLocaleString() + "건" + (nw ? " · NEW " + nw + "건" : "");
    }
  }

  function renderDashboard(data) {
    if (!data) return;
    var m = data.meta || {};
    if (m.blog) $("blogName").textContent = m.blog;
    if (m.subtitle) $("subtitle").textContent = m.subtitle;
    if ($("updatedAt")) $("updatedAt").textContent = m.updated_label || "—";
    if ($("periodPill")) $("periodPill").textContent = m.period ? "발행 일정 " + m.period : "발행 일정 —";
    if (m.privacy_note && $("privacyNote")) $("privacyNote").textContent = m.privacy_note;

    if ($("schedHint")) $("schedHint").textContent = "상태: 발행완료 / 임시저장 / 예정 / 글감 / 미정";

    renderKpis((data.kpis || []).filter(function (k) { return k.id !== "kpi-discovery"; }));
    renderAlarm(data.comments || {});
    renderSchedule(data.schedule);
    renderPosts(data.posts_since_1109 || data.posts_since_1112 || [], data.comments || {});
    if ($("neighbors")) renderNeighbors(data.neighbors || {});
    renderDrafts(data.drafts || {});
    renderAIBriefing(
      data.ai_briefing || (state.staticData && state.staticData.ai_briefing) || null,
      data.ai_briefing_largegom || (state.staticData && state.staticData.ai_briefing_largegom) || null
    );
    renderChart(data.visitors || {});
  }

  /* ═══════════════════════ data.json (읽기 전용) ═══════════════════════ */
  function loadStatic() {
    return fetch("./data.json", { cache: "no-store" })
      .then(function (r) {
        if (!r.ok) throw new Error("HTTP " + r.status);
        return r.json();
      })
      .then(function (data) {
        state.staticData = data;
        if (!state.admin) renderDashboard(data);
        return data;
      })
      .catch(function (e) {
        $("loadError").hidden = false;
        console.error("data.json 로드 실패:", e);
      });
  }

  /* ═══════════════════════ DB → 대시보드 뷰모델 ═══════════════════════ */
  function postDate(p) {
    /* published_at 은 UTC 로 내려오므로 브라우저(한국) 기준 날짜로 바꿔 쓴다. */
    if (p.published_at) {
      var d = new Date(p.published_at);
      if (!isNaN(d.getTime())) return isoOf(d);
    }
    if (p.scheduled_date) return String(p.scheduled_date).slice(0, 10);
    return null;
  }

  function postDelta(p) {
    if (p.reply_baseline === null || p.reply_baseline === undefined) return 0;
    return num(p.comment_count) - num(p.reply_baseline);
  }

  function buildLiveModel() {
    var posts = state.posts || [];
    var settings = state.settings || {};
    var since = String(settings.posts_since || "2026-11-09").slice(0, 10);
    var today = todayISO();

    var published = posts.filter(function (p) { return p.status === "published"; })
      .slice()
      .sort(function (a, b) { return String(postDate(b) || "").localeCompare(String(postDate(a) || "")); });

    var sincePosts = published.filter(function (p) { return (postDate(p) || "") >= since; });

    var postRows = sincePosts.map(function (p) {
      var d = postDelta(p);
      return {
        date: postDate(p),
        title: p.title,
        comments: num(p.comment_count),
        prev_comments: p.reply_baseline === null || p.reply_baseline === undefined ? num(p.comment_count) : num(p.reply_baseline),
        delta: d,
        has_new: d > 0,
        reply_status: p.reply_status || "수집중",
        new_comment_note: d > 0
          ? "기록 " + num(p.reply_baseline) + "건 → 현재 " + num(p.comment_count) + "건 · 새 댓글 " + d + "건"
          : (p.reply_status === "수집중" ? "답방 전 — 댓글 " + num(p.comment_count) + "건 쌓이는 중" : "기록 " + num(p.comment_count) + "건 유지 — 새 댓글 없음"),
        reply_baseline: p.reply_baseline
      };
    });

    var alarms = postRows.filter(function (p) { return p.has_new && p.reply_status === "답방완료"; });
    var newTotal = alarms.reduce(function (s, p) { return s + p.delta; }, 0);
    var totalComments = postRows.reduce(function (s, p) { return s + p.comments; }, 0);

    /* 이웃 답방·발굴 현황은 배치가 갱신하는 data.json 값을 그대로 보여 준다(관리 UI 없음). */
    var baseNb = (state.staticData && state.staticData.neighbors) || {};
    var baseDisc = baseNb.discovery || {};
    var discTotal = num(settings.discovery_total) || num(baseDisc.total);
    var discDone = num(settings.discovery_done) || num(baseDisc.done);

    var collecting = published.filter(function (p) { return p.reply_status === "수집중"; });

    /* 8일 롤링 일정 (어제 ~ +6일) */
    var start = new Date();
    start.setDate(start.getDate() - 1);
    var schedule = [];
    for (var i = 0; i < 8; i++) {
      var d = new Date(start.getFullYear(), start.getMonth(), start.getDate() + i);
      var key = isoOf(d);
      var items = posts.filter(function (p) { return postDate(p) === key; })
        .sort(function (a, b) {
          var order2 = { published: 0, scheduled: 1, draft: 2, idea: 3 };
          return (order2[a.status] === undefined ? 9 : order2[a.status]) - (order2[b.status] === undefined ? 9 : order2[b.status]);
        })
        .map(function (p) {
          return {
            title: p.title || "(제목 없음)",
            region: p.region || "",
            status: SCHED_LABEL[p.status] || "미정",
            comments: p.status === "published" ? num(p.comment_count) : 0
          };
        });
      if (!items.length) items = [{ title: "미정 (글감·초안 중 선택)", region: "미정", status: "미정" }];
      schedule.push({ date: key, dow: DOW[d.getDay()], today: key === today, items: items });
    }

    /* 임시저장 목록 */
    var drafts = posts.filter(function (p) { return p.status === "draft"; })
      .slice()
      .sort(function (a, b) { return String(b.updated_at || "").localeCompare(String(a.updated_at || "")); });

    /* 방문자 (최근 10일 · 오래된 날짜→최신 날짜 순으로 오른쪽이 최근) */
    var vdays = state.visitors
      .slice()
      .sort(function (a, b) { return String(a.stat_date).localeCompare(String(b.stat_date)); })
      .slice(-10)
      .map(function (v) {
      var dd = dateOf(v.stat_date);
      return {
        date: String(v.stat_date).slice(0, 10),
        label: dd ? (Number(dd.getMonth() + 1) + "/" + Number(dd.getDate()) + " (" + DOW[dd.getDay()] + ")") : String(v.stat_date),
        count: num(v.count)
      };
    });

    var lastUpdated = null;
    posts.concat([settings]).forEach(function (row) {
      var t = row && row.updated_at;
      if (t && (!lastUpdated || String(t) > String(lastUpdated))) lastUpdated = t;
    });

    return {
      meta: {
        blog: settings.blog_name || "향뜰리에",
        subtitle: settings.subtitle || "블로그 운영 대시보드",
        period: schedule.length ? schedule[0].date + " ~ " + schedule[schedule.length - 1].date : "",
        updated_label: lastUpdated ? atLabel(lastUpdated) : "—",
        privacy_note: "관리자로 로그인한 상태입니다. 이 화면의 수치는 Supabase DB에서 직접 읽습니다."
      },
      kpis: [
        {
          label: since.slice(5).replace("-", "/") + " 이후 발행",
          value: String(postRows.length),
          unit: "편",
          note: postRows.length ? "최근 발행 " + String(postRows[0].date).slice(5).replace("-", "/") : "발행 기록 없음",
          tone: "indigo"
        },
        {
          label: "누적 댓글",
          value: totalComments.toLocaleString(),
          unit: "개",
          note: postRows.length ? postRows.length + "편 합계 · 평균 " + (totalComments / postRows.length).toFixed(1) : "—",
          tone: "teal"
        },
        {
          label: "새 댓글 (답방 대기)",
          value: "+" + newTotal,
          unit: "건",
          note: alarms.length ? "답방 완료 글 " + alarms.length + "곳에서 증가" : "새 댓글 없음",
          tone: "rose"
        },
        {
          label: "전체 누적 방문",
          value: String(num(baseNb.completed)),
          unit: "명",
          note: "답방 + 신규 발굴 합산",
          tone: "teal"
        },
        {
          label: "업체·스킵 제외",
          value: String(num(baseNb.excluded)),
          unit: "건",
          note: "답방 대상에서 제외",
          tone: "slate"
        }
      ],
      comments: {
        checked_label: lastUpdated ? atLabel(lastUpdated) : "—",
        count: postRows.length,
        total: totalComments,
        new_total: newTotal,
        new_posts: alarms.length,
        alarms: alarms.map(function (p) {
          return {
            title: p.title,
            comments: p.comments,
            prev_comments: p.prev_comments,
            delta: p.delta
          };
        })
      },
      schedule: schedule,
      drafts: {
        total: drafts.length,
        recent_count: Math.min(drafts.length, 6),
        recent: drafts.slice(0, 6).map(function (p) {
          return { title: p.title, at_label: atLabel(p.updated_at), region: p.region || "—" };
        })
      },
      neighbors: {
        completed: num(baseNb.completed),
        excluded: num(baseNb.excluded),
        discovery: {
          total: discTotal,
          done: discDone,
          next_index: baseDisc.next_index || "",
          next_id: baseDisc.next_id || ""
        },
        recent_rounds: baseNb.recent_rounds || [],
        next_target: baseNb.next_target || (collecting.length ? collecting[0].title + " (수집 중)" : "")
      },
      visitors: {
        days: vdays,
        note: vdays.length
          ? "Supabase visitor_stats 기준 최근 " + vdays.length + "일. 아래 [방문자수 입력]에서 바로 고칠 수 있습니다."
          : "방문자 기록이 없습니다. 아래 [방문자수 입력]에서 추가해 주세요."
      },
      posts_since_1109: postRows
    };
  }

  /* ═══════════════════════ 인증 ═══════════════════════ */
  function detectConfig() {
    var looksPlaceholder = /YOUR|xxxx|<|>/.test(SUPABASE_URL + SUPABASE_ANON_KEY);
    state.configured = !!(
      /^https:\/\/[a-z0-9-]+\.supabase\.co$/i.test(SUPABASE_URL) &&
      SUPABASE_ANON_KEY.length > 40 &&
      !looksPlaceholder
    );
  }

  function loadScriptOnce(url) {
    if (loadScriptOnce._p) return loadScriptOnce._p;
    loadScriptOnce._p = new Promise(function (resolve, reject) {
      var s = document.createElement("script");
      s.src = url;
      s.async = true;
      s.onload = function () { resolve(); };
      s.onerror = function () { reject(new Error("스크립트를 불러오지 못했습니다.")); };
      document.head.appendChild(s);
    });
    return loadScriptOnce._p;
  }

  function authMessage(e) {
    var m = String(msgOf(e));
    if (/Invalid login credentials/i.test(m)) return "이메일 또는 비밀번호가 올바르지 않습니다.";
    if (/Email not confirmed/i.test(m)) return "이메일 확인이 끝나지 않았습니다. Supabase Auth 에서 Auto Confirm 후 다시 시도해 주세요.";
    if (/Failed to fetch|NetworkError/i.test(m)) return "Supabase 에 연결하지 못했습니다. 네트워크와 Project URL 을 확인해 주세요.";
    return m;
  }

  function initSupabase() {
    loadScriptOnce(SUPABASE_JS_CDN)
      .then(function () {
        if (!window.supabase || !window.supabase.createClient) throw new Error("supabase-js 로드 실패");
        state.sb = window.supabase.createClient(SUPABASE_URL, SUPABASE_ANON_KEY, {
          auth: { persistSession: true, autoRefreshToken: true, detectSessionInUrl: false }
        });
        state.sb.auth.onAuthStateChange(function (event, session) {
          if (event === "SIGNED_OUT") leaveAdmin();
          else if (session && !state.admin) enterAdmin(session);
        });
        return state.sb.auth.getSession();
      })
      .then(function (res) {
        var session = res && res.data ? res.data.session : null;
        if (session) return enterAdmin(session);
        var btn = $("loginBtn");
        if (btn) btn.title = "관리자로 로그인";
      })
      .catch(function (e) {
        notice("Supabase 연결에 실패했습니다: " + authMessage(e));
      });
  }

  function enterAdmin(session) {
    if (!session || !session.user) return Promise.resolve();
    if (state.admin && state.session && state.session.user.id === session.user.id) return Promise.resolve();

    state.admin = true;
    state.session = session;
    $("loginBtn").hidden = true;
    $("logoutBtn").hidden = false;
    $("tabbar").hidden = false;
    $("visitorAdmin").hidden = false;
    showView("dashboard");
    return loadLiveData();
  }

  function leaveAdmin() {
    state.admin = false;
    state.session = null;
    state.posts = [];
    state.visitors = [];
    state.settings = null;
    state.assignDate = null;
    if ($("loginBtn")) $("loginBtn").hidden = false;
    if ($("logoutBtn")) $("logoutBtn").hidden = true;
    if ($("tabbar")) $("tabbar").hidden = true;
    if ($("visitorAdmin")) $("visitorAdmin").hidden = true;
    notice("");
    closeModal("postModal");
    closeModal("loginModal");
    showView("dashboard");
    if (state.staticData) renderDashboard(state.staticData);
    else loadStatic();
  }

  function showView(name) {
    state.view = name;
    ["dashboard", "posts", "backup"].forEach(function (v) {
      var node = $("view-" + v);
      if (node) node.hidden = (v !== name);
    });
    var btns = document.querySelectorAll("#tabbar button");
    for (var i = 0; i < btns.length; i++) {
      var on = btns[i].getAttribute("data-view") === name;
      if (on) btns[i].classList.add("is-active");
      else btns[i].classList.remove("is-active");
    }
    window.scrollTo({ top: 0, behavior: "smooth" });
  }

  /* ═══════════════════════ 모달 ═══════════════════════ */
  function openModal(id) {
    var m = $(id);
    if (!m) return;
    m.hidden = false;
    document.body.style.overflow = "hidden";
  }

  function closeModal(id) {
    var m = $(id);
    if (!m) return;
    m.hidden = true;
    var anyOpen = document.querySelector(".modal:not([hidden])");
    if (!anyOpen) document.body.style.overflow = "";
  }

  /* ═══════════════════════ 공통 select ═══════════════════════ */
  function selectAll(table, orders) {
    var PAGE = 1000;
    var page = 0;
    var all = [];
    function step() {
      var q = state.sb.from(table).select("*");
      (orders || [["id", true]]).forEach(function (o) { q = q.order(o[0], { ascending: o[1] }); });
      q = q.range(page * PAGE, page * PAGE + PAGE - 1);
      return q.then(function (res) {
        if (res.error) throw res.error;
        var rows = res.data || [];
        all = all.concat(rows);
        if (rows.length < PAGE || page >= 20) return all;
        page += 1;
        return step();
      });
    }
    return step();
  }

  function loadLiveData() {
    notice("");
    var jobs = [
      selectAll("blog_posts", [["updated_at", false], ["id", true]]),
      selectAll("visitor_stats", [["stat_date", false]]),
      state.sb.from("dashboard_settings").select("*").maybeSingle()
    ];
    return Promise.all(jobs)
      .then(function (res) {
        var err = null;
        for (var i = 0; i < res.length; i++) {
          if (res[i] && res[i].error && !err) err = res[i].error;
        }
        if (err) throw err;
        state.posts = res[0] || [];
        state.visitors = res[1] || [];
        state.settings = (res[2] && res[2].data) || null;

        renderDashboard(buildLiveModel());
        renderPostsAdmin();
        renderVisitorsAdmin();
        return refreshBackupInfo();
      })
      .catch(function (e) {
        console.error("loadLiveData 실패:", e);
        notice("데이터를 불러오지 못했습니다: " + msgOf(e) +
          " — supabase/schema.sql 을 실행했는지, RLS/로그인 상태를 확인해 주세요.");
      });
  }

  /* ═══════════════════════ 발행 계획: 날짜별 글감 배정 ═══════════════════════ */
  function openAssign(date) {
    if (!state.admin) return;
    state.assignDate = date;
    var d = dateOf(date);
    var label = d
      ? (d.getMonth() + 1) + "월 " + d.getDate() + "일 (" + DOW[d.getDay()] + ")"
      : date;
    $("assignTitle").textContent = label + " 계획";
    $("assignNewTitle").value = "";
    $("assignNewStatus").value = "scheduled";
    renderAssign();
    openModal("assignModal");
    setTimeout(function () { $("assignNewTitle").focus(); }, 30);
  }

  function renderAssign() {
    var date = state.assignDate;
    var cur = $("assignCurrent");
    var cand = $("assignCandidates");
    var hint = $("assignHint");
    if (!cur || !cand) return;
    cur.innerHTML = "";
    cand.innerHTML = "";

    /* 이 날에 이미 배정된 글 */
    var onDay = state.posts.filter(function (p) { return postDate(p) === date; });
    if (!onDay.length) cur.appendChild(emptyRow("아직 배정된 글이 없습니다."));
    onDay.forEach(function (p) {
      var row = el("div", "adm-row");
      var main = el("div", "adm-main");
      main.appendChild(el("div", "adm-title", p.title || "(제목 없음)"));
      var sub = el("div", "adm-sub");
      sub.appendChild(el("span", "badge " + (POST_CLASS[p.status] || "st-tbd"), POST_LABEL[p.status] || p.status));
      if (p.status === "published") sub.appendChild(el("span", null, "발행 완료"));
      main.appendChild(sub);
      row.appendChild(main);

      if (p.status !== "published") {
        var acts = el("div", "adm-actions");
        var rm = el("button", "btn sm danger", "이 날에서 빼기");
        rm.type = "button";
        rm.addEventListener("click", function () { clearAssign(p); });
        acts.appendChild(rm);
        row.appendChild(acts);
      }
      cur.appendChild(row);
    });

    /* 고를 수 있는 글감·초안 (필터 및 액션 버튼 지원) */
    var chips = $("assignFilter");
    var countHint = $("assignCountHint");
    var counts = { all: 0, idea: 0, draft: 0, scheduled: 0 };
    var rank = { scheduled: 0, draft: 1, idea: 2 };

    var poolAll = state.posts.filter(function (p) {
      if (p.status === "idea" || p.status === "draft" || p.status === "scheduled") {
        counts.all += 1;
        if (counts[p.status] !== undefined) counts[p.status] += 1;
        return true;
      }
      return false;
    }).sort(function (a, b) {
      return ((rank[a.status] === undefined ? 9 : rank[a.status]) - (rank[b.status] === undefined ? 9 : rank[b.status])) ||
        String(b.updated_at || "").localeCompare(String(a.updated_at || ""));
    });

    if (chips) {
      chips.innerHTML = "";
      [["all", "전체"], ["idea", "글감"], ["draft", "초안"], ["scheduled", "예약"]].forEach(function (f) {
        var b = el("button", "chip" + (state.assignFilter === f[0] ? " is-active" : ""), f[1] + " " + counts[f[0]]);
        b.type = "button";
        b.addEventListener("click", function () {
          state.assignFilter = f[0];
          renderAssign();
        });
        chips.appendChild(b);
      });
    }

    var pool = poolAll.filter(function (p) {
      return state.assignFilter === "all" || p.status === state.assignFilter;
    });

    if (countHint) {
      countHint.textContent = (state.assignFilter === "all" ? "전체 " : (POST_LABEL[state.assignFilter] || "") + " ") + pool.length + "개";
    }

    if (!pool.length) {
      cand.appendChild(emptyRow("해당 상태의 글감·초안이 없습니다."));
      if (hint) hint.textContent = "";
    } else if (hint) {
      hint.textContent = "글감을 고르면 예약으로 바뀌고, [수정]·[삭제]로 불필요한 글감을 바로 정리할 수 있습니다.";
    }

    pool.slice(0, 50).forEach(function (p) {
      var row = el("div", "adm-row");
      var main = el("div", "adm-main");
      main.appendChild(el("div", "adm-title", p.title || "(제목 없음)"));
      var sub = el("div", "adm-sub");
      sub.appendChild(el("span", "badge " + (POST_CLASS[p.status] || "st-tbd"), POST_LABEL[p.status] || p.status));
      if (p.scheduled_date) {
        var pd = dateOf(p.scheduled_date);
        sub.appendChild(el("span", null, "지금 " + (pd ? (pd.getMonth() + 1) + "/" + pd.getDate() : String(p.scheduled_date).slice(0, 10))));
      }
      main.appendChild(sub);
      row.appendChild(main);

      var acts = el("div", "adm-actions");
      var pick = el("button", "btn sm primary", "배정");
      pick.type = "button";
      pick.addEventListener("click", function () { assignPost(p, date); });
      acts.appendChild(pick);

      var edit = el("button", "btn sm", "수정");
      edit.type = "button";
      edit.addEventListener("click", function () {
        closeModal("assignModal");
        openPostEditor(p.id);
      });
      acts.appendChild(edit);

      var del = el("button", "btn sm danger", "삭제");
      del.type = "button";
      del.addEventListener("click", function () {
        if (!window.confirm("'" + (p.title || "(제목 없음)") + "' 글감을 삭제할까요? (되돌릴 수 없습니다)")) return;
        state.sb.from("blog_posts").delete().eq("id", p.id)
          .then(function (res) {
            if (res.error) throw res.error;
            toast("삭제했습니다.");
            return loadLiveData();
          })
          .then(function () { renderAssign(); })
          .catch(function (e) { toast("삭제 실패: " + msgOf(e)); });
      });
      acts.appendChild(del);

      row.appendChild(acts);
      cand.appendChild(row);
    });
  }

  function assignPost(p, date) {
    var patch = { scheduled_date: date };
    if (p.status === "idea") patch.status = "scheduled";
    state.sb.from("blog_posts").update(patch).eq("id", p.id).then(function (res) {
      if (res.error) throw res.error;
      closeModal("assignModal");
      toast("'" + (p.title || "글") + "' 을(를) " + date.slice(5).replace("-", "/") + " 에 배정했습니다.");
      return loadLiveData();
    }).catch(function (e) { toast("배정 실패: " + msgOf(e)); });
  }

  function clearAssign(p) {
    var patch = { scheduled_date: null };
    if (p.status === "scheduled") patch.status = "idea";
    state.sb.from("blog_posts").update(patch).eq("id", p.id).then(function (res) {
      if (res.error) throw res.error;
      toast("이 날에서 뺐습니다.");
      renderAssign();
      return loadLiveData();
    }).catch(function (e) { toast("변경 실패: " + msgOf(e)); });
  }

  function createAndAssign() {
    var title = $("assignNewTitle").value.trim();
    if (!title) { toast("제목을 입력해 주세요."); $("assignNewTitle").focus(); return; }
    var payload = {
      user_id: state.session.user.id,
      title: title,
      status: $("assignNewStatus").value,
      scheduled_date: state.assignDate
    };
    setBusy($("assignAdd"), true, "추가 중…");
    state.sb.from("blog_posts").insert(payload).then(function (res) {
      if (res.error) throw res.error;
      closeModal("assignModal");
      toast("추가하고 배정했습니다.");
      return loadLiveData();
    }).catch(function (e) {
      toast("추가 실패: " + msgOf(e));
    }).then(function () {
      setBusy($("assignAdd"), false);
    });
  }

  /* ═══════════════════════ 글·일정 관리 ═══════════════════════ */
  function renderPostsAdmin() {
    var chips = $("postFilter");
    var listBox = $("postList");
    if (!chips || !listBox) return;

    var counts = { all: state.posts.length, idea: 0, draft: 0, scheduled: 0, published: 0 };
    state.posts.forEach(function (p) { if (counts[p.status] !== undefined) counts[p.status] += 1; });

    chips.innerHTML = "";
    [["all", "전체"], ["idea", "글감"], ["draft", "초안"], ["scheduled", "예약"], ["published", "발행"]].forEach(function (f) {
      var b = el("button", "chip" + (state.postFilter === f[0] ? " is-active" : ""), f[1] + " " + counts[f[0]]);
      b.type = "button";
      b.setAttribute("data-filter", f[0]);
      b.addEventListener("click", function () {
        state.postFilter = f[0];
        state.postShown = PAGE_SIZE;
        renderPostsAdmin();
      });
      chips.appendChild(b);
    });

    var rows = state.posts.filter(function (p) {
      return state.postFilter === "all" || p.status === state.postFilter;
    });

    var hint = $("postsAdminHint");
    if (hint) {
      var draftCount = state.posts.filter(function (p) { return p.status === "draft"; }).length;
      var scheduled = state.posts.filter(function (p) { return p.status === "scheduled"; }).length;
      hint.textContent = "전체 " + state.posts.length + "편 · 초안 " + draftCount + " · 예약 " + scheduled;
    }

    listBox.innerHTML = "";
    if (!rows.length) {
      listBox.appendChild(emptyRow("해당 상태의 글이 없습니다. [+ 새 글·일정]으로 추가해 보세요."));
    }

    rows.slice(0, state.postShown).forEach(function (p) {
      var row = el("div", "adm-row");
      var main = el("div", "adm-main");
      main.appendChild(el("div", "adm-title", p.title || "(제목 없음)"));

      var sub = el("div", "adm-sub");
      sub.appendChild(el("span", "badge " + (POST_CLASS[p.status] || "st-tbd"), POST_LABEL[p.status] || p.status));
      var d = postDate(p);
      if (d) sub.appendChild(el("span", null, d));
      if (p.region) sub.appendChild(el("span", null, p.region));
      sub.appendChild(el("span", null, "댓글 " + num(p.comment_count)));
      if (p.reply_status) sub.appendChild(el("span", null, p.reply_status));
      if (num(p.hashtags ? p.hashtags.length : 0)) sub.appendChild(el("span", null, "태그 " + p.hashtags.length));
      main.appendChild(sub);
      row.appendChild(main);

      var acts = el("div", "adm-actions");
      var edit = el("button", "btn sm", "수정");
      edit.type = "button";
      edit.addEventListener("click", function () { openPostEditor(p.id); });
      acts.appendChild(edit);
      var del = el("button", "btn sm danger", "삭제");
      del.type = "button";
      del.addEventListener("click", function () { deletePost(p); });
      acts.appendChild(del);
      row.appendChild(acts);

      listBox.appendChild(row);
    });

    var more = $("postMore");
    if (more) more.hidden = rows.length <= state.postShown;
  }

  function resetPostForm() {
    state.editingPostId = null;
    state.lastAI = null;
    $("postModalTitle").textContent = "새 글·일정";
    $("pmTitle").value = "";
    $("pmStatus").value = "idea";
    $("pmScheduled").value = "";
    $("pmPublished").value = "";
    $("pmRegion").value = "";
    $("pmCategory").value = "";
    $("pmComments").value = "0";
    $("pmReply").value = "수집중";
    $("pmBaseline").value = "";
    $("pmHashtags").value = "";
    $("pmContent").value = "";
    $("pmNotes").value = "";
    $("pmAiComment").value = "";
    $("pmAiCommentWrap").hidden = true;
    $("pmAiOut").hidden = true;
    $("pmAiOut").textContent = "";
    $("pmAiActions").hidden = true;
  }

  function openPostEditor(id) {
    var p = null;
    for (var i = 0; i < state.posts.length; i++) {
      if (state.posts[i].id === id) { p = state.posts[i]; break; }
    }
    resetPostForm();
    if (p) {
      state.editingPostId = p.id;
      $("postModalTitle").textContent = "글 수정";
      $("pmTitle").value = p.title || "";
      $("pmStatus").value = p.status || "idea";
      $("pmScheduled").value = p.scheduled_date ? String(p.scheduled_date).slice(0, 10) : "";
      $("pmPublished").value = toLocalInput(p.published_at);
      $("pmRegion").value = p.region || "";
      $("pmCategory").value = p.category || "";
      $("pmComments").value = String(num(p.comment_count));
      $("pmReply").value = p.reply_status || "수집중";
      $("pmBaseline").value = p.reply_baseline === null || p.reply_baseline === undefined ? "" : String(p.reply_baseline);
      $("pmHashtags").value = (p.hashtags || []).join(", ");
      $("pmContent").value = p.content_md || "";
      $("pmNotes").value = p.notes || "";
    }
    openModal("postModal");
    setTimeout(function () { $("pmTitle").focus(); }, 30);
  }

  function settingsSuggestion() {
    /* 새 글 기본값: 예약일을 비워 두면 글감으로 저장된다. */
    return todayISO();
  }

  function collectPost() {
    var title = $("pmTitle").value.trim();
    if (!title) { toast("제목을 입력해 주세요."); $("pmTitle").focus(); return null; }

    var tagsRaw = $("pmHashtags").value || "";
    var tags = tagsRaw.replace(/\uFEFF/g, "").split(/[,\n#]+/).map(function (t) {
      return t.trim().replace(/\s+/g, "");
    }).filter(function (t) { return !!t; });

    var baselineRaw = $("pmBaseline").value.trim();

    return {
      title: title,
      status: $("pmStatus").value,
      scheduled_date: $("pmScheduled").value || null,
      published_at: fromLocalInput($("pmPublished").value),
      region: $("pmRegion").value.trim() || null,
      category: $("pmCategory").value.trim() || null,
      comment_count: num($("pmComments").value),
      reply_status: $("pmReply").value,
      reply_baseline: baselineRaw === "" ? null : num(baselineRaw),
      hashtags: tags,
      content_md: $("pmContent").value,
      notes: $("pmNotes").value.trim() || null,
      user_id: state.session.user.id
    };
  }

  function savePost() {
    var payload = collectPost();
    if (!payload) return;

    /* 발행 상태인데 발행일이 없으면 지금 시각으로 채운다. */
    if (payload.status === "published" && !payload.published_at) {
      payload.published_at = new Date().toISOString();
    }
    if (payload.status === "published" && payload.scheduled_date) {
      /* keep both: 예약일은 계획일, 발행일은 실제 발행일 */
    }

    var op;
    if (state.editingPostId) {
      op = state.sb.from("blog_posts").update(payload).eq("id", state.editingPostId);
    } else {
      op = state.sb.from("blog_posts").insert(payload);
    }
    setBusy($("pmSave"), true, "저장 중…");
    op.then(function (res) {
      if (res.error) throw res.error;
      closeModal("postModal");
      toast(state.editingPostId ? "수정했습니다." : "등록했습니다.");
      return loadLiveData();
    }).catch(function (e) {
      toast("저장 실패: " + msgOf(e));
    }).then(function () {
      setBusy($("pmSave"), false);
    });
  }

  function deletePost(p) {
    if (!window.confirm("'" + (p.title || "(제목 없음)") + "' 글을 삭제할까요? (되돌릴 수 없습니다)")) return;
    state.sb.from("blog_posts").delete().eq("id", p.id)
      .then(function (res) {
        if (res.error) throw res.error;
        toast("삭제했습니다.");
        return loadLiveData();
      })
      .catch(function (e) { toast("삭제 실패: " + msgOf(e)); });
  }

  function setBusy(btn, busy, label) {
    if (!btn) return;
    if (busy) {
      btn.disabled = true;
      btn.dataset.label = btn.textContent;
      btn.textContent = label || "처리 중…";
    } else {
      btn.disabled = false;
      if (btn.dataset.label) {
        btn.textContent = btn.dataset.label;
        delete btn.dataset.label;
      }
    }
  }

  /* ═══════════════════════ AI 도우미 ═══════════════════════ */
  function buildAIInput(task) {
    var base = {
      title: $("pmTitle").value.trim(),
      content: $("pmContent").value,
      region: $("pmRegion").value.trim(),
      category: $("pmCategory").value.trim(),
      keywords: $("pmHashtags").value
    };
    if (task === "comment_reply") {
      base.comment = $("pmAiComment").value.trim();
      base.post_title = base.title;
    }
    return base;
  }

  function runAI(task, btn) {
    var input = buildAIInput(task);
    if (task === "comment_reply" && !input.comment) {
      $("pmAiCommentWrap").hidden = false;
      toast("답글 달 댓글 내용을 먼저 붙여넣어 주세요.");
      $("pmAiComment").focus();
      return;
    }
    if (task === "draft_polish" && !input.content) {
      toast("본문을 먼저 작성해 주세요.");
      $("pmContent").focus();
      return;
    }
    if (task === "seo_titles" && !input.title && !input.content) {
      toast("제목이나 본문을 먼저 입력해 주세요.");
      return;
    }
    if (!state.sb) { toast("로그인 후 사용할 수 있습니다."); return; }

    var allBtns = document.querySelectorAll("[data-ai]");
    for (var i = 0; i < allBtns.length; i++) allBtns[i].disabled = true;
    if (btn) btn.textContent = "생성 중…";

    state.sb.functions
      .invoke("ai-blog-helper", {
        body: { task_type: task, post_id: state.editingPostId || null, input: input }
      })
      .then(function (res) {
        if (res.error) throw res.error;
        var d = res.data || {};
        if (d.ok !== true) throw new Error((d.error && d.error.message) || "AI 호출에 실패했습니다.");
        state.lastAI = { task: task, output: String(d.output || "") };
        $("pmAiOut").hidden = false;
        $("pmAiOut").textContent = state.lastAI.output;
        $("pmAiActions").hidden = false;
        $("pmAiApply").textContent =
          task === "seo_titles" ? "첫 번째 제목 적용" :
          task === "draft_polish" ? "본문에 적용" :
          task === "hashtags" ? "해시태그에 적용" : "복사";
      })
      .catch(function (e) {
        var m = msgOf(e);
        if (/Failed to send|404|not found/i.test(m)) {
          m = "AI 도우미(Edge Function)가 아직 배포되지 않았습니다. supabase functions deploy ai-blog-helper 후 다시 시도해 주세요.";
        }
        $("pmAiOut").hidden = false;
        $("pmAiOut").textContent = "⚠️ " + m;
        $("pmAiActions").hidden = true;
      })
      .then(function () {
        for (var j = 0; j < allBtns.length; j++) allBtns[j].disabled = false;
        if (btn) btn.textContent = { seo_titles: "제목 추천", draft_polish: "본문 다듬기", hashtags: "해시태그", comment_reply: "댓글 답글" }[task];
      });
  }

  function applyAI() {
    if (!state.lastAI) return;
    var t = state.lastAI.task;
    var out = state.lastAI.output;

    if (t === "seo_titles") {
      var first = out.split(/\n/).map(function (s) { return s.replace(/^\s*\d+[.)]\s*/, "").trim(); })
        .filter(function (s) { return !!s; })[0] || "";
      if (first) $("pmTitle").value = first;
      toast("첫 번째 제목을 적용했습니다.");
      return;
    }
    if (t === "draft_polish") {
      if (window.confirm("현재 본문을 AI 다듬기 결과로 바꿀까요? (되돌릴 수 없습니다)")) {
        $("pmContent").value = out;
        toast("본문에 적용했습니다.");
      }
      return;
    }
    if (t === "hashtags") {
      var tags = out.split(/\s+/).map(function (s) { return s.replace(/^#/, "").trim(); })
        .filter(function (s) { return !!s; });
      if (tags.length) {
        $("pmHashtags").value = tags.join(", ");
        toast(tags.length + "개 해시태그를 적용했습니다.");
      }
      return;
    }
    copyText(out);
  }

  function copyText(text) {
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(text).then(function () { toast("복사했습니다."); })
        .catch(function () { toast("복사가 막혀 있습니다. 결과를 직접 선택해 주세요."); });
    } else {
      toast("복사가 막혀 있습니다. 결과를 직접 선택해 주세요.");
    }
  }

  /* ═══════════════════════ 방문자 입력 ═══════════════════════ */
  function renderVisitorsAdmin() {
    var box = $("visitorList");
    if (!box) return;
    box.innerHTML = "";

    var rows = state.visitors.slice().sort(function (a, b) {
      return String(b.stat_date).localeCompare(String(a.stat_date));
    }).slice(0, 14);

    if (!rows.length) {
      box.appendChild(emptyRow("방문자 기록이 없습니다. 위에서 날짜와 수치를 입력해 저장하세요."));
      return;
    }

    rows.forEach(function (v) {
      var row = el("div", "adm-row");
      var main = el("div", "adm-main");
      main.appendChild(el("div", "adm-title", String(v.stat_date).slice(0, 10) + " · " + num(v.count).toLocaleString() + "명"));
      var sub = el("div", "adm-sub");
      if (v.note) sub.appendChild(el("span", null, v.note));
      if (!sub.children.length) sub.appendChild(el("span", null, "수정 " + atLabel(v.updated_at)));
      main.appendChild(sub);
      row.appendChild(main);

      var acts = el("div", "adm-actions");
      var edit = el("button", "btn sm", "수정");
      edit.type = "button";
      edit.addEventListener("click", function () {
        $("visitorDate").value = String(v.stat_date).slice(0, 10);
        $("visitorCount").value = String(num(v.count));
        $("visitorCount").focus();
      });
      acts.appendChild(edit);

      var del = el("button", "btn sm danger", "삭제");
      del.type = "button";
      del.addEventListener("click", function () {
        if (!window.confirm(String(v.stat_date).slice(0, 10) + " 방문자 기록을 삭제할까요?")) return;
        state.sb.from("visitor_stats").delete().eq("stat_date", v.stat_date).then(function (res) {
          if (res.error) throw res.error;
          toast("삭제했습니다.");
          return loadLiveData();
        }).catch(function (e) { toast("삭제 실패: " + msgOf(e)); });
      });
      acts.appendChild(del);
      row.appendChild(acts);
      box.appendChild(row);
    });
  }

  function saveVisitor() {
    var d = $("visitorDate").value;
    var c = $("visitorCount").value;
    if (!d) { toast("날짜를 선택해 주세요."); return; }
    if (c === "" || isNaN(Number(c))) { toast("방문자수를 입력해 주세요."); return; }

    var row = { user_id: state.session.user.id, stat_date: d, count: Number(c) };
    setBusy($("visitorSave"), true, "저장 중…");
    state.sb.from("visitor_stats").upsert(row, { onConflict: "user_id,stat_date" }).then(function (res) {
      if (res.error) throw res.error;
      toast(d + " · " + Number(c).toLocaleString() + "명 저장");
      $("visitorCount").value = "";
      return loadLiveData();
    }).catch(function (e) {
      toast("저장 실패: " + msgOf(e));
    }).then(function () {
      setBusy($("visitorSave"), false);
    });
  }

  /* ═══════════════════════ 백업 · 복원 ═══════════════════════ */
  function stamp() {
    var d = new Date();
    return d.getFullYear() + pad2(d.getMonth() + 1) + pad2(d.getDate()) + "-" + pad2(d.getHours()) + pad2(d.getMinutes());
  }

  function download(text, filename) {
    var blob = new Blob([text], { type: "application/json;charset=utf-8" });
    var url = URL.createObjectURL(blob);
    var a = document.createElement("a");
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    setTimeout(function () {
      document.body.removeChild(a);
      URL.revokeObjectURL(url);
    }, 0);
  }

  function refreshBackupInfo() {
    var box = $("backupInfo");
    if (!box) return;
    box.textContent = "현재 DB · 글 " + state.posts.length + " · 방문자 " + state.visitors.length + "건";
  }

  function exportBackup() {
    if (!state.admin) return;
    var tables = {};
    var btn = $("exportBtn");
    setBusy(btn, true, "내보내는 중…");

    /* 테이블마다 정렬 키가 다르다(visitor_stats 는 id 가 없고 stat_date 가 PK). */
    var ORDER = {
      blog_posts: [["id", true]],
      ai_generations: [["id", true]],
      visitor_stats: [["stat_date", true]]
    };

    var chain = Promise.resolve();
    TABLE_KEYS.forEach(function (t) {
      chain = chain.then(function () {
        if (t === "dashboard_settings") {
          return state.sb.from("dashboard_settings").select("*").then(function (res) {
            if (res.error) throw res.error;
            tables[t] = res.data || [];
          });
        }
        return selectAll(t, ORDER[t] || [["id", true]]).then(function (rows) { tables[t] = rows; });
      });
    });

    chain.then(function () {
      var payload = {
        app: "hyang-dashboard",
        version: 1,
        exported_at: new Date().toISOString(),
        user_id: state.session.user.id,
        tables: tables
      };
      var name = "hyang-backup-" + stamp() + ".json";
      download(JSON.stringify(payload, null, 2), name);
      $("backupInfo").textContent = "내보냈습니다 · " + name + " · " + Object.keys(tables).map(function (k) {
        return k + " " + tables[k].length;
      }).join(" / ");
      toast("백업 파일을 내려받았습니다.");
    }).catch(function (e) {
      toast("내보내기 실패: " + msgOf(e));
    }).then(function () {
      setBusy(btn, false);
    });
  }

  function upsertTable(table, rows, onConflict) {
    var uid = state.session.user.id;
    var clean = rows.map(function (r) {
      var c = {};
      for (var k in r) {
        if (Object.prototype.hasOwnProperty.call(r, k)) c[k] = r[k];
      }
      c.user_id = uid;
      return c;
    });

    var CHUNK = 200;
    var chain = Promise.resolve();
    for (var i = 0; i < clean.length; i += CHUNK) {
      (function (chunk) {
        chain = chain.then(function () {
          return state.sb.from(table).upsert(chunk, { onConflict: onConflict }).then(function (res) {
            if (res.error) throw res.error;
          });
        });
      })(clean.slice(i, i + CHUNK));
    }
    return chain;
  }

  function importBackup(file) {
    if (!file) return;
    var reader = new FileReader();
    reader.onload = function () {
      var data;
      try { data = JSON.parse(String(reader.result)); } catch (e) { toast("JSON 파일이 아닙니다."); return; }
      if (!data || !data.tables) { toast("백업 파일 형식이 아닙니다. (tables 없음)"); return; }

      var lines = [];
      TABLE_KEYS.forEach(function (t) {
        var rows = data.tables[t];
        if (Array.isArray(rows) && rows.length) lines.push("· " + t + " " + rows.length + "건");
      });
      if (!lines.length) { toast("복원할 데이터가 없습니다."); return; }

      var msg = "아래 데이터를 현재 계정으로 복원합니다.\n같은 id/날짜 행은 덮어씁니다(upsert).\n\n" +
        lines.join("\n") + "\n\nexported_at: " + (data.exported_at || "-") + "\n\n계속할까요?";
      if (!window.confirm(msg)) return;

      var chain = Promise.resolve();
      TABLE_KEYS.forEach(function (t) {
        var rows = data.tables[t];
        if (!Array.isArray(rows) || !rows.length) return;
        var onConflict = t === "visitor_stats" ? "user_id,stat_date" : (t === "dashboard_settings" ? "user_id" : "id");
        chain = chain.then(function () { return upsertTable(t, rows, onConflict); });
      });

      $("backupInfo").textContent = "복원 중…";
      chain.then(function () {
        toast("복원했습니다.");
        return loadLiveData();
      }).then(function () {
        $("backupInfo").textContent = "복원 완료 · " + lines.join(" / ");
      }).catch(function (e) {
        toast("복원 실패: " + msgOf(e));
        $("backupInfo").textContent = "복원 실패: " + msgOf(e);
      });
    };
    reader.readAsText(file, "utf-8");
  }

  /* ═══════════════════════ 이벤트 배선 ═══════════════════════ */
  function wire() {
    /* 탭 */
    var tabbar = $("tabbar");
    if (tabbar) {
      tabbar.addEventListener("click", function (e) {
        var btn = e.target.closest ? e.target.closest("button[data-view]") : null;
        if (btn) showView(btn.getAttribute("data-view"));
      });
    }
    ["backToDashTop", "backToDashBottom"].forEach(function (id) {
      var b = $(id);
      if (b) {
        b.addEventListener("click", function () {
          showView("dashboard");
          window.scrollTo({ top: 0, behavior: "smooth" });
        });
      }
    });

    /* 모달 닫기 */
    document.addEventListener("click", function (e) {
      var closer = e.target.closest ? e.target.closest("[data-close]") : null;
      if (closer) { closeModal(closer.getAttribute("data-close")); return; }
      if (e.target.classList && e.target.classList.contains("modal")) {
        closeModal(e.target.id);
      }
    });

    document.addEventListener("keydown", function (e) {
      if (e.key === "Escape") {
        var open = document.querySelector(".modal:not([hidden])");
        if (open) closeModal(open.id);
      }
    });

    /* 일정 달력/주간 전환 */
    var schedTabs = $("schedTabs");
    if (schedTabs) {
      schedTabs.querySelectorAll("[data-sched-view]").forEach(function (btn) {
        btn.addEventListener("click", function () {
          state.schedView = btn.getAttribute("data-sched-view") || "calendar";
          schedTabs.querySelectorAll("[data-sched-view]").forEach(function (b) {
            b.classList.toggle("is-active", b === btn);
          });
          if (state.admin) renderAllAdmin();
          else if (state.staticData) renderDashboard(state.staticData);
        });
      });
    }

    /* 로그인 */
    var loginBtn = $("loginBtn");
    if (loginBtn) {
      loginBtn.addEventListener("click", function () {
        $("loginError").hidden = true;
        if (!state.configured || !state.sb) {
          $("loginForm").hidden = true;
          $("loginSetup").hidden = false;
        } else {
          $("loginForm").hidden = false;
          $("loginSetup").hidden = true;
        }
        openModal("loginModal");
      });
    }

    var logoutBtn = $("logoutBtn");
    if (logoutBtn) {
      logoutBtn.addEventListener("click", function () {
        if (!window.confirm("관리 모드에서 로그아웃할까요?")) return;
        if (!state.sb) { leaveAdmin(); return; }
        state.sb.auth.signOut().then(function () { leaveAdmin(); });
      });
    }

    var loginForm = $("loginForm");
    if (loginForm) {
      loginForm.addEventListener("submit", function (e) {
        e.preventDefault();
        var email = $("loginEmail").value.trim();
        var pw = $("loginPw").value;
        if (!email || !pw) return;
        if (!state.sb) {
          $("loginError").hidden = false;
          $("loginError").textContent = "Supabase 연결이 준비되지 않았습니다.";
          return;
        }
        setBusy($("loginSubmit"), true, "로그인 중…");
        state.sb.auth.signInWithPassword({ email: email, password: pw }).then(function (res) {
          if (res.error) throw res.error;
          $("loginPw").value = "";
          closeModal("loginModal");
          toast("로그인했습니다.");
          return enterAdmin(res.data.session || res.data.user);
        }).catch(function (err) {
          $("loginError").hidden = false;
          $("loginError").textContent = authMessage(err);
        }).then(function () {
          setBusy($("loginSubmit"), false);
        });
      });
    }

    /* 발행 계획 배정 */
    var assignAdd = $("assignAdd");
    if (assignAdd) assignAdd.addEventListener("click", createAndAssign);
    var assignTitle = $("assignNewTitle");
    if (assignTitle) {
      assignTitle.addEventListener("keydown", function (e) {
        if (e.key === "Enter") { e.preventDefault(); createAndAssign(); }
      });
    }

    /* 글·일정 */
    var newPost = $("newPostBtn");
    if (newPost) newPost.addEventListener("click", function () { resetPostForm(); openModal("postModal"); });

    var postMore = $("postMore");
    if (postMore) postMore.addEventListener("click", function () {
      state.postShown += PAGE_SIZE;
      renderPostsAdmin();
    });

    var pmSave = $("pmSave");
    if (pmSave) pmSave.addEventListener("click", savePost);

    var pmStatus = $("pmStatus");
    if (pmStatus) {
      pmStatus.addEventListener("change", function () {
        if (pmStatus.value === "published" && !$("pmPublished").value) {
          $("pmPublished").value = toLocalInput(new Date().toISOString());
        }
        if ((pmStatus.value === "scheduled" || pmStatus.value === "published") && !$("pmScheduled").value) {
          $("pmScheduled").value = settingsSuggestion();
        }
      });
    }

    /* AI */
    document.addEventListener("click", function (e) {
      var aiBtn = e.target.closest ? e.target.closest("[data-ai]") : null;
      if (!aiBtn) return;
      var task = aiBtn.getAttribute("data-ai");
      if (task === "comment_reply") $("pmAiCommentWrap").hidden = false;
      runAI(task, aiBtn);
    });

    var aiApply = $("pmAiApply");
    if (aiApply) aiApply.addEventListener("click", applyAI);
    var aiCopy = $("pmAiCopy");
    if (aiCopy) aiCopy.addEventListener("click", function () {
      if (state.lastAI) copyText(state.lastAI.output);
    });

    /* 방문자 */
    var vDate = $("visitorDate");
    if (vDate) vDate.value = todayISO();
    var vSave = $("visitorSave");
    if (vSave) vSave.addEventListener("click", saveVisitor);
    var vReset = $("visitorReset");
    if (vReset) vReset.addEventListener("click", function () {
      $("visitorDate").value = todayISO();
      $("visitorCount").value = "";
      $("visitorCount").focus();
    });

    /* 백업 */
    var exp = $("exportBtn");
    if (exp) exp.addEventListener("click", exportBackup);
    var imp = $("importFile");
    if (imp) imp.addEventListener("change", function (e) {
      var f = e.target.files && e.target.files[0];
      importBackup(f);
      e.target.value = "";
    });
  }

  /* ═══════════════════════ 섹션 접기/펼치기 ═══════════════════════ */
  var COLLAPSE_KEY = "hyang_collapsed_sections_v1";

  function loadCollapsedMap() {
    try {
      var raw = localStorage.getItem(COLLAPSE_KEY);
      var parsed = raw ? JSON.parse(raw) : {};
      return parsed && typeof parsed === "object" ? parsed : {};
    } catch (_) {
      return {};
    }
  }

  function saveCollapsedMap(map) {
    try {
      localStorage.setItem(COLLAPSE_KEY, JSON.stringify(map));
    } catch (_) {}
  }

  function applySectionCollapse(sec, collapsed) {
    sec.classList.toggle("is-collapsed", !!collapsed);
    var btn = sec.querySelector(".sec-toggle");
    if (btn) {
      btn.setAttribute("aria-expanded", collapsed ? "false" : "true");
      btn.textContent = collapsed ? "펼치기" : "접기";
    }
    if (!collapsed && sec.getAttribute("data-collapse") === "visitors" && chartInst && typeof chartInst.resize === "function") {
      setTimeout(function () { try { chartInst.resize(); } catch (_) {} }, 30);
    }
  }

  function setupSectionCollapse() {
    var map = loadCollapsedMap();
    var secs = document.querySelectorAll("section[data-collapse]");
    secs.forEach(function (sec) {
      var id = sec.getAttribute("data-collapse");
      if (!id) return;
      if (map[id]) applySectionCollapse(sec, true);
      var btn = sec.querySelector(".sec-toggle");
      if (!btn) return;
      btn.addEventListener("click", function () {
        var next = !sec.classList.contains("is-collapsed");
        applySectionCollapse(sec, next);
        var cur = loadCollapsedMap();
        if (next) cur[id] = true;
        else delete cur[id];
        saveCollapsedMap(cur);
      });
    });
  }

  /* ═══════════════════════ 시작 ═══════════════════════ */
  function boot() {
    wire();
    setupSectionCollapse();
    detectConfig();
    loadStatic();
    if (state.configured) initSupabase();
    else {
      var btn = $("loginBtn");
      if (btn) btn.title = "config.js 에 Supabase URL / Anon Key 를 먼저 넣어 주세요";
    }
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", boot);
  } else {
    boot();
  }
})();
