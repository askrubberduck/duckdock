# Security policy

## Report a vulnerability

Do not open a public issue.

1. Use [a private report on GitHub](https://github.com/askrubberduck/duckdock/security/advisories/new).
2. If you cannot, write to hi@duckdock.dev.

Give the duckdock version, the operating system of the client and of the host, the steps, and what an attacker gets.
Remove your own tokens and keys from the logs.

Run the steps yourself before you send them. A report without a reproduction that works gets closed. This applies to a
report that an agent wrote too.

The fix and the advisory come out together. The advisory names you, unless you ask it not to.

## Supported versions

Only the latest release gets security fixes. Update before you report.

## What duckdock trusts

duckdock runs coding agents on your machines, as your user. These limits are known. A report that only repeats one of
them is not a vulnerability. A way around a protection that the documentation promises is one.

- **Agents act as you.** The default permission mode is `bypass`: the agent asks nothing before it runs a tool. Pick
  `ask` for approvals.
- **A process of your user can do what duckdock can.** Only a separate OS user or a sandbox closes this.
- **Secrets on a host are plain text** in files that only your user can read. The vault is plain text too. Encrypt the
  disk and its backups.
- **The remote panel gives a paired device wide control.** [docs/remote.md](docs/remote.md) tells what a device can do
  and what the panel does not protect against.

[docs/security.md](docs/security.md) has the full model: each boundary, what closes it and what stays open.
[README.md](README.md) tells how to use it in "Trust, secrets, approvals".
