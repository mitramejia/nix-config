{pkgs}:
# Reviewed vllm-sr/d3-lite snapshot, pinned by revision and content hash.
pkgs.fetchgit {
  url = "https://huggingface.co/vllm-sr/d3-lite";
  rev = "6c01fba14e74f63b70e1ef442b0b6d1b934339d5";
  fetchLFS = true;
  hash = "sha256-VNnpzxiAnuWCODKp+8Jo0mCj5U5UZkkkF92hEapDqdQ=";
}
