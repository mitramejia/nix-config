# Ghostty configuration research

Research snapshot: 2026-12-03. Examples below describe public configurations,
not authoritative recommendations or necessarily anyone's private setup.
Check the versions pinned in this repository before adopting newer options.

## Official guidance

- Ghostty recommends trying its defaults first; fonts, colors, and other visual
  choices are subjective. It includes JetBrains Mono and Nerd Font glyphs.
  [Configuration](https://ghostty.org/docs/config)
- Both platforms load XDG configuration; macOS also loads its Application
  Support configuration afterwards, overriding conflicting XDG values. Avoid
  accidental competing files. Reload with Cmd+Shift+, on macOS or
  Ctrl+Shift+, on Linux; some changes require new windows or a restart.
  [Configuration](https://ghostty.org/docs/config)
- Shell integration is automatically injected for supported shells. Manual
  integration helps when switching shells inside Ghostty; macOS's system Bash
  does not support automatic injection. It provides prompt, working-directory,
  and navigation features; SSH wrapping is opt-in.
  [Shell integration](https://ghostty.org/docs/features/shell-integration)
- On systemd Linux, Ghostty recommends its systemd/D-Bus integration for fast
  launches and centralized logs; setting `class` in the config can interfere.
  It is not required to run Ghostty.
  [Systemd and D-Bus](https://ghostty.org/docs/linux/systemd)
- Global keybindings are macOS-only and require Accessibility permission.
  Other bindings can consume input needed by terminal programs; inspect defaults
  with `ghostty +list-keybinds --default` before overriding.
  [Keybindings](https://ghostty.org/docs/config/keybind)
- Ghostty supports system-dependent light/dark themes, but custom themes can
  change arbitrary options: review untrusted themes.
  [Themes](https://ghostty.org/docs/features/theme)

## Home Manager

The [official options](https://home-manager.dev/manual/unstable/options/home-manager/programs/ghostty.html)
and [module source](https://github.com/nix-community/home-manager/blob/master/modules/programs/ghostty.nix)
document `programs.ghostty.enable`, `package`, `settings`, `themes`, shell
integration toggles, `clearDefaultKeybinds`, syntax options, and `systemd.enable`.
`settings` writes `$XDG_CONFIG_HOME/ghostty/config`; lists encode repeated keys
such as `keybind`. `package = null` allows an externally installed app while
retaining configuration; the current upstream module skips package-based config
validation in that case. The current module defaults its systemd integration
to Linux only. These describe upstream, not necessarily this repo's pinned
version.

Ghostty's [installation documentation](https://ghostty.org/docs/install/binary)
lists Nix's `ghostty-bin` for macOS and Linux packaging separately; Homebrew or
another external macOS installation can instead be paired with `package = null`.
Avoid installing the same app through multiple package managers without intent.

## Public examples, not prescriptions

- [Mitchell Hashimoto's actual public config](https://github.com/mitchell/dotfiles/blob/master/ghostty/dot-config/ghostty/config)
  currently sets JetBrains Mono 11, Kanagawa Wave, 0.95 background opacity,
  no window decoration, narrow GTK tabs, and quit on closing the last window.
  New windows do **not** inherit the working directory, but tabs do. The GTK
  setting is Linux-specific; this public snapshot is not proof of his complete
  or current private setup.
- [Fatih Arslan's config](https://github.com/fatih/dotfiles/blob/main/ghostty.config.base)
  selects light/dark Gruvbox, Berkeley Mono 14, disables the close confirmation,
  and uses Vim-like split navigation. His macOS left Option acts as Alt while
  right Option remains available for compose; his comment notes a macOS
  shortcut conflict. These are workflow and keyboard-layout preferences, not
  defaults to copy blindly.
- [bdelanghe's Home Manager example](https://github.com/bdelanghe/ghostty-nix)
  separates the macOS Homebrew app from declarative Home Manager configuration,
  using `package = null` and overridable settings. Its font, command and
  bindings are explicitly personal choices.
