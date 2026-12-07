{
  # YubiKey touch as a password alternative for sudo, polkit prompts, and the
  # Noctalia lock screen (`login` service). "sufficient" keeps the password as
  # a fallback when the key is absent.
  # Register the key once with: pamu2fcfg > ~/.config/Yubico/u2f_keys
  security.pam.u2f = {
    enable = true;
    control = "sufficient";
    settings.cue = true;
  };

  # greetd login stays password-only so the password unlocks GNOME Keyring.
  security.pam.services.greetd.u2f.enable = false;

  # Desktop notification whenever the key is waiting for a touch, so blocked
  # sudo calls from agents or scripts are visible.
  programs.yubikey-touch-detector.enable = true;
}
