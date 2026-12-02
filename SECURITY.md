# Security Policy

## Reporting a vulnerability

Please report privately through GitHub's **Report a vulnerability** (Security Advisories) on this repository rather than opening a public issue. Include steps to reproduce. This is an independent, volunteer-maintained project: we aim to acknowledge reports within 7 days, and there is no bounty.

## Design safeguards (as implemented)

- **Loopback only.** The Hub and the homepage's optional portal bind to `127.0.0.1`; the Hub's config refuses any other host. Remote use is expected only through a private overlay network (for example Tailscale Serve, never Funnel) in front of the loopback port.
- **One checkpoint for every action.** Agents call tools only through the Gateway, which checks the agent's tool allow-list, the permission level, standing permissions and approvals, writes an append-only, hash-chained audit record, and keeps an undo record.
- **Approvals are out-of-band.** The model's tool connection can never approve a confirmation or grant a standing permission; approval comes only from the owner (CLI, local UI or an approver device).
- **Untrusted content.** Text derived from email, documents or the web is treated as data; sessions that touch it never use standing permissions, and email-derived actions go to a review queue.
- **Privacy-sensitive domains.** Health and finance are stored in separate database files; requests in those domains are blocked from cloud models unless the owner enables it. Device tokens are stored only as SHA-256 hashes; secrets live in the macOS Keychain.
- **Nothing is bought, paid, booked or sent** on the owner's behalf; email sending is not implemented (drafts only).

## Limits of these safeguards

Automated tests, secret scanning and dependency audits reduce risk; they do not prove the software is free of vulnerabilities. This project has not had an independent security assessment. It is designed for a single owner on a trusted personal machine; do not expose it directly to the internet.

## Your responsibilities

Keep secrets out of the repository, rotate any credential you accidentally expose, keep dependencies updated, and respect the terms of every data source and AI provider you enable.
