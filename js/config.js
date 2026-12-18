/* PLUS_ALPHA 공개 설정
 * publishable 키는 브라우저에 공개되도록 만들어진 키다. (Supabase가 RLS로 데이터 접근을 막는다)
 * secret / service_role 키는 절대 여기에 넣지 않는다.
 */
window.PA_CONFIG = {
  supabaseUrl: "https://qhpggzeaqzktkpdxxdhd.supabase.co",
  supabaseKey: "sb_publishable_GZPvKGnyixmX5WaPndj0ZQ_GaI2OBcK",
  googleClientId: "295159649435-fvc9suicq7l79ebsa1q1uh4lgm5d92qh.apps.googleusercontent.com",   // 공개 값 (OAuth 클라이언트 ID)
  providers: { email: false, google: true, kakao: false },   // 이메일 가입·로그인은 끔(이메일 인증 없이 열어 두면 계정 미리 가로채기 위험). Supabase에서도 Email 공급자를 꺼야 실제로 막힌다.   // 구글·카카오는 각 콘솔 설정을 마친 뒤 true
  requireConsent: true,                          // 나이 확인·약관 동의 (false로 하면 끔)
  operatorEmail: "1u1i1o1p@naver.com"                              // 운영자 연락 이메일 (개인정보처리방침·보호자 동의용) — 받으면 채움
};
