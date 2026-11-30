import contextlib
import io
import tempfile
import types
import unittest
from unittest.mock import patch

import d3_adapter as launcher
import config


def torch(cuda=False, mps=False):
    return types.SimpleNamespace(
        cuda=types.SimpleNamespace(is_available=lambda: cuda),
        backends=types.SimpleNamespace(mps=types.SimpleNamespace(is_available=lambda: mps)),
    )


class LauncherTests(unittest.TestCase):
    def test_configured_port_and_api_key_are_used(self):
        with patch.object(config, "DEFAULT_PORT", 12345), \
             patch.dict("os.environ", {config.API_KEY_ENV: "test-key"}), \
             patch.object(launcher, "verify_snapshot"), \
             patch.object(launcher, "load_model", return_value=object()), \
             patch.dict("sys.modules", {"torch": torch()}), \
             tempfile.TemporaryDirectory() as root:
            from pathlib import Path
            Path(root, "d3_server.py").touch()
            Path(root, "MODEL_MANIFEST.json").touch()
            http = unittest.mock.Mock(server_address=("127.0.0.1", 12345))
            server = types.SimpleNamespace(serve=unittest.mock.Mock(return_value=http))
            with patch.object(launcher.importlib, "import_module", return_value=server), \
                 contextlib.redirect_stderr(io.StringIO()), contextlib.redirect_stdout(io.StringIO()):
                launcher.main(["--snapshot", root])
            server.serve.assert_called_once_with(unittest.mock.ANY, "127.0.0.1", 12345, api_key="test-key")

    def test_selection(self):
        self.assertEqual(launcher.select_device(torch(cuda=True, mps=True), "auto", False), "cuda:0")
        self.assertEqual(launcher.select_device(torch(mps=True), "auto", False), "mps")
        with contextlib.redirect_stderr(io.StringIO()) as output:
            self.assertEqual(launcher.select_device(torch(), "auto", False), "cpu")
        self.assertIn("falling back", output.getvalue())
        self.assertEqual(launcher.select_device(torch(cuda=True), "cuda:2", True), "cuda:2")
        with self.assertRaises(RuntimeError):
            launcher.select_device(torch(), "auto", True)
        for value in ("cpu", "bad", "cuda:abc"):
            with self.assertRaises(ValueError):
                launcher.select_device(torch(), value, True)

    def run_main(self, failures=(), args=(), bind_error=None):
        calls = []
        class HTTP:
            server_address = ("127.0.0.1", 8000)
            def serve_forever(self): pass
            def server_close(self): pass
        def load(_server, _snapshot, device):
            calls.append(device)
            if len(calls) <= len(failures):
                raise failures[len(calls) - 1]
            return object()
        def serve(model, host, port, api_key=None):
            self.assertEqual(host, "127.0.0.1")
            if bind_error:
                raise bind_error
            return HTTP()
        with tempfile.TemporaryDirectory() as root:
            from pathlib import Path
            Path(root, "d3_server.py").touch()
            Path(root, "MODEL_MANIFEST.json").touch()
            with patch.object(launcher, "verify_snapshot"), patch.object(launcher, "load_model", side_effect=load), \
                 patch.dict("sys.modules", {"torch": torch(mps=True)}), \
                 patch.object(launcher.importlib, "import_module", return_value=types.SimpleNamespace(serve=serve)), \
                 contextlib.redirect_stderr(io.StringIO()) as err, contextlib.redirect_stdout(io.StringIO()):
                try:
                    launcher.main(["--snapshot", root, *args])
                finally:
                    self.calls, self.stderr = calls, err.getvalue()

    def test_gpu_device_failure_falls_back(self):
        self.run_main([NotImplementedError("not currently implemented for the MPS device")])
        self.assertEqual(self.calls, ["mps", "cpu"])
        self.assertIn("falling back to CPU", self.stderr)

    def test_strict_and_bad_config_do_not_fallback(self):
        with self.assertRaises(NotImplementedError):
            self.run_main([NotImplementedError("not currently implemented for the MPS device")], ["--strict-gpu"])
        self.assertEqual(self.calls, ["mps"])
        with self.assertRaises(ValueError):
            self.run_main([ValueError("invalid model configuration")])
        self.assertEqual(self.calls, ["mps"])
        with self.assertRaises(OSError):
            self.run_main(bind_error=OSError("address already in use"))
        self.assertEqual(self.calls, ["mps"])

    def test_full_offline_load_and_warmup(self):
        model = unittest.mock.Mock()
        model.system_one.return_value = {"model": launcher.MODEL, "answers": {"route": {"type": "choice", "choice": "small"}}}
        server = types.SimpleNamespace(D3=types.SimpleNamespace(from_pretrained=unittest.mock.Mock(return_value=model)))
        launcher.load_model(server, "/snapshot", "cuda:3")
        self.assertEqual(server.D3.from_pretrained.call_args.kwargs, {
            "device": "cuda:3", "verify": "full", "local_files_only": True, "model_name": launcher.MODEL,
        })
        model.system_one.assert_called_once()

    def test_invalid_warmup_fails_without_binding_or_retry(self):
        for result in (None, {}, {"model": launcher.MODEL, "answers": {"route": {"type": "error"}}},
                       {"model": launcher.MODEL, "answers": {"route": {"type": "choice", "choice": "other"}}}):
            model = unittest.mock.Mock()
            model.system_one.return_value = result
            server = types.SimpleNamespace(D3=types.SimpleNamespace(from_pretrained=unittest.mock.Mock(return_value=model)),
                                           serve=unittest.mock.Mock())
            with self.subTest(result=result), tempfile.TemporaryDirectory() as root:
                from pathlib import Path
                Path(root, "d3_server.py").touch()
                Path(root, "MODEL_MANIFEST.json").touch()
                with patch.object(launcher, "verify_snapshot"), \
                     patch.dict("sys.modules", {"torch": torch(mps=True)}), \
                     patch.object(launcher.importlib, "import_module", return_value=server), \
                     contextlib.redirect_stderr(io.StringIO()), self.assertRaises(ValueError):
                    launcher.main(["--snapshot", root])
                server.serve.assert_not_called()
                server.D3.from_pretrained.assert_called_once()


if __name__ == "__main__":
    unittest.main()
