{pkgs}:
# Reviewed vllm-sr/d3.1-nano snapshot, pinned by revision and content hash.
pkgs.fetchgit {
  url = "https://huggingface.co/vllm-sr/d3.1-nano";
  rev = "b7b1be1c6856c965d8ace1efee278669ac815599";
  fetchLFS = true;
  hash = "sha256-65NI/409wg8vR6cCTYM8PxMQwfXSUgOWyyGpTd2RUqI=";
}
