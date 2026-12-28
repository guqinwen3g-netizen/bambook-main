import {expect,it} from 'vitest';
import {renderManualFigure} from './manual-media.mjs';

it('shows a still frame and explicit playback for real UI GIF demonstrations',()=>{
 const html=renderManualFigure(' src="assets/production/release.gif" alt="放行开产"');
 expect(html).toContain('src="assets/production/release-poster.png"');
 expect(html).toContain('data-animation="assets/production/release.gif"');
 expect(html).toContain('aria-pressed="false"');
 expect(html).toContain('播放操作演示');
});
it('keeps screenshots as images without inventing an animation or poster',()=>{
 const html=renderManualFigure(' src="assets/production/screen.png" alt="生产单"');
 expect(html).toContain('src="assets/production/screen.png"');
 expect(html).not.toContain('data-animation');
});
it('Z1-01 P0: strips raw event handlers and rejects dangerous schemes regardless of quoting or missing src',()=>{
 const noSrc=renderManualFigure(' alt="提示" onerror="alert(1)" onload="alert(2)"');
 expect(noSrc).not.toContain('onerror');
 expect(noSrc).not.toContain('onload');
 expect(noSrc).not.toContain('alert(');

 const singleQuoted=renderManualFigure(" src='assets/demo/pic.png' alt='示意图' onerror='alert(1)'");
 expect(singleQuoted).toContain('src="assets/demo/pic.png"');
 expect(singleQuoted).not.toContain('onerror');

 for (const bad of [
  ' src="javascript:alert(1)" alt="x"',
  " src='vbscript:msgbox(1)' alt='x'",
  ' src="data:text/html,<script>alert(1)</script>" alt="x"',
  ' src="  java\tscript:alert(1)" alt="x"',
 ]) {
  const html=renderManualFigure(bad);
  expect(html).not.toMatch(/src=/i);
  expect(html).not.toContain('javascript:');
  expect(html).not.toContain('vbscript:');
  expect(html).not.toContain('data:text/html');
 }
});
