---
id: ADR-0041
title: A workspace may hold other architecture artifacts next to its decision log
status: proposed
date: 2026-12-24
review_on: 2027-06-24
tags: [format, storage]
components: [core]
code: [core:src/config.ts]
review_rule: A workspace has exactly one decision log; any other architecture artifact is kept as files in git, is declared in the artifacts field of the log's adrien.config.yaml, and never binds code by itself.
related: [ADR-0001, ADR-0002, ADR-0032, ADR-0037, ADR-0040]
origin: agent
---

## Context

A workspace is one decision log (ADR-0032). Decisions are only a part of how a team describes its architecture: diagrams of its systems and components usually live beside them, often as text files in git, and nothing connects the two. Someone looking at a diagram cannot see which decisions govern a box, and someone reading a decision cannot see where its components sit.

## Considered options

- Keep a workspace to its decision log, and leave everything else to other tools.
- Connect to other tools through their APIs and copy their content.
- Let a workspace declare other artifacts, which are files in git like the log.

## Decision

A workspace still is its decision log: the log gives it its name, ids, components and approval by merge, and there is exactly one. The log's `adrien.config.yaml` may also declare **artifacts** in a new optional field. Each artifact has an id, a `kind`, a path, and a repository when it is not the log's own:

```yaml
artifacts:
  system:
    kind: c4
    path: architecture/workspace.dsl
```

The first kind is `c4`, a C4 model written in the Structurizr DSL. An element of the model names the Adrien component it stands for with the property `adrien.component`, so the decisions of that component can be shown on it. An element without the property has no decisions, and names are never matched by guessing.

An artifact is read from the default branch and is read-only in Adrien. It informs and never binds: only an accepted decision binds code (ADR-0002). An artifact that cannot be read, or an element that names an unknown component, is reported as a warning and hides nothing else. A kind that this version does not know is a warning too, so a newer log stays readable.

An artifact is untrusted input. Reading one never runs code from it and never fetches an address it names, and its path stays inside its repository. In the hosted version its repository must be one the organisation has connected (ADR-0040).

How the DSL is parsed and drawn, and any further kind, are left to later decisions.

## Rationale

Declaring artifacts in the log's configuration keeps them in git, reviewed by merge, and the same for the self-hosted and the hosted version. The link to components is what Adrien can add: components already connect decisions to code, so a diagram that names them connects all three. Copying content from other tools would make Adrien a second, stale home for it. The field is not called `sources`, because an ADR already has a field of that name for where the decision came from. An explicit property is a little work for the author, and is never wrong in silence.

## Consequences

The configuration gains an optional field. Versions released before it reject a log that uses it, as they do for any unknown field, so the release notes must say so. A log without `artifacts` is unchanged. Artifacts that exist only inside another tool are out of reach until they are exported as files.
