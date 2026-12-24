---
id: ADR-0043
title: A remote agent names a file by its repository and path
status: proposed
date: 2026-12-24
review_on: 2027-06-24
tags: [agents, api]
components: [core, api, mcp]
code: [core:src/context.ts, core:src/for-files.ts, core:src/repo-url.ts, mcp:src/tools.ts, api:src/app.ts]
review_rule: A server without the code repository resolves a file from the repository URL and the path the caller sends, never from its own working directory, and says when the repository belongs to no component instead of answering that no decision applies.
related: [ADR-0003, ADR-0019, ADR-0030, ADR-0036, ADR-0040]
origin: agent
---

## Context

`adr_for_files` and `GET /api/for` find a file's component from the working directory of the process: the folder tells which repository it is, and the repository tells the components. On a developer's machine that works. A server that holds only the decision logs has no such folder, so the main question, which decisions govern this file, cannot be answered there. ADR-0030 left a remote MCP endpoint to a later decision.

## Considered options

- Clone every code repository on the server.
- Have the caller send component names.
- Have the caller send the repository's URL and paths relative to its root.

## Decision

A caller may give a `repository`, the URL of the code repository's git remote, with paths relative to the root of that repository. The server compares it with the `repo` of each component, in the normalised form Adrien already uses, so the SSH and HTTPS addresses of one repository are the same. A component whose `repo` is `.` lives in the log's own repository. The component's `root` and the anchors then apply as they do locally: both need only the path, not the code. Only a network address is accepted, never a local path or `file://`. The caller removes any user name, password or token from the URL first, and the server never logs or repeats one it receives.

A repository that no component names is reported as such, and is never an empty list that reads as permission. An absolute path, or one that leaves the repository, is refused. A server that has no working copy of the code requires `repository`; locally it stays optional and nothing changes.

The hosted version offers a remote MCP endpoint per workspace. It is separate from the API of `adrien serve`, which stays read-only and answers only GET and HEAD (ADR-0019, ADR-0023). It starts with the reading tools only. A person creates a token for their agent, tied to them, to one workspace and to reading, with an end date; it is shown once, stored as a hash and can be revoked. The agent never has more access than the person has at that moment.

Tools that write are not offered remotely until writing in the hosted version is decided. When they are, an agent proposes and never accepts (ADR-0003).

## Rationale

The agent already knows its repository: `git remote get-url origin` gives it. Cloning the code would ask customers for access to all of it to answer a question that needs only a path. Component names would move the mapping into every agent, where it would be guessed.

## Consequences

The answer covers the decisions but not checks that need the code, such as finding stale anchors, which stay with `adrien check` in the code repository. A fork has another URL and belongs to no component until its owner sends the original's. A `components` list in a code repository's `.adrien.yaml` is not seen by the server, so such a repository must also be named by `repo` in the log. A repository that moved needs its `repo` updated. The names of files are sent to the service, which the documentation must say.
