# Disposable USB recovery rehearsal

This is a rehearsal for the owner using **synthetic data and the existing disposable age key only**. It is not a production backup procedure. It can be prepared now and completed when the USB drive and a separate trusted device are available. Do not reformat the drive or remove existing files.

The phone currently has `~/bmr-test/test-key` and the downloaded synthetic challenge `~/storage/downloads/betweener-phone-test-20261126.age`. The expected recovered test message is `BETWEENER-SYNTHETIC-729614`. The owner previously used this key in an Android and Bitwarden test; it is not suitable as a production key.

## Prepare the encrypted test copy

1. Choose a new **test-only passphrase** and keep it separately from the USB. For the offline rehearsal, a legible paper copy stored in a secure location can be used. Do not send the passphrase or key in chat, put the passphrase on the USB, or place it in shell commands. A real recovery arrangement also needs a tested way to access its unlock material when the phone or vault is unavailable.
2. On the phone, open Termux and enter `cd ~/bmr-test`. Check that the following output file does not already exist; if it does, choose a different name rather than overwriting it:

   ```sh
   ls -l ~/storage/downloads/bmre-disposable-key-20261126.age
   ```

   A “No such file or directory” response is expected when it is absent. Do not delete an existing file to make room.
3. Run the following command. When prompted, the owner enters the test passphrase and confirmation privately; the passphrase is not a command argument and should not appear on screen. Entering a mismatched confirmation or receiving an error is a failure: stop and resolve it before copying anything.

   ```sh
   age -p -o ~/storage/downloads/bmre-disposable-key-20261126.age test-key
   ```

   This produces a passphrase-encrypted copy of the **disposable** identity. It does not encrypt or remove the original file in Termux. Confirm that the named encrypted file is present and nonempty with `ls -l` without displaying the key.
4. Before writing the USB, verify that it is the intended drive and has sufficient space. Copy **only** these encrypted test files to a clearly named new folder on the USB:

   - `bmre-disposable-key-20261126.age`
   - `betweener-phone-test-20261126.age`

   An Android USB/OTG file manager may copy them directly. If the USB must be attached to the computer instead, use an owner-accessible transfer of these two encrypted **synthetic** files; do not transfer `test-key`, `vault-test-key`, plaintext results, or the passphrase. Do not assume the real backup will use the same transfer route. Check that both filenames and nonzero sizes appear on the USB, then safely eject it.

## Restore on a separate device

Use a second trusted device that can read the USB and has an independently verified compatible age executable available. If the executable must be installed, use a trusted official source and verify its provenance before going offline. Do not expose a private key in a screenshot, chat, command argument or log.

1. Disconnect the second device from the network for the recovery exercise, if practical, after installing the verified tool. Insert the USB and copy the two encrypted synthetic files to a new empty private test folder. Note the actual executable and folder locations; do not rely on an unverified download or an unknown current directory.
2. From that folder, use age to decrypt `bmre-disposable-key-20261126.age` into a new temporary file named `recovered-disposable-key`. Enter the test passphrase only in age's interactive prompt. Never overwrite an existing file. Keep the decrypted identity on the trusted test device and do not display it.
3. Use `recovered-disposable-key` as the age identity to decrypt `betweener-phone-test-20261126.age` to a new temporary output. Read **only the recovered synthetic message** and compare it to the expected string above. Success requires the match with no decryption errors and no access to the original phone or Bitwarden during this step. If a wrong passphrase or corrupted file is tested, treat any partial output as untrusted and never publish it.
4. Record only the date, device used, test filenames, whether the USB was readable, whether the expected message matched, and pass/fail. Do not record the identity, passphrase, vault recovery code, or screenshots containing them. This verifies this disposable USB copy and device path; it does not establish durability of a real key, production coverage or an ongoing backup schedule.
5. After recording the result, explicitly remove the test identity and synthetic plaintext from the second device and verify they are no longer in the test folder. Remove only the exact named test files, never a whole drive or unrelated folder. Ordinary deletion does not guarantee secure erasure; device caches or snapshots may retain data. Handle any retained test USB/Drive/Bitwarden copies separately when the owner decides to end the rehearsal.

## Before a real backup

Select and review the actual backup format and production recovery workflow; choose the final key and its passphrase custody, create an independent offline copy, rehearse from a fresh device, and document rotation and recovery from a lost USB or lost vault. A real Storage backup also requires an authorized scoped reader, eligible-object manifest, deletion and retention rules, scheduler, monitoring and isolated restore tests. No protected-media capture is authorized by this rehearsal.
