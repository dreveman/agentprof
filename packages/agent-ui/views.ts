// SPDX-License-Identifier: Apache-2.0
// The file with the steps to each view.

export type Step = readonly [action: string, ...args: unknown[]];

export interface View {
  readonly file: string;
  readonly steps: readonly Step[];
}

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

function problemWith(step: unknown): string | undefined {
  if (!Array.isArray(step) || typeof step[0] !== 'string') return 'must be a list that starts with the name of a tool';
  const [action, first, second] = step as [string, unknown?, unknown?];
  if (action === 'look') return step.length === 1 ? undefined : 'takes nothing else';
  if (action !== 'click') return step.length <= 2 && (first === undefined || isObject(first)) ? undefined : 'takes one object with the arguments of the tool';
  if (typeof first !== 'string' || first.trim() === '') return 'needs the name of what to click';
  return step.length <= 3 && (second === undefined || (Number.isInteger(second) && (second as number) > 0)) ? undefined : 'takes a name and a number from 1';
}

/** Reads the file, or says everything that is wrong with it. */
export function parseViews(text: string): View[] {
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch (error) {
    throw new Error(`The file with the views is not valid JSON: ${(error as Error).message}`);
  }
  if (!isObject(data) || Object.keys(data).length === 0) {
    throw new Error('The file with the views must be an object: {"NAME.json": [STEP, …]}.');
  }
  const problems = Object.entries(data).flatMap(([file, steps]) => {
    const wrong = [];
    // The files go next to the page of the report, and nowhere else.
    if (!/^[\w][\w.-]*\.json$/.test(file)) wrong.push(`"${file}" must be a file name that ends in .json, without a folder.`);
    if (!Array.isArray(steps)) wrong.push(`"${file}" must have a list of steps.`);
    else {
      steps.forEach((step, index) => {
        const problem = problemWith(step);
        if (problem !== undefined) wrong.push(`"${file}", step ${index + 1} ${JSON.stringify(step)} ${problem}.`);
      });
    }
    return wrong;
  });
  if (problems.length > 0) throw new Error(problems.join('\n'));
  return Object.entries(data).map(([file, steps]) => ({file, steps: steps as Step[]}));
}

/** The tool describes pages as "/viewer", but only takes "#!/viewer". */
export const routeToHash = (page: string): string => (page.startsWith('/') ? `#!${page}` : page);
