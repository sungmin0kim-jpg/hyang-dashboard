// ============================================================================
// 향뜰리에 운영 대시보드 · 공개 설정
// ============================================================================
//
// 여기에는 브라우저에 공개되어도 안전한 값 두 개만 넣습니다.
//   · SUPABASE_URL      : Settings → API → Project URL   (https://xxxx.supabase.co)
//   · SUPABASE_ANON_KEY : Settings → API → anon public    (eyJhbGciOi... 로 시작)
//
// ⚠️ service_role(secret) 키, OpenAI API 키, 블로그 비밀번호, 이웃 아이디 같은 값은
//    절대 이 파일에 넣지 마세요. 이 저장소는 공개 저장소입니다.
//
// 두 값을 비워 두면 대시보드는 예전처럼 data.json 만 읽는 읽기 전용 화면으로 동작하고,
// 값을 채우면 헤더의 [관리 로그인] 버튼으로 본인 계정 로그인 후 관리 기능이 열립니다.
// (Supabase 프로젝트 준비는 supabase/schema.sql 상단 안내 참고)
// ============================================================================

window.HYANG_CONFIG = {
  SUPABASE_URL: "https://lhiuqbpocfsmlzeakbbp.supabase.co",
  SUPABASE_ANON_KEY: "sb_publishable_IDlSfDiBZa5vBM74Tauh_g_CsHzi4Vw"
};
