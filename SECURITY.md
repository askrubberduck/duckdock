# Security policy

## Report a vulnerability

Do not open a public issue.

1. Use [a private report on GitHub](https://github.com/askrubberduck/duckdock/security/advisories/new).
2. If you cannot use it, write to hi@duckdock.dev.

Remove your own tokens and keys from the logs. Then give this information:

- the duckdock version (`duckdock --version`);
- the operating system of the client and of the host;
- the steps;
- what an attacker gets.

Run the steps yourself before you send them. The maintainer closes a report without a reproduction that works. This also
applies to a report that an agent wrote.

The maintainer publishes the fix and the advisory together. The advisory names you, unless you ask for no name.

## Supported versions

Only the latest release gets security fixes. Update before you report.

## What duckdock trusts

duckdock runs coding agents on your machines, as your user. These limits are known. A report that only repeats one of
them is not a vulnerability. A way around a protection that the documentation promises is a vulnerability.

- **Agents act as you.** The default permission mode is `bypass`: the agent asks nothing before it runs a tool. If you
  want approvals, select `ask`.
- **A process of your user can do what duckdock can.** Only a separate OS user or a sandbox closes this.
- **Secrets on a host are plain text** in files that only your user can read. The vault is plain text too. Encrypt the
  disk and its backups.
- **The remote panel gives a paired device wide control.** [docs/remote.md](docs/remote.md) tells what a device can do
  and what the panel does not protect against.

[docs/security.md](docs/security.md) has the full model: each boundary, what closes it and what stays open.
"Trust, secrets, approvals" in [README.md](README.md) tells how to set up a project's scripts and secrets.
