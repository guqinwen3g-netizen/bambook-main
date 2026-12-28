import importlib.util
import os
import pathlib
import tempfile
import unittest
from unittest import mock


MODULE_PATH = pathlib.Path(__file__).with_name('bambook-dev-proxy.py')
SPEC = importlib.util.spec_from_file_location('bambook_dev_proxy', MODULE_PATH)
PROXY = importlib.util.module_from_spec(SPEC)
assert SPEC and SPEC.loader
SPEC.loader.exec_module(PROXY)


class BambookDevProxySecurityTests(unittest.TestCase):
    def test_sanitize_singbox_outbound_strips_dangerous_fields(self):
        raw = {
            'type': 'shadowsocks',
            'server': '1.2.3.4',
            'server_port': 443,
            'method': 'aes-256-gcm',
            'password': 'secret',
            'plugin': '/bin/sh',
            'plugin_opts': '-c id',
            'detour': 'direct',
            'bind_interface': 'eth0',
        }
        cleaned = PROXY._sanitize_singbox_outbound(raw)
        self.assertIsNotNone(cleaned)
        self.assertEqual(cleaned['type'], 'shadowsocks')
        self.assertEqual(cleaned['server'], '1.2.3.4')
        self.assertEqual(cleaned['server_port'], 443)
        for forbidden in ('plugin', 'plugin_opts', 'detour', 'bind_interface'):
            self.assertNotIn(forbidden, cleaned)

    def test_sanitize_tls_strips_certificate_path_and_forces_insecure_false(self):
        raw = {
            'type': 'trojan',
            'server': 'node.example.com',
            'server_port': 443,
            'password': 'pw',
            'tls': {
                'enabled': True,
                'server_name': 'node.example.com',
                'insecure': True,
                'certificate_path': '/etc/shadow',
                'key_path': '/etc/ssh/key',
            },
        }
        cleaned = PROXY._sanitize_singbox_outbound(raw)
        self.assertIsNotNone(cleaned)
        self.assertFalse(cleaned['tls']['insecure'])
        self.assertNotIn('certificate_path', cleaned['tls'])
        self.assertNotIn('key_path', cleaned['tls'])

    def test_parse_url_shadowsocks_does_not_pass_plugin_fields(self):
        ob = PROXY.parse_url('ss://aes-256-gcm:pw@example.com:8388?plugin=obfs-local%3Bobfs%3Dhttp')
        self.assertEqual(ob['type'], 'shadowsocks')
        self.assertNotIn('plugin', ob)
        self.assertNotIn('plugin_opts', ob)

    def test_validate_subscription_url_blocks_http_and_private_ips(self):
        with self.assertRaises(ValueError):
            PROXY._validate_subscription_url('http://example.com/sub')
        with self.assertRaises(ValueError):
            PROXY._validate_subscription_url('https://localhost/sub')
        with mock.patch.object(PROXY.socket, 'getaddrinfo', return_value=[(2, 1, 6, '', ('127.0.0.1', 443))]):
            with self.assertRaises(ValueError):
                PROXY._validate_subscription_url('https://rebind.example.com/sub')
        with mock.patch.object(PROXY.socket, 'getaddrinfo', return_value=[(2, 1, 6, '', ('10.0.0.5', 443))]):
            with self.assertRaises(ValueError):
                PROXY._validate_subscription_url('https://internal.example.com/sub')

    def test_redirect_handler_blocks_downgrade_to_http(self):
        handler = PROXY._StrictHttpsRedirectHandler()
        req = PROXY.urllib.request.Request('https://sub.example.com/list')
        with self.assertRaises(ValueError):
            handler.redirect_request(req, None, 302, 'Found', {}, 'http://sub.example.com/plain')

    def test_enable_backend_proxy_inserts_newline_and_preserves_existing_line(self):
        with tempfile.TemporaryDirectory() as tmpdir:
            env_file = os.path.join(tmpdir, 'backend.env')
            with open(env_file, 'w', encoding='utf-8') as f:
                f.write('EXISTING_KEY=keep_me')  # 故意缺少末尾换行
            with mock.patch.object(PROXY, 'BACKEND_ENV', env_file), \
                 mock.patch.object(PROXY.subprocess, 'run') as run_mock:
                PROXY.enable_backend_proxy()
                self.assertEqual(run_mock.call_count, 2)
            with open(env_file, encoding='utf-8') as f:
                content = f.read()
            lines = content.splitlines()
            self.assertEqual(lines[0], 'EXISTING_KEY=keep_me')
            self.assertIn('HTTPS_PROXY=http://127.0.0.1:7890', lines)
            self.assertIn('NODE_USE_ENV_PROXY=1', lines)


if __name__ == '__main__':
    unittest.main()
