# Research modes

QSAR-Evo offers two research modes, sharing the existing agent runtime, project memory, performance records and Decisions inbox.

| Mode | Intended workflow |
| --- | --- |
| Guided research | The researcher describes the biological study; the software handles routine modeling decisions through bounded research iterations. |
| Expert research | The researcher directs technical work and can use the existing Auto-iterate controls. |

## First launch and project settings

The first-launch question asks about machine-learning or deep-learning experience. Experience only recommends a default (new to machine learning: guided; experienced: expert); it does not restrict access to either mode. Choose later is available. Settings stores the preferred mode for new projects; existing projects without a mode remain expert. Selecting a mode does not send a model request or start computation.

Each project stores its own mode and study brief: research goal, local data location, endpoint, target column, measurement context, intended application and readout type. Guided mode reuses this brief and the metric suggestions and can discuss continuous and binary readouts. Metrics remain editable. Unknown or mixed readouts can be saved without metrics and clarified before starting automatic modeling. Changing the brief or metric contract pauses the active run and requires a new confirmation.

## Component catalog

The 35-definition catalog of features, models, training mechanisms and ensembles is the default candidate pool of guided research. Fresh guided IDEA sessions receive it in full, with a catalog version and content hash, and the read-only `qsar_component_library_search` and `qsar_component_library_read` tools stay available. See [Component catalog](COMPONENT-MODE.md).

## Projects saved under the removed component mode

Component-library modeling (a finite plan, a simple-ensemble comparison and a local predictor export) was removed on 2026-10-17; its code can be recovered from the checkpoint commit `11dbd50`. A project saved under it opens as a **guided** project:

- The study brief and metric contract are unchanged.
- The library text, plan and settings the mode had stored are kept verbatim as an archived record. Project settings show the library text read-only; the assistant does not use it automatically, so copy anything useful into the research brief.
- A finished workflow record stays in the project file.
- A component run that was still enabled stays stopped (`component_mode_removed`). Starting new research needs a new confirmation, like any other stopped run.
- A stored default-mode preference that named the removed mode becomes guided. New requests for the removed mode are rejected.

## Guided research

Open **Start guided research** in the action bar at the top of **Research chat**; expert projects use **Auto-iterate** in the same place. The dialog summarizes the study and its limits. One confirmation starts a bounded run tied to that project's selected root conversation. Reopen the same control to stop or adjust the limits. **Agents** provides execution history and statistics, with no duplicate run controls. The defaults for a new guided project are three evaluated rounds, two rounds without improvement, 30 minutes and 30 specialist dispatches. The controls can be changed before confirmation. Time and dispatch limits are not a guaranteed currency budget: model providers and optional tools have their own pricing.

The software supplies a staged research policy to ORCHESTRATOR and fresh specialist contexts. Each guided specialist receives its own operational policy, plus the actual project metric contract, configuration revision, brief, active loop limits and Outbox summary. See [research prompt design](RESEARCH-PROMPTS.md) for the role handoffs and public design references.

1. Audit data and resolve the biological meaning of the readout.
2. Declare development validation and establish a modest baseline.
3. Choose informative changes from supplied components using project evidence, prior knowledge and a bounded literature check (at the start and whenever measured limitations or a catalog gap make outside evidence useful); keep exploring structurally different families rather than nearby variants of one.
4. Implement, independently evaluate and record agreed metrics.
5. Preserve useful findings, failures and applicability limits.
6. Summarize results, uncertainty and the next useful experimental decision.

**Forced IDEA proposals.** Left alone, ORCHESTRATOR can choose every later candidate itself, and then the component catalog (which only IDEA receives in full) is never consulted again. A guided run can therefore require a fresh IDEA proposal at its start and after every N independently measured rounds. The loop dialog's *IDEA proposal interval* sets N for each confirmed run (new guided runs default to 2; 0 turns the requirement off; it cannot change while a run is active, and an API start without the field has no requirement). While a proposal is due the runtime refuses EXECUTE, shows `idea_due` in the live status and tells ORCHESTRATOR to dispatch IDEA first, passing the measured results, the families already tried and the current best. IDEA itself is never refused by the rule, final delivery is never gated, and when too few specialist calls remain for IDEA, an experiment and its evaluation, the last experiment may still run.

**ORCHESTRATOR's boundary.** In guided mode ORCHESTRATOR cannot run commands (as before) and also cannot edit or write files: script fixes, implementation and corrected deliverables go to EXECUTE, so that code is written and run by the specialists the design names. Expert mode keeps ORCHESTRATOR's file tools.

These are conditional instructions, not a fixed training algorithm or a guarantee of model quality. Routine features, model families, optimizers and debugging belong to the assistant. Biological interpretation, units, censoring, replicates, assay changes and scope expansion belong to the researcher. Missing scientific facts must not be invented. Unresolved choices enter Decisions. Urgent questions use the runtime's blocking wait; ordinary questions remain queued while independent work continues. Avoiding work that semantically depends on an ordinary unanswered choice is a research-policy instruction, not an automatic dependency detector.

Automatic selection uses development-validation results. A final test assessment is separate, with automatic iteration disabled first, and must not become a repeated tuning target. The runtime compares evidence within the same performance group, metric definition and project configuration. A completed model response without valid associated performance evidence does not count as a measured evaluation. ORCHESTRATOR declares exact EXECUTE run IDs for the evaluation; valid result points confirm which of those runs were actually assessed. Only confirmed coverage closes an execution. Imported evidence uses an explicit empty scope; absent legacy scope is unknown and closes no execution. Agents, cycle memory and automatic iteration share this measured-outcome classification, distinguishing it from transport completion. Runtime best-score and patience calculations use measured point estimates; they do not establish statistical or practical improvement. EVALUATE reports those judgments separately, and a valid first baseline does not require an invented comparison or uncertainty interval.

## Runtime boundaries

Runs carry a unique identity, confirmed configuration revision and root-conversation owner. The start request is stored as a digest, and the loop waits for that exact request to be accepted in its owner conversation. Starting from a stale dialog fails. Stopping or editing a project prevents queued continuation and cancels the active bound run. A failed main request, role failure, missing evaluation evidence, exhausted budget or stalled progress prevents another automatic round. Restarting the application pauses unfinished runs while preserving their records and limits. A later human question can still ask for a summary. A fresh run requires explicit confirmation.

The software enforces role ownership, budgets, evidence eligibility and cancellation. The model is still responsible for following the scientific policy and producing valid experiments; users should inspect study assumptions and results. This feature does not imply that every possible workflow is scientifically correct.

