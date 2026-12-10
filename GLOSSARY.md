# Nix Config

Declarative configuration for the user's NixOS and macOS machines, including the OpenCode setup and its plugins.

## Hosts & layers

**Host**:
One of the two machines this config builds, described by a **Host record**.
_Avoid_: machine, system, box

**Host record**:
The checked-in description of a **Host** (platform, hostname, user) that every layer receives.
_Avoid_: host config, host args

**Platform**:
The operating-system family of a **Host**: NixOS or Darwin.
_Avoid_: OS, target

**Home layer**:
The user-level configuration for a **Host**, split into a portable common layer and one layer per **Platform**.
_Avoid_: home profile, user config

**Input pin**:
A locked revision of an external input, recorded by Tack instead of a flake lock.
_Avoid_: pin (alone), lock, flake input version

## OpenCode config

**Mutable config**:
The user's editable OpenCode settings files, which activation reconciles rather than replaces.
_Avoid_: managed config, generated config

**Reconciler**:
The activation step that merges the declared OpenCode settings into the **Mutable config** while keeping the user's own edits.
_Avoid_: migrator, seeder, config sync

**Launcher**:
The `oc` command that starts OpenCode behind Headroom compression.
_Avoid_: wrapper, oc script

**Local plugin**:
An OpenCode plugin whose source lives in this repo, such as the **model-match**.
_Avoid_: custom plugin, in-tree plugin

## model-match

**model-match**:
The OpenCode plugin that picks a model for each session from every registered **Backend**.
_Avoid_: Model Router, modular router, model-router provider

**Router core**:
The agent-neutral part of the **model-match** that holds **Backends**, admission and routing policy.
_Avoid_: engine, library, SDK

**Agent adapter**:
The layer that binds the **Router core** to one coding agent: OpenCode first, plus the read-only `modelmatch` CLI.
_Avoid_: integration, connector, plugin (alone)

**Router alias**:
The single `model-match/auto` model a user selects to let the **model-match** choose a **Route**.
_Avoid_: auto model, Model Router provider, `model-router/auto`

**Backend**:
One LLM source the **model-match** can route to, local or cloud, named generically (such as `claude` or `mlx`) and mapped by each **Agent adapter** to that agent's own provider.
_Avoid_: provider (reserved for an agent's own concept), engine

**Route**:
The **Backend**, model and effort the **model-match** pins a session to.
_Avoid_: pin, routing decision

**Classifier**:
The local decision model that picks a **Candidate** and **Effort** for a session's first prompt.
_Avoid_: D3, decision server, judge

**Candidate**:
A model the **Classifier** may choose for a **Route**: one current release per **Family** of a **Backend**.
_Avoid_: option, eligible model

**Family**:
A named line of models within one **Backend**, such as Opus or Sonnet, whose newest release stands for it.
_Avoid_: model line, series

**Tier**:
A **Family**'s position in its **Backend**'s ordering; equal tiers across **Backends** are interchangeable for **Failover**.
_Avoid_: rank, level, class

**Resource**:
A measurable host capacity, such as RAM, VRAM, unified memory, disk or CPU, read through the **Router core**'s Resources port and named by an open id.
_Avoid_: hardware, metric, memory (alone)

**Requires**:
What a **Family** needs from each **Resource** to run locally, declared in config; cloud **Families** declare none.
_Avoid_: memoryGiB, footprint, requirements

**Reserve**:
The amount of a **Resource** a host holds back from **Admission**, set per host.
_Avoid_: budget, headroom, buffer

**Admission**:
The check that lets a local **Backend**'s **Family** become a **Candidate** only while the host's current **Resources**, minus each **Reserve**, cover its **Requires**.
_Avoid_: gating, eligibility, capacity check

**Failure kind**:
A named category of failed request, such as auth, quota or rate-limit, with a fixed effect: how long the **Backend** stays **Down** and whether to **Failover**.
_Avoid_: error type, error class

**Probe**:
A cheap declared request, such as listing models, that a local **Backend** answers so its health is known without an LLM request.
_Avoid_: ping, health check

**Backing model**:
The model the **Router alias** stands in for when no **Route** is classified, taken from its preferred **Family**.
_Avoid_: default model, base model

**Effort**:
The reasoning level a **Route** sets on its model, kept only where the model supports it.
_Avoid_: variant, reasoning effort, thinking level

**Fallback**:
A **Route** to the **Backing model** taken because the **Classifier** failed or gave no usable answer.
_Avoid_: default route, degrade

**Failover**:
Moving a session's **Route** to another healthy **Backend** at the same **Tier** after a failed request, at most once per turn.
_Avoid_: retry, switch, fallback

**Divert**:
A **Failover** made before a new session's first request because its **Backend** is already **Down**.
_Avoid_: pre-emptive failover, skip

**Down**:
The health state of a **Backend** after a failure whose **Failure kind** takes it down, lasting until its **Cooldown** ends or its login is fixed.
_Avoid_: unhealthy, offline, unavailable

**Cooldown**:
The fixed period a **Backend** stays **Down** unless it **Recovers** earlier.
_Avoid_: backoff, timeout

**Recovery**:
A **Down** **Backend** becoming healthy again, which also releases the **Failovers** that moved away from it.
_Avoid_: reset, heal

**Ownership**:
The **model-match**'s claim on a session, held while it runs the **Router alias** or its **Route** and lost when the user picks another model.
_Avoid_: control, managed session

**Notice**:
The user-facing warning the **model-match** emits on each **Failover** or **Divert**.
_Avoid_: alert, toast, event
