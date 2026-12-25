---
id: ADR-0044
title: In the hosted version a person signs in by proving an email address, without a password
status: accepted
date: 2026-12-25
review_on: 2027-06-25
tags: [api]
components: [api]
review_rule: The hosted version never stores a password and never takes a provider's word for an email address; a person signs in by proving an address themselves, or with an account or passkey they linked after proving it.
related: [ADR-0030, ADR-0040]
origin: agent
---

## Context

ADR-0030 says that a person signs in to the hosted version through single sign-on, and that their organisation's identity provider decides who may sign in. ADR-0040 adds that a person may join an organisation by invitation, and may belong to several. Someone invited may have no identity provider at all, and someone in two organisations has no single one that speaks for them.

## Considered options

- Single sign-on only, through each organisation's identity provider.
- An account with a password.
- An account proved by email, with accounts elsewhere and passkeys linked to it.

## Decision

A person is an email address that they proved they read. They prove it with a code or a link sent to that address, which works once and for a short time. There is no password.

They may also sign in with an account at a provider, such as Google, Microsoft or GitHub, or with a passkey, once it is linked to their address. A provider's statement about an address is not proof. The first time an account is used, the person states their address, and types the code sent to it in the browser where they started; that mail holds no link, since a link opened by someone else would attach a stranger's account to their address. A passkey is added by someone already signed in. The person is told by email when a way into their existing account is added or removed, and can remove any of them, except their address.

Signing in gives access to nothing by itself. What a person sees comes from the organisations they are in and their role in each (ADR-0040).

Whether an organisation may require its own identity provider is not decided here.

This replaces, in ADR-0030, only the sentences that say a person signs in through single sign-on and that the identity provider decides who may sign in; and in ADR-0040, the possibility of joining an organisation through its identity provider: a person joins by an invitation. The roles, the default role and the self-hosted version do not change.

## Rationale

Everyone who can be invited has an email address, so nobody is shut out and an organisation has nothing to set up. A password that is not stored cannot leak or be reused. Some providers let people state an address they do not own: believing it would let someone enter another person's account.

## Consequences

Whoever can read a person's mail can sign in as them, and the service depends on mail being delivered.

When a company disables someone's work account, that person may still sign in with another way they linked. An administrator ends their access by removing them from the organisation, and the documentation must say so.
