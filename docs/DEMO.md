# Small solubility demo

Before importing into the data directory of a running desktop app, choose **Quit** from its system tray menu; closing the window alone leaves the app running. Run `node scripts/demo-solubility.mjs` from the repository root, or provide explicit `--home` and `--workspace` directories. Reopen the app after import to view the new content. Defaults use a separate demo home and never inherit the normal application's data or API settings. In an app using that home, select **ESOL small solubility demo** from the project list, then open Research records: the research map occupies the main area, with a compact performance card beside it. Import already registers the project; no separate folder-opening step is needed.

```powershell
node scripts/demo-solubility.mjs
```

Switch between MAE, RMSE and R2 using the metric dropdown, viewing one at a time with raw results and best-so-far values. If a metric has several comparison conditions, select one group from the second dropdown. The horizontal axis follows experiments/models, not epochs. Different endpoints, protocols, metrics, directions, units or calculation definitions remain separate. The map displays the demo's existing nine nodes and eight parent links; editing a relationship creates a new revision without changing the v1 references of old performance points. For your own work, choose **New project** and define at least one metric; an empty folder field creates a managed workspace. **Project metrics** saves versioned changes for future results while preserving existing points. See [Projects and metrics](PROJECTS.md).

The demo fits a training-mean baseline, a molecular-weight linear model, and a five-descriptor ridge model on 72 public ESOL molecules, evaluates the same 24 held-out molecules, and records all nine MAE/RMSE/R2 values with exact node revisions. The molecular subset and split are deterministic and independent of outcomes. No model API, extra dependency, parameter search, or automated chemistry preparation is used. Saved code and inputs permit offline recomputation; this small demonstration is not a validated scientific predictor.
