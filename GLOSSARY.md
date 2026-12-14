# Nix Config

Declarative configuration for the user's NixOS and macOS machines, including the OpenCode setup and its plugins.

## Hosts & layers

**Host**:
One of the two machines this config builds, described by a **Host record**.
_Avoid_: machine, system, box

**Host record**:
The checked-in description of a **Host** (**Platform**, hostname, user) that every layer receives.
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
An OpenCode plugin whose source lives in this repo, such as the **Model Router**.
_Avoid_: custom plugin, in-tree plugin

## Model Router

**Model Router**:
The OpenCode plugin that picks a model for each session from every registered **Backend**.
_Avoid_: model-match, modular router, model-router provider

**Router core**:
The agent-neutral part of the **Model Router** that holds **Backends**, **Admission** and routing policy.
_Avoid_: engine, library, SDK

**Agent adapter**:
The layer that binds the **Router core** to one coding agent, starting with OpenCode.
_Avoid_: integration, connector, plugin (alone)

**Router alias**:
The single `claude-agent/auto` model a user selects to let the **Model Router** choose a **Route**.
_Avoid_: auto model, Model Router provider, `model-match/auto`, `model-router/auto`

**Ownership**:
The **Model Router**'s claim on a session, held while it runs the **Router alias** or its **Route** and lost when the user picks another model.
_Avoid_: control, managed session

**Backend**:
One LLM source the **Model Router** can route to, local or cloud, named generically (such as `claude` or `mlx`) and mapped by each **Agent adapter** to that agent's own provider.
_Avoid_: provider (reserved for an agent's own concept), engine

**Family**:
A named line of models within one **Backend**, such as Opus or Sonnet, whose newest release stands for it.
_Avoid_: model line, series

**Tier**:
A **Family**'s capability level on one shared scale from 1 to 5 (5 most capable), declared by the user, so **Families** of different **Backends** are comparable.
_Avoid_: rank, level, class

**Route**:
The **Backend**, model and **Effort** a session runs on once the **Model Router** has chosen them.
_Avoid_: pin, routing decision

**Effort**:
The reasoning level a **Route** sets on its model, kept only where the model supports it.
_Avoid_: variant, reasoning effort, thinking level

## Classification

**Classifier**:
The local decision model that picks a **Candidate** and **Effort** for a session's first prompt.
_Avoid_: D3, decision server, judge

**Candidate**:
A model the **Classifier** may choose for a **Route**: the current release of one admitted **Family**.
_Avoid_: option, eligible model

**Bias**:
The user's global setting for how the **Classifier** trades local against cloud: `prefer-local`, `balanced` (default) or `best`.
_Avoid_: preference, mode, routing policy

**Backing model**:
The model the **Router alias** stands in for when no **Route** is classified, taken from its preferred **Family**.
_Avoid_: default model, base model

**Fallback**:
A **Route** to the **Backing model**, taken because the **Classifier** failed or gave no usable answer.
_Avoid_: default route, degrade

## Admission

**Resource**:
A measurable **Host** capacity, such as RAM, VRAM, unified memory, disk or CPU, that **Admission** checks.
_Avoid_: hardware, metric, memory (alone)

**Requires**:
What a local **Family** needs of each **Resource** to run; cloud **Families** need none.
_Avoid_: memoryGiB, footprint, requirements

**Reserve**:
The amount of a **Resource** a **Host** holds back from **Admission**.
_Avoid_: budget, headroom, buffer

**Admission**:
The check that lets a local **Family** become a **Candidate** only while the **Host**'s current **Resources**, less each **Reserve**, cover its **Requires**.
_Avoid_: gating, eligibility, capacity check

## Health & failover

**Failure kind**:
A named category of failed request, such as auth, quota, rate-limit or unreachable, whose fixed effect decides whether the **Backend** goes **Down**, for how long, and whether to **Failover**.
_Avoid_: error type, error class

**Probe**:
A cheap request, such as listing models, that shows whether a local **Backend** is healthy without spending an LLM request.
_Avoid_: ping, health check

**Down**:
The health state of a **Backend** after a failure whose **Failure kind** takes it down, lasting until **Recovery**.
_Avoid_: unhealthy, offline, unavailable

**Cooldown**:
The fixed period, set by the **Failure kind**, after which a **Down** **Backend** reaches **Recovery** on its own.
_Avoid_: backoff, timeout

**Recovery**:
A **Down** **Backend** becoming healthy again, when its **Cooldown** ends or sooner (such as once its login is fixed), which releases the **Failovers** that moved away from it.
_Avoid_: reset, heal

**Failover**:
Moving a session's **Route** after a failed request to another healthy **Backend** at the same **Tier**, else one **Tier** away (preferring the higher), at most once per turn.
_Avoid_: retry, switch, fallback

**Divert**:
Moving a new session's **Route** off a **Backend** that is already **Down**, before its first request, by the same rules as **Failover**.
_Avoid_: pre-emptive failover, skip

**Notice**:
The user-facing warning the **Model Router** emits on each **Failover** or **Divert**.
_Avoid_: alert, toast, event
