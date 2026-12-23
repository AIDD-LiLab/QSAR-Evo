# Modeling options

The prior library contains **12 knowledge articles and 3 modeling guides**. Modeling options are grouped around what information to supply, which model family to consider, and how to learn. Choose what addresses the current task; there is no requirement to pick from every guide or test every combination.

| Guide | Options | Conditions and comparison |
|---|---|---|
| Features and inputs | Four groups: 2D structure and physicochemical properties; learned representations and pretrained embeddings; 3D geometry and conformers; task context and interactions | Check input quality, alignment and prediction-time availability; compare added information and missingness under comparable models and evaluation |
| Model families and optional models | Four families: linear and generalized linear models; neighbor and kernel methods; trees and boosting; neural and structured models. “Optional model: SVR” is one family-level choice | Select a small set based on sample size, representation, complexity and budget; compare with fixed inputs and evaluation boundaries and comparable selection budgets |
| Training and fusion mechanisms | Four groups: label and representation transfer; capacity and training constraints; information fusion and model ensembles; heterogeneity and distribution transfer | Choose a change addressing a specific bottleneck and state prerequisites; compare with the original approach and assess target-task benefit, stability and cost |

Each guide includes descriptions, applicability, limitations, inputs, steps and outputs. Algorithm names are options, not accuracy rankings or prescribed feature–model pairings. State a testable hypothesis, keep data and selection budgets comparable, then retain, revise or stop based on results. A listed name does not mean its implementation or dependencies are installed; check availability, licensing and resources before running it. The application does not bundle these model weights, and opening or saving a guide does not train a model.

Assistants consult entries as needed through read-only `qsar_knowledge_search` and `qsar_knowledge_read`. Browse with `collection: "model-candidates", query: "", limit: 30`. Users can still edit guides, add entries, change candidate membership or archive content in the desktop.

The 11 legacy candidate IDs remain readable with their compatibility content and history; they do not redirect to the three new guides. Unmodified legacy entries no longer appear in default lists. Locally edited legacy entries remain, retaining candidate membership and archive state, so a user-maintained library may contain more than three options. These retained entries are not added back to the default built-in set. See the [library guide](KNOWLEDGE-LIBRARY.md).
