---
id: ADR-0045
title: In the hosted version a repository is connected by someone who administers it on the forge
status: accepted
date: 2026-12-25
review_on: 2027-06-25
tags: [storage, workflow]
components: [core]
code: [core:src/git.ts, core:src/context.ts]
review_rule: The hosted version connects a repository only when the forge itself confirms, at that moment, that the person asking administers that repository; each credential it then uses reaches that one repository.
related: [ADR-0040, ADR-0042]
origin: agent
---

## Context

ADR-0042 connects a forge only after the forge confirms that the person administers the installation of Adrien's app. On a forge such as GitHub, for an installation that belongs to an organisation, that means being an owner of the organisation. This shuts out people who administer one repository and nothing else, who are often the ones who keep its decisions.

## Considered options

- Require an owner of the organisation on the forge.
- Require that the person administers every repository the installation reaches.
- Ask for proof for each repository: the person administers that one.

## Decision

An administrator of the organisation in Adrien connects repositories one by one. The service asks the forge, as that person, which repositories they administer, and offers only those that the installed app also reaches. What the person grants for that question is not kept once it is answered. The forge's answer is the only proof: an identifier received from the browser is not, and the right to read or to write to a repository is not enough.

The proof is for one repository. A repository added to the installation later, a new installation, or a repository that moved to another owner needs a new proof. Each credential the service asks for is limited to one connected repository.

A connection belongs to the organisation in Adrien, not to the person who made it. It stays when that person leaves or no longer administers the repository. It ends when an administrator of the organisation in Adrien removes it, or when the forge no longer lets the app reach the repository.

The organisation's audit trail says who connected or removed which repository, and when.

This replaces, in ADR-0042, only the sentence that asks the forge to confirm that the person administers the installation. The rest of ADR-0042 stands, including the warning that every member of the organisation will be able to read the decisions.

## Rationale

The question that matters is whether this person may share this repository, and its administrator is who the forge trusts with that. Proof for each repository also keeps someone who administers one repository from opening the others of the same installation.

## Consequences

Connecting many repositories takes a choice for each. Someone who has since lost their rights on the forge leaves a working connection behind, which the owners of the repository can end on the forge, by taking it away from the app.

What the forge answers for each kind of right (owner, administrator, team, outside collaborator) must be tried on the real forge before this ships.
