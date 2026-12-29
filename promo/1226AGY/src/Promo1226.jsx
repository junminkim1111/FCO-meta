import {AbsoluteFill, Audio, Img, Sequence, staticFile, useCurrentFrame} from 'remotion';
import {
  AmbientBackdrop,
  BottomCaptionBar,
  FloatingAppFrame,
  KineticLine,
  TopChrome,
} from './components';
import {COLORS, FONTS, OUT, SNAP_SPRING, SOFT_SPRING, ensureFonts, lerp, sp} from './motion';

// ---- Act 0: Cold Open Hook (0..240 | 0:00..0:04) ----
const Act0Hook = () => {
  const f = useCurrentFrame();
  const showPhase1 = f < 118;
  const p1Fade = lerp(f, 96, 116, 1, 0, OUT);
  const lineW = lerp(f, 122, 162, 0, 220, OUT);
  const outFade = lerp(f, 226, 240, 1, 0, OUT);

  return (
    <AbsoluteFill style={{opacity: outFade}}>
      <AmbientBackdrop accentX={50} accentY={48} accentColor="rgba(34,197,94,0.11)" />
      {/* Subtle pitch center circle watermark */}
      <div
        style={{
          position: 'absolute',
          left: '50%',
          top: '50%',
          width: 440,
          height: 440,
          marginLeft: -220,
          marginTop: -220,
          borderRadius: 999,
          border: '1px solid rgba(255,255,255,0.04)',
          transform: `scale(${0.92 + 0.08 * lerp(f, 0, 240, 0, 1, OUT)})`,
        }}
      />
      <AbsoluteFill
        style={{
          alignItems: 'center',
          justifyContent: 'center',
          flexDirection: 'column',
          gap: 6,
        }}
      >
        {showPhase1 ? (
          <div style={{textAlign: 'center', opacity: p1Fade}}>
            <KineticLine text="스쿼드 고민," startFrame={6} size={96} />
            <KineticLine text="검색 그만." startFrame={24} size={96} color={COLORS.muted} />
          </div>
        ) : (
          <div style={{textAlign: 'center', display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 22}}>
            <div style={{display: 'flex', alignItems: 'center', gap: 14, opacity: lerp(f, 118, 134, 0, 1, OUT)}}>
              <Img src={staticFile('assets/mark-white.png')} style={{height: 30, width: 'auto'}} />
              <span style={{fontFamily: FONTS.mono, fontSize: 18, letterSpacing: '0.16em', color: COLORS.emeraldSoft}}>
                FC ONLINE AI ASSISTANT
              </span>
            </div>
            <KineticLine
              text="이제 AI에게 말하세요."
              accentWord="AI"
              startFrame={120}
              size={98}
            />
            <div
              style={{
                width: lineW,
                height: 3,
                borderRadius: 999,
                background: `linear-gradient(90deg, ${COLORS.emerald}, ${COLORS.emeraldSoft})`,
                boxShadow: `0 0 18px rgba(34,197,94,0.6)`,
              }}
            />
          </div>
        )}
      </AbsoluteFill>
    </AbsoluteFill>
  );
};

// ---- Act 1: Instant Squad Import (240..660 | 0:04..0:11) ----
const Act1Import = () => (
  <AbsoluteFill>
    <AmbientBackdrop accentX={30} accentY={30} />
    <FloatingAppFrame
      clip="clips/act1_import.mp4"
      durationInFrames={420}
      keyframes={[
        {f: 0, nx: 0.72, ny: 0.48, scale: 1.52, rx: 1.5, ry: -2.0},
        {f: 180, nx: 0.74, ny: 0.46, scale: 1.80, rx: 1.2, ry: -2.4},
        {f: 210, nx: 0.72, ny: 0.46, scale: 1.72, rx: 1.0, ry: -1.8},
        {f: 248, nx: 0.34, ny: 0.50, scale: 1.20, rx: 0.8, ry: 1.6},
        {f: 420, nx: 0.45, ny: 0.50, scale: 1.04, rx: 0.4, ry: 0.5},
      ]}
    />
    <BottomCaptionBar
      step="01"
      title="닉네임만 치면, 내 팀 즉시 로드"
      sub="채팅창 인라인 위젯으로 공식경기 스쿼드 그대로 불러오기"
      pill="315/315 · OVR 152 · 2,817억"
      durationInFrames={420}
    />
  </AbsoluteFill>
);

// ---- Act 2-1: AI Squad Build (660..990 | 0:11..0:16.5) ----
const Act2aBuild = () => (
  <AbsoluteFill>
    <AmbientBackdrop accentX={72} accentY={28} />
    <FloatingAppFrame
      clip="clips/act2a_build.mp4"
      durationInFrames={330}
      keyframes={[
        {f: 0, nx: 0.73, ny: 0.44, scale: 1.62, rx: 1.2, ry: -2.0},
        {f: 165, nx: 0.72, ny: 0.48, scale: 1.55, rx: 1.0, ry: -1.6},
        {f: 212, nx: 0.34, ny: 0.52, scale: 1.22, rx: 0.8, ry: 1.5},
        {f: 330, nx: 0.46, ny: 0.50, scale: 1.04, rx: 0.3, ry: 0.4},
      ]}
    />
    <BottomCaptionBar
      step="02"
      title="말 한마디로 맞춤 스쿼드 구성"
      sub="원하는 선수와 팀컬러를 말하면 급여 상한에 맞춰 11명 자동 완성"
      pill="대한민국 4-2-2-2 · OVR 149"
      durationInFrames={330}
    />
  </AbsoluteFill>
);

// ---- Act 2-2: Conversational 1-Click RM Swap (990..1260 | 0:16.5..0:21) ----
const Act2bSwap = () => (
  <AbsoluteFill>
    <AmbientBackdrop accentX={40} accentY={38} />
    <FloatingAppFrame
      clip="clips/act2b_swap.mp4"
      durationInFrames={270}
      keyframes={[
        {f: 0, nx: 0.72, ny: 0.64, scale: 1.58, rx: 1.2, ry: -1.8},
        {f: 108, nx: 0.72, ny: 0.66, scale: 1.65, rx: 1.2, ry: -1.8},
        {f: 145, nx: 0.44, ny: 0.45, scale: 1.98, rx: 0.6, ry: 1.4},
        {f: 210, nx: 0.43, ny: 0.45, scale: 1.95, rx: 0.6, ry: 1.2},
        {f: 270, nx: 0.38, ny: 0.48, scale: 1.42, rx: 0.4, ry: 0.6},
      ]}
      highlight={{
        from: 132,
        to: 215,
        x: 0.448,
        y: 0.456,
        w: 122,
        h: 148,
        radius: 16,
      }}
    />
    <BottomCaptionBar
      step="03"
      title="대화로 1클릭 실시간 선수 교체"
      sub="대체 선수를 추천받고 피치 슬롯에 바로 반영"
      pill="황희찬 → 26KB 모재현"
      durationInFrames={270}
    />
  </AbsoluteFill>
);

// ---- Act 2-3: Player Compare Modal (1260..1440 | 0:21..0:24) ----
const Act2cCompare = () => (
  <AbsoluteFill>
    <AmbientBackdrop accentX={50} accentY={26} />
    <FloatingAppFrame
      clip="clips/act2c_compare.mp4"
      durationInFrames={180}
      keyframes={[
        {f: 0, nx: 0.50, ny: 0.50, scale: 1.24, rx: 1.4, ry: 0.0},
        {f: 180, nx: 0.50, ny: 0.54, scale: 1.46, rx: 0.8, ry: 0.0},
      ]}
    />
    <BottomCaptionBar
      step="04"
      title="핵심 능력치 한눈에 비교"
      sub="강화 단계·팀컬러 반영 스탯과 증감 배지를 즉시 확인"
      pill="WG 차범근 vs TK 손흥민"
      pillColor={COLORS.amber}
      durationInFrames={180}
    />
  </AbsoluteFill>
);

// ---- Act 3-1: Ranker Meta & Chip Ask (1440..1710 | 0:24..0:28.5) ----
const Act3aMeta = () => (
  <AbsoluteFill>
    <AmbientBackdrop accentX={28} accentY={30} />
    <FloatingAppFrame
      clip="clips/act3a_meta.mp4"
      durationInFrames={270}
      keyframes={[
        {f: 0, nx: 0.30, ny: 0.46, scale: 1.32, rx: 1.0, ry: 1.8},
        {f: 95, nx: 0.33, ny: 0.48, scale: 1.28, rx: 0.9, ry: 1.5},
        {f: 140, nx: 0.70, ny: 0.50, scale: 1.48, rx: 1.0, ry: -1.8},
        {f: 270, nx: 0.70, ny: 0.54, scale: 1.50, rx: 0.6, ry: -1.4},
      ]}
    />
    <BottomCaptionBar
      step="05"
      title="랭커 데이터 기반 실시간 선수 평가"
      sub="선수 칩(@)을 첨부해 물으면 사용률·시세·능력치 표로 즉시 답변"
      pill="4-2-2-2 1위 · 랭커 205명 분석"
      pillColor={COLORS.amber}
      durationInFrames={270}
    />
  </AbsoluteFill>
);

// ---- Act 3-2: Record Search & AI Weakness Coaching (1710..2100 | 0:28.5..0:35) ----
const Act3bCoaching = () => (
  <AbsoluteFill>
    <AmbientBackdrop accentX={72} accentY={32} />
    <FloatingAppFrame
      clip="clips/act3b_coaching.mp4"
      durationInFrames={390}
      keyframes={[
        {f: 0, nx: 0.30, ny: 0.44, scale: 1.36, rx: 1.2, ry: 1.8},
        {f: 105, nx: 0.32, ny: 0.42, scale: 1.38, rx: 1.0, ry: 1.6},
        {f: 148, nx: 0.62, ny: 0.44, scale: 1.54, rx: 1.0, ry: -1.6},
        {f: 390, nx: 0.62, ny: 0.56, scale: 1.52, rx: 0.4, ry: -1.0},
      ]}
    />
    <BottomCaptionBar
      step="06"
      title="원클릭 AI 약점 코칭 리포트"
      sub="최근 20경기 플레이스타일·강점/보완점·11명 스쿼드 진단까지 자동 작성"
      pill="슈챔 1위 NoIZ · 20경기 정밀 진단"
      pillColor={COLORS.amber}
      durationInFrames={390}
    />
  </AbsoluteFill>
);

// ---- Act 4-1: Mini-Faceon & Poster Export Flow (2100..2340 | 0:35..0:39) ----
const Act4aPosterFlow = () => (
  <AbsoluteFill>
    <AmbientBackdrop accentX={50} accentY={30} warmColor="rgba(185,28,28,0.08)" />
    <FloatingAppFrame
      clip="clips/act4a_poster_flow.mp4"
      durationInFrames={240}
      keyframes={[
        {f: 0, nx: 0.50, ny: 0.50, scale: 1.16, rx: 1.2, ry: 0.0},
        {f: 140, nx: 0.50, ny: 0.50, scale: 1.28, rx: 1.0, ry: 0.0},
        {f: 240, nx: 0.50, ny: 0.50, scale: 1.38, rx: 0.8, ry: 0.0},
      ]}
    />
    <BottomCaptionBar
      step="07"
      title="미페까지 골라 나만의 포스터로"
      sub="선수별 대체 미니페이스온을 고르고 매거진 디자인 PNG 저장"
      pill="미페 커스텀 · PNG 즉시 저장"
      durationInFrames={240}
    />
  </AbsoluteFill>
);

// ---- Act 4-2: 3D Hero Starting XI Poster Reveal (2340..2580 | 0:39..0:43) ----
const Act4bHeroPoster = () => {
  const f = useCurrentFrame();
  const enter = sp(f, 0, SNAP_SPRING);
  const exitFade = lerp(f, 224, 240, 1, 0, OUT);

  const rotY = lerp(f, 0, 240, -11, 5, OUT);
  const rotX = lerp(f, 0, 240, 3.5, -1.2, OUT);
  const cardScale = 0.86 + 0.14 * enter;
  const glareX = lerp(f, 44, 152, -130, 220, OUT);
  const rightEnter = sp(f, 18, SOFT_SPRING);

  const tags = ['1080×1350 고해상도 PNG', '배경·종이 컬러 커스텀', '미페 자유 변경'];

  return (
    <AbsoluteFill style={{opacity: exitFade}}>
      <AmbientBackdrop
        accentX={76}
        accentY={48}
        accentColor="rgba(34,197,94,0.09)"
        warmColor="rgba(185,28,28,0.16)"
      />
      <div
        style={{
          position: 'absolute',
          inset: 0,
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          gap: 108,
          padding: '40px 120px',
        }}
      >
        {/* Left: 3D Floating Poster Card (zero Windows Photos frame) */}
        <div style={{perspective: 1600}}>
          <div
            style={{
              width: 584,
              height: 730,
              borderRadius: 16,
              overflow: 'hidden',
              position: 'relative',
              transform: `scale(${cardScale}) rotateY(${rotY}deg) rotateX(${rotX}deg)`,
              boxShadow:
                '0 50px 110px -20px rgba(0,0,0,0.92), 0 0 0 1px rgba(255,255,255,0.14), 0 0 90px -24px rgba(185,28,28,0.35)',
              opacity: Math.min(1, enter * 1.8),
            }}
          >
            <Img
              src={staticFile('assets/starting-xi-poster.png')}
              style={{width: '100%', height: '100%', objectFit: 'cover', display: 'block'}}
            />
            {/* Specular glare light sweep */}
            <div
              style={{
                position: 'absolute',
                top: -80,
                bottom: -80,
                left: `${glareX}%`,
                width: '46%',
                transform: 'rotate(22deg)',
                background:
                  'linear-gradient(90deg, transparent 0%, rgba(255,255,255,0.06) 28%, rgba(255,255,255,0.28) 50%, rgba(255,255,255,0.05) 75%, transparent 100%)',
                pointerEvents: 'none',
              }}
            />
          </div>
        </div>

        {/* Right: Editorial lockup */}
        <div
          style={{
            width: 720,
            display: 'flex',
            flexDirection: 'column',
            gap: 22,
            opacity: Math.min(1, rightEnter * 1.6),
            transform: `translateY(${(1 - rightEnter) * 28}px)`,
          }}
        >
          <span
            style={{
              fontFamily: FONTS.mono,
              fontSize: 16,
              letterSpacing: '0.18em',
              color: COLORS.emeraldSoft,
            }}
          >
            SQUAD POSTER EXPORT
          </span>
          <div>
            <KineticLine text="단 10초," startFrame={16} size={74} />
            <KineticLine text="Starting XI 완성." accentWord="Starting XI" startFrame={28} size={74} />
          </div>
          <div
            style={{
              fontFamily: FONTS.body,
              fontSize: 23,
              lineHeight: 1.5,
              color: COLORS.muted,
              letterSpacing: '-0.01em',
            }}
          >
            대한민국 · 2,817억 · 4-2-2-1-1
            <br />
            <span style={{color: COLORS.text, fontFamily: FONTS.mono, fontSize: 21}}>
              FW 157 &nbsp;/&nbsp; MF 153 &nbsp;/&nbsp; DF 152
            </span>
          </div>
          <div style={{display: 'flex', flexWrap: 'wrap', gap: 12, marginTop: 10}}>
            {tags.map((t, i) => {
              const tp = sp(f, 52 + i * 10, SOFT_SPRING);
              return (
                <span
                  key={t}
                  style={{
                    fontFamily: FONTS.body,
                    fontWeight: 600,
                    fontSize: 17,
                    color: COLORS.text,
                    padding: '10px 18px',
                    borderRadius: 999,
                    background: 'rgba(255,255,255,0.04)',
                    border: `1px solid ${COLORS.border}`,
                    opacity: Math.min(1, tp * 1.5),
                    transform: `translateY(${(1 - tp) * 14}px)`,
                  }}
                >
                  {t}
                </span>
              );
            })}
          </div>
        </div>
      </div>
    </AbsoluteFill>
  );
};

// ---- Act 5: Brand Lockup & CTA (2580..2880 | 0:43..0:48) ----
const Act5Outro = () => {
  const f = useCurrentFrame();
  const botPop = sp(f, 4, SNAP_SPRING);
  const logoIn = sp(f, 16, SOFT_SPRING);
  const ctaIn = sp(f, 52, SNAP_SPRING);
  const outroFade = lerp(f, 260, 300, 1, 0, OUT);

  return (
    <AbsoluteFill style={{opacity: outroFade}}>
      <AmbientBackdrop accentX={50} accentY={46} accentColor="rgba(34,197,94,0.14)" />
      {/* Faint pitch circle watermark */}
      <div
        style={{
          position: 'absolute',
          left: '50%',
          top: '50%',
          width: 620,
          height: 620,
          marginLeft: -310,
          marginTop: -310,
          borderRadius: 999,
          border: '1px solid rgba(255,255,255,0.04)',
        }}
      />
      <AbsoluteFill
        style={{
          alignItems: 'center',
          justifyContent: 'center',
          flexDirection: 'column',
          gap: 24,
        }}
      >
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            gap: 26,
            marginBottom: 4,
          }}
        >
          <Img
            src={staticFile('assets/bot.png')}
            style={{
              width: 84,
              height: 84,
              objectFit: 'contain',
              transform: `scale(${0.6 + 0.4 * botPop}) rotate(${(1 - botPop) * -12}deg)`,
              opacity: Math.min(1, botPop * 1.6),
            }}
          />
          <Img
            src={staticFile('assets/logo-white.png')}
            style={{
              height: 58,
              width: 'auto',
              opacity: Math.min(1, logoIn * 1.6),
              transform: `translateY(${(1 - logoIn) * 18}px)`,
            }}
          />
        </div>

        <div style={{textAlign: 'center'}}>
          <KineticLine text="모든 FC온라인 고민," startFrame={22} size={70} />
          <KineticLine text="FCLM에서 끝." accentWord="FCLM" startFrame={34} size={70} />
        </div>

        <div
          style={{
            marginTop: 12,
            padding: '16px 46px',
            borderRadius: 999,
            background: COLORS.emeraldSoft,
            boxShadow: '0 14px 44px -10px rgba(34,197,94,0.55)',
            transform: `scale(${0.86 + 0.14 * ctaIn})`,
            opacity: Math.min(1, ctaIn * 1.8),
          }}
        >
          <span
            style={{
              fontFamily: FONTS.mono,
              fontSize: 30,
              letterSpacing: '0.04em',
              color: COLORS.bg,
            }}
          >
            fclm.kr
          </span>
        </div>

        <div
          style={{
            marginTop: 8,
            fontFamily: FONTS.body,
            fontSize: 20,
            color: COLORS.muted,
            letterSpacing: '0.02em',
            opacity: lerp(f, 70, 100, 0, 1, OUT),
          }}
        >
          AI 스쿼드 · 선수 비교 · 랭커 메타 · 약점 코칭 · 포스터
        </div>
      </AbsoluteFill>
    </AbsoluteFill>
  );
};

export const Promo1226 = () => {
  ensureFonts();
  const f = useCurrentFrame();

  const actLabel =
    f < 240 ? ''
    : f < 660 ? 'IMPORT'
    : f < 990 ? 'AI SQUAD BUILD'
    : f < 1260 ? 'LIVE SWAP'
    : f < 1440 ? 'COMPARE'
    : f < 1710 ? 'META & ASK'
    : f < 2100 ? 'AI COACHING'
    : f < 2580 ? 'STARTING XI'
    : '';

  return (
    <AbsoluteFill style={{background: COLORS.bg, fontFamily: FONTS.body, overflow: 'hidden'}}>
      <Audio src={staticFile('audio/master.wav')} />

      {/* Act 0 (0:00–0:04) */}
      <Sequence from={0} durationInFrames={240}><Act0Hook /></Sequence>
      {/* Act 1 (0:04–0:11) */}
      <Sequence from={240} durationInFrames={420}><Act1Import /></Sequence>
      {/* Act 2-1 (0:11–0:16.5) */}
      <Sequence from={660} durationInFrames={330}><Act2aBuild /></Sequence>
      {/* Act 2-2 (0:16.5–0:21) */}
      <Sequence from={990} durationInFrames={270}><Act2bSwap /></Sequence>
      {/* Act 2-3 (0:21–0:24) */}
      <Sequence from={1260} durationInFrames={180}><Act2cCompare /></Sequence>
      {/* Act 3-1 (0:24–0:28.5) */}
      <Sequence from={1440} durationInFrames={270}><Act3aMeta /></Sequence>
      {/* Act 3-2 (0:28.5–0:35) */}
      <Sequence from={1710} durationInFrames={390}><Act3bCoaching /></Sequence>
      {/* Act 4-1 (0:35–0:39) */}
      <Sequence from={2100} durationInFrames={240}><Act4aPosterFlow /></Sequence>
      {/* Act 4-2 (0:39–0:43) */}
      <Sequence from={2340} durationInFrames={240}><Act4bHeroPoster /></Sequence>
      {/* Act 5 (0:43–0:48) */}
      <Sequence from={2580} durationInFrames={300}><Act5Outro /></Sequence>

      {/* Top chrome visible across product showcase (Acts 1..4) */}
      {f >= 240 && f < 2580 && <TopChrome globalFrame={f} actLabel={actLabel} />}
    </AbsoluteFill>
  );
};
