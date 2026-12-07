{unstablePkgs, ...}: {
  # Vulkan (RADV) build for the RX 9070. Unstable because stable's b9190
  # predates the qwen3_5_moe GGUFs (quantized with b10087), e.g. KAT-Coder-V2.5.
  environment.systemPackages = [
    unstablePkgs.llama-cpp-vulkan
  ];
}
