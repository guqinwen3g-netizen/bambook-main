#!/usr/bin/env python3
"""Development host only: build a sing-box config that sends OpenAI traffic through a user-supplied node.

Input  /etc/bambook-dev/proxy/nodes.txt (root 0600): share URLs (ss/vmess/vless/trojan/hysteria2/hy2/tuic),
       a base64 subscription body, an http(s) subscription link, or Shadowrocket/sing-box/Xray JSON.
Output /etc/sing-box/config.json; local mixed proxy on 127.0.0.1:7890. Only OpenAI domains use the node,
everything else goes direct. Never prints secrets.
Usage: bambook-dev-proxy apply | test
"""
import base64, http.client, ipaddress, json, os, socket, ssl, stat, subprocess, sys, tempfile, urllib.parse, urllib.request

NODES = '/etc/bambook-dev/proxy/nodes.txt'
CONFIG = '/etc/sing-box/config.json'
LISTEN_PORT = 7890
OPENAI = ['openai.com', 'chatgpt.com', 'oaistatic.com', 'oaiusercontent.com', 'openai.org', 'auth0.com', 'sentry.io', 'livekit.cloud', 'featuregates.org', 'statsig.com']

def b64d(s):
    s = s.strip().replace('-', '+').replace('_', '/')
    if len(s) > MAX_SUBSCRIPTION_BYTES * 2:
        raise ValueError('Base64 payload exceeds 1 MiB limit')
    raw = base64.b64decode(s + '=' * (-len(s) % 4))
    if len(raw) > MAX_SUBSCRIPTION_BYTES:
        raise ValueError('Decoded base64 payload exceeds 1 MiB limit')
    return raw.decode('utf-8', 'replace')


def _validate_port(raw_port):
    if isinstance(raw_port, bool) or raw_port is None:
        raise ValueError(f'Invalid node port: {raw_port!r}')
    try:
        port = int(raw_port)
    except (TypeError, ValueError) as exc:
        raise ValueError(f'Invalid node port: {raw_port!r}') from exc
    if not (1 <= port <= 65535):
        raise ValueError(f'Node port out of range 1..65535: {port}')
    return port

def q(params, *names, default=None):
    for n in names:
        if n in params and params[n][0] != '':
            return params[n][0]
    return default

def tls_block(params, host, default_on=False):
    sec = q(params, 'security', default='tls' if default_on else '')
    if sec not in ('tls', 'reality', 'xtls') and not default_on:
        return None
    t = {'enabled': True, 'server_name': q(params, 'sni', 'peer', 'host', default=host),
         'insecure': False}
    alpn = q(params, 'alpn')
    if alpn:
        t['alpn'] = alpn.split(',')
    fp = q(params, 'fp')
    if fp or sec == 'reality':
        t['utls'] = {'enabled': True, 'fingerprint': fp or 'chrome'}
    if sec == 'reality':
        t['reality'] = {'enabled': True, 'public_key': q(params, 'pbk', default=''), 'short_id': q(params, 'sid', default='')}
    return t

def transport(params, host):
    net = q(params, 'type', 'net', 'obfs', default='tcp')
    path = urllib.parse.unquote(q(params, 'path', 'obfsParam', default='/') or '/')
    h = q(params, 'host', default='')
    if net in ('ws', 'websocket'):
        t = {'type': 'ws', 'path': path}
        if h:
            t['headers'] = {'Host': h}
        return t
    if net == 'grpc':
        return {'type': 'grpc', 'service_name': q(params, 'serviceName', 'path', default='')}
    if net in ('http', 'h2'):
        return {'type': 'http', 'path': path, **({'host': [h]} if h else {})}
    if net == 'httpupgrade':
        return {'type': 'httpupgrade', 'path': path, **({'host': h} if h else {})}
    return None

def parse_url(line):
    line = line.strip()
    scheme = line.split('://', 1)[0].lower()
    if scheme == 'vmess':
        body = line[8:].split('#', 1)[0]
        try:
            j = json.loads(b64d(body))
            params = {k: [str(v)] for k, v in j.items()}
            host, port = j['add'], _validate_port(j['port'])
            o = {'type': 'vmess', 'server': host, 'server_port': port, 'uuid': j['id'],
                 'security': j.get('scy') or 'auto', 'alter_id': int(j.get('aid') or 0)}
            if j.get('tls') in ('tls', True, '1'):
                params['security'] = ['tls']
        except Exception:
            # Shadowrocket style: vmess://base64(method:uuid@host:port)?params
            raw, _, qs = body.partition('?')
            dec = b64d(raw)
            cred, _, hp = dec.rpartition('@')
            method, _, uuid = cred.partition(':')
            host, _, port = hp.rpartition(':')
            params = urllib.parse.parse_qs(qs)
            if q(params, 'tls') in ('1', 'true'):
                params['security'] = ['tls']
            o = {'type': 'vmess', 'server': host, 'server_port': _validate_port(port), 'uuid': uuid,
                 'security': method or 'auto', 'alter_id': int(q(params, 'alterId', default='0'))}
        t = tls_block(params, host)
        if t: o['tls'] = t
        tr = transport(params, host)
        if tr: o['transport'] = tr
        return o
    u = urllib.parse.urlsplit(line)
    params = urllib.parse.parse_qs(u.query)
    if scheme == 'ss':
        if u.username and u.password is None and '@' in line:
            method, _, password = b64d(urllib.parse.unquote(u.username)).partition(':')
            host, port = u.hostname, u.port
        elif u.password is not None:
            method, password, host, port = urllib.parse.unquote(u.username), urllib.parse.unquote(u.password), u.hostname, u.port
        else:
            dec = b64d(line[5:].split('#', 1)[0].split('?', 1)[0])
            cred, _, hp = dec.rpartition('@')
            method, _, password = cred.partition(':')
            host, _, port = hp.rpartition(':')
        o = {'type': 'shadowsocks', 'server': host, 'server_port': _validate_port(port), 'method': method, 'password': password}
        return o
    host, port = u.hostname, _validate_port(u.port or 443)
    user = urllib.parse.unquote(u.username or '')
    if scheme == 'vless':
        o = {'type': 'vless', 'server': host, 'server_port': port, 'uuid': user}
        flow = q(params, 'flow')
        if flow: o['flow'] = flow
        t = tls_block(params, host)
        if t: o['tls'] = t
        tr = transport(params, host)
        if tr: o['transport'] = tr
        return o
    if scheme == 'trojan':
        o = {'type': 'trojan', 'server': host, 'server_port': port, 'password': user,
             'tls': tls_block(params, host, default_on=True)}
        tr = transport(params, host)
        if tr: o['transport'] = tr
        return o
    if scheme in ('hysteria2', 'hy2'):
        pw = user if u.password is None else f'{user}:{urllib.parse.unquote(u.password)}'
        o = {'type': 'hysteria2', 'server': host, 'server_port': port, 'password': pw,
             'tls': tls_block(params, host, default_on=True)}
        if q(params, 'obfs') == 'salamander':
            o['obfs'] = {'type': 'salamander', 'password': q(params, 'obfs-password', 'obfsParam', default='')}
        return o
    if scheme == 'tuic':
        o = {'type': 'tuic', 'server': host, 'server_port': port, 'uuid': user,
             'password': urllib.parse.unquote(u.password or ''), 'congestion_control': q(params, 'congestion_control', default='bbr'),
             'tls': tls_block(params, host, default_on=True)}
        return o
    raise ValueError(f'unsupported scheme: {scheme}')

def from_shadowrocket(it):
    """Shadowrocket node export: {"type": "Socks5", "host": ..., "port": ..., "user": ..., "password": ...}."""
    kind = str(it.get('type', '')).lower().replace('-', '')
    host, port = it['host'], _validate_port(it['port'])
    user, pw = it.get('user') or '', it.get('password') or ''
    if kind in ('socks5', 'socks'):
        o = {'type': 'socks', 'server': host, 'server_port': port, 'version': '5'}
        if user: o.update(username=user, password=pw)
        return o
    if kind in ('http', 'https'):
        o = {'type': 'http', 'server': host, 'server_port': port}
        if user: o.update(username=user, password=pw)
        if kind == 'https': o['tls'] = {'enabled': True, 'server_name': it.get('peer') or host, 'insecure': False}
        return o
    if kind in ('shadowsocks', 'ss'):
        return {'type': 'shadowsocks', 'server': host, 'server_port': port, 'method': it.get('method') or 'aes-256-gcm', 'password': pw}
    if kind == 'trojan':
        return {'type': 'trojan', 'server': host, 'server_port': port, 'password': pw,
                'tls': {'enabled': True, 'server_name': it.get('peer') or host, 'insecure': False}}
    raise ValueError(f'Shadowrocket node type {it.get("type")!r} not supported; please export a share URL instead')

ALLOWED_SINGBOX_OUTBOUND_TYPES = {'shadowsocks', 'vmess', 'vless', 'trojan', 'hysteria2', 'tuic', 'socks', 'http'}
MAX_SUBSCRIPTION_BYTES = 1024 * 1024
MAX_SUBSCRIPTION_REDIRECTS = 5

_OUTBOUND_ALLOWED_KEYS = {
    'shadowsocks': ('type', 'server', 'server_port', 'method', 'password', 'network', 'udp_over_tcp'),
    'vmess': ('type', 'server', 'server_port', 'uuid', 'security', 'alter_id', 'global_padding', 'authenticated_length', 'network', 'tls', 'transport'),
    'vless': ('type', 'server', 'server_port', 'uuid', 'flow', 'network', 'packet_encoding', 'tls', 'transport'),
    'trojan': ('type', 'server', 'server_port', 'password', 'network', 'tls', 'transport'),
    'hysteria2': ('type', 'server', 'server_port', 'password', 'up_mbps', 'down_mbps', 'obfs', 'network', 'tls'),
    'tuic': ('type', 'server', 'server_port', 'uuid', 'password', 'congestion_control', 'udp_relay_mode', 'zero_rtt_handshake', 'heartbeat', 'network', 'tls'),
    'socks': ('type', 'server', 'server_port', 'version', 'username', 'password', 'network'),
    'http': ('type', 'server', 'server_port', 'username', 'password', 'path', 'headers', 'tls'),
}


def _sanitize_tls_block(raw_tls):
    if not isinstance(raw_tls, dict):
        return None
    tls = {'enabled': bool(raw_tls.get('enabled', True)), 'insecure': False}
    if isinstance(raw_tls.get('server_name'), str) and raw_tls['server_name'].strip():
        tls['server_name'] = raw_tls['server_name'].strip()
    if isinstance(raw_tls.get('alpn'), list) and all(isinstance(x, str) for x in raw_tls['alpn']):
        tls['alpn'] = [x for x in raw_tls['alpn'] if x]
    if isinstance(raw_tls.get('utls'), dict):
        utls = raw_tls['utls']
        if isinstance(utls.get('fingerprint'), str) and utls['fingerprint'].strip():
            tls['utls'] = {'enabled': bool(utls.get('enabled', True)), 'fingerprint': utls['fingerprint'].strip()}
    if isinstance(raw_tls.get('reality'), dict):
        rel = raw_tls['reality']
        pub = rel.get('public_key')
        sid = rel.get('short_id', '')
        if isinstance(pub, str) and pub.strip():
            tls['reality'] = {'enabled': bool(rel.get('enabled', True)), 'public_key': pub.strip(), 'short_id': sid if isinstance(sid, str) else ''}
    return tls


def _sanitize_transport_block(raw_tr):
    if not isinstance(raw_tr, dict):
        return None
    tr_type = raw_tr.get('type')
    if tr_type not in ('ws', 'grpc', 'http', 'httpupgrade'):
        return None
    out = {'type': tr_type}
    if tr_type in ('ws', 'http', 'httpupgrade') and isinstance(raw_tr.get('path'), str):
        out['path'] = raw_tr['path']
    if tr_type == 'ws' and isinstance(raw_tr.get('headers'), dict):
        hdrs = {str(k): str(v) for k, v in raw_tr['headers'].items() if isinstance(k, str) and isinstance(v, str)}
        if hdrs:
            out['headers'] = hdrs
    if tr_type == 'grpc' and isinstance(raw_tr.get('service_name'), str):
        out['service_name'] = raw_tr['service_name']
    if tr_type == 'http' and isinstance(raw_tr.get('host'), list) and all(isinstance(x, str) for x in raw_tr['host']):
        out['host'] = list(raw_tr['host'])
    if tr_type == 'httpupgrade' and isinstance(raw_tr.get('host'), str):
        out['host'] = raw_tr['host']
    return out


def _sanitize_obfs_block(raw_obfs):
    if not isinstance(raw_obfs, dict):
        return None
    if raw_obfs.get('type') != 'salamander':
        return None
    return {'type': 'salamander', 'password': str(raw_obfs.get('password') or '')}


def _sanitize_singbox_outbound(ob):
    if not isinstance(ob, dict):
        return None
    ob_type = ob.get('type')
    if ob_type not in ALLOWED_SINGBOX_OUTBOUND_TYPES:
        return None
    server = ob.get('server')
    if not isinstance(server, str) or not server.strip():
        return None
    try:
        port = int(ob.get('server_port'))
    except (TypeError, ValueError):
        return None
    if not (1 <= port <= 65535):
        return None
    allowed = _OUTBOUND_ALLOWED_KEYS[ob_type]
    cleaned = {}
    for key in allowed:
        if key not in ob:
            continue
        val = ob[key]
        if key == 'server':
            cleaned['server'] = server.strip()
        elif key == 'server_port':
            cleaned['server_port'] = port
        elif key == 'tls':
            sanitized_tls = _sanitize_tls_block(val)
            if sanitized_tls is not None:
                cleaned['tls'] = sanitized_tls
        elif key == 'transport':
            sanitized_tr = _sanitize_transport_block(val)
            if sanitized_tr is not None:
                cleaned['transport'] = sanitized_tr
        elif key == 'obfs':
            sanitized_obfs = _sanitize_obfs_block(val)
            if sanitized_obfs is not None:
                cleaned['obfs'] = sanitized_obfs
        elif key == 'headers':
            if isinstance(val, dict):
                hdrs = {str(k): str(v) for k, v in val.items() if isinstance(k, str) and isinstance(v, str)}
                if hdrs:
                    cleaned['headers'] = hdrs
        elif isinstance(val, (str, int, float, bool)):
            cleaned[key] = val
    return cleaned


_DISALLOWED_PROXY_CIDRS = [
    '127.0.0.0/8', '10.0.0.0/8', '172.16.0.0/12', '192.168.0.0/16',
    '169.254.0.0/16', '100.64.0.0/10', '::1/128', 'fc00::/7', 'fe80::/10',
]


def _is_public_ip(ip_obj):
    ip = getattr(ip_obj, 'ipv4_mapped', None) or ip_obj
    return bool(
        ip.is_global
        and not ip.is_private
        and not ip.is_loopback
        and not ip.is_link_local
        and not ip.is_multicast
        and not ip.is_reserved
        and not ip.is_unspecified
    )


_DISALLOWED_HOST_EXACT = {
    'localhost', 'localhost.localdomain',
    'metadata.tencentyun.com', 'metadata.google.internal',
}
_DISALLOWED_HOST_SUFFIXES = ('.localhost', '.local', '.internal')


def _is_disallowed_hostname(host):
    h = host.rstrip('.')
    return not h or h in _DISALLOWED_HOST_EXACT or h.endswith(_DISALLOWED_HOST_SUFFIXES)


def _is_non_canonical_ipv4(bare_host):
    try:
        socket.inet_aton(bare_host)
    except OSError:
        return False
    try:
        ipaddress.IPv4Address(bare_host)
        return False
    except ValueError:
        return True


def _validate_outbound_server(server):
    if not isinstance(server, str):
        raise ValueError('Node server must be a non-empty string')
    host = server.strip().lower().strip('[]')
    if not host or any(ch.isspace() for ch in host):
        raise ValueError(f'Invalid node server: {server!r}')
    if _is_disallowed_hostname(host):
        raise ValueError(f'Disallowed local/internal node server: {server!r}')
    bare = host.split('%', 1)[0]
    if _is_non_canonical_ipv4(bare):
        raise ValueError(f'Non-canonical numeric IPv4 node server is not allowed: {server!r}')
    try:
        ip = ipaddress.ip_address(bare)
    except ValueError:
        try:
            infos = socket.getaddrinfo(bare, None, type=socket.SOCK_STREAM)
        except OSError as exc:
            raise ValueError(f'Failed to resolve node server {server!r}: {exc}') from exc
        if not infos:
            raise ValueError(f'No IP resolved for node server {server!r}')
        for info in infos:
            ip_str = info[4][0].split('%', 1)[0]
            resolved_ip = ipaddress.ip_address(ip_str)
            if not _is_public_ip(resolved_ip):
                raise ValueError(f'Node server resolves to disallowed IP: {ip_str}')
        return server.strip()
    if not _is_public_ip(ip):
        raise ValueError(f'Node server IP is not publicly routable: {server!r}')
    return server.strip()


def _validate_subscription_url(url):
    parsed = urllib.parse.urlsplit(url)
    if parsed.scheme.lower() != 'https':
        raise ValueError('Subscription URL must use https://')
    host = (parsed.hostname or '').strip().lower().strip('[]')
    if _is_disallowed_hostname(host):
        raise ValueError(f'Subscription host not allowed: {host!r}')
    bare = host.split('%', 1)[0]
    if _is_non_canonical_ipv4(bare):
        raise ValueError(f'Non-canonical numeric IPv4 subscription host is not allowed: {host!r}')
    port = parsed.port or 443
    try:
        infos = socket.getaddrinfo(host, port, type=socket.SOCK_STREAM)
    except OSError as exc:
        raise ValueError(f'Failed to resolve subscription host {host!r}: {exc}') from exc
    if not infos:
        raise ValueError(f'No IP resolved for subscription host {host!r}')
    validated_ips = []
    for info in infos:
        ip_str = info[4][0].split('%', 1)[0]
        ip = ipaddress.ip_address(ip_str)
        if not _is_public_ip(ip):
            raise ValueError(f'Subscription host resolves to disallowed IP: {ip_str}')
        if ip_str not in validated_ips:
            validated_ips.append(ip_str)
    return host, port, validated_ips


class _PinnedHTTPSConnection(http.client.HTTPSConnection):
    def __init__(self, host, port=None, *, pinned_ips=None, server_hostname=None, **kwargs):
        super().__init__(host, port=port, **kwargs)
        self._pinned_ips = list(pinned_ips or [])
        self._server_hostname = server_hostname or host

    def connect(self):
        last_exc = None
        targets = self._pinned_ips or []
        if not targets:
            raise ValueError(f'No pinned IP available for {self._server_hostname!r}')
        for ip_str in targets:
            try:
                raw_sock = socket.create_connection((ip_str, self.port), self.timeout, self.source_address)
                self.sock = self._context.wrap_socket(raw_sock, server_hostname=self._server_hostname)
                return
            except OSError as exc:
                last_exc = exc
        raise last_exc or OSError(f'Failed to connect to pinned IP for {self._server_hostname!r}')


class _PinnedHTTPSHandler(urllib.request.HTTPSHandler):
    def __init__(self, pinned_map, context=None):
        super().__init__(context=context or ssl.create_default_context())
        self._pinned_map = pinned_map

    def https_open(self, req):
        parsed = urllib.parse.urlsplit(req.full_url)
        host = (parsed.hostname or '').strip().lower()
        port = parsed.port or 443
        ips = self._pinned_map.get((host, port))
        if not ips:
            _, _, ips = _validate_subscription_url(req.full_url)
            self._pinned_map[(host, port)] = ips

        def _factory(h, **kwargs):
            return _PinnedHTTPSConnection(h, pinned_ips=ips, server_hostname=host, **kwargs)

        return self.do_open(_factory, req, context=self._context)


class _StrictHttpsRedirectHandler(urllib.request.HTTPRedirectHandler):
    def __init__(self, pinned_map=None, max_redirects=MAX_SUBSCRIPTION_REDIRECTS):
        super().__init__()
        self._pinned_map = pinned_map if pinned_map is not None else {}
        self._max_redirects = max_redirects
        self._redirects = 0

    def redirect_request(self, req, fp, code, msg, headers, newurl):
        self._redirects += 1
        if self._redirects > self._max_redirects:
            raise ValueError('Too many redirects while fetching subscription')
        resolved = urllib.parse.urljoin(req.full_url, newurl)
        host, port, ips = _validate_subscription_url(resolved)
        self._pinned_map[(host, port)] = ips
        return super().redirect_request(req, fp, code, msg, headers, resolved)


def fetch_subscription(url):
    host, port, ips = _validate_subscription_url(url)
    pinned_map = {(host, port): ips}
    opener = urllib.request.build_opener(
        urllib.request.ProxyHandler({}),
        _PinnedHTTPSHandler(pinned_map),
        _StrictHttpsRedirectHandler(pinned_map),
    )
    req = urllib.request.Request(url, headers={'User-Agent': 'Shadowrocket'})
    with opener.open(req, timeout=30) as resp:
        raw_body = resp.read(MAX_SUBSCRIPTION_BYTES + 1)
    if len(raw_body) > MAX_SUBSCRIPTION_BYTES:
        raise ValueError('Subscription response exceeds 1 MiB limit')
    return raw_body.decode('utf-8', 'replace').strip()

def from_json(data):
    if isinstance(data, dict) and isinstance(data.get('outbounds'), list):
        obs = [c for o in data['outbounds'] if (c := _sanitize_singbox_outbound(o)) is not None]
        if obs:
            return obs  # sing-box
        raise ValueError('Xray JSON is not supported; please export a share URL instead')
    items = data if isinstance(data, list) else [data]
    out = []
    for it in items:
        try:
            if isinstance(it, str):
                out.append(parse_url(it)); continue
            if isinstance(it, dict) and isinstance(it.get('type'), str) and 'host' in it and 'port' in it:
                out.append(from_shadowrocket(it)); continue
            if isinstance(it, dict):
                for k in ('url', 'uri', 'link', 'shareLink'):
                    if isinstance(it.get(k), str) and '://' in it[k]:
                        out.append(parse_url(it[k])); break
                else:
                    raise ValueError('JSON node format not recognised; please export a share URL instead')
            else:
                raise ValueError('JSON node format not recognised; please export a share URL instead')
        except Exception as e:
            if len(items) == 1:
                raise
            print(f'skip one node: {e}', file=sys.stderr)
    if not out:
        raise ValueError('no usable node found')
    return out

def _filter_valid_nodes(raw_nodes):
    nodes = []
    for node in raw_nodes:
        try:
            _validate_port(node.get('server_port'))
            _validate_outbound_server(node.get('server'))
            nodes.append(node)
        except Exception as e:
            print(f'skip one node: {e}', file=sys.stderr)
    if not nodes:
        raise ValueError('no usable node found')
    return nodes


def load_nodes():
    with open(NODES, encoding='utf-8') as f:
        raw_text = f.read(MAX_SUBSCRIPTION_BYTES + 1)
    if len(raw_text.encode('utf-8')) > MAX_SUBSCRIPTION_BYTES:
        raise ValueError(f'{NODES} exceeds 1 MiB limit')
    raw = raw_text.strip()
    if not raw:
        raise ValueError(f'{NODES} is empty')
    if raw[0] in '[{':
        return _filter_valid_nodes(from_json(json.loads(raw)))
    lines = [l.strip() for l in raw.splitlines() if l.strip() and not l.startswith('#')]
    if len(lines) == 1 and lines[0].startswith(('http://', 'https://')):
        body = fetch_subscription(lines[0])
        if body[:1] in '[{':
            return _filter_valid_nodes(from_json(json.loads(body)))
        lines = [l.strip() for l in (body if '://' in body else b64d(body)).splitlines() if '://' in l]
    elif len(lines) == 1 and '://' not in lines[0]:
        lines = [l.strip() for l in b64d(lines[0]).splitlines() if '://' in l]
    nodes = []
    for l in lines:
        try:
            node = parse_url(l)
            _validate_port(node.get('server_port'))
            _validate_outbound_server(node.get('server'))
            nodes.append(node)
        except Exception as e:
            print(f'skip one node: {e}', file=sys.stderr)
    if not nodes:
        raise ValueError('no usable node found')
    return nodes

def build(nodes):
    tags = []
    safe_nodes = []
    for i, n in enumerate(nodes):
        _validate_port(n.get('server_port'))
        _validate_outbound_server(n.get('server'))
        n = {k: v for k, v in n.items() if k != 'tag'}
        n['tag'] = f'node-{i + 1}'
        safe_nodes.append(n)
        tags.append(n['tag'])
    if not safe_nodes:
        raise ValueError('no usable node found')
    group = {'type': 'urltest', 'tag': 'openai', 'outbounds': tags, 'url': 'https://chatgpt.com/cdn-cgi/trace', 'interval': '10m'} \
        if len(tags) > 1 else {'type': 'selector', 'tag': 'openai', 'outbounds': tags}
    return {
        'log': {'level': 'warn'},
        'dns': {'servers': [{'type': 'udp', 'tag': 'local', 'server': '119.29.29.29'}]},
        'inbounds': [{'type': 'mixed', 'tag': 'in', 'listen': '127.0.0.1', 'listen_port': LISTEN_PORT}],
        'outbounds': [{'type': 'direct', 'tag': 'direct'}, group] + safe_nodes,
        'route': {'rules': [{'action': 'sniff'}, {'ip_cidr': list(_DISALLOWED_PROXY_CIDRS), 'action': 'reject'}, {'domain_suffix': OPENAI, 'outbound': 'openai'}],
                  'final': 'direct', 'default_domain_resolver': 'local'},
    }

def trace():
    r = subprocess.run(['curl', '-s', '-m', '20', '-x', f'http://127.0.0.1:{LISTEN_PORT}', 'https://chatgpt.com/cdn-cgi/trace'],
                       capture_output=True, text=True)
    loc = [l for l in r.stdout.splitlines() if l.startswith('loc=')]
    blocked = subprocess.run(['curl', '-s', '-m', '20', '-x', f'http://127.0.0.1:{LISTEN_PORT}', '-o', '/dev/null', '-w', '%{http_code}',
                              '-X', 'POST', '-H', 'content-type: application/json', '-d', '{}',
                              'https://auth.openai.com/api/accounts/deviceauth/usercode'], capture_output=True, text=True).stdout
    print(f"exit region: {loc[0][4:] if loc else 'unreachable'}; OpenAI auth endpoint HTTP {blocked or 'none'} (403 = region blocked)")

BACKEND_ENV = '/etc/bambook-dev/backend.env'
PROXY_ENV = {'HTTPS_PROXY': f'http://127.0.0.1:{LISTEN_PORT}', 'HTTP_PROXY': f'http://127.0.0.1:{LISTEN_PORT}',
             'NO_PROXY': 'localhost,127.0.0.1,::1', 'NODE_USE_ENV_PROXY': '1'}

def enable_backend_proxy():
    """Point both backend services at the local proxy (only after a node is configured); idempotent."""
    with open(BACKEND_ENV, encoding='utf-8') as f:
        raw = f.read()
    lines = raw.splitlines()
    keys = {l.split('=', 1)[0].strip() for l in lines if '=' in l and not l.lstrip().startswith('#')}
    missing = [f'{k}={v}' for k, v in PROXY_ENV.items() if k not in keys]
    if missing:
        prefix = '' if (not raw or raw.endswith('\n')) else '\n'
        updated = raw + prefix + '# OpenAI egress via local sing-box (bambook-dev-proxy)\n' + '\n'.join(missing) + '\n'
        st = os.stat(BACKEND_ENV)
        mode = stat.S_IMODE(st.st_mode)
        env_dir = os.path.dirname(BACKEND_ENV) or '.'
        fd, tmp = tempfile.mkstemp(dir=env_dir, prefix='.backend.env.', suffix='.tmp')
        try:
            with os.fdopen(fd, 'w', encoding='utf-8') as f:
                f.write(updated)
                f.flush()
                os.fsync(f.fileno())
                os.fchown(f.fileno(), st.st_uid, st.st_gid)
                os.fchmod(f.fileno(), mode)
            os.replace(tmp, BACKEND_ENV)
            try:
                dir_fd = os.open(env_dir, os.O_RDONLY)
                try:
                    os.fsync(dir_fd)
                finally:
                    os.close(dir_fd)
            except OSError:
                pass
        except Exception:
            try:
                os.unlink(tmp)
            except OSError:
                pass
            raise
    for unit in ('bambook-dev.service', 'bambook-dev-mist.service'):
        subprocess.run(['systemctl', 'restart', unit], check=True)
    print('backend services restarted with the local proxy')

def main():
    cmd = sys.argv[1] if len(sys.argv) > 1 else 'apply'
    if os.geteuid() != 0:
        sys.exit('run as root')
    if cmd == 'apply':
        nodes = load_nodes()
        cfg = build(nodes)
        cfg_dir = os.path.dirname(CONFIG) or '.'
        os.makedirs(cfg_dir, exist_ok=True)
        fd, tmp = tempfile.mkstemp(dir=cfg_dir, prefix='.config.json.', suffix='.tmp')
        try:
            with os.fdopen(fd, 'w', encoding='utf-8') as f:
                os.fchmod(f.fileno(), 0o600)
                json.dump(cfg, f, indent=1)
                f.flush()
                os.fsync(f.fileno())
            chk = subprocess.run(['sing-box', 'check', '-c', tmp], capture_output=True, text=True)
            if chk.returncode != 0:
                os.unlink(tmp)
                detail = ((chk.stderr or chk.stdout or '').strip().splitlines() or [f'exit {chk.returncode}'])[-1][:300]
                sys.exit('generated config rejected by sing-box: ' + detail)
            os.replace(tmp, CONFIG)
        except Exception:
            try:
                if os.path.exists(tmp):
                    os.unlink(tmp)
            except OSError:
                pass
            raise
        subprocess.run(['systemctl', 'enable', '--now', 'sing-box'], check=True, capture_output=True)
        subprocess.run(['systemctl', 'restart', 'sing-box'], check=True)
        print(f'{len(nodes)} node(s): ' + ', '.join(sorted({n["type"] for n in nodes})))
        subprocess.run(['sleep', '2'])
        trace()
        enable_backend_proxy()
    elif cmd == 'test':
        trace()
    else:
        sys.exit(__doc__)

if __name__ == '__main__':
    try:
        main()
    except (ValueError, OSError, KeyError, json.JSONDecodeError) as e:
        sys.exit(f'error: {e}')
