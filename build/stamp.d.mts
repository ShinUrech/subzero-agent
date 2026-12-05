export const SHELL_LIMIT: number;
export function stamp(dir: string): {
  hashes: Record<string, string>;
  shell: string[];
  shellBytes: number;
  missing: { file: string; ref: string }[];
  rewritten: string[];
};
