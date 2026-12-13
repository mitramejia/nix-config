{
  # YubiKey touch as a password alternative, opted into per service.
  #
  # pam_u2f blocks while the key waits for a user-presence touch, so it may
  # only sit in auth stacks whose prompt can show the `cue` text and let the
  # user respond. In any other stack every authentication stalls until the
  # key's touch request times out and only then falls through to the password.
  # That is what made the Noctalia lock screen slow to unlock.
  #
  # Enabling `security.pam.u2f.enable` globally injected pam_u2f into every
  # service NixOS defines (sshd, systemd-user, passwd, vlock, swaylock, the
  # shadow tools) and required a growing blocklist. The global default stays
  # off and the few interactive services that work opt in below.
  #
  # Register the key once with: pamu2fcfg > ~/.config/Yubico/u2f_keys
  security.pam.u2f = {
    enable = false;
    control = "sufficient";
    settings = {
      cue = true;
      # Always demand a physical touch. Without this the per-credential
      # presence flag in the key file decides, so a credential registered
      # without it would authenticate from mere key presence.
      userpresence = 1;
    };
  };

  security.pam.services = {
    # Terminal and graphical prompts that can display the touch cue.
    sudo.u2f.enable = true;
    polkit-1.u2f.enable = true;
  };

  # Desktop notification whenever the key is waiting for a touch, so blocked
  # sudo calls from agents or scripts are visible.
  programs.yubikey-touch-detector.enable = true;
}
