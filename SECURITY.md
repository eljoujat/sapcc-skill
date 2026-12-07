# Security Policy

## Supported Versions

| Version | Supported |
|---|---|
| 2.x (latest) | ✅ |
| 1.x | ❌ |

## Reporting a Vulnerability

**Please do NOT open a public GitHub issue for security vulnerabilities.**

Report security issues by email: **youssef.el.jaoujat@gmail.com**

Include as much detail as possible:
- Description of the vulnerability
- Steps to reproduce
- Potential impact
- Suggested fix (if any)

You can expect an acknowledgement within **48 hours** and a resolution timeline within **7 days** for confirmed vulnerabilities.

## Security Best Practices for Users

- **Never commit `.env`** — the `.gitignore` excludes it by default; keep it that way
- Use a **dedicated HAC user** with the minimum required permissions (scripting console only)
- Keep `HAC_IGNORE_SSL=false` — it is refused on `*.commerce.ondemand.com` and should only be used for local dev
- Rotate `HAC_PASSWORD` regularly
- In CI/CD pipelines, use secrets managers (GitHub Actions Secrets, Vault…) rather than plain env files

## Agent threat model (built-in safeguards)

The skill assumes the calling agent can be wrong or manipulated (prompt injection through data returned by the instance, hostile repositories, typos).

- **Read-only by default.** Writes require `SAPCC_ALLOW_WRITE=true`, read from the real process environment *before* any `.env` is loaded (a `.env` cannot enable it).
- **Production and destructive actions** need `--allow-prod` and `--confirm <target>`, on top of write mode.
- **Groovy static scan** (best effort, not a sandbox) refuses process execution / JVM exit / dynamic code, and requires write mode for side effects.
- **Credentials only go to SAP-managed hosts** (`*.commerce.ondemand.com`, `*.ondemand.com`, or loopback for HAC), over HTTPS. Disabling TLS verification is refused on SAP hosts.
- **Strict CLI parsing**: unknown flags and invalid values fail with exit code 2.

Known limits: the safeguards stop mistakes and obvious abuse, they do not replace least-privilege credentials. Use a dedicated HAC technical user and a Cloud Portal API client limited to the roles you need, and prefer a read-only client when no write is expected.
