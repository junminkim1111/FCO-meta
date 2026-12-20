# 로그인 설정 (Supabase · 카카오 · 구글)

서버는 `SUPABASE_URL`과 `SUPABASE_ANON_KEY`가 있을 때만 로그인을 켭니다. 둘 다 없으면 예전처럼 누구나 쓰고, 질문 수는 IP별로 셉니다.

## 1. Supabase 프로젝트

1. https://supabase.com 에서 새 프로젝트를 만듭니다. 지역은 Northeast Asia (Seoul)를 고릅니다.
2. **SQL Editor**에서 아래 SQL을 한 번 실행합니다.

```sql
-- 권한은 admin(관리자: 질문 수 무제한, /admin 답변 기록) 하나. 나머지 기능은 로그인만 하면 쓴다
create table public.user_roles (
  user_id uuid not null references auth.users on delete cascade,
  role text not null check (role = 'admin'),
  primary key (user_id, role)
);
alter table public.user_roles enable row level security;
create policy "자기 권한만 읽기" on public.user_roles for select using (auth.uid() = user_id);
-- 쓰기 정책이 없으므로 회원은 권한을 스스로 줄 수 없습니다 (관리 화면·SQL에서만)

create table public.chat_sessions (
  user_id uuid not null default auth.uid() references auth.users on delete cascade,
  id text not null,
  data jsonb not null,
  updated_at timestamptz not null default now(),
  primary key (user_id, id)
);
alter table public.chat_sessions enable row level security;
create policy "자기 대화" on public.chat_sessions for all using (auth.uid() = user_id) with check (auth.uid() = user_id);

-- 새 프로젝트는 테이블 접근 권한을 자동으로 주지 않는다: 로그인한 회원(authenticated)에게만 준다 (행은 위 정책이 거른다)
grant select on public.user_roles to authenticated;
grant select, insert, update, delete on public.chat_sessions to authenticated;
```

`SUPABASE_URL`에는 `https://<프로젝트>.supabase.co`까지만 넣습니다. 뒤에 `/rest/v1/`을 붙이면 안 됩니다.

3. **Project Settings → API**에서 `Project URL`과 `anon public` 키를 복사합니다. `service_role` 키는 쓰지 않으니 어디에도 넣지 마세요.
4. **Authentication → URL Configuration**
   - Site URL: 사이트 주소 (예: `https://fclm.onrender.com`)
   - Redirect URLs: `https://사이트주소/**`, 로컬 확인용 `http://127.0.0.1:8000/**`

## 2. 카카오

1. https://developers.kakao.com → 내 애플리케이션 → 애플리케이션 추가
2. **앱 키**의 `REST API 키`를 복사해 두었다가, 6번에서 Supabase Kakao 설정의 **Client ID** 칸에 붙여 넣습니다.
3. **카카오 로그인**을 활성화하고 Redirect URI에 Supabase Kakao 설정 화면의 Callback URL(`https://<프로젝트>.supabase.co/auth/v1/callback`)을 등록합니다.
4. **보안 → Client Secret**에서 코드를 만들고 상태를 사용함으로 바꿉니다. 이 코드를 6번에서 Supabase의 **Client Secret** 칸에 붙여 넣습니다.
5. **동의항목**: 닉네임·프로필 사진을 필수로, 이메일(`account_email`)을 선택으로 켭니다(이메일 동의항목은 비즈 앱 전환 필요).
   - 개인정보 처리방침 URL: `https://fclm.kr/privacy`
   - 이메일은 선택이라 동의하지 않는 사람이 있습니다. Supabase의 Kakao 설정에서 "Allow users without an email"을 꼭 켜세요(안 켜면 그 사람은 로그인이 실패합니다).
6. Supabase **Authentication → Providers → Kakao**를 켜고 Client ID와 Client Secret을 넣습니다.

## 3. 구글

1. https://console.cloud.google.com → API 및 서비스 → OAuth 동의 화면을 만듭니다(외부, 앱 이름 FCLM).
   - 개인정보 처리방침 URL: `https://fclm.kr/privacy`
2. 사용자 인증 정보 → OAuth 클라이언트 ID → 웹 애플리케이션
   - 승인된 리디렉션 URI: `https://<프로젝트>.supabase.co/auth/v1/callback`
3. Supabase **Authentication → Providers → Google**을 켜고 클라이언트 ID와 보안 비밀을 넣습니다.

## 4. Render 환경 변수

| 키 | 값 |
|---|---|
| `SUPABASE_URL` | `https://<프로젝트>.supabase.co` |
| `SUPABASE_ANON_KEY` | anon public 키 |

예전 `BETA_KEY_HASHES`는 이제 쓰지 않으니 지워도 됩니다. `BETA_PER_DAY`, `BETA_TRIAL_PER_DAY`, `BETA_CLOSED`는 그대로 씁니다.

## 5. 사용자와 권한

| 구분 | 하루 질문 | 기능 |
|---|---|---|
| 비로그인 | 5개 (`TRIAL_PER_VISITOR`) | 기본 기능 |
| 로그인한 회원 | 20개 (`BETA_PER_DAY`) | 모든 기능 (대화 기록·이미지로 스쿼드 불러오기·/labs) |
| 관리자 (`user_roles`에 `admin`) | 무제한 | 모든 기능 + `/admin` 답변 기록·`/unlimit` |

관리자로 만들려면 그 계정으로 한 번 로그인한 뒤 SQL Editor에서:

```sql
insert into public.user_roles (user_id, role)
select id, 'admin' from auth.users where email = '관리자@gmail.com';
```

카카오처럼 이메일이 없는 계정은 Authentication → Users에서 UID를 복사해 `select '<UID>'::uuid, 'admin'`으로 넣습니다.
구글과 카카오는 서로 다른 회원이라, 둘 다 관리자로 쓰려면 각각 넣어야 합니다.

서버는 로그인 확인 결과를 5분 동안 기억합니다. 권한을 바꾸면 늦어도 5분 뒤에 반영되고, 다시 로그인하면 바로 반영됩니다.
예전 관리자 비밀번호(`ADMIN_KEY`)는 이제 로그인에 쓰지 않습니다. Render에 남아 있으면 방문자 id의 소금으로만 쓰이니 그대로 두거나, 대신 `VISIT_SALT`를 넣으세요 (둘 다 없으면 재시작할 때마다 체험 횟수가 초기화됩니다).
