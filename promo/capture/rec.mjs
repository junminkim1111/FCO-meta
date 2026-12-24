// CDP 스크린캐스트로 프레임을 받아 타임스탬프대로 30fps mp4를 만든다
import fs from 'node:fs';
import {execFileSync} from 'node:child_process';
export async function recorder(page, dir, {w, h}) {
  fs.rmSync(dir, {recursive: true, force: true}); fs.mkdirSync(dir, {recursive: true});
  const cdp = await page.context().newCDPSession(page);
  const frames = []; const marks = [];
  cdp.on('Page.screencastFrame', async ({data, metadata, sessionId}) => {
    const file = `${dir}/${String(frames.length).padStart(6, '0')}.jpg`;
    fs.writeFileSync(file, Buffer.from(data, 'base64'));
    frames.push([file, metadata.timestamp]);
    await cdp.send('Page.screencastFrameAck', {sessionId}).catch(() => {});
  });
  await cdp.send('Page.startScreencast', {format: 'jpeg', quality: 92, maxWidth: w, maxHeight: h, everyNthFrame: 1});
  const t0 = Date.now() / 1000;
  return {
    mark(name) { marks.push([name, Date.now() / 1000 - t0]); console.log('mark', name, (Date.now() / 1000 - t0).toFixed(2)); },
    async stop(out) {
      await cdp.send('Page.stopScreencast');
      await new Promise((r) => setTimeout(r, 300));
      const start = frames[0][1];
      let list = '';
      frames.forEach(([f, t], i) => { const next = frames[i + 1]?.[1] ?? t + 0.5; list += `file '${f.split('/').pop()}'\nduration ${Math.max(0.001, next - t).toFixed(4)}\n`; });
      list += `file '${frames.at(-1)[0].split('/').pop()}'\n`;
      fs.writeFileSync(`${dir}/list.txt`, list);
      execFileSync('ffmpeg', ['-y', '-loglevel', 'error', '-f', 'concat', '-safe', '0', '-i', `${dir}/list.txt`, '-vf', 'fps=30,format=yuv420p', '-c:v', 'libx264', '-crf', '14', '-preset', 'medium', out]);
      const offset = start - (t0 + 0); // 스크린캐스트 시각과 Date.now 차이는 무시할 만하다
      const span = frames.at(-1)[1] - start;
      fs.writeFileSync(out.replace(/\.mp4$/, '.json'), JSON.stringify({frames: frames.length, seconds: span, fps: frames.length / span, firstFrameAt: start, marks}, null, 1));
      console.log('frames', frames.length, 'secs', span.toFixed(1), 'avg fps', (frames.length / span).toFixed(1));
    },
  };
}
// 가짜 마우스 커서 (헤드리스 화면에는 커서가 안 찍힌다)
export const CURSOR = `(() => { const c = document.createElement('div'); c.id = 'fake-cursor';
  c.innerHTML = '<svg width="28" height="28" viewBox="0 0 24 24"><path d="M4 2.5l15 8.6-6.6 1.6 3.9 6.9-2.6 1.5-3.9-6.9L5 19.5z" fill="#fff" stroke="#111" stroke-width="1.3" stroke-linejoin="round"/></svg>';
  Object.assign(c.style, {position: 'fixed', left: '0', top: '0', zIndex: 2147483647, pointerEvents: 'none', transform: 'translate(-100px,-100px)', transition: 'scale .12s', filter: 'drop-shadow(0 2px 4px rgba(0,0,0,.45))'});
  addEventListener('mousemove', (e) => { c.style.transform = 'translate(' + (e.clientX - 5) + 'px,' + (e.clientY - 3) + 'px)'; }, true);
  addEventListener('mousedown', () => { c.style.scale = '.82'; }, true); addEventListener('mouseup', () => { c.style.scale = '1'; }, true);
  document.documentElement.appendChild(c); })()`;
