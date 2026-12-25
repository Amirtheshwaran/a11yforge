/** What the API and the deploy scripts use. Engine code imports its own modules directly. */
export { newRunId } from "./interaction/runner.js";
export { RunArtifactError, buildRunViewModel, findDemoRunId, listRunSummaries } from "./runview/read-model.js";
export { isPrivateTargetsAllowed, TargetRejectedError, validateTargetUrl } from "./explore/target.js";
export { runExploration, type RunExplorationOptions } from "./explore/orchestrator.js";
export { findInRepository } from "./source/connect.js";
export { repositoryAt, RepositoryError } from "./source/repository.js";
export { collectSpendLedger, runAutonomousRepair, type AutorunResult } from "./autorun/pipeline.js";
