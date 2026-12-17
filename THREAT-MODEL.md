# Threat model: nix-config (personal NixOS and macOS configuration)
<!-- threat-model-format: 1 -->

## System
One Nix flake that configures two personal machines: an x86_64 NixOS desktop and an Apple Silicon Mac, each with
Home Manager. It ships system settings (firewall, PAM, services), user programs, AI-agent tooling (OpenCode and
Claude Code agents, plugins, MCP catalog, skills), a local decision-model HTTP server, and a helper that runs a
Windows VM with USB passthrough for controller firmware. The owner is the only operator and deploys with `nh`
from a checkout. Does not ship: `docs/**`, `*.test.ts`, `test_*.py`, `*.test.sh`, `GLOSSARY.md`.

## Principals
- P1 Network host: any machine on the LAN or the internet path to the desktop. Controls: packets to the ports
  that the firewall allows. Trusted for: nothing.
- P2 Tailnet peer: a device admitted to the owner's Tailscale network. Controls: packets to every local port of
  the desktop. Trusted for: reaching all listening services (stated in `modules/nixos/tailscale.nix`).
- P3 Upstream publisher: maintainers of pinned inputs, nixpkgs, Homebrew taps and casks, Flatpak remotes, skills,
  the model snapshot, OpenCode and Noctalia plugins, and the remote MCP operators. Controls: code, skill text,
  model files, tool responses. Trusted for: the reviewed pinned revision only.
- P4 Agent-read content: text in repositories, web pages, issues, emails, and MCP tool output that an agent
  reads. Controls: the words in an agent's context. Trusted for: nothing.
- P5 Physically present person or attached USB device. Controls: keyboard at the greeter and lock screen, USB
  ports. Trusted for: nothing.
- P6 Local process of the owner's user (including an agent session). Controls: loopback requests, files in the
  home directory, sudo and polkit prompts. Trusted for: all the user may do; not root without a password/touch.
- P7 Owner. Controls: this repository, pins, secrets in the environment and password manager. Trusted for: all.

Deployment facts: single user per machine, a home LAN behind a NAT router, every tailnet device the owner's own,
and a public repository (all assumed). No secret is stored in the repository; secrets come from the environment
and a password-manager CLI. Each remote MCP endpoint is its vendor's own domain. Root is unencrypted (N4).

## Assets
- A1 Credentials in agent sessions: GitHub token, Gmail OAuth client and tokens, MCP API keys, SSH keys in the
  home directory. An attacker gains the owner's accounts and mail.
- A2 Root on either machine, and the integrity of the generation that the next rebuild activates.
- A3 Command execution as the owner through an agent, a plugin, a skill script, or a local service.
- A4 Browser profile data and the set of installed extensions.
- A5 Host USB devices and kernel driver state during VM passthrough; the controller being flashed.
- A6 Login session: the unlocked desktop and the keyring that the login password opens.

## Wanted
- W1 A change that lets a P1 host reach a service it could not reach before: a newly allowed port, a disabled
  firewall, an enabled inbound daemon, a loopback service bound to all interfaces. Where: S1, S3. Why: the
  allowlist is empty today, so any entry added to it is a new exposure, and a dev server has no auth of its own.
- W2 A path from P4 content or a P3 MCP response to a credential (A1) or to a command that the owner did not
  ask for. Where: S4. Why: the launcher injects live tokens into the session and the seed allows every tool.
- W3 An input, plugin, skill source, model, or binary that is fetched without a pinned revision or content
  hash, or a new substituter or tap. Where: S5, S4, S3. Why: it runs as the owner or as root on rebuild.
- W4 A weaker authentication path: a PAM service that gains a passwordless or touch-only factor, a polkit rule
  that grants more than power actions, a lock screen or boot path that stops asking. Where: S2. Why: A2 and A6.
- W5 A way for the USB guard (root) to act on a device, path, or program that the user did not consent to, or
  to accept state from a user-writable location. Where: S6. Why: it runs as root with user arguments.
- W6 An ISO or model snapshot that is used before its hash check, or a download host outside the allowlist.
  Where: S6, S3. Why: the content is executed.
- W7 A secret written to the Nix store, this repository, a log, or a world-readable file. Where: S4, S5.
  Why: the store is world-readable and the repository is public (assumed).

## Not wanted
- N1 A tailnet peer (P2) reaches any local port of the desktop.
  Reason: accepted, the tailnet interface is deliberately trusted. Source: `modules/nixos/tailscale.nix` comment.
- N2 The metadata-browser destination allowlist does not stop a compromised browser or another local process.
  Reason: accepted limit of a browser-configured boundary. Source: `docs/xbox-firmware-vm.md`.
- N3 A firmware update that is interrupted by power loss, kernel panic, SIGKILL, forced suspend, or reboot.
  Reason: cannot be made safe by a script. Source: `docs/xbox-firmware-vm.md`, "Recovery and safe cleanup".
- N4 The desktop's root filesystem is unencrypted, so anyone with the disk reads the home directory, agent state
  and SSH keys included. Reason: accepted for now; an in-place conversion of a 69%-full 2 TB root needs a
  migration the owner has not approved. Source: `docs/luks-migration.md` (plan awaiting approval).
- N5 An agent session may run any command, interpreters and package managers included, without a prompt.
  Reason: accepted, the session may do anything its user may, and prompting on every command was judged worse;
  the review agents' `ask` rules (I20) buy visibility, not containment. Source: `opencode.nix` `openCodeSeed`.
- N6 A D-Bus `org.freedesktop.ScreenSaver` inhibit suppresses the idle lock, so an unattended awake desktop
  playing video does not lock. Reason: accepted, that is what an inhibit is for; locking before suspend is
  unaffected (I9). Source: pinned `noctalia` input `src/dbus/idle/screensaver_service.cpp`.

## Validation
- V1 A finding names the principal, the input it controls, the file and option or symbol where the input enters,
  and each step to the asset; a network finding shows listening address, port, and the rule that admits it.
- V2 A finding that needs the owner (P7) to edit this repository or their own configuration is not a finding.
- V3 Config: `nix run --no-update-lock-file .#validate` — formatting, host evaluations, `nix flake check`.
- V4 Xbox VM scripts: `PYTHONDONTWRITEBYTECODE=1 python3 -m unittest discover -s
  modules/home/nixos/scripts/xbox-firmware-vm -p 'test_*.py' -v`; hardware, privileges and downloads are mocked.
- V5 Agent rendering and MCP catalog: build the host's `private.claudeAgentsCheck`,
  `private.mcpCatalogAdaptersCheck` and `private.openCodeMutableConfigCheck` Home Manager options.

## Surfaces
### S1 NixOS network exposure
- paths: `modules/nixos/default.nix`, `modules/nixos/tailscale.nix`, `modules/nixos/steam.nix`, `hosts/nixos/**`
- reached by: P1, P2
- input: inbound packets on LAN, WAN, and the tailnet interface; mDNS traffic.
- invariants:
  - I1 The firewall is on. Enforced: `modules/nixos/default.nix` `networking.firewall.enable`.
  - I2 The firewall allowlist is empty (`allowedTCPPorts` unset), so LAN and WAN reach only ports a module opens
    by name: Avahi mDNS, Tailscale's WireGuard UDP port, and Steam's Remote Play and local game transfer ports —
    the only open TCP ports. Enforced: `default.nix` `services.avahi.openFirewall`; `tailscale.nix`
    `services.tailscale.openFirewall`; `steam.nix` `remotePlay.openFirewall`, `localNetworkGameTransfers`.
  - I3 No inbound SSH daemon runs. Enforced: `modules/nixos/default.nix` `services.openssh.enable = false`.
  - I4 The only trusted interface is the Tailscale interface. Enforced: `modules/nixos/tailscale.nix`
    `networking.firewall.trustedInterfaces`.
  - I5 rpcbind and the NFS server stay off. Enforced: `modules/nixos/default.nix` `services.rpcbind.enable`,
    `services.nfs.server.enable`.
- sinks: whatever process the owner runs on an allowed port (dev servers have no authentication of their own).

### S2 Local authentication and privilege
- paths: `modules/nixos/{yubikey,greetd,user,virtualisation,boot}.nix`, `modules/home/nixos/noctalia.nix`,
  `modules/home/nixos/noctalia-settings.toml`, `modules/darwin/default.nix`, `modules/darwin/user.nix`
- reached by: P5, P6
- input: passwords and key touches at the greeter, lock screen, sudo, and polkit prompts; polkit action requests.
- invariants:
  - I6 U2F is off globally, is a `sufficient` factor only for `sudo` and `polkit-1`, and always demands a
    physical touch instead of trusting the credential's own presence flag. Enforced: `yubikey.nix`
    `security.pam.u2f.enable = false`, `settings.userpresence = 1`, `security.pam.services.{sudo,polkit-1}.u2f`.
  - I7 The U2F prompt shows a cue and a desktop notification, so a waiting touch is visible. Enforced:
    `yubikey.nix` `security.pam.u2f.settings.cue`, `programs.yubikey-touch-detector.enable`.
  - I8 The custom polkit rule grants without a prompt only the four login1 reboot and power-off actions.
    Enforced: `modules/nixos/default.nix` `security.polkit.extraConfig`.
  - I9 Default, not enforced: the baseline asks for an idle lock before the screen turns off and a lock screen
    that takes no fingerprint, but Noctalia's mutable state file takes precedence for every key it holds, so the
    running desktop may differ; the idle lock is also inhibitor-aware (N6). Locking before suspend needs no such
    file — Noctalia holds a logind sleep-delay inhibitor and locks on `PrepareForSleep` by default. Source:
    `noctalia.nix` `programs.noctalia.settings`, `noctalia-settings.toml`, pinned input `config_types.h`.
  - I10 Only the host user may use the Nix daemon. Enforced: `modules/nixos/user.nix` `nix.settings.allowed-users`.
- sinks: root through sudo and polkit; the `wheel`, `docker`, `kvm` and `libvirtd` groups (`user.nix`
  `extraGroups`); the keyring unlocked by `security.pam.services.greetd.enableGnomeKeyring`.

### S3 Local model and loopback services
- paths: `modules/home/common/decision-model-server.nix` and `decision-model-server/**`,
  `modules/home/{nixos,darwin}/decision-model-server.nix`, `modules/nixos/{ollama,llama-cpp}.nix`
- reached by: P6, P3, P2
- input: HTTP requests on loopback; the model snapshot directory (it contains Python that is imported).
- invariants:
  - I11 The server listens on `127.0.0.1` only. Enforced: `d3_adapter.py` `main` (`server.serve(model, ...)`).
  - I12 Before any snapshot code is imported, the adapter checks the manifest's SHA-256, the model identity it
    declares, and five named source files against fixed hashes — not every file in the tree, which I13 covers.
    Enforced: `d3_adapter.py` `verify_snapshot`, `SOURCE_HASHES`, `MODEL_SHA256`.
  - I13 The snapshot is fetched at a fixed revision under a fixed-output hash covering the whole tree, so the
    store path cannot hold other content. Enforced: `snapshot.nix` `rev`, `hash`.
  - I14 The server loads the model offline. Enforced: `d3_adapter.py` `main` (`HF_HUB_OFFLINE`,
    `local_files_only=True`); `modules/home/nixos/decision-model-server.nix` `Environment`.
  - I38 Every request carries a bearer key or the adapter refuses to start (`--allow-unauthenticated` is the one
    explicit opt-out); the key is minted at first start into a 0600 file in the user's state directory, never
    into a unit or the store. Enforced: `d3_adapter.py` `resolve_api_key`; `service.nix`; `services/D3.ts`.
- sinks: import of snapshot code (`importlib.import_module("d3_server")`); model inference that picks the model
  for an agent session. Ollama and llama.cpp are packages only: no service or bind address is configured here.

### S4 Agent tooling, credentials, and command execution
- paths: under `modules/home/common/`: `opencode.nix`, `opencode/**`, `opencode-mcp-servers.nix`,
  `mcp-servers.nix`, `claude.nix`, `claude/**`, `agent-skills.nix`, `agents/**`, `rtk.nix`, `rtk/**`,
  `herdr*.nix`, `herdr-app/**`, `scripts/*`, `gh.nix`; also `modules/home/{nixos,darwin}/opencode.nix`,
  `modules/home/darwin/ssh.nix`, `skills/**`
- reached by: P4, P3, P6
- input: agent context (prompts, file content), MCP tool responses, proposed shell commands, the mutable
  OpenCode config files, environment variables holding tokens. The seed allows every action without approval (N5).
- invariants:
  - I15 MCP credentials appear in configuration only as `{env:...}` references, never as values. Enforced:
    `opencode-mcp-servers.nix` `homeManager`; `opencode.nix` `mcpCatalogAdaptersCheck`.
  - I16 The GitHub token from `gh` is injected only into the server whose URL is exactly the catalog URL, with
    `oauth` false and an empty bearer header; `gh` errors are never logged. Enforced: `github-gh-auth.ts` `setup`.
  - I17 The command-rewrite hook passes the agent's command to `rtk` as one argument, never as shell source, and
    leaves permission evaluation to OpenCode. Enforced: `opencode/plugins/rtk.ts` `setup` (`execFile`).
  - I18 The MCP secret cache is written only to `$XDG_RUNTIME_DIR` (per-user tmpfs on NixOS), mode 0600, never to
    the repository or the store. `oc` ignores it 3 days after the fetch; a reboot removes it, as does a full
    logout unless the user lingers. An expired file stays until then or the next fetch. While the file exists,
    any process of the user (P6), agent sessions included, can read it. Without that directory (macOS) nothing
    is cached. The reconciled configs are written owner-only. Enforced: `opencode.nix` `withMcpSecrets`; the
    reconciler (mode 0600).
  - I19 The mutable-config reconciler is the only writer of OpenCode config from Nix, and the shared MCP set
    is what it seeds. Enforced: `opencode.nix` `config.assertions`.
  - I20 The read-only subagents — the reviewer, planner, scout and triage profiles — are denied the edit action
    and must ask before any shell command outside a named allowlist of read-only git, `rg` and `gh` lookups; a
    redirect asks even inside it. Enforced: `opencode.nix` `prReviewerAgent`; `opencode/agents/*.md`.
  - I21 Third-party skills are enabled by explicit name or by named source; removed MCP servers stay absent.
    Enforced: `agent-skills.nix` `skills.enable`, `skills.enableAll`; `opencode.nix` `mcpCatalogAdaptersCheck`.
- sinks: shell execution by agents; `gh auth token`; `op run`; sourcing of the tmpfs secret cache by `oc`;
  Gmail read, compose, and modify scopes; publishing through the GitHub and Linear MCP servers.

### S5 Supply chain and rebuild pipeline
- paths: `flake.nix`, `flake/**`, `.tack/**`, `modules/darwin/{homebrew,casks}.nix`,
  `modules/nixos/{packages,nix-ld,nh,boot}.nix`, `modules/home/{common,nixos,darwin}/packages.nix`,
  `modules/home/nixos/{xtool,shell-aliases,noctalia}.nix`, `modules/home/darwin/shell.nix`,
  `modules/android-studio.nix`
- reached by: P3
- input: source trees of the inputs named in `.tack/pins.toml` at the revisions in `.tack/pins.lock.json`;
  binary cache content; Homebrew cask and Flatpak downloads at activation; `tack update` run by the `fu` alias.
- invariants:
  - I22 Every input is resolved from the Tack pin set and its lock file; modules do not fetch an input by
    another route. Enforced: `flake.nix` `pins`, `pinLock`, `inputs`.
  - I23 Homebrew taps are immutable and come from pinned inputs. Enforced: `modules/darwin/homebrew.nix`
    `nix-homebrew.mutableTaps = false`, `nix-homebrew.taps`.
  - I24 Each extra substituter has a matching public key. Enforced: `modules/nixos/default.nix` `nix.settings`.
  - I25 The herdr skill source is fetched by URL with an SRI content hash, and evaluation fails otherwise.
    Enforced: `modules/home/common/agent-skills.nix` `herdrSource`.
  - I26 Validation and documented builds do not update the lock, and `fu` pauses before it activates a freshly
    updated tree. Enforced: `README.md`; `flake/tooling.nix` `validate`; both shell alias modules (`--ask`).
- sinks: activation as root; Home Manager activation scripts as the user; casks removed and installed by
  `homebrew.onActivation.cleanup`; Flatpak remotes in `modules/nixos/default.nix` `services.flatpak.remotes`;
  the OpenCode TUI plugins, now local directories reconciled from pinned trees rather than Git tags refetched at
  run time (`tuiPlugins`); the Luau Noctalia plugins, from Tack-pinned path sources with `auto_update` off.

### S6 Xbox firmware VM and USB passthrough
- paths: `modules/home/nixos/scripts/xbox-firmware-vm/**`, `modules/home/nixos/virtualisation.nix`
- reached by: P6, P5, P3
- input: command-line arguments (port, serial, session, ISO path or URL, SHA-256); the signed download link
  and page content from the publisher; USB devices on the chosen socket; state files in the user's directory.
- invariants:
  - I27 Every guard action runs as root through terminal sudo by a normal user, with state in a root-owned
    mode-0700 `/run` directory. The Nix-store-path check on the helper guards `start` only, the action that
    launches the privileged unit; `status`, `active`, `complete`, `disarm` and `stop` skip it. `usb_guard.py`.
  - I28 The port is a directly connected socket on a PCI-backed sysfs path, a hub is never forwarded, the
    physical path and bus may not change, and the serial must match while the controller reports its normal
    identity. The vendor is checked only when the guard starts; afterwards the consented socket may present
    another identity, the documented explicit-consent design. Enforced: `usb_guard.py` `new_state`.
  - I29 The device-node ACL is granted only on the exact character node of that port, and the original ACL
    is saved before the change. Enforced: `usb_guard.py` `current`, `grant`.
  - I30 The guard unloads only `xpad`, refuses when another device uses it, and removes only its own modprobe
    policy file. Enforced: `usb_guard.py` `scope`, `prepare`, `cleanup`.
  - I31 Stop, disarm, and cleanup are refused while a flash is marked active. Enforced: `usb_guard.py` `main`
    (`disarm`, `stop`), `cleanup`.
  - I32 An ISO is downloaded only over HTTPS from two publisher hosts, every redirect is checked, a declared or
    received size above a 16 GiB ceiling is refused, and the file is used only after its SHA-256 equals the
    publisher value. Enforced: `vm.py` `official_url`, `OfficialRedirect`, `obtain_iso`, `checksum`.
  - I33 A cached ISO is hashed again against its receipt before reuse; a symlink receipt or partial file is
    refused. Enforced: `vm.py` `automatic_iso`, `obtain_iso`.
  - I34 The metadata browser reaches only allowlisted publisher hosts. Enforced: `iso_metadata.py`
    `MetadataProxy`, `metadata_url_allowed`, `browser_requests`.
- sinks: `setfacl` on a USB device node; `rmmod` and `modprobe`; a transient root systemd unit; QMP `usb-host`
  attach; booting a downloaded ISO; the Windows guest with user networking.

### S7 Browser profile configuration
- paths: `modules/home/common/zen-browser.nix` and `zen-browser/**`, `modules/home/nixos/zen-browser.nix`,
  `modules/home/nixos/firefox.nix`, `modules/home/darwin/zen-browser.nix` and `zen-browser/**`
- reached by: P3, P6
- input: extension packages from the pinned add-on set; an existing profile directory at activation time.
- invariants:
  - I35 The installed extension IDs equal a fixed expected list or the check fails, and add-on auto-update is
    off, so pinned builds stay. Enforced: `zen-browser.nix` `expectedIds`, `configCheck`, `profiles.default`.
  - I36 Activation refuses to replace or adopt a profile that Home Manager does not already manage. Enforced:
    `zen-browser/profile-guard.sh` `managed_link`; `zen-browser.nix` `home.activation.checkZenProfileOwnership`.
  - I37 On macOS the browser package is the signed upstream build with enterprise policies on. Enforced:
    `zen-browser.nix` `configCheck` (`darwin.packageMode`, `EnterprisePoliciesEnabled`).
  - I39 Zen is the only browser this flake configures: `modules/home/nixos/firefox.nix` is imported by no
    module, so no Firefox profile, policy set or extension is deployed from it, and the owner keeps the file in
    place for now. Verified: no `./firefox.nix` import in any `default.nix`.
- sinks: extension code with access to all pages (including a password-manager extension); profile data.

## Global invariants
- G1 No secret value is written in the repository: tokens are named by environment variable and read at run
  time. Enforced: `modules/home/common/opencode-mcp-servers.nix` `homeManager`; `opencode.nix` `launcher`.
- G2 Everything a rebuild executes comes from a locked pin or a fixed-hash fetch, except Homebrew casks and
  Flatpak applications, which the owner accepts as activation-time downloads. Cask metadata is read from the
  pinned taps rather than Homebrew's API, so a cask definition moves only with a pin update. Enforced:
  `flake.nix` `pins`; `.tack/pins.lock.json`; `modules/darwin/homebrew.nix`
  `nix-homebrew.extraEnv.HOMEBREW_NO_INSTALL_FROM_API = "1"`.
- G3 State versions are not changed by routine edits. Enforced: `flake.nix` `hosts` (`systemStateVersion`,
  `homeStateVersion`).
