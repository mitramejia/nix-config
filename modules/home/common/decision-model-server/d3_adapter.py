#!/usr/bin/env python3
"""Run a reviewed local D3 snapshot, preferring a PyTorch GPU."""
import argparse
import hashlib
import importlib
import json
import os
from pathlib import Path
import re
import sys

import config


MODEL = "vllm-sr/d3-lite"
MODEL_SHA256 = "fda5cfc7bc9063fbb7cd40b50fa9a0963d83a4790a3d6a11a356833fd1171992"
SOURCE_HASHES = {
    "d3_server.py": "766a20a69101e36ab0535a1ec683379db422380a83091f0eccd7e82edb6a02de",
    "d3_runtime.py": "adf7f7aa085674b5682e492d8b2e3cc4f11c67b0d153515c742e907e9b550917",
    "d3_fast.py": "68a1fb9a2c3bde9ac2763bf504decae592ca12722698fbde1b39a31262955535",
    "d3_format.py": "3badfbc70561bb3f5b8ec16a11d2c455b96ddb32caace0a8a54ca102eae1f3fa",
    "d3_kernels.py": "8f7534ca1e1846ebf7c4c73058002f3be4dbf0d5d426f0815150ae0cbe7677bd",
}


def verify_snapshot(snapshot):
    manifest_bytes = (snapshot / "MODEL_MANIFEST.json").read_bytes()
    if hashlib.sha256(manifest_bytes).hexdigest() != "31f0ff94ff26619c0a063ccac803edcfe34c56c92e5c9c50b703b62893f125dd":
        raise ValueError("snapshot manifest does not match the pin")
    manifest = json.loads(manifest_bytes)
    if manifest.get("repo_id") != MODEL or manifest.get("identity", {}).get("model_sha256") != MODEL_SHA256:
        raise ValueError("snapshot manifest is not the pinned d3-lite identity")
    for name, expected in SOURCE_HASHES.items():
        if hashlib.sha256((snapshot / name).read_bytes()).hexdigest() != expected:
            raise ValueError(f"snapshot source does not match pin: {name}")


def select_device(torch, requested, strict):
    if requested == "auto":
        if torch.cuda.is_available():
            return "cuda:0"  # PyTorch calls ROCm devices cuda too.
        if getattr(torch.backends, "mps", None) and torch.backends.mps.is_available():
            return "mps"
        if strict:
            raise RuntimeError("no CUDA/ROCm or MPS device available")
        print("D3: no GPU available; falling back to CPU", file=sys.stderr, flush=True)
        return "cpu"
    if not re.fullmatch(r"cpu|mps|cuda(?::[0-9]+)?", requested):
        raise ValueError("device must be auto, cpu, mps, cuda, or cuda:N")
    if strict and requested == "cpu":
        raise ValueError("--strict-gpu cannot be used with --device cpu")
    return requested


def device_error(exc):
    # Deliberately narrow: never turn malformed models, imports or bind errors
    # into CPU retries. Unsupported operations and hardware failures are explicit.
    message = str(exc).lower()
    return isinstance(exc, (RuntimeError, NotImplementedError, AssertionError)) and any(
        phrase in message for phrase in (
            "out of memory", "cuda error", "hip error", "mps backend",
            "mps device", "mps is not available", "not implemented for 'mps'",
            "not implemented for 'cuda'",
            "not currently implemented for the mps device", "invalid device ordinal",
            "torch not compiled with cuda", "no cuda gpus are available",
            "cuda driver", "no kernel image is available", "bfloat16 is not supported",
        )
    )


def load_model(server, snapshot, device):
    model = server.D3.from_pretrained(
        str(snapshot), device=device, verify="full", local_files_only=True,
        model_name=MODEL,
    )
    # Exercise real text inference on startup, including MPS operations, instead
    # of upstream's expensive CUDA-oriented warmup of many batch sizes/lengths.
    result = model.system_one(state="warm-up", questions={"route": {
        "type": "choice", "criteria": {"small": "simple", "large": "complex"},
    }})
    answer = result.get("answers", {}).get("route") if isinstance(result, dict) and isinstance(result.get("answers"), dict) else None
    if (not isinstance(result, dict) or result.get("model") != MODEL or
            not isinstance(answer, dict) or answer.get("type") != "choice" or
            answer.get("choice") not in ("small", "large")):
        raise ValueError("D3 warmup did not return an allowlisted route choice")
    return model


def resolve_api_key(parser, args):
    # Upstream serves every request when api_key is None, so an unset key must
    # fail here rather than quietly publish the model to any local process.
    if args.api_key_file is not None:
        path = Path(args.api_key_file).expanduser()
        try:
            key = path.read_text(encoding="utf-8").strip()
            mode = path.stat().st_mode
        except OSError as exc:
            parser.error(f"cannot read the API key file: {exc}")
        if not key:
            parser.error(f"the API key file is empty: {path}")
        if mode & 0o077:
            print(f"D3: warning: {path} is readable beyond its owner", file=sys.stderr, flush=True)
        return key
    key = os.environ.get(config.API_KEY_ENV, "").strip()
    if key:
        return key
    if args.allow_unauthenticated:
        print("D3: serving without authentication (--allow-unauthenticated)", file=sys.stderr, flush=True)
        return None
    parser.error(
        f"no API key: pass --api-key-file, set {config.API_KEY_ENV}, or pass "
        "--allow-unauthenticated to serve every local process"
    )


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--snapshot", required=True, help="reviewed local pinned snapshot directory")
    parser.add_argument("--device", default=config.DEFAULT_DEVICE, help="auto, cpu, mps, cuda or cuda:N")
    parser.add_argument("--strict-gpu", action="store_true", default=config.DEFAULT_STRICT_GPU, help="fail instead of falling back to CPU")
    parser.add_argument("--port", type=int, default=config.DEFAULT_PORT)
    parser.add_argument("--api-key-file", help=f"file holding the bearer key; else {config.API_KEY_ENV}")
    parser.add_argument("--allow-unauthenticated", action="store_true", help="serve without a bearer key (development only)")
    args = parser.parse_args(argv)
    snapshot = Path(args.snapshot).expanduser().resolve(strict=True)
    if not snapshot.is_dir() or not (snapshot / "d3_server.py").is_file() or not (snapshot / "MODEL_MANIFEST.json").is_file():
        parser.error("snapshot must be a local D3 package directory with a manifest")
    verify_snapshot(snapshot)
    # Resolved before the model loads: no key must fail in milliseconds.
    api_key = resolve_api_key(parser, args)
    # The snapshot is executable code and must be independently reviewed.
    os.environ["HF_HUB_OFFLINE"] = "1"
    os.environ["TRANSFORMERS_OFFLINE"] = "1"
    os.environ["PYTORCH_ENABLE_MPS_FALLBACK"] = "0"
    sys.path.insert(0, str(snapshot))
    import torch
    server = importlib.import_module("d3_server")
    device = select_device(torch, args.device, args.strict_gpu)
    print(f"D3: selected device {device}", file=sys.stderr, flush=True)
    try:
        model = load_model(server, snapshot, device)
    except Exception as exc:
        if device == "cpu" or args.strict_gpu or not device_error(exc):
            raise
        print(f"D3: {device} failed ({type(exc).__name__}: {exc}); falling back to CPU", file=sys.stderr, flush=True)
        model = load_model(server, snapshot, "cpu")
        device = "cpu"
    print(f"D3: serving on {device}", file=sys.stderr, flush=True)
    http = server.serve(model, "127.0.0.1", args.port, api_key=api_key)
    print(f"D3: {MODEL} listening on 127.0.0.1:{http.server_address[1]}", flush=True)
    try:
        http.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        http.server_close()
    return 0


if __name__ == "__main__":
    sys.exit(main())
