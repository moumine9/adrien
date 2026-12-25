---
id: ADR-0040
title: In the hosted version an organisation is the boundary no data crosses
status: accepted
date: 2026-12-24
review_on: 2027-06-24
tags: [storage, api]
components: [core, api]
code: [core:src/context.ts, core:src/common.ts, core:src/git.ts, core:src/log.ts, core:src/view.ts, core:src/index-db.ts]
review_rule: In the hosted version every clone, index, query, credential and log line belongs to one organisation, and nothing written in a log's files (its common field included) can make the server read outside that organisation.
related: [ADR-0001, ADR-0023, ADR-0030, ADR-0032, ADR-0034, ADR-0044, ADR-0045]
origin: agent
---

## Context

ADR-0030 separates the self-hosted server from a hosted version that knows people, and ADR-0032 lets an instance serve several workspaces. Neither says what keeps two organisations apart on one instance. Self-hosted, one operator owns every log, so Adrien trusts what a log says: its `common` field may name any path or git URL, clones are cached once per URL for the whole server, and every clone uses the credentials of the process. In a hosted version a log's files are written by a customer, and that trust no longer holds.

## Considered options

- One server and one disk per organisation.
- One service for all, with every piece of data keyed by its organisation.
- One service for all, with access checked only where a page or an endpoint is served.

## Decision

An **organisation** owns workspaces, people and roles, connected repositories and credentials. A workspace belongs to exactly one organisation, and its name is unique inside it. A person may belong to several organisations, joins each through that organisation's identity provider or by an invitation, and holds roles in each separately; whoever creates an organisation is its first administrator. ADR-0030's default role applies to a person once they are in the organisation.

Every clone, index, query, cache entry, credential and log line is keyed by the organisation. Two organisations that connect the same repository get two clones, each made with its own credentials. In the hosted version the core receives the cache location and the credentials as arguments for each call; reading them from the environment stays the default for self-hosting only.

A log's files are untrusted input. In the hosted version `common` is accepted only when it leads to the log of another workspace of the same organisation, by its git URL or by a relative path that stays inside the same clone. Anything else is reported as unreadable, with the same message whether or not it exists, and is never fetched. No symbolic link and no path in a repository or its configuration (`adr_dir` included) can make the server read or write outside its clone.

A request resolves only the organisation and the workspace it names, after checking that the person may see them. One that may not be seen answers as one that does not exist, and no error lists the names of others.

The service's own database holds people, roles, connections and an audit trail. It never holds the only copy of a decision (ADR-0001): the clones and indexes can be deleted and rebuilt from the repositories.

Self-hosted `adrien serve` does not change: no organisations, and `common` works as ADR-0034 says.

## Rationale

Checking access only at the endpoint leaves everything beneath it shared, and one forgotten check shows a customer's decisions to another. With the organisation in the key, a missing check finds nothing instead of someone else's data. A server per organisation isolates more, but costs more to run and update; the key makes it possible to move one organisation to a server of its own later.

## Consequences

The core gains an explicit cache location, credentials and a rule for `common`, with today's behaviour as the default. A repository connected by two organisations is cloned twice. Tests must show that a log of one organisation cannot read another's through `common`, by URL or by path, even when the other clone already exists.
