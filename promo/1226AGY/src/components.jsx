import {AbsoluteFill, Img, OffthreadVideo, staticFile, useCurrentFrame} from 'remotion';
import {COLORS, FONTS, OUT, SOFT_SPRING, computeCameraTransform, lerp, sp} from './motion';

export const AmbientBackdrop = ({accentX = 28, accentY = 24, accentColor = 'rgba(34,197,94,0.09)', warmColor = null}) => {
  const f = useCurrentFrame();
  const drift = Math.sin(f / 140) * 18;
  return (
    <AbsoluteFill style={{background: COLORS.bg, overflow: 'hidden'}}>
      {/* Ultra-subtle tactical grid */}
      <AbsoluteFill
        style={{
          opacity: 0.035,
          backgroundImage:
            'linear-gradient(to right, rgba(255,255,255,0.6) 1px, transparent 1px), linear-gradient(to bottom, rgba(255,255,255,0.6) 1px, transparent 1px)',
          backgroundSize: '80px 80px',
        }}
      />
      {/* Slow-breathing off-center ambient glow */}
      <div
        style={{
          position: 'absolute',
          inset: 0,
          background: `radial-gradient(640px 440px at ${accentX}% ${accentY + drift * 0.12}%, ${accentColor}, transparent 70%)`,
        }}
      />
      {warmColor && (
        <div
          style={{
            position: 'absolute',
            inset: 0,
            background: `radial-gradient(560px 420px at 26% 52%, ${warmColor}, transparent 72%)`,
          }}
        />
      )}
    </AbsoluteFill>
  );
};

export const TopChrome = ({globalFrame, totalFrames = 2880, actLabel = ''}) => {
  const progress = Math.min(1, Math.max(0, globalFrame / totalFrames));
  return (
    <>
      {/* 2px hairline timeline progress bar */}
      <div
        style={{
          position: 'absolute',
          top: 0,
          left: 0,
          width: `${progress * 100}%`,
          height: 3,
          background: `linear-gradient(90deg, ${COLORS.emerald}, ${COLORS.emeraldSoft})`,
          boxShadow: `0 0 12px ${COLORS.emerald}`,
          zIndex: 40,
        }}
      />
      {/* Minimal header strip (strictly above window y=88) */}
      <div
        style={{
          position: 'absolute',
          top: 26,
          left: 136,
          right: 136,
          height: 40,
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          zIndex: 30,
        }}
      >
        <div style={{display: 'flex', alignItems: 'center', gap: 12}}>
          <Img
            src={staticFile('assets/mark-white.png')}
            style={{height: 22, width: 'auto', opacity: 0.92}}
          />
          <span
            style={{
              fontFamily: FONTS.mono,
              fontSize: 16,
              letterSpacing: '0.06em',
              color: COLORS.text,
              opacity: 0.85,
            }}
          >
            fclm.kr
          </span>
        </div>
        {actLabel ? (
          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              gap: 8,
              padding: '6px 14px',
              borderRadius: 999,
              border: `1px solid ${COLORS.border}`,
              background: 'rgba(255,255,255,0.03)',
            }}
          >
            <div
              style={{
                width: 6,
                height: 6,
                borderRadius: 999,
                background: COLORS.emerald,
              }}
            />
            <span
              style={{
                fontFamily: FONTS.mono,
                fontSize: 12,
                letterSpacing: '0.1em',
                color: COLORS.emeraldSoft,
              }}
            >
              {actLabel}
            </span>
          </div>
        ) : null}
      </div>
    </>
  );
};

export const FloatingAppFrame = ({
  clip,
  keyframes,
  durationInFrames,
  highlight = null,
}) => {
  const f = useCurrentFrame();
  const frameW = 1648;
  const frameH = 820;

  const enter = sp(f, 0, SOFT_SPRING);
  const exitOpacity = lerp(f, durationInFrames - 10, durationInFrames, 1, 0, OUT);
  const enterY = (1 - enter) * 26;
  const enterScale = 0.965 + 0.035 * enter;
  const cam = computeCameraTransform(f, keyframes, frameW, frameH);

  // Subtle highlight ring inside video coordinate space (optional)
  const showHighlight =
    highlight && f >= highlight.from && f <= highlight.to;
  const hlAlpha = showHighlight
    ? Math.min(lerp(f, highlight.from, highlight.from + 12, 0, 1, OUT), lerp(f, highlight.to - 18, highlight.to, 1, 0, OUT))
    : 0;

  return (
    <div
      style={{
        position: 'absolute',
        left: (1920 - frameW) / 2,
        top: 90,
        width: frameW,
        height: frameH,
        perspective: 1800,
        opacity: Math.min(1, enter * 1.6) * exitOpacity,
      }}
    >
      <div
        style={{
          width: frameW,
          height: frameH,
          borderRadius: 20,
          overflow: 'hidden',
          background: COLORS.cardBg,
          border: `1px solid ${COLORS.border}`,
          boxShadow:
            '0 38px 90px -20px rgba(0,0,0,0.85), 0 0 0 1px rgba(255,255,255,0.03), 0 0 80px -30px rgba(34,197,94,0.22)',
          transform: `translateY(${enterY}px) scale(${enterScale}) rotateX(${cam.rx}deg) rotateY(${cam.ry}deg)`,
          transformOrigin: 'center center',
          position: 'relative',
        }}
      >
        {/* Inner camera-controlled viewport */}
        <div
          style={{
            width: frameW,
            height: frameH,
            transform: `scale(${cam.scale}) translate(${cam.tx}px, ${cam.ty}px)`,
            transformOrigin: 'center center',
            position: 'relative',
          }}
        >
          <OffthreadVideo
            muted
            src={staticFile(clip)}
            style={{
              width: frameW,
              height: frameH,
              objectFit: 'cover',
              display: 'block',
            }}
          />
          {showHighlight && (
            <div
              style={{
                position: 'absolute',
                left: highlight.x * frameW - highlight.w / 2,
                top: highlight.y * frameH - highlight.h / 2,
                width: highlight.w,
                height: highlight.h,
                borderRadius: highlight.radius ?? 14,
                border: `2.5px solid ${COLORS.emeraldSoft}`,
                boxShadow: `0 0 26px rgba(34,197,94,0.55), inset 0 0 16px rgba(34,197,94,0.16)`,
                opacity: hlAlpha,
                pointerEvents: 'none',
              }}
            />
          )}
        </div>
        {/* Crisp top inner glass specular highlight */}
        <div
          style={{
            position: 'absolute',
            top: 0,
            left: 0,
            right: 0,
            height: 1,
            background: 'linear-gradient(90deg, transparent, rgba(255,255,255,0.24), transparent)',
            pointerEvents: 'none',
          }}
        />
      </div>
    </div>
  );
};

export const BottomCaptionBar = ({
  step,
  title,
  sub,
  pill,
  pillColor = COLORS.emeraldSoft,
  durationInFrames,
}) => {
  const f = useCurrentFrame();
  const enter = sp(f, 4, SOFT_SPRING);
  const exitOpacity = lerp(f, durationInFrames - 10, durationInFrames, 1, 0, OUT);
  const slideY = (1 - enter) * 24;

  return (
    <div
      style={{
        position: 'absolute',
        left: 136,
        right: 136,
        top: 938,
        height: 98,
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'space-between',
        opacity: Math.min(1, enter * 1.4) * exitOpacity,
        zIndex: 30,
      }}
    >
      <div style={{display: 'flex', alignItems: 'center', gap: 22, overflow: 'hidden'}}>
        <span
          style={{
            fontFamily: FONTS.mono,
            fontSize: 22,
            color: COLORS.emerald,
            letterSpacing: '0.06em',
            padding: '8px 14px',
            borderRadius: 10,
            background: 'rgba(34,197,94,0.10)',
            border: '1px solid rgba(34,197,94,0.26)',
          }}
        >
          {step}
        </span>
        <div style={{display: 'flex', flexDirection: 'column', gap: 4, overflow: 'hidden'}}>
          <div style={{overflow: 'hidden'}}>
            <div
              style={{
                fontFamily: FONTS.display,
                fontWeight: 800,
                fontSize: 36,
                lineHeight: 1.15,
                letterSpacing: '-0.025em',
                color: COLORS.text,
                transform: `translateY(${slideY}px)`,
              }}
            >
              {title}
            </div>
          </div>
          {sub ? (
            <div
              style={{
                fontFamily: FONTS.body,
                fontSize: 19,
                color: COLORS.muted,
                letterSpacing: '-0.01em',
                transform: `translateY(${slideY * 0.6}px)`,
              }}
            >
              {sub}
            </div>
          ) : null}
        </div>
      </div>

      {pill ? (
        <div
          style={{
            padding: '12px 22px',
            borderRadius: 999,
            background: 'rgba(255,255,255,0.04)',
            border: '1px solid rgba(255,255,255,0.12)',
            display: 'flex',
            alignItems: 'center',
            gap: 10,
            transform: `translateY(${slideY * 0.7}px)`,
          }}
        >
          <span
            style={{
              width: 7,
              height: 7,
              borderRadius: 999,
              background: pillColor,
            }}
          />
          <span
            style={{
              fontFamily: FONTS.body,
              fontWeight: 700,
              fontSize: 19,
              color: pillColor,
              letterSpacing: '-0.01em',
            }}
          >
            {pill}
          </span>
        </div>
      ) : null}
    </div>
  );
};

export const KineticLine = ({
  text,
  accentWord = null,
  startFrame = 0,
  size = 86,
  color = COLORS.text,
  accentColor = COLORS.emeraldSoft,
  font = FONTS.display,
}) => {
  const f = useCurrentFrame();
  const progress = sp(f, startFrame, SOFT_SPRING);
  const y = (1 - progress) * (size * 1.15);
  const opacity = Math.min(1, progress * 1.8);

  const parts = accentWord && text.includes(accentWord) ? text.split(accentWord) : null;

  return (
    <div style={{overflow: 'hidden', padding: '6px 0'}}>
      <div
        style={{
          fontFamily: font,
          fontWeight: 800,
          fontSize: size,
          lineHeight: 1.12,
          letterSpacing: '-0.035em',
          color,
          transform: `translateY(${y}px)`,
          opacity,
          whiteSpace: 'pre',
        }}
      >
        {parts ? (
          <>
            {parts[0]}
            <span style={{color: accentColor}}>{accentWord}</span>
            {parts.slice(1).join(accentWord)}
          </>
        ) : (
          text
        )}
      </div>
    </div>
  );
};
