import type { TeamProvider } from '../../../core/src/team.js';
import { assessTask } from './taskAssessment.js';
import { chooseModel } from './teamPolicy.js';
import { ExecutionBlocked, type SubscriptionEvidence } from './types.js';

/** Provider routing is a pure policy; coordination owns diagnosis and dispatch. */
export function chooseProviderModel(
  task: Parameters<typeof chooseModel>[0],
  evidence: SubscriptionEvidence,
  provider: TeamProvider,
  objective: string,
): ReturnType<typeof chooseModel> {
  if (provider === 'claude' && !task.override && !task.proposedChoice) {
    const { difficulty } = assessTask(objective, task.assessment);
    const deep = task.role === 'tester' || difficulty === 'complex';
    const family = difficulty === 'simple' && !deep ? 'sonnet' : 'opus';
    const effort = deep ? 'high' : 'medium';
    // Within a family the catalog lists the current generation first. Never fall back
    // to a lighter model for work that needs the stronger one.
    const model = evidence.models.find(
      (candidate) =>
        candidate.id.startsWith(`claude-${family}-`) && candidate.efforts.includes(effort),
    );
    if (!model)
      throw new ExecutionBlocked(
        'optimal_model_unavailable',
        'El catálogo de Claude no contiene ahora una combinación automática adecuada. Puedes elegir manualmente.',
      );
    const result = chooseModel(
      { ...task, override: { provider, model: model.id, effort } },
      evidence,
    );
    result.explanation = `Asignación automática: ${family === 'opus' ? 'Opus' : 'Sonnet'} con razonamiento ${effort === 'high' ? 'alto' : 'medio'} según dificultad y función; eficiencia aún no medida.`;
    return result;
  }
  const automaticNative = provider === 'antigravity' && !task.override;
  const result = chooseModel(
    {
      ...task,
      override:
        task.override ??
        (automaticNative
          ? {
              provider,
              model:
                (
                  evidence.models.find(
                    (model) =>
                      model.id.startsWith('gemini-') &&
                      model.id.endsWith(
                        task.role === 'tester' ||
                          assessTask(objective, task.assessment).difficulty === 'complex'
                          ? '-high'
                          : '-low',
                      ),
                  ) ?? evidence.models[0]
                )?.id ?? '',
              effort: 'default',
            }
          : null),
    },
    evidence,
  );
  if (automaticNative)
    result.explanation =
      'Asignación automática provisional sobre el catálogo nativo verificado; eficiencia aún no medida.';
  return result;
}
