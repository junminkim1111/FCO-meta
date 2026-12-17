bot-avatars 0.2.2 (MIT, Jakub Antalik) — React 없이 쓰려고 src/의 엔진·그리기(engine, draw, plastic, ticker, color, shapes, presets)만 esbuild로 묶음.
원본: github.com/Jakubantalik/Libraries.dev packages/bot-avatars (커밋 9194b0e). BotAvatar.tsx(React 껍데기)는 빼고 static/bot-avatar.js가 같은 일을 DOM으로 한다.
https://libraries.dev/bots
산타 모자(hat: "santa")는 FCLM이 wear.ts에 추가한 것 — fclm-santa-hat.patch를 원본 커밋에 적용한 뒤 같은 방식으로 다시 묶는다.
