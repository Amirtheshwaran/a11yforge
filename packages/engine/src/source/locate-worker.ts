import { parentPort, workerData } from "node:worker_threads";
import { locateProblems, type WantedProblem } from "./locate.js";

/** Runs beside the server, so that code which is hard to read cannot hold up everything else. */
const { files, wanted } = workerData as { files: Map<string, string>; wanted: WantedProblem[] };
parentPort?.postMessage(locateProblems(files, wanted));
