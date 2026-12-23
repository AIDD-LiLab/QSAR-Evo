# Component catalog

**Component-library modeling was removed as a research mode on 2026-10-17.** QSAR-Evo now has two modes, guided and expert ([research modes](RESEARCH-MODES.md)). What remains of the component work is the catalog, which guided research uses as its default candidate pool. This page describes the catalog and what happened to the removed mode.

## The catalog

Catalog version 2 holds **35 definitions** of features, models, training mechanisms and ensembles. It is unchanged by the removal. Every definition has:

- an ID, a kind (`feature`, `model`, `training` or `ensemble`), a title, inputs, an output type and requirements;
- an **implementation class** that says how it can actually be built: `bundled` (a simple method with a reviewed adapter id), `local` (the installed scientific Python stack, no download), `download` (a public package, pretrained weights or public data, fetched with source, version, license and hash recorded) or `external` (proprietary software or user-supplied inputs);
- three short practical hints, `use_when`, `how` and `watch_for`, which are starting points to test, never measured results;
- two historical fields, `readiness` and `adapter`, from the retired finite runner. They never limit guided research: `requires_adapter` does not forbid implementing a method, and `ready` does not verify that a project's data or environment are usable.

The definitions are generalized, not copied competition scripts or fixed winning weights.

## How guided research uses it

- Fresh guided IDEA sessions receive all current definitions in one bounded runtime block (`guidedIdeaCatalogContext`), with the catalog version and a content hash, so IDEA needs no search for them. Exposure is recorded as an audit event; it shows what was supplied, not what was selected, run or effective.
- The read-only tools `qsar_component_library_search` and `qsar_component_library_read` remain for the case where the block is missing or stale. They read bundled definitions only: they inspect no project data, train nothing and change no mode.
- Prior knowledge articles (`qsar_knowledge_search` / `qsar_knowledge_read`) support applicability and comparison design after the catalog. The catalog and the editable prior guides are different things.
- A guided EXECUTE agent may implement any `bundled`, `local` or `download` entry within the authorized scope, installing public packages only into a project-local directory with provenance recorded.
- Expert mode receives no injected catalog.

## What was removed

The finite workflow (`planning → testing → evaluating → exporting`) with its tools `qsar_component_inspect`, `qsar_component_plan`, `qsar_component_run`, `qsar_component_evaluate`, `qsar_component_status` and `qsar_component_export`; the numeric-descriptor Ridge / ExtraTrees runner; the list-parsing settings, the project settings fields and progress panel; and the exported local browser predictor with its server. The code is recoverable from commit `11dbd50` (the checkpoint taken just before the removal). A predictor that was already exported is a self-contained folder and keeps working without the application.

## Projects saved under the removed mode

They open as guided projects and lose no record. The brief and metrics are unchanged. The library text, plan and settings are kept verbatim as an archived record (read-only in project settings, not used by the assistant automatically). A finished workflow record stays in the project file. A run that was still enabled stays stopped until a new confirmation. See [Projects saved under the removed component mode](RESEARCH-MODES.md#projects-saved-under-the-removed-component-mode).

