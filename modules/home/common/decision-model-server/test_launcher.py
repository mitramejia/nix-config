import contextlib
import io
from pathlib import Path
import tempfile
import types
import unittest
from unittest.mock import patch

import d3_adapter as launcher
import config


MODEL = "vllm-sr/d3.1-nano"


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
             patch.object(launcher, "load_model", return_value=object()) as load_model, \
             patch.dict("sys.modules", {"torch": torch()}), \
             tempfile.TemporaryDirectory() as root:
            from pathlib import Path
            Path(root, "d3_server.py").touch()
            Path(root, "MODEL_MANIFEST.json").touch()
            http = unittest.mock.Mock(server_address=("127.0.0.1", 12345))
            server = types.SimpleNamespace(serve=unittest.mock.Mock(return_value=http))
            with patch.object(launcher.importlib, "import_module", return_value=server), \
                 contextlib.redirect_stderr(io.StringIO()), contextlib.redirect_stdout(io.StringIO()):
                launcher.main(["--snapshot", root, "--model", MODEL])
            server.serve.assert_called_once_with(unittest.mock.ANY, "127.0.0.1", 12345, api_key="test-key")
            self.assertEqual(load_model.call_args.args[-1], MODEL)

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
            decider = types.SimpleNamespace(health=lambda authentication: {})
            def serve_forever(self): pass
            def server_close(self): pass
        def load(_server, _snapshot, device, _model, permutation_average=False):
            calls.append(device)
            if len(calls) <= len(failures):
                raise failures[len(calls) - 1]
            return object()
        def serve(model, host, port, api_key=None):
            self.assertEqual(host, "127.0.0.1")
            self.assertEqual(api_key, "test-key")
            if bind_error:
                raise bind_error
            return HTTP()
        with tempfile.TemporaryDirectory() as root:
            from pathlib import Path
            Path(root, "d3_server.py").touch()
            Path(root, "MODEL_MANIFEST.json").touch()
            with patch.dict("os.environ", {config.API_KEY_ENV: "test-key"}), \
                 patch.object(launcher, "verify_snapshot"), patch.object(launcher, "load_model", side_effect=load), \
                 patch.dict("sys.modules", {"torch": torch(mps=True)}), \
                 patch.object(launcher.importlib, "import_module", return_value=types.SimpleNamespace(serve=serve)), \
                 contextlib.redirect_stderr(io.StringIO()) as err, contextlib.redirect_stdout(io.StringIO()):
                try:
                    launcher.main(["--snapshot", root, "--model", MODEL, *args])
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
        model.system_one.return_value = {"model": MODEL, "answers": {"route": {"type": "choice", "choice": "small"}}}
        server = types.SimpleNamespace(D3=types.SimpleNamespace(from_pretrained=unittest.mock.Mock(return_value=model)))
        launcher.load_model(server, "/snapshot", "cuda:3", MODEL)
        self.assertEqual(server.D3.from_pretrained.call_args.kwargs, {
            "device": "cuda:3", "verify": "full", "local_files_only": True, "model_name": MODEL,
        })
        model.system_one.assert_called_once()

    def test_invalid_warmup_fails_without_binding_or_retry(self):
        for result in (None, {}, {"model": MODEL, "answers": {"route": {"type": "error"}}},
                       {"model": MODEL, "answers": {"route": {"type": "choice", "choice": "other"}}}):
            model = unittest.mock.Mock()
            model.system_one.return_value = result
            server = types.SimpleNamespace(D3=types.SimpleNamespace(from_pretrained=unittest.mock.Mock(return_value=model)),
                                           serve=unittest.mock.Mock())
            with self.subTest(result=result), tempfile.TemporaryDirectory() as root:
                from pathlib import Path
                Path(root, "d3_server.py").touch()
                Path(root, "MODEL_MANIFEST.json").touch()
                with patch.dict("os.environ", {config.API_KEY_ENV: "test-key"}), \
                     patch.object(launcher, "verify_snapshot"), \
                     patch.dict("sys.modules", {"torch": torch(mps=True)}), \
                     patch.object(launcher.importlib, "import_module", return_value=server), \
                     contextlib.redirect_stderr(io.StringIO()), self.assertRaises(ValueError):
                    launcher.main(["--snapshot", root, "--model", MODEL])
                server.serve.assert_not_called()
                server.D3.from_pretrained.assert_called_once()


class ApiKeyTests(unittest.TestCase):
    """The upstream server answers every request when api_key is None."""

    def start(self, args, environ):
        with tempfile.TemporaryDirectory() as root:
            from pathlib import Path
            Path(root, "d3_server.py").touch()
            Path(root, "MODEL_MANIFEST.json").touch()
            key_file = Path(root, "api-key")
            key_file.write_text("  file-key\n", encoding="utf-8")
            key_file.chmod(0o600)
            http = unittest.mock.Mock(server_address=("127.0.0.1", config.DEFAULT_PORT))
            server = types.SimpleNamespace(serve=unittest.mock.Mock(return_value=http))
            load = unittest.mock.Mock(return_value=object())
            with patch.dict("os.environ", environ, clear=False), \
                 patch.object(launcher, "verify_snapshot"), \
                 patch.object(launcher, "load_model", load), \
                 patch.dict("sys.modules", {"torch": torch(mps=True)}), \
                 patch.object(launcher.importlib, "import_module", return_value=server), \
                 contextlib.redirect_stderr(io.StringIO()) as err, contextlib.redirect_stdout(io.StringIO()):
                try:
                    launcher.main(["--snapshot", root, "--model", MODEL, *[str(key_file) if arg is None else arg for arg in args]])
                finally:
                    self.serve, self.load, self.stderr = server.serve, load, err.getvalue()

    def test_key_file_is_read_and_stripped(self):
        self.start(["--api-key-file", None], {config.API_KEY_ENV: ""})
        self.serve.assert_called_once_with(unittest.mock.ANY, "127.0.0.1", config.DEFAULT_PORT, api_key="file-key")

    def test_missing_key_fails_before_loading_the_model(self):
        for environ in ({config.API_KEY_ENV: ""}, {config.API_KEY_ENV: "   "}):
            with self.subTest(environ=environ), self.assertRaises(SystemExit) as exit:
                self.start([], environ)
            self.assertEqual(exit.exception.code, 2)
            self.assertIn("no API key", self.stderr)
            self.load.assert_not_called()
            self.serve.assert_not_called()

    def test_unauthenticated_requires_an_explicit_flag(self):
        self.start(["--allow-unauthenticated"], {config.API_KEY_ENV: ""})
        self.serve.assert_called_once_with(unittest.mock.ANY, "127.0.0.1", config.DEFAULT_PORT, api_key=None)
        self.assertIn("without authentication", self.stderr)

    def test_empty_key_file_fails(self):
        with tempfile.TemporaryDirectory() as root:
            from pathlib import Path
            empty = Path(root, "empty")
            empty.touch()
            with self.assertRaises(SystemExit):
                self.start(["--api-key-file", str(empty)], {config.API_KEY_ENV: ""})
            self.assertIn("is empty", self.stderr)
            self.serve.assert_not_called()


class ClassifierNameTests(unittest.TestCase):
    """The one classifier name selects the reviewed snapshot and is the name answered."""

    def test_every_pinned_classifier_is_loaded_under_its_own_name(self):
        for name in ("vllm-sr/d3-lite", "vllm-sr/d3.1-nano"):
            with self.subTest(name=name), patch.dict("os.environ", {config.API_KEY_ENV: "test-key"}), \
                 patch.object(launcher, "verify_snapshot") as verify, \
                 patch.object(launcher, "load_model", return_value=object()) as load_model, \
                 patch.dict("sys.modules", {"torch": torch(mps=True)}), \
                 tempfile.TemporaryDirectory() as root:
                from pathlib import Path
                Path(root, "d3_server.py").touch()
                Path(root, "MODEL_MANIFEST.json").touch()
                http = unittest.mock.Mock(server_address=("127.0.0.1", 8000))
                server = types.SimpleNamespace(serve=unittest.mock.Mock(return_value=http))
                with patch.object(launcher.importlib, "import_module", return_value=server), \
                     contextlib.redirect_stderr(io.StringIO()), contextlib.redirect_stdout(io.StringIO()):
                    launcher.main(["--snapshot", root, "--model", name])
                self.assertEqual(verify.call_args.args[1], name)
                self.assertEqual(load_model.call_args.args[-1], name)

    def test_unpinned_classifier_is_refused_before_loading(self):
        with tempfile.TemporaryDirectory() as root, self.assertRaisesRegex(ValueError, "no reviewed snapshot pin"):
            launcher.verify_snapshot(Path(root), "vllm-sr/unreviewed")

    def test_model_flag_is_required(self):
        with tempfile.TemporaryDirectory() as root, patch.dict("os.environ", {config.API_KEY_ENV: "test-key"}), \
             contextlib.redirect_stderr(io.StringIO()), self.assertRaises(SystemExit):
            launcher.main(["--snapshot", root])


class OrderCheckTests(unittest.TestCase):
    """--permutation-average turns on the snapshot's own order check; off by default."""

    def start(self, args, from_pretrained=None):
        model = unittest.mock.Mock(permutation_average=True)
        model.system_one.return_value = {"model": MODEL, "answers": {"route": {"type": "choice", "choice": "small"}}}
        if from_pretrained is None:
            def from_pretrained(path, *, device=None, verify="fast", local_files_only=False,
                                model_name=None, permutation_average=False):
                model.permutation_average = permutation_average
                return model
        self.from_pretrained = unittest.mock.Mock(side_effect=from_pretrained)
        # The real signature must stay visible to the support check.
        self.from_pretrained.__signature__ = launcher.inspect.signature(from_pretrained)
        health = lambda authentication: {"status": "ready", "model": MODEL, "authentication": authentication}
        http = unittest.mock.Mock(server_address=("127.0.0.1", 8000), decider=types.SimpleNamespace(health=health))
        self.server = types.SimpleNamespace(D3=types.SimpleNamespace(from_pretrained=self.from_pretrained),
                                            serve=unittest.mock.Mock(return_value=http))
        with tempfile.TemporaryDirectory() as root:
            Path(root, "d3_server.py").touch()
            Path(root, "MODEL_MANIFEST.json").touch()
            with patch.dict("os.environ", {config.API_KEY_ENV: "test-key"}), \
                 patch.object(launcher, "verify_snapshot"), \
                 patch.dict("sys.modules", {"torch": torch()}), \
                 patch.object(launcher.importlib, "import_module", return_value=self.server), \
                 contextlib.redirect_stderr(io.StringIO()) as err, contextlib.redirect_stdout(io.StringIO()):
                try:
                    launcher.main(["--snapshot", root, "--model", MODEL, *args])
                finally:
                    self.stderr = err.getvalue()
        return http

    def test_default_is_off_and_passes_nothing(self):
        self.assertFalse(config.DEFAULT_PERMUTATION_AVERAGE)
        http = self.start([])
        self.assertNotIn("permutation_average", self.from_pretrained.call_args.kwargs)
        self.assertEqual(http.decider.health(True)["permutation_average"], False)
        self.assertIn("order check off", self.stderr)

    def test_flag_is_parsed_and_passed_to_model_loading(self):
        http = self.start(["--permutation-average"])
        self.assertIs(self.from_pretrained.call_args.kwargs["permutation_average"], True)
        self.assertEqual(http.decider.health(True), {
            "status": "ready", "model": MODEL, "authentication": True, "permutation_average": True,
        })
        self.assertIn("order check on", self.stderr)

    def test_flag_survives_cpu_fallback(self):
        calls = []
        def load(_server, _snapshot, device, _model, permutation_average=False):
            calls.append((device, permutation_average))
            if len(calls) == 1:
                raise RuntimeError("CUDA error: out of memory")
            return object()
        with patch.object(launcher, "load_model", side_effect=load), \
             patch.object(launcher, "check_order_check"):
            self.start(["--permutation-average", "--device", "cuda"])
        self.assertEqual(calls, [("cuda", True), ("cpu", True)])

    def test_unsupported_snapshot_is_refused_before_loading(self):
        def old(path, *, device=None, verify="fast", local_files_only=False, model_name=None):
            raise AssertionError("must not load")
        with self.assertRaisesRegex(ValueError, "no permutation_average option"):
            self.start(["--permutation-average"], from_pretrained=old)
        self.from_pretrained.assert_not_called()
        self.server.serve.assert_not_called()
        # Off, the same snapshot still starts.
        model = unittest.mock.Mock()
        model.system_one.return_value = {"model": MODEL, "answers": {"route": {"type": "choice", "choice": "large"}}}
        self.start([], from_pretrained=lambda path, *, device=None, verify="fast", local_files_only=False,
                   model_name=None: model)
        self.server.serve.assert_called_once()

    def test_model_that_ignores_the_option_is_refused(self):
        model = unittest.mock.Mock(permutation_average=False)
        def ignores(path, *, device=None, verify="fast", local_files_only=False, model_name=None,
                    permutation_average=False):
            return model
        with self.assertRaisesRegex(ValueError, "did not turn the order check on"):
            self.start(["--permutation-average"], from_pretrained=ignores)
        self.server.serve.assert_not_called()


if __name__ == "__main__":
    unittest.main()
