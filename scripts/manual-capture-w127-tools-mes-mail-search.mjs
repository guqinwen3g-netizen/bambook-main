#!/usr/bin/env node
/**
 * Wave 127 实景互动动画课独立采集脚本（MEGA L105b · 7 合 1 — 全站 183 项任务收官）：
 * tools-mes-mail-search — 【业务员】全局搜索、订单附件、邮箱收发、业务工具与加工记录导出
 *
 * 覆盖 wiki/matrix/coverage.json 最后 7 项任务：
 *   1. search            （全局搜索单据与对象：订单号 / 客户名 / 采购号跳转）
 *   2. attachments       （订单详情「订单资料」上传有效 PDF、在线预览、下载字节与 SHA-256 校验）
 *   3. email-real-send   （智能邮箱配置账户、凭据验证绑定、发件确认与发送 email.server.send.begin / finish、
 *                         本地回环模拟客户回信后同步入箱 email.server.sync；严禁对外发送真实邮件！）
 *   4. tools-length      （业务工具：米 / 码 / 英寸 / 厘米长度换算）
 *   5. tools-calculators （业务工具：装箱体积、非整数箱数拦截、面料克重、纱线细度、月末汇率换算）
 *   6. mes-history       （历史加工记录：审批并交付第二家加工方/第二年份合同，实操加工方与交期年份筛选、状态页签与详情）
 *   7. mes-export        （导出加工记录：弹出确认框核对文件名与条数，确认触发「加工履行记录.csv」下载并校验内容）
 *
 * 安全与隔离：
 *   - 严禁触碰 :3001 与 :5432，全部使用随机空闲高端口与 os.tmpdir() 独立临时数据副本（createMistLocalRuntime）
 *   - 严禁对外发送真实邮件：通过 MIST_MAIL_ALLOWED_HOSTS=mail.loopback.example、
 *     MIST_MAIL_ALLOWED_RECIPIENT_DOMAINS=northwind.example 与进程内回环 MailTransport 完整走通
 *     MistMailService（凭据加密落盘、SMTP/IMAP 验证、email.server.send.begin/finish、email.server.sync），
 *     并在 capture.json 明确标注 loopback_only_no_external_send
 *   - 仅使用纯虚构域名（.example）与演示角色数据
 */
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { execFileSync, spawn } from 'node:child_process';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const resolvePrimaryRoot = () => {
  if (fs.existsSync(path.join(ROOT, 'node_modules/playwright/package.json'))) return ROOT;
  try {
    const commonDir = execFileSync('git', ['rev-parse', '--git-common-dir'], { cwd: ROOT, encoding: 'utf8' }).trim();
    return path.resolve(ROOT, commonDir, '..');
  } catch {
    return ROOT;
  }
};
const PRIMARY_ROOT = resolvePrimaryRoot();
const require = createRequire(path.join(PRIMARY_ROOT, 'package.json'));
const { chromium } = require('playwright');

const LESSON_DIR = 'tools-mes-mail-search';
const VIEWPORT = { width: 1440, height: 900 };
const TARGET_ORDER_CODE = 'SO-G-2026-018';
const TARGET_CUSTOMER_QUERY = 'Northwind';
const TARGET_CUSTOMER_NAME = 'Northwind Atelier';
const TARGET_PURCHASE_CODE = 'CG-G-2612-003';
const SECOND_PURCHASE_CODE = 'CG-G-2612-002';
const PDF_NAME = 'SO-G-2026-018-面料确认单.pdf';
const MAIL_ACCOUNT_ADDR = 'gu.yan@cloudweave.example';
const MAIL_ACCOUNT_NAME = '顾言工作邮箱';
const MAIL_HOST = 'mail.loopback.example';
const MAIL_PASS = 'LoopbackPass2026!';
const MAIL_TO = 'buyer@northwind.example';
const MAIL_SUBJECT = 'SO-G-2026-018 面料确认单请核对';
const MAIL_BODY = '您好，附件为订单 SO-G-2026-018 的面料确认单，请核对克重、幅宽与颜色要求后邮件回复确认，谢谢！';
const REPLY_SUBJECT = `Re: ${MAIL_SUBJECT}`;
const REPLY_BODY = '您好，已收到 SO-G-2026-018 面料确认单，克重与颜色参数核对无误，请按期安排大货生产。';

const APP_SOURCES = [
  'dev-ui-preview/mist-atelier/app',
  'components',
  'styles',
  'services',
  'server/src',
  'types.ts',
];

function softwareCommit() {
  const git = args => execFileSync('git', args, { cwd: ROOT, encoding: 'utf8' }).trim();
  if (process.env.MANUAL_ALLOW_HEAD !== '1') {
    const dirty = git(['status', '--porcelain', '--', ...APP_SOURCES]);
    if (dirty) {
      throw new Error('应用源码存在未提交改动，拒绝登记不准确的版本号：\n' + dirty);
    }
  }
  return git(['rev-parse', 'HEAD']);
}

const COMMIT = softwareCommit();

function buildValidPdfBuffer(title, lines) {
  const esc = s => String(s).replace(/\\/g, '\\\\').replace(/\(/g, '\\(').replace(/\)/g, '\\)');
  const contentOps = [
    'BT',
    '/F1 16 Tf',
    '54 740 Td',
    `(${esc(title)}) Tj`,
    '/F1 11 Tf',
    '0 -28 Td',
    ...lines.flatMap((line, i) => [i === 0 ? `(${esc(line)}) Tj` : '0 -18 Td', ...(i === 0 ? [] : [`(${esc(line)}) Tj`])]),
    'ET',
  ].join('\n');
  const objects = [
    '1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n',
    '2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n',
    '3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>\nendobj\n',
    '4 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>\nendobj\n',
    `5 0 obj\n<< /Length ${Buffer.byteLength(contentOps, 'utf8')} >>\nstream\n${contentOps}\nendstream\nendobj\n`,
  ];
  let pdf = '%PDF-1.4\n';
  const offsets = [0];
  for (const obj of objects) {
    offsets.push(Buffer.byteLength(pdf, 'utf8'));
    pdf += obj;
  }
  const xrefPos = Buffer.byteLength(pdf, 'utf8');
  pdf += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (let i = 1; i <= objects.length; i++) {
    pdf += `${String(offsets[i]).padStart(10, '0')} 00000 n \n`;
  }
  pdf += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xrefPos}\n%%EOF\n`;
  return Buffer.from(pdf, 'utf8');
}

function sha256(buf) {
  return createHash('sha256').update(buf).digest('hex');
}

async function getFreePort(exclude = new Set()) {
  for (let i = 0; i < 40; i++) {
    const port = await new Promise((resolve, reject) => {
      const srv = net.createServer();
      srv.unref();
      srv.on('error', reject);
      srv.listen(0, '127.0.0.1', () => {
        const addr = srv.address();
        srv.close(() => resolve(typeof addr === 'object' && addr ? addr.port : 0));
      });
    });
    if (port > 10000 && port !== 3001 && port !== 5432 && !exclude.has(port)) {
      exclude.add(port);
      return port;
    }
  }
  throw new Error('无法分配隔离随机高端口');
}

async function withIsolatedLocalStack(fn) {
  const SERVER_ROOT = path.join(ROOT, 'server');
  const used = new Set();
  const MIST_PORT = await getFreePort(used);
  const WEB_PORT = await getFreePort(used);
  const LOOPBACK_TOKEN = randomUUID();
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'w127-l105b-'));
  const credDir = path.join(tmpDir, 'mail-credentials');
  fs.mkdirSync(credDir, { recursive: true });
  let apiChild = null;
  let viteServer = null;

  try {
    console.log(`[stack] isolated local ports: MIST=${MIST_PORT} WEB=${WEB_PORT} tmpDir=${tmpDir}`);
    const serverReq = createRequire(path.join(SERVER_ROOT, 'package.json'));
    const tsxCli = serverReq.resolve('tsx/cli');

    const bootCode = `
import { createRequire } from 'node:module';
const serverRequire = createRequire(${JSON.stringify(path.join(SERVER_ROOT, 'package.json'))});
const express = serverRequire('express');
import { createMistLocalRuntime } from ${JSON.stringify(path.join(SERVER_ROOT, 'src/mist/local'))};
import { createMistServer } from ${JSON.stringify(path.join(SERVER_ROOT, 'src/mist/server'))};
import { composeMail, type MailTransport, type MailImapSession, type MailFolderInfo, type MailFetched } from ${JSON.stringify(path.join(SERVER_ROOT, 'src/mist/mail/transport'))};

const tmpDir = ${JSON.stringify(tmpDir)};
const MIST_PORT = ${MIST_PORT};
const MAIL_HOST = ${JSON.stringify(MAIL_HOST)};
const MAIL_PASS = ${JSON.stringify(MAIL_PASS)};
const LOOPBACK_TOKEN = ${JSON.stringify(LOOPBACK_TOKEN)};

type StoredMsg = { uid: number; seen: boolean; starred: boolean; raw: Buffer; messageId: string };
const mailboxes = new Map<string, StoredMsg[]>([
  ['INBOX', []],
  ['Sent', []],
  ['Archive', []],
  ['Trash', []],
]);
let nextUid = 1;
const sentOutbound: Array<{ from: string; to: string[]; size: number; messageId: string }> = [];

function extractMsgId(raw: Buffer): string {
  const txt = raw.toString('utf8');
  const m = txt.match(/^Message-ID:\\s*(<[^>]+>)/mi);
  return m ? m[1] : '';
}

function makeImapSession(): MailImapSession {
  let opened = 'INBOX';
  return {
    async folders(): Promise<MailFolderInfo[]> {
      return [
        { path: 'INBOX', attribs: [] },
        { path: 'Sent', attribs: ['\\\\Sent'] },
        { path: 'Archive', attribs: ['\\\\Archive'] },
        { path: 'Trash', attribs: ['\\\\Trash'] },
      ];
    },
    async open(folder: string) {
      opened = mailboxes.has(folder) ? folder : 'INBOX';
      const list = mailboxes.get(opened) || [];
      return { uidValidity: 1001, uidNext: (list.at(-1)?.uid || 0) + 1 };
    },
    async uidsAfter(afterUid: number) {
      return (mailboxes.get(opened) || []).map(m => m.uid).filter(u => u > afterUid).sort((a, b) => a - b);
    },
    async fetch(uids: number[]): Promise<MailFetched[]> {
      const set = new Set(uids);
      return (mailboxes.get(opened) || []).filter(m => set.has(m.uid)).map(m => ({
        uid: m.uid,
        seen: m.seen,
        starred: m.starred,
        raw: m.raw,
        size: m.raw.length,
      }));
    },
    async hasMessageId(messageId: string) {
      return (mailboxes.get(opened) || []).some(m => m.messageId === messageId);
    },
    async append(folder: string, raw: Buffer) {
      if (!mailboxes.has(folder)) mailboxes.set(folder, []);
      mailboxes.get(folder)!.push({ uid: nextUid++, seen: true, starred: false, raw: Buffer.from(raw), messageId: extractMsgId(raw) });
    },
    async close() {},
    async metadata(uids: number[]) {
      const set = new Set(uids);
      return (mailboxes.get(opened) || []).filter(m => set.has(m.uid)).map(m => ({ uid: m.uid, seen: m.seen, starred: m.starred }));
    },
    async updateFlag(uid: number, flag: 'read' | 'starred', value: boolean) {
      const msg = (mailboxes.get(opened) || []).find(m => m.uid === uid);
      if (!msg) return;
      if (flag === 'read') msg.seen = value;
      else msg.starred = value;
    },
    canMove: () => false,
    async searchMessageId(messageId: string) {
      return (mailboxes.get(opened) || []).filter(m => m.messageId === messageId).map(m => m.uid);
    },
  };
}

const loopbackTransport: MailTransport = {
  async imap(config, secret) {
    if (config.imapHost !== MAIL_HOST || secret.password !== MAIL_PASS) {
      throw Object.assign(new Error('IMAP authentication failed (loopback)'), { code: 'EAUTH' });
    }
    return makeImapSession();
  },
  async smtpVerify(config, secret) {
    if (config.smtpHost !== MAIL_HOST || secret.password !== MAIL_PASS) {
      throw Object.assign(new Error('SMTP authentication failed (loopback)'), { code: 'EAUTH' });
    }
  },
  async smtpSend(config, secret, _insecureTls, envelope, raw) {
    if (config.smtpHost !== MAIL_HOST || secret.password !== MAIL_PASS) {
      throw Object.assign(new Error('SMTP authentication failed (loopback)'), { code: 'EAUTH' });
    }
    const messageId = extractMsgId(raw);
    sentOutbound.push({ from: envelope.from, to: envelope.to, size: raw.length, messageId });
    return { response: '250 2.0.0 Ok: queued in local loopback', accepted: [...envelope.to], rejected: [] };
  },
};

async function start() {
  const local = createMistLocalRuntime({ directory: tmpDir });
  await local.ready;
  const mistApp = createMistServer(undefined, {
    local,
    mailTransport: loopbackTransport,
    mailResolve: async () => ['127.0.0.1'],
    mailReceive: { tickMs: 60_000 },
  });
  const wrapper = express();
  wrapper.use(express.json());
  wrapper.post('/__loopback/inject-reply', async (req, res) => {
    if (req.headers['x-loopback-token'] !== LOOPBACK_TOKEN) {
      res.status(403).json({ error: 'forbidden' });
      return;
    }
    const { fromName, fromAddress, toAddress, subject, text, inReplyTo } = req.body || {};
    const messageId = '<reply-' + Date.now() + '@northwind.example>';
    const raw = await composeMail({
      from: { name: String(fromName || 'Northwind Buyer'), address: String(fromAddress) },
      to: [String(toAddress)],
      cc: [],
      subject: String(subject),
      text: String(text),
      messageId,
      date: new Date(),
      inReplyTo: inReplyTo ? String(inReplyTo) : undefined,
      references: inReplyTo ? [String(inReplyTo)] : undefined,
      attachments: [],
    });
    mailboxes.get('INBOX')!.push({ uid: nextUid++, seen: false, starred: false, raw, messageId });
    res.json({ ok: true, messageId, sentOutboundCount: sentOutbound.length, sentOutbound });
  });
  wrapper.get('/__loopback/stats', (req, res) => {
    if (req.headers['x-loopback-token'] !== LOOPBACK_TOKEN) {
      res.status(403).json({ error: 'forbidden' });
      return;
    }
    res.json({
      sentOutbound,
      inboxCount: (mailboxes.get('INBOX') || []).length,
      sentFolderCount: (mailboxes.get('Sent') || []).length,
    });
  });
  wrapper.use(mistApp);
  const srv = wrapper.listen(MIST_PORT, '127.0.0.1', () => {
    console.log('[mist-loopback] ready on http://127.0.0.1:' + MIST_PORT);
  });
  const shutdown = () => {
    try { mistApp.locals.mailReceiver?.stop?.(); } catch {}
    try { mistApp.locals.mailStateWorker?.stop?.(); } catch {}
    srv.close(() => process.exit(0));
    setTimeout(() => process.exit(0), 1500).unref();
  };
  process.on('SIGTERM', shutdown);
  process.on('SIGINT', shutdown);
}
start().catch(err => { console.error(err); process.exit(1); });
`;
    const bootFile = path.join(tmpDir, 'boot-local.ts');
    fs.writeFileSync(bootFile, bootCode, 'utf8');

    apiChild = spawn(process.execPath, [tsxCli, bootFile], {
      cwd: SERVER_ROOT,
      env: {
        ...process.env,
        NODE_ENV: 'development',
        MIST_LOCAL_WORKSPACE: '1',
        MIST_MAIL_CREDENTIAL_DIR: credDir,
        MIST_MAIL_ALLOWED_HOSTS: MAIL_HOST,
        MIST_MAIL_ALLOWED_RECIPIENT_DOMAINS: 'northwind.example',
        MIST_MAIL_ALLOW_PUBLIC_HOSTS: '0',
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    apiChild.stdout.on('data', d => process.stdout.write(d));
    apiChild.stderr.on('data', d => process.stderr.write(d));

    for (let i = 0; i < 80; i++) {
      try {
        const r = await fetch(`http://127.0.0.1:${MIST_PORT}/api/health`);
        if (r.ok) break;
      } catch {}
      if (i === 79) throw new Error('隔离本地 Mist 服务启动超时');
      await new Promise(r => setTimeout(r, 250));
    }

    const prevCwd = process.cwd();
    process.chdir(ROOT);
    try {
      const { createServer } = await import(path.join(ROOT, 'node_modules/vite/dist/node/index.js'));
      viteServer = await createServer({
        root: ROOT,
        configFile: path.join(ROOT, 'vite.mist.config.ts'),
        server: {
          host: '127.0.0.1',
          port: WEB_PORT,
          strictPort: true,
          proxy: {
            '/api/mist': { target: `http://127.0.0.1:${MIST_PORT}`, changeOrigin: true, ws: true },
          },
        },
        define: {
          'import.meta.env.VITE_MIST_REFERENCE': JSON.stringify('false'),
          'import.meta.env.VITE_API_BASE_URL': JSON.stringify('/api'),
        },
      });
      await viteServer.listen();
      const base = `http://127.0.0.1:${WEB_PORT}`;
      console.log(`[w127-web] ready on ${base}`);
      await fn(base, { mistPort: MIST_PORT, loopbackToken: LOOPBACK_TOKEN, tmpDir });
    } finally {
      process.chdir(prevCwd);
    }
  } finally {
    try { await viteServer?.close(); } catch {}
    try { apiChild?.kill('SIGTERM'); } catch {}
    await new Promise(r => setTimeout(r, 500));
    try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch {}
    console.log('✓ 隔离本地服务与临时目录已彻底关闭并清理');
  }
}

async function waitAppReady(page) {
  await page.waitForSelector('.mist-nav-group', { timeout: 25000 }).catch(() => {});
  await page.waitForTimeout(350);
  for (let i = 0; i < 40; i++) {
    const busy = await page.evaluate(() => {
      const hasSkel = !!document.querySelector('.mist-skeleton, [aria-busy="true"]');
      const main = document.querySelector('main');
      const hasText = !!main && (main.textContent || '').trim().length > 10;
      return hasSkel || !hasText;
    });
    if (!busy) break;
    await page.waitForTimeout(200);
  }
  await page.evaluate(() => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r))));
  await page.waitForTimeout(280);
}

async function apiJson(page, url, init = {}) {
  return page.evaluate(async ({ url, init }) => {
    const r = await fetch(url, {
      credentials: 'include',
      ...init,
      headers: {
        'Content-Type': 'application/json',
        ...(init.headers || {}),
      },
    });
    const text = await r.text();
    let body = null;
    try { body = JSON.parse(text); } catch { body = { raw: text }; }
    return { status: r.status, body };
  }, { url, init });
}

async function switchProfile(page, base, profileId) {
  await page.goto(base, { waitUntil: 'domcontentloaded' });
  await page.waitForTimeout(400);
  const s0 = await apiJson(page, '/api/mist/session');
  if (s0.body?.mode !== 'local') {
    throw new Error(`预期 local 模式，实际为：${JSON.stringify(s0.body)}`);
  }
  const s1 = await apiJson(page, '/api/mist/session', {
    method: 'POST',
    body: JSON.stringify({ profileId }),
  });
  if (s1.status >= 400) throw new Error(`切换角色 ${profileId} 失败 (${s1.status}): ${JSON.stringify(s1.body)}`);
  await page.reload({ waitUntil: 'domcontentloaded' });
  await waitAppReady(page);
  return s1.body;
}

async function getDefaultWorkspace(page) {
  const res = await apiJson(page, '/api/mist/workspaces/default');
  if (res.status >= 400) throw new Error(`读取默认工作区失败: ${JSON.stringify(res)}`);
  return res.body.workspace;
}

async function postCommand(page, wsId, revision, command, extra = {}) {
  return apiJson(page, `/api/mist/workspaces/${encodeURIComponent(wsId)}/commands`, {
    method: 'POST',
    body: JSON.stringify({ requestId: randomUUID(), expectedRevision: revision, command, ...extra }),
  });
}

function clampTarget(box, label) {
  if (!box || box.width <= 0 || box.height <= 0) {
    throw new Error(`找不到目标框（${label}）：${JSON.stringify(box)}`);
  }
  const x = Math.max(0, Math.min(VIEWPORT.width - 1, Math.round(box.x)));
  const y = Math.max(0, Math.min(VIEWPORT.height - 1, Math.round(box.y)));
  const width = Math.max(1, Math.min(VIEWPORT.width - x, Math.round(box.width)));
  const height = Math.max(1, Math.min(VIEWPORT.height - y, Math.round(box.height)));
  return { x, y, width, height };
}

async function waitToastGone(page) {
  await page.locator('.mist-toast, .mist-notice-toast').first().waitFor({ state: 'hidden', timeout: 8000 }).catch(() => {});
  await page.waitForTimeout(180);
}

async function checkFloatingOverlap(page, box, label) {
  const hits = await page.evaluate(({ b }) => {
    const pill = document.querySelector('.mist-assistant-trigger, [aria-label*="小竹"], .mist-fab, .mist-xiaozhu-fab');
    if (!pill) return [];
    const pr = pill.getBoundingClientRect();
    if (pr.width === 0 || pr.height === 0) return [];
    const overlap = !(pr.right <= b.x || pr.left >= b.x + b.width || pr.bottom <= b.y || pr.top >= b.y + b.height);
    return overlap ? [{ pill: { x: Math.round(pr.x), y: Math.round(pr.y), w: Math.round(pr.width), h: Math.round(pr.height) }, target: b }] : [];
  }, { b: box });
  if (hits.length) {
    throw new Error(`${label} 与浮标重叠（阻断）：${JSON.stringify(hits[0])}`);
  }
}

async function waitForHitTarget(target, options = {}) {
  await target.waitFor({ state: 'visible', timeout: 20000 });
  if (!options.skipScroll) {
    await target.evaluate(el => {
      const r = el.getBoundingClientRect();
      if (r.top < 16 || r.left < 0 || r.bottom > innerHeight - 80 || r.right > innerWidth) {
        el.scrollIntoView({ block: 'center', inline: 'nearest' });
      }
    });
  }
  for (let i = 0; i < 40; i++) {
    const ok = await target.evaluate((el, skipScroll) => {
      if (document.querySelector('.mist-skeleton, [aria-busy="true"]')) return false;
      const r = el.getBoundingClientRect();
      if (r.width <= 0 || r.height <= 0) return false;
      if (!skipScroll && (r.top < 0 || r.left < 0 || r.bottom > innerHeight || r.right > innerWidth)) return false;
      const cx = Math.max(1, Math.min(innerWidth - 1, r.x + r.width / 2));
      const cy = Math.max(1, Math.min(innerHeight - 1, r.y + Math.min(r.height / 2, innerHeight - 1)));
      const hit = document.elementFromPoint(cx, cy);
      return (
        !!hit &&
        (hit === el ||
          el.contains(hit) ||
          hit.contains(el) ||
          !!hit.closest('label')?.contains(el) ||
          !!el.closest('label')?.contains(hit))
      );
    }, !!options.skipScroll);
    if (ok) return;
    await target.page().waitForTimeout(150);
  }
}

async function navItem(page, group, item) {
  const head = page.getByRole('button', { name: group, exact: true }).first();
  if ((await head.getAttribute('aria-expanded')) === 'false') {
    await head.click();
    await page.waitForTimeout(260);
  }
  const loc = page.locator('.mist-nav-group').filter({ has: head }).getByText(item, { exact: true }).first();
  const groupClosed = await loc.evaluate(el => {
    const grp = el.closest('.mist-nav-group');
    return !!grp && grp.getAttribute('data-closed') === 'true';
  }).catch(() => false);
  if (groupClosed) {
    await loc.evaluate(el => {
      const grp = el.closest('.mist-nav-group');
      const h = grp?.querySelector('.mist-nav-head');
      if (h instanceof HTMLElement) h.click();
    });
    await page.waitForTimeout(300);
  }
  return loc;
}

async function shot(page, file) {
  await page.evaluate(() => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r))));
  const png = (await page.screenshot({ type: 'png' })).toString('base64');
  const { webp, blank, minL, maxL } = await page.evaluate(async src => {
    const img = new Image();
    img.src = 'data:image/png;base64,' + src;
    await img.decode();
    const canvas = document.createElement('canvas');
    canvas.width = img.naturalWidth;
    canvas.height = img.naturalHeight;
    const ctx = canvas.getContext('2d');
    ctx.drawImage(img, 0, 0);
    const sample = ctx.getImageData(200, 200, 400, 400).data;
    let minL = 255, maxL = 0;
    for (let i = 0; i < sample.length; i += 400) {
      const l = 0.299 * sample[i] + 0.587 * sample[i + 1] + 0.114 * sample[i + 2];
      if (l < minL) minL = l;
      if (l > maxL) maxL = l;
    }
    return {
      webp: canvas.toDataURL('image/webp', 0.86).split(',')[1],
      blank: (maxL - minL) < 12,
      minL: Math.round(minL),
      maxL: Math.round(maxL),
    };
  }, png);
  if (blank) throw new Error(`截图疑似纯色空白帧（阻断）：${file}.webp (minL=${minL}, maxL=${maxL})`);
  const buf = Buffer.from(webp, 'base64');
  if (buf.length < 8192) throw new Error(`截图异常过小（阻断）：${file}.webp (${buf.length} bytes)`);
  fs.writeFileSync(file + '.webp', buf);
}

async function runStep(page, out, frames, index, label, locatorFn, actFn, options = {}) {
  const target = await locatorFn(page);
  await waitForHitTarget(target, options);
  await page.mouse.move(0, 0);
  if (!options.keepToast) await waitToastGone(page);
  await page.waitForTimeout(200);
  const rawBox = await target.boundingBox();
  const box = clampTarget(rawBox, label);
  if (!options.allowOverlap) await checkFloatingOverlap(page, box, label);
  const image = String(index).padStart(2, '0');
  await shot(page, path.join(out, image));
  frames.push({
    image: `${image}.webp`,
    target: box,
    ...(options.value !== undefined ? { value: options.value } : {}),
  });
  console.log(`[step ${image}] ${label} box=${JSON.stringify(box)}`);
  if (actFn) await actFn(target, page);
  await waitAppReady(page);
  if (options.afterMs) await page.waitForTimeout(options.afterMs);
}

async function readDownloadBuffer(download) {
  const stream = await download.createReadStream();
  const chunks = [];
  for await (const ch of stream) chunks.push(ch);
  return Buffer.concat(chunks);
}

async function main() {
  const out = path.join(ROOT, 'wiki/assets/lessons', LESSON_DIR);
  fs.rmSync(out, { recursive: true, force: true });
  fs.mkdirSync(out, { recursive: true });

  const pdfBytes = buildValidPdfBuffer('SO-G-2026-018 Fabric Spec Confirmation', [
    'Order: SO-G-2026-018',
    'Customer: Cedar & Crown',
    'Fabric: 180 g/m2 Combed Cotton Jersey, Width 168 cm',
    'Color: Natural Ecru / Slate Navy',
    'Inspection: Standard 4-point inspection before cutting',
  ]);
  const pdfSha = sha256(pdfBytes);

  const assertions = {
    emailTransportMode: 'loopback_only_no_external_send',
    emailNote: '仅使用进程内本地回环 MailTransport，绝未向公网或真实邮箱发送任何邮件。',
    search: {},
    attachments: { pdfName: PDF_NAME, uploadedBytes: pdfBytes.length, uploadedSha256: pdfSha },
    email: {},
    tools: {},
    mes: {},
    rbac: {},
    overflow1280: {},
  };

  await withIsolatedLocalStack(async (base, { mistPort, loopbackToken, tmpDir }) => {
    const pdfTmpPath = path.join(tmpDir, PDF_NAME);
    fs.writeFileSync(pdfTmpPath, pdfBytes);

    const browser = await chromium.launch({ headless: true });
    const errors = [];
    const frames = [];
    let step = 0;

    try {
      const context = await browser.newContext({ viewport: VIEWPORT, deviceScaleFactor: 2, acceptDownloads: true });
      const page = await context.newPage();
      page.on('pageerror', err => errors.push(err.message || String(err)));

      // 切换为业务员顾言（demo-sales）
      await switchProfile(page, base, 'demo-sales');
      const ws0 = await getDefaultWorkspace(page);
      const wsId = ws0.id;

      // ============================================================
      // 阶段 1：全局搜索单据与对象 (search) — Steps 1–7
      // ============================================================
      await runStep(
        page, out, frames, ++step, '点击侧栏搜索入口（Cmd/Ctrl+K）',
        p => p.getByRole('button', { name: /搜索/ }).first(),
        t => t.click(),
        { afterMs: 220 },
      );

      await runStep(
        page, out, frames, ++step, '在命令面板输入订单号 SO-G-2026-018',
        p => p.getByRole('dialog', { name: '搜索' }).locator('input').first(),
        async t => { await t.fill(TARGET_ORDER_CODE); await page.waitForTimeout(250); },
        { value: TARGET_ORDER_CODE },
      );

      await runStep(
        page, out, frames, ++step, '点击命中订单 SO-G-2026-018 跳转详情',
        p => p.getByRole('dialog', { name: '搜索' }).getByRole('option', { name: new RegExp(TARGET_ORDER_CODE) }).first(),
        t => t.click(),
        { afterMs: 350 },
      );
      if (!page.url().includes('orders/detail') && !page.url().includes(TARGET_ORDER_CODE)) {
        const heading = await page.locator('h1, .mist-h1, .mist-mono').allTextContents();
        if (!heading.some(h => h.includes(TARGET_ORDER_CODE))) throw new Error(`未跳转到 ${TARGET_ORDER_CODE} 详情页`);
      }
      assertions.search.orderJump = TARGET_ORDER_CODE;

      await runStep(
        page, out, frames, ++step, '再开搜索输入客户名并打开搜索结果页',
        p => p.getByRole('button', { name: /搜索/ }).first(),
        async t => {
          await t.click();
          const inp = page.getByRole('dialog', { name: '搜索' }).locator('input').first();
          await inp.fill(TARGET_CUSTOMER_QUERY);
          await page.waitForTimeout(250);
          await page.getByRole('dialog', { name: '搜索' }).getByRole('option', { name: /打开搜索结果页查看全部/ }).first().click();
        },
        { afterMs: 350 },
      );

      await runStep(
        page, out, frames, ++step, '搜索结果页点击「客户」页签筛选客户',
        p => p.locator('.mist-tabs button, [role="tab"]').filter({ hasText: '客户' }).first(),
        t => t.click(),
        { afterMs: 220 },
      );
      const custVisible = await page.getByText(TARGET_CUSTOMER_NAME, { exact: false }).first().isVisible();
      if (!custVisible) throw new Error(`搜索结果页客户页签未显示 ${TARGET_CUSTOMER_NAME}`);
      assertions.search.customerHit = TARGET_CUSTOMER_NAME;

      await runStep(
        page, out, frames, ++step, '搜索结果页输入采购号 CG-G-2612-003 并点击搜索',
        p => p.locator('[data-search-page-input]').first(),
        async t => {
          await t.fill(TARGET_PURCHASE_CODE);
          await page.locator('form').getByRole('button', { name: '搜索', exact: true }).click();
        },
        { value: TARGET_PURCHASE_CODE, afterMs: 260 },
      );

      await runStep(
        page, out, frames, ++step, '点击命中采购单 CG-G-2612-003 直达详情',
        p => p.getByRole('listitem').filter({ hasText: TARGET_PURCHASE_CODE }).getByRole('button').first(),
        t => t.click(),
        { afterMs: 350 },
      );
      if (!(await page.locator('body').innerText()).includes(TARGET_PURCHASE_CODE)) {
        throw new Error(`未跳转到采购单 ${TARGET_PURCHASE_CODE}`);
      }
      assertions.search.purchaseJump = TARGET_PURCHASE_CODE;

      // ============================================================
      // 阶段 2：订单详情上传与查看业务附件 (attachments) — Steps 8–13
      // ============================================================
      await page.goto(`${base}/?view=orders/detail&id=${encodeURIComponent(TARGET_ORDER_CODE)}`, { waitUntil: 'domcontentloaded' });
      await waitAppReady(page);

      const orderFilesCard = page.locator('section.mist-card, .mist-card').filter({ hasText: '订单资料' }).first();
      await orderFilesCard.scrollIntoViewIfNeeded();
      await page.waitForTimeout(260);

      await runStep(
        page, out, frames, ++step, '核对订单详情「订单资料」上传区',
        () => orderFilesCard.locator('.mist-upload, label').first(),
        async () => {
          await orderFilesCard.locator('input[type="file"]').setInputFiles(pdfTmpPath);
          await page.waitForSelector(`[data-file-row]:has-text("${PDF_NAME}"), [data-file-name]:has-text("${PDF_NAME}")`, { timeout: 15000 }).catch(async () => {
            await page.getByText(PDF_NAME, { exact: false }).first().waitFor({ state: 'visible', timeout: 15000 });
          });
        },
        { afterMs: 400 },
      );

      const wsAfterUpload = await getDefaultWorkspace(page);
      const targetOrder = wsAfterUpload.state.orders.find(o => o.code === TARGET_ORDER_CODE);
      const uploadedMeta = wsAfterUpload.state.files.find(f => f.name === PDF_NAME);
      if (!targetOrder?.fileIds?.includes(uploadedMeta?.id)) {
        throw new Error(`订单 ${TARGET_ORDER_CODE} fileIds 未写入上传 PDF: ${JSON.stringify(targetOrder?.fileIds)}`);
      }
      assertions.attachments.fileId = uploadedMeta.id;
      assertions.attachments.persistedInOrderFileIds = true;

      await runStep(
        page, out, frames, ++step, '核对「订单资料」已列出上传的 PDF 附件',
        () => orderFilesCard.locator(`[data-file-name="${uploadedMeta.id}"]`).first(),
        t => t.click(),
        { afterMs: 700 },
      );

      await page.locator('[data-file-preview] canvas').first().waitFor({ state: 'visible', timeout: 20000 });
      await runStep(
        page, out, frames, ++step, '在线预览 PDF 附件内容',
        p => p.locator('[data-file-preview] .mist-viewer-stage, [data-file-preview] .mist-viewer-h').first(),
        null,
        { skipScroll: true },
      );

      await runStep(
        page, out, frames, ++step, '关闭附件预览窗口',
        p => p.locator('[data-file-preview]').getByRole('button', { name: /关闭/ }).first(),
        t => t.click(),
        { afterMs: 260 },
      );

      const downloadPdfPromise = page.waitForEvent('download', { timeout: 15000 });
      await runStep(
        page, out, frames, ++step, '点击附件「下载」校验字节与摘要',
        () => orderFilesCard.getByText('下载', { exact: true }).first(),
        t => t.click(),
        { afterMs: 300 },
      );
      const pdfDl = await downloadPdfPromise;
      const pdfDlBytes = await readDownloadBuffer(pdfDl);
      const pdfDlSha = sha256(pdfDlBytes);
      if (pdfDlSha !== pdfSha) {
        throw new Error(`下载 PDF 摘要不一致：expected=${pdfSha} actual=${pdfDlSha}`);
      }
      assertions.attachments.downloadFilename = pdfDl.suggestedFilename();
      assertions.attachments.downloadBytes = pdfDlBytes.length;
      assertions.attachments.downloadSha256 = pdfDlSha;
      assertions.attachments.shaMatch = true;

      // ============================================================
      // 阶段 3：智能邮箱配置、发件与同步 (email-real-send, 仅本地回环) — Steps 14–25
      // ============================================================
      await runStep(
        page, out, frames, ++step, '打开左侧「我的事务 → 智能邮箱」',
        p => navItem(p, '我的事务', '智能邮箱'),
        t => t.click(),
        { afterMs: 350 },
      );

      await runStep(
        page, out, frames, ++step, '点击「邮箱账号」管理接入邮箱',
        p => p.locator('[data-ai-guide="emails.accounts"]').first(),
        t => t.click(),
        { afterMs: 300 },
      );

      await runStep(
        page, out, frames, ++step, '在邮箱账号抽屉点击「接入邮箱」',
        p => p.getByRole('dialog').getByRole('button', { name: '接入邮箱', exact: true }).first(),
        t => t.click(),
        { afterMs: 260 },
      );

      await runStep(
        page, out, frames, ++step, '选择「其他邮箱」展开 IMAP/SMTP 配置',
        p => p.getByRole('dialog').getByRole('button', { name: '其他邮箱', exact: true }).first(),
        t => t.click(),
        { afterMs: 220 },
      );

      await page.getByRole('dialog').getByLabel('邮箱地址').fill(MAIL_ACCOUNT_ADDR);
      await page.getByRole('dialog').getByLabel('密码或授权码').fill(MAIL_PASS);
      await page.getByRole('dialog').getByLabel('显示名称').fill(MAIL_ACCOUNT_NAME);
      await page.getByRole('dialog').getByLabel('IMAP 服务器').fill(MAIL_HOST);
      await page.getByRole('dialog').getByLabel('IMAP 端口').fill('993');
      await page.getByRole('dialog').getByLabel('IMAP 加密').selectOption('ssl');
      await page.getByRole('dialog').getByLabel('SMTP 服务器').fill(MAIL_HOST);
      await page.getByRole('dialog').getByLabel('SMTP 端口').fill('465');
      await page.getByRole('dialog').getByLabel('SMTP 加密').selectOption('ssl');

      await runStep(
        page, out, frames, ++step, '填写 IMAP/SMTP 参数并点击「保存并验证登录」',
        p => p.getByRole('dialog').getByRole('button', { name: '保存并验证登录', exact: true }).first(),
        t => t.click(),
        { afterMs: 900 },
      );

      // 确认已连接并关闭账号抽屉
      await page.getByRole('dialog').getByText(MAIL_ACCOUNT_NAME, { exact: true }).waitFor({ state: 'visible', timeout: 15000 });
      await runStep(
        page, out, frames, ++step, '核对邮箱已验证连接并关闭抽屉',
        p => p.getByRole('dialog').locator('[data-email-account]').filter({ hasText: MAIL_ACCOUNT_NAME }).first(),
        async () => {
          await page.getByRole('dialog').getByRole('button', { name: '关闭', exact: true }).last().click();
        },
        { afterMs: 300 },
      );
      const wsAfterMailBind = await getDefaultWorkspace(page);
      const realAcc = wsAfterMailBind.state.email.accounts.find(a => a.address === MAIL_ACCOUNT_ADDR);
      if (!realAcc?.credentialSet) throw new Error(`邮箱凭据绑定未成功落盘：${JSON.stringify(realAcc)}`);
      assertions.email.accountId = realAcc.id;
      assertions.email.credentialSet = true;

      await runStep(
        page, out, frames, ++step, '点击「写邮件」打开写信面板',
        p => p.locator('[data-ai-guide="emails.compose"]').first(),
        t => t.click(),
        { afterMs: 300 },
      );

      const senderSel = page.getByLabel('发件人');
      await senderSel.selectOption(`${realAcc.id}\n${MAIL_ACCOUNT_ADDR}`);
      await page.getByLabel('收件人').fill(MAIL_TO);
      await page.getByLabel('主题').fill(MAIL_SUBJECT);
      await page.getByLabel('正文').fill(MAIL_BODY);

      // 从公司文件挂载刚上传的 PDF
      await page.getByRole('button', { name: '公司文件', exact: true }).click();
      await page.waitForTimeout(220);
      await page.locator('.mist-mail-cfiles label').filter({ hasText: PDF_NAME }).first().click();
      await page.getByRole('button', { name: '完成', exact: true }).click();
      await page.waitForTimeout(220);

      await runStep(
        page, out, frames, ++step, '填写收件人、主题、正文与附件后点「发送」',
        p => p.locator('.mist-mail-cbar').getByRole('button', { name: '发送', exact: true }).first(),
        t => t.click(),
        { afterMs: 300 },
      );

      await runStep(
        page, out, frames, ++step, '在「确认发送」弹窗核对并确认投递',
        p => p.getByRole('dialog', { name: '确认发送' }).getByRole('button', { name: '确认发送', exact: true }).first(),
        t => t.click(),
        { afterMs: 900 },
      );

      const wsAfterSend = await getDefaultWorkspace(page);
      const sendRec = (wsAfterSend.state.email.sends || []).find(s => s.subject === MAIL_SUBJECT);
      if (!sendRec || sendRec.status !== 'sent') {
        throw new Error(`发件记录未达成 sent 状态：${JSON.stringify(sendRec)}`);
      }
      assertions.email.sendRecordId = sendRec.id;
      assertions.email.sendStatus = sendRec.status;
      assertions.email.sendMessageId = sendRec.messageId;

      await runStep(
        page, out, frames, ++step, '切换「已发送」文件夹核对发送记录',
        p => p.locator('.mist-mail-navitem').filter({ hasText: '已发送' }).first(),
        t => t.click(),
        { afterMs: 400 },
      );
      await page.locator('[data-mail-row]').filter({ hasText: MAIL_SUBJECT }).first().waitFor({ state: 'visible', timeout: 10000 });
      assertions.email.sentFolderVisible = true;

      // 通过本地回环注入一封模拟客户回信（绝不触碰公网）
      const injectRes = await fetch(`http://127.0.0.1:${mistPort}/__loopback/inject-reply`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-loopback-token': loopbackToken },
        body: JSON.stringify({
          fromName: 'Northwind Buyer',
          fromAddress: MAIL_TO,
          toAddress: MAIL_ACCOUNT_ADDR,
          subject: REPLY_SUBJECT,
          text: REPLY_BODY,
          inReplyTo: sendRec.messageId,
        }),
      });
      const injectBody = await injectRes.json();
      if (!injectRes.ok || !injectBody.ok) throw new Error(`注入本地回环回信失败: ${JSON.stringify(injectBody)}`);
      assertions.email.loopbackStatsBeforeSync = injectBody;

      await page.locator('.mist-mail-navitem').filter({ hasText: '收件箱' }).first().click();
      await waitAppReady(page);

      await runStep(
        page, out, frames, ++step, '回到「收件箱」点击「同步」拉取回信',
        p => p.locator('[data-ai-guide="emails.sync"]').first(),
        t => t.click(),
        { afterMs: 1200 },
      );

      await page.locator('[data-mail-row]').filter({ hasText: REPLY_SUBJECT }).first().waitFor({ state: 'visible', timeout: 15000 });
      await runStep(
        page, out, frames, ++step, '点开已同步的客户回信核对往返正文',
        p => p.locator('[data-mail-row]').filter({ hasText: REPLY_SUBJECT }).first(),
        t => t.click(),
        { afterMs: 400 },
      );
      if (!(await page.locator('.mist-mail-reader').innerText()).includes('核对无误')) {
        throw new Error('回信正文未在阅读区显示');
      }
      assertions.email.replySynced = true;

      // ============================================================
      // 阶段 4：业务工具 · 长度换算 (tools-length) — Steps 26–28
      // ============================================================
      await runStep(
        page, out, frames, ++step, '进入「管理与工具 → 业务工具」',
        p => navItem(p, '管理与工具', '业务工具'),
        t => t.click(),
        { afterMs: 350 },
      );

      const lengthCard = page.locator('.mist-card').filter({ hasText: '长度换算' }).first();
      await runStep(
        page, out, frames, ++step, '在「长度换算」输入 100 m 换算为 yd',
        () => lengthCard.getByLabel('原始长度'),
        async t => { await t.fill('100'); await page.waitForTimeout(200); },
        { value: '100', afterMs: 180 },
      );
      const lenYdText = await lengthCard.innerText();
      if (!lenYdText.includes('109.3613 yd')) throw new Error(`长度换算 m→yd 结果异常：${lenYdText}`);
      assertions.tools.mToYd = '100 m = 109.3613 yd';

      await runStep(
        page, out, frames, ++step, '切换为 36 in 换算为 cm',
        () => lengthCard.getByLabel('原单位'),
        async t => {
          await t.selectOption('in');
          await lengthCard.getByLabel('目标单位').selectOption('cm');
          await lengthCard.getByLabel('原始长度').fill('36');
        },
        { afterMs: 220 },
      );
      const lenCmText = await lengthCard.innerText();
      if (!lenCmText.includes('91.4400 cm')) throw new Error(`长度换算 in→cm 结果异常：${lenCmText}`);
      assertions.tools.inToCm = '36 in = 91.4400 cm';

      // ============================================================
      // 阶段 5：业务工具 · 常用计算器 (tools-calculators) — Steps 29–32
      // ============================================================
      const boxCard = page.locator('.mist-card').filter({ hasText: '装箱体积' }).first();
      await boxCard.getByLabel('外箱长 cm').fill('60');
      await boxCard.getByLabel('外箱宽 cm').fill('40');
      await boxCard.getByLabel('外箱高 cm').fill('50');
      await boxCard.getByLabel('箱数').fill('10');
      await boxCard.getByLabel('单箱毛重 kg').fill('18.5');
      await page.waitForTimeout(200);
      const boxText = await boxCard.innerText();
      if (!boxText.includes('0.1200 m³') || !boxText.includes('1.200 m³') || !boxText.includes('200.00 kg')) {
        throw new Error(`装箱体积计算结果异常：${boxText}`);
      }
      assertions.tools.cartonVolume = '60x40x50cm x10箱, 18.5kg/箱 => 0.1200 m³/箱, 1.200 m³, 185.00 kg, 空运体积重 200.00 kg';

      await runStep(
        page, out, frames, ++step, '核对「装箱体积」与空运体积重计算结果',
        () => boxCard.locator('.mist-summary, .mist-card-body').first(),
        null,
      );

      await runStep(
        page, out, frames, ++step, '输入非整数箱数 2.5 验证拦截提示',
        () => boxCard.getByLabel('箱数'),
        async t => { await t.fill('2.5'); await page.waitForTimeout(200); },
        { value: '2.5', afterMs: 200 },
      );
      if (!(await boxCard.innerText()).includes('填写长宽高与整数箱数')) {
        throw new Error('非整数箱数未触发拦截提示');
      }
      assertions.tools.nonIntegerCartonBlocked = true;
      await boxCard.getByLabel('箱数').fill('10');

      const gsmCard = page.locator('.mist-card').filter({ hasText: '面料克重换算' }).first();
      await runStep(
        page, out, frames, ++step, '在「面料克重换算」输入 180 g/m²',
        () => gsmCard.getByLabel('克重 g/m²'),
        async t => { await t.fill('180'); await page.waitForTimeout(200); },
        { value: '180', afterMs: 200 },
      );
      const gsmText = await gsmCard.innerText();
      if (!gsmText.includes('5.31 oz/yd²')) throw new Error(`面料克重换算异常：${gsmText}`);
      assertions.tools.gsmConvert = '180.0 g/m² ≈ 5.31 oz/yd²';

      const yarnCard = page.locator('.mist-card').filter({ hasText: '纱线细度换算' }).first();
      await yarnCard.getByLabel('纱线细度', { exact: true }).fill('40');
      const fxCard = page.locator('.mist-card').filter({ hasText: '汇率换算' }).first();
      if (await fxCard.isVisible().catch(() => false)) {
        await fxCard.getByLabel('外币金额', { exact: true }).fill('1000');
        await fxCard.getByLabel('外币币种', { exact: true }).selectOption('USD');
      }
      await page.waitForTimeout(200);
      await runStep(
        page, out, frames, ++step, '核对「纱线细度换算」与「汇率换算」',
        () => yarnCard.locator('.mist-summary, .mist-card-body').first(),
        null,
      );
      assertions.tools.yarnConvert = (await yarnCard.innerText()).replace(/\s+/g, ' ').trim();
      assertions.tools.fxConvert = (await fxCard.isVisible().catch(() => false)) ? (await fxCard.innerText()).replace(/\s+/g, ' ').trim() : 'N/A';

      // ============================================================
      // 阶段 6：历史加工记录 (mes-history) — 准备第二家加工方/第二年份 + Steps 33–35
      // ============================================================
      // 通过真实业务命令走通 CG-G-2612-002（远山服装 · 2027-01-29 · 800 件）：
      // 提交 → 主管手写签批 → 发出与确认 → 尺码计划/产前样/QC → 放行/完工/大货终检 → 交付 800 件
      const mustCmdLocal = async (label, type, payload, extra = {}) => {
        const curWs = await getDefaultWorkspace(page);
        const r = await postCommand(page, wsId, curWs.revision, { type, payload }, extra);
        if (r.status >= 400) throw new Error(`${label} 失败 (${r.status}): ${JSON.stringify(r.body)}`);
        return r.body?.receipt?.result || r.body?.result || {};
      };
      const isoPrep = new Date().toISOString();
      const prepDay = '2026-12-19';
      let wsPrep = await getDefaultWorkspace(page);
      const secondPo = wsPrep.state.fulfillment.purchases.find(p => p.code === SECOND_PURCHASE_CODE);
      if (!secondPo) throw new Error(`找不到第二份加工合同 ${SECOND_PURCHASE_CODE}`);
      await mustCmdLocal(`提交 ${SECOND_PURCHASE_CODE}`, 'fulfillment.procurement.submit', { id: secondPo.id });

      await switchProfile(page, base, 'demo-reviewer');
      await mustCmdLocal(
        `批准 ${SECOND_PURCHASE_CODE}`,
        'fulfillment.procurement.decide',
        { id: secondPo.id, decision: 'approved', note: '加工价格与 2027 年交期核对无误，同意委外加工。' },
        {
          signature: {
            svg: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="52.0 40.0 120.5 64.0" width="120.5" height="64.0" fill="none" stroke="#0E1A21" stroke-linecap="round" stroke-linejoin="round"><path d="M60.0 90.0Q72.4 60.2 88.1 75.3" stroke-width="2.70"/><path d="M88.1 75.3Q104.0 90.5 120.6 66.0" stroke-width="1.94"/><circle cx="160.5" cy="56.0" r="1.35" fill="#0E1A21"/></svg>',
          },
        },
      );

      await switchProfile(page, base, 'demo-sales');
      await mustCmdLocal(`登记发出 ${SECOND_PURCHASE_CODE}`, 'fulfillment.procurement.send', { id: secondPo.id, at: isoPrep, evidence: '已邮件发送远山服装', fileIds: [] });
      await mustCmdLocal(`登记确认 ${SECOND_PURCHASE_CODE}`, 'fulfillment.procurement.confirm', { id: secondPo.id, at: isoPrep, confirmedDue: secondPo.due, evidence: '远山服装邮件回签确认', fileIds: [] });

      wsPrep = await getDefaultWorkspace(page);
      const secondProd = wsPrep.state.productions.find(p => p.sourcePurchaseId === secondPo.id && !p.closed);
      if (!secondProd) throw new Error(`批准 ${SECOND_PURCHASE_CODE} 后未生成生产分支`);
      const sizes800 = [{ size: 'M', quantity: 400 }, { size: 'L', quantity: 400 }];
      await mustCmdLocal('设置生产尺码', 'fulfillment.production.plan', { productionId: secondProd.id, sizes: sizes800 });
      const ppSource = { kind: 'orderLine', orderId: secondPo.orderId, lineId: secondPo.lineId, productionId: secondProd.id };
      const ppSample = await mustCmdLocal('登记产前样', 'fulfillment.samples.create', {
        name: '远山加工单产前样', category: '成衣', form: '实物', quantity: 1, unit: '件', size: 'M', color: '藏青', location: '样品间 A-1', source: ppSource, role: 'pp', note: '加工产前样', fileIds: [],
      });
      const ppQc = await mustCmdLocal('发起产前样 QC', 'fulfillment.qc.request', {
        source: ppSource, domain: 'garment', kind: 'sample', sampleId: ppSample.id, factory: secondPo.supplier, location: '车间', contact: '陈师傅', due: prepDay,
      });

      await switchProfile(page, base, 'demo-qc');
      await mustCmdLocal('认领产前样 QC', 'fulfillment.qc.claim', { id: ppQc.id, domain: 'garment' });
      await mustCmdLocal('提交产前样 QC 报告', 'fulfillment.qc.report', {
        id: ppQc.id, domain: 'garment', result: 'pass', report: 'QC-PP-2612', opinion: '产前样版型与做工符合标准。',
        measurements: [{ point: '胸围', standard: 102, actual: 102, tolerance: 1 }],
        sizeChecks: [{ size: 'M', inspected: 1, result: 'pass', evidence: '核对无误' }],
        fileIds: [], reviewedAt: isoPrep,
      });

      await switchProfile(page, base, 'demo-sales');
      await mustCmdLocal('确认产前样', 'fulfillment.qc.confirm', { id: ppQc.id, result: 'approved', note: '确认产前样合格，准予开产' });
      await mustCmdLocal('继续开产', 'fulfillment.qc.continue', { id: ppQc.id, note: '核对报告后放行开产' });
      await mustCmdLocal('放行生产', 'fulfillment.production.release', { productionId: secondProd.id, note: '产前样合格，正式放行' });
      await mustCmdLocal('完工点数', 'fulfillment.production.complete', {
        productionId: secondProd.id, quantity: secondPo.quantity, sizeQuantities: sizes800, date: prepDay, evidence: '工厂完工点数 800 件，待终检', fileIds: [],
      });
      const finQc = await mustCmdLocal('发起大货终检', 'fulfillment.qc.request', {
        source: ppSource, domain: 'garment', kind: 'production', factory: secondPo.supplier, location: '车间', contact: '陈师傅', due: prepDay,
      });

      await switchProfile(page, base, 'demo-qc');
      await mustCmdLocal('认领大货终检', 'fulfillment.qc.claim', { id: finQc.id, domain: 'garment' });
      await mustCmdLocal('提交大货终检报告', 'fulfillment.qc.report', {
        id: finQc.id, domain: 'garment', result: 'pass', report: 'QC-FIN-2612', opinion: '大货尾检 800 件合格，准予交付。',
        measurements: [{ point: '胸围', standard: 102, actual: 102.2, tolerance: 1 }],
        sizeChecks: [{ size: 'M', inspected: 40, result: 'pass', evidence: '抽检合格' }, { size: 'L', inspected: 40, result: 'pass', evidence: '抽检合格' }],
        fileIds: [], reviewedAt: isoPrep,
      });

      await switchProfile(page, base, 'demo-warehouse');
      await mustCmdLocal(`登记交付 ${SECOND_PURCHASE_CODE}`, 'fulfillment.procurement.receive', {
        id: secondPo.id, quantity: secondPo.quantity, rejected: 0, destination: 'supplier', location: '成衣成品仓', date: prepDay, evidence: '送货单 SH-2026-1219（清点 800 件合格）', fileIds: [],
      });
      await switchProfile(page, base, 'demo-sales');
      assertions.mes.preparedSecondContract = { code: SECOND_PURCHASE_CODE, supplier: secondPo.supplier, due: secondPo.due, delivered: secondPo.quantity };

      const mesTable = page.locator('[role="table"][aria-label="历史加工记录"]').first();
      const mesRows = mesTable.locator('.mist-tr:not(.mist-tr-empty)');
      await page.goto(`${base}/?view=mes`, { waitUntil: 'domcontentloaded' });
      await waitAppReady(page);
      await mesRows.first().waitFor({ state: 'visible', timeout: 15000 });
      await runStep(
        page, out, frames, ++step, '打开「历史加工记录」核对两家加工方与两年份合同',
        () => mesTable,
        null,
        { afterMs: 250 },
      );

      // 断言「加工方」和「交期年份」自定义 Dropdown 筛选器真实可见
      const supplierChip = page.locator('button.mist-chip').filter({ hasText: '加工方' }).first();
      const yearChip = page.locator('button.mist-chip').filter({ hasText: '交期年份' }).first();
      await supplierChip.waitFor({ state: 'visible', timeout: 10000 });
      await yearChip.waitFor({ state: 'visible', timeout: 10000 });
      assertions.mes.supplierFilterVisible = true;
      assertions.mes.yearFilterVisible = true;

      await runStep(
        page, out, frames, ++step, '按加工方筛选「远山服装」',
        () => supplierChip,
        async t => {
          await t.click();
          await page.getByRole('menuitemradio', { name: '远山服装', exact: true }).click();
          await page.waitForTimeout(250);
        },
        { afterMs: 250 },
      );
      const filteredSupplierRows = await mesRows.count();
      if (filteredSupplierRows !== 1) throw new Error(`按远山服装筛选应为 1 行，实际 ${filteredSupplierRows}`);
      await supplierChip.click();
      await page.getByRole('menuitemradio', { name: '全部加工方', exact: true }).click();
      await page.waitForTimeout(200);

      await runStep(
        page, out, frames, ++step, '按交期年份筛选「2026 年」',
        () => yearChip,
        async t => {
          await t.click();
          await page.getByRole('menuitemradio', { name: '2026 年', exact: true }).click();
          await page.waitForTimeout(250);
        },
        { afterMs: 250 },
      );
      const filteredYearRows = await mesRows.count();
      if (filteredYearRows !== 1) throw new Error(`按 2026 年筛选应为 1 行，实际 ${filteredYearRows}`);
      await yearChip.click();
      await page.getByRole('menuitemradio', { name: '全部年份', exact: true }).click();
      await page.waitForTimeout(200);

      await runStep(
        page, out, frames, ++step, '切换「已交付」状态页签核对实际交付',
        p => p.locator('.mist-pipeline button').filter({ hasText: '已交付' }).first(),
        t => t.click(),
        { afterMs: 260 },
      );

      await runStep(
        page, out, frames, ++step, '点开已交付加工合同查看交付详情',
        () => mesRows.filter({ hasText: SECOND_PURCHASE_CODE }).first(),
        t => t.click(),
        { afterMs: 320 },
      );
      if (!(await page.locator(`[data-mes-detail="${secondPo.id}"]`).innerText()).includes('800 / 800')) {
        throw new Error('加工记录详情未显示 800 / 800 实际交付');
      }

      // ============================================================
      // 阶段 7：导出加工记录 (mes-export) — Steps 37–39 + result.webp
      // ============================================================
      await page.locator('.mist-pipeline button').filter({ hasText: '全部合同' }).first().click();
      await page.waitForTimeout(260);

      await runStep(
        page, out, frames, ++step, '在「全部合同」视图点击右上角「导出」',
        p => p.getByRole('button', { name: '导出', exact: true }).first(),
        t => t.click(),
        { afterMs: 300 },
      );

      const exportDialog = page.getByRole('dialog', { name: '确认导出' });
      const exportDialogText = await exportDialog.innerText();
      if (!exportDialogText.includes('加工履行记录.csv') || !exportDialogText.includes('2')) {
        throw new Error(`导出确认框缺少文件名或条数：${exportDialogText}`);
      }
      assertions.mes.exportDialogText = exportDialogText.replace(/\s+/g, ' ').trim();

      const csvDownloadPromise = page.waitForEvent('download', { timeout: 15000 });
      await runStep(
        page, out, frames, ++step, '确认导出并触发「加工履行记录.csv」下载',
        () => exportDialog.getByRole('button', { name: '导出', exact: true }).first(),
        t => t.click(),
        { afterMs: 400 },
      );
      const csvDl = await csvDownloadPromise;
      const csvBytes = await readDownloadBuffer(csvDl);
      const csvText = csvBytes.toString('utf8');
      if (!csvText.includes(SECOND_PURCHASE_CODE) || !csvText.includes(TARGET_PURCHASE_CODE)) {
        throw new Error(`导出 CSV 缺少合同编号：${csvText}`);
      }
      assertions.mes.exportFilename = csvDl.suggestedFilename();
      assertions.mes.exportBytes = csvBytes.length;
      assertions.mes.exportSha256 = sha256(csvBytes);
      assertions.mes.exportRowCount = csvText.trim().split(/\r?\n/).length - 1;

      // 捕获最终结果帧 result.webp（全部合同列表 + 加工方/年份筛选 + 已交付详情）
      await mesRows.filter({ hasText: SECOND_PURCHASE_CODE }).first().click();
      await waitAppReady(page);
      await waitToastGone(page);
      await shot(page, path.join(out, 'result'));
      console.log(`[result] result.webp captured (total steps=${frames.length})`);

      // ============================================================
      // 1280px 水平溢出检查
      // ============================================================
      await page.setViewportSize({ width: 1280, height: 800 });
      for (const viewKey of ['search', 'emails', 'business-tools', 'mes']) {
        const query = viewKey === 'search' ? `view=search&section=${encodeURIComponent(TARGET_ORDER_CODE)}` : `view=${viewKey}`;
        await page.goto(`${base}/?${query}`, { waitUntil: 'domcontentloaded' });
        await waitAppReady(page);
        const overflow = await page.evaluate(() => Math.max(0, document.documentElement.scrollWidth - window.innerWidth));
        assertions.overflow1280[viewKey] = overflow;
      }

      // ============================================================
      // 5 角色反向 RBAC 矩阵核验
      // ============================================================
      const roles = ['demo-sales', 'demo-reviewer', 'demo-qc', 'demo-warehouse', 'demo-finance', 'demo-admin'];
      for (const profileId of roles) {
        await switchProfile(page, base, profileId);
        const wsCheck = await getDefaultWorkspace(page);
        const emailSaveAttempt = await postCommand(page, wsId, wsCheck.revision, {
          type: 'email.account.save',
          payload: {
            input: {
              address: `probe-${profileId}@cloudweave.example`,
              displayName: `Probe ${profileId}`,
              kind: 'personal',
              memberIds: [],
              aliases: [],
              signature: '',
              transport: { imapHost: MAIL_HOST, imapPort: 993, imapSecure: true, smtpHost: MAIL_HOST, smtpPort: 465, smtpSecure: true, username: `probe-${profileId}@cloudweave.example` },
            },
          },
        });
        const wsCheck2 = await getDefaultWorkspace(page);
        const orderAttachAttempt = await postCommand(page, wsId, wsCheck2.revision, {
          type: 'order.files.add',
          payload: { orderId: TARGET_ORDER_CODE, fileIds: [uploadedMeta.id] },
        });
        assertions.rbac[profileId] = {
          emailAccountSaveStatus: emailSaveAttempt.status,
          orderFilesAddStatus: orderAttachAttempt.status,
        };
      }
      // 确认无权角色均返回 403
      for (const forbiddenRole of ['demo-qc', 'demo-warehouse', 'demo-finance', 'demo-admin']) {
        const entry = assertions.rbac[forbiddenRole];
        if (entry.emailAccountSaveStatus !== 403 || entry.orderFilesAddStatus !== 403) {
          throw new Error(`RBAC 异常：${forbiddenRole} 越权未返回 403：${JSON.stringify(entry)}`);
        }
      }

      const loopbackStatsRes = await fetch(`http://127.0.0.1:${mistPort}/__loopback/stats`, {
        headers: { 'x-loopback-token': loopbackToken },
      });
      assertions.email.loopbackFinalStats = await loopbackStatsRes.json();

      if (errors.length) {
        throw new Error(`页面发生未捕获脚本错误（阻断）：\n${errors.join('\n')}`);
      }

      const captureJson = {
        lessonId: 'tutorial-tools-mes-mail-search',
        viewport: VIEWPORT,
        frames,
        result: 'result.webp',
        provenance: {
          softwareCommit: COMMIT,
          capturedAt: new Date().toISOString(),
        },
        assertions,
      };
      fs.writeFileSync(path.join(out, 'capture.json'), JSON.stringify(captureJson, null, 2) + '\n', 'utf8');
      console.log(`DONE: ${frames.length} steps + result.webp written to wiki/assets/lessons/${LESSON_DIR}`);
      console.log('ASSERTIONS:', JSON.stringify(assertions, null, 2));
    } finally {
      await browser.close();
    }
  });
}

main().catch(err => {
  console.error(err);
  process.exit(1);
});
