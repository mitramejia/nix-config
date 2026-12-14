# LUKS migration plan for the NixOS desktop

Status: plan awaiting approval. Nothing here has been executed. Every number
below was measured on this machine on 2026-12-13 with read-only commands.

## 1. Current layout

Single NVMe disk, no second drive, no RAID.

| Item | Value |
| --- | --- |
| Disk | `/dev/nvme0n1`, WD_BLACK SN770 2TB, 2,000,398,934,016 B |
| `nvme0n1p1` | 512 MiB vfat FAT32 ESP, UUID `EC33-D653`, mounted `/boot`, 231 MiB used / 281 MiB free |
| `nvme0n1p2` | 1,999,857,319,424 B ext4, UUID `633bdaa4-2b25-4ebc-aee2-432c7d503972`, mounted `/` |
| Root usage | 1.2 TiB used, 546 GiB available, 69% full, 4.4M inodes used of 122M |
| ext4 size inside p2 | 480,301,255 × 4 KiB = 1,967,313,940,480 B |
| **Slack at end of p2** | 1,999,857,319,424 − 1,967,313,940,480 = **32,543,378,944 B = 30.31 GiB** |
| Trailing free space after p2 | 5,169 sectors = 2,584 KiB |
| Swap | zram only: `/dev/zram0`, 30.1 GiB, zstd, priority 5. No swap partition, no swap file |
| Encryption | none anywhere; `grep -ri luks --include='*.nix'` returns nothing |

Everything lives on one partition: `/`, `/home` (1.1 TiB) and `/nix` (116 GiB).
`/nix/store` is bind-mounted read-only from the same ext4 filesystem.

Boot and firmware:

| Item | Value |
| --- | --- |
| Firmware | UEFI 2.110, American Megatrends 5.41, x64 |
| Bootloader | systemd-boot 260.5, loaded from `/boot/EFI/BOOT/BOOTX64.EFI` |
| Boot menu editor | disabled (`modules/nixos/boot.nix:28`) |
| TPM | `/dev/tpm0` present, `tpm_version_major` = 2, SHA-256 PCR bank only |
| Secure Boot | reported **enabled (user mode)**; `SetupMode` = 0; kernel logged `Secure boot enabled` |
| Measured UKI | no (`bootctl status`) |
| initrd | systemd-initrd, evaluated `boot.initrd.systemd.enable = true` |
| Kernel | 7.3.7, from `pkgs.linuxPackages_latest` on the `nixpkgs` (nixos-26.05) pin |
| Plymouth | enabled |
| Current initrd / kernel | 68 MiB / 14 MiB per generation |
| YubiKey | YubiKey 5 NFC, firmware 5.7.4, FIDO2 enabled, client PIN set (8 attempts left), 94 credential slots free, currently attached |

### Unresolved contradiction: Secure Boot

Both the `SecureBoot` EFI variable and the kernel log say Secure Boot is
enabled and enforcing, yet nothing in this repository signs the bootloader,
kernel or initrd — no lanzaboote, no sbctl, no `/etc/secureboot`. A stock
NixOS systemd-boot and kernel are unsigned and should be rejected by an
enforcing firmware. Something is inconsistent: either keys were enrolled and
signing happens outside this flake, or the firmware is reporting a state it is
not enforcing.

**This is the first thing to resolve, before any TPM decision.** It needs root,
which this investigation deliberately did not take:

```sh
sudo bootctl status
sudo sbverify --list /boot/EFI/BOOT/BOOTX64.EFI
sudo cat /sys/kernel/security/tpm0/binary_bios_measurements | tpm2_eventlog -
```

Treat the Secure Boot state as **unverified** until then. The rest of this
plan does not depend on the answer, because the recommended unlock factors do
not rely on PCR 7.

### What is at risk today

Anyone with ten minutes of physical access can pull the drive or boot a USB
stick and read:

- `~/.ssh/github_id` and `~/.ssh/gitlab_id` (unencrypted private keys).
- `~/.config/opencode/mcp-secrets.env` (262 B): a live GitHub token and a
  Gmail OAuth client secret.
- The Thunderbird profile (7.8 GiB), browser profiles, `~/Documents` (20 GiB),
  `~/WebstormProjects` (24 GiB).
- `/var/lib/tailscale` — the node key. A stolen disk is a tailnet member.

They can also write: modify `/nix/store` paths or the ESP and have the change
run as root on next boot.

Good news on one audit item: **there is no plaintext swap**. `swapDevices` is
empty and `zramSwap.enable = true` (`modules/nixos/default.nix:108`) backs swap
with RAM. Nothing paged out has ever touched this disk. The swap-leak finding
does not apply as written, but see §8 for keeping it that way.

Note that the two credentials above have already been exposed for the lifetime
of this disk. Encrypting it does not un-expose them. **Rotate the GitHub token
and the Gmail OAuth client secret regardless of whether this migration goes
ahead.**

## 2. Unlock options

All four are possible on this hardware. The trade-offs differ sharply.

### TPM 2.0 auto-unlock (`systemd-cryptenroll --tpm2-device=auto`)

The TPM is present and usable, and systemd 260 with systemd-initrd supports it
natively. Unlock is invisible: power on, boot straight to the greeter.

The honest objection applies here. A TPM policy is only as strong as the
measurements it is bound to, and on this machine:

- `bootctl` reports **Measured UKI: no**. The kernel and initrd are not
  measured into PCR 11, because they are separate Type #1 entries, not a
  unified kernel image.
- A PCR 7 policy binds to the Secure Boot *key state*, not to the code that
  boots. It does not notice a swapped initrd.
- The Secure Boot state itself is not reproducible from this flake (§1).

So on this machine a PCR 7 enrolment would hand the key to anyone who presses
the power button, and would not detect an attacker who replaced the initrd on
the unencrypted ESP. **It converts "steal the disk" into "steal the whole
machine", and nothing more.** For a desktop that does not leave the house, that
trades away most of the protection this migration is for.

Binding to PCR 4, 8 or 9 instead would cover the kernel, but those measurements
change on every kernel update, so each `nh os switch` would require re-enrolling
before reboot. That is a reliability trap.

TPM auto-unlock becomes genuinely worth it only *after* lanzaboote signs a
unified kernel image with your own keys and the policy can bind to PCR 11. That
is a separate project and a reasonable follow-up, not part of this migration.

### Passphrase at boot

Strongest and simplest. No extra hardware state, nothing to re-enrol after a
firmware or kernel update, and it works identically from a rescue USB. Cost is
one typed passphrase per boot, rendered through Plymouth.

### FIDO2 / YubiKey (`systemd-cryptenroll --fido2-device=auto`)

The YubiKey 5 NFC on firmware 5.7.4 supports the `hmac-secret` extension and
already has a client PIN set, so this gives a real two-factor unlock: the key
must be present *and* the PIN entered. The key is already trusted on this
machine for `sudo` and polkit (`modules/nixos/yubikey.nix`), so the habit
exists. initrd already carries `usbhid` and `xhci_pci`
(`modules/nixos/boot.nix:7`), so the key is readable that early.

Costs: the key must be plugged in at boot, and losing it means falling back to
the recovery passphrase. Enrol with `--fido2-with-client-pin=yes` so a stolen
key alone is not enough.

### Recommendation

**Passphrase in keyslot 0 as the permanent recovery factor, plus the YubiKey
enrolled as the day-to-day unlock. No TPM enrolment for now.**

Reasoning:

1. The threat the audit actually raised is physical access. TPM auto-unlock
   without a measured, signed boot chain does not address it; a passphrase or
   a FIDO2 token does.
2. The YubiKey is already present, already a trusted factor here, and its
   firmware and PIN state were verified. The marginal friction over TPM is one
   touch and a PIN.
3. A passphrase slot that is never removed is what saves you when the firmware
   is updated, the YubiKey is lost, or the machine has to be opened from a
   rescue USB. Keep it even if you later add TPM.

Always keep at least two keyslots populated and verify each one independently
before relying on it.

## 3. In-place conversion or reinstall?

Both are realistic, and one measurement decides it — the one that was expected
to rule in-place *out*.

**In-place needs no filesystem shrink.** A LUKS2 header is 16 MiB.
`cryptsetup reencrypt --encrypt --reduce-device-size 32M` makes room for it by
shifting the whole data area 32 MiB toward the end of the partition, so what it
needs is unused space at the *end*. The gap after the partition is only
2,584 KiB — but the ext4 filesystem *inside* the partition is already 30.31 GiB
smaller than the partition (see the table in §1), and ext4 is laid out from the
partition start, so that slack is trailing and is exactly what the shift
consumes. The usual blocker for in-place conversion — an offline `resize2fs` of
a 1.82 TiB filesystem — does not apply here.

That leaves a single resumable operation:
`cryptsetup reencrypt --encrypt --reduce-device-size 32M`, 2–5 hours for
1.82 TiB, after which the existing system boots unchanged except for the unlock
prompt. **In-place conversion is the recommendation.**

The case for backup-and-reinstall instead, which is not weak:

1. The machine is fully declarative, so reinstalling is
   `nixos-install --flake .#nixos`, and 116 GiB of `/nix` across 483 system
   generations is garbage you would get to drop for free. (Though
   `nix-collect-garbage -d` does that without touching the partition table.)
2. Only ~250 GiB of the 1.2 TiB used is irreplaceable. `~/.local/share/Steam`
   is 798 GiB of re-downloadable game content and `~/.cache` another 39 GiB.
3. **The ESP size is the one decision that is hard to reverse.** It is 512 MiB
   with 281 MiB free, and a generation costs 82 MiB (68 MiB initrd + 14 MiB
   kernel). Enlarging it later means moving `nvme0n1p2`, which is effectively a
   reinstall anyway. If you intend to pursue lanzaboote and a unified kernel
   image — the prerequisite for TPM unlock being worth anything here (§2) —
   this is the cheap moment to make the ESP 1 GiB.

On (3), 512 MiB is survivable: capping generations with
`boot.loader.systemd-boot.configurationLimit = 3;` leaves room for three ~85 MiB
unified images. Tight, but it fits.

So: **take the in-place path unless you already know lanzaboote is next**, in
which case reinstall once rather than twice. §5 covers both. The backup
precondition and the point of no return are the same either way.

## 4. Precondition: a verified, restorable backup

This is not step one. It is the gate. Do not re-encrypt or partition anything
until every box below is ticked.

**What must be backed up**, in priority order:

1. `~/.ssh/` — `github_id`, `gitlab_id`, `config`, `known_hosts`.
2. `~/.config/` (27 GiB) — includes `opencode/mcp-secrets.env` and
   `Yubico/u2f_keys`. The u2f credential is what `sudo` depends on; without it
   you re-register with `pamu2fcfg`.
3. `~/Documents` (20 GiB), `~/WebstormProjects` (24 GiB), `~/Downloads`
   (12 GiB).
4. `~/.thunderbird` (7.8 GiB) and `~/.var` (9.1 GiB, Flatpak app data).
5. `~/.local/share/JetBrains` (25 GiB) and
   `~/.local/share/xbox-firmware-vm` (24 GiB).
6. `~/.local/share/Steam/steamapps/compatdata` and `userdata` — the saves. Skip
   `steamapps/common`.
7. `/var/lib/tailscale`, or accept re-authenticating the node.
8. Any uncommitted work in this repo, and anything in other git checkouts that
   is not pushed.

Skip `/nix` (reproducible), `~/.cache`, and Steam game content.

**Where.** There is no second disk in this machine, so the destination is
external: a USB drive of 400 GiB or more, or the macOS machine over the
tailnet. Encrypt the backup medium — an unencrypted backup of the disk you are
encrypting is the same hole in a different shape.

**How to verify it is restorable.** A backup that has never been read back is
a hypothesis.

```sh
# Restore a sample to scratch and compare bytes, not timestamps.
mkdir -p /tmp/restore-check && cd /tmp/restore-check
# ... restore ~/.ssh, ~/.config/opencode, a few Documents here ...
sha256sum ~/.ssh/github_id ~/.config/opencode/mcp-secrets.env
sha256sum ./.ssh/github_id ./.config/opencode/mcp-secrets.env
```

The hashes must match. Also confirm the Thunderbird profile directory opens
and that a known git checkout's `git status` is clean after restore.

**Write the LUKS recovery passphrase on paper before you start.** If it lives
only in a password manager whose vault is on this disk, it does not exist.
Store it off-machine.

**Write a NixOS installer USB before you start**, on current 26.05 media, and
boot it once to confirm it works. You will need it either way, and you cannot
make one from an unbootable machine.

## 5. Ordered steps

Each step states what it changes and how to confirm it before continuing.

### Shared preparation (both paths)

1. **Back up and verify** per §4. Changes nothing on the disk. Verified by the
   hash comparison in §4. *Rollback: trivial, nothing has happened.*

2. **Record the current state off-machine.** Copy `lsblk -f` output, both
   filesystem UUIDs, and the contents of `/boot` (231 MiB) to the backup
   medium. Verified by the files existing on the external drive. *Rollback:
   trivial.*

3. **Write and test a NixOS 26.05 installer USB.** Boot it once and confirm you
   reach a root shell with the internal disk visible as `nvme0n1` and *not*
   mounted (`findmnt | grep nvme` returns nothing). *Rollback: unplug and boot
   normally.*

4. **Resolve the Secure Boot question** from §1 while the old ESP is still
   intact. Read-only; record the answer. *Rollback: trivial.*

Everything above is reversible. Everything below is not.

### Path A — in-place conversion (recommended)

5. **Verify the slack is where §1 says it is.** From the installer USB, with the
   root filesystem unmounted:

   ```sh
   e2fsck -f /dev/nvme0n1p2
   dumpe2fs -h /dev/nvme0n1p2 | grep -E 'Block count|Block size'
   blockdev --getsize64 /dev/nvme0n1p2
   ```

   Block count × block size must be at least 32 MiB smaller than the partition
   size. Expect 1,967,313,940,480 vs 1,999,857,319,424, a 30.31 GiB margin. If
   the margin is smaller than 32 MiB, shrink first — `resize2fs
   /dev/nvme0n1p2 <blocks>`, where `<blocks>` is
   `(partition_bytes / 4096) - 16384` for 64 MiB of headroom — then `e2fsck -f`
   again. `e2fsck` must report clean before going on. *Rollback: nothing
   changed.*

6. **Re-encrypt in place. This is the point of no return.**

   ```sh
   cryptsetup reencrypt --encrypt --type luks2 \
     --reduce-device-size 32M \
     /dev/nvme0n1p2
   ```

   It prompts for the passphrase that becomes keyslot 0. Expect 2–5 hours for
   1.82 TiB. Do not interrupt it. The default `checksum` resilience mode lets an
   interrupted run continue with `cryptsetup reencrypt --resume-only
   /dev/nvme0n1p2`, but a power loss mid-write is the scenario §4 exists for.
   Verify when it finishes:

   ```sh
   cryptsetup luksDump /dev/nvme0n1p2        # LUKS2, one keyslot
   cryptsetup open /dev/nvme0n1p2 cryptroot
   e2fsck -f /dev/mapper/cryptroot           # must be clean
   ```

   *Rollback: only from backup.*

7. **Enrol the YubiKey as a second keyslot and test both factors.**

   ```sh
   systemd-cryptenroll --fido2-device=auto --fido2-with-client-pin=yes /dev/nvme0n1p2
   cryptsetup luksDump /dev/nvme0n1p2     # two keyslots, one systemd-fido2 token
   cryptsetup close cryptroot

   # YubiKey + PIN. systemd-cryptsetup, not cryptsetup: the systemd-fido2
   # token type is implemented by systemd.
   systemd-cryptsetup attach testvol /dev/nvme0n1p2 - fido2-device=auto
   systemd-cryptsetup detach testvol

   cryptsetup open /dev/nvme0n1p2 cryptroot   # passphrase
   ```

   Do not proceed until both succeed. If `systemd-cryptsetup` is absent from
   the installer environment, defer the FIDO2 enrolment until after the first
   successful passphrase boot and do it from the running system — the
   passphrase slot alone is enough to boot. *Rollback: `cryptsetup luksKillSlot`
   and re-enrol.*

8. **Apply the repository changes** from §7.

   ```sh
   # The UUID of the crypto_LUKS container, NOT the ext4 UUID inside it.
   blkid -s UUID -o value /dev/nvme0n1p2
   ```

   Mount the container at `/mnt` and `/dev/nvme0n1p1` at `/mnt/boot`, edit the
   flake checkout on that filesystem, then:

   ```sh
   nixos-enter --root /mnt
   nix flake check /home/mitra/nix-config
   nixos-rebuild boot --flake /home/mitra/nix-config#nixos
   ```

   Then confirm, **before rebooting**, that the new initrd carries the device
   mapper and cipher modules. NixOS has no `lsinitrd`; unpack the cpio stream
   directly:

   ```sh
   zstdcat "$(readlink -f /nix/var/nix/profiles/system/initrd)" \
     | cpio -t 2>/dev/null | grep -E 'dm-crypt|dm-mod|aesni'
   ```

   Also check the declarative side, which is the part that actually drives it:

   ```sh
   nix eval --raw /home/mitra/nix-config#nixosConfigurations.nixos.config.system.build.initialRamdisk
   nix eval /home/mitra/nix-config#nixosConfigurations.nixos.config.boot.initrd.luks.devices --apply builtins.attrNames
   ```

   *Rollback: the previous generation is still in the boot menu, but it can no
   longer mount the now-encrypted root. Fix forward from the USB, or restore
   from backup.*

9. **Reboot and verify.** Expect the passphrase or YubiKey prompt under
   Plymouth. After login:

   ```sh
   lsblk -f                       # p2 FSTYPE crypto_LUKS, root on the mapper
   findmnt /                      # SOURCE /dev/mapper/cryptroot
   sudo cryptsetup status cryptroot
   ```

### Path B — backup and reinstall

Use this if you also want a 1 GiB ESP (§3).

5. **Partition.** Write a fresh GPT: 1 GiB ESP (`ef00`), remainder as the LUKS
   partition. **Point of no return** — the old root UUID `633bdaa4-…` stops
   existing. Verify with `lsblk -b`: p1 is 1,073,741,824 B and p2 fills the
   rest. *Rollback: only from backup.*

6. **Create the LUKS2 container.**

   ```sh
   cryptsetup luksFormat --type luks2 /dev/nvme0n1p2
   cryptsetup open /dev/nvme0n1p2 cryptroot
   ```

   Verify `cryptsetup luksDump` shows one keyslot and `/dev/mapper/cryptroot`
   exists. Record `blkid -s UUID -o value /dev/nvme0n1p2` — that is the
   `crypto_LUKS` container's UUID, **not** the ext4 UUID inside it. Using the
   wrong one here is the most common cause of a first boot that never finds its
   root.

7. **Enrol the YubiKey and test both factors**, exactly as Path A step 7.

8. **Create filesystems.** `mkfs.ext4 /dev/mapper/cryptroot`,
   `mkfs.vfat -F32 /dev/nvme0n1p1`, mount root at `/mnt` and the ESP at
   `/mnt/boot`. Verify with `findmnt -R /mnt`.

9. **Apply the repository changes** from §7 to a checkout of this flake — clone
   it from the remote or copy it from the backup — with the real partition UUID
   and the new ESP UUID. Verify `nix flake check` passes.

10. **Install.** `nixos-install --flake /mnt/etc/nixos#nixos`, or wherever the
    checkout lives. Verify it completes and
    `/mnt/boot/EFI/systemd/systemd-bootx64.efi` exists. *Rollback: reformat and
    reinstall; no user data at stake yet.*

11. **Reboot and verify** as in Path A step 9.

12. **Restore user data** per §4. Re-register the u2f credential with
    `pamu2fcfg > ~/.config/Yubico/u2f_keys` if that file was not restored, and
    re-authenticate Tailscale. Verify `sudo` still works and the git remotes
    authenticate.

### Shared finish

13. **Rotate the GitHub token and the Gmail OAuth client secret** and write the
    new values into `~/.config/opencode/mcp-secrets.env`. This closes the
    exposure that predates the migration and is not undone by encrypting the
    disk.

## 6. Rollback positions

| Stage | Rollback |
| --- | --- |
| Backup, verification, USB prep (steps 1–3) | Nothing has changed. Reboot normally. |
| Booted from installer USB, `e2fsck` and `dumpe2fs` run (steps 4–5) | Unplug it and boot the existing generation. |
| A: ext4 shrunk, if the slack check failed | `resize2fs` back to full size, `e2fsck -f`, boot normally. |
| **First `reencrypt` write (A) / partitioning (B)** | **Point of no return.** From here only the backup restores the previous state. |
| Keyslots enrolled, not yet rebuilt | Re-enrol freely with `luksKillSlot` and `systemd-cryptenroll`. Data is intact but encrypted (A) or not yet written (B). |
| A: config applied, not yet rebooted | The old generation is in the boot menu but can no longer mount root. Fix forward from the USB with `nixos-enter`. |
| B: installed, not yet booted | Reformat and reinstall. Data still only in the backup. |
| Boots and data restored | Normal NixOS generation rollback applies again: the boot menu lists previous generations, all now inside the container. |

Note that NixOS generation rollback does not help with anything in this
migration before the first successful encrypted boot. The installer USB is the
safety net until then.

## 7. Repository changes

One file to edit, one to add, and probably nothing in `boot.nix`. Keep the
generated-header warning in `hardware.nix` in mind: the `fileSystems` edit
there is unavoidable, but the LUKS block belongs in its own file.

**`hosts/nixos/hardware.nix`** — point root at the mapper device:

```nix
  fileSystems."/" = {
    device = "/dev/mapper/cryptroot";
    fsType = "ext4";
  };
```

The `/boot` entry is unchanged on Path A, which keeps the existing ESP. On
Path B, update `EC33-D653` to the UUID of the newly created ESP.

**`hosts/nixos/luks.nix`** (new, imported from `hosts/nixos/default.nix`):

```nix
{
  boot.initrd.luks.devices.cryptroot = {
    # UUID of the crypto_LUKS container on nvme0n1p2, from
    # `blkid -s UUID -o value /dev/nvme0n1p2`. Not the ext4 UUID inside it.
    device = "/dev/disk/by-uuid/REPLACE-WITH-LUKS-PARTITION-UUID";
    # `services.fstrim.enable` is on in modules/nixos/default.nix. Without
    # allowDiscards, TRIM stops at the container and the SSD never learns
    # which blocks are free. With it, the pattern of used blocks is visible
    # to anyone reading the raw device. On an SSD, take the discards.
    allowDiscards = true;
    crypttabExtraOpts = ["fido2-device=auto"];
  };
}
```

`crypttabExtraOpts` is the right mechanism here because
`boot.initrd.systemd.enable` evaluates to `true` on this host — verified, not
assumed. The scripted-initrd options (`boot.initrd.luks.fido2Support`,
`yubikeySupport`) do not apply and should not be set.

**`modules/nixos/boot.nix`** — most likely no change. The NixOS LUKS module
adds `dm_crypt`, `dm_mod` and the cipher modules to the initrd itself once
`boot.initrd.luks.devices` is non-empty, and the existing
`initrd.availableKernelModules` already lists `nvme`, `xhci_pci` and `usbhid`,
which is what the NVMe disk and the YubiKey need that early. Verify rather than
trust this: after `nixos-rebuild boot`, check the built initrd contains
`dm-crypt.ko` and `aesni_intel.ko` before rebooting. *Assumption to check on
this hardware.*

### Interaction with the Tack-pinned kernel

Measured: `boot.kernelPackages = pkgs.linuxPackages_latest`
(`modules/nixos/boot.nix:18`) resolves against the `nixpkgs` pin
(`nixos-26.05`) and evaluates to 7.3.7, matching the running kernel. The
`nixpkgs-kernel` pin (rev `c67afa6…`) is still passed into `boot.nix` as
`kernelPkgs` but is no longer referenced there. Worth tidying separately;
flagging, not fixing.

The practical consequence for this migration is small but worth stating. Every
kernel bump rebuilds the initrd and changes PCR 4, 8 and 9. With a passphrase
and a FIDO2 keyslot, nothing breaks: those factors are independent of boot
measurements. That is a further argument for the §2 recommendation. Had the
plan used a TPM policy over kernel-covering PCRs, every `fu`/`nh os switch`
would have become a lockout risk, and the Tack pin bumping
`linuxPackages_latest` on its own schedule would make the timing unpredictable.

LUKS itself needs no kernel feature that 7.3.7 lacks; dm-crypt and AES-NI are
long-standing.

## 8. Swap, hibernation and keyfiles

**Swap.** No change required. Swap is zram-backed
(`modules/nixos/default.nix:108`), 30.1 GiB on `/dev/zram0`, and
`swapDevices = []`. Compressed pages live in RAM and never reach the disk, so
there is no plaintext swap to cover. Keep it that way: do not add a swap file
or partition during the migration.

**Hibernation.** Already impossible — `boot.resumeDevice` is empty and there is
no disk swap. If you ever want it, the swap must be a device *inside* the LUKS
container (or its own LUKS device unlocked in initrd), plus `boot.resumeDevice`
pointing at it. This machine has 60 GiB of RAM (`MemTotal` 63,127,672 kB), so
that means carving out ~64 GiB — which the 30.31 GiB of slack cannot supply, so
it would have to come out of root. Note that hibernation and TPM auto-unlock
combine badly: the resume image contains the whole of RAM, including the
volume key, and the TPM will hand over the key to whoever resumes it. If
hibernation becomes a requirement, keep the interactive unlock factor.

**Keyfile in the initrd: no.** The initrd lives on the ESP, which stays
unencrypted vfat. A keyfile added via `boot.initrd.secrets` is appended to that
initrd in plaintext, on the one partition an attacker can read without
unlocking anything. It would defeat the entire migration. The only legitimate
keyfile pattern here is a *second* encrypted device unlocked by a keyfile
stored on the already-unlocked root — and there is no second device.

## 9. What this does not protect against

Full-disk encryption protects data at rest. Be clear about the rest.

**A running, unlocked machine.** Once booted and logged in, the volume key is
in RAM and every file is readable. `~/.config/opencode/mcp-secrets.env` is
plaintext to any process running as the user, which includes every agent and
every npm postinstall script. FDE does nothing here. Separate work: move those
secrets into a real secret manager, and reduce what runs as this user.

**Evil maid on the unencrypted ESP.** `nvme0n1p1` stays plaintext. Anyone with
physical access can replace the kernel or initrd with one that captures the
passphrase or the FIDO2 response and writes it somewhere, then restores the
original. Disabling the systemd-boot editor (`modules/nixos/boot.nix:28`)
blocked the trivial `init=/bin/sh` path, but not this one. The only real fix is
a signed and measured boot chain: lanzaboote, your own Secure Boot keys, a
unified kernel image, and a TPM policy over PCR 11. That is the follow-up
project, and it is also what would make TPM unlock worth enabling (§2).

**Cold-boot and DMA attacks.** The volume key sits in RAM while the machine is
on or suspended. DDR5 retains contents briefly after power-off. A Thunderbolt
or PCIe device can read memory directly if the IOMMU is not enforcing — note
there is a TBT4 hub (`2230:2012`) on this machine. Mitigations are partial:
ensure the IOMMU is on, prefer shutdown over suspend when leaving the machine
unattended for long, and do not leave the YubiKey in the port.

**Anything already leaked.** The GitHub token and Gmail OAuth client secret
have been on an unencrypted disk for the life of this install. Rotate them
(§5 step 13).

## 10. Time and risk

| Phase | Estimate |
| --- | --- |
| Shared: back up ~250 GiB to external USB 3, plus a verification read-back | 3–6 h, mostly unattended |
| Shared: installer USB and off-machine notes | 30 min |
| A: `e2fsck -f` on 1.82 TiB | 15–45 min |
| A: `cryptsetup reencrypt` of 1.82 TiB | 2–5 h, must not be interrupted |
| A: enrol and test keyslots | 20 min |
| B instead: partition, `luksFormat`, enrol, test keyslots | 45 min |
| B instead: `nixos-install` | 30–60 min, depending on substituter throughput |
| B instead: restore user data | 2–4 h |
| B instead: Steam re-download (798 GiB) | unattended, connection-dependent |
| Shared: config changes, rebuild, first boot, verification | 1 h |

Realistically: **Path A is 4–7 hours attended after the backup; Path B is a
full working day** plus unattended transfers. Do not start either on an
evening.

**The risk of being left unbootable is real, not theoretical.** The likeliest
failure is a first boot that cannot find or unlock the container — a wrong UUID
in `luks.nix`, an initrd missing a module, or a keyslot that was enrolled but
never test-opened. Each is recoverable from the installer USB by opening the
container manually and fixing the config via `nixos-enter`, which is why the
verification step after every stage above matters more than the speed. The
unrecoverable failure is a power loss during Path A's re-encrypt without a
verified backup. That single scenario is why §4 is a precondition and not a
step.

### Assumptions to check on this hardware

- Secure Boot's actual enforcement state (§1). Unverified; needs root, which
  this investigation deliberately did not take.
- The exact ext4 geometry. `stat -f /` reports 480,301,255 blocks of 4096 B,
  but `dumpe2fs -h` needs root and was not run. Re-check it in Path A step 5
  before trusting the 30.31 GiB margin.
- That the initrd built after the config change contains `dm-crypt` and
  `aesni_intel` (§7). Verify before the first reboot, not after.
- That `cryptsetup` and `systemd-cryptsetup` are both present in the installer
  environment. `systemd-cryptsetup` is on the running system, but `cryptsetup`
  itself is not in this system's PATH today, so the installer's inventory is
  the one that matters.
- That this firmware prompts correctly for a FIDO2 PIN under Plymouth. Not
  testable without performing the migration; if the prompt is unreadable,
  disable Plymouth temporarily and use the passphrase slot.
- Re-encrypt and `e2fsck` throughput on this SN770 under load. The estimates
  above come from typical NVMe figures, not from measurement here.
