---
name: qsar-evo-task-contract
description: For ORCHESTRATOR, establish or revise a runnable research contract with dataset identity, agreed metrics, evaluation boundaries, budget, artifacts, and human decision ownership before a new QSAR-Evo branch.
---

Write the contract in the user's current language. Use it for a new research branch or a material change in data, endpoint, evaluation, or resource scope; a routine status request does not need a new contract.

Read the actual workspace, available tools, relevant memory, and latest human instructions first. Use `qsar_project_read` to confirm the durable metric definitions and `config_revision`; carry that revision into the run contract. Ask only for unresolved user-owned facts or choices. In guided mode, ORCHESTRATOR derives routine modeling and statistical choices from the scientific goal and available data; do not turn the contract into a questionnaire about technical settings. Do not invent a dataset, endpoint, scientific objective, installed model, remote machine, or available API.

Record:

- Question, endpoint/units, intended use, and falsifiable success criterion.
- Dataset and label provenance; input hashes; unique identity key; exclusions and missing-value policy; train/validation/test membership; label-release and selection-exposure status.
- All project-agreed metrics, directions, units and meanings; fixed primary metric for model selection; comparison run when one exists; independent unit; planned uncertainty procedure; practical effect criterion if the user has one. An unavailable uncertainty estimate does not invalidate a correctly measured baseline, but cannot support a claim of improvement. No universal improvement or correlation cutoff.
- Current QSAR predictor or selected candidate, local/remote execution location, permitted compute and cost, time budget, dependencies, and explicit existing authorization. The research assistant uses the connection selected in application settings; routing and authentication are application-managed. Record connection-related constraints only when relevant, without requesting credentials or a new provider choice.
- Expected Script / Results / Artifacts, manifest location, reproducibility mode, and a bounded stopping condition.

Retrieve relevant project evidence with `qsar_memory_search` and `qsar_memory_read`, including closed directions and human corrections. For a new guided modeling choice, search the actual component catalog with `qsar_component_library_search` and read the proposed definitions with `qsar_component_library_read`, or delegate this bounded retrieval to IDEA. Pass current component IDs, catalogVersion and full definitions already read so the child need not repeat retrieval. Component prerequisites still require project evidence; a catalog entry does not establish usability or performance. Clarification-only work and an already selected proposal do not require another catalog search.

Use `qsar_knowledge_search` and `qsar_knowledge_read` to support applicability and comparison design after guided component retrieval; in expert mode, retrieve relevant priors when the technical question calls for them. The `model-candidates` collection contains high-level guides, not the component definitions. Reuse already-read prior entries with their IDs, revisions, libraryContentVersion and applicability; refresh when the question, inputs, entry revision, libraryContentVersion or evidence changes. Choose compatible inputs, model families or learning mechanisms for one informative comparison; a prior is not a measured result or a required model combination. Do not reread the entire library each round or copy private project records into it.

Independent specialist review is not independent data. Declare development-validation selection exposure and preserve a final test set when available. Keep the metric definition and comparison protocol fixed; do not change the primary metric after seeing scores. A protocol change starts a new comparison under the applicable project confirmation.

ORCHESTRATOR owns the contract. Each specialist gets a self-contained dispatch including applicable language, input paths, memory/run IDs, constraints, output contract, and exact latest human direction. Do not copy credentials or unrelated private records.

For an unresolved user-owned decision, ORCHESTRATOR calls `qsar_request_decision` with category, question, options, and `urgency: normal` by default. A `pending` response queues the Outbox item: preserve its ID, stop only dependent actions, and continue independent authorized work. `urgency: urgent` is reserved for an immediate blocking question. Pending, cancellation, an empty answer, or failure is never approval. Read `qsar_decisions_read` when resuming to reconcile answered decisions with the contract.

For input identity and split checks, ORCHESTRATOR can delegate [fingerprint](../../../recipes/fingerprint.mjs) and [audit-split](../../../recipes/audit-split.mjs) to the appropriate specialist. These read files only; they do not launch experiments, canonicalize chemistry, or establish absence of every form of leakage.

Return a concise handoff: `status: completed | blocked | failed`, contract/inputs, findings, artifacts, limits, and next recommendation or human decision. Completed means this contract task is done, not that a model has succeeded. Missing essential facts are blocked; a technical failure is failed. Preserve available failure evidence, and never restart a failed automatic run or expand its budget through the contract.
