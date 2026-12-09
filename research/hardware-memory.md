# Reading hardware capacity and free memory per platform

Linear: MIT-118 (map MIT-109, Model Router). Researched 2026-12-09.

## Short answer

Use one `readMemory()` seam with a separate implementation per platform. Each returns `{ totalBytes, availableBytes, source }`. Don't trust `os.freemem()` on macOS.

| Platform | Capacity | Currently available | Cost |
|---|---|---|---|
| macOS Apple Silicon | `sysctl hw.memsize` (= `os.totalmem()`); a GPU cap of about 75% of RAM (Metal `recommendedMaxWorkingSetSize`) | `vm_stat` pages: (free + inactive + speculative + purgeable) × `hw.pagesize`; also `sysctl kern.memorystatus_level` (% free) as a pressure signal | 1 `sysctl` + 1 `vm_stat` spawn, about 2–5 ms |
| NixOS + RX 9070 | `/sys/class/drm/card*/device/mem_info_vram_total` | `mem_info_vram_total − mem_info_vram_used`; plus `/proc/meminfo` `MemAvailable` for spill/CPU offload | File reads, under 1 ms |
| CPU-only AWS Linux | `min(MemTotal, cgroup memory.max)` | `min(MemAvailable, memory.max − memory.current)` | File reads, under 1 ms |

No platform needs root. Cache the result for about 1–2 s per routing decision.

## Runtime

OpenCode 2.4.1 (nixpkgs build) is a Bun single-file executable. `.opencode-wrapped` contains `Bun v1.4.4`, and running it with `BUN_BE_BUN=1` reports `typeof Bun === "object"`, `Bun.version === "1.4.4"`. Plugins can use `node:os`, `node:fs`, `Bun.file()`, `Bun.spawnSync`, and `bun:ffi`.

Note: the nix wrapper prepends `sysctl` (system_cmds) to `PATH`. `vm_stat` lives at `/usr/bin/vm_stat`, so call it by absolute path.

## 1. macOS Apple Silicon (M5 Max, 64 GB unified)

Measured on this host:

- `sysctl hw.memsize` → 68719476736. `hw.pagesize` → 16384.
- `os.freemem()` under Bun 1.4.4 returned 169,541,632 bytes (about 170 MB). That matches `vm_stat` "Pages free" × 16 KiB, so **it counts only truly free pages and badly understates available memory**. macOS keeps free pages near zero on purpose and caches in inactive pages instead.
- `memory_pressure -Q` → "System-wide memory free percentage: 41%". This is the same figure as `sysctl kern.memorystatus_level` (41), which reads in about 2 ms.

Sources:

- **Capacity:** `hw.memsize` (or `os.totalmem()`, which is accurate).
- **Available (recommended):** parse `/usr/bin/vm_stat`. Use `(free + inactive + speculative + purgeable) × pagesize`. This approximates Activity Monitor's "memory available". Wired memory (546k pages ≈ 8.9 GB here) and the compressor's occupied pages (1.88M pages ≈ 30.8 GB here) are not available. File-backed inactive pages are reclaimable.
- **Pressure cross-check:** `kern.memorystatus_level × hw.memsize / 100` gives a second, kernel-maintained estimate. It is a single integer and needs no parsing. Use it as the primary value if you prefer simplicity; it already reflects compression.
- **No spawn:** `bun:ffi` can call `host_statistics64(HOST_VM_INFO64)` and `sysctlbyname` in libSystem. This takes microseconds but means more code; it is only worth it if spawning a process every request shows up in profiles.
- **GPU cap:** Metal's `MTLDevice.recommendedMaxWorkingSetSize` is the most the GPU should use. On Apple Silicon it is about 75% of RAM on large machines (roughly 48 GB of 64 GB here). It needs Objective‑C/Metal (a Swift one-liner or FFI). llama.cpp and Ollama log it at startup. For routing, a static `0.75 × hw.memsize` is enough. The `iogpu.wired_limit_mb` sysctl (0 = default) can raise it; read it with `sysctl -n iogpu.wired_limit_mb` and use it if non-zero.

Caveats:

- A model fits if `modelBytes ≤ min(gpuCap, available − headroom)`. Use a few GB of headroom, since the compressor can make "available" look higher than what you can safely wire.
- Model weights that are already loaded (by Ollama or MLX) appear as wired or active memory. The router should treat a model that is already resident as fitting. Check its backend's API (for example, Ollama `/api/ps`) instead of subtracting memory twice.

## 2. NixOS with AMD Radeon RX 9070 (amdgpu)

- **VRAM capacity:** `/sys/class/drm/cardN/device/mem_info_vram_total` (bytes, world-readable). The RX 9070 has 16 GB.
- **VRAM used:** `/sys/class/drm/cardN/device/mem_info_vram_used`. Available = total − used.
- Also present: `mem_info_vis_vram_*` (CPU-visible window) and `mem_info_gtt_total/used` (system memory the GPU can map; llama.cpp can spill there, but slowly).
- Pick the card with `device/vendor` = `0x1002` and the largest `mem_info_vram_total`, which skips any iGPU. `cardN` numbering is not stable.
- **System RAM** (for CPU offload): `/proc/meminfo` `MemAvailable`.
- Cost: a few `readFileSync` calls, well under 1 ms, no root.
- Alternatives: `rocm-smi --showmeminfo vram --json` and `amd-smi` read the same counters but spawn Python and take hundreds of ms. Vulkan `VK_EXT_memory_budget` (`vulkaninfo`) gives a per-heap budget, but is heavy and needs the Vulkan loader. Avoid both; sysfs is the source of truth they wrap.
- Caveat: "used" includes the desktop compositor and browser (often 0.5–2 GB) and changes over time. Keep about 1 GB of headroom.

Primary source: Linux kernel amdgpu docs, "GPU Memory Info" (`mem_info_vram_total`, `mem_info_vram_used`, `mem_info_gtt_*`) — https://docs.kernel.org/gpu/amdgpu/driver-misc.html

## 3. Small CPU-only AWS Linux instance

- **Host:** `/proc/meminfo` → `MemTotal` and `MemAvailable` (kernel estimate of memory available without swapping, since Linux 3.14). Kernel docs: https://docs.kernel.org/filesystems/proc.html (meminfo).
- `os.freemem()` on Linux is libuv's `uv_get_free_memory`, which reads `MemAvailable`. It is accurate here but ignores cgroups.
- **cgroup v2 (systemd service, container):** read `/proc/self/cgroup` to find the path, then `/sys/fs/cgroup/<path>/memory.max` (`max` means unlimited) and `memory.current`. The limit can sit on an ancestor cgroup, so walk up and take the minimum. Docs: https://docs.kernel.org/admin-guide/cgroup-v2.html (memory controller).
- cgroup v1 fallback: `/sys/fs/cgroup/memory/memory.limit_in_bytes` and `memory.usage_in_bytes`. A value near 2^63 means unlimited.
- `memory.current` includes page cache, so `max − current` underestimates. Subtracting `inactive_file` from `memory.stat` gives a better figure.
- Effective: `total = min(MemTotal, cgroupMax)`, `available = min(MemAvailable, cgroupMax − (current − inactive_file))`.
- Cost: file reads, under 1 ms.

## Recommended cross-platform approach

1. One function `readMemory(): { totalBytes, availableBytes, gpu?: { totalBytes, availableBytes }, source }`, chosen by `process.platform` and probing for files.
2. **darwin:** `hw.memsize`; available from `vm_stat` (or `kern.memorystatus_level`); GPU cap = `iogpu.wired_limit_mb` if set, else 0.75 × memsize. Unified memory: the GPU budget is `min(gpuCap, available)`.
3. **linux with amdgpu sysfs:** GPU from `mem_info_vram_*`; system from `MemAvailable`, limited by cgroup.
4. **linux without a GPU:** `MemAvailable` with cgroup clamp.
5. Never use `os.freemem()` on macOS. On Linux it's fine but misses cgroups.
6. Cache for 1–2 s; on failure, return `undefined`. The router then treats local backends as not admissible, not as fitting.
7. Let Nix declare static facts (VRAM size, GPU cap override) per host; read only the changing "available" figure at runtime.

## Evidence (macOS host, verified)

```
hw.memsize: 68719476736   hw.pagesize: 16384
vm_stat: free 20588, active 844779, inactive 840019, speculative 2723,
         wired 546864, purgeable 14020, occupied by compressor 1880388
memory_pressure -Q: System-wide memory free percentage: 41%
kern.memorystatus_level: 41
Bun 1.4.4: os.totalmem()=68719476736 os.freemem()=169541632
```

Not verified here (no access to those hosts): the RX 9070 sysfs values and the AWS cgroup layout. Those come from kernel docs. The Metal working-set figure of about 75% comes from Apple's API behavior as llama.cpp reports it, not from a measurement on this machine.
