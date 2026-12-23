# Projects and metrics

Choose an existing project from the top selector or click **New project**. Enter a name and at least one evaluation metric. Each metric needs a name and an improvement direction; unit and calculation definition are optional. Leave the folder blank to create a managed workspace, or provide an existing local folder. Renaming a project does not move its data or replace another project.

Project selection aligns research chat, records and metrics. Conversations stay with their projects; switching does not transfer messages or start an experiment. A project may contain multiple independent sessions that reuse saved project memory. The prior-knowledge library remains shared across projects.

Use **Project metrics** to update the name or metric definitions. Older projects use this same button for initial metric setup. Settings are durable and versioned; concurrent edits require a fresh read. Assistants retrieve the current contract with `qsar_project_read`. Changes affect future results, while existing points keep their original values, definitions and configuration revisions. Historical metrics remain selectable.

**Research records** opens with the **Research map** as its main view and a compact **Model performance** card alongside it. Arrows follow stored parent-to-child relationships; chapters are labels, and independent records remain roots. Scroll, zoom or fit the map, and open nodes for details. Search preserves matching records' real ancestors. A record list and source-event view remain available.

Use **Add child** on a node, or choose a parent while creating or editing a record. Choose **No parent (research starting point)** to detach it. Self-links, cross-project links and cycles are rejected. Human changes create a new revision without altering the historical node versions referenced by existing performance points.

In the performance card, choose one metric from the dropdown. If that metric has several endpoints, evaluation protocols, directions, units or calculation definitions, use the comparison-condition dropdown to select one separate group. Expand the table for exact values and record links. The horizontal axis represents experiments/models, not epochs. Raw results may worsen; best-so-far follows each metric's stated direction.

Record actually computed values manually or through research tools. Every point links to an exact node revision in the same project. Later node edits do not alter that link. Retracting an incorrect result preserves its value and reason; source links support traceability, not independent scientific validation. Try the [public solubility demo](DEMO.md) to inspect real calculations.
