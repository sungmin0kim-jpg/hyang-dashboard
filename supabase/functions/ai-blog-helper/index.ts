// ============================================================================
// 향뜰리에 운영 대시보드 · AI 도우미 Edge Function
// ============================================================================
//
// 하는 일
//   1) 요청의 Authorization 헤더(Supabase JWT)를 검증해 "본인 계정"인지 확인
//   2) 서버 쪽 비밀키(OPENAI_API_KEY)로 AI 호출 — 키는 절대 브라우저로 나가지 않음
//   3) 결과를 ai_generations 테이블에 기록하고 JSON 으로 반환
//
// 배포
//   supabase functions deploy ai-blog-helper
//   supabase secrets set OPENAI_API_KEY=sk-...            (필수)
//   supabase secrets set OPENAI_MODEL=gpt-4o-mini         (선택, 기본값 gpt-4o-mini)
//   supabase secrets set ALLOWED_ORIGIN=https://<깃허브아이디>.github.io   (선택)
//
// 요청 본문
//   { "task_type": "seo_titles" | "draft_polish" | "hashtags" | "comment_reply",
//     "post_id": "<uuid, 선택>",
//     "input": { ... } }
//
// 응답
//   { "ok": true, "task_type": "...", "output": "...", "generation_id": "..." }
//   { "ok": false, "error": { "code": "...", "message": "..." } }
//
// SUPABASE_URL / SUPABASE_ANON_KEY 는 Edge Runtime 이 자동으로 넣어 주는 값입니다.
// service_role 키는 이 함수에서도 쓰지 않습니다(RLS 가 그대로 적용됨).
// ============================================================================

import { createClient } from "npm:@supabase/supabase-js@2";

const TASKS = ["seo_titles", "draft_polish", "hashtags", "comment_reply"] as const;
type TaskType = (typeof TASKS)[number];

const MAX_INPUT_CHARS = 6000;

const ALLOWED_ORIGIN = Deno.env.get("ALLOWED_ORIGIN") ?? "*";
const OPENAI_MODEL = Deno.env.get("OPENAI_MODEL") ?? "gpt-4o-mini";

const CORS_HEADERS: Record<string, string> = {
  "Access-Control-Allow-Origin": ALLOWED_ORIGIN,
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
  "Access-Control-Max-Age": "86400",
  "Vary": "Origin",
};

function json(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...CORS_HEADERS, "Content-Type": "application/json; charset=utf-8" },
  });
}

function fail(status: number, code: string, message: string): Response {
  return json(status, { ok: false, error: { code, message } });
}

function str(value: unknown, max = MAX_INPUT_CHARS): string {
  if (value === null || value === undefined) return "";
  return String(value).slice(0, max).trim();
}

/** 과제별 시스템 프롬프트와 사용자 프롬프트를 만든다. */
function buildPrompt(task: TaskType, input: Record<string, unknown>) {
  const title = str(input.title, 300);
  const content = str(input.content, MAX_INPUT_CHARS);
  const region = str(input.region, 60);
  const category = str(input.category, 60);
  const keywords = str(input.keywords, 300);
  const comment = str(input.comment, 1500);
  const postTitle = str(input.post_title, 300);

  const base =
    "너는 한국 네이버 블로그 '향뜰리에'의 편집 도우미다. " +
    "필자는 아이를 데리고 다니는 엄마 블로거이고, 맛집·호텔·여행 후기를 쓴다. " +
    "문체는 담백한 존댓말, 광고 문구보다 실제 방문 경험과 구체적 정보(가격·주차·동선·시간)를 앞세운다. " +
    "없는 사실을 지어내지 말고, 주어진 내용에 없는 정보는 쓰지 않는다.";

  switch (task) {
    case "seo_titles":
      return {
        system: base + " 검색 유입을 노리는 제목만 만든다.",
        user:
          "아래 글의 네이버 검색 노출용 제목 후보 5개를 만들어라.\n" +
          "조건: 각 30~45자, 핵심 장소·지역·연도·구체 정보(가격/주차/메뉴/동선 등)를 앞부분에 배치, " +
          "낚시성 표현·과장 금지, 서로 다른 검색 의도를 커버.\n" +
          "출력은 번호 목록 5줄만, 다른 설명 없이.\n\n" +
          `[지역] ${region || "미상"}\n[분류] ${category || "미상"}\n` +
          `[현재 제목] ${title || "(없음)"}\n[키워드] ${keywords || "(없음)"}\n` +
          `[본문 발췌]\n${content || "(없음)"}`,
        maxTokens: 700,
      };

    case "draft_polish":
      return {
        system: base + " 원문의 사실과 구성을 유지한 채 문장만 다듬는다.",
        user:
          "아래 초안을 다듬어라.\n" +
          "규칙: 사실·수치·고유명사는 바꾸지 말 것, 문단 구조 유지, 중복 표현과 군더더기 제거, " +
          "접속사 남발 줄이기, 소제목(##)은 그대로 둘 것, 분량은 원문의 90~110%.\n" +
          "다듬은 본문만 출력하고 설명은 붙이지 마라.\n\n" +
          `[제목] ${title || "(없음)"}\n[본문]\n${content || "(없음)"}`,
        maxTokens: 3000,
      };

    case "hashtags":
      return {
        system: base + " 네이버 블로그 해시태그를 고른다.",
        user:
          "아래 글에 붙일 해시태그 20개를 골라라.\n" +
          "조건: 공백 없이 한 단어, 지역명·장소명·메뉴/상품명·상황 키워드(아기랑, 주차, 가격 등)를 섞고, " +
          "서로 중복되지 않게, 실제 검색될 만한 것 위주로.\n" +
          "출력은 '#'으로 시작하는 태그를 한 줄에 공백으로 구분해 한 줄만.\n\n" +
          `[제목] ${title || "(없음)"}\n[지역] ${region || "미상"}\n[본문 발췌]\n${content || "(없음)"}`,
        maxTokens: 400,
      };

    case "comment_reply":
      return {
        system: base + " 이웃이 남긴 댓글에 다는 답글을 쓴다.",
        user:
          "아래 댓글에 달 답글 초안 3개를 만들어라.\n" +
          "조건: 2~3문장, 반말 아닌 정중한 말투, 댓글 내용을 실제로 받아 주는 첫 문장, " +
          "광고·과장·이모지 남발 금지, 서로 다른 결(짧게/친근하게/정보 추가)로 3개.\n" +
          "출력은 번호 목록 3줄만.\n\n" +
          `[글 제목] ${postTitle || "(없음)"}\n[받은 댓글]\n${comment || "(없음)"}`,
        maxTokens: 600,
      };
  }
}

Deno.serve(async (req: Request): Promise<Response> => {
  if (req.method === "OPTIONS") {
    return new Response("ok", { status: 204, headers: CORS_HEADERS });
  }
  if (req.method !== "POST") {
    return fail(405, "method_not_allowed", "POST 요청만 받습니다.");
  }

  // ── 1) JWT 검증 ────────────────────────────────────────────────────────────
  const authHeader = req.headers.get("Authorization") ?? "";
  if (!authHeader.toLowerCase().startsWith("bearer ")) {
    return fail(401, "unauthorized", "로그인이 필요합니다.");
  }

  const supabaseUrl = Deno.env.get("SUPABASE_URL") ?? "";
  const anonKey = Deno.env.get("SUPABASE_ANON_KEY") ?? "";
  if (!supabaseUrl || !anonKey) {
    return fail(500, "server_misconfigured", "Supabase 환경 변수가 없습니다.");
  }

  // 사용자의 JWT 를 그대로 실은 클라이언트 → RLS 가 본인 데이터로 제한한다.
  const supabase = createClient(supabaseUrl, anonKey, {
    global: { headers: { Authorization: authHeader } },
    auth: { persistSession: false, autoRefreshToken: false },
  });

  const { data: userData, error: userError } = await supabase.auth.getUser();
  if (userError || !userData?.user) {
    return fail(401, "unauthorized", "로그인 정보가 유효하지 않습니다.");
  }
  const userId = userData.user.id;

  // ── 2) 요청 해석 ───────────────────────────────────────────────────────────
  let body: Record<string, unknown>;
  try {
    body = await req.json();
  } catch {
    return fail(400, "bad_json", "요청 본문이 JSON 이 아닙니다.");
  }

  const taskType = String(body.task_type ?? "") as TaskType;
  if (!TASKS.includes(taskType)) {
    return fail(400, "bad_task", "지원하지 않는 task_type 입니다.");
  }

  const rawInput = body.input;
  if (!rawInput || typeof rawInput !== "object" || Array.isArray(rawInput)) {
    return fail(400, "bad_input", "input 객체가 필요합니다.");
  }
  const input = rawInput as Record<string, unknown>;

  // post_id 는 본인 글일 때만 연결한다(RLS 로 확인).
  let postId: string | null = null;
  if (typeof body.post_id === "string" && body.post_id) {
    const { data: post } = await supabase
      .from("blog_posts")
      .select("id")
      .eq("id", body.post_id)
      .maybeSingle();
    postId = post?.id ?? null;
  }

  // ── 3) AI 호출 ─────────────────────────────────────────────────────────────
  const apiKey = Deno.env.get("OPENAI_API_KEY");
  if (!apiKey) {
    return fail(500, "ai_not_configured", "서버에 OPENAI_API_KEY 가 설정되지 않았습니다.");
  }

  const { system, user, maxTokens } = buildPrompt(taskType, input);

  let output = "";
  try {
    const res = await fetch("https://api.openai.com/v1/chat/completions", {
      method: "POST",
      headers: {
        "Authorization": `Bearer ${apiKey}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        model: OPENAI_MODEL,
        temperature: taskType === "draft_polish" ? 0.4 : 0.7,
        max_tokens: maxTokens,
        messages: [
          { role: "system", content: system },
          { role: "user", content: user },
        ],
      }),
    });

    if (!res.ok) {
      const detail = await res.text();
      console.error("openai_error", res.status, detail.slice(0, 500));
      return fail(502, "ai_upstream_error", `AI 호출에 실패했습니다 (${res.status}).`);
    }

    const payload = await res.json();
    output = String(payload?.choices?.[0]?.message?.content ?? "").trim();
  } catch (err) {
    console.error("openai_fetch_failed", err);
    return fail(502, "ai_upstream_error", "AI 서버에 연결하지 못했습니다.");
  }

  if (!output) {
    return fail(502, "ai_empty", "AI 응답이 비어 있습니다. 다시 시도해 주세요.");
  }

  // ── 4) 이력 기록 (실패해도 결과는 돌려준다) ────────────────────────────────
  let generationId: string | null = null;
  const { data: inserted, error: insertError } = await supabase
    .from("ai_generations")
    .insert({
      user_id: userId,
      post_id: postId,
      task_type: taskType,
      prompt_input: input,
      output_text: output,
      model: OPENAI_MODEL,
    })
    .select("id")
    .maybeSingle();

  if (insertError) {
    console.error("ai_generations_insert_failed", insertError.message);
  } else {
    generationId = inserted?.id ?? null;
  }

  return json(200, {
    ok: true,
    task_type: taskType,
    output,
    generation_id: generationId,
  });
});
