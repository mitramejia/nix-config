"""Serve one pinned MLX model on launchd's loopback listening socket."""

import json
import logging
import select
import socket
import sys
from argparse import Namespace
from functools import partial
from http.server import HTTPServer
from pathlib import Path

import mlx.core as mx
from mlx_lm.server import APIHandler, LRUPromptCache, ModelProvider, ResponseGenerator

MODEL = "thinking-6bit"
FILES = (
    "config.json", "chat_template.jinja", "tokenizer.json", "tokenizer_config.json",
    "model.safetensors.index.json", "model-00001-of-00002.safetensors",
    "model-00002-of-00002.safetensors",
)


class Handler(APIHandler):
    timeout = 30

    def log_message(self, *args):
        pass

    def do_GET(self):
        if self.path != "/v1/models":
            return self.send_error(404)
        if not self.server.available:
            return self.send_error(503, "Pinned weights or Metal unavailable")
        self._set_completion_headers()
        self.end_headers()
        self.wfile.write(json.dumps({"object": "list", "data": [
            {"object": "model", "id": MODEL, "revision": self.server.revision}
        ]}).encode())

    def do_POST(self):
        if self.path != "/v1/chat/completions":
            return self.send_error(404)
        if self.headers.get("Origin"):
            return self.send_error(403)
        if not self.server.available:
            return self.send_error(503, "Pinned weights or Metal unavailable")
        length = self.headers.get("Content-Length", "")
        if not length.isdecimal() or not 0 < int(length) <= 1024 * 1024:
            return self.send_error(413)
        super().do_POST()

    def validate_model_parameters(self):
        if self.requested_model != MODEL or self.adapter or "draft_model" in self.body:
            raise ValueError("Only the pinned Mellum model is available")
        super().validate_model_parameters()
        self.max_tokens = min(self.max_tokens, 2048)
        # MLX emits `reasoning`; Mellum's template reads `reasoning_content`.
        for message in self.body.get("messages", []):
            if message.get("role") == "assistant" and "reasoning" in message:
                message["reasoning_content"] = message["reasoning"]


def main(weights):
    # Upstream logs malformed request bodies at ERROR; never retain prompt logs.
    logging.disable(logging.CRITICAL)
    args = Namespace(
        model=None, adapter_path=None, draft_model=None, pipeline=False,
        chat_template="", use_default_chat_template=False, trust_remote_code=False,
        allowed_origins=[], chat_template_args={}, temp=0.0, top_p=1.0, top_k=0,
        min_p=0.0, max_tokens=2048, num_draft_tokens=0, kv_bits=None,
        kv_group_size=64, quantized_kv_start=0, decode_concurrency=1,
        prompt_concurrency=1, prefill_step_size=512, prompt_cache_bytes=None,
        prompt_cache_size=1,
    )
    provider = ModelProvider(args)
    provider._model_map[MODEL] = str(weights)
    generator = ResponseGenerator(provider, LRUPromptCache(1))
    try:
        with HTTPServer(("", 0), partial(Handler, generator), bind_and_activate=False) as server:
            server.socket.close()
            server.socket = socket.fromfd(0, socket.AF_INET, socket.SOCK_STREAM)
            server.available = mx.metal.is_available() and all((weights / f).is_file() for f in FILES)
            server.revision = weights.name
            # Serial requests: the idle timer never interrupts active inference.
            while select.select([server], [], [], 120)[0]:
                server.handle_request()
    finally:
        generator.stop_and_join()


if __name__ == "__main__":
    main(Path(sys.argv[1]))
