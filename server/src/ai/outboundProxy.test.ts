import { createServer, type Server } from 'node:http';
import { connect, type Socket } from 'node:net';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Agent, fetch as undiciFetch } from 'undici';
import {
  AI_PINNED_AGENT_MAX_HOSTS,
  AI_PINNED_AGENT_TTL_MS,
  aiFetch,
  assertSafeProductionOutboundUrl,
  closeAiOutboundAgents,
  createPinnedLookup,
  setAiOutboundDnsLookupForTests,
  type DnsLookupAll,
} from './outboundProxy';

const servers: Server[] = [];
const sockets = new Set<Socket>();

async function listen(server: Server) {
  servers.push(server);
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  return (server.address() as { port: number }).port;
}

afterEach(async () => {
  setAiOutboundDnsLookupForTests(null);
  await closeAiOutboundAgents();
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  for (const socket of sockets) socket.destroy();
  sockets.clear();
  await Promise.all(servers.splice(0).map(server => new Promise<void>(resolve => server.close(() => resolve()))));
});

describe('aiFetch SSRF, redirect, and production DNS protection (P1-3)', () => {
  it.each([301, 302, 307, 308])('blocks HTTP %i redirect on direct aiFetch without contacting the redirect target or leaking Bearer token', async (statusCode) => {
    let targetHits = 0;
    let leakedAuth: string | undefined;
    const target = createServer((req, res) => {
      targetHits++;
      leakedAuth = req.headers.authorization;
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end('{"secret":"metadata"}');
    });
    const targetPort = await listen(target);

    const maliciousGateway = createServer((_req, res) => {
      res.writeHead(statusCode, { Location: `http://127.0.0.1:${targetPort}/latest/meta-data` });
      res.end();
    });
    const gatewayPort = await listen(maliciousGateway);

    // Even if a caller attempts to pass redirect: 'follow', aiFetch must force redirect: 'error'.
    await expect(aiFetch(`http://127.0.0.1:${gatewayPort}/v1/chat/completions`, {
      method: 'POST',
      redirect: 'follow',
      headers: { Authorization: 'Bearer sk-never-leak-token' },
      body: '{}',
    })).rejects.toThrow();

    expect(targetHits).toBe(0);
    expect(leakedAuth).toBeUndefined();
  });

  it('blocks 307 redirect on proxied OpenAI requests without following to internal target', async () => {
    let targetHits = 0;
    const internalTarget = createServer((_req, res) => {
      targetHits++;
      res.writeHead(200);
      res.end('internal');
    });
    const targetPort = await listen(internalTarget);

    const upstream = createServer((_req, res) => {
      res.writeHead(307, { Location: `http://127.0.0.1:${targetPort}/steal` });
      res.end();
    });
    const upstreamPort = await listen(upstream);

    const proxy = createServer();
    proxy.on('connect', (_request, client, head) => {
      sockets.add(client);
      const remote = connect(upstreamPort, '127.0.0.1', () => {
        client.write('HTTP/1.1 200 Connection Established\r\n\r\n');
        if (head.length) remote.write(head);
        client.pipe(remote);
        remote.pipe(client);
      });
      sockets.add(remote);
      remote.on('error', () => client.destroy());
      client.on('error', () => remote.destroy());
    });
    const proxyPort = await listen(proxy);
    vi.stubEnv('BAMBOOK_AI_HTTPS_PROXY', `http://127.0.0.1:${proxyPort}`);

    await expect(aiFetch('http://api.openai.com/v1/chat/completions', {
      method: 'POST',
      redirect: 'follow',
      headers: { Authorization: 'Bearer sk-proxy-secret' },
      body: '{}',
    })).rejects.toThrow();
    expect(targetHits).toBe(0);
  });

  it.each([
    ['loopback IPv4', [{ address: '127.0.0.1', family: 4 }]],
    ['RFC1918 10/8', [{ address: '10.0.0.5', family: 4 }]],
    ['RFC1918 172.16/12', [{ address: '172.16.0.1', family: 4 }]],
    ['RFC1918 192.168/16', [{ address: '192.168.1.10', family: 4 }]],
    ['Tencent metadata 169.254.0.23', [{ address: '169.254.0.23', family: 4 }]],
    ['AWS/GCP metadata 169.254.169.254', [{ address: '169.254.169.254', family: 4 }]],
    ['Alibaba CGNAT metadata 100.100.100.200', [{ address: '100.100.100.200', family: 4 }]],
    ['IPv6 loopback', [{ address: '::1', family: 6 }]],
    ['IPv6 ULA', [{ address: 'fd00:ec2::254', family: 6 }]],
    ['IPv6 link-local', [{ address: 'fe80::1', family: 6 }]],
    ['IPv4-mapped IPv6 metadata', [{ address: '::ffff:169.254.169.254', family: 6 }]],
    ['NAT64 private IPv4', [{ address: '64:ff9b::10.0.0.1', family: 6 }]],
    ['mixed public + private DNS records', [
      { address: '8.8.8.8', family: 4 },
      { address: '10.20.30.40', family: 4 },
    ]],
  ])('blocks production direct aiFetch when DNS resolves to %s without invoking fetch', async (_label, records) => {
    vi.stubEnv('NODE_ENV', 'production');
    const lookup = vi.fn<DnsLookupAll>(async () => records);
    const fetchImpl = vi.fn<typeof fetch>();

    await expect(
      aiFetch('https://rebind.nip.io/v1/chat/completions', { method: 'POST', body: '{}' }, { lookup, fetchImpl }),
    ).rejects.toThrow(/内网或本机地址/);

    expect(lookup).toHaveBeenCalledWith('rebind.nip.io', { all: true });
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it('fails closed in production when DNS returns empty records, throws, or target is metadata.tencentyun.com / http', async () => {
    vi.stubEnv('NODE_ENV', 'production');
    const fetchImpl = vi.fn<typeof fetch>();

    await expect(
      aiFetch('https://empty.example.com/v1', {}, { lookup: async () => [], fetchImpl }),
    ).rejects.toThrow(/无法解析/);

    await expect(
      aiFetch('https://nxdomain.example.com/v1', {}, { lookup: async () => { throw new Error('ENOTFOUND'); }, fetchImpl }),
    ).rejects.toThrow(/无法解析/);

    await expect(
      aiFetch('https://metadata.tencentyun.com/latest/meta-data', {}, { lookup: async () => [{ address: '8.8.8.8', family: 4 }], fetchImpl }),
    ).rejects.toThrow(/内网或本机地址/);

    await expect(
      aiFetch('http://ark.cn-beijing.volces.com/api/v3/chat/completions', {}, { lookup: async () => [{ address: '8.8.8.8', family: 4 }], fetchImpl }),
    ).rejects.toThrow(/https/);

    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it('allows production direct aiFetch when all resolved IPs are public and enforces redirect: error + credentials: omit', async () => {
    vi.stubEnv('NODE_ENV', 'production');
    const lookup = vi.fn<DnsLookupAll>(async () => [
      { address: '1.1.1.1', family: 4 },
      { address: '2606:4700:4700::1111', family: 6 },
    ]);
    const fakeResponse = new Response('{"ok":true}', { status: 200 });
    const fetchImpl = vi.fn<typeof fetch>(async () => fakeResponse);

    const res = await aiFetch(
      'https://ark.cn-beijing.volces.com/api/v3/chat/completions',
      { method: 'POST', redirect: 'follow', credentials: 'include', body: '{}' },
      { lookup, fetchImpl },
    );

    expect(res).toBe(fakeResponse);
    expect(lookup).toHaveBeenCalledWith('ark.cn-beijing.volces.com', { all: true });
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    const passedInit = fetchImpl.mock.calls[0][1];
    expect(passedInit?.redirect).toBe('error');
    expect(passedInit?.credentials).toBe('omit');
  });

  it('skips direct DNS lookup in production when using configured OpenAI proxy, while still enforcing https', async () => {
    vi.stubEnv('NODE_ENV', 'production');
    vi.stubEnv('BAMBOOK_AI_HTTPS_PROXY', 'http://127.0.0.1:7890');
    const lookup = vi.fn<DnsLookupAll>(async () => { throw new Error('should not query local DNS on proxied host'); });

    await expect(
      assertSafeProductionOutboundUrl('https://api.openai.com/v1/chat/completions', { lookup, skipDns: true }),
    ).resolves.toBeUndefined();
    expect(lookup).not.toHaveBeenCalled();

    await expect(
      aiFetch('http://api.openai.com/v1/chat/completions', {}, { lookup }),
    ).rejects.toThrow(/https/);
    expect(lookup).not.toHaveBeenCalled();
  });

  it('pins validated DNS IPs via undici Agent connect.lookup to eliminate DNS rebinding TOCTOU', async () => {
    vi.stubEnv('NODE_ENV', 'production');
    let lookupCalls = 0;
    const lookup = vi.fn<DnsLookupAll>(async () => {
      lookupCalls++;
      return lookupCalls === 1
        ? [{ address: '93.184.216.34', family: 4 }]
        : [{ address: '127.0.0.1', family: 4 }];
    });
    let capturedDispatcher: unknown;
    const fetchImpl = vi.fn<typeof fetch>(async (_input, init) => {
      capturedDispatcher = (init as { dispatcher?: unknown } | undefined)?.dispatcher;
      return new Response('{"ok":true}', { status: 200 });
    });

    await aiFetch('https://rebind-check.example.com/v1/chat/completions', { method: 'POST', body: '{}' }, { lookup, fetchImpl });
    expect(lookup).toHaveBeenCalledTimes(1);
    expect(capturedDispatcher).toBeInstanceOf(Agent);

    // Direct TCP verification: createPinnedLookup routes an arbitrary domain strictly to the pinned IP
    const localTarget = createServer((_req, res) => {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end('{"pinned":true}');
    });
    const port = await listen(localTarget);
    const pinnedLookup = createPinnedLookup('rebind-check.example.com', [{ address: '127.0.0.1', family: 4 }]);
    const agent = new Agent({ connect: { lookup: pinnedLookup as any } });
    try {
      const res = await undiciFetch(`http://rebind-check.example.com:${port}/v1`, { dispatcher: agent, redirect: 'error', credentials: 'omit' });
      expect(await res.json()).toEqual({ pinned: true });
    } finally {
      await agent.close();
    }

    // Mismatched hostname must fail closed
    const mismatchErr = await new Promise<Error | null>(resolve => {
      pinnedLookup('evil.example.com', { all: true }, err => resolve(err));
    });
    expect(mismatchErr).toBeInstanceOf(Error);
  });

  it('preserves method, headers, and body when passing a Request instance through proxy and handles proxy rotation safely', async () => {
    const received = new Map<string, { method?: string; auth?: string; custom: string; override: string; body: string }>();
    const upstream = createServer((req, res) => {
      const entry = {
        method: req.method,
        auth: req.headers.authorization,
        custom: String(req.headers['x-custom'] ?? ''),
        override: String(req.headers['x-override'] ?? ''),
        body: '',
      };
      req.setEncoding('utf8');
      req.on('data', chunk => { entry.body += chunk; });
      req.on('end', () => {
        received.set(req.url ?? '', entry);
        res.writeHead(200, { 'Content-Type': 'application/json' });
        setTimeout(() => res.end('{"ok":true}'), 40);
      });
    });
    const upstreamPort = await listen(upstream);

    const makeProxy = async () => {
      const p = createServer();
      p.on('connect', (_request, client, head) => {
        sockets.add(client);
        const remote = connect(upstreamPort, '127.0.0.1', () => {
          client.write('HTTP/1.1 200 Connection Established\r\n\r\n');
          if (head.length) remote.write(head);
          client.pipe(remote);
          remote.pipe(client);
        });
        sockets.add(remote);
        remote.on('error', () => client.destroy());
        client.on('error', () => remote.destroy());
      });
      return listen(p);
    };
    const proxyPortA = await makeProxy();
    const proxyPortB = await makeProxy();

    vi.stubEnv('BAMBOOK_AI_HTTPS_PROXY', `http://127.0.0.1:${proxyPortA}`);
    const req = new Request('http://api.openai.com/v1/chat/completions', {
      method: 'POST',
      headers: {
        Authorization: 'Bearer sk-request-instance',
        'X-Custom': 'preserved-value',
        'X-Override': 'old',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ prompt: 'hello-request' }),
    });
    const first = aiFetch(req, { headers: { 'X-Override': 'new' } });
    // Rotate proxy while first request is still in flight; first must not fail with ClientClosedError.
    vi.stubEnv('BAMBOOK_AI_HTTPS_PROXY', `http://127.0.0.1:${proxyPortB}`);
    const second = aiFetch('http://api.openai.com/v1/ping', { method: 'GET' });

    const [res1, res2] = await Promise.all([first, second]);
    expect(res1.status).toBe(200);
    expect(res2.status).toBe(200);
    expect(await res1.json()).toEqual({ ok: true });
    expect(await res2.json()).toEqual({ ok: true });
    expect(received.get('/v1/chat/completions')).toEqual({
      method: 'POST',
      auth: 'Bearer sk-request-instance',
      custom: 'preserved-value',
      override: 'new',
      body: '{"prompt":"hello-request"}',
    });
    expect(received.get('/v1/ping')?.method).toBe('GET');
  });

  it('P0-1: caches DNS-pinned Keep-Alive Agent within 30s TTL, retires on expiry/IP rotation without aborting in-flight requests, blocks rebinding, and enforces max-64 cap', async () => {
    vi.stubEnv('NODE_ENV', 'production');
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-21T10:00:00Z'));

    let ip = '93.184.216.34';
    const lookup = vi.fn<DnsLookupAll>(async () => [{ address: ip, family: 4 }]);
    const dispatchers: Agent[] = [];
    const fetchImpl = vi.fn<typeof fetch>(async (_input, init) => {
      dispatchers.push((init as { dispatcher?: Agent }).dispatcher!);
      return new Response('{"ok":true}', { status: 200 });
    });

    // 1) Cache hit within TTL reuses exact same Agent without extra DNS lookup
    await aiFetch('https://pool-hit.example.com/v1/chat/completions', { method: 'POST', body: '{}' }, { lookup, fetchImpl });
    await aiFetch('https://pool-hit.example.com/v1/chat/completions', { method: 'POST', body: '{}' }, { lookup, fetchImpl });
    expect(lookup).toHaveBeenCalledTimes(1);
    expect(dispatchers[0]).toBeInstanceOf(Agent);
    expect(dispatchers[1]).toBe(dispatchers[0]);

    // 2) After TTL expires while an in-flight request holds the old Agent, old Agent closes ONLY once active === 0
    let releaseInFlight!: () => void;
    const inFlightGate = new Promise<void>(resolve => { releaseInFlight = resolve; });
    const closeSpyOld = vi.spyOn(dispatchers[0], 'close');
    const inFlightReq = aiFetch('https://pool-hit.example.com/v1/slow', { method: 'POST', body: '{}' }, {
      lookup,
      fetchImpl: async (_input, init) => {
        expect((init as { dispatcher?: Agent }).dispatcher).toBe(dispatchers[0]);
        await inFlightGate;
        return new Response('{"slow":true}', { status: 200 });
      },
    });
    await Promise.resolve();
    vi.advanceTimersByTime(AI_PINNED_AGENT_TTL_MS + 1);
    ip = '93.184.216.35';
    await aiFetch('https://pool-hit.example.com/v1/after-ttl', { method: 'POST', body: '{}' }, { lookup, fetchImpl });
    expect(lookup).toHaveBeenCalledTimes(2);
    expect(dispatchers[2]).toBeInstanceOf(Agent);
    expect(dispatchers[2]).not.toBe(dispatchers[0]);
    // Old agent must stay open while inFlightReq is still active
    expect(closeSpyOld).not.toHaveBeenCalled();
    releaseInFlight();
    await expect(inFlightReq).resolves.toBeInstanceOf(Response);
    expect(closeSpyOld).toHaveBeenCalled();
    expect(dispatchers[0].closed).toBe(true);

    // 3) Rebinding to private IP after TTL expiry retires cached agent and fails closed without invoking fetch
    const closeSpySecond = vi.spyOn(dispatchers[2], 'close');
    vi.advanceTimersByTime(AI_PINNED_AGENT_TTL_MS + 1);
    ip = '127.0.0.1';
    const blockedFetch = vi.fn<typeof fetch>();
    await expect(
      aiFetch('https://pool-hit.example.com/v1/rebind', { method: 'POST', body: '{}' }, { lookup, fetchImpl: blockedFetch }),
    ).rejects.toThrow(/内网或本机地址/);
    expect(blockedFetch).not.toHaveBeenCalled();
    expect(closeSpySecond).toHaveBeenCalled();
    expect(dispatchers[2].closed).toBe(true);

    // 4) Bounded cache evicts and closes oldest idle host when exceeding AI_PINNED_AGENT_MAX_HOSTS (64)
    const capLookup = vi.fn<DnsLookupAll>(async () => [{ address: '1.1.1.1', family: 4 }]);
    const firstAgents: Agent[] = [];
    for (let i = 0; i < AI_PINNED_AGENT_MAX_HOSTS + 2; i++) {
      await aiFetch(`https://host-${i}.example.com/v1`, { method: 'GET' }, {
        lookup: capLookup,
        fetchImpl: async (_input, init) => {
          firstAgents.push((init as { dispatcher?: Agent }).dispatcher!);
          return new Response('ok', { status: 200 });
        },
      });
    }
    expect(capLookup).toHaveBeenCalledTimes(AI_PINNED_AGENT_MAX_HOSTS + 2);
    // Re-querying host-0 must miss cache (it was evicted) and perform a fresh lookup
    await aiFetch('https://host-0.example.com/v1', { method: 'GET' }, {
      lookup: capLookup,
      fetchImpl: async () => new Response('ok', { status: 200 }),
    });
    expect(capLookup).toHaveBeenCalledTimes(AI_PINNED_AGENT_MAX_HOSTS + 3);
  });
});
