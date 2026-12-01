# Threads 개인 브랜딩 하네스

제공한 작업 자료를 바탕으로 Cline에 개발 작업을 지시하거나 개발 개념을 질문하며 배운 내용을 우선 다룹니다. 자료가 부족하거나 최근 글이 개발 지식보다 Cline 사용법에 치우치면 일반적인 개발·AI 주제로 보완하도록 AI에 지시합니다. 편중과 주제 선택은 AI의 판단에 맡기므로 정확하게 보장되지는 않습니다. 첫 주제는 Cline 새 세션의 하네스 구축이며 최근 글과 겹치면 다른 주제를 고르도록 지시합니다. 결과는 가능하면 게시물 하나이고, 한 게시물(500자)에 들어가지 않을 때만 최대 3개의 답글 체인으로 나눕니다. 체인일 때는 각 게시물 첫 줄에 `1/3` 같은 번호를 붙이고 줄을 바꿉니다. 게시물이 하나여도 본문이 합계 200자 이상이면 마지막에 핵심을 한두 줄(150자 이내)로 정리한 요약을 `요약` 머리말과 함께 답글로 추가합니다. 요약은 "~하는 방법"처럼 명사나 명사구로 끝내며, "~합니다" 같은 서술형 어미로 끝나면 AI에 한 번 다시 쓰게 합니다. 본문이 200자 미만으로 짧으면 요약 댓글을 생략합니다. Meta 공식 Threads API로 게시합니다. 기본은 **드라이런**이며 실제 게시하려면 명시적으로 `PUBLISH_ENABLED=true`를 설정해야 합니다. 샘플 타이머는 한국 시간 매일 오전 9시입니다.

## 중요한 주의사항

- AI의 사실성·품질은 보장되지 않습니다. 작업 자료에 없는 개인 경험을 만들지 않도록 지시하지만 자동 검증하지는 않습니다. 공개 게시 전에 여러 번 초안을 확인하고, 자동 게시의 위험을 이해한 뒤 켜세요.
- 참고 자료가 일반적인 방향만 담겨 있으면 모델은 사실처럼 보이는 문장을 만들 수 있습니다. 현재 프롬프트는 1인칭 경험담과 도구별 구체 기능 단정을 금지하고, 게시 전에 두 번째 모델 호출이 편집자로서 글을 검토·수정·승인합니다(아래 "검토 단계"). 그래도 모델은 검색하지 못하므로 사실 검증은 보장되지 않습니다. `PUBLISH_ENABLED=true` 전에 실제 초안을 확인하세요.
- Gemini 무료 등급은 무료 입력·출력을 제공하는 대신 전송한 내용이 Google 제품 개선에 사용될 수 있습니다. 비밀번호, 고객 정보, 회사 기밀, 미공개 자료 등 민감한 내용은 절대 넣지 마세요. 무료 한도와 모델 제공 여부는 계정·지역·정책에 따라 달라질 수 있습니다.
- AI가 작성한 글이지만 Meta의 선택적 AI 표시 설정은 자동으로 켜지지 않습니다. [Meta 안내](https://developers.facebook.com/documentation/threads/posts#label-ai-generated-content)를 확인해 필요한 경우 표시 설정과 게시 정책을 검토하세요.
- 텍스트 게시물과 번호가 붙은 답글 체인을 지원합니다. 이미지, 미리 예약한 여러 개의 글 큐, 관리자 화면은 지원하지 않습니다. 매 실행마다 글을 새로 생성합니다. `data/profile.md`는 반복 참고하는 자료이며 항목별로 소비하지 않습니다.
- 실행 시간은 서버 타이머가 결정합니다. 서버가 꺼져 있던 실행은 놓치며, 서버 복구 후 자동으로 보충 게시하지 않습니다. 서버가 항상 켜져 있는지, 디스크·네트워크·토큰 상태를 관리하세요.
- 중복 방지는 **한 서버의 동일한 `data` 디렉터리**에만 적용됩니다. 별도 서버/계정에서 동시에 실행하지 마세요. 한국 날짜당 게시 체인 1개로 제한합니다. 중복·누락을 완전히 방지할 수는 없습니다.
- 게시 결과가 불확실하면 자동 재시도를 중단합니다. Git 저장소에는 API 키, 프로필, SQLite DB와 게시 이력이 포함되지 않습니다.
- 초안과 게시 상태는 서버의 `/opt/threads-openai-harness/data/threads.sqlite3`에 저장합니다. 기존 `/opt/threads-openai-harness/data/state.json`은 최초 실행 때 DB로 옮기고 `/opt/threads-openai-harness/data/state.json.migrated` 백업으로 보존합니다. DB의 `posts`는 체인 단위로 글·날짜·상태와 전체 원본을, `pending`은 불확실한 게시 진행 상태를 저장합니다. 초안 확인 UI는 아직 제공하지 않습니다.
- 운영 중인 SQLite 파일과 WAL을 개별 복사하지 말고 SQLite 백업 API를 사용하세요. 아래 "DB 백업"의 타이머가 매일 서버 안에 백업합니다. 서버 디스크 자체를 잃는 경우에 대비한 서버 밖 사본은 자동이 아니므로 가끔 직접 내려받으세요. 백업을 Git에 추가하지 마세요.

## 1. Threads API 준비 상태 확인

1. [Meta 개발자 앱 목록](https://developers.facebook.com/apps/)에 로그인해 Threads 용도로 만든 앱이 있는지 확인합니다. 없다면 새 앱을 만들고 **Threads use case**를 선택합니다.
2. 앱 대시보드에서 Threads 설정 및 `threads_basic`, `threads_content_publish` 권한을 확인합니다. 앱이 개발 모드이거나 게시 권한의 고급 액세스 승인을 받지 않았다면 자신의 Threads 계정을 앱의 **Threads Tester**로 초대하고, Threads 계정 설정의 웹사이트 권한에서 초대를 수락합니다.
3. [Meta 시작 안내](https://developers.facebook.com/docs/threads/get-started/) 및 [토큰 발급 안내](https://developers.facebook.com/documentation/threads/get-started/get-access-tokens-and-permissions)를 따라 본인 계정으로 인증하고 두 권한을 승인해 **Threads 사용자 액세스 토큰**과 사용자 ID를 얻습니다. 인증 코드를 토큰으로 교환한 응답의 `user_id`가 필요한 숫자 ID입니다. Threads 사용자 이름이 아닙니다. 토큰은 이 채팅이나 GitHub에 올리지 마세요.
4. [토큰 디버거](https://developers.facebook.com/tools/debug/accesstoken/)에서 권한과 만료를 확인하세요. 단기 토큰은 1시간, 장기 토큰은 60일 유효하며 만료 전 갱신해야 합니다. 공개 프로필의 권한 부여는 90일 단위이며 장기 토큰 갱신으로 연장할 수 있습니다. 비공개 프로필은 권한 만료 시 재승인이 필요할 수 있습니다. 장기 토큰은 아래 4단계의 `threads-token-refresh.timer`로 매주 자동 갱신할 수 있습니다(단기 토큰은 갱신되지 않으니 먼저 장기 토큰으로 교환하세요). [장기 토큰 안내](https://developers.facebook.com/documentation/threads/get-started/long-lived-tokens)를 참고해 안전하게 갱신하세요.

Meta 대시보드 명칭과 절차는 변경될 수 있습니다. 앱 또는 토큰이 없다면 드라이런부터 가능합니다.

## 2. 오라클 클라우드 서버 확인

Oracle Cloud 콘솔에서 **Compute → Instances**로 이동해 실행 중인 인스턴스의 이미지/운영체제, 공인 IP 주소, 기본 사용자 이름과 SSH 접속 방식을 확인하세요. 최초 생성 시 등록한 SSH 개인 키가 필요합니다. 이 정보나 키를 채팅에 보내지 마세요. SSH 접근이 불가능하다면 인스턴스의 콘솔 연결 또는 Oracle 문서를 참고해 접근을 복구해야 합니다. 기존 서버의 사용자·방화벽·서비스를 임의로 변경하지 마세요.

아래는 **systemd를 사용하는 Linux**, `sudo` 권한, `/usr/bin/node`에 Node.js 20 이상, Python 3의 표준 `sqlite3` 모듈, Git과 GitHub 비공개 저장소 읽기 권한이 이미 준비된 경우의 예시입니다. 서버 OS를 확인하기 전에는 명령을 실행하지 마세요. OS에 맞는 공식 패키지로 Node와 Git을 설치하세요. 비공개 저장소는 서버에서 읽기 전용 배포 키나 적절한 GitHub 인증이 필요합니다. HTTPS 예시의 인증 설정은 별도로 해야 합니다.

## 3. 서버에 설치

```sh
sudo useradd --system --create-home --shell /usr/sbin/nologin threads-harness
sudo git clone https://github.com/julie9578/threads-openai-harness.git /opt/threads-openai-harness
cd /opt/threads-openai-harness
sudo mkdir -p data
sudo cp profile.example.md data/profile.md
sudo cp .env.example /etc/threads-harness.env
sudo chown -R threads-harness:threads-harness /opt/threads-openai-harness
sudo chmod 700 data
sudo chmod 600 /etc/threads-harness.env data/profile.md
sudo nano data/profile.md
sudo nano /etc/threads-harness.env
```

`data/profile.md`에 실제 작업 방식과 경험을 적습니다. 독자는 Cline과 개발을 배우는 사람으로 가정하고, 질문이나 맥락에서 시작해 핵심 설명과 예시, 필요하면 다음에 알아볼 점을 담도록 지시합니다. 입력된 사실만 사용하도록 프롬프트가 구성되어 있으며, 문체를 결정하기 전까지 설명형을 임시 기본값으로 사용하고 실제로 한 일처럼 보이는 1인칭 경험·성과를 쓰지 않도록 지시합니다. `profile.example.md`의 "확인된 사실", "다룰 주제 후보" 구조를 따르면 글이 일반론에서 벗어나고 주제 반복이 줄어듭니다. 서비스가 읽는 `/etc/threads-harness.env`에는 아래 값을 입력합니다. systemd `EnvironmentFile` 형식이므로 `KEY=값` 한 줄씩 적고 `export`를 붙이지 않습니다. CLI는 `.env` 파일을 자동으로 읽지 않습니다.

```ini
AI_PROVIDER=gemini
GEMINI_API_KEY=본인의_Gemini_API_키
GEMINI_MODEL=gemini-3.5-flash-lite
OPENAI_API_KEY=
OPENAI_MODEL=gpt-4.1-mini
THREADS_USER_ID=본인의_숫자_사용자_ID
THREADS_ACCESS_TOKEN=본인의_Threads_토큰
THREADS_API_VERSION=v1.0
PUBLISH_ENABLED=false
REVIEW_ENABLED=true
REVIEW_MODEL=
AUTO_REPLY_ENABLED=false
AUTO_REPLY_DRY_RUN=false
AUTO_REPLY_LOOKBACK_DAYS=30
AUTO_REPLY_MAX_PER_RUN=5
DISCOVER_REPLIES_ENABLED=false
DISCOVER_REPLIES_DRY_RUN=true
DISCOVER_KEYWORDS=Cline,AI 개발,소프트웨어 개발
DISCOVER_LOOKBACK_HOURS=6
DISCOVER_MAX_PER_RUN=2
ALERT_WEBHOOK_URL=
```

Google AI Studio에서 Gemini API 키를 발급합니다: [API 키 페이지](https://aistudio.google.com/apikey). 서버에는 `GEMINI_API_KEY`만 넣고 채팅이나 GitHub에 올리지 마세요. 기본 모델은 `gemini-3.5-flash-lite`입니다. 무료 등급 제공 여부와 한도는 계정·지역·정책에 따라 달라질 수 있으며, 무료 등급은 Google의 데이터 사용 조건을 따릅니다. Threads 관련 값은 드라이런에는 필요하지 않습니다.

## 4. 테스트 및 예약 설정

```sh
cd /opt/threads-openai-harness
node --test
sudo cp deploy/threads-harness.service deploy/threads-harness.timer /etc/systemd/system/
sudo systemctl daemon-reload
sudo systemctl start threads-harness.service
sudo journalctl -u threads-harness.service -n 50 --no-pager
```

위 서비스 수동 실행은 `/etc/threads-harness.env`의 `PUBLISH_ENABLED=false`면 드라이런입니다. 결과는 `/opt/threads-openai-harness/data/threads.sqlite3`과 systemd 로그에 저장되므로 서버 접근 권한을 신중히 관리하세요. 초안을 확인하고 토큰 설정을 마친 후 자동 게시를 **수락**한다면 환경 파일에서 `PUBLISH_ENABLED=true`로 바꾸세요. 이 값은 승인 프롬프트가 아니라 자동 게시에 대한 운영자의 명시적 동의이며, true이면 생성된 체인을 별도 확인 없이 게시합니다. 서비스 실행 때마다 환경 파일을 다시 읽습니다.

```sh
sudo systemctl enable --now threads-harness.timer
systemctl list-timers threads-harness.timer --all
sudo journalctl -u threads-harness.service -n 50 --no-pager
```

타이머는 서버 로컬 시간대와 상관없이 Asia/Seoul 기준입니다. 해당 systemd가 시간대가 포함된 `OnCalendar`를 지원해야 합니다. `systemd-analyze calendar '*-*-* 09:00:00 Asia/Seoul'`로 확인할 수 있습니다. 중단하려면 `sudo systemctl disable --now threads-harness.timer`를 실행하세요. 타이머가 활성화되어 있으면 드라이런도 매번 API를 호출합니다.

### 댓글 자동 답글

하네스가 게시해 DB에 기록한 최근 글의 **직접 댓글**을 15분마다 확인하고, 다른 사람의 댓글에 AI가 짧은 답글을 만들어 게시합니다. 자신의 댓글은 답글 대상에서 제외하며, 스팸·광고·괴롭힘·개인정보 노출·무관한 내용은 AI가 건너뛸 수 있습니다. 첫 실행에서는 이미 달려 있던 댓글을 기준선으로만 기록하고 답글을 달지 않습니다. 이후 새로 발견된 댓글만 처리하며, 댓글마다 한 번만 답합니다. 조회 범위 기본값은 최근 30일, 한 번의 실행에서 게시할 답글은 최대 5개입니다. 이 자동 기능은 하네스가 게시 이력에 기록한 글에만 적용됩니다.

Threads 앱에 기존 `threads_basic`, `threads_content_publish` 권한 외에 **`threads_read_replies`와 `threads_manage_replies` 권한**을 추가하고, 두 권한을 포함한 액세스 토큰을 `/etc/threads-harness.env`에 설정해야 합니다. 댓글 답글은 `PUBLISH_ENABLED=true`와 `AUTO_REPLY_ENABLED=true`가 모두 설정된 경우에만 게시됩니다. 기본값은 `AUTO_REPLY_ENABLED=false`입니다. 먼저 서버에서 `AUTO_REPLY_ENABLED=true`, `AUTO_REPLY_DRY_RUN=true`, `PUBLISH_ENABLED=false`로 실행하면 댓글 조회·AI 초안 생성·DB 저장까지 게시 없이 확인할 수 있습니다. 드라이런 초안은 `comment_replies` 테이블의 `dry_run` 상태로 저장되며, 게시 설정을 켜면 저장된 초안부터 이어서 처리합니다. 운영 답글을 실제 게시하려면 `AUTO_REPLY_DRY_RUN=false`로 설정합니다. `AUTO_REPLY_LOOKBACK_DAYS`와 `AUTO_REPLY_MAX_PER_RUN`으로 조회 기간과 실행당 최대 답글 수를 조정할 수 있습니다.

```sh
sudo cp deploy/threads-comment-replies.service deploy/threads-comment-replies.timer /etc/systemd/system/
sudo systemctl daemon-reload
sudo systemctl enable --now threads-comment-replies.timer
systemctl list-timers threads-comment-replies.timer --all
# 처음에는 한 번 수동 실행해 기존 댓글 기준선을 만듭니다.
sudo systemctl start threads-comment-replies.service
sudo journalctl -u threads-comment-replies.service -n 30 --no-pager
```

게시 결과가 불확실한 댓글은 중복 답글 방지를 위해 자동 재시도하지 않습니다. 해당 건은 `data/threads.sqlite3`의 `comment_replies` 상태와 systemd 로그를 확인하세요. 중단하려면 `sudo systemctl disable --now threads-comment-replies.timer`를 실행합니다.

### 비슷한 분야의 공개 게시물에 댓글

`data/profile.md`의 분야·독자 정보를 참고해 검색된 공개 게시물이 계정 주제와 맞고 실질적으로 보탤 내용이 있을 때만 AI가 댓글 초안을 만듭니다. 이 기능은 임의 피드를 훑지 않고 Threads 키워드/태그 검색 결과만 사용합니다. 검색어는 `/etc/threads-harness.env`의 `DISCOVER_KEYWORDS`에 쉼표로 구분해 최대 5개 지정합니다. 예를 들어 `Cline,AI 개발,소프트웨어 개발`입니다. 주제와 무관하거나 억지로 칭찬만 하게 되는 게시물은 건너뜁니다.

공개 게시물 검색에는 Meta 앱의 **`threads_keyword_search` 고급 액세스 승인**과 이 권한을 포함해 새로 발급한 사용자 토큰이 필요합니다. 승인되지 않은 권한으로는 검색 결과가 본인 게시물에 한정됩니다. 다른 사람의 검색 결과에 댓글을 게시할 때에는 `threads_basic`, `threads_content_publish`, `threads_manage_replies` 및 `threads_keyword_search` 권한이 필요합니다. 검색 API는 사용자당 24시간 동안 2,200회까지 허용합니다. 아래 타이머는 시간당 최대 5개 검색어를 조회합니다.

기본은 게시하지 않는 드라이런입니다. 첫 실행은 현재 검색 결과를 기준선으로 저장하고 지나간 게시물에는 댓글을 달지 않습니다. 이후 새로 발견된 게시물만 처리합니다. `DISCOVER_LOOKBACK_HOURS`(기본 6시간)와 실행당 최대 댓글 수(`DISCOVER_MAX_PER_RUN`, 기본 2개)를 조정할 수 있습니다. 드라이런 결과는 `data/threads.sqlite3`의 `discovered_replies` 테이블에서 확인합니다.

```sh
sudo cp deploy/threads-discover-reply.service deploy/threads-discover-reply.timer /etc/systemd/system/
sudo systemctl daemon-reload
# 우선 DISCOVER_REPLIES_ENABLED=true, DISCOVER_REPLIES_DRY_RUN=true, PUBLISH_ENABLED=false로 실행
sudo systemctl start threads-discover-reply.service
sudo journalctl -u threads-discover-reply.service -n 30 --no-pager
# 공개 댓글 게시를 허용한 뒤 DISCOVER_REPLIES_DRY_RUN=false와 PUBLISH_ENABLED=true로 바꾸고 타이머 활성화
sudo systemctl enable --now threads-discover-reply.timer
systemctl list-timers threads-discover-reply.timer --all
```

드라이런에서 분야 판별과 초안 저장을 확인한 뒤 실제 댓글을 게시하려면 `DISCOVER_REPLIES_DRY_RUN=false`와 `PUBLISH_ENABLED=true`가 모두 필요합니다. 실제 게시가 불확실한 경우 중복 방지를 위해 자동 재시도하지 않습니다. 기록은 `data/threads.sqlite3`의 `discovered_replies`에 남습니다. 중단하려면 `sudo systemctl disable --now threads-discover-reply.timer`를 실행합니다.

### 토큰 자동 갱신

장기 토큰(60일)은 만료 전에 갱신해야 합니다. 갱신 타이머는 한국 시간 매주 월요일 오전 4시에 `/etc/threads-harness.env`의 `THREADS_ACCESS_TOKEN`을 갱신합니다. 새 토큰으로 `/me`를 조회해 `THREADS_USER_ID`와 일치할 때만 파일을 원자적으로 교체하며, 실패하면 기존 토큰을 그대로 둡니다. 환경 파일이 root 소유(600)이므로 이 서비스만 root로 실행합니다. 갱신은 발급 후 24시간이 지난 장기 토큰에만 동작하고, 서버가 오래 꺼져 토큰이 만료되면 다시 발급해야 합니다.

```sh
sudo cp deploy/threads-token-refresh.service deploy/threads-token-refresh.timer /etc/systemd/system/
sudo systemctl daemon-reload
sudo systemctl enable --now threads-token-refresh.timer
systemctl list-timers threads-token-refresh.timer --all
sudo journalctl -u threads-token-refresh.service -n 20 --no-pager
```

### 실패 알림

글 게시나 토큰 갱신이 실패하면 웹훅으로 알림을 보냅니다. 두 서비스에 `OnFailure=`가 걸려 있어 오류 종료, 검토 거부, 크래시를 모두 잡습니다. 알림에는 실패한 서비스 이름과 최근 로그 15줄이 들어가며, 토큰, API 키, 웹훅 주소는 가려서 보냅니다. 타이머 자체가 돌지 않는 경우(서버 정지 등)는 감지하지 못합니다.

1. Discord(채널 설정 → 연동 → 웹후크) 또는 Slack(Incoming Webhooks)에서 웹훅 URL을 만듭니다. 두 형식을 모두 지원하며 `https`만 허용합니다.
2. `/etc/threads-harness.env`에 한 줄을 추가합니다. 이 파일은 root 소유(600)로 유지하세요.

```ini
ALERT_WEBHOOK_URL=https://discord.com/api/webhooks/...
```

3. 알림 서비스를 설치하고, `OnFailure=`가 추가된 두 서비스 파일을 다시 복사합니다.

```sh
sudo cp deploy/threads-notify-failure@.service deploy/threads-harness.service deploy/threads-token-refresh.service /etc/systemd/system/
sudo systemctl daemon-reload
# 연결 확인: 가짜 실패 알림을 보냅니다. (서비스 실행 중이 아니어도 됩니다)
sudo systemctl start "threads-notify-failure@threads-harness.service"
sudo journalctl -u "threads-notify-failure@threads-harness.service" -n 5 --no-pager
```

`ALERT_WEBHOOK_URL`이 없거나 잘못되면 알림 서비스가 실패하고 로그에 이유가 남습니다.

## 검토 단계

게시하기 전에 두 번째 모델 호출이 편집자 역할로 초안을 검토합니다. `REVIEW_ENABLED=false`로 끌 수 있으며 기본은 켜짐입니다.

검토에 글 생성보다 강한 모델을 쓰려면 `REVIEW_MODEL`에 모델 이름을 적습니다. 비워 두면 생성과 같은 모델을 씁니다. 모델마다 계정의 사용 한도나 제공 여부가 달라 호출이 실패할 수 있으므로, 바꾼 뒤에는 `PUBLISH_ENABLED=false`로 드라이런을 먼저 해 보세요.

- 검토 기준: 참고 자료에 없는 도구별 구체 기능·설정·명령어 단정, 1인칭 경험 주장, 과장·광고, 최근 글과의 주제 중복, 형식(길이, 요약의 명사형 종결), 어색한 표현.
- 문제가 있으면 모델이 직접 고친 수정본을 다시 검토합니다. 수정본이 길이나 형식 검증을 통과하지 못하면 그 수정본은 버립니다. 최대 3회 안에 승인되지 않으면 게시하지 않고 실패하며, 마지막 지적 내용이 오류 메시지에 남습니다.
- 어떤 문제를 어떻게 고쳤는지는 실행 로그(`journalctl`)의 `[검토]` 줄과 DB의 `review` 항목에 남습니다.
- 글마다 핵심 주제(`topic`)를 기록하고 다음 생성 때 "최근 다룬 주제"로 전달합니다. 최근 글은 실제로 게시한 글 10개만 참고하며, 드라이런으로 만든 초안은 포함하지 않습니다.
- 한계: 모델은 검색하지 못하므로 사실 여부를 확인하는 것이 아니라 확인되지 않은 단정을 일반적인 표현으로 바꾸거나 삭제하는 방식으로 동작합니다. 구체적인 도구 기능을 정확하게 쓰려면 `data/profile.md`의 "확인된 사실"에 직접 적어야 합니다. 검토 호출이 추가되어 실행당 API 호출이 늘어납니다.

### 디스코드 알림

두 개의 웹훅 주소를 `/etc/threads-harness.env`에 넣으면 디스코드로 알림이 옵니다. 디스코드에서 채널 설정 → 연동 → 웹후크로 채널마다 주소를 만듭니다.

- `ALERT_WEBHOOK_URL`: 상태 채널입니다. 실행이 실패하면 실패 알림이, 게시가 성공하면 성공 알림이 옵니다.
- `SUMMARY_WEBHOOK_URL`: 요약 채널입니다. 게시에 성공하면 그날 글의 주제, 요약, 게시물 링크가 옵니다. 요약 답글이 없는 짧은 글은 본문이 요약으로 갑니다.

둘 다 비워 두면 알림 없이 동작하고, 하나만 설정해도 됩니다. 알림 전송이 실패해도 이미 게시된 글은 그대로이며 실행은 실패로 처리하지 않고 로그에 경고만 남깁니다. 드라이런에서는 알림을 보내지 않습니다. 웹훅 주소는 비밀로 취급하세요.

### 게시 누락 점검

`threads-check-posted.timer`가 한국 시간 매일 오전 10시에 그날 게시가 기록돼 있는지 확인하고, 없으면 `ALERT_WEBHOOK_URL` 채널에 알립니다. 서버가 꺼져 있었거나 타이머가 멈춰 실행 자체가 일어나지 않은 날은 실패 알림도 오지 않기 때문입니다. `PUBLISH_ENABLED=true`일 때만 점검합니다. 점검이 실패하면 기존 실패 알림이 옵니다.

```sh
sudo cp deploy/threads-check-posted.service deploy/threads-check-posted.timer /etc/systemd/system/
sudo systemctl daemon-reload
sudo systemctl enable --now threads-check-posted.timer
systemctl list-timers threads-check-posted.timer --all
```

### DB 백업

`threads-backup.timer`가 한국 시간 매일 오전 3시에 `data/threads.sqlite3`를 SQLite 백업 API로 `/var/backups/threads-harness/`에 복사합니다. 복사본의 무결성과 필수 테이블을 확인한 뒤 저장하고, 최근 14개만 남깁니다. 원본 DB가 없으면 빈 DB를 만들어 백업하지 않고 실패하며, 실패하면 기존 실패 알림이 옵니다. 서버가 꺼져 있었다면 켜질 때 한 번 실행합니다.

```sh
sudo cp deploy/threads-backup.service deploy/threads-backup.timer /etc/systemd/system/
sudo cp src/backup_db.py /opt/threads-openai-harness/src/ && sudo chown threads-harness: /opt/threads-openai-harness/src/backup_db.py
sudo systemctl daemon-reload
sudo systemctl enable --now threads-backup.timer
sudo systemctl start threads-backup.service   # 바로 한 번 실행
sudo ls -l /var/backups/threads-harness/
```

백업은 서버 안에 있으므로 서버 디스크를 잃으면 함께 사라집니다. 서버 밖 사본은 내 PC에서 `ssh`로 내려받으세요.

```sh
ssh -i <키 파일> ubuntu@<서버 IP> "sudo bash -c 'cat \$(ls -t /var/backups/threads-harness/threads-*.sqlite3 | head -1)'" > threads-backup.sqlite3
```

복원하려면 서비스와 타이머를 멈추고 백업 파일을 `data/threads.sqlite3`로 복사한 뒤 소유자를 `threads-harness`로 바꾸고, 남아 있는 `threads.sqlite3-wal`과 `threads.sqlite3-shm` 파일은 지운 다음 다시 시작하세요.

## 5. 오류와 복구

- 서비스 실패는 `sudo journalctl -u threads-harness.service -n 100 --no-pager`로 확인합니다. 게시와 토큰 갱신 실패는 위 "실패 알림"으로 디스코드에 옵니다. 디스크 공간은 직접 모니터링해야 합니다.
- `pending` 오류: 자동 실행을 중단하고 서비스가 실행 중이지 않은지 확인하세요. `/opt/threads-openai-harness/data/threads.sqlite3`을 SQLite 백업 API로 백업하고 `pending.record_json`의 글·컨테이너 ID·확인된 게시물 ID를 Threads에서 대조하세요. `ids`는 확인된 게시물 ID, `next`는 다음 게시물의 인덱스입니다. 일부라도 게시됐다면 확인된 부분을 `posts`의 published 이력에 트랜잭션으로 기록한 뒤에만 `pending`을 정리해야 합니다. 결과가 불확실하면 자동 실행을 중단한 채 전문가의 도움을 받아 복구하세요. 현재 복구 전용 도구는 제공하지 않습니다.
- `data/run.lock` 오류: 프로세스가 비정상 종료됐을 수 있습니다. 먼저 실행 중인 서비스가 없는지 확인하고 `pending` 복구가 필요한지 확인한 뒤 빈 잠금 디렉터리를 삭제하세요. 프로세스가 실행 중일 때는 삭제하면 안 됩니다.
- 본문이 200자 이상인데 요약이 없거나 150자를 넘으면 AI에 한 번 다시 쓰게 하고, 그래도 안 되면 게시하지 않고 실패합니다.
- 게시물 하나가 500자(번호 포함, 이모지는 UTF-8 바이트 수로 계산)를 넘으면 AI에 한 번 다시 쓰게 하고, 그래도 넘으면 게시하지 않고 실패합니다.

## 개발

Node.js 20 이상과 Python 3(표준 `sqlite3` 모듈 필요)에서 외부 패키지 설치 없이 `node --test`를 실행합니다. Windows에서 Python 실행 파일이 `python`이 아니면 `PYTHON` 환경 변수에 절대 경로를 지정하세요. 테스트는 API를 모의 호출하며 실제 계정에 게시하지 않습니다.
