# Superwhisper itself is installed by the Homebrew cask in hosts/macos.
{
  # The recording hotkey is a KeyboardShortcuts entry: a JSON string with the
  # Carbon key code (D = 2) and modifier mask (cmdKey 256 + controlKey 4096).
  targets.darwin.defaults."com.superduper.superwhisper".KeyboardShortcuts_toggleRecording = builtins.toJSON {
    carbonKeyCode = 2;
    carbonModifiers = 4352;
  };
}
