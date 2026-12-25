---
id: ADR-0042
title: The hosted version reaches repositories through an app installed on the forge, with short-lived credentials
status: accepted
date: 2026-12-24
review_on: 2027-06-24
tags: [storage, workflow]
components: [core]
code: [core:src/git.ts, core:src/context.ts]
review_rule: The hosted version never asks for, stores or logs a person's password or personal access token; it uses short-lived credentials from an app the customer installed, limited to the repositories they chose, and never writes to a default branch.
related: [ADR-0002, ADR-0003, ADR-0023, ADR-0030, ADR-0040, ADR-0045]
origin: agent
---

## Context

A self-hosted server reads a private log with one token that its operator supplies. A hosted version needs access to repositories of many organisations, to private ones above all, and ADR-0030 left open how it gets its git credentials and how a write reaches git.

## Considered options

- Each organisation pastes an access token or a deploy key.
- The service acts with the credentials of the person who signed in.
- The organisation installs an app on its forge and chooses the repositories it may reach.

## Decision

An administrator connects a forge by installing or authorising Adrien's app there, and chooses the repositories. The connection is made only after the forge confirms that this person administers that installation; an identifier received from the browser is not proof. The service asks the forge for a short-lived credential when it needs one, hands it to git for that one call, and does not write it to disk, to a clone's configuration or to a log. What must be kept (the app's own key, and a refresh token on a forge that requires one) is encrypted, and apart from the database that holds the connections.

A connection starts with read access to contents only. Permission to push branches and open pull requests is asked for separately, when an administrator turns on writing. A write always lands as a branch and a pull request, never on the default branch, and the pull request names the person who asked for it. A forge may not limit that permission to other branches, so the service enforces this itself and the documentation recommends branch protection.

Being able to sign in with a forge account gives no access by itself: what a person sees comes from their organisation and role in Adrien (ADR-0030, ADR-0040). The administrator who connects a repository is told that every member of the organisation will be able to read its decisions, whether or not they can read the repository on the forge.

When the app is removed or a repository is taken away, its clone and index are deleted. Each forge sits behind one interface, so that a second one changes no other part.

## Rationale

A pasted token usually reaches more than one repository, lives for months and belongs to a person who may leave. An app is limited to what was chosen, is visible on the forge, and is revoked there without asking Adrien. Acting as the signed-in person would make synchronisation stop when that person leaves.

## Consequences

A log on a forge without such an app, or behind a firewall, cannot use the hosted version, and self-hosting remains the answer there. The service must follow the forge's notices of removal, and check regularly in case it missed one. A person without access to the repository may read its decisions through Adrien, which is the administrator's choice to make.
