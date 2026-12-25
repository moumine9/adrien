---
id: ADR-0046
title: Require Node 26 or later
status: proposed
date: 2026-12-25
review_on: 2027-06-25
tags: [storage]
components: [core, cli]
code: [core:src/index-db.ts, core:src/sqlite.ts, cli:package.json]
review_rule: The index uses node:sqlite with FTS5 and needs no native build; the packages, the CI and the documentation all name Node 26 as the minimum version.
related: [ADR-0005]
origin: agent
---

## Context

ADR-0005 keeps the index in the SQLite built into Node, with FTS5 for search, and sets the minimum at Node 22.13. That minimum is wrong: tried version by version, FTS5 is missing from Node 22.13 to 22.15 and present from 22.16. On an older version search cannot work, although the package says it is supported.

## Considered options

- Node 22.16 or later, with Node 24.
- Node 26 or later, the current LTS.

## Decision

Adrien requires Node 26 or later. The index stays as ADR-0005 decided: node:sqlite, an FTS5 table, a git-ignored folder next to the log, synchronised from the files by hash.

A later LTS becomes the minimum only by a new decision, not by a routine update.

This supersedes ADR-0005 once accepted.

## Rationale

The project is young, so this is the cheapest time to raise the minimum. One version to support means one to test, and the code can use what that version offers.

## Consequences

People on Node 22 or 24 must update Node before they can use the next version of Adrien, although both still receive fixes. This includes the places where `npx adrien` runs in a team's own CI.
