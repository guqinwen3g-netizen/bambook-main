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

    def test_ba2_09_outbound_server_and_subscription_block_non_canonical_ip_metadata_and_dns_rebind(self):
        for bad_host in ('2130706433', '0177.0.0.1', '127.1', 'foo.localhost', 'svc.internal', 'metadata.tencentyun.com'):
            with self.assertRaises(ValueError, msg=bad_host):
                PROXY._validate_outbound_server(bad_host)
            with self.assertRaises(ValueError, msg=bad_host):
                PROXY._validate_subscription_url(f'https://{bad_host}/sub')
        with mock.patch.object(PROXY.socket, 'getaddrinfo', return_value=[(2, 1, 6, '', ('169.254.169.254', 0))]):
            with self.assertRaises(ValueError):
                PROXY._validate_outbound_server('rebind-outbound.example.com')
        with mock.patch.object(PROXY.socket, 'getaddrinfo', return_value=[(2, 1, 6, '', ('1.1.1.1', 0))]):
            self.assertEqual(PROXY._validate_outbound_server('good-node.example.com'), 'good-node.example.com')
        with self.assertRaises(ValueError):
            PROXY.from_shadowrocket({'type': 'socks5', 'host': '1.1.1.1', 'port': 70000})
        with self.assertRaises(ValueError):
            PROXY.b64d('A' * (PROXY.MAX_SUBSCRIPTION_BYTES * 2 + 8))

    def test_ba2_09_load_nodes_json_skips_invalid_node_and_keeps_valid_public_node(self):
        with tempfile.TemporaryDirectory() as tmpdir:
            nodes_file = os.path.join(tmpdir, 'nodes.txt')
            with open(nodes_file, 'w', encoding='utf-8') as f:
                f.write('[{"type":"socks5","host":"127.0.0.1","port":1080},{"type":"socks5","host":"1.1.1.1","port":443}]')
            with mock.patch.object(PROXY, 'NODES', nodes_file):
                nodes = PROXY.load_nodes()
            self.assertEqual(len(nodes), 1)
            self.assertEqual(nodes[0]['server'], '1.1.1.1')

    def test_enable_backend_proxy_inserts_newline_and_preserves_existing_line(self):
        with tempfile.TemporaryDirectory() as tmpdir:
            env_file = os.path.join(tmpdir, 'backend.env')
            with open(env_file, 'w', encoding='utf-8') as f:
                f.write('EXISTING_KEY=keep_me')  # 故意缺少末尾换行
            os.chmod(env_file, 0o640)
            orig_st = os.stat(env_file)
            old_umask = os.umask(0o077)
            try:
                with mock.patch.object(PROXY, 'BACKEND_ENV', env_file), \
                     mock.patch.object(PROXY.os, 'fchown', wraps=PROXY.os.fchown) as fchown_mock, \
                     mock.patch.object(PROXY.os, 'fchmod', wraps=PROXY.os.fchmod) as fchmod_mock, \
                     mock.patch.object(PROXY.subprocess, 'run') as run_mock:
                    PROXY.enable_backend_proxy()
                    self.assertEqual(run_mock.call_count, 2)
                    fchown_mock.assert_called_once_with(mock.ANY, orig_st.st_uid, orig_st.st_gid)
                    fchmod_mock.assert_called_once_with(mock.ANY, 0o640)
            finally:
                os.umask(old_umask)
            self.assertEqual(os.stat(env_file).st_mode & 0o777, 0o640)
            with open(env_file, encoding='utf-8') as f:
                content = f.read()
            lines = content.splitlines()
            self.assertEqual(lines[0], 'EXISTING_KEY=keep_me')
            self.assertIn('HTTPS_PROXY=http://127.0.0.1:7890', lines)
            self.assertIn('NODE_USE_ENV_PROXY=1', lines)

    def test_bb2_10_bootstrap_dev_mail_preserves_etc_bambook_dev_and_existing_passwords(self):
        script_path = pathlib.Path(__file__).with_name('bootstrap-dev-mail.sh')
        body = script_path.read_text(encoding='utf-8')
        self.assertNotIn('install -d -o root -g root -m 700 /etc/bambook-dev', body)
        self.assertNotIn('install -o root -g root -m 600 /dev/null "$ACC" 2>/dev/null', body)
        self.assertIn('if [ ! -f "$ACC" ]; then sudo install -o root -g root -m 600 /dev/null "$ACC"; fi', body)
        self.assertIn('install -d -o root -g bambook-deploy -m 750 /etc/bambook-dev', body)
        # BC2-07: no global umask 077 breaking Postfix/Dovecot readability, no pipefail SIGPIPE password pipeline, no swallowed newaliases stderr
        self.assertNotIn('\numask 077\n', body)
        self.assertIn('\numask 022\n', body)
        self.assertIn('sudo chmod 644 /etc/postfix/vmailbox /etc/postfix/sender_login', body)
        self.assertIn('sudo chmod 644 /etc/postfix/main.cf', body)
        self.assertIn('sudo chmod 644 /etc/dovecot/dovecot.conf', body)
        self.assertNotIn('newaliases 2>/dev/null', body)
        self.assertNotIn("head -c 20", body)

    def test_bb2_12_direct_dev_checks_include_proxy_tests(self):
        direct_dev = pathlib.Path(__file__).with_name('direct-dev.py').read_text(encoding='utf-8')
        self.assertIn('scripts/deploy/test_bambook_dev_proxy.py', direct_dev)

    def test_be2_08_apply_handles_sing_box_check_failure_with_empty_stderr(self):
        with tempfile.TemporaryDirectory() as tmpdir:
            cfg_file = os.path.join(tmpdir, 'config.json')
            fake_node = [{'name': 'n1', 'type': 'socks', 'server': '1.2.3.4', 'server_port': 1080}]
            # Case 1: stderr empty, stdout has error -> reports stdout message without IndexError
            res_stdout = mock.Mock(returncode=1, stderr='', stdout='fatal: invalid outbound\n')
            with mock.patch.object(PROXY, 'CONFIG', cfg_file), \
                 mock.patch.object(PROXY.os, 'geteuid', return_value=0), \
                 mock.patch.object(PROXY, 'load_nodes', return_value=fake_node), \
                 mock.patch.object(PROXY, 'build', return_value={'outbounds': []}), \
                 mock.patch.object(PROXY.subprocess, 'run', return_value=res_stdout), \
                 mock.patch.object(PROXY.sys, 'argv', ['bambook-dev-proxy', 'apply']):
                with self.assertRaises(SystemExit) as ctx1:
                    PROXY.main()
            self.assertIn('invalid outbound', str(ctx1.exception))
            self.assertFalse(os.path.exists(cfg_file))

            # Case 2: both stderr and stdout empty -> falls back to exit code without IndexError
            res_empty = mock.Mock(returncode=137, stderr='   \n', stdout='')
            with mock.patch.object(PROXY, 'CONFIG', cfg_file), \
                 mock.patch.object(PROXY.os, 'geteuid', return_value=0), \
                 mock.patch.object(PROXY, 'load_nodes', return_value=fake_node), \
                 mock.patch.object(PROXY, 'build', return_value={'outbounds': []}), \
                 mock.patch.object(PROXY.subprocess, 'run', return_value=res_empty), \
                 mock.patch.object(PROXY.sys, 'argv', ['bambook-dev-proxy', 'apply']):
                with self.assertRaises(SystemExit) as ctx2:
                    PROXY.main()
            self.assertIn('exit 137', str(ctx2.exception))
            self.assertFalse(os.path.exists(cfg_file))


if __name__ == '__main__':
    unittest.main()
