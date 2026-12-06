// 사이트 전체 접근 제한(엣지 미들웨어)
//  - 로그인(유효한 __sess 쿠키) 없으면 /api/auth/login 으로 보냄 → 구글 로그인 → @aqara.kr만 통과
//  - GOOGLE_CLIENT_ID / SESSION_SECRET 환경변수가 없으면 '개방'(설정 완료 전 사이트가 잠기지 않도록)
//  - 정적 파일·데이터(json)까지 모두 이 미들웨어를 거치므로 함께 보호됨
export const config = {
  // /api/auth/* (로그인 처리) 와 내부 리소스는 제외하고 나머지 전부 보호
  // 파비콘 파일은 로그인 화면에서도 떠야 하므로 제외 대상에 포함
  // media.html / media.json = 미디어 라이브러리 외부 공유 페이지(로그인 없이 열람 가능).
  //   담긴 것은 배포용 브랜드 자산 목록(제목 + 구글드라이브 링크)뿐이며,
  //   실제 파일 접근 권한은 드라이브 공유 설정이 따로 통제한다.
  // campaign-l100.html = L100 캠페인 효과 분석 외부 공유(보고용) 페이지.
  //   index.html의 캠페인 리포트를 정적으로 굳힌 사본이라 이 파일 하나만 열리고,
  //   다른 데이터(json)는 계속 로그인 뒤에 있다. 단, 매출·이익률 등 내부 수치를 담고 있으므로
  //   페이지 자체에 noindex와 대외비 경고를 넣어두었다. 갱신: tools/build-campaign-share.sh
  // hakdong.html / hakdong.json = 학동 스마트 인테리어 MAP(일반 소비자용 공개 지도 + 웰컴 쿠폰). 쇼룸 QR로 배포되므로 공개.
  //   팀 수정분·쿠폰 로그는 Firebase(hakdong/*)에 있고 개인정보는 담지 않는다.
  //   aqaralife-logo*.png·hakdong-*.png = 학동 지도에 쓰는 로고·예약 QR. 빠지면 비로그인·hakdongmap.kr에서 이미지가 깨진다.
  // semops.html + sfx/ = 세미나 당일 운영 콘솔(큐시트·음향 보드·마이크·비상 대응, 2026-11-18). 현장 스태프가 링크로 봄. 개인정보 없음(스태프 이름·대본만). sfx/는 자체 제작 효과음.
  // bogo.html (/b/<12자 키>) = 📑 보고 외부 공유(보기 전용, 2026-12-07). 키가 Firebase bogo/share에 있을 때만 그 범위를 보여주고, 끄면 바로 막힌다.
  // semcopy.html = 세미나 경품 교환권 QR → 상품 링크·쿠폰 코드 복사 페이지(공개, 문구는 Firebase semcopy/config, 개인정보 없음).
// rsvp.html / api/rsvp / r/<토큰> = 세미나 참석 확인(RSVP) 개인별 링크. 손님은 로그인 없이 자기 토큰의 그룹 1건만 읽고 쓴다.
  //   개인정보는 Firebase customerDb/rsvp(익명 차단)에 있고 api/rsvp가 서버 비밀키로만 접근한다. 관리 화면 rsvp-admin.html은 로그인 뒤.
  matcher: ['/((?!api/auth|_next|favicon|apple-touch-icon|robots.txt|sitemap.xml|media.html|media.json|campaign-l100.html|hakdong.html|hakdong.json|aqaralife-logo|hakdong-|rsvp.html|semcopy.html|bogo.html|semops.html|sfx/|favicon-seminar).*)'],
};

function fromB64url(s){ s=s.replace(/-/g,'+').replace(/_/g,'/'); while(s.length%4) s+='='; return atob(s); }
function toB64url(bytes){ let s=''; for(let i=0;i<bytes.length;i++) s+=String.fromCharCode(bytes[i]); return btoa(s).replace(/=/g,'').replace(/\+/g,'-').replace(/\//g,'_'); }

async function verifySession(token, secret){
  if(!token || token.indexOf('.')<0) return null;
  const [p, sig] = token.split('.');
  try{
    const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(secret), {name:'HMAC', hash:'SHA-256'}, false, ['sign']);
    const mac = await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(p));
    if(toB64url(new Uint8Array(mac)) !== sig) return null;
    const payload = JSON.parse(fromB64url(p));
    if(payload.exp && Math.floor(Date.now()/1000) > payload.exp) return null;
    return payload;
  }catch(e){ return null; }
}

function getCookie(req, name){
  const h = req.headers.get('cookie') || '';
  for(const part of h.split(';')){ const i=part.indexOf('='); if(i>-1 && part.slice(0,i).trim()===name) return part.slice(i+1).trim(); }
  return '';
}

// 학동 지도 전용 도메인(hakdongmap.kr) — 이 주소로 들어오면 학동 지도만 보여준다.
//  - 첫 화면(/) → hakdong.html 을 주소 그대로 보여줌(?ref=qr 같은 쿼리도 유지)
//  - 대시보드 등 다른 페이지는 이 도메인에서 열리지 않게 첫 화면으로 돌려보냄
//  - 기존 주소(aqara-news-dashboard.vercel.app)는 아래 로그인 규칙 그대로
const HAKDONG_HOSTS = ['hakdongmap.kr', 'www.hakdongmap.kr'];

export default async function middleware(req){
  const url0 = new URL(req.url);
  if(HAKDONG_HOSTS.includes(url0.hostname)){
    // 세미나 RSVP 단축 링크(2026-10-30): hakdongmap.kr/r/<토큰> — 이벤터스 직함 칸 길이 제한 때문에 짧은 도메인을 같이 쓴다.
    // RSVP 화면이 쓰는 파일(rsvp.html·api/rsvp·로고·파비콘)만 통과, 나머지는 기존처럼 학동 지도로.
    const rm0 = url0.pathname.match(/^\/r\/([A-Za-z0-9_-]{12})\/?$/);
    if(rm0){
      const dest = new URL('/rsvp.html?t=' + rm0[1], url0.origin);
      return new Response(null, { headers: { 'x-middleware-rewrite': dest.toString() } });
    }
    // 공통 링크(2026-11-04): hakdongmap.kr/rsvp — "성함이 어떻게 되시나요?"부터 시작
    if(/^\/rsvp\/?$/i.test(url0.pathname)){
      return new Response(null, { headers: { 'x-middleware-rewrite': new URL('/rsvp.html', url0.origin).toString() } });
    }
    // 동행인 개인 링크(2026-11-04): hakdongmap.kr/c/<7자> — 동행인 본인 이름으로 열린다
    const cm0 = url0.pathname.match(/^\/c\/([A-Za-z0-9_-]{7})\/?$/);
    if(cm0){
      const dest = new URL('/rsvp.html?c=' + cm0[1], url0.origin);
      return new Response(null, { headers: { 'x-middleware-rewrite': dest.toString() } });
    }
    if(url0.pathname === '/api/rsvp'){
      const dest = new URL('/api/db' + url0.search, url0.origin);
      dest.searchParams.set('rsvp', '1');
      return new Response(null, { headers: { 'x-middleware-rewrite': dest.toString() } });
    }
    // 초단축: hakdongmap.kr/<토큰 앞 6자> (직함 칸에 20자로 들어가게)
    const sm0 = url0.pathname.match(/^\/([A-Za-z0-9_-]{6})\/?$/);
    if(sm0){
      const dest = new URL('/rsvp.html?s=' + sm0[1], url0.origin);
      return new Response(null, { headers: { 'x-middleware-rewrite': dest.toString() } });
    }
    if(['/rsvp.html', '/favicon-seminar.png', '/aqaralife-logo-black-v2.png'].includes(url0.pathname)) return;
    if(url0.pathname === '/'){
      const dest = new URL('/hakdong.html' + url0.search, url0.origin);
      return new Response(null, { headers: { 'x-middleware-rewrite': dest.toString() } });
    }
    return Response.redirect(new URL('/' + url0.search, url0.origin).toString(), 302);
  }
  // RSVP 짧은 링크: /r/<토큰> → rsvp.html?t=<토큰> (문자로 보내기 좋게, 로그인 없이)
  const rm = url0.pathname.match(/^\/r\/([A-Za-z0-9_-]{12})\/?$/);
  if(rm){
    const dest = new URL('/rsvp.html?t=' + rm[1], url0.origin);
    return new Response(null, { headers: { 'x-middleware-rewrite': dest.toString() } });
  }
  if(/^\/rsvp\/?$/i.test(url0.pathname)){
    return new Response(null, { headers: { 'x-middleware-rewrite': new URL('/rsvp.html', url0.origin).toString() } });
  }
  const cm = url0.pathname.match(/^\/c\/([A-Za-z0-9_-]{7})\/?$/);
  if(cm){
    const dest = new URL('/rsvp.html?c=' + cm[1], url0.origin);
    return new Response(null, { headers: { 'x-middleware-rewrite': dest.toString() } });
  }
  // RSVP API: /api/rsvp → /api/db?rsvp=1 (Vercel Hobby 함수 12개 제한이라 db.js가 대신 처리). 로그인 검사는 _rsvp.js가 op별로 직접 한다.
  if(url0.pathname === '/api/rsvp'){
    const dest = new URL('/api/db' + url0.search, url0.origin);
    dest.searchParams.set('rsvp', '1');
    return new Response(null, { headers: { 'x-middleware-rewrite': dest.toString() } });
  }
  // RSVP 보기 전용 공유 링크(2026-11-05): /rsvp-view?v=<키> → rsvp-admin.html(보기 모드). 화면 파일에는 데이터가 없고,
  //  명단은 api/rsvp가 키를 확인해야만 내준다(수정 op는 로그인 필요). 키는 관리 화면에서 바꾸거나 끌 수 있다.
  const vk = /^[A-Za-z0-9_-]{20}$/.test(url0.searchParams.get('v') || '');
  if(vk && url0.pathname === '/rsvp-admin.html') return;   // 리라이트 뒤 다시 들어와도 통과
  if(vk && url0.pathname === '/rsvp-view'){
    return new Response(null, { headers: { 'x-middleware-rewrite': new URL('/rsvp-admin.html' + url0.search, url0.origin).toString() } });
  }
  // 보고 외부 공유: /b/<키> → bogo.html?v=<키> (로그인 없이 보기 전용)
  const bm = url0.pathname.match(/^\/b\/([A-Za-z0-9]{12})\/?$/);
  if(bm){
    return new Response(null, { headers: { 'x-middleware-rewrite': new URL('/bogo.html?v=' + bm[1], url0.origin).toString() } });
  }
  const CID = process.env.GOOGLE_CLIENT_ID, SECRET = process.env.SESSION_SECRET;
  if(!CID || !SECRET) return;                 // 미설정 → 개방(설정 전 잠금 방지)
  const payload = await verifySession(getCookie(req,'__sess'), SECRET);
  if(payload && payload.email) return;        // 로그인 확인 → 통과
  const url = new URL(req.url);
  const login = new URL('/api/auth/login', url.origin);
  login.searchParams.set('next', url.pathname + url.search);
  return Response.redirect(login.toString(), 302);
}
