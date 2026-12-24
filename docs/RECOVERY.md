# Lost master password

The master password is never stored. The vault key is derived from it and lives only in memory while the vault is
unlocked, so nobody can reset or recover it: not the app, not the server, not a maintainer. This is the same property
that makes a copied database useless to a thief (see [THREAT_MODEL.md](THREAT_MODEL.md)).

## First, look for the password itself

- A password manager or a note where you wrote it down.
- If you enabled auto-unlock, the password is in the file that `DIVERSIFY_MASTER_PASSWORD_FILE` points to on the server.
- A passkey registered earlier (Security, Passkeys) unlocks the vault from that browser without typing the password.

## If it is really gone

The keys stored in the old vault cannot be opened any more. What you can bring back are the wallets, from either of:

- **The recovery phrase.** Every bot wallet created from it is derived again from the same words.
- **A backup file** exported from Security, together with the password you set when you exported it.

Steps:

1. Start a fresh instance with an empty data volume. Keep the old volume until you have checked the result.
2. Sign in with your owner wallet and set a new master password.
3. On the "Bot wallets" step choose **I already have one**, or later open Security and use **Restore from backup**.
4. Check that the wallet addresses match the ones you had, then send funds on from the old addresses if needed.

The phrase and the backup file restore wallets and keys. Strategies, address book entries and history are not part of
them and have to be set up again.

## Finding every address of the phrase

Strategies take their addresses from the phrase in order, and a closed strategy's address is given to a later one
([ADR 0014](adr/0014-wallet-pool.md)), so the numbers in use stay close together. Accounts are `m/44'/60'/0'/0/N` on Ethereum and BNB
Smart Chain (one address on both) and `m/44'/501'/N'/0'` on Solana.

1. Start at 1 and go up. Account 0 is never given to a strategy; look at it once, older versions made a wallet there.
2. On a fresh instance, Wallets, **Add wallet**, from the recovery phrase makes the next account of a chain. Any wallet app that lists
   the accounts of a phrase shows the same addresses.
3. Look at each number on **every** chain. A number may have been used on one chain only: it counts as used if any chain has history.
4. Stop after 20 numbers in a row without history on any chain.

Money may be left on an address no strategy uses any more, so check them all, not only the ones you remember.

## Prevent it

Back up the recovery phrase when you create it, export a backup file after you add imported keys, and keep the password
in a password manager.
