/** Delivery consumes the original run's remaining budget, never a new round. */
export const DELIVERY_STOPS = new Set(['max_rounds', 'target_reached', 'no_improvement'])

export function guidedDeliveryStatus(project, status, dispatches, points) {
  if (project.research.mode !== 'guided' || !project.loop.delivery_requested) return status
  const saved = project.loop.delivery
  const completed = saved?.phase === 'completed' && !project.loop.halt_reason && ['dispatch_limit', ...DELIVERY_STOPS].includes(status.stop_reason)
  if (!completed && !DELIVERY_STOPS.has(status.stop_reason)) return { ...status, ...(saved ? { delivery: saved } : {}) }
  const primary = points.filter(point => point.group_id === status.group_id && !point.retracted && point.source?.valid === true &&
    point.project_config_revision === project.config_revision && Number.isFinite(point.value) && point.provenance?.role?.toLowerCase() === 'evaluate' &&
    dispatches.some(run => run.role === 'evaluate' && !run.delivery_token && run.status === 'completed' && run.loop_run_id === project.loop.run_id &&
      run.parent_session_id === project.loop.owner_session_id && run.run_id === point.provenance?.session_id &&
      point.created_at >= run.started_at && point.created_at <= run.ended_at))
  primary.sort((a, b) => (status.direction === 'maximize' ? b.value - a.value : a.value - b.value) || a.created_at.localeCompare(b.created_at))
  const selected = saved?.selection ? primary.find(point => point.id === saved.selection.point_id) : primary[0]
  if (!selected) return { ...status, ...(completed ? { stop_reason: 'delivery_invalidated', should_continue: false } : {}), delivery: { ...saved, phase: completed ? 'invalidated' : 'blocked', reason: 'No current independently validated selection remains.' } }
  if (completed) return { ...status, delivery: saved, stop_reason: 'delivery_completed', should_continue: false }
  const selection = saved?.selection ?? { point_id: selected.id, node_id: selected.node_id, node_revision: selected.node_revision,
    label: selected.label, metric: selected.metric, value: selected.value, endpoint: selected.endpoint, evaluation: selected.evaluation,
    evaluated_run_ids: selected.evaluated_run_ids ?? [] }
  const delivery = { phase: 'execute_ready', ...saved, selection }
  const roles = { execute_ready: ['execute'], executing: [], evaluate_ready: ['evaluate'], evaluating: [], completed: [], blocked: [] }
  const remaining = status.max_dispatches - status.dispatches_started
  const needed = delivery.phase === 'execute_ready' ? 2 : delivery.phase === 'evaluate_ready' ? 1 : 0
  const stop_reason = delivery.phase === 'completed' ? 'delivery_completed' : delivery.phase === 'blocked' ? 'delivery_failed' :
    remaining < needed ? 'delivery_budget' : null
  return { ...status, selection_stop_reason: status.stop_reason, stop_reason, delivery, allowed_roles: roles[delivery.phase] ?? [],
    should_continue: !stop_reason && !status.awaiting_start }
}

export const DELIVERY_POLICY = `Model selection has ended. This is delivery of the independently selected configuration inside the original confirmed scope, not another development round. Follow only the steps for your assigned role and preserve measured development artifacts.

EXECUTE delivery steps, in order:
1. Read the frozen selection node and its source artifacts. Recover the exact selected configuration, authorized development inputs and supplied unlabeled prediction inputs. If these cannot be established, report blocked; never substitute another model.
Establish identity through recorded configuration, estimator parameters, artifact hashes and saved-model reload checks, not arbitrary source-whitespace or regex occurrence-count gates; preserve the frozen recipe and independent EVALUATE requirement.
2. Reuse an existing saved model already fitted on all authorized development data when its exact configuration and fit-data identity are evidenced. Otherwise fit that unchanged selected configuration once on those data and save it. A redundant refit is not required. Keep the measured selection files intact.
3. Provide a prediction entry point that loads the saved model without training and accepts an output-path argument. Run it with qsar_run_python directly to produce predictions for the supplied unlabeled compounds. Verify input coverage and finite output before handing off; do not introduce a prediction-mean threshold or another ad hoc statistical acceptance rule.
4. Write final_manifest.json at the workspace root as valid JSON: schema_version="qsar-evo-delivery-v1"; selected_point_id equal to the frozen point_id; selection_node_id and selection_node_revision equal to its exact source; model_path, predictions_path and prediction_entrypoint as existing, distinct workspace-relative files. Include the unchanged selected configuration, input hashes and existing fit evidence. Record prediction_invocation={executable: absolute existing Python path, args: exact argument array}, used with script=prediction_entrypoint and the workspace as cwd. Also record reload_check={args: exact argument array using a separate output path, predictions_path: that workspace-relative output path}, so the audit can replay without overwriting measured predictions. Return the manifest path and any actual unresolved error.

EVALUATE delivery steps, in order:
1. Read the manifest, frozen selection evidence and prediction entry point. Independently check selection/configuration identity, authorized fit-data identity and isolation of unlabeled prediction inputs from fitting or selection. Preserve all model, prediction, entry-point and selection files; do not repair them during the audit.
2. Invoke the saved-model prediction entry point in a fresh Python process with ONE direct qsar_run_python call, using prediction_invocation.executable, script=prediction_entrypoint and reload_check.args. Write replay predictions only to reload_check.predictions_path. Do not launch or capture this process from an audit script: no nested subprocess.run, check_output, Popen, shell redirection or captured pipes. The tool supplies the real exit status and traceback.
3. Write a small independent audit script, then run it in a SECOND direct qsar_run_python call. It reads existing files only: check exact expected IDs/row coverage with no duplicates, finite predictions, saved versus reloaded prediction parity with a stated numeric tolerance, and actual input/model/prediction/entry-point SHA-256 hashes. Use the replay output from step 2; this audit script must not spawn another process, train or alter deliverables. Save its check results as an audit artifact. Require every applicable check to pass; an execution or evidence failure remains a blocker.
4. Promptly save a research audit node with actual file/tool evidence, registering final_manifest.json and each of the three files it names as input artifacts, plus the audit evidence. Then call qsar_delivery_record with verified=true only after all required checks pass, using the returned node ID/revision and the frozen selected point. The runtime verifies the manifest and registered artifact fingerprints. Finish with actual artifact paths or the exact blocker; do not spend remaining calls on optional analysis.

Delivery must not add a candidate, feature, hyperparameter, ensemble weighting, threshold, split, external data or test labels. Do not rerun cross-validation, start search, compute new uncertainty analyses or add global prediction-mean/variance acceptance gates. Those are new modeling work, not delivery requirements. A strange prediction distribution alone is not proof that faithful reload or identity checks failed; report such an observation without inventing a new criterion. EVALUATE does not refit, tune or repair; if an actual mandatory check fails, preserve evidence and report it. qsar_performance_record is unavailable: no new development point or selection round may be created. The original confirmed total time and dispatch limits still apply.`
